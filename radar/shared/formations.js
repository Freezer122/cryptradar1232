// Детектор формаций. Сигнал считается только по ЗАКРЫТОЙ свече — без перерисовки.
// Уровни и наклонные для свечи j строятся по данным ДО неё (c[0..j-1]), без заглядывания в будущее.
// Каждый сигнал сразу получает план сделки: вход, стоп по структуре и три тейка. С подтверждением (opts.confirm)
// сделка открывается не сразу, а по закрытию следующей свечи — если она закрылась в сторону сделки и не задела стоп
// (на истории так входов вдвое меньше, а в плюсе 40–45% против 27%). Дальше сделка
// сопровождается по свечам: части по 1/3 на TP1, TP2, TP3; стоп переносится по правилу mgmt:
//   'tp2' (по умолчанию) — после TP2 стоп в безубыток; 'tp1' — после TP1 в безубыток, после TP2 на TP1; 'none' — не двигать.

import { atrSeries, emaSeries, findPivots, median, fmtPrice, TF_MS, TF_LABEL } from './indicators.js';
import { findLevels, findTrendlines, lineValue } from './levels.js';

export const FORMATION_TYPES = {
  breakout:        { name: 'Пробой уровня',        icon: '⤒' },
  retest:          { name: 'Ретест уровня',        icon: '↺' },
  false_breakout:  { name: 'Ложный пробой',        icon: '⚡' },
  bounce:          { name: 'Отскок от уровня',     icon: '⤓' },
  tl_break:        { name: 'Пробой наклонной',     icon: '⟋' },
  tl_bounce:       { name: 'Отскок от наклонной',  icon: '⟍' },
  structure_break: { name: 'Слом структуры',       icon: '⇄' },
  range_breakout:  { name: 'Выход из флета',       icon: '▭' },
  volume_spike:    { name: 'Всплеск объёма',       icon: '▮' },
  impulse:         { name: 'Импульс',              icon: '➚' },
  density_bounce:  { name: 'Отскок от плотности',  icon: '◉' },
  // Не сигнал детектора: сделку открыл администратор (вход, стоп и тейки — его). В настройках детектора её нет.
  manual:          { name: 'Ручная сделка',        icon: '✍', manual: true },
};

/** Индикаторы, которые считаются один раз на весь ряд (без заглядывания: значение i зависит только от 0..i). */
export function prepSeries(c) {
  const closes = c.map((k) => k.c);
  return { atr: atrSeries(c, 14), ema20: emaSeries(closes, 20), ema50: emaSeries(closes, 50) };
}

/** Окно истории, по которому строятся уровни (столько свечей держит сервер вживую). */
export const WINDOW = 300;

/** Уровни, наклонные и свинги по данным до свечи j (не включая её), по последним WINDOW свечам. */
export function buildContext(c, j, htf = null) {
  const o = Math.max(0, j - WINDOW);
  const past = c.slice(o, j);
  const lines = findTrendlines(past, { keepBroken: 0 });
  for (const L of lines) {
    L.i1 += o; L.i2 += o; L.endI += o; L.lastTouch += o;
    if (L.breakI >= 0) L.breakI += o;
  }
  const sw = findPivots(past, 3, 3);
  const shift = (a) => a.map((p) => ({ i: p.i + o, p: p.p }));
  return {
    levels: findLevels(past, { maxLevels: 12 }).filter((L) => L.touches >= 2),
    lines,
    swings: { highs: shift(sw.highs), lows: shift(sw.lows) },
    htf: htf || { levels: [], trend: 'flat' },
  };
}

/** Старшие таймфреймы: их уровни служат и опорой для сигнала, и целями (тейками). */
export const HTF_OF = { '5m': ['1h', '4h'], '15m': ['1h', '4h'], '1h': ['4h', '1d'], '4h': ['1d'], '1d': [] };

/** Уровни и тренд старших ТФ. map: { '4h': закрытые свечи, '1d': закрытые свечи }. */
export function htfContext(map) {
  const levels = [];
  let trend = null;
  for (const [tf, c] of Object.entries(map)) {
    if (!c || c.length < 40) continue;
    const w = c.slice(-WINDOW);
    for (const L of findLevels(w, { maxLevels: 14, maxDistAtr: 30 })) levels.push({ ...L, tf });
    if (trend == null) {
      const e20 = emaSeries(w.map((k) => k.c), 20), e50 = emaSeries(w.map((k) => k.c), 50), n = w.length - 1;
      const last = w[n].c;
      trend = e20[n] > e50[n] && last > e50[n] ? 'up' : e20[n] < e50[n] && last < e50[n] ? 'down' : 'flat';
    }
  }
  return { levels, trend: trend || 'flat' };
}

/** Уровни ТФ сигнала + уровни старших ТФ. Совпадающие помечаются htf (совпадение со старшим ТФ). */
function mergeLevels(tfLevels, htfLevels, A, price) {
  const out = tfLevels.map((L) => ({ ...L, htf: null }));
  for (const H of htfLevels) {
    if (Math.abs(H.price - price) > 60 * A) continue;
    const near = out.find((L) => Math.abs(L.price - H.price) <= 0.6 * A);
    if (near) { if (!near.htf) near.htf = H.tf; near.touches = Math.max(near.touches, H.touches); }
    else out.push({ price: H.price, touches: H.touches, score: H.score, strength: H.strength, htf: H.tf, kind: H.kind });
  }
  return out;
}
const isStrong = (L) => L.touches >= 3 || L.strength >= 3 || !!L.htf;

function trendOf(prep, j) {
  const f = prep.ema20[j], s = prep.ema50[j], s10 = prep.ema50[Math.max(0, j - 10)];
  if (f > s && s > s10) return 'up';
  if (f < s && s < s10) return 'down';
  return 'flat';
}
const TREND_TXT = { up: 'восходящий', down: 'нисходящий', flat: 'боковик' };

/** Тренд на ещё не закрытой свече j: EMA досчитываются по текущей цене (prep — только по закрытым свечам). */
export function trendWith(prep, j, close) {
  const f = prep.ema20[j - 1] + (2 / 21) * (close - prep.ema20[j - 1]);
  const s = prep.ema50[j - 1] + (2 / 51) * (close - prep.ema50[j - 1]);
  const s10 = prep.ema50[Math.max(0, j - 10)];
  if (f > s && s > s10) return 'up';
  if (f < s && s < s10) return 'down';
  return 'flat';
}

/**
 * Ищет формации на свече j. opts: { enabled?: Set, densities?: [{price, side, usd}], tpAtr, slAtr }
 * Возвращает [{ type, dir, t, entry, stop, take, atr, vr, level?, desc }]
 */
export function detectAt(c, j, prep, ctx, opts = {}) {
  if (j < 60 || j >= c.length) return [];
  const bar = c[j], prev = c[j - 1];
  const A = prep.atr[j - 1];
  if (!A || !bar.c) return [];
  const range = bar.h - bar.l || 1e-12;
  const body = Math.abs(bar.c - bar.o);
  const bull = bar.c > bar.o, bear = bar.c < bar.o;
  const pos = (bar.c - bar.l) / range; // 0 = закрытие у минимума, 1 = у максимума
  let vs = 0;
  for (let k = j - 20; k < j; k++) vs += c[k].v;
  // Свеча ещё формируется (opts.partial — прошедшая доля её времени): объём пересчитываем на полную свечу,
  // но не раньше чем с четверти — иначе первые минуты дают случайные «всплески».
  const frac = opts.partial ? Math.max(0.25, Math.min(1, opts.partial)) : 1;
  const vr = vs ? bar.v / frac / (vs / 20) : 1;
  // opts.diag — массив для разбора: туда пишутся все найденные формации, которые не стали сделкой, с причиной.
  // В этом режиме ищутся и выключенные в настройках типы — чтобы было видно, что детектор их тоже видит.
  const on = (t) => !opts.enabled || opts.enabled.has(t) || !!opts.diag;
  const trend = opts.trend || trendOf(prep, j);
  const out = [];
  const buf = 0.1 * A;
  // stop — цена стопа по структуре графика, why — почему он именно там.
  // L — уровень, от которого сигнал (для оценки качества).
  const push = (type, dir, level, desc, stop, why, L = null) => out.push({ type, dir, t: bar.t, level, desc, vr, trend, stop0: stop, stopWhy: why, L });
  const P = fmtPrice;
  const vtxt = `объём ×${vr.toFixed(1)} к среднему`;
  const lv = mergeLevels(ctx.levels, ctx.htf?.levels || [], A, bar.c);
  const strong = lv.filter(isStrong);
  // Две отдельные формы — так их находит словарь переводов.
  const lvTxt = (L) => (L.htf ? `${P(L.price)} (${L.touches} касан., уровень ${TF_LABEL[L.htf] || L.htf})` : `${P(L.price)} (${L.touches} касан.)`);
  // Цена подошла к уровню издалека (а не болтается около него)?
  const cameFrom = (lvl, side, dist = 1) => {
    for (let k = j - 2; k >= Math.max(0, j - 15); k--) {
      const d = side === 'above' ? c[k].l - lvl : lvl - c[k].h;
      if (d >= dist * A) return true;
    }
    return false;
  };
  const withTrend = (dir) => (dir === 'long' ? trend !== 'down' : trend !== 'up');

  // 1. Пробой уровня
  if (on('breakout') && vr >= 1.5 && body >= 0.6 * A) {
    let best = null, dir = null;
    for (const L of strong) {
      if (bull && pos >= 0.6 && prev.c <= L.price + 0.05 * A && bar.c > L.price + 0.15 * A && (!best || L.score > best.score)) { best = L; dir = 'long'; }
      if (bear && pos <= 0.4 && prev.c >= L.price - 0.05 * A && bar.c < L.price - 0.15 * A && (!best || L.score > best.score)) { best = L; dir = 'short'; }
    }
    if (best && withTrend(dir)) push('breakout', dir, best.price,
      `Закрытие ${dir === 'long' ? 'выше сопротивления' : 'ниже поддержки'} ${lvTxt(best)}, ${vtxt}.`,
      dir === 'long' ? Math.min(best.price, bar.l) - 0.3 * A : Math.max(best.price, bar.h) + 0.3 * A,
      dir === 'long' ? `под минимум свечи пробоя ${P(bar.l)} и пробитый уровень ${P(best.price)}` : `над максимум свечи пробоя ${P(bar.h)} и пробитый уровень ${P(best.price)}`, best);
  }

  // 2. Ложный пробой (закол)
  if (on('false_breakout')) {
    let best = null, dir = null;
    for (const L of lv) {
      const upWick = bar.h - Math.max(bar.o, bar.c), dnWick = Math.min(bar.o, bar.c) - bar.l;
      if (prev.c < L.price && bar.h > L.price + 0.2 * A && bar.c < L.price - 0.1 * A && upWick >= 0.5 * range && cameFrom(L.price, 'below', 0.8) && (!best || L.score > best.score)) { best = L; dir = 'short'; }
      if (prev.c > L.price && bar.l < L.price - 0.2 * A && bar.c > L.price + 0.1 * A && dnWick >= 0.5 * range && cameFrom(L.price, 'above', 0.8) && (!best || L.score > best.score)) { best = L; dir = 'long'; }
    }
    if (best) push('false_breakout', dir, best.price,
      `Цена прокололась ${dir === 'short' ? 'выше' : 'ниже'} уровня ${lvTxt(best)} и вернулась обратно — сбор стопов.`,
      dir === 'short' ? bar.h + buf : bar.l - buf, dir === 'short' ? `за вершину закола ${P(bar.h)}` : `за дно закола ${P(bar.l)}`, best);
  }

  // 3. Отскок от уровня
  if (on('bounce')) {
    let best = null, dir = null;
    for (const L of strong) {
      if (bull && pos >= 0.6 && prev.c > L.price && cameFrom(L.price, 'above') && bar.l <= L.price + 0.3 * A && bar.l >= L.price - 0.15 * A && bar.c >= L.price + 0.3 * A && (!best || L.score > best.score)) { best = L; dir = 'long'; }
      if (bear && pos <= 0.4 && prev.c < L.price && cameFrom(L.price, 'below') && bar.h >= L.price - 0.3 * A && bar.h <= L.price + 0.15 * A && bar.c <= L.price - 0.3 * A && (!best || L.score > best.score)) { best = L; dir = 'short'; }
    }
    if (best) push('bounce', dir, best.price,
      `Касание ${dir === 'long' ? 'поддержки' : 'сопротивления'} ${lvTxt(best)} и разворотная свеча.`,
      dir === 'long' ? Math.min(bar.l, best.price) - buf : Math.max(bar.h, best.price) + buf,
      `за ${dir === 'long' ? 'минимум' : 'максимум'} касания уровня`, best);
  }

  // 4. Ретест уровня после пробоя
  if (on('retest')) {
    let found = null;
    for (const L of strong) {
      for (let k = j - 3; k >= Math.max(2, j - 25) && !found; k--) {
        const up = c[k].c > L.price + 0.15 * A && c[k - 1].c <= L.price + 0.05 * A;
        const dn = c[k].c < L.price - 0.15 * A && c[k - 1].c >= L.price - 0.05 * A;
        if (!up && !dn) continue;
        let held = true, ext = up ? -Infinity : Infinity;
        for (let m = k + 1; m < j; m++) {
          if (up && c[m].c < L.price - 0.1 * A) held = false;
          if (dn && c[m].c > L.price + 0.1 * A) held = false;
          ext = up ? Math.max(ext, c[m].h) : Math.min(ext, c[m].l);
        }
        if (!held) break;
        if (up && ext >= L.price + 1.2 * A && bull && bar.l <= L.price + 0.35 * A && bar.l >= L.price - 0.3 * A && bar.c > L.price + 0.2 * A) found = { L, dir: 'long', ago: j - k };
        if (dn && ext <= L.price - 1.2 * A && bear && bar.h >= L.price - 0.35 * A && bar.h <= L.price + 0.3 * A && bar.c < L.price - 0.2 * A) found = { L, dir: 'short', ago: j - k };
        break;
      }
      if (found) break;
    }
    if (found && withTrend(found.dir)) push('retest', found.dir, found.L.price,
      found.dir === 'long'
        ? `Пробой вверх ${lvTxt(found.L)} ${found.ago} св. назад; цена вернулась к уровню сверху и удержалась над ним.`
        : `Пробой вниз ${lvTxt(found.L)} ${found.ago} св. назад; цена вернулась к уровню снизу и не смогла подняться выше него.`,
      found.dir === 'long' ? Math.min(bar.l, found.L.price) - buf : Math.max(bar.h, found.L.price) + buf,
      `за ${found.dir === 'long' ? 'минимум' : 'максимум'} ретеста и уровень`, found.L);
  }

  // 5–6. Наклонные: пробой и отскок
  for (const line of ctx.lines) {
    if (line.breakI >= 0) continue;
    const lv = lineValue(line, j), lvp = lineValue(line, j - 1);
    const lvBack = (k) => lineValue(line, k);
    const approached = (above) => {
      for (let k = j - 2; k >= j - 12; k--) if ((above ? c[k].l - lvBack(k) : lvBack(k) - c[k].h) >= A) return true;
      return false;
    };
    if (line.kind === 'res') {
      if (on('tl_break') && bull && vr >= 1.3 && withTrend('long') && prev.c <= lvp + 0.05 * A && bar.c > lv + 0.15 * A)
        push('tl_break', 'long', lv, `Пробой нисходящей наклонной сопротивления (${line.touches} касан.), ${vtxt}.`, lv - 0.3 * A, 'за пробитую наклонную');
      else if (on('tl_bounce') && line.touches >= 4 && j - line.lastTouch >= 5 && bear && pos <= 0.4 && approached(false) && prev.c < lvp && bar.h >= lv - 0.3 * A && bar.h <= lv + 0.2 * A && bar.c <= lv - 0.3 * A)
        push('tl_bounce', 'short', lv, `Отбой от наклонной сопротивления (${line.touches} касан.).`, Math.max(bar.h, lv) + buf, 'за максимум касания наклонной');
    } else {
      if (on('tl_break') && bear && vr >= 1.3 && withTrend('short') && prev.c >= lvp - 0.05 * A && bar.c < lv - 0.15 * A)
        push('tl_break', 'short', lv, `Пробой восходящей наклонной поддержки (${line.touches} касан.), ${vtxt}.`, lv + 0.3 * A, 'за пробитую наклонную');
      else if (on('tl_bounce') && line.touches >= 4 && j - line.lastTouch >= 5 && bull && pos >= 0.6 && approached(true) && prev.c > lvp && bar.l <= lv + 0.3 * A && bar.l >= lv - 0.2 * A && bar.c >= lv + 0.3 * A)
        push('tl_bounce', 'long', lv, `Отскок от наклонной поддержки (${line.touches} касан.).`, Math.min(bar.l, lv) - buf, 'за минимум касания наклонной');
    }
  }

  // 7. Слом структуры (смена характера движения)
  if (on('structure_break')) {
    const H = ctx.swings.highs.slice(-2), L = ctx.swings.lows.slice(-2);
    if (H.length === 2 && L.length === 2) {
      const down = H[1].p < H[0].p && L[1].p < L[0].p;
      const up = H[1].p > H[0].p && L[1].p > L[0].p;
      const extreme = (from, key) => {
        let v = key === 'l' ? Infinity : -Infinity;
        for (let m = from; m <= j; m++) v = key === 'l' ? Math.min(v, c[m].l) : Math.max(v, c[m].h);
        return v;
      };
      const firstClose = (lvl, above, from) => {
        for (let m = from + 1; m < j; m++) if (above ? c[m].c > lvl : c[m].c < lvl) return false;
        return true;
      };
      if (down && bull && vr >= 1.2 && j - H[1].i <= 40 && prev.c <= H[1].p && bar.c > H[1].p + 0.1 * A && firstClose(H[1].p, true, H[1].i))
        push('structure_break', 'long', H[1].p, `Нисходящая структура (ниже максимумы и минимумы) сломана закрытием выше ${P(H[1].p)}.`,
          extreme(H[1].i, 'l') - buf, 'под последний минимум перед сломом');
      if (up && bear && vr >= 1.2 && j - L[1].i <= 40 && prev.c >= L[1].p && bar.c < L[1].p - 0.1 * A && firstClose(L[1].p, false, L[1].i))
        push('structure_break', 'short', L[1].p, `Восходящая структура (выше максимумы и минимумы) сломана закрытием ниже ${P(L[1].p)}.`,
          extreme(L[1].i, 'h') + buf, 'над последним максимумом перед сломом');
    }
  }

  // 8. Выход из флета (проторговки)
  if (on('range_breakout') && j > 130 && vr >= 1.5) {
    let rh = -Infinity, rl = Infinity;
    for (let k = j - 20; k < j; k++) { rh = Math.max(rh, c[k].h); rl = Math.min(rl, c[k].l); }
    const ranges = [];
    for (let k = j - 120; k < j - 20; k++) ranges.push(c[k].h - c[k].l);
    const typical = median(ranges);
    if (typical && rh - rl <= typical * 3.8 && rh - rl <= bar.c * 0.04) {
      if (bull && pos >= 0.6 && bar.c > rh + 0.1 * A) push('range_breakout', 'long', rh, `Флет 20 свечей (${P(rl)}–${P(rh)}) пробит вверх, ${vtxt}.`, rh - 0.3 * A, 'за верхнюю границу флета');
      if (bear && pos <= 0.4 && bar.c < rl - 0.1 * A) push('range_breakout', 'short', rl, `Флет 20 свечей (${P(rl)}–${P(rh)}) пробит вниз, ${vtxt}.`, rl + 0.3 * A, 'за нижнюю границу флета');
    }
  }

  // 9. Всплеск объёма
  if (on('volume_spike') && vr >= 4 && body >= 0.8 * A) {
    const mid = (bar.h + bar.l) / 2;
    if (bull && pos >= 0.65) push('volume_spike', 'long', null, `Аномальный объём ×${vr.toFixed(1)} и сильная зелёная свеча.`, mid - buf, 'за середину свечи всплеска');
    if (bear && pos <= 0.35) push('volume_spike', 'short', null, `Аномальный объём ×${vr.toFixed(1)} и сильная красная свеча.`, mid + buf, 'за середину свечи всплеска');
  }

  // 10. Импульс: три сильные свечи в одну сторону
  if (on('impulse')) {
    const tri = [c[j - 2], c[j - 1], bar];
    const strong = (k) => Math.abs(k.c - k.o) >= 0.5 * (k.h - k.l || 1e-12);
    const move = bar.c - tri[0].o;
    if (tri.every((k) => k.c > k.o && strong(k)) && move >= 2.5 * A) push('impulse', 'long', null, `Три сильные свечи подряд, движение ${(move / A).toFixed(1)} ATR.`, bar.o - buf, 'за открытие последней импульсной свечи');
    if (tri.every((k) => k.c < k.o && strong(k)) && -move >= 2.5 * A) push('impulse', 'short', null, `Три сильные свечи подряд, движение ${(-move / A).toFixed(1)} ATR.`, bar.o + buf, 'за открытие последней импульсной свечи');
  }

  // 11. Отскок от плотности (только вживую — нужен текущий стакан).
  // Цена должна дойти до самой заявки, заявка — стоять с начала свечи, свеча — дать явную тень отбоя.
  if (on('density_bounce') && opts.densities?.length) {
    const upWick = bar.h - Math.max(bar.o, bar.c), dnWick = Math.min(bar.o, bar.c) - bar.l;
    for (const d of opts.densities) {
      if (d.since && d.since > bar.t) continue; // заявка появилась уже во время свечи
      if (d.side === 'bid' && bull && pos >= 0.6 && dnWick >= 0.4 * range &&
          bar.l <= d.price * 1.0005 && bar.l >= d.price * 0.999 && bar.c >= d.price + 0.3 * A && cameFrom(d.price, 'above', 0.8)) {
        push('density_bounce', 'long', d.price, `Отскок от плотности на покупку ${P(d.price)} (${(d.usd / 1e3).toFixed(0)}K$): цена дошла до заявки и развернулась.`,
          Math.min(bar.l, d.price) - 1.5 * buf, `за плотность ${P(d.price)}`); break;
      }
      if (d.side === 'ask' && bear && pos <= 0.4 && upWick >= 0.4 * range &&
          bar.h >= d.price * 0.9995 && bar.h <= d.price * 1.001 && bar.c <= d.price - 0.3 * A && cameFrom(d.price, 'below', 0.8)) {
        push('density_bounce', 'short', d.price, `Отбой от плотности на продажу ${P(d.price)} (${(d.usd / 1e3).toFixed(0)}K$): цена дошла до заявки и развернулась.`,
          Math.max(bar.h, d.price) + 1.5 * buf, `за плотность ${P(d.price)}`); break;
      }
    }
  }

  const upWick = bar.h - Math.max(bar.o, bar.c), dnWick = Math.min(bar.o, bar.c) - bar.l;
  const res = [];
  const reject = (f, reason, extra = {}) => opts.diag?.push({ ...extra, type: f.type, dir: f.dir, level: f.level ?? null, price: bar.c, reason, score: f.score ?? null, desc: f.desc });
  for (const f of out) {
    const off = opts.enabled && !opts.enabled.has(f.type);
    const why = {};
    const plan = planTrade(f, bar, A, lv, opts, why);
    if (!plan) { reject(f, off ? 'type' : why.reason, why); continue; } // стоп слишком далеко, цель слишком мала или до встречного уровня нет места
    Object.assign(f, plan);
    const s = f.dir === 'long' ? 1 : -1;
    f.q = {
      touches: f.L?.touches ?? 0, htf: f.L?.htf ?? null, vr: +vr.toFixed(2), trend, htfTrend: ctx.htf?.trend || 'flat',
      rr1: +(((f.tps[0] - f.entry) * s) / f.risk).toFixed(2), tp1Pct: +((((f.tps[0] - f.entry) * s) / f.entry) * 100).toFixed(2),
      riskPct: +((f.risk / f.entry) * 100).toFixed(2), n: f.tps.length, wick: +((s > 0 ? dnWick : upWick) / range).toFixed(2),
    };
    // Насколько цена уже ушла от средней (EMA20) в сторону сделки, в ATR. На формирующейся свече EMA досчитывается по цене.
    const e20 = opts.partial || prep.ema20[j] == null ? prep.ema20[j - 1] + (2 / 21) * (bar.c - prep.ema20[j - 1]) : prep.ema20[j];
    f.q.ext = +(((bar.c - e20) * s) / A).toFixed(2);
    f.score = scoreSignal(f);
    const info = { riskPct: f.q.riskPct, tp1Pct: f.q.tp1Pct, rr1: f.q.rr1 };
    if (off) { reject(f, 'type', info); continue; }
    // Слабый объём на свече сигнала — частая причина пустых ретестов и заколов (проверка на истории).
    if (vr < (opts.minVr ?? 0)) { reject(f, 'volume', { ...info, vr: +vr.toFixed(2), minVr: opts.minVr }); continue; }
    if (f.score < (opts.minScore ?? 0)) { reject(f, 'score', info); continue; }
    // Фильтры по проверке на истории (55 монет, 15м/1ч/4ч): в обеих половинах истории и на монетах, по которым правила
    // не подбирались, сделки без них заметно хуже.
    // Аномальный объём (×3 и больше) на свече сигнала — чаще кульминация движения, чем его начало.
    if (opts.maxVr && vr > opts.maxVr) { reject(f, 'climax', { ...info, vr: +vr.toFixed(2), maxVr: opts.maxVr }); continue; }
    // Уровень всего с двумя касаниями — слабая опора.
    if (opts.minTouches && f.L && f.q.touches < opts.minTouches) { reject(f, 'weak', { ...info, touches: f.q.touches, minTouches: opts.minTouches }); continue; }
    // Цена уже далеко от средней — вход вдогонку: стоп далеко, до цели мало, откат выбивает стоп.
    if (opts.maxExtAtr && f.q.ext > opts.maxExtAtr) { reject(f, 'ext', { ...info, ext: f.q.ext, maxExtAtr: opts.maxExtAtr }); continue; }
    // Сколько тейков ставить. Оценка считается по всем уровням впереди (есть куда идти — сигнал лучше),
    // а закрывать позицию можно целиком на первом уровне (opts.maxTps = 1).
    let keep = opts.maxTps || 3;
    if (opts.endAtStrong) { const k = f.tpStrong.indexOf(true); if (k >= 0) keep = Math.min(keep, k + 1); }
    if (f.tps.length > keep) {
      f.tps = f.tps.slice(0, keep);
      f.tpWhy = f.tpWhy.slice(0, keep);
      f.rr = +(((f.tps[f.tps.length - 1] - f.entry) * s) / f.risk).toFixed(2);
    }
    delete f.tpStrong;
    delete f.stop0;
    delete f.L;
    f.atr = A;
    f.desc += ` Тренд: ${TREND_TXT[f.trend]}, на старшем ТФ: ${TREND_TXT[f.q.htfTrend]}.`;
    res.push(f);
  }
  return res;
}

// Оценка качества подобрана по проверке на истории (60 монет, 4ч — 446 дней, 1ч — 174 дня):
// сильнее всего на результат влияют тренд старшего ТФ, тип сигнала, сила уровня, объём и наличие уровней-целей.
const TYPE_BASE = { breakout: 12, retest: 10, false_breakout: 8, structure_break: 4, tl_break: 2, volume_spike: 2, bounce: 0, tl_bounce: 0, range_breakout: 0, impulse: 0, density_bounce: 2 };

/** Оценка качества сигнала 0–100. */
export function scoreSignal(f) {
  const q = f.q, up = f.dir === 'long' ? 'up' : 'down', dn = f.dir === 'long' ? 'down' : 'up';
  let sc = 35 + (TYPE_BASE[f.type] ?? 0);
  if (q.htfTrend === up) sc += 15; else if (q.htfTrend === dn) sc -= 25;
  if (q.trend === up) sc += 4; else if (q.trend === dn) sc -= 4;
  if (q.touches >= 5) sc += 10; else if (q.touches >= 3) sc += 7;
  if (q.vr >= 2.5) sc += 10; else if (q.vr >= 1.5) sc += 7;
  if (q.n >= 2) sc += 6;
  if (q.wick >= 0.6 && (f.type === 'false_breakout' || f.type === 'bounce')) sc += 4;
  if (q.rr1 >= 2 && q.rr1 <= 5) sc += 4;
  return Math.max(0, Math.min(100, Math.round(sc)));
}

/** Короткие причины оценки — для карточки сделки. */
export function scoreWhy(f) {
  const q = f.q;
  if (!q) return [];
  const up = f.dir === 'long' ? 'up' : 'down', dn = f.dir === 'long' ? 'down' : 'up';
  const r = [];
  if (q.touches) r.push(`уровень: ${q.touches} касан.`);
  if (q.htf) r.push(`совпадает с уровнем ${q.htf}`);
  r.push(q.trend === up ? 'по тренду' : q.trend === dn ? 'против тренда' : 'тренда нет');
  r.push(q.htfTrend === up ? 'старший ТФ за сделку' : q.htfTrend === dn ? 'старший ТФ против' : 'старший ТФ в боковике');
  r.push(`объём ×${q.vr}`);
  if (q.ext != null) r.push(`от средней ${q.ext} ATR`);
  r.push(`до TP1 ${q.rr1}R`);
  return r;
}

/**
 * План сделки.
 * Вход — по закрытию сигнальной свечи. Стоп — по структуре (за закол, за пробитый уровень, за минимум касания…).
 * Тейки — уровни по ходу сделки (свои и старших ТФ), каждый чуть раньше уровня: цена часто разворачивается,
 * не дойдя до него. Уровней впереди нет — один тейк на 3R. Позиция делится поровну между тейками.
 * Сигнал отбрасывается (null), если:
 *   — стоп дальше maxRiskAtr ATR или дальше maxStopPct % от входа;
 *   — сильный встречный уровень ближе minRR (цене некуда идти);
 *   — первый тейк меньше minTargetPct % — такая сделка не окупает комиссию и риск.
 */
export function planTrade(f, bar, A, levels, opts = {}, why = {}) {
  const s = f.dir === 'long' ? 1 : -1;
  const P = fmtPrice;
  const entry = bar.c;
  let stop = f.stop0, stopWhy = f.stopWhy || 'по ATR';
  let risk = (entry - stop) * s;
  const minRisk = Math.max((opts.minRiskAtr ?? 0.3) * A, entry * 0.002);
  if (!(risk >= minRisk)) {
    stop = entry - s * minRisk;
    risk = minRisk;
    stopWhy += ' (отодвинут до минимального, иначе выбьет шумом)';
  }
  why.riskPct = +((risk / entry) * 100).toFixed(2);
  why.riskAtr = +(risk / A).toFixed(2);
  if (risk > (opts.maxRiskAtr ?? 3) * A || (risk / entry) * 100 > (opts.maxStopPct ?? 10)) { why.reason = 'risk'; return null; }
  const minRR = opts.minRR ?? 1.5, maxTpR = opts.maxTpR ?? 12;
  const front = 0.15 * A;
  const ahead = levels.filter((L) => (L.price - entry) * s > 0.3 * A).sort((a, b) => (a.price - b.price) * s);
  const tps = [], tpWhy = [], tpStrong = [];
  for (const L of ahead) {
    const tp = L.price - s * front;
    const d = (tp - entry) * s;
    if (d > maxTpR * risk) break;
    if (!tps.length && d < minRR * risk) {
      if (isStrong(L)) { why.reason = 'wall'; why.wall = L.price; why.wallPct = +((d / entry) * 100).toFixed(2); return null; } // сильный уровень почти вплотную — цене некуда идти
      continue; // слабый уровень рядом — не цель, пропускаем
    }
    if (tps.length && (tp - tps[tps.length - 1]) * s < 0.6 * risk) continue; // слишком близко к прошлому тейку
    tps.push(tp);
    tpStrong.push(isStrong(L));
    const at = P(L.price) + (L.htf ? ' (' + L.htf + ')' : '');
    tpWhy.push(isStrong(L) ? `перед сильным уровнем ${at}` : `перед уровнем ${at}`);
    if (tps.length === 3) break;
  }
  if (!tps.length) { tps.push(entry + s * 3 * risk); tpWhy.push('3R — сильных уровней впереди нет'); }
  why.tp1Pct = +((((tps[0] - entry) * s) / entry) * 100).toFixed(2);
  if (why.tp1Pct < (opts.minTargetPct ?? 2)) { why.reason = 'target'; return null; }
  return {
    entry, stop, sl: stop, risk, tps, stopWhy, tpWhy, tpStrong,
    rr: +(((tps[tps.length - 1] - entry) * s) / risk).toFixed(2), stage: 0, events: [], status: 'active',
    fee: opts.fee ?? 0.08, mgmt: opts.mgmt || 'tp1',
  };
}

const sideOf = (f) => (f.dir === 'long' ? 1 : -1);

/**
 * Подтверждение входа по свече bar, следующей за сигнальной. Сделка открывается по её закрытию, если свеча
 * закрылась дальше цены сигнала в сторону сделки, не задела стоп и все тейки ещё впереди. Тогда f меняется
 * (новый вход, риск, R) и возвращается null; иначе — причина, почему сигнал снят: 'against' | 'stop' | 'tp'.
 */
export function confirmTrade(f, bar) {
  const s = sideOf(f);
  if ((bar.c - f.entry) * s <= 0) return 'against';
  if (s > 0 ? bar.l <= f.sl : bar.h >= f.sl) return 'stop';
  if (f.tps.some((tp) => (tp - bar.c) * s <= 0)) return 'tp';
  f.sigEntry = f.entry;
  f.entry = bar.c;
  f.risk = (f.entry - f.sl) * s;
  f.rr = +(((f.tps[f.tps.length - 1] - f.entry) * s) / f.risk).toFixed(2);
  f.confirmT = bar.t;
  if (f.q) {
    f.q.rr1 = +(((f.tps[0] - f.entry) * s) / f.risk).toFixed(2);
    f.q.tp1Pct = +((((f.tps[0] - f.entry) * s) / f.entry) * 100).toFixed(2);
    f.q.riskPct = +((f.risk / f.entry) * 100).toFixed(2);
  }
  return null;
}

/** Закрытие остатка позиции по цене price. Результат — в % движения цены минус комиссия, и в R. */
export function closeTrade(f, price, t, reason) {
  const s = sideOf(f), n = f.tps.length;
  let gross = 0;
  for (let i = 0; i < f.stage; i++) gross += (f.tps[i] - f.entry) * s;
  gross += (n - f.stage) * (price - f.entry) * s;
  f.result = +((gross / n / f.entry) * 100 - (f.fee ?? 0)).toFixed(3);
  f.resultR = +(gross / n / f.risk).toFixed(2);
  f.exit = price;
  f.reason = reason;
  f.closedAt = t;
  f.status = 'closed';
  f.events.push({ t, k: reason, p: price });
}

/** Сколько уже зафиксировано по сработавшим тейкам (в % цены, без комиссии). */
export function lockedPct(f) {
  let g = 0;
  for (let i = 0; i < f.stage; i++) g += ((f.tps[i] - f.entry) * sideOf(f)) / f.entry;
  return (g / f.tps.length) * 100;
}

/** Текущий результат открытой сделки по цене price (в %, без комиссии). */
export function openPct(f, price) {
  const s = sideOf(f), n = f.tps.length;
  let g = 0;
  for (let i = 0; i < f.stage; i++) g += (f.tps[i] - f.entry) * s;
  g += (n - f.stage) * (price - f.entry) * s;
  return (g / n / f.entry) * 100;
}

/**
 * Один шаг сопровождения по свече (или по её обновлению). ext — экстремумы этой же свечи на прошлом
 * обновлении: вживую учитываются только новые максимумы/минимумы, поэтому порядок событий известен.
 * На истории порядок внутри свечи неизвестен — считаем худший вариант: сначала стоп.
 * Перенос стопа (mgmt): 'tp1' — после TP1 в безубыток, после TP2 на TP1; 'tp2' — после TP2 в безубыток; 'none' — не двигать.
 */
export function step(f, bar, ext) {
  if (f.status !== 'active') return false;
  const long = f.dir === 'long', n = f.tps.length;
  let lo = bar.l, hi = bar.h;
  if (ext && ext.t === bar.t) { lo = bar.l < ext.l ? bar.l : null; hi = bar.h > ext.h ? bar.h : null; }
  const adv = long ? lo : hi, fav = long ? hi : lo;
  const hitAdv = (p) => adv != null && (long ? adv <= p : adv >= p);
  const hitFav = (p) => fav != null && (long ? fav >= p : fav <= p);
  const reasonFor = () => (f.sl === f.entry ? 'be' : f.stage >= 2 && f.sl === f.tps[0] ? 'tp1s' : 'sl');
  if (hitAdv(f.sl)) { closeTrade(f, f.sl, bar.t, reasonFor()); return true; }
  let changed = false;
  while (f.stage < n && hitFav(f.tps[f.stage])) {
    const p = f.tps[f.stage];
    f.stage++;
    f.events.push({ t: bar.t, k: 'tp' + f.stage, p });
    changed = true;
    if (f.stage === n) { closeTrade(f, p, bar.t, 'tp'); return true; }
    if (f.mgmt === 'tp1') f.sl = f.stage === 1 ? f.entry : f.tps[f.stage - 2];
    else if (f.mgmt === 'tp2' && f.stage === 2) f.sl = f.entry;
  }
  if (changed && hitAdv(f.sl)) closeTrade(f, f.sl, bar.t, reasonFor());
  return changed;
}

export function pct(f, exit) {
  return ((exit - f.entry) / f.entry) * 100 * sideOf(f);
}

/**
 * Проверка правил на истории (бэктест). Идёт по уже закрытым свечам c[from..], на каждой строит уровни
 * только по прошлым данным (и уровни старших ТФ — только по уже закрытым их свечам), ищет сигналы
 * и сопровождает сделку по следующим свечам. Как и вживую — одна сделка на монету за раз.
 * С opts.confirm вход — по закрытию следующей свечи, если она подтвердила сигнал (confirmTrade); не подтвердила —
 * сигнал пропускается, следующий ищется со свечи после неё.
 * opts: { tf, from, htf: { '4h': свечи, '1d': свечи }, expireBars, confirm, ...опции плана }
 */
export function scanHistory(c, opts = {}) {
  const res = [];
  const n = c.length;
  const tfMs = TF_MS[opts.tf];
  const from = Math.max(80, opts.from ?? n - 220);
  const prep = prepSeries(c);
  const maxBars = opts.expireBars ?? 72;
  const htfTfs = Object.keys(opts.htf || {});
  const ptr = {};
  let htfKey = '', htf = null, busy = -1;
  for (let j = from; j < n; j++) {
    if (j <= busy) continue;
    const tClose = c[j].t + tfMs;
    if (htfTfs.length) {
      const map = {};
      let key = '';
      for (const tf of htfTfs) {
        const arr = opts.htf[tf];
        let p = ptr[tf] || 0;
        while (p < arr.length && arr[p].t + TF_MS[tf] <= tClose) p++;
        ptr[tf] = p;
        map[tf] = arr.slice(Math.max(0, p - WINDOW), p);
        key += p + ',';
      }
      if (key !== htfKey) { htf = htfContext(map); htfKey = key; }
    }
    const found = detectAt(c, j, prep, buildContext(c, j, htf), opts);
    if (!found.length) continue;
    const f = found.sort((a, b) => b.score - a.score)[0];
    let k = j + 1;
    if (opts.confirm) {
      if (j + 1 >= n) break; // подтверждающая свеча ещё не закрылась
      if (confirmTrade(f, c[j + 1])) { busy = j + 1; continue; }
      k = j + 2;
    }
    for (; k < n && k <= j + maxBars && f.status === 'active'; k++) step(f, c[k]);
    if (f.status === 'active') {
      if (j + maxBars < n) closeTrade(f, c[j + maxBars].c, c[j + maxBars].t, 'time');
      else { busy = n; res.push(f); break; } // ещё не закрылась к концу истории
    }
    if (!opts.overlap) busy = k - 1;
    f.j = j;
    res.push(f);
  }
  return res;
}

/**
 * Проверка на истории для режима «вход сразу»: сигнал ищется на ещё не закрытой свече ТФ по младшим свечам lo
 * (как вживую каждые 5 минут, только реже — по закрытию каждой младшей свечи). Вход — по цене закрытия младшей свечи,
 * сопровождение — по младшим свечам (если стоп и тейк в одной свече — считается стоп).
 * opts: { tf, loTf, from, htf, expireBars, ...опции плана }
 */
export function scanHistoryLive(c, lo, opts = {}) {
  const T = TF_MS[opts.tf], LO = TF_MS[opts.loTf], SUB = Math.round(T / LO);
  const res = [];
  const prep = prepSeries(c);
  const idx = new Map(c.map((k, i) => [k.t, i]));
  const subs = new Map();
  for (let i = 0; i < lo.length; i++) {
    const b = Math.floor(lo[i].t / T) * T;
    if (!subs.has(b)) subs.set(b, []);
    subs.get(b).push(i);
  }
  const htfTfs = Object.keys(opts.htf || {});
  const ptr = {};
  let htfKey = '', htf = null;
  const maxMs = (opts.expireBars ?? 72) * T;
  for (let j = Math.max(80, opts.from ?? 0); j < c.length; j++) {
    const sl = subs.get(c[j].t);
    if (!sl || sl.length !== SUB) continue;
    if (htfTfs.length) {
      const map = {};
      let key = '';
      for (const tf of htfTfs) {
        const arr = opts.htf[tf];
        let p = ptr[tf] || 0;
        while (p < arr.length && arr[p].t + TF_MS[tf] <= c[j].t) p++;
        ptr[tf] = p;
        map[tf] = arr.slice(Math.max(0, p - WINDOW), p);
        key += p + ',';
      }
      if (key !== htfKey) { htf = htfContext(map); htfKey = key; }
    }
    const ctx = buildContext(c, j, htf);
    const full = c[j];
    let f = null, at = -1, h = -Infinity, l = Infinity, v = 0;
    for (let q = 0; q < SUB && !f; q++) {
      const k = lo[sl[q]];
      h = Math.max(h, k.h); l = Math.min(l, k.l); v += k.v;
      c[j] = { t: full.t, o: lo[sl[0]].o, h, l, c: k.c, v };
      try {
        const found = detectAt(c, j, prep, ctx, { ...opts, partial: (q + 1) / SUB, trend: trendWith(prep, j, k.c) });
        if (found.length) { f = found.sort((a, b) => b.score - a.score)[0]; at = sl[q]; }
      } finally { c[j] = full; }
    }
    if (!f) continue;
    const tEntry = lo[at].t + LO;
    let last = j;
    for (let k = at + 1; k < lo.length && f.status === 'active'; k++) {
      step(f, lo[k]);
      last = idx.get(Math.floor(lo[k].t / T) * T) ?? last;
      if (f.status === 'active' && lo[k].t + LO - tEntry >= maxMs) closeTrade(f, lo[k].c, lo[k].t, 'time');
    }
    f.tc = tEntry;
    f.j = j;
    res.push(f);
    if (f.status === 'active') break; // ещё не закрылась к концу истории
    j = last; // следующая сделка — со свечи после той, на которой закрылась эта
  }
  return res;
}
