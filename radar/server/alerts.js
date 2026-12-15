// Оповещения: формации, плотности, всплески объёма, резкие движения, листинги, алерты на цену.
// Отправка в браузер (через SSE) и в Telegram — через бота радара (server/index.js → notifyTelegram).
import { EventEmitter } from 'node:events';
import { FORMATION_TYPES } from '../shared/formations.js';
import { TF_LABEL, fmtPrice, fmtUsd } from '../shared/indicators.js';
import { db } from './db.js';
import { valueAt } from './drawings.js';

const pa = {
  all: db.prepare('SELECT id, user_id AS uid, s, price, note, created, done FROM price_alerts'),
  add: db.prepare('INSERT INTO price_alerts (id, user_id, s, price, note, created, done) VALUES (?, ?, ?, ?, ?, ?, 0)'),
  done: db.prepare('UPDATE price_alerts SET done = ? WHERE id = ?'),
  del: db.prepare('DELETE FROM price_alerts WHERE id = ? AND user_id = ?'),
};

export class Alerts extends EventEmitter {
  constructor(market, detector, getSettings, drawings) {
    super();
    this.drawings = drawings;
    this.market = market;
    this.detector = detector;
    this.getSettings = getSettings;
    this.priceAlerts = pa.all.all().map((a) => ({ ...a })); // алерты на цену всех пользователей (uid — владелец)
    this.cooldown = new Map();
    this.recent = [];
  }

  start() {
    this.detector.on('formation', (f) => this.onFormation(f));
    this.detector.on('progress', (f) => this.onResult(f));
    this.detector.on('closed', (f) => this.onResult(f));
    this.market.on('density', (sym, d) => this.onDensity(sym, d));
    this.market.on('listing', (sym) => this.fire('listing', sym, 'Листинг', `Новая монета на Binance Futures: ${sym}`));
    this.market.on('price', (sym, prev, p) => { this.checkPrice(sym, prev, p); this.checkDrawings(sym, prev, p); });
    this.market.on('metrics', () => this.checkMetrics());
  }

  cool(key, ms) {
    const now = Date.now();
    if ((this.cooldown.get(key) || 0) > now) return false;
    this.cooldown.set(key, now + ms);
    return true;
  }

  /** extra.uid — личное оповещение (алерт пользователя): уходит только ему. Без uid — общее, для всех. */
  fire(kind, sym, title, text, extra = {}) {
    const a = { id: Date.now() + Math.random().toString(36).slice(2, 6), kind, s: sym, title, text, ts: Date.now(), ...extra };
    this.recent.push(a);
    if (this.recent.length > 300) this.recent.shift();
    this.emit('alert', a);
  }

  onFormation(f) {
    const r = this.getSettings().alerts.formation;
    // Ручная сделка администратора уходит всем, кто получает сделки, — без фильтров по типу, ТФ и объёму.
    if (!r.on || (!f.manual && (!r.types.includes(f.type) || !r.tfs.includes(f.tf) || f.v24 < r.minVol24))) return;
    const name = FORMATION_TYPES[f.type].name;
    const dir = f.dir === 'long' ? '🟢 Лонг' : '🔴 Шорт';
    const d = (p) => { const v = ((p - f.entry) / f.entry) * 100 * (f.dir === 'long' ? 1 : -1); return `${v > 0 ? '+' : ''}${v.toFixed(2)}%`; };
    this.fire('formation', f.s, `Новая сделка: ${name} ${TF_LABEL[f.tf]}`,
      `${dir}${f.score != null ? ` · оценка ${f.score}/100` : ''}\nВход ${fmtPrice(f.entry)}${f.early ? " (сразу, до закрытия свечи)" : ""}\nСтоп ${fmtPrice(f.stop)} (${d(f.stop)}) — ${f.stopWhy}\n` +
      f.tps.map((p, i) => `TP${i + 1} ${fmtPrice(p)} (${d(p)}) — ${f.tpWhy[i]}`).join("\n") + (f.desc ? `\n${f.desc}` : ""),
      { fid: f.id, tf: f.tf, dir: f.dir });
  }

  /** Ход сделки: тейки, стоп, итог. */
  onResult(f) {
    const r = this.getSettings().alerts.formation;
    if (!r.on || r.results === false || (!f.manual && (!r.types.includes(f.type) || !r.tfs.includes(f.tf) || f.v24 < r.minVol24))) return;
    const name = `${FORMATION_TYPES[f.type].name} ${TF_LABEL[f.tf]} (${f.dir === 'long' ? 'лонг' : 'шорт'})`;
    const ev = f.events[f.events.length - 1];
    if (!ev) return;
    const n = f.tps.length;
    const moved = (k) => (f.mgmt === 'tp1' && k === 1 && n > 1 ? ', стоп в безубыток' : f.mgmt === 'tp1' && k === 2 && n > 2 ? ', стоп на TP1'
      : f.mgmt === 'tp2' && k === 2 && n > 2 ? ', стоп в безубыток' : '');
    const k = +String(ev.k).replace('tp', '');
    const txt = /^tp\d$/.test(ev.k) ? `✅ TP${k} ${fmtPrice(ev.p)} взят (${k} из ${n})${moved(k)}`
      : {
        tp: n > 1 ? '✅ Все тейки взяты — сделка закрыта' : '✅ Тейк взят — сделка закрыта',
        sl: `❌ Стоп ${fmtPrice(ev.p)}${f.stage ? ` (после TP${f.stage})` : ''}`,
        be: '➖ Остаток закрыт в безубыток',
        tp1s: '✅ Остаток закрыт по стопу на TP1',
        time: `⏱ Время сделки вышло, закрыто по ${fmtPrice(ev.p)}`,
        manual: `✋ Закрыто вручную по ${fmtPrice(ev.p)}`,
      }[ev.k] || ev.k;
    const res = f.status === 'closed' ? `\nИтог: ${f.result > 0 ? '+' : ''}${f.result.toFixed(2)}% (${f.resultR > 0 ? '+' : ''}${f.resultR}R), комиссия учтена` : '';
    this.fire('result', f.s, name, txt + res, { fid: f.id, tf: f.tf, dir: f.dir });
  }

  onDensity(sym, d) {
    const r = this.getSettings().alerts.density;
    if (!r.on || d.usd < r.minUsd || Math.abs(d.dist) > r.maxDist) return;
    if (!this.cool(`dens|${sym}|${d.side}`, 15 * 60e3)) return;
    this.fire('density', sym, 'Плотность',
      `${d.side === 'bid' ? 'Покупка' : 'Продажа'} ${fmtUsd(d.usd)} на ${fmtPrice(d.price)} (${d.dist.toFixed(2)}% от цены)`);
  }

  checkMetrics() {
    const st = this.getSettings().alerts;
    for (const m of this.market.metrics.values()) {
      if (st.spike.on && m.spike >= st.spike.minX && m.v24 >= st.spike.minVol24 && this.cool('spike|' + m.s, 15 * 60e3)) {
        this.fire('spike', m.s, 'Всплеск объёма', `Объём 5м ×${m.spike.toFixed(1)} к среднему (${fmtUsd(m.v5)}), цена ${m.ch5 >= 0 ? '+' : ''}${m.ch5?.toFixed(2)}%`);
      }
      if (st.move.on && Math.abs(m.ch5 ?? 0) >= st.move.minPct && m.v24 >= st.move.minVol24 && this.cool('move|' + m.s, 15 * 60e3)) {
        this.fire('move', m.s, 'Резкое движение', `За 5 минут ${m.ch5 > 0 ? '+' : ''}${m.ch5.toFixed(2)}%, цена ${fmtPrice(m.p)}`);
      }
    }
  }

  checkPrice(sym, prev, p) {
    for (const a of this.priceAlerts) {
      if (a.s !== sym || a.done) continue;
      const crossed = (prev < a.price && p >= a.price) || (prev > a.price && p <= a.price);
      if (!crossed) continue;
      a.done = Date.now();
      pa.done.run(a.done, a.id);
      this.fire('price', sym, 'Цена достигла уровня', `${sym} пересекла ${fmtPrice(a.price)}${a.note ? ' — ' + a.note : ''}`, { uid: a.uid });
    }
  }

  /** Алерты на свои линии: горизонтальный уровень, луч, наклонная. Срабатывают один раз. */
  checkDrawings(sym, prev, p) {
    const list = this.drawings?.alerting.get(sym);
    if (!list) return;
    const now = Date.now();
    for (const d of list) {
      const v = valueAt(d, now);
      if (v == null || !((prev < v && p >= v) || (prev > v && p <= v))) continue;
      d.alert = false;
      this.drawings.changed(d);
      this.emit('drawing', d);
      const what = d.type === 'trend' ? 'вашу наклонную' : 'ваш уровень';
      this.fire('price', sym, d.type === 'trend' ? 'Пересечение наклонной' : 'Пересечение уровня',
        `${sym}: цена ${fmtPrice(p)} пересекла ${what} (${fmtPrice(v)})`, { uid: d.uid });
    }
  }

  /** Алерты на цену и недавние оповещения, которые видит пользователь uid. */
  forUser(uid) {
    return {
      price: this.priceAlerts.filter((a) => a.uid === uid).map(({ uid: _, ...a }) => a),
      recent: this.recent.filter((a) => !a.uid || a.uid === uid).slice(-100),
    };
  }

  addPriceAlert(uid, s, price, note = '') {
    if (this.priceAlerts.filter((a) => a.uid === uid && !a.done).length >= 500) throw Object.assign(new Error('Слишком много активных алертов (до 500).'), { code: 400 });
    const a = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7), uid, s, price: +price, note, created: Date.now(), done: 0 };
    pa.add.run(a.id, uid, s, a.price, note, a.created);
    this.priceAlerts.push(a);
    const { uid: _, ...out } = a;
    return out;
  }

  removePriceAlert(uid, id) {
    pa.del.run(String(id), uid);
    this.priceAlerts = this.priceAlerts.filter((a) => !(a.id === id && a.uid === uid));
  }

  /** Пользователь удалён (его алерты уже стёрты в базе) или первый пользователь получил алерты без владельца. */
  dropUser(uid) { this.priceAlerts = this.priceAlerts.filter((a) => a.uid !== uid); this.recent = this.recent.filter((a) => a.uid !== uid); }
  adopt(uid) { for (const a of this.priceAlerts) if (a.uid === 0) a.uid = uid; }
}
