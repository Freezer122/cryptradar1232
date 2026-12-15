// Плотности: крупные лимитные заявки в стакане.
// Сканер по кругу обходит самые ликвидные монеты и запоминает, сколько живёт каждая заявка.

export function computeDensities(depth, price, vol1h, cfg) {
  const maxDist = cfg.maxDist / 100;
  const all = [];
  const take = (rows, side) => {
    for (const [ps, qs] of rows) {
      const p = +ps, usd = p * +qs;
      const dist = (p - price) / price;
      if (Math.abs(dist) > maxDist) continue;
      all.push({ price: p, side, usd, dist: dist * 100 });
    }
  };
  take(depth.bids || [], 'bid');
  take(depth.asks || [], 'ask');
  if (!all.length) return [];
  const avgUsd = all.reduce((s, x) => s + x.usd, 0) / all.length;
  const threshold = Math.max(cfg.minUsd, avgUsd * cfg.mult, (vol1h || 0) * (cfg.volPct / 100));
  const perSec = (vol1h || 0) / 3600;
  return all
    .filter((x) => x.usd >= threshold)
    .map((x) => ({ ...x, eat: perSec ? x.usd / perSec / 60 : null })) // минут на «разъедание» при текущем объёме
    .sort((a, b) => b.usd - a.usd)
    .slice(0, 12);
}

export class DensityScanner {
  constructor(api, market, getCfg) {
    this.api = api;
    this.market = market;
    this.getCfg = getCfg;
    this.data = new Map();   // sym → { ts, list }
    this.born = new Map();   // `${sym}|${side}|${price}` → время появления
    this.idx = 0;
    this.cache = new Map();  // свежий стакан для графика: sym → { ts, promise }
  }

  start() {
    const tick = async () => {
      const cfg = this.getCfg();
      try { await this.scanNext(cfg); } catch {}
      setTimeout(tick, cfg.rateMs);
    };
    tick();
  }

  rotation(cfg) {
    return [...this.market.tickers.entries()]
      .filter(([s]) => !this.market.symbols.get(s)?.tradfi)
      .sort((a, b) => b[1].v24 - a[1].v24)
      .slice(0, cfg.topN)
      .map(([s]) => s);
  }

  async scanNext(cfg) {
    const list = this.rotation(cfg);
    if (!list.length) return;
    const sym = list[this.idx++ % list.length];
    const depth = await this.api.depth(sym, 500, 0);
    this.store(sym, depth, cfg);
  }

  store(sym, depth, cfg) {
    const price = this.market.tickers.get(sym)?.p;
    if (!price) return [];
    const vol1h = this.market.metrics.get(sym)?.v1h;
    const now = Date.now();
    const list = computeDensities(depth, price, vol1h, cfg);
    const alive = new Set();
    for (const d of list) {
      const key = `${sym}|${d.side}|${d.price}`;
      alive.add(key);
      if (!this.born.has(key)) this.born.set(key, now);
      d.since = this.born.get(key);
    }
    for (const key of this.born.keys()) if (key.startsWith(sym + '|') && !alive.has(key)) this.born.delete(key);
    const prev = this.data.get(sym);
    this.data.set(sym, { ts: now, list });
    // Новые крупные плотности — событие для оповещений.
    const prevKeys = new Set((prev?.list || []).map((d) => d.side + d.price));
    for (const d of list) if (!prevKeys.has(d.side + d.price) && prev) this.market.emit('density', sym, d);
    return list;
  }

  /** Свежий стакан для открытого графика (кэш 4 секунды). */
  async fresh(sym, cfg) {
    const c = this.cache.get(sym);
    if (c && Date.now() - c.ts < 4000) return c.promise;
    const promise = this.api.depth(sym, 1000, 10).then((depth) => ({ densities: this.store(sym, depth, cfg) }));
    this.cache.set(sym, { ts: Date.now(), promise });
    promise.catch(() => this.cache.delete(sym));
    return promise;
  }

  /** Все плотности рынка (для карты и скринера). */
  all(maxAgeMs = 5 * 60000) {
    const out = [];
    const now = Date.now();
    for (const [sym, { ts, list }] of this.data) {
      if (now - ts > maxAgeMs) continue;
      const price = this.market.tickers.get(sym)?.p;
      for (const d of list) {
        out.push({ s: sym, ...d, dist: price ? ((d.price - price) / price) * 100 : d.dist, age: now - d.since });
      }
    }
    return out;
  }
}
