// Проверка правил на истории — только по кнопке и отдельно от журнала живых сделок.
// Качает с Binance до 1500 закрытых свечей ТФ сигнала (и свечи старших ТФ) по самым ликвидным монетам,
// прогоняет те же правила, что и вживую: уровни строятся только по прошлым свечам, одна сделка на монету,
// если стоп и тейк задеты одной свечой — засчитывается стоп. Результат: data/backtest.json.
import { EventEmitter } from 'node:events';
import { TF_MS } from '../shared/indicators.js';
import { scanHistory, scanHistoryLive, HTF_OF, WINDOW } from '../shared/formations.js';
import { load, save } from './store.js';
import { planOpts, summarize, tradeRecord } from './detector.js';

const MAX_TRADES = 800;
const LO_OF = { '4h': '1h', '1h': '15m', '15m': '5m' }; // по каким свечам смотреть внутрь свечи сигнала
const PAGES = { '4h': 2, '1h': 3, '15m': 6, '5m': 6 }; // страниц по 1500 свечей: 4ч ≈ 500 дн, 1ч ≈ 187 дн, 15м ≈ 94 дн, 5м ≈ 31 дн

export class Backtest extends EventEmitter {
  constructor(api, detector, getCfg) {
    super();
    this.api = api;
    this.detector = detector;
    this.getCfg = getCfg;
    this.state = load('backtest.json', null) || { status: 'none' };
    if (this.state.status === 'running') this.state.status = 'none'; // прервана перезапуском
  }

  /** Состояние без списка сделок (для частых опросов). */
  brief() {
    const { trades, ...rest } = this.state;
    return rest;
  }

  async run(coins = 40) {
    if (this.state.status === 'running') throw Object.assign(new Error('Проверка уже идёт'), { code: 409 });
    const cfg = this.getCfg();
    const opts = planOpts(cfg);
    opts.enabled.delete('density_bounce'); // стакана в прошлом нет
    const n = Math.max(5, Math.min(100, Math.round(+coins) || 40));
    const syms = this.detector.symbolsFor(cfg)
      .sort((a, b) => (this.detector.market.tickers.get(b)?.v24 || 0) - (this.detector.market.tickers.get(a)?.v24 || 0))
      .slice(0, n);
    this.state = {
      status: 'running', started: Date.now(), done: 0, total: syms.length, coins: syms.length,
      params: { tfs: cfg.tfs, types: cfg.types, minScore: opts.minScore, minTargetPct: opts.minTargetPct, minRR: opts.minRR, mgmt: opts.mgmt, fee: opts.fee, expireBars: cfg.expireBars, onePerCoin: cfg.onePerCoin !== false, entry: cfg.entry || 'close', closeAtStrong: opts.endAtStrong, confirm: opts.confirm, minVr: opts.minVr, maxVr: opts.maxVr, minTouches: opts.minTouches, maxExtAtr: opts.maxExtAtr },
    };
    this.emit('progress', this.brief());
    const trades = [];
    let from = Infinity, to = 0;
    // Все свечи ставим в очередь сразу и с приоритетом выше фонового сканера плотностей: иначе сканер
    // успевает выбрать минутный лимит веса API между запросами и каждый запрос ждёт следующей минуты.
    const now = Date.now();
    const closed = (c, t) => c.filter((k) => k.t + TF_MS[t] <= now);
    const instant = cfg.entry === 'instant';
    // Сколько истории брать: на младших ТФ 1500 свечей — это считанные дни, поэтому качаем несколько страниц.
    // Старшие ТФ — с запасом на WINDOW свечей до начала проверки, чтобы уровни и тренд были с первого дня.
    const span = new Map(); // tf -> сколько миллисекунд истории нужно
    const want = (tf, ms) => span.set(tf, Math.max(span.get(tf) || 0, ms));
    for (const tf of cfg.tfs) {
      const ms = (PAGES[tf] || 1) * 1500 * TF_MS[tf];
      want(tf, ms);
      for (const h of HTF_OF[tf] || []) want(h, ms + (WINDOW + 40) * TF_MS[h]);
      if (instant && LO_OF[tf]) want('lo' + LO_OF[tf], Math.min(ms, 3 * 1500 * TF_MS[LO_OF[tf]]));
    }
    const pages = async (sym, tf, ms) => {
      let all = [], end = null;
      for (let p = 0; p < 12; p++) {
        const r = await this.api.klines(sym, tf, 1500, 5, end);
        if (!r.length) break;
        all = r.concat(all.filter((k) => k.t > r[r.length - 1].t));
        end = r[0].t - 1;
        if (r.length < 1500 || now - r[0].t >= ms - 2 * TF_MS[tf]) break; // запас на текущую незакрытую свечу
      }
      return all;
    };
    const data = new Map(syms.map((sym) => [sym, Promise.all([...span].map(([key, ms]) => {
      const tf = key.startsWith('lo') ? key.slice(2) : key;
      return pages(sym, tf, ms).then((c) => [key, closed(c, tf)]);
    }))
      .then((pairs) => Object.fromEntries(pairs))
      .catch((e) => ({ error: e }))]));
    try {
      for (const sym of syms) {
        const got = await data.get(sym);
        if (got.error) throw got.error;
        for (const tf of cfg.tfs) {
          const c = got[tf];
          if (c.length < WINDOW + 40) continue;
          const htf = {};
          for (const h of HTF_OF[tf] || []) htf[h] = got[h];
          const start = WINDOW + 20;
          const lo0 = instant && LO_OF[tf] ? got['lo' + LO_OF[tf]] : null;
          from = Math.min(from, lo0?.length ? Math.max(c[start].t, lo0[0].t) : c[start].t);
          to = Math.max(to, c[c.length - 1].t);
          const lo = instant && LO_OF[tf] ? got['lo' + LO_OF[tf]] : null;
          const res = lo
            ? scanHistoryLive(c, lo, { ...opts, tf, loTf: LO_OF[tf], from: start, htf, expireBars: cfg.expireBars })
            : scanHistory(c, { ...opts, tf, from: start, htf, expireBars: cfg.expireBars, overlap: cfg.onePerCoin === false });
          for (const f of res) trades.push(tradeRecord(sym, tf, f, { found: null, hist: true, ...(f.tc ? { tc: f.tc, early: true } : {}) }));
        }
        this.state.done++;
        this.emit('progress', this.brief());
        await new Promise((r) => setImmediate(r)); // не держим сервер: между монетами отдаём управление
      }
      trades.sort((a, b) => b.t - a.t);
      this.state = {
        ...this.state, status: 'done', finished: Date.now(), from, to,
        stats: summarize(trades), count: trades.length, trades: trades.slice(0, MAX_TRADES),
      };
    } catch (e) {
      this.state = { ...this.state, status: 'error', error: e.message, finished: Date.now() };
    }
    save('backtest.json', this.state);
    this.emit('progress', this.brief());
  }
}
