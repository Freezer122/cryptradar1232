// Автоматические горизонтальные уровни и трендовые (наклонные) линии.
// Свои алгоритмы: фракталы → кластеры по цене → оценка силы уровня.

import { atrSeries, findPivots } from './indicators.js';

/**
 * Горизонтальные уровни.
 * 1. Ищем фракталы двух масштабов (мелкие и крупные развороты).
 * 2. Склеиваем фракталы, лежащие ближе tolerance (≈0.3 ATR), в кластеры.
 * 3. Оцениваем кластер: число касаний, сила реакции цены, свежесть,
 *    смена роли (было сопротивление — стало поддержкой), штраф за «пробития телом».
 * 4. Отбираем лучшие, не допуская слишком близких друг к другу.
 *
 * Возвращает [{ price, kind: 'res'|'sup', touches, score, strength: 1..3, firstT, lastT, flip, pts }]
 * pts — сами развороты, из которых сложился уровень: [{ t, p, k: 'h'|'l' }] (по ним график ставит точки касаний).
 */
export function findLevels(c, opts = {}) {
  const n = c.length;
  if (n < 30) return [];
  const o = { minorWin: 3, majorWin: 8, tolAtr: 0.3, maxLevels: 10, maxDistAtr: 40, ...opts };
  const atr = atrSeries(c, 14);
  const price = c[n - 1].c;
  const A = atr[n - 1] || c[n - 1].h - c[n - 1].l || price * 0.005;
  const tol = Math.max(A * o.tolAtr, price * 0.0006);

  const minor = findPivots(c, o.minorWin, o.minorWin);
  const majorW = Math.max(o.minorWin + 1, Math.min(o.majorWin, Math.floor(n / 40)));
  const major = findPivots(c, majorW, majorW);
  const majorSet = new Set([...major.highs.map((p) => 'h' + p.i), ...major.lows.map((p) => 'l' + p.i)]);

  const pts = [];
  const add = (p, kind) => {
    const a = atr[p.i] || A;
    let far = 0;
    for (let k = p.i + 1; k < Math.min(n, p.i + 13); k++) {
      const d = kind === 'h' ? p.p - c[k].l : c[k].h - p.p;
      if (d > far) far = d;
    }
    pts.push({ i: p.i, p: p.p, kind, major: majorSet.has(kind + p.i), react: far / a });
  };
  minor.highs.forEach((p) => add(p, 'h'));
  minor.lows.forEach((p) => add(p, 'l'));

  // Абсолютные экстремумы окна — всегда кандидаты (если уже подтверждены справа).
  let hiI = 0, loI = 0;
  for (let i = 1; i < n; i++) {
    if (c[i].h >= c[hiI].h) hiI = i;
    if (c[i].l <= c[loI].l) loI = i;
  }
  if (hiI < n - o.minorWin && !pts.some((p) => p.kind === 'h' && p.i === hiI)) add({ i: hiI, p: c[hiI].h }, 'h');
  if (loI < n - o.minorWin && !pts.some((p) => p.kind === 'l' && p.i === loI)) add({ i: loI, p: c[loI].l }, 'l');

  pts.sort((a, b) => a.p - b.p);
  const clusters = [];
  for (const p of pts) {
    const last = clusters[clusters.length - 1];
    if (last && Math.abs(p.p - last.center) <= tol) {
      last.items.push(p);
      last.center = last.items.reduce((s, x) => s + x.p, 0) / last.items.length;
    } else {
      clusters.push({ center: p.p, items: [p] });
    }
  }

  const levels = [];
  for (const cl of clusters) {
    const items = cl.items.sort((a, b) => a.i - b.i);
    // Касания: разные развороты (не ближе 3 свечей друг к другу).
    let touches = 0, lastI = -99, majors = 0, maxReact = 0, hasH = false, hasL = false;
    const touchPts = [];
    for (const it of items) {
      if (it.i - lastI > 2) { touches++; touchPts.push({ t: c[it.i].t, p: it.p, k: it.kind }); }
      lastI = it.i;
      if (it.major) majors++;
      if (it.react > maxReact) maxReact = it.react;
      if (it.kind === 'h') hasH = true; else hasL = true;
    }
    const prices = items.map((x) => x.p).sort((a, b) => a - b);
    const lvl = prices[prices.length >> 1];
    const firstI = items[0].i;
    // Сколько раз тело свечи прошило уровень (уровень, который не держат, — шум).
    let crosses = 0;
    const eps = tol * 0.2;
    for (let k = firstI + 1; k < n; k++) {
      const lo = Math.min(c[k].o, c[k].c), hi = Math.max(c[k].o, c[k].c);
      if (lo < lvl - eps && hi > lvl + eps) crosses++;
    }
    const strongSingle = majors > 0 && maxReact >= 3;
    if (touches < 2 && !strongSingle) continue;
    if (crosses > Math.max(2, touches * 1.5)) continue;
    if (Math.abs(lvl - price) > o.maxDistAtr * A) continue;
    const recency = lastI / n;
    const score = touches * 2 + majors * 1.5 + Math.min(maxReact, 6) * 0.6 + (hasH && hasL ? 1.5 : 0) + recency * 2 - crosses * 0.8;
    levels.push({
      price: lvl,
      kind: lvl >= price ? 'res' : 'sup',
      touches,
      score,
      flip: hasH && hasL,
      firstT: c[firstI].t,
      lastT: c[lastI].t,
      firstI,
      lastI,
      pts: touchPts,
    });
  }

  levels.sort((a, b) => b.score - a.score);
  const picked = [];
  for (const L of levels) {
    if (picked.length >= o.maxLevels) break;
    if (picked.some((p) => Math.abs(p.price - L.price) < tol * 2)) continue;
    picked.push(L);
  }
  if (picked.length) {
    const max = picked[0].score;
    for (const L of picked) L.strength = L.score >= max * 0.75 || L.touches >= 4 ? 3 : L.score >= max * 0.45 ? 2 : 1;
  }
  return picked.sort((a, b) => b.price - a.price);
}

/**
 * Непробитые хаи и лои: локальные максимумы (минимумы), выше (ниже) которых цена с тех пор ни разу не заходила.
 * Разворот засчитывается, если он — крайняя точка span свечей слева и справа. Непробитые хаи идут «лесенкой» вниз
 * от самого высокого к цене, лои — вверх; берём ближайшие к цене и самый дальний (экстремум всего окна),
 * без слишком близких друг к другу (ближе ~0.5 ATR).
 *
 * c — свечи (последняя может быть ещё не закрыта: она тоже «пробивает»).
 * Возвращает [{ t, p, kind: 'hi'|'lo' }].
 */
export function findExtremes(c, opts = {}) {
  const n = c.length;
  if (n < 30) return [];
  const o = { span: Math.max(5, Math.round(n / 50)), near: 2, ...opts };
  const atr = atrSeries(c, 14);
  const A = atr[n - 1] || Math.abs(c[n - 1].h - c[n - 1].l) || c[n - 1].c * 0.01;
  // Максимум highs и минимум lows правее каждой свечи — чтобы за один проход знать, пробит ли разворот.
  const maxR = new Array(n), minR = new Array(n);
  let mx = -Infinity, mn = Infinity;
  for (let i = n - 1; i >= 0; i--) { maxR[i] = mx; minR[i] = mn; mx = Math.max(mx, c[i].h); mn = Math.min(mn, c[i].l); }
  const his = [], los = [];
  for (let i = o.span; i < n - o.span; i++) {
    let isH = true, isL = true;
    for (let j = i - o.span; j <= i + o.span && (isH || isL); j++) {
      if (j === i) continue;
      if (c[j].h > c[i].h || (j < i && c[j].h === c[i].h)) isH = false;
      if (c[j].l < c[i].l || (j < i && c[j].l === c[i].l)) isL = false;
    }
    if (isH && maxR[i] <= c[i].h) his.push({ t: c[i].t, p: c[i].h, kind: 'hi' });
    if (isL && minR[i] >= c[i].l) los.push({ t: c[i].t, p: c[i].l, kind: 'lo' });
  }
  const pick = (list) => { // list: от самого дальнего к ближайшему к цене
    const out = [];
    const far = list[0];
    for (let i = list.length - 1; i >= 0 && out.length < o.near; i--) {
      if (out.every((x) => Math.abs(x.p - list[i].p) > A * 0.5)) out.push(list[i]);
    }
    if (far && out.every((x) => Math.abs(x.p - far.p) > A * 0.5)) out.push(far);
    return out;
  };
  return [...pick(his), ...pick(los)];
}

/** Значение наклонной линии на индексе свечи i. */
export function lineValue(line, i) {
  return line.p1 + line.slope * (i - line.i1);
}

/**
 * Трендовые линии.
 * Перебираем пары фракталов (минимумы → поддержка, максимумы → сопротивление).
 * Между опорными точками цена не заходила за линию даже хвостом (допуск — доли ATR): иначе линия проведена «сквозь»
 * свечи, и это уже не наклонка. После второй точки первое закрытие за линией или глубокий прокол хвостом — пробой:
 * старая линия гаснет, а новая строится по свежим разворотам.
 *
 * Возвращает [{ kind: 'sup'|'res', i1, p1, slope, touches, breakI, endI, t1, tEnd, pEnd, score }]
 */
export function findTrendlines(c, opts = {}) {
  const n = c.length;
  if (n < 40) return [];
  const o = { win: 4, maxPivots: 12, tolAtr: 0.25, poke: 0.08, minTouches: 3, maxLines: 2, lookback: 300, keepBroken: 6, maxDistAtr: 2.5, ...opts };
  const atr = atrSeries(c, 14);
  const price = c[n - 1].c;
  const A = atr[n - 1] || price * 0.005;
  const tol = Math.max(A * o.tolAtr, price * 0.0005); // касание: цена подошла к линии ближе tol
  const start = Math.max(0, n - o.lookback);
  const piv = findPivots(c, o.win, o.win);
  const found = [];

  for (const kind of ['sup', 'res']) {
    const list = (kind === 'sup' ? piv.lows : piv.highs).filter((p) => p.i >= start).slice(-o.maxPivots);
    for (let x = 0; x < list.length; x++) {
      for (let y = x + 1; y < list.length; y++) {
        const a = list[x], b = list[y];
        if (b.i - a.i < o.win * 2) continue;
        const slope = (b.p - a.p) / (b.i - a.i);
        if (Math.abs(slope) > A * 0.6) continue; // слишком крутая
        if (Math.abs(slope) * (n - a.i) < tol * 1.5) continue; // почти горизонталь — это уровень, не наклонка
        let ok = true, touches = 0, lastTouch = -10, breakI = -1;
        for (let k = a.i; k < n; k++) {
          const lv = a.p + slope * (k - a.i);
          const bar = c[k];
          // Насколько свеча зашла за линию (в сторону пробоя): хвостом и закрытием.
          const wick = kind === 'sup' ? lv - bar.l : bar.h - lv;
          const close = kind === 'sup' ? lv - bar.c : bar.c - lv;
          const poke = Math.max(atr[k] || A, 0) * o.poke + Math.abs(lv) * 0.0003; // «задела» линию — не пробой
          if (k <= b.i) {
            if (wick > poke) { ok = false; break; } // между опорными точками линия должна быть чистой
          } else if (close > poke || wick > tol) { breakI = k; break; }
          if (wick > -tol) { if (k - lastTouch > 2) touches++; lastTouch = k; }
        }
        if (!ok || touches < o.minTouches) continue;
        if (breakI >= 0 && breakI < n - o.keepBroken) continue;
        if (breakI < 0 && Math.abs(a.p + slope * (n - 1 - a.i) - price) > o.maxDistAtr * A) continue; // ушла далеко от цены
        const endI = breakI >= 0 ? breakI : n - 1;
        const score = touches * 3 + ((endI - a.i) / n) * 3 + (lastTouch / n) * 4 - (breakI >= 0 ? 2 : 0);
        found.push({ kind, i1: a.i, i2: b.i, p1: a.p, slope, touches, breakI, endI, lastTouch, score });
      }
    }
  }

  found.sort((a, b) => b.score - a.score);
  const out = [];
  const count = { sup: 0, res: 0, supB: 0, resB: 0 };
  for (const L of found) {
    const broken = L.breakI >= 0;
    const key = L.kind + (broken ? 'B' : '');
    if (count[key] >= (broken ? 1 : o.maxLines)) continue;
    const similar = out.some((p) => p.kind === L.kind && (
      p.i1 === L.i1 || p.i2 === L.i2 || p.i1 === L.i2 || p.i2 === L.i1 ||
      (Math.abs(lineValue(p, n - 1) - lineValue(L, n - 1)) < tol * 2.5 && Math.abs(p.slope - L.slope) < A * 0.05)));
    if (similar) continue;
    count[key]++;
    out.push(L);
  }
  for (const L of out) {
    L.t1 = c[L.i1].t;
    L.tEnd = c[L.endI].t;
    L.pEnd = lineValue(L, L.endI);
  }
  return out;
}
