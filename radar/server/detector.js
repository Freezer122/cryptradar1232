// Детектор сигналов по всему рынку, сопровождение каждой сделки и статистика.
// Журнал сделок: data/trades.json. В него попадают ТОЛЬКО живые сигналы: сделка записывается в момент входа
// (поле found) с готовым входом, стопом и тейками. С подтверждением (cfg.confirm, по умолчанию) сигнал после закрытия
// своей свечи ждёт ещё одну: сделка открывается по её закрытию, если она закрылась в сторону сделки и не задела стоп.
// Дальше вход, стоп и тейки не меняются —
// дописываются только события (TP1, TP2, стоп…) и итог. Проверка на истории живёт отдельно (backtest.js).
import { EventEmitter } from 'node:events';
import { TF_MS } from '../shared/indicators.js';
import { prepSeries, buildContext, htfContext, HTF_OF, detectAt, step, closeTrade, trendWith, confirmTrade, FORMATION_TYPES } from '../shared/formations.js';
import { load, save, debouncedSaver } from './store.js';

const KEEP_MS = 365 * 86400e3;
const yieldNow = () => new Promise((r) => setImmediate(r));
export const PERIODS = { d1: 86400e3, d7: 7 * 86400e3, d30: 30 * 86400e3, all: Infinity };

/** Опции плана сделки из настроек детектора. */
export function planOpts(cfg) {
  return {
    enabled: new Set(cfg.types), fee: cfg.feePct ?? 0.08, mgmt: cfg.mgmt || 'tp2',
    maxRiskAtr: cfg.maxRiskAtr ?? 3, maxStopPct: cfg.maxStopPct ?? 10,
    minTargetPct: cfg.minTargetPct ?? 2, minRR: cfg.minRR ?? 1.5, minScore: cfg.minScore ?? 80,
    endAtStrong: cfg.closeAtStrong !== false, minVr: cfg.minVr ?? 1.2,
    maxVr: cfg.maxVr ?? 3, minTouches: cfg.minTouches ?? 3, maxExtAtr: cfg.maxExtAtr ?? 1, // 0 — фильтр выключен
    confirm: cfg.confirm !== false && cfg.entry !== 'instant', // при входе «сразу» подтверждения нет
  };
}

/** Сводка по списку сделок: сколько в плюсе и в минусе, профит и убыток в %, взятые тейки — в целом и по типам. */
export function summarize(list) {
  const blank = () => ({ n: 0, active: 0, closed: 0, plus: 0, minus: 0, profit: 0, loss: 0, sumR: 0, tp1: 0, tp2: 0, tp3: 0, allTp: 0, sl: 0, be: 0, time: 0 });
  const res = { all: blank(), types: {}, tfs: {} };
  for (const t of Object.keys(FORMATION_TYPES)) res.types[t] = blank();
  for (const f of list) {
    res.tfs[f.tf] ||= blank();
    for (const s of [res.all, res.types[f.type], res.tfs[f.tf]]) {
      if (!s) continue;
      s.n++;
      if (f.stage >= 1) s.tp1++;
      if (f.stage >= 2) s.tp2++;
      if (f.stage >= 3) s.tp3++;
      if (f.status === 'active') { s.active++; continue; }
      s.closed++;
      if (f.result > 0) { s.plus++; s.profit += f.result; } else { s.minus++; s.loss += f.result; }
      s.sumR += f.resultR || 0;
      if (f.reason === 'tp') s.allTp++;
      else if (f.reason === 'sl' && f.stage === 0) s.sl++;
      else if (f.reason === 'be' || f.reason === 'tp1s') s.be++;
      else if (f.reason === 'time' || f.reason === 'manual') s.time++;
    }
  }
  return res;
}

/** Компактная запись сделки для журнала и для проверки на истории. */
export function tradeRecord(sym, tf, f, extra = {}) {
  return {
    id: `${sym}|${tf}|${f.type}|${f.dir}|${f.t}`, s: sym, tf, type: f.type, dir: f.dir, t: f.t, tc: (f.confirmT ?? f.t) + TF_MS[tf],
    ...(f.confirmT ? { confirmT: f.confirmT, sigEntry: f.sigEntry } : {}),
    entry: f.entry, stop: f.stop, sl: f.sl, risk: f.risk, tps: f.tps, rr: f.rr,
    stopWhy: f.stopWhy, tpWhy: f.tpWhy, fee: f.fee, mgmt: f.mgmt, score: f.score, q: f.q,
    atr: f.atr, level: f.level ?? null, vr: +f.vr.toFixed(2), trend: f.trend, desc: f.desc,
    stage: f.stage, events: f.events, status: f.status,
    result: f.result ?? null, resultR: f.resultR ?? null, exit: f.exit ?? null, reason: f.reason ?? null, closedAt: f.closedAt ?? null,
    ...extra,
  };
}

/** Строка разбора для сигнала, прошедшего все фильтры. */
function passRow(sym, f, verdict) {
  return { sym, type: f.type, dir: f.dir, level: f.level ?? null, price: f.entry, reason: verdict, score: f.score, riskPct: f.q?.riskPct, tp1Pct: f.q?.tp1Pct, rr1: f.q?.rr1, desc: f.desc };
}

export class Detector extends EventEmitter {
  constructor(market, densities, getCfg) {
    super();
    this.market = market;
    this.densities = densities;
    this.getCfg = getCfg;
    this.list = load('trades.json', []);
    this.byId = new Map(this.list.map((f) => [f.id, f]));
    this.active = new Map(); // sym → открытые сделки
    this.ext = new Map(); // id → экстремумы текущей 5м свечи на прошлом обновлении
    this.htfCache = new Map();
    this.baseCache = new Map(); // sym|tf → закрытые свечи, индикаторы и уровни (до закрытия новой свечи ТФ)
    // sym|tf → сигнал на формирующейся свече (ждёт её закрытия) и снятые сигналы за сутки.
    // Сохраняются на диск: после перезапуска радара они не пропадают.
    const ps = load('pending.json', { list: [], dropped: [] });
    const now = Date.now();
    this.pending = new Map();
    this.waiting = new Map(); // sym|tf → сигнал на закрытой свече, ждёт подтверждения следующей свечой
    this.dropped = (ps.dropped || []).filter((d) => d.droppedAt > now - 86400e3);
    for (const p of ps.list || []) {
      if (p.closesAt > now) this.pending.set(p.s + '|' + p.tf, p);
      else this.dropped.unshift({ ...p, pending: false, dropped: true, droppedAt: now, why: 'restart' }); // свеча закрылась, пока радар был выключен
    }
    for (const p of ps.wait || []) {
      if (p.closesAt > now) this.waiting.set(p.s + '|' + p.tf, p);
      else this.dropped.unshift({ ...p, pending: false, wait: false, dropped: true, droppedAt: now, why: 'restart' });
    }
    this.pendSaver = debouncedSaver('pending.json', () => ({ list: [...this.pending.values()], wait: [...this.waiting.values()], dropped: this.dropped }), 3000);
    this.checks = new Map(); // tf|kind → разбор последней проверки: что детектор увидел и почему не открыл сделку
    this.cool = new Map(); // sym → начало свечи ТФ, на которой сделка уже закрылась (новую — со следующей)
    for (const f of this.list) if (f.status === 'active') this.addActive(f);
    this.saver = debouncedSaver('trades.json', () => this.list, 15000);
    this.prune();
  }

  addActive(f) {
    if (!this.active.has(f.s)) this.active.set(f.s, new Set());
    this.active.get(f.s).add(f);
  }

  start() {
    // Сопровождение открытых сделок на каждом обновлении 5м свечи (несколько раз в секунду).
    this.market.on('kline5m', (sym, candle) => this.track(sym, candle));
    // Поиск сразу после закрытия свечи ТФ (+3 с, чтобы биржа прислала финальную свечу).
    const schedule = () => {
      const now = Date.now();
      const next = Math.floor(now / 300e3) * 300e3 + 300e3 + 3000;
      setTimeout(async () => {
        const closeT = Math.floor(Date.now() / 300e3) * 300e3;
        const cfg = this.getCfg();
        const tfs = cfg.tfs.filter((tf) => closeT % TF_MS[tf] === 0);
        if (this.market.progress.ready) {
          for (const tf of tfs) await this.scan(tf).catch((e) => console.error('scan', tf, e));
          // Каждые 5 минут — проверка ещё не закрытой свечи: сигнал виден сразу, а не через 4 часа.
          for (const tf of cfg.tfs) await this.early(tf, closeT).catch((e) => console.error('early', tf, e));
          // ТФ выключили в настройках — его сигналы на формирующейся свече больше не проверяются, снимаем их.
          for (const tf of new Set([...this.pending.values()].map((p) => p.tf))) if (!cfg.tfs.includes(tf)) this.setPending(tf, new Map());
        }
        schedule();
      }, next - now);
    };
    schedule();
    // Сразу после загрузки истории — разбор последней закрытой свечи и проверка формирующейся,
    // чтобы не ждать до 5 минут (сделки по уже закрытой свече не открываются: вход был бы поздним).
    const first = async () => {
      for (const tf of this.getCfg().tfs) {
        await this.scan(tf, true).catch((e) => console.error('scan', tf, e));
        await this.early(tf, Date.now()).catch((e) => console.error('early', tf, e));
      }
    };
    if (this.market.progress.ready) first(); else this.market.once('ready', first);
    setInterval(() => this.expire(), 60000);
  }

  symbolsFor(cfg) {
    const out = [];
    for (const [sym, t] of this.market.tickers) {
      if (t.v24 < cfg.minVol24) continue;
      if (this.market.symbols.get(sym)?.tradfi && !cfg.tradfi) continue;
      out.push(sym);
    }
    return out;
  }

  /** Уровни и тренд старших ТФ (кэш до закрытия новой их свечи). */
  htfFor(sym, tf) {
    const map = {};
    let key = '';
    for (const h of HTF_OF[tf] || []) {
      const c = this.market.closed(sym, h);
      map[h] = c;
      key += (c?.length ? c[c.length - 1].t : 0) + '|';
    }
    const hit = this.htfCache.get(sym + tf);
    if (hit?.key === key) return hit.ctx;
    const ctx = htfContext(map);
    this.htfCache.set(sym + tf, { key, ctx });
    return ctx;
  }

  /** Закрытые свечи, индикаторы и уровни монеты — пересчитываются только когда закрылась новая свеча ТФ. */
  baseFor(sym, tf) {
    const c = this.market.closed(sym, tf);
    if (!c || c.length < 120) return null;
    const key = sym + '|' + tf, last = c[c.length - 1].t;
    const hit = this.baseCache.get(key);
    if (hit?.last === last) return hit;
    const base = { last, c, prep: prepSeries(c), ctx: buildContext(c, c.length, this.htfFor(sym, tf)) };
    this.baseCache.set(key, base);
    return base;
  }

  /**
   * Проверка формирующейся свечи ТФ (каждые 5 минут). Режим входа cfg.entry:
   *  'close'   — сигнал сразу показывается как «ждёт закрытия свечи», сделка открывается по закрытию, если сигнал удержался;
   *  'instant' — сделка открывается сразу по текущей цене.
   */
  async early(tf, nowT) {
    const cfg = this.getCfg();
    const opts = planOpts(cfg);
    const T = TF_MS[tf], t0 = Math.floor(nowT / T) * T;
    if (nowT === t0) { this.setPending(tf, new Map(), true); } // свеча только что закрылась — её уже проверил scan
    const frac = (nowT - t0) / T;
    if (frac <= 0) return;
    const instant = cfg.entry === 'instant';
    const syms = this.symbolsFor(cfg);
    const next = new Map();
    const chk = this.newCheck(tf, 'forming', cfg, opts, t0, syms.length);
    let opened = 0;
    for (let i = 0; i < syms.length; i++) {
      const sym = syms[i], key = sym + '|' + tf;
      if (i % 20 === 19) await yieldNow();
      if (cfg.onePerCoin !== false && this.busy(sym, tf)) { chk.skip.busy++; continue; }
      if (this.cool.get(sym + tf) === t0) { chk.skip.cool++; continue; }
      const arr = this.market.candles[tf].get(sym);
      const bar = arr?.[arr.length - 1];
      if (!bar || bar.t !== t0) { chk.skip.nodata++; continue; }
      const base = this.baseFor(sym, tf);
      if (!base || base.last !== t0 - T) { chk.skip.nodata++; continue; }
      const { c, prep, ctx } = base, j = c.length;
      c.push(bar);
      let res;
      const diag = [];
      try {
        res = detectAt(c, j, prep, ctx, { ...opts, diag, partial: frac, trend: trendWith(prep, j, bar.c), densities: this.densities.data.get(sym)?.list || [] });
      } finally { c.pop(); }
      chk.checked++;
      for (const d of diag) chk.rows.push({ sym, ...d });
      if (!res.length) continue;
      res.sort((a, b) => b.score - a.score);
      const f = res[0];
      res.forEach((x, k) => chk.rows.push(passRow(sym, x, k ? 'second' : instant ? 'trade' : 'pending')));
      if (instant) {
        if (this.add(sym, tf, f, { tc: nowT, early: true })) opened++;
      } else {
        const old = this.pending.get(key);
        next.set(key, tradeRecord(sym, tf, f, { pending: true, tc: nowT, seenAt: old?.type === f.type && old?.dir === f.dir ? old.seenAt : nowT, upd: nowT, closesAt: t0 + T }));
      }
    }
    this.saveCheck(chk);
    if (!instant) this.setPending(tf, next);
    if (instant && opened) console.log(`Сигналы ${tf} (формирующаяся свеча): открыто ${opened}`);
  }

  /** Есть ли уже открытая сделка по монете на этом ТФ (одна сделка на монету в каждом ТФ, как в проверке на истории). */
  busy(sym, tf) {
    if (this.waiting.has(sym + '|' + tf)) return true; // сигнал ждёт подтверждения — новый по этой монете не ищем
    for (const f of this.active.get(sym) || []) if (f.tf === tf) return true;
    return false;
  }

  /** closing — свеча ТФ только что закрылась: сигналы либо стали сделками, либо не подтвердились. */
  setPending(tf, next, closing = false) {
    const now = Date.now();
    for (const [key, p] of this.pending) {
      if (p.tf !== tf) continue;
      const n = next.get(key);
      if (n && n.type === p.type && n.dir === p.dir) continue;
      // Сигнал снят — запоминаем почему, чтобы он не «пропадал» молча.
      const trade = [...(this.active.get(p.s) || [])].find((f) => f.tf === tf && f.found >= p.seenAt);
      const w = this.waiting.get(key);
      const why = trade ? 'confirmed' : w && w.type === p.type && w.dir === p.dir ? 'towait' : closing ? 'closed' : n ? 'replaced' : 'gone';
      this.dropped.unshift({ ...p, pending: false, dropped: true, droppedAt: now, why, lastPrice: this.market.tickers.get(p.s)?.p ?? null, tradeId: trade?.id ?? null });
      if (!n) this.pending.delete(key);
    }
    for (const [key, p] of next) this.pending.set(key, p);
    this.dropped = this.dropped.filter((d) => d.droppedAt > now - 86400e3).slice(0, 300);
    this.pendSaver.schedule();
    this.emit('pending', this.pendingState());
  }

  pendingState() {
    return { list: [...this.waiting.values(), ...this.pending.values()], dropped: this.dropped };
  }

  /**
   * Свеча ТФ закрылась: сигналы прошлой свечи, ждавшие подтверждения, решаются по ней. Подтвердилась — сделка
   * по цене её закрытия; нет — сигнал снимается с причиной, а новый по монете ищется только со следующей свечи.
   */
  confirmWaiting(tf, last) {
    const T = TF_MS[tf], now = Date.now();
    let opened = 0;
    for (const [key, w] of [...this.waiting]) {
      if (w.tf !== tf) continue;
      this.waiting.delete(key);
      const c = this.market.closed(w.s, tf);
      const bar = c?.[c.length - 1];
      let why = 'nc_nodata', trade = null;
      if (bar && bar.t === w.t + T && bar.t === last) {
        const f = { ...w, tps: [...w.tps], tpWhy: [...w.tpWhy], events: [], q: { ...w.q } };
        delete f.wait; delete f.pending; delete f.closesAt; delete f.upd;
        why = confirmTrade(f, bar);
        if (why) why = 'nc_' + why;
        else {
          if (this.add(w.s, tf, f, { seenAt: w.seenAt, sigFound: w.found })) opened++;
          trade = this.byId.get(`${w.s}|${tf}|${f.type}|${f.dir}|${f.t}`);
          why = 'confirmed';
        }
      }
      if (why !== 'confirmed') this.cool.set(w.s + tf, last); // на подтверждающей свече новый сигнал не ищем (как в проверке на истории)
      this.dropped.unshift({ ...w, pending: false, wait: false, dropped: true, droppedAt: now, why, lastPrice: bar?.c ?? null, tradeId: trade?.id ?? null });
    }
    this.dropped = this.dropped.filter((d) => d.droppedAt > now - 86400e3).slice(0, 300);
    this.pendSaver.schedule();
    return opened;
  }

  // ---------- Разбор проверок: что детектор увидел и почему не открыл сделку ----------
  newCheck(tf, kind, cfg, opts, candleT, coins) {
    return {
      tf, kind, candleT, at: Date.now(), coins, checked: 0, rows: [], ms: 0,
      skip: { busy: 0, cool: 0, nodata: 0 },
      params: { types: cfg.types, minScore: opts.minScore, minTargetPct: opts.minTargetPct, minRR: opts.minRR, maxRiskAtr: opts.maxRiskAtr, maxStopPct: opts.maxStopPct, minVol24: cfg.minVol24 },
      allCoins: this.market.tickers.size,
    };
  }

  saveCheck(chk) {
    chk.ms = Date.now() - chk.at;
    this.checks.set(chk.tf + '|' + chk.kind, chk);
    this.emit('checks', this.checksState());
  }

  checksState() {
    const tfs = new Set(this.getCfg().tfs);
    return [...this.checks.values()].filter((c) => tfs.has(c.tf));
  }

  /** Поиск сигналов на только что закрытой свече ТФ по всем монетам. */
  /** dry — только разбор (после запуска радара): сделки по свече, закрывшейся до запуска, не открываются — вход был бы поздним. */
  async scan(tf, dry = false) {
    const cfg = this.getCfg();
    const opts = planOpts(cfg);
    const syms = this.symbolsFor(cfg);
    const T = TF_MS[tf], last = Math.floor(Date.now() / T) * T - T;
    const chk = this.newCheck(tf, 'close', cfg, opts, last, syms.length);
    chk.dry = dry;
    let found = dry ? 0 : this.confirmWaiting(tf, last), waits = 0;
    for (let i = 0; i < syms.length; i++) {
      const sym = syms[i];
      if (cfg.onePerCoin !== false && this.busy(sym, tf)) { chk.skip.busy++; continue; }
      if (this.cool.get(sym + tf) === last) { chk.skip.cool++; continue; } // на этой свече сделка уже была и закрылась
      const c = this.market.closed(sym, tf);
      if (!c || c.length < 120) { chk.skip.nodata++; continue; }
      const j = c.length - 1;
      if (c[j].t < last) { chk.skip.nodata++; continue; } // данные устарели
      const densities = this.densities.data.get(sym)?.list || [];
      const diag = [];
      const res = detectAt(c, j, prepSeries(c), buildContext(c, j, this.htfFor(sym, tf)), { ...opts, densities, diag });
      chk.checked++;
      for (const d of diag) chk.rows.push({ sym, ...d });
      const pre = this.pending.get(sym + '|' + tf);
      if (res.length) {
        res.sort((a, b) => b.score - a.score);
        const f = res[0];
        const seen = pre && pre.type === f.type && pre.dir === f.dir ? { seenAt: pre.seenAt } : {};
        // С подтверждением вход — по закрытию следующей свечи, поэтому и сигнал свечи, закрывшейся до запуска, не опоздал.
        res.forEach((x, k) => chk.rows.push(passRow(sym, x, k ? 'second' : opts.confirm ? 'wait' : dry ? 'late' : 'trade')));
        if (opts.confirm) {
          this.waiting.set(sym + '|' + tf, tradeRecord(sym, tf, f, { wait: true, pending: true, found: Date.now(), seenAt: seen.seenAt ?? Date.now(), upd: Date.now(), closesAt: last + 2 * T }));
          waits++;
        } else if (!dry && this.add(sym, tf, f, seen)) found++;
      }
      if (i % 20 === 19) await yieldNow();
    }
    this.saveCheck(chk);
    if (opts.confirm || found) { this.pendSaver.schedule(); this.emit('pending', this.pendingState()); }
    console.log(`Сигналы ${tf}${dry ? ' (разбор после запуска)' : ''}: проверено ${chk.checked} из ${syms.length} монет (${chk.skip.busy} уже в сделке или ждут), формаций ${chk.rows.length}, новых сделок ${found}, ждут подтверждения ${waits}, ${chk.ms} мс`);
  }

  add(sym, tf, f, extra = {}) {
    const item = tradeRecord(sym, tf, f, { v24: this.market.tickers.get(sym)?.v24 || 0, found: Date.now(), ...extra });
    if (this.byId.has(item.id)) return false;
    this.list.push(item);
    this.byId.set(item.id, item);
    this.addActive(item);
    this.saver.schedule();
    this.emit('formation', item);
    return true;
  }

  /** Удалить сделку из журнала (администратор). Удалённые складываются в trades-deleted.json — на случай ошибки. */
  remove(id) {
    const f = this.byId.get(id);
    if (!f) return false;
    this.list = this.list.filter((x) => x !== f);
    this.byId.delete(id);
    this.active.get(f.s)?.delete(f);
    this.ext.delete(id);
    const bin = load('trades-deleted.json', []);
    bin.push({ ...f, deletedAt: Date.now() });
    save('trades-deleted.json', bin.slice(-2000));
    this.saver.schedule();
    this.emit('removed', { id });
    return true;
  }

  /** Закрыть открытую сделку по текущей цене (администратор). */
  closeNow(id) {
    const f = this.byId.get(id);
    if (!f || f.status !== 'active') throw Object.assign(new Error('Сделка не найдена или уже закрыта.'), { code: 404 });
    const p = this.market.tickers.get(f.s)?.p;
    if (!(p > 0)) throw Object.assign(new Error('Нет текущей цены монеты — попробуйте через минуту.'), { code: 503 });
    closeTrade(f, p, Date.now(), 'manual');
    this.changed(f);
    return f;
  }

  /**
   * Сделка, открытая администратором вручную: монета, ТФ графика, направление, вход (по умолчанию — текущая цена),
   * стоп и 1–5 тейков. Дальше она ведётся как обычная: тейки, перенос стопа, итог; по времени не закрывается.
   */
  manual(b, by) {
    const bad = (m) => Object.assign(new Error(m), { code: 400 });
    let s = String(b.sym || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!this.market.symbols.has(s) && this.market.symbols.has(s + 'USDT')) s += 'USDT';
    if (!this.market.symbols.has(s)) throw bad('Монета не найдена на Binance Futures.');
    const tf = ['5m', '15m', '1h', '4h', '1d'].includes(b.tf) ? b.tf : '1h';
    if (b.dir !== 'long' && b.dir !== 'short') throw bad('Выберите лонг или шорт.');
    const dir = b.dir, sign = dir === 'long' ? 1 : -1;
    const price = this.market.tickers.get(s)?.p;
    const entry = +b.entry > 0 ? +b.entry : price;
    if (!(entry > 0)) throw bad('Нет текущей цены монеты — укажите вход.');
    if (price && Math.abs(entry - price) / price > 0.2) throw bad('Вход дальше 20% от текущей цены — проверьте цифры.');
    const sl = +b.sl;
    if (!(sl > 0) || (entry - sl) * sign <= 0) throw bad(dir === 'long' ? 'Стоп для лонга — ниже входа.' : 'Стоп для шорта — выше входа.');
    const tps = (Array.isArray(b.tps) ? b.tps : []).map(Number).filter((p) => p > 0);
    if (!tps.length || tps.length > 5) throw bad('Укажите от 1 до 5 тейков.');
    for (let i = 0; i < tps.length; i++) if ((tps[i] - (i ? tps[i - 1] : entry)) * sign <= 0) throw bad('Тейки — по ходу сделки, каждый дальше предыдущего.');
    if (price && ((price - sl) * sign <= 0 || (tps[0] - price) * sign <= 0)) throw bad('Цена уже за стопом или за первым тейком — сделка сразу бы закрылась.');
    const cfg = this.getCfg(), now = Date.now(), risk = Math.abs(entry - sl);
    const t5 = Math.floor(now / 300e3) * 300e3;
    const pctOf = (p) => +((Math.abs(p - entry) / entry) * 100).toFixed(2);
    const f = {
      id: `${s}|${tf}|manual|${dir}|${now}`, s, tf, type: 'manual', dir, t: Math.floor(now / TF_MS[tf]) * TF_MS[tf], tc: t5,
      entry, stop: sl, sl, risk, tps, rr: +(Math.abs(tps[tps.length - 1] - entry) / risk).toFixed(2),
      stopWhy: 'стоп указан вручную', tpWhy: tps.map(() => 'тейк указан вручную'), fee: cfg.feePct ?? 0.08,
      mgmt: ['tp2', 'tp1', 'none'].includes(b.mgmt) ? b.mgmt : cfg.mgmt || 'tp2', score: null,
      q: { rr1: +(Math.abs(tps[0] - entry) / risk).toFixed(2), tp1Pct: pctOf(tps[0]), riskPct: pctOf(sl) },
      atr: null, level: null, vr: 0, trend: '', desc: String(b.note || '').trim().slice(0, 500),
      stage: 0, events: [], status: 'active', result: null, resultR: null, exit: null, reason: null, closedAt: null,
      manual: true, by, v24: this.market.tickers.get(s)?.v24 || 0, found: now,
    };
    // Текущая 5м свеча уже идёт: её прошлые экстремумы не должны задеть стоп или тейк — считаем только новые.
    const cur = this.market.candles?.['5m']?.get(s)?.at(-1);
    if (cur && cur.t === t5) this.ext.set(f.id, { t: cur.t, l: cur.l, h: cur.h });
    this.list.push(f);
    this.byId.set(f.id, f);
    this.addActive(f);
    this.saver.schedule();
    this.emit('formation', f);
    return f;
  }

  track(sym, candle) {
    const set = this.active.get(sym);
    if (!set) return;
    for (const f of set) {
      if (candle.t < f.tc) continue; // свеча до входа (вход — по закрытию сигнальной свечи)
      const changed = step(f, candle, this.ext.get(f.id));
      this.ext.set(f.id, { t: candle.t, l: candle.l, h: candle.h });
      if (changed) this.changed(f);
    }
  }

  changed(f) {
    if (f.status !== 'active') {
      this.active.get(f.s)?.delete(f);
      this.cool.set(f.s + f.tf, Math.floor(Date.now() / TF_MS[f.tf]) * TF_MS[f.tf]);
      this.ext.delete(f.id);
      this.emit('closed', f);
    } else this.emit('progress', f);
    this.saver.schedule();
    this.emit('update', f);
  }

  expire() {
    const now = Date.now();
    const bars = this.getCfg().expireBars;
    for (const set of this.active.values()) for (const f of [...set]) {
      if (f.manual) continue; // ручную сделку закрывает только стоп, тейк или администратор
      if (now > f.tc + bars * TF_MS[f.tf]) {
        closeTrade(f, this.market.tickers.get(f.s)?.p ?? f.entry, now, 'time');
        this.changed(f);
      }
    }
    this.prune();
  }

  prune() {
    const cut = Date.now() - KEEP_MS;
    if (!this.list.length || this.list[0].t >= cut) return;
    this.list = this.list.filter((f) => f.t >= cut || f.status === 'active');
    this.byId = new Map(this.list.map((f) => [f.id, f]));
    this.saver.schedule();
  }

  match(f, q) {
    if (q.sym && f.s !== q.sym) return false;
    if (q.tf && f.tf !== q.tf) return false;
    if (q.type && f.type !== q.type) return false;
    if (q.dir && f.dir !== q.dir) return false;
    if (q.status === 'open' && f.status !== 'active') return false;
    if (q.status === 'closed' && f.status !== 'closed') return false;
    if (q.result === 'plus' && !(f.status === 'closed' && f.result > 0)) return false;
    if (q.result === 'minus' && !(f.status === 'closed' && f.result <= 0)) return false;
    return true;
  }

  /** Открытые сделки — все; закрытые — закрытые за период (новые сверху). */
  query(q = {}) {
    const since = Date.now() - (PERIODS[q.period] ?? Infinity);
    const out = this.list.filter((f) => this.match(f, q) && (f.status === 'active' || (f.closedAt ?? f.t) >= since));
    const key = (f) => (f.status === 'active' ? f.t : f.closedAt);
    out.sort((a, b) => key(b) - key(a));
    return out.slice(0, q.limit || 500);
  }

  /** Сводка: закрытые за период + все открытые. */
  stats(q = {}) {
    const since = Date.now() - (PERIODS[q.period] ?? PERIODS.d30);
    return summarize(this.list.filter((f) => this.match(f, { ...q, type: '', status: '', result: '' }) && (f.status === 'active' || f.closedAt >= since)));
  }
}
