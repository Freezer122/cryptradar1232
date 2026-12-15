// Состояние рынка: список монет, тикеры, фандинг, свечи 5м/15м/1ч/4ч/1д по всем монетам и метрики скринера.
import { EventEmitter } from 'node:events';
import { Stream } from './binance.js';
import { TF_MS, atrSeries, correlation, returns } from '../shared/indicators.js';
import { findLevels } from '../shared/levels.js';

export const HELD_TFS = ['5m', '15m', '1h', '4h', '1d'];
const BIG_TFS = ['15m', '1h', '4h', '1d'];
const SLOW_TFS = new Set(['4h', '1d']); // пересобираются из 5м только на закрытии 5-минутки
const KEEP = 400;          // сколько свечей держим в памяти на каждый ТФ
const HISTORY_LIMIT = 300; // сколько грузим при старте (вес 2 за запрос)

export class Market extends EventEmitter {
  constructor(api) {
    super();
    this.api = api;
    this.symbols = new Map();   // sym → { symbol, base, tick, onboard, tradfi }
    this.tickers = new Map();   // sym → { p, ch24, v24, n24, hi, lo }
    this.funding = new Map();   // sym → { rate, next, mark }
    this.candles = Object.fromEntries(HELD_TFS.map((tf) => [tf, new Map()]));
    this.pending5m = new Map(); // свечи 5м, пришедшие до загрузки истории
    this.levels1h = new Map();  // sym → уровни на 1ч (для колонки «до уровня»)
    this.metrics = new Map();
    this.streams = [];
    this.progress = { total: 0, loaded: Object.fromEntries(HELD_TFS.map((tf) => [tf, 0])), ready: false };
    this.lastPrice = new Map();
  }

  async init() {
    const info = await this.api.exchangeInfo();
    this.applyExchangeInfo(info, true);
    const [tick, prem] = await Promise.all([this.api.tickers(), this.api.premium()]);
    for (const t of tick) if (this.symbols.has(t.symbol)) this.applyTicker(t.symbol, +t.lastPrice, +t.priceChangePercent, +t.quoteVolume, +t.count, +t.highPrice, +t.lowPrice);
    for (const p of prem) if (this.symbols.has(p.symbol)) this.funding.set(p.symbol, { rate: +p.lastFundingRate * 100, next: p.nextFundingTime, mark: +p.markPrice });

    this.openStreams();
    this.loadHistory();
    setInterval(() => this.computeMetrics(), 2000);
    setInterval(() => this.refreshLevels(), 60000);
    setInterval(() => this.checkListings().catch(() => {}), 5 * 60000);
  }

  applyExchangeInfo(info, first = false) {
    const fresh = [];
    for (const s of info.symbols) {
      if (s.contractType !== 'PERPETUAL' || s.quoteAsset !== 'USDT' || s.status !== 'TRADING') continue;
      if (this.symbols.has(s.symbol)) continue;
      const pf = s.filters.find((f) => f.filterType === 'PRICE_FILTER');
      this.symbols.set(s.symbol, {
        symbol: s.symbol,
        base: s.baseAsset,
        tick: pf ? +pf.tickSize : 0,
        onboard: s.onboardDate,
        tradfi: s.underlyingType && s.underlyingType !== 'COIN',
      });
      if (!first) fresh.push(s.symbol);
    }
    this.progress.total = this.symbols.size;
    return fresh;
  }

  async checkListings() {
    const fresh = this.applyExchangeInfo(await this.api.exchangeInfo());
    if (!fresh.length) return;
    for (const sym of fresh) this.emit('listing', sym);
    this.streams.push(new Stream(fresh.map((s) => s.toLowerCase() + '@kline_5m'), (st, d) => this.onKline(d), { name: 'kline-new' }));
    for (const sym of fresh) this.loadSymbol(sym, '5m', 5);
  }

  applyTicker(sym, p, ch24, v24, n24, hi, lo) {
    const prev = this.lastPrice.get(sym);
    this.tickers.set(sym, { p, ch24, v24, n24, hi, lo });
    this.lastPrice.set(sym, p);
    if (prev !== undefined && prev !== p) this.emit('price', sym, prev, p);
  }

  openStreams() {
    this.streams.push(new Stream(['!ticker@arr', '!markPrice@arr@1s'], (stream, data) => {
      if (stream === '!ticker@arr') {
        for (const t of data) if (this.symbols.has(t.s)) this.applyTicker(t.s, +t.c, +t.P, +t.q, +t.n, +t.h, +t.l);
      } else {
        for (const m of data) if (this.symbols.has(m.s)) this.funding.set(m.s, { rate: +m.r * 100, next: m.T, mark: +m.p });
      }
    }, { name: 'tickers' }));

    const syms = [...this.symbols.keys()];
    for (let i = 0; i < syms.length; i += 190) {
      const chunk = syms.slice(i, i + 190);
      this.streams.push(new Stream(chunk.map((s) => s.toLowerCase() + '@kline_5m'), (st, d) => this.onKline(d), {
        name: 'kline-' + i / 190,
        onReconnect: () => chunk.forEach((s) => this.fillGap(s)),
      }));
    }
  }

  /** Обновление свечи 5м из WebSocket + пересборка 15м и 1ч. */
  onKline(d) {
    const k = d.k;
    const sym = d.s;
    const candle = { t: k.t, o: +k.o, h: +k.h, l: +k.l, c: +k.c, v: +k.q, n: k.n };
    const arr = this.candles['5m'].get(sym);
    if (!arr) { this.pending5m.set(sym, candle); return; }
    upsert(arr, candle);
    for (const tf of BIG_TFS) {
      if (SLOW_TFS.has(tf) && !k.x) continue;
      const big = this.candles[tf].get(sym);
      if (big) upsert(big, rebuild(arr, candle.t, TF_MS[tf]));
    }
    this.emit('kline5m', sym, candle, k.x);
  }

  async fillGap(sym) {
    const arr = this.candles['5m'].get(sym);
    if (!arr) return;
    try {
      const fresh = await this.api.klines(sym, '5m', 12, 3);
      for (const c of fresh) upsert(arr, c);
      for (const tf of BIG_TFS) {
        const big = this.candles[tf].get(sym);
        if (big) for (const c of fresh) upsert(big, rebuild(arr, c.t, TF_MS[tf]));
      }
    } catch {}
  }

  async loadSymbol(sym, tf, priority = 0) {
    try {
      const c = await this.api.klines(sym, tf, HISTORY_LIMIT, priority);
      if (tf === '5m') {
        const p = this.pending5m.get(sym);
        if (p) { upsert(c, p); this.pending5m.delete(sym); }
      } else {
        const five = this.candles['5m'].get(sym);
        if (five?.length && c.length) upsert(c, rebuild(five, five[five.length - 1].t, TF_MS[tf]));
      }
      this.candles[tf].set(sym, c);
      this.progress.loaded[tf]++;
      if (tf === '1h') this.levels1h.set(sym, findLevels(c.slice(0, -1), { maxLevels: 8 }));
    } catch (e) {
      console.warn(`Не загрузил ${sym} ${tf}: ${e.message}`);
    }
  }

  /** Загрузка истории: сначала самые ликвидные монеты, чтобы скринер ожил быстрее. */
  async loadHistory() {
    const order = [...this.symbols.keys()].sort((a, b) => (this.tickers.get(b)?.v24 || 0) - (this.tickers.get(a)?.v24 || 0));
    for (const tf of HELD_TFS) {
      await Promise.all(order.map((s) => this.loadSymbol(s, tf, 1)));
      console.log(`История ${tf} загружена: ${this.progress.loaded[tf]} монет`);
      this.emit('historyLoaded', tf);
    }
    this.progress.ready = true;
    this.emit('ready');
  }

  refreshLevels() {
    for (const [sym, c] of this.candles['1h']) {
      if (c.length > 50) this.levels1h.set(sym, findLevels(c.slice(0, -1), { maxLevels: 8 }));
    }
  }

  /** Закрытые свечи ТФ (без формирующейся). */
  closed(sym, tf, now = Date.now()) {
    const arr = this.candles[tf].get(sym);
    if (!arr) return null;
    let end = arr.length;
    while (end > 0 && arr[end - 1].t + TF_MS[tf] > now) end--;
    return arr.slice(0, end);
  }

  computeMetrics() {
    const btc = this.candles['5m'].get('BTCUSDT');
    const btcRet = btc ? returns(btc, 48) : null;
    const btcRet24 = btc ? returns(btc, 288) : null;
    for (const [sym, info] of this.symbols) {
      const t = this.tickers.get(sym);
      if (!t) continue;
      const f = this.funding.get(sym);
      const m = { s: sym, p: t.p, mark: f?.mark || null, ch24: t.ch24, v24: t.v24, n24: t.n24, fund: f?.rate ?? null, tf: info.tradfi ? 1 : 0 };
      const c = this.candles['5m'].get(sym);
      if (c && c.length > 30) {
        const n = c.length, last = c[n - 1];
        const chg = (bars) => (c[n - bars] ? (last.c / c[n - bars].o - 1) * 100 : null);
        const vol = (bars) => { let s = 0; for (let i = Math.max(0, n - bars); i < n; i++) s += c[i].v; return s; };
        m.ch5 = chg(1); m.ch15 = chg(3); m.ch1h = chg(12); m.ch4h = chg(48);
        m.v5 = last.v; m.v15 = vol(3); m.v1h = vol(12);
        const atr = atrSeries(c.slice(-60), 14);
        m.natr = (atr[atr.length - 1] / last.c) * 100;
        let base = 0;
        for (let i = n - 22; i < n - 2; i++) base += c[i].v;
        base /= 20;
        m.spike = base ? Math.max(last.v, c[n - 2].v) / base : null;
        if (btcRet && sym !== 'BTCUSDT') m.corr = correlation(returns(c, 48), btcRet);
        else if (sym === 'BTCUSDT') m.corr = 1;
        // За 24 часа (288 пятиминуток): волатильность — стандартное отклонение доходностей, приведённое к суткам;
        // корреляция — с движениями BTC за те же сутки.
        if (n >= 200) {
          const r = returns(c, 288);
          let mu = 0;
          for (const x of r) mu += x;
          mu /= r.length;
          let v = 0;
          for (const x of r) v += (x - mu) ** 2;
          m.vol24 = Math.sqrt((v / r.length) * 288) * 100;
          m.corr24 = sym === 'BTCUSDT' ? 1 : btcRet24 ? correlation(r, btcRet24) : null;
        }
      }
      const lv = this.levels1h.get(sym);
      if (lv?.length) {
        let best = null;
        for (const L of lv) if (!best || Math.abs(L.price - t.p) < Math.abs(best.price - t.p)) best = L;
        m.lvl = ((best.price - t.p) / t.p) * 100;
        m.lvlP = best.price;
        m.lvlT = best.touches;
      }
      this.metrics.set(sym, m);
    }
    this.emit('metrics');
  }
}

/** Вставить/заменить свечу по времени, сохраняя порядок. */
export function upsert(arr, c) {
  if (!c) return;
  const n = arr.length;
  if (!n || c.t > arr[n - 1].t) {
    arr.push(c);
    if (arr.length > KEEP) arr.splice(0, arr.length - KEEP);
    return;
  }
  for (let i = n - 1; i >= 0 && i >= n - 50; i--) {
    if (arr[i].t === c.t) { arr[i] = c; return; }
    if (arr[i].t < c.t) { arr.splice(i + 1, 0, c); return; }
  }
}

/** Свеча старшего ТФ, собранная из свечей 5м её интервала. */
function rebuild(five, t, tfMs) {
  const b = Math.floor(t / tfMs) * tfMs;
  let agg = null;
  for (let i = five.length - 1; i >= 0; i--) {
    const k = five[i];
    if (k.t < b) break;
    if (k.t >= b + tfMs) continue;
    if (!agg) agg = { t: b, o: k.o, h: k.h, l: k.l, c: k.c, v: k.v, n: k.n || 0 };
    else {
      agg.o = k.o; // идём от конца, поэтому открытие — у самой ранней свечи
      if (k.h > agg.h) agg.h = k.h;
      if (k.l < agg.l) agg.l = k.l;
      agg.v += k.v; agg.n += k.n || 0;
    }
  }
  return agg;
}
