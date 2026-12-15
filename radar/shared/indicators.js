// Базовые индикаторы. Общий код: работает и на сервере (Node), и в браузере.
// Свеча: { t: время открытия (мс), o, h, l, c, v: объём в $, n: число сделок }

export const TF_MS = {
  '1m': 60e3, '3m': 180e3, '5m': 300e3, '15m': 900e3, '30m': 1800e3,
  '1h': 3600e3, '2h': 7200e3, '4h': 14400e3, '1d': 86400e3,
};

export const TF_LABEL = { '1m': '1м', '5m': '5м', '15m': '15м', '1h': '1ч', '4h': '4ч', '1d': '1д' };

/** ATR по Уайлдеру. Возвращает массив той же длины. */
export function atrSeries(c, period = 14) {
  const out = new Array(c.length).fill(0);
  if (!c.length) return out;
  let prev = c[0].h - c[0].l;
  out[0] = prev;
  for (let i = 1; i < c.length; i++) {
    const tr = Math.max(c[i].h - c[i].l, Math.abs(c[i].h - c[i - 1].c), Math.abs(c[i].l - c[i - 1].c));
    prev = i < period ? (prev * i + tr) / (i + 1) : (prev * (period - 1) + tr) / period;
    out[i] = prev;
  }
  return out;
}

export function emaSeries(values, period) {
  const out = new Array(values.length).fill(0);
  if (!values.length) return out;
  const k = 2 / (period + 1);
  out[0] = values[0];
  for (let i = 1; i < values.length; i++) out[i] = values[i] * k + out[i - 1] * (1 - k);
  return out;
}

export function avg(arr, from, to) {
  from = Math.max(0, from);
  if (to <= from) return 0;
  let s = 0;
  for (let i = from; i < to; i++) s += arr[i];
  return s / (to - from);
}

export function median(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Фракталы (локальные экстремумы). Пивот подтверждается только когда справа есть `right` свечей,
 * поэтому пивоты никогда не «перерисовываются».
 */
export function findPivots(c, left = 3, right = 3) {
  const highs = [], lows = [];
  for (let i = left; i < c.length - right; i++) {
    let isH = true, isL = true;
    const h = c[i].h, l = c[i].l;
    for (let k = i - left; k <= i + right; k++) {
      if (k === i) continue;
      if (c[k].h > h || (k > i && c[k].h === h)) isH = false;
      if (c[k].l < l || (k > i && c[k].l === l)) isL = false;
      if (!isH && !isL) break;
    }
    if (isH) highs.push({ i, p: h });
    if (isL) lows.push({ i, p: l });
  }
  return { highs, lows };
}

/** Корреляция Пирсона двух рядов доходностей одинаковой длины. */
export function correlation(a, b) {
  const n = Math.min(a.length, b.length);
  if (n < 5) return 0;
  let sa = 0, sb = 0;
  for (let i = 0; i < n; i++) { sa += a[i]; sb += b[i]; }
  const ma = sa / n, mb = sb / n;
  let cov = 0, va = 0, vb = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i] - ma, db = b[i] - mb;
    cov += da * db; va += da * da; vb += db * db;
  }
  return va && vb ? cov / Math.sqrt(va * vb) : 0;
}

export function returns(c, count) {
  const out = [];
  const from = Math.max(1, c.length - count);
  for (let i = from; i < c.length; i++) out.push(c[i - 1].c ? c[i].c / c[i - 1].c - 1 : 0);
  return out;
}

/** Свеча закрыта? */
export function isClosed(candle, tf, now = Date.now()) {
  return candle.t + TF_MS[tf] <= now;
}

/** Агрегирует младшие свечи в старший таймфрейм (например, 5м → 15м). */
export function aggregate(candles, tfMs) {
  const out = [];
  let cur = null;
  for (const k of candles) {
    const b = Math.floor(k.t / tfMs) * tfMs;
    if (!cur || cur.t !== b) {
      cur = { t: b, o: k.o, h: k.h, l: k.l, c: k.c, v: k.v, n: k.n || 0 };
      out.push(cur);
    } else {
      if (k.h > cur.h) cur.h = k.h;
      if (k.l < cur.l) cur.l = k.l;
      cur.c = k.c; cur.v += k.v; cur.n += k.n || 0;
    }
  }
  return out;
}

export function fmtPrice(p) {
  if (p == null || !isFinite(p)) return '—';
  const a = Math.abs(p);
  const d = a >= 1000 ? 1 : a >= 100 ? 2 : a >= 1 ? 4 : a >= 0.01 ? 5 : a >= 0.0001 ? 7 : 9;
  return p.toFixed(d);
}

export function fmtUsd(v) {
  if (v == null || !isFinite(v)) return '—';
  const a = Math.abs(v);
  if (a >= 1e9) return (v / 1e9).toFixed(2) + 'B$';
  if (a >= 1e6) return (v / 1e6).toFixed(a >= 1e8 ? 0 : 1) + 'M$';
  if (a >= 1e3) return (v / 1e3).toFixed(a >= 1e5 ? 0 : 1) + 'K$';
  return v.toFixed(0) + '$';
}
