// Рисование на графике: линии, лучи, каналы, Фибоначчи, паттерны, позиции, измерения, фигуры, текст.
// Точки хранятся как (время, цена), поэтому рисунок виден на любом таймфрейме. Рисунки сохраняются на сервере.
import { get, post, on, emit, symInfo, baseOf } from './state.js';
import { needAuth } from './guest.js';
import { TF_MS, TF_LABEL, fmtPrice } from '/shared/indicators.js';
import { isLight, cssVar } from './theme.js';
import { t, tf } from './i18n.js';
import { registerDrawTools, actionFor, keyOf, keyLabel } from './hotkeys.js';

// Белые линии и текст на светлой теме не видны — рисуем их тёмными (в рисунке цвет остаётся белым).
const ink = (c) => (isLight() && /^#fff(fff)?$/i.test(c) ? '#1a2130' : c);

const PALETTE = ['#ffffff', '#9fa1a4', '#5d6470', '#f0506e', '#f5a742', '#f5c242', '#22c38e', '#26b5c9', '#4c8dff', '#937bee', '#d46bd8', '#0b0e14'];
const DASH = { solid: [], dashed: [7, 5], dotted: [2, 3] };
const FIB_RET = [[0, '#9fa1a4'], [0.236, '#f0506e'], [0.382, '#f5a742'], [0.5, '#22c38e'], [0.618, '#26b5c9'], [0.786, '#4c8dff'], [1, '#9fa1a4'], [1.618, '#937bee'], [2.618, '#d46bd8']];
const FIB_EXT = [[0, '#9fa1a4'], [0.618, '#f5a742'], [1, '#22c38e'], [1.618, '#4c8dff'], [2.618, '#937bee']];
const GREEN = '#22c38e', RED = '#f0506e';

// n — сколько точек ставится кликами (0 — рисуется зажатой мышью). hk — горячая клавиша вместе с Alt.
const TOOLS = {
  trend: { name: 'Трендовая линия', n: 2, color: '#4c8dff', hk: 't', line: true },
  ray: { name: 'Луч', n: 2, color: '#4c8dff', line: true, extR: true },
  extended: { name: 'Продлённая линия', n: 2, color: '#4c8dff', line: true, extL: true, extR: true },
  arrow: { name: 'Стрелка', n: 2, color: '#f5c242' },
  hline: { name: 'Горизонтальная линия', n: 1, color: '#ffffff', hk: 'h' },
  hray: { name: 'Горизонтальный луч', n: 1, color: '#ffffff', hk: 'j' },
  vline: { name: 'Вертикальная линия', n: 1, color: '#9fa1a4', hk: 'v' },
  channel: { name: 'Параллельный канал', n: 3, color: '#4c8dff', fill: true, line: true },
  fib: { name: 'Коррекция Фибоначчи', n: 2, color: '#9fa1a4', hk: 'f', fill: true, width: 1 },
  fibext: { name: 'Расширение Фибоначчи', n: 3, color: '#9fa1a4', fill: true, width: 1 },
  xabcd: { name: 'Паттерн XABCD', n: 5, color: '#937bee', labels: ['X', 'A', 'B', 'C', 'D'], fill: true },
  abcd: { name: 'Паттерн ABCD', n: 4, color: '#26b5c9', labels: ['A', 'B', 'C', 'D'] },
  hs: { name: 'Голова и плечи', n: 7, color: '#f5a742', labels: ['', 'Л. плечо', '', 'Голова', '', 'П. плечо', ''] },
  elliott: { name: 'Импульс Эллиотта (0–5)', n: 6, color: '#4c8dff', labels: ['0', '1', '2', '3', '4', '5'] },
  abc: { name: 'Коррекция ABC', n: 4, color: '#f0506e', labels: ['0', 'A', 'B', 'C'] },
  long: { name: 'Длинная позиция', n: 1, color: GREEN, hk: 'l' },
  short: { name: 'Короткая позиция', n: 1, color: RED, hk: 's' },
  prange: { name: 'Диапазон цен', n: 2, color: '#4c8dff', width: 1 },
  drange: { name: 'Диапазон дат', n: 2, color: '#4c8dff', width: 1 },
  dprange: { name: 'Диапазон дат и цен', n: 2, color: '#4c8dff', width: 1 },
  ruler: { name: 'Линейка (не сохраняется)', n: 2, color: '#4c8dff', temp: true },
  rect: { name: 'Прямоугольник', n: 2, color: '#937bee', hk: 'r', fill: true },
  ellipse: { name: 'Эллипс', n: 2, color: '#26b5c9', fill: true },
  triangle: { name: 'Треугольник', n: 3, color: '#f5a742', fill: true },
  brush: { name: 'Кисть', n: 0, color: '#f5c242', hk: 'b' },
  text: { name: 'Текст', n: 1, color: '#ffffff', text: true },
  callout: { name: 'Выноска', n: 2, color: '#4c8dff', text: true },
  arrowup: { name: 'Метка вверх', n: 1, color: GREEN },
  arrowdown: { name: 'Метка вниз', n: 1, color: RED },
};
const GROUPS = [
  ['lines', 'Линии', ['trend', 'ray', 'extended', 'arrow', 'hline', 'hray', 'vline', 'channel']],
  ['fibo', 'Фибоначчи', ['fib', 'fibext']],
  ['patterns', 'Паттерны', ['xabcd', 'abcd', 'hs', 'elliott', 'abc']],
  ['positions', 'Позиции', ['long', 'short']],
  ['measure', 'Измерения', ['prange', 'drange', 'dprange', 'ruler']],
  ['shapes', 'Фигуры', ['rect', 'ellipse', 'triangle', 'brush']],
  ['texts', 'Текст и метки', ['text', 'callout', 'arrowup', 'arrowdown']],
];
const DEFAULT_FAVS = ['brush', 'trend', 'hline', 'hray', 'rect', 'fib', 'long', 'ruler'];
const ALERTABLE = new Set(['trend', 'ray', 'extended', 'hline', 'hray']);
const TEXT_ON_LINE = new Set(['trend', 'ray', 'extended', 'arrow', 'hline', 'hray', 'vline', 'rect']);
const MEASURE = new Set(['prange', 'drange', 'dprange', 'ruler']);
// Горячие клавиши инструментов (Alt+буква по умолчанию) переназначаются в окне «Горячие клавиши» (hotkeys.js).
registerDrawTools(Object.entries(TOOLS).filter(([, d]) => d.hk).map(([k, d]) => [k, d.name, d.hk]));

// ---------- Иконки (свои, 20×20) ----------
const svg = (body) => `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
const dot = (x, y) => `<circle cx="${x}" cy="${y}" r="1.8" fill="currentColor" stroke="none"/>`;
const ICONS = {
  cursor: svg('<path d="M5 3l10 6.2-4.4 1.1L13 16l-1.9 1-2.5-5.6L5 14z" fill="currentColor" stroke="none"/>'),
  trend: svg('<path d="M4 16L16 4"/>' + dot(4, 16) + dot(16, 4)),
  ray: svg('<path d="M4 15L18 5"/>' + dot(4, 15) + dot(10, 10.7)),
  extended: svg('<path d="M2 17L18 3"/>' + dot(7, 12.6) + dot(13, 7.4)),
  arrow: svg('<path d="M4 16L15 5M9 5h6v6"/>'),
  hline: svg('<path d="M2 10h16"/>' + dot(10, 10)),
  hray: svg('<path d="M5 10h13"/>' + dot(5, 10)),
  vline: svg('<path d="M10 2v16"/>' + dot(10, 10)),
  channel: svg('<path d="M3 12L12 3M8 17L17 8"/><path d="M5.5 14.5l9-9" stroke-dasharray="2 2.5"/>'),
  fib: svg('<path d="M3 4h14M3 8h14M3 12h14M3 16h14"/>' + dot(5, 16) + dot(15, 4)),
  fibext: svg('<path d="M9 5h9M9 10h9M9 15h9"/><path d="M2 15l3-9 3 5"/>'),
  xabcd: svg('<path d="M2 14L6 5l4 7 4-8 4 11"/>'),
  abcd: svg('<path d="M3 15L8 5l4 6 5-7"/>'),
  hs: svg('<path d="M2 15l3-5 2 3 3-9 3 9 2-3 3 5"/><path d="M3 13h14" stroke-dasharray="2 2"/>'),
  elliott: svg('<path d="M2 16l3-5 2 2 4-9 2 4 5-5"/>'),
  abc: svg('<path d="M3 5l5 8 3-4 6 8"/>'),
  long: svg('<rect x="4" y="3" width="12" height="7" fill="currentColor" fill-opacity=".45" stroke="none"/><rect x="4" y="10" width="12" height="6"/><path d="M4 10h12"/>'),
  short: svg('<rect x="4" y="4" width="12" height="6"/><rect x="4" y="10" width="12" height="7" fill="currentColor" fill-opacity=".45" stroke="none"/><path d="M4 10h12"/>'),
  prange: svg('<path d="M10 4v12M7.5 6.5L10 4l2.5 2.5M7.5 13.5L10 16l2.5-2.5M4 3h12M4 17h12"/>'),
  drange: svg('<path d="M4 10h12M6.5 7.5L4 10l2.5 2.5M13.5 7.5L16 10l-2.5 2.5M3 4v12M17 4v12"/>'),
  dprange: svg('<rect x="3" y="4" width="14" height="12" rx="1"/><path d="M6 13l8-6M11 7h3v3"/>'),
  ruler: svg('<path d="M3 14L14 3l3 3L6 17z"/><path d="M7 10l1.5 1.5M9.5 7.5L11 9M12 5l1.5 1.5"/>'),
  rect: svg('<rect x="3" y="5" width="14" height="10" rx="1" fill="currentColor" fill-opacity=".2"/>'),
  ellipse: svg('<ellipse cx="10" cy="10" rx="7.5" ry="5.5" fill="currentColor" fill-opacity=".2"/>'),
  triangle: svg('<path d="M10 3l7.5 13h-15z" fill="currentColor" fill-opacity=".2"/>'),
  brush: svg('<path d="M3.5 16.5c2.2 0 3.3-1 3.3-2.8 0-1.3 1.5-2 2.6-1"/><path d="M9 11.5l7-7.5 1.5 1.5-7.3 7.2z"/>'),
  text: svg('<path d="M4 5h12M10 5v11M7.5 16h5"/>'),
  callout: svg('<path d="M3 4h14v9H9.5L6 16v-3H3z"/><path d="M6 7.5h8M6 10h5"/>'),
  arrowup: svg('<path d="M10 3l5 6h-3v8H8V9H5z" fill="currentColor" fill-opacity=".3"/>'),
  arrowdown: svg('<path d="M10 17l5-6h-3V3H8v8H5z" fill="currentColor" fill-opacity=".3"/>'),
  magnet: svg('<path d="M5 3v7a5 5 0 0010 0V3h-3v7a2 2 0 01-4 0V3z"/><path d="M5 6h3M12 6h3"/>'),
  keep: svg('<path d="M4 16l1-4 8-8 3 3-8 8z"/><path d="M11 6l3 3M4 16l3-1"/>'),
  eye: svg('<path d="M2 10s3-5.5 8-5.5S18 10 18 10s-3 5.5-8 5.5S2 10 2 10z"/><circle cx="10" cy="10" r="2.3" fill="currentColor"/>'),
  eyeoff: svg('<path d="M2 10s3-5.5 8-5.5S18 10 18 10s-3 5.5-8 5.5S2 10 2 10z"/><path d="M3 3l14 14"/>'),
  trash: svg('<path d="M4 6h12M8 6V4h4v2M6 6l1 11h6l1-11"/>'),
  undo: svg('<path d="M7 4L3 8l4 4"/><path d="M3 8h9a4.5 4.5 0 010 9H9"/>'),
  redo: svg('<path d="M13 4l4 4-4 4"/><path d="M17 8H8a4.5 4.5 0 000 9h3"/>'),
  bell: svg('<path d="M5 14V9a5 5 0 0110 0v5l1.5 2h-13z"/><path d="M8.5 18h3"/>'),
  lock: svg('<rect x="4.5" y="9" width="11" height="8" rx="1.5"/><path d="M7 9V6.5a3 3 0 016 0V9"/>'),
  unlock: svg('<rect x="4.5" y="9" width="11" height="8" rx="1.5"/><path d="M7 9V6.5a3 3 0 015.8-1"/>'),
  clone: svg('<rect x="7" y="7" width="10" height="10" rx="1.5"/><path d="M13 7V4.5A1.5 1.5 0 0011.5 3h-7A1.5 1.5 0 003 4.5v7A1.5 1.5 0 004.5 13H7"/>'),
  extL: svg('<path d="M17 10H3M6 7l-3 3 3 3"/>'),
  extR: svg('<path d="M3 10h14M14 7l3 3-3 3"/>'),
  fill: svg('<rect x="3" y="5" width="14" height="10" rx="1" fill="currentColor" fill-opacity=".5"/>'),
};

// ---------- Мелкие помощники ----------
const genId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const clone = (o) => { const c = JSON.parse(JSON.stringify(o)); delete c._geo; return c; };
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const alpha = (hex, a) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
};
const textOn = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  return ((n >> 16) * 0.299 + ((n >> 8) & 255) * 0.587 + (n & 255) * 0.114) / 255 > 0.6 ? '#0b0e14' : '#ffffff';
};
const pctTxt = (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`;
function distToSeg(px, py, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / len)) : 0;
  return Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy));
}
function inPoly(x, y, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i], b = pts[j];
    if ((a.y > y) !== (b.y > y) && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}
const box = (x0, y0, x1, y1) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
const spanTxt = (ms) => {
  const m = Math.abs(ms) / 60000;
  return m >= 1440 ? (m / 1440).toFixed(1) + ' дн' : m >= 60 ? (m / 60).toFixed(1) + ' ч' : Math.round(m) + ' мин';
};
const ls = (k, d) => { try { return JSON.parse(localStorage.getItem('radar.draw.' + k)) ?? d; } catch { return d; } };
const lsSet = (k, v) => localStorage.setItem('radar.draw.' + k, JSON.stringify(v));

// Рисунки, изменённые в другой вкладке радара, сразу появляются и здесь.
const drawChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('radar-drawings') : null;
if (drawChannel) drawChannel.onmessage = (e) => emit('draw-sync', { ...e.data, src: null });

export class DrawingLayer {
  constructor(pc, toolsEl) {
    this.pc = pc;
    this.interactive = !!toolsEl;
    this.items = [];
    this.temp = [];
    this.tool = 'cursor';
    this.sel = this.hover = this.draft = this.drag = this.ruler = null;
    this.undoStack = [];
    this.redoStack = [];
    this.visible = ls('visible', true);
    this.magnet = ls('magnet', 'weak');
    this.keep = ls('keep', false);
    this.favs = ls('favs', DEFAULT_FAVS).filter((t) => TOOLS[t]);
    this.groupCur = ls('groupCur', {});
    this.styles = ls('styles', {});
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'draw-canvas';
    pc.el.append(this.canvas);
    this.g = this.canvas.getContext('2d');
    this.dirty = true;
    this.cleanup = [];
    if (this.interactive) {
      this.toolsEl = toolsEl;
      this.buildTools();
      this.buildPanel();
      this.bind();
    }
    if (this.interactive) this.cleanup.push(on('hotkeys', () => { this.buildTools(); this.paintTools(); }));
    // Рисунок изменили на другом графике этой же страницы (полный график, «Монеты») — сразу показать и здесь,
    // в том числе на мини-графиках «Сетки», без перезагрузки.
    this.cleanup.push(on('draw-sync', (d) => this.applySync(d)));
    this.cleanup.push(on('drawing', (d) => {
      const it = this.items.find((x) => x.id === d.id);
      if (!it) return;
      it.alert = d.alert;
      if (it === this.sel) this.renderPanel();
      this.dirty = true;
    }));
    const loop = () => {
      if (this.destroyed) return;
      this.frame();
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  async load(sym) {
    this.sym = sym;
    this.items = [];
    this.undoStack = [];
    this.redoStack = [];
    this.sel = this.hover = this.draft = this.drag = this.ruler = null;
    this.renderPanel();
    this.paintTools();
    this.dirty = true;
    try {
      const list = await get(`/api/drawings?symbol=${sym}`);
      if (this.sym === sym) { this.items = list; this.dirty = true; }
    } catch {}
  }

  setTemp(list) { this.temp = list; this.dirty = true; }

  // ---------- Координаты ----------
  pane() {
    return {
      w: this.pc.el.clientWidth - this.pc.chart.priceScale('right').width(),
      h: this.pc.el.clientHeight - this.pc.chart.timeScale().height(),
    };
  }

  timeToLogical(t) {
    const d = this.pc.data, n = d.length, tf = TF_MS[this.pc.tf];
    if (!n) return null;
    if (t >= d[n - 1].t) return n - 1 + (t - d[n - 1].t) / tf;
    if (t <= d[0].t) return (t - d[0].t) / tf;
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (d[m].t <= t) lo = m; else hi = m; }
    return lo + Math.min(1, (t - d[lo].t) / tf);
  }

  logicalToTime(L) {
    const d = this.pc.data, n = d.length, tf = TF_MS[this.pc.tf];
    if (L >= n - 1) return d[n - 1].t + (L - (n - 1)) * tf;
    if (L <= 0) return d[0].t + L * tf;
    const i = Math.floor(L);
    return d[i].t + (L - i) * tf;
  }

  X(t) { const L = this.timeToLogical(t); return L == null ? null : this.lx(L); }
  /** Координата дробного логического индекса. Библиотека графиков считает только целые (на дробных отдаёт 0) — между барами интерполируем сами. */
  lx(L) {
    const ts = this.pc.chart.timeScale();
    const i = Math.floor(L);
    const a = ts.logicalToCoordinate(i);
    if (a == null || L === i) return a;
    const b = ts.logicalToCoordinate(i + 1);
    return b == null ? a : a + (b - a) * (L - i);
  }
  Y(p) { return this.pc.candle.priceToCoordinate(p); }
  xy(pt) { return { x: this.X(pt.t), y: this.Y(pt.p) }; }

  roundPrice(p) {
    const tick = symInfo(this.pc.sym).tick;
    if (!tick) return p;
    const dec = Math.max(0, Math.min(10, Math.round(-Math.log10(tick))));
    return +(Math.round(p / tick) * tick).toFixed(dec);
  }

  /** Точка под мышью. Магнит: слабый — прилипает к O/H/L/C, если курсор рядом; сильный — всегда. exact — без привязки к свече. */
  /** Логический индекс бара под x — дробный. Библиотека графиков округляет его до целого бара, из-за этого кисть шла «ступеньками». */
  xToLogical(x) {
    const ts = this.pc.chart.timeScale();
    const a = ts.logicalToCoordinate(0), b = ts.logicalToCoordinate(1);
    if (a == null || b == null || b === a) return ts.coordinateToLogical(x);
    return (x - a) / (b - a);
  }

  pointAt(x, y, snap = true, exact = false) {
    let L = this.xToLogical(x);
    let p = this.pc.candle.coordinateToPrice(y);
    if (L == null || p == null || !this.pc.data.length) return null;
    if (exact) return { t: Math.round(this.logicalToTime(L)), p };
    L = Math.round(L);
    const bar = this.pc.data[L];
    if (snap && this.magnet !== 'off' && bar) {
      let best = null, bd = Infinity;
      for (const v of [bar.o, bar.h, bar.l, bar.c]) {
        const d = Math.abs(this.Y(v) - y);
        if (d < bd) { bd = d; best = v; }
      }
      if (this.magnet === 'strong' || bd <= 14) p = best;
    }
    return { t: Math.round(this.logicalToTime(L)), p: this.roundPrice(p) };
  }

  // ---------- Геометрия рисунков (одна и та же для отрисовки и попадания мышью) ----------
  geo(it) {
    const { w, h } = this.pane();
    const def = TOOLS[it.type] || {};
    const P = it.pts.map((p) => this.xy(p));
    const o = { segs: [], polys: [], texts: [], handles: P.map((p, i) => ({ ...p, i })) };
    if (P.some((p) => p.y == null || p.x == null)) return o;
    const col = ink(it.color || def.color || '#ffffff');
    const width = it.width || def.width || 2;
    const dash = DASH[it.style] || [];
    const fillOn = def.fill && it.fill !== false;
    const seg = (a, b, x = {}) => o.segs.push({ a, b, color: col, width, dash, ...x });
    const poly = (pts, fill, x = {}) => o.polys.push({ pts, fill, stroke: col, width, dash, ...x });
    const text = (x, y, s, opt = {}) => o.texts.push({ x, y, s, ...opt });
    const far = (a, b) => {
      const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
      if (!len) return b;
      const k = (4 * (w + h)) / len;
      return { x: b.x + dx * k, y: b.y + dy * k };
    };
    const line = (a, b, extL, extR, x = {}) => seg(extL ? far(b, a) : a, extR ? far(a, b) : b, x);
    const [A, B, C] = P;
    const pr = it.pts.map((q) => q.p);
    switch (it.type) {
      case 'hline':
        seg({ x: 0, y: A.y }, { x: w, y: A.y });
        o.handles = [{ x: A.x > 20 && A.x < w - 20 ? A.x : w / 2, y: A.y, i: 0 }];
        break;
      case 'hray': seg(A, { x: w + 10, y: A.y }); break;
      case 'vline':
        seg({ x: A.x, y: 0 }, { x: A.x, y: h });
        o.handles = [{ x: A.x, y: h / 2, i: 0 }];
        break;
      case 'trend': case 'ray': case 'extended':
        if (B) line(A, B, it.extL, it.extR);
        break;
      case 'arrow':
        if (B) seg(A, B, { head: true });
        break;
      case 'channel': {
        if (!B) break;
        line(A, B, it.extL, it.extR);
        if (!C) break;
        const t0 = it.pts[0].t, t1 = it.pts[1].t;
        const base = t1 === t0 ? pr[0] : pr[0] + ((pr[1] - pr[0]) * (it.pts[2].t - t0)) / (t1 - t0);
        const dp = pr[2] - base;
        const A2 = { x: A.x, y: this.Y(pr[0] + dp) }, B2 = { x: B.x, y: this.Y(pr[1] + dp) };
        const Am = { x: A.x, y: this.Y(pr[0] + dp / 2) }, Bm = { x: B.x, y: this.Y(pr[1] + dp / 2) };
        line(A2, B2, it.extL, it.extR);
        line(Am, Bm, it.extL, it.extR, { dash: [4, 4], width: 1 });
        if (fillOn) {
          const a1 = it.extL ? far(B, A) : A, b1 = it.extR ? far(A, B) : B, a2 = it.extL ? far(B2, A2) : A2, b2 = it.extR ? far(A2, B2) : B2;
          poly([a1, b1, b2, a2], alpha(col, 0.1), { stroke: null });
        }
        break;
      }
      case 'fib': case 'fibext': {
        if (!B) break;
        const ext = it.type === 'fibext';
        if (ext && !C) { seg(A, B, { dash: [4, 4], width: 1 }); break; }
        const levels = ext ? FIB_EXT : FIB_RET;
        const priceAt = (l) => (ext ? pr[2] + (pr[1] - pr[0]) * l : pr[1] + (pr[0] - pr[1]) * l);
        const xa = ext ? C.x : Math.min(A.x, B.x);
        const xb = it.extR ? w : ext ? C.x + Math.max(60, Math.abs(B.x - A.x)) : Math.max(A.x, B.x, Math.min(A.x, B.x) + 30);
        let prevY = null;
        for (const [l, c] of levels) {
          const y = this.Y(priceAt(l));
          if (y == null) continue;
          if (fillOn && prevY != null) poly(box(xa, prevY, xb, y), alpha(c, 0.08), { stroke: null });
          seg({ x: xa, y }, { x: xb, y }, { color: c, width: 1, dash: [] });
          text(xa + 4, y - 7, `${l} (${fmtPrice(priceAt(l))})`, { color: c, font: 11 });
          prevY = y;
        }
        seg(A, B, { dash: [4, 4], width: 1 });
        if (ext) seg(B, C, { dash: [4, 4], width: 1 });
        break;
      }
      case 'xabcd': case 'abcd': case 'hs': case 'elliott': case 'abc': {
        const labels = def.labels;
        if (it.type === 'xabcd' && fillOn) {
          if (P.length >= 3) poly([P[0], P[1], P[2]], alpha(col, 0.15), { stroke: null });
          if (P.length >= 5) poly([P[2], P[3], P[4]], alpha(col, 0.15), { stroke: null });
        }
        for (let i = 1; i < P.length; i++) seg(P[i - 1], P[i]);
        const ratio = (i0, i1, i2, i3) => Math.abs(pr[i3] - pr[i2]) / (Math.abs(pr[i1] - pr[i0]) || 1e-12);
        const diag = (i, j, r) => {
          if (!P[j]) return;
          seg(P[i], P[j], { dash: [4, 4], width: 1 });
          text((P[i].x + P[j].x) / 2, (P[i].y + P[j].y) / 2, r.toFixed(3), { color: '#fff', bg: alpha(col, 0.85), align: 'center', font: 10 });
        };
        if (it.type === 'xabcd') {
          diag(0, 2, ratio(0, 1, 1, 2));
          diag(1, 3, ratio(1, 2, 2, 3));
          if (P[4]) { diag(2, 4, ratio(2, 3, 3, 4)); diag(0, 4, ratio(0, 1, 1, 4)); }
        }
        if (it.type === 'abcd') { diag(0, 2, ratio(0, 1, 1, 2)); diag(1, 3, ratio(1, 2, 2, 3)); }
        if (it.type === 'hs' && P[4]) line(P[2], P[4], false, true, { dash: [5, 4], width: 1 });
        P.forEach((p, i) => {
          if (!labels[i]) return;
          const nb = [pr[i - 1], pr[i + 1]].filter((v) => v != null);
          const high = nb.length ? nb.every((v) => pr[i] >= v) : true;
          text(p.x, high ? p.y - 14 : p.y + 14, labels[i], { color: '#fff', bg: alpha(col, 0.9), align: 'center', font: 11 });
        });
        break;
      }
      case 'long': case 'short': {
        if (P.length < 3) break;
        const [E, T1, S] = it.pts;
        const xe = A.x, x1 = B.x, ye = A.y, yt = B.y, ys = C.y;
        poly(box(xe, ye, x1, yt), alpha(GREEN, 0.18), { stroke: null });
        poly(box(xe, ye, x1, ys), alpha(RED, 0.18), { stroke: null });
        seg({ x: xe, y: ye }, { x: x1, y: ye }, { color: '#9fa1a4', width: 1, dash: [] });
        const rr = Math.abs(T1.p - E.p) / (Math.abs(S.p - E.p) || 1e-12);
        const tp = ((T1.p - E.p) / E.p) * 100, sp = ((S.p - E.p) / E.p) * 100;
        const cx = (xe + x1) / 2;
        const up = yt < ys;
        text(cx, (up ? Math.min(yt, ye) : Math.max(yt, ye)) + (up ? -10 : 10), `Цель ${fmtPrice(T1.p)} (${pctTxt(tp)}) · RR ${rr.toFixed(2)}`, { color: '#fff', bg: alpha(GREEN, 0.9), align: 'center', font: 11 });
        text(cx, (up ? Math.max(ys, ye) : Math.min(ys, ye)) + (up ? 10 : -10), `Стоп ${fmtPrice(S.p)} (${pctTxt(sp)})`, { color: '#fff', bg: alpha(RED, 0.9), align: 'center', font: 11 });
        text(Math.max(xe, x1) + 6, ye, `Вход ${fmtPrice(E.p)}`, { color: '#fff', bg: 'rgba(60,66,80,.95)', font: 11 });
        const out = this.positionOutcome(it);
        if (out) {
          const ex = this.xy({ t: out.t, p: out.p });
          if (ex.x != null) {
            seg({ x: xe, y: ye }, ex, { color: out.win ? GREEN : RED, width: 1, dash: [3, 3] });
            text(ex.x, ex.y + (out.win === up ? -12 : 12), out.win ? `✓ Цель (${pctTxt(tp)})` : `✗ Стоп (${pctTxt(sp)})`, { color: '#fff', bg: alpha(out.win ? GREEN : RED, 0.95), align: 'center', font: 11 });
          }
        }
        o.handles = [{ x: xe, y: ye, i: 0 }, { x: x1, y: yt, i: 1 }, { x: x1, y: ys, i: 2 }];
        break;
      }
      case 'prange': case 'drange': case 'dprange': case 'ruler': {
        if (!B) break;
        const upP = pr[1] >= pr[0];
        const c = it.type === 'dprange' || it.type === 'ruler' ? (upP ? GREEN : RED) : col;
        poly(box(A.x, A.y, B.x, B.y), alpha(c, 0.13), { stroke: null });
        const mx = (A.x + B.x) / 2, my = (A.y + B.y) / 2;
        const lines = [];
        if (it.type !== 'drange') {
          seg({ x: mx, y: A.y }, { x: mx, y: B.y }, { color: c, width: 1, dash: [], head: true });
          const d = pr[1] - pr[0];
          lines.push(`${d >= 0 ? '+' : ''}${fmtPrice(d)} (${pctTxt((d / pr[0]) * 100)})`);
        }
        if (it.type !== 'prange') {
          seg({ x: A.x, y: my }, { x: B.x, y: my }, { color: c, width: 1, dash: [], head: true });
          const bars = Math.round(this.timeToLogical(it.pts[1].t) - this.timeToLogical(it.pts[0].t));
          lines.push(`${Math.abs(bars)} свечей · ${spanTxt(it.pts[1].t - it.pts[0].t)}`);
        }
        const yLbl = it.type === 'drange' ? Math.max(A.y, B.y) + 14 : upP ? Math.min(A.y, B.y) - 14 - (lines.length - 1) * 17 : Math.max(A.y, B.y) + 14;
        lines.forEach((s, i) => text(mx, yLbl + i * 17, s, { color: '#fff', bg: alpha(c, 0.92), align: 'center', font: 12 }));
        break;
      }
      case 'rect':
        if (!B) break;
        poly(box(A.x, A.y, B.x, B.y), fillOn ? alpha(col, 0.15) : null);
        o.handles.push({ x: A.x, y: B.y, i: 'c1' }, { x: B.x, y: A.y, i: 'c2' });
        break;
      case 'ellipse': {
        if (!B) break;
        const cx = (A.x + B.x) / 2, cy = (A.y + B.y) / 2, rx = Math.abs(B.x - A.x) / 2, ry = Math.abs(B.y - A.y) / 2;
        const pts = [];
        for (let k = 0; k < 48; k++) { const a = (k / 48) * Math.PI * 2; pts.push({ x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) }); }
        poly(pts, fillOn ? alpha(col, 0.15) : null);
        break;
      }
      case 'triangle':
        if (P.length === 2) seg(A, B);
        if (C) poly([A, B, C], fillOn ? alpha(col, 0.15) : null);
        break;
      case 'brush':
        for (let i = 1; i < P.length; i++) seg(P[i - 1], P[i]);
        o.handles = [];
        break;
      case 'text':
        text(A.x, A.y, it.text || 'Текст', { color: col, font: it.size || 14, base: 'top', hit: true });
        break;
      case 'callout':
        if (!B) break;
        seg(A, B, { width: 1 });
        text(B.x, B.y, it.text || 'Заметка', { color: textOn(col), bg: col, font: it.size || 13, align: 'center', hit: true, pad: 7 });
        break;
      case 'arrowup': case 'arrowdown': {
        const s = it.type === 'arrowup' ? 1 : -1;
        const y0 = A.y + s * 6;
        poly([{ x: A.x, y: y0 }, { x: A.x + 8, y: y0 + s * 10 }, { x: A.x + 3, y: y0 + s * 10 }, { x: A.x + 3, y: y0 + s * 22 }, { x: A.x - 3, y: y0 + s * 22 }, { x: A.x - 3, y: y0 + s * 10 }, { x: A.x - 8, y: y0 + s * 10 }], col, { stroke: null });
        if (it.text) text(A.x, y0 + s * 32, it.text, { color: col, align: 'center', font: 12 });
        break;
      }
    }
    // Подпись на линии / прямоугольнике
    if (it.text && TEXT_ON_LINE.has(it.type) && (o.segs.length || o.polys.length)) {
      if (it.type === 'hline' || it.type === 'hray') text(w - 8, A.y - 10, it.text, { color: col, align: 'right', font: 12 });
      else if (it.type === 'vline') text(A.x + 5, 14, it.text, { color: col, font: 12 });
      else if (it.type === 'rect' && B) text(Math.min(A.x, B.x) + 5, Math.min(A.y, B.y) + 10, it.text, { color: col, font: 12 });
      else if (B) text(B.x + 6, B.y - 10, it.text, { color: col, font: 12 });
    }
    return o;
  }

  /** Чем закончилась нарисованная позиция: первой коснулись цели или стопа (в одной свече — считаем стоп). */
  positionOutcome(it) {
    const [E, T1, S] = it.pts;
    const long = T1.p > E.p;
    const tEnd = Math.max(T1.t, E.t);
    for (const k of this.pc.data) {
      if (k.t <= E.t) continue;
      if (k.t > tEnd) break;
      if (long ? k.l <= S.p : k.h >= S.p) return { win: false, t: k.t, p: S.p };
      if (long ? k.h >= T1.p : k.l <= T1.p) return { win: true, t: k.t, p: T1.p };
    }
    return null;
  }

  // ---------- Отрисовка ----------
  frame() {
    if (!this.pc.el.offsetParent) return;
    const ts = this.pc.chart.timeScale();
    const ref = this.pc.data.length ? this.pc.data[this.pc.data.length - 1].c : 1;
    const sig = [this.pc.el.clientWidth, this.pc.el.clientHeight, ts.logicalToCoordinate(0), ts.logicalToCoordinate(100),
      this.pc.candle.priceToCoordinate(ref), this.pc.candle.priceToCoordinate(ref * 1.01)].join();
    if (sig === this.sig && !this.dirty) return;
    this.sig = sig;
    this.dirty = false;
    this.draw();
  }

  draw() {
    const dpr = window.devicePixelRatio || 1;
    const W = this.pc.el.clientWidth, H = this.pc.el.clientHeight;
    if (this.canvas.width !== Math.round(W * dpr) || this.canvas.height !== Math.round(H * dpr)) {
      this.canvas.width = Math.round(W * dpr);
      this.canvas.height = Math.round(H * dpr);
      this.canvas.style.width = W + 'px';
      this.canvas.style.height = H + 'px';
    }
    const g = this.g;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    if (!this.pc.data.length) return;
    const { w, h } = this.pane();
    g.save();
    g.beginPath();
    g.rect(0, 0, w, h);
    g.clip();
    if (this.marks) this.drawMarks(g, w);
    if (this.levelPts?.length) this.drawTouches(g, this.levelPts, cssVar('--chart-level', '#9fa1a4'));
    for (const it of this.temp) if (it.type === 'signal') this.drawSignal(g, it.f, it.pts);
    if (this.visible) for (const it of this.items) this.drawItem(g, it);
    if (this.draft) this.drawItem(g, this.draft, true);
    if (this.ruler) this.drawItem(g, this.ruler);
    g.restore();
    // Подписи цен на шкале: горизонтальные линии и точки выделенного рисунка
    const labels = [];
    if (this.visible) for (const it of this.items) if (it.type === 'hline' || it.type === 'hray') labels.push([it.pts[0].p, it.color]);
    if (this.sel && !['brush', 'hline', 'hray', 'vline', 'text'].includes(this.sel.type)) {
      for (const q of this.sel.pts) labels.push([q.p, this.sel.color || '#4c8dff']);
    }
    if (this.marks && !this.marks.compact) for (const e of this.marks.ext) labels.unshift([e.p, cssVar('--chart-ext', '#6b7385')]);
    for (const [p, c] of labels) this.axisLabel(g, p, c, w, h);
  }

  /**
   * Непробитые хаи и лои: тонкая линия от разворота вправо до шкалы, подпись «цена ТФ» у начала линии.
   * Хай и лой дня — пунктир через весь график с подписью у шкалы.
   */
  drawMarks(g, w) {
    const m = this.marks, font = m.compact ? 9 : 10;
    const col = cssVar('--chart-ext', '#6b7385'), txt = cssVar('--chart-text', '#8b95a7');
    g.lineWidth = 1;
    g.setLineDash([]);
    for (const e of m.ext) {
      const x = Math.max(0, this.X(e.t) ?? 0), y = this.Y(e.p);
      if (y == null) continue;
      g.strokeStyle = col;
      g.beginPath(); g.moveTo(x, y + 0.5); g.lineTo(w, y + 0.5); g.stroke();
      this.label(g, { x: x + 3, y: e.kind === 'hi' ? y - 7 : y + 8, s: `${fmtPrice(e.p)} ${t(TF_LABEL[m.tf] || m.tf)}`, color: txt, font });
    }
    if (m.day) {
      const DAYC = cssVar('--chart-day', '#5aa9e6');
      g.strokeStyle = DAYC;
      g.setLineDash([5, 4]);
      for (const [p, k] of [[m.day.hi, 'hi'], [m.day.lo, 'lo']]) {
        const y = this.Y(p);
        if (y == null) continue;
        g.beginPath(); g.moveTo(0, y + 0.5); g.lineTo(w, y + 0.5); g.stroke();
        this.label(g, { x: w - 4, y: k === 'hi' ? y - 7 : y + 8, s: tf(k === 'hi' ? 'Хай дня {0}' : 'Лой дня {0}', fmtPrice(p)), color: DAYC, font, align: 'right' });
      }
      g.setLineDash([]);
    }
  }

  axisLabel(g, p, c, w, h) {
    const y = this.Y(p);
    if (y == null || y < 0 || y > h) return;
    const sw = this.pc.chart.priceScale('right').width();
    g.font = '11px "Segoe UI", sans-serif';
    g.fillStyle = c;
    g.fillRect(w, y - 9, sw, 18);
    g.fillStyle = textOn(c);
    g.textBaseline = 'middle';
    g.fillText(fmtPrice(p), w + 5, y);
    g.textBaseline = 'alphabetic';
  }

  label(g, t) {
    const size = t.font || 11;
    g.font = `${size}px "Segoe UI", sans-serif`;
    const tw = g.measureText(t.s).width, th = size + 5, pad = t.bg ? (t.pad ?? 4) : 0;
    const x0 = t.align === 'center' ? t.x - tw / 2 : t.align === 'right' ? t.x - tw : t.x;
    const y0 = t.base === 'top' ? t.y : t.y - th / 2;
    const extra = pad > 4 ? pad - 4 : 0;
    if (t.bg) {
      g.fillStyle = t.bg;
      g.beginPath();
      g.roundRect(x0 - pad, y0 - extra, tw + pad * 2, th + extra * 2, 4);
      g.fill();
    }
    g.fillStyle = t.bg ? t.color || '#fff' : ink(t.color || '#fff');
    g.textBaseline = 'middle';
    g.fillText(t.s, x0, y0 + th / 2);
    g.textBaseline = 'alphabetic';
    return { x0: x0 - pad - 2, y0: y0 - extra - 2, x1: x0 + tw + pad + 2, y1: y0 + th + extra + 2 };
  }

  drawItem(g, it, isDraft = false) {
    const o = this.geo(it);
    const active = isDraft || it === this.sel || it === this.hover;
    for (const p of o.polys) {
      g.beginPath();
      p.pts.forEach((q, i) => (i ? g.lineTo(q.x, q.y) : g.moveTo(q.x, q.y)));
      g.closePath();
      if (p.fill) { g.fillStyle = p.fill; g.fill(); }
      if (p.stroke) {
        g.strokeStyle = p.stroke;
        g.lineWidth = p.width + (active ? 0.6 : 0);
        g.setLineDash(p.dash || []);
        g.stroke();
      }
    }
    for (const s of o.segs) {
      g.strokeStyle = s.color;
      g.lineWidth = s.width + (active ? 0.6 : 0);
      g.setLineDash(s.dash || []);
      g.beginPath();
      g.moveTo(s.a.x, s.a.y);
      g.lineTo(s.b.x, s.b.y);
      g.stroke();
      if (s.head) {
        const ang = Math.atan2(s.b.y - s.a.y, s.b.x - s.a.x), L = 9;
        g.setLineDash([]);
        g.beginPath();
        g.moveTo(s.b.x - L * Math.cos(ang - 0.45), s.b.y - L * Math.sin(ang - 0.45));
        g.lineTo(s.b.x, s.b.y);
        g.lineTo(s.b.x - L * Math.cos(ang + 0.45), s.b.y - L * Math.sin(ang + 0.45));
        g.stroke();
        if (MEASURE.has(it.type)) {
          g.beginPath();
          g.moveTo(s.a.x + L * Math.cos(ang - 0.45), s.a.y + L * Math.sin(ang - 0.45));
          g.lineTo(s.a.x, s.a.y);
          g.lineTo(s.a.x + L * Math.cos(ang + 0.45), s.a.y + L * Math.sin(ang + 0.45));
          g.stroke();
        }
      }
    }
    g.setLineDash([]);
    for (const t of o.texts) t.box = this.label(g, t);
    if (it.alert && o.segs[0]) {
      const s = o.segs[0];
      const { w } = this.pane();
      const x = Math.min(Math.max(s.a.x, s.b.x), w - 24);
      const y = s.a.x === s.b.x ? s.a.y : s.a.y + ((s.b.y - s.a.y) * (x - s.a.x)) / (s.b.x - s.a.x || 1);
      g.font = '12px "Segoe UI Emoji", sans-serif';
      g.fillText('🔔', x + 4, y - 6);
    }
    if (isDraft || it === this.sel) {
      for (const p of o.handles) {
        if (p.x == null || p.y == null) continue;
        g.beginPath();
        g.arc(p.x, p.y, 4.5, 0, Math.PI * 2);
        g.fillStyle = cssVar('--panel', '#0f131b');
        g.fill();
        g.lineWidth = 1.8;
        g.strokeStyle = it.locked ? '#9fa1a4' : it.color || '#4c8dff';
        g.stroke();
      }
    }
    it._geo = o;
  }

  /** План сделки по сигналу: зоны стопа и цели, три тейка, вход и ход сделки. */
  /** Точки касаний уровня: развороты цены (максимумы и минимумы), из которых он сложился. */
  drawTouches(g, pts, color, r = 3) {
    g.fillStyle = color;
    g.strokeStyle = cssVar('--panel', '#0f131b');
    g.lineWidth = 1.5;
    for (const q of pts) {
      const x = this.X(q.t), y = this.Y(q.p);
      if (x == null || y == null) continue;
      g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill(); g.stroke();
    }
  }

  drawSignal(g, f, pts = []) {
    const s = f.dir === 'long' ? 1 : -1;
    const last = this.pc.data[this.pc.data.length - 1].t;
    const xs = this.X(f.t); // свеча сигнала
    const x0 = this.X(f.confirmT ?? f.t); // вход — по закрытию подтверждающей свечи (или сигнальной)
    let x1 = this.X(f.closedAt ?? last + TF_MS[this.pc.tf]);
    if (x0 == null || x1 == null) return;
    x1 = Math.max(x1, x0 + 40);
    // Уровень, от которого сигнал: выделенная линия от первого касания, точки касаний и подпись.
    if (f.level != null) {
      const yl = this.Y(f.level), YEL = '#f5c242';
      const xa = pts.length ? Math.min(this.X(pts[0].t) ?? x0 - 80, x0 - 20) : x0 - 80;
      g.strokeStyle = alpha(YEL, 0.95); g.lineWidth = 2; g.setLineDash([]);
      g.beginPath(); g.moveTo(xa, yl); g.lineTo(x1, yl); g.stroke();
      this.drawTouches(g, pts, YEL, 4);
      const n = f.q?.touches || pts.length;
      // Подпись — над линией для лонга (до пробоя цена была под уровнем, там же подписи «сигнал»/«подтверждение»), под ней — для шорта.
      this.label(g, { x: xa + 2, y: yl - s * 12, s: tf('уровень сигнала {0} · {1} кас.', fmtPrice(f.level), n) + (f.q?.htf ? ` · ${t(TF_LABEL[f.q.htf] || f.q.htf)}` : ''), bg: alpha(YEL, 0.92), color: '#1a2130', font: 10 });
    }
    // Свеча сигнала и свеча подтверждения — подписи под (над) ними.
    // Свечи стоят вплотную — вторую подпись опускаем ниже первой, чтобы они не наложились.
    const mark = (tt, txt, off) => {
      const k = this.pc.data.find((c) => c.t === tt), x = this.X(tt);
      const y = k ? this.Y(s > 0 ? k.l : k.h) : null;
      if (x == null || y == null) return;
      g.strokeStyle = 'rgba(76,141,255,.9)'; g.lineWidth = 1; g.setLineDash([2, 2]);
      g.beginPath(); g.moveTo(x, y + s * 3); g.lineTo(x, y + (s > 0 ? off - 7 : -off + 7)); g.stroke(); g.setLineDash([]);
      this.label(g, { x, y: y + (s > 0 ? off : -off), s: txt, bg: 'rgba(76,141,255,.9)', color: '#fff', font: 10, align: 'center' });
    };
    if (xs != null) mark(f.t, t(f.manual ? 'ручной вход' : 'сигнал'), 18);
    if (f.confirmT) mark(f.confirmT, t('подтверждение'), 38);
    const ye = this.Y(f.entry), ys = this.Y(f.stop), y3 = this.Y(f.tps[f.tps.length - 1]);
    g.fillStyle = alpha(RED, 0.13);
    g.fillRect(x0, Math.min(ye, ys), x1 - x0, Math.abs(ys - ye));
    g.fillStyle = alpha(GREEN, 0.11);
    g.fillRect(x0, Math.min(ye, y3), x1 - x0, Math.abs(y3 - ye));
    const hl = (y, c, dash, wd) => { g.strokeStyle = c; g.lineWidth = wd; g.setLineDash(dash); g.beginPath(); g.moveTo(x0, y); g.lineTo(x1, y); g.stroke(); };
    hl(ye, '#4c8dff', [], 2);
    hl(ys, RED, [], 1.5);
    f.tps.forEach((p, i) => hl(this.Y(p), GREEN, i === f.tps.length - 1 ? [] : [5, 4], 1.3));
    if (f.sl !== f.stop && f.status === 'active') { // стоп после переноса
      const mv = [...f.events].reverse().find((e) => /^tp\d$/.test(e.k));
      const xs = mv ? this.X(mv.t) : x0;
      g.strokeStyle = RED; g.setLineDash([2, 3]); g.lineWidth = 1.5;
      g.beginPath(); g.moveTo(xs, this.Y(f.sl)); g.lineTo(x1, this.Y(f.sl)); g.stroke();
    }
    g.setLineDash([]);
    const pct = (p) => pctTxt(((p - f.entry) / f.entry) * 100 * s);
    const lab = (y, txt, bg) => this.label(g, { x: x1 + 6, y, s: txt, bg, color: '#fff', font: 11 });
    f.tps.forEach((p, i) => lab(this.Y(p), `TP${i + 1} ${fmtPrice(p)} (${pct(p)})${f.stage > i ? ' ✓' : ''}`, alpha(GREEN, 0.9)));
    lab(ye, tf('Вход {0}', fmtPrice(f.entry)), 'rgba(76,141,255,.95)');
    lab(ys, tf('Стоп {0}', fmtPrice(f.stop)) + ` (${pct(f.stop)})${f.reason === 'sl' ? ' ✗' : ''}`, alpha(RED, 0.9));
    for (const e of f.events) {
      const x = this.X(e.t), y = this.Y(e.p);
      if (x == null || y == null) continue;
      const good = /^tp/.test(e.k);
      const c = good ? GREEN : e.k === 'be' || e.k === 'time' ? '#9fa1a4' : RED;
      g.beginPath(); g.arc(x, y, 5, 0, Math.PI * 2); g.fillStyle = c; g.fill();
      g.lineWidth = 1.5; g.strokeStyle = '#0f131b'; g.stroke();
      if (e.k === 'tp') continue; // последний тейк уже отмечен своей точкой
      const txt = t({ tp1: 'TP1 ✓', tp2: 'TP2 ✓', tp3: 'TP3 ✓', sl: 'Стоп', be: 'Безубыток', tp1s: 'Стоп на TP1', time: 'Время вышло' }[e.k] || e.k);
      this.label(g, { x, y: y + ((good ? s : -s) > 0 ? -14 : 14), s: txt, bg: alpha(c, 0.92), color: '#fff', font: 10, align: 'center' });
    }
    if (f.status === 'closed') {
      this.label(g, { x: (x0 + x1) / 2, y: Math.min(ye, ys, y3) - 14, s: tf('Итог {0}', pctTxt(f.result)) + ` · ${f.resultR > 0 ? '+' : ''}${f.resultR}R`, bg: f.result > 0 ? alpha(GREEN, 0.95) : alpha(RED, 0.95), color: '#fff', font: 12, align: 'center' });
    }
  }

  // ---------- Попадание мышью ----------
  hitTest(x, y) {
    const near = 6;
    const order = this.sel ? [this.sel, ...[...this.items].reverse().filter((i) => i !== this.sel)] : [...this.items].reverse();
    for (const it of order) {
      const o = it._geo || this.geo(it);
      if (it === this.sel) for (const p of o.handles) if (p.x != null && Math.hypot(x - p.x, y - p.y) <= near + 2) return { it, part: p.i };
      for (const s of o.segs) if (distToSeg(x, y, s.a, s.b) <= near) return { it, part: 'body' };
      for (const p of o.polys) if (p.fill && inPoly(x, y, p.pts)) return { it, part: 'body' };
      for (const p of o.polys) for (let i = 0; i < p.pts.length; i++) if (p.stroke && distToSeg(x, y, p.pts[i], p.pts[(i + 1) % p.pts.length]) <= near) return { it, part: 'body' };
      for (const t of o.texts) if (t.hit && t.box && x >= t.box.x0 && x <= t.box.x1 && y >= t.box.y0 && y <= t.box.y1) return { it, part: 'body' };
    }
    return null;
  }

  // ---------- Мышь и клавиатура ----------
  bind() {
    const host = this.pc.el;
    const local = (e) => { const r = host.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    const inPane = ({ x, y }) => { const { w, h } = this.pane(); return x >= 0 && y >= 0 && x < w && y < h; };
    const swallow = (e) => { this.swallowing = true; e.stopPropagation(); e.preventDefault(); };

    host.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('.draw-panel, .alert-plus')) return;
      this.closeFly();
      const pos = local(e);
      if (!inPane(pos) || !this.pc.data.length) return;
      if (this.tool !== 'cursor') {
        swallow(e);
        this.toolDown(pos);
        return;
      }
      if (this.ruler) { this.ruler = null; this.dirty = true; }
      const hit = this.visible ? this.hitTest(pos.x, pos.y) : null;
      if (!hit) { if (this.sel) this.select(null); return; }
      swallow(e);
      if (hit.it !== this.sel) this.select(hit.it);
      if (!hit.it.locked) this.drag = { it: hit.it, part: hit.part, start: this.pointAt(pos.x, pos.y, false, true), orig: clone(hit.it), moved: false };
    }, true);
    // Двойной клик по тексту — сразу редактировать
    host.addEventListener('dblclick', () => {
      if (this.sel && (TOOLS[this.sel.type]?.text || TEXT_ON_LINE.has(this.sel.type))) this.panel.querySelector('[data-p="text"]')?.select();
    }, true);
    // Пока рисуем или тянем рисунок, график не должен двигаться и ловить клики
    for (const type of ['mousedown', 'touchstart', 'click', 'dblclick']) {
      host.addEventListener(type, (e) => { if (this.swallowing) { e.stopPropagation(); e.preventDefault(); } }, true);
    }

    host.addEventListener('pointermove', (e) => {
      if (this.drag) return;
      const pos = local(e);
      if (this.draft) {
        if (this.draft.type === 'brush') {
          if (!this.brushing) return;
          const last = this.draft._lastPx;
          if (last && Math.hypot(pos.x - last.x, pos.y - last.y) < 3) return;
          const pt = this.pointAt(pos.x, pos.y, false, true);
          if (pt) { this.draft.pts.push(pt); this.draft._lastPx = pos; this.dirty = true; }
          return;
        }
        const pt = this.pointAt(pos.x, pos.y);
        if (pt) { this.draft.pts[this.draft.pts.length - 1] = pt; this.dirty = true; }
        return;
      }
      if (this.tool !== 'cursor') return this.cursor('cross');
      const hit = this.visible && inPane(pos) ? this.hitTest(pos.x, pos.y) : null;
      if ((hit?.it || null) !== this.hover) { this.hover = hit?.it || null; this.dirty = true; }
      this.cursor(hit ? (hit.part === 'body' && !hit.it.locked ? 'move' : 'pointer') : '');
    });

    const onMove = (e) => {
      if (!this.drag) return;
      const d = this.drag, it = d.it, o = d.orig;
      const pos = local(e);
      const pt = this.pointAt(pos.x, pos.y, d.part !== 'body', d.part === 'body');
      if (!pt || !d.start) return;
      if (d.part === 'body') {
        const tf = TF_MS[this.pc.tf];
        const dt = it.type === 'hline' ? 0 : Math.round((pt.t - d.start.t) / tf) * tf;
        const dp = it.type === 'vline' ? 0 : pt.p - d.start.p;
        it.pts = o.pts.map((q) => ({ t: q.t + dt, p: it.type === 'brush' ? q.p + dp : this.roundPrice(q.p + dp) }));
      } else this.movePoint(it, d.part, pt);
      d.moved = true;
      this.dirty = true;
    };
    const onUp = (e) => {
      if (this.drag) {
        if (this.drag.moved) { this.record(this.drag.orig, clone(this.drag.it)); this.save(this.drag.it); this.renderPanel(); }
        this.drag = null;
      } else if (this.draft?.type === 'brush' && this.brushing) {
        this.brushing = false;
        const d = this.draft;
        this.draft = null;
        if (d.pts.length > 1) this.create({ type: 'brush', pts: d.pts, color: d.color, width: d.width });
      } else if (this.draft?.down && TOOLS[this.draft.type].n === 2) {
        const pos = local(e);
        if (Math.hypot(pos.x - this.draft.down.x, pos.y - this.draft.down.y) > 8) {
          const pt = this.pointAt(pos.x, pos.y);
          if (pt) { this.draft.pts[1] = pt; this.finishDraft(); }
        } else this.draft.down = null;
      }
      setTimeout(() => { this.swallowing = false; }, 0);
    };
    const onKey = (e) => {
      if (!host.offsetParent || e.target.matches?.('input, select, textarea')) return;
      const k = e.key.toLowerCase();
      if (e.key === 'Escape') {
        this.draft = null; this.ruler = null; this.brushing = false; this.setTool('cursor'); this.select(null); this.closeFly();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && this.sel) {
        e.preventDefault();
        this.remove(this.sel);
      } else if ((e.ctrlKey || e.metaKey) && (k === 'z' || k === 'я')) { // i18n-skip: русская раскладка
        e.preventDefault();
        if (e.shiftKey) this.redo(); else this.undo();
      } else if ((e.ctrlKey || e.metaKey) && (k === 'y' || k === 'н')) { // i18n-skip
        e.preventDefault();
        this.redo();
      } else {
        const a = actionFor(e);
        if (a?.startsWith('draw:') && TOOLS[a.slice(5)]) { e.preventDefault(); this.setTool(a.slice(5)); }
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('keydown', onKey);
    this.cleanup.push(() => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('keydown', onKey);
    });
  }

  toolDown(pos) {
    const tool = this.tool;
    if (tool === 'alert') {
      const p = this.pc.candle.coordinateToPrice(pos.y);
      if (p != null) this.pc.opts.onAlertPrice?.(this.pc.sym, this.roundPrice(p));
      if (!this.keep) this.setTool('cursor');
      return;
    }
    const def = TOOLS[tool];
    if (def.n === 0) {
      const pt = this.pointAt(pos.x, pos.y, false, true);
      if (!pt) return;
      const st = this.styleFor(tool);
      this.draft = { type: tool, pts: [pt], color: st.color, width: st.width, _lastPx: pos };
      this.brushing = true;
      return;
    }
    const pt = this.pointAt(pos.x, pos.y);
    if (!pt) return;
    if (def.n === 1) {
      if (tool === 'long' || tool === 'short') return this.createPosition(tool, pt);
      return this.create({ type: tool, pts: [pt] });
    }
    if (!this.draft) {
      this.ruler = null;
      this.draft = { type: tool, pts: [pt, { ...pt }], ...this.styleFor(tool), extL: !!def.extL, extR: !!def.extR, fill: def.fill ? true : undefined, down: pos };
    } else {
      this.draft.pts[this.draft.pts.length - 1] = pt;
      if (this.draft.pts.length >= def.n) this.finishDraft();
      else this.draft.pts.push({ ...pt });
    }
    this.dirty = true;
  }

  movePoint(it, i, pt) {
    if (it.type === 'long' || it.type === 'short') {
      if (i === 0) it.pts[0] = { t: pt.t, p: pt.p };
      else { it.pts[i] = { t: pt.t, p: pt.p }; it.pts[3 - i].t = pt.t; }
    } else if (it.type === 'hline') it.pts[0] = { t: it.pts[0].t, p: pt.p };
    else if (it.type === 'vline') it.pts[0] = { t: pt.t, p: it.pts[0].p };
    else if (i === 'c1') { it.pts[0].t = pt.t; it.pts[1].p = pt.p; }
    else if (i === 'c2') { it.pts[1].t = pt.t; it.pts[0].p = pt.p; }
    else if (typeof i === 'number') it.pts[i] = { t: pt.t, p: pt.p };
  }

  cursor(kind) {
    const h = this.pc.el;
    h.classList.toggle('cur-cross', kind === 'cross');
    h.classList.toggle('cur-move', kind === 'move');
    h.classList.toggle('cur-pointer', kind === 'pointer');
  }

  styleFor(type) {
    const def = TOOLS[type] || {};
    const st = this.styles[type] || {};
    return { color: st.color || def.color || '#ffffff', width: st.width || def.width || 2, style: st.style || 'solid' };
  }

  rememberStyle(it) {
    this.styles[it.type] = { color: it.color, width: it.width, style: it.style };
    lsSet('styles', this.styles);
  }

  finishDraft() {
    const d = this.draft;
    this.draft = null;
    this.dirty = true;
    if (d.pts.every((q) => q.t === d.pts[0].t && q.p === d.pts[0].p)) return;
    if (d.type === 'ruler') {
      this.ruler = { type: 'ruler', pts: d.pts, color: '#4c8dff', width: 1 };
      if (!this.keep) this.setTool('cursor');
      return;
    }
    delete d.down;
    this.create(d);
  }

  createPosition(type, pt) {
    const { h } = this.pane();
    const top = this.pc.candle.coordinateToPrice(0), bot = this.pc.candle.coordinateToPrice(h);
    const risk = Math.abs(top - bot) * 0.06 || pt.p * 0.01;
    const s = type === 'long' ? 1 : -1;
    const t1 = pt.t + 24 * TF_MS[this.pc.tf];
    this.create({ type, pts: [pt, { t: t1, p: this.roundPrice(pt.p + s * 2 * risk) }, { t: t1, p: this.roundPrice(pt.p - s * risk) }] });
  }

  create(obj) {
    const def = TOOLS[obj.type];
    const st = this.styleFor(obj.type);
    const it = {
      s: this.pc.sym, color: st.color, width: st.width, style: st.style, text: '', size: def.text ? 14 : undefined,
      extL: !!def.extL, extR: !!def.extR, fill: def.fill ? true : undefined, alert: false, locked: false, ...obj,
      id: genId(), pts: obj.pts.map((q) => ({ t: Math.round(q.t), p: q.p })),
    };
    delete it._lastPx;
    delete it.down;
    delete it._geo;
    this.items.push(it);
    this.record(null, clone(it));
    this.save(it);
    if (!this.keep) this.setTool('cursor');
    this.select(it);
    if (def.text) setTimeout(() => this.panel?.querySelector('[data-p="text"]')?.select(), 0);
  }

  async save(it) {
    this.sync('upsert', it.s, { item: clone(it) });
    try { await post('/api/drawings', clone(it)); } catch (e) { console.warn('Рисунок не сохранён:', e.message); }
  }

  remove(it, record = true) {
    if (record) this.record(clone(it), null);
    this.items = this.items.filter((x) => x.id !== it.id);
    if (this.sel?.id === it.id) this.select(null);
    if (this.hover?.id === it.id) this.hover = null;
    this.sync('remove', it.s, { id: it.id });
    fetch('/api/drawings?id=' + encodeURIComponent(it.id), { method: 'DELETE' });
    this.dirty = true;
  }

  // ---------- Одни рисунки на всех графиках страницы (и в других вкладках этого браузера) ----------
  sync(op, sym, extra = {}) {
    emit('draw-sync', { src: this, op, sym, ...extra });
    try { drawChannel?.postMessage({ op, sym, ...extra }); } catch {}
  }
  applySync(d) {
    if (d.src === this || this.destroyed) return;
    if (d.op === 'visible') { this.visible = d.visible; if (!this.visible && this.interactive) this.select(null); this.paintTools(); this.dirty = true; return; }
    if (d.op === 'clear-all') { this.items = []; this.sel = this.hover = null; if (this.interactive) this.renderPanel(); this.dirty = true; return; }
    if (d.sym !== this.sym) return;
    if (d.op === 'upsert') {
      const it = clone(d.item);
      const i = this.items.findIndex((x) => x.id === it.id);
      if (i >= 0) this.items[i] = it; else this.items.push(it);
      if (this.sel?.id === it.id) { this.sel = it; if (this.interactive) this.renderPanel(); }
      if (this.hover?.id === it.id) this.hover = it;
    } else if (d.op === 'remove') {
      this.items = this.items.filter((x) => x.id !== d.id);
      if (this.sel?.id === d.id) this.select(null);
      if (this.hover?.id === d.id) this.hover = null;
    } else if (d.op === 'clear') {
      this.items = [];
      this.sel = this.hover = null;
      if (this.interactive) this.renderPanel();
    }
    this.dirty = true;
  }

  select(it) {
    this.sel = it;
    this.palOpen = false;
    this.renderPanel();
    this.dirty = true;
  }

  // ---------- Отмена и повтор ----------
  record(before, after) {
    this.undoStack.push({ before, after });
    if (this.undoStack.length > 200) this.undoStack.shift();
    this.redoStack = [];
    this.paintTools();
  }

  applySnap(snap, id) {
    if (!snap) {
      const it = this.items.find((x) => x.id === id);
      if (it) this.remove(it, false);
    } else {
      const it = clone(snap);
      const i = this.items.findIndex((x) => x.id === it.id);
      if (i >= 0) this.items[i] = it; else this.items.push(it);
      this.save(it);
      this.select(it);
    }
    this.dirty = true;
  }

  undo() {
    const op = this.undoStack.pop();
    if (!op) return;
    this.applySnap(op.before, (op.after || op.before).id);
    this.redoStack.push(op);
    this.paintTools();
  }

  redo() {
    const op = this.redoStack.pop();
    if (!op) return;
    this.applySnap(op.after, (op.after || op.before).id);
    this.undoStack.push(op);
    this.paintTools();
  }

  setTool(t) {
    if (t !== 'cursor' && needAuth('draw')) t = 'cursor'; // гостю рисовать нельзя — рисунки хранятся в аккаунте
    this.tool = t;
    this.draft = null;
    this.brushing = false;
    if (t !== 'cursor') this.select(null);
    const grp = GROUPS.find(([, , list]) => list.includes(t));
    if (grp) { this.groupCur[grp[0]] = t; lsSet('groupCur', this.groupCur); }
    this.cursor(t === 'cursor' ? '' : 'cross');
    this.paintTools();
    this.dirty = true;
  }

  // ---------- Панель инструментов ----------
  buildTools() {
    const el = this.toolsEl;
    const btn = (attrs, icon, title, corner = false) => `<button ${attrs} title="${esc(title)}">${icon}${corner ? '<i class="cor" data-fly></i>' : ''}</button>`;
    const hk = (t) => (keyOf('draw:' + t) ? ` (${keyLabel(keyOf('draw:' + t))})` : '');
    el.innerHTML =
      btn('data-tool="cursor"', ICONS.cursor, 'Курсор (Esc)') +
      '<div class="sep"></div>' +
      this.favs.map((t) => btn(`data-tool="${t}"`, ICONS[t], TOOLS[t].name + hk(t))).join('') +
      '<div class="sep"></div>' +
      GROUPS.map(([g]) => btn(`data-group="${g}"`, '', '', true)).join('') +
      '<div class="sep"></div>' +
      btn('data-act="magnet"', ICONS.magnet, 'Магнит: точки прилипают к ценам свечи. Уголок — режим', true) +
      btn('data-act="keep"', ICONS.keep, 'Режим рисования: инструмент остаётся выбранным после рисования') +
      btn('data-act="eye"', ICONS.eye, 'Показать / скрыть мои рисунки') +
      btn('data-act="trash"', ICONS.trash, 'Удаление рисунков', true) +
      '<div class="sep"></div>' +
      btn('data-act="undo"', ICONS.undo, 'Отменить (Ctrl+Z)') +
      btn('data-act="redo"', ICONS.redo, 'Повторить (Ctrl+Y)') +
      btn('data-tool="alert"', ICONS.bell, 'Алерт на цене: кликните по графику на нужном уровне');
    if (!this.toolsBound) {
      this.toolsBound = true;
      el.addEventListener('click', (e) => this.onToolsClick(e));
      el.addEventListener('contextmenu', (e) => {
        const b = e.target.closest('[data-group], [data-act="magnet"], [data-act="trash"]');
        if (b) { e.preventDefault(); this.openFly(b); }
      });
    }
    this.paintTools();
  }

  onToolsClick(e) {
    const b = e.target.closest('button');
    if (!b) return;
    if (e.target.closest('[data-fly]') || b.dataset.act === 'trash') return this.fly && this.flyBtn === b ? this.closeFly() : this.openFly(b);
    this.closeFly();
    if (b.dataset.tool) return this.setTool(b.dataset.tool === this.tool && b.dataset.tool !== 'cursor' ? 'cursor' : b.dataset.tool);
    if (b.dataset.group) {
      const cur = this.groupTool(b.dataset.group);
      return this.setTool(this.tool === cur ? 'cursor' : cur);
    }
    const act = b.dataset.act;
    if (act === 'magnet') { this.magnet = this.magnet === 'off' ? 'weak' : 'off'; lsSet('magnet', this.magnet); }
    if (act === 'keep') { this.keep = !this.keep; lsSet('keep', this.keep); }
    if (act === 'eye') { this.visible = !this.visible; lsSet('visible', this.visible); if (!this.visible) this.select(null); this.sync('visible', null, { visible: this.visible }); }
    if (act === 'undo') this.undo();
    if (act === 'redo') this.redo();
    this.paintTools();
    this.dirty = true;
  }

  groupTool(g) {
    const list = GROUPS.find(([k]) => k === g)[2];
    return list.includes(this.groupCur[g]) ? this.groupCur[g] : list[0];
  }

  paintTools() {
    const el = this.toolsEl;
    if (!el) return;
    el.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('on', b.dataset.tool === this.tool));
    for (const [g, name, list] of GROUPS) {
      const b = el.querySelector(`[data-group="${g}"]`);
      if (!b) continue;
      const cur = this.groupTool(g);
      if (b.dataset.icon !== cur) {
        b.dataset.icon = cur;
        b.innerHTML = ICONS[cur] + '<i class="cor" data-fly></i>';
        b.title = `${name}: ${TOOLS[cur].name}. Уголок или правый клик — все инструменты группы`;
      }
      b.classList.toggle('on', list.includes(this.tool));
    }
    el.querySelector('[data-act="magnet"]')?.classList.toggle('on', this.magnet !== 'off');
    el.querySelector('[data-act="keep"]')?.classList.toggle('on', this.keep);
    const eye = el.querySelector('[data-act="eye"]');
    if (eye && eye.dataset.icon !== String(this.visible)) {
      eye.dataset.icon = String(this.visible);
      eye.innerHTML = this.visible ? ICONS.eye : ICONS.eyeoff;
      eye.classList.toggle('on', !this.visible);
    }
    el.querySelector('[data-act="undo"]')?.toggleAttribute('disabled', !this.undoStack.length);
    el.querySelector('[data-act="redo"]')?.toggleAttribute('disabled', !this.redoStack.length);
  }

  openFly(btn) {
    this.closeFly();
    const fly = document.createElement('div');
    fly.className = 'draw-fly';
    const r = btn.getBoundingClientRect();
    let html = '';
    if (btn.dataset.group) {
      const [, name, list] = GROUPS.find(([g]) => g === btn.dataset.group);
      html = `<div class="fh">${name}</div>` + list.map((t) => `<div class="fi ${t === this.tool ? 'on' : ''}" data-tool="${t}">${ICONS[t]}<span>${TOOLS[t].name}</span>
        <em>${keyOf('draw:' + t) ? keyLabel(keyOf('draw:' + t)) : ''}</em><b class="star ${this.favs.includes(t) ? 'on' : ''}" data-fav="${t}" title="В избранное — кнопка наверху панели">★</b></div>`).join('');
    } else if (btn.dataset.act === 'magnet') {
      html = '<div class="fh">Магнит</div>' + [['off', 'Выключен'], ['weak', 'Слабый — прилипает, если курсор рядом с ценой свечи'], ['strong', 'Сильный — всегда к ближайшей цене свечи']]
        .map(([v, l]) => `<div class="fi ${this.magnet === v ? 'on' : ''}" data-magnet="${v}">${ICONS.magnet}<span>${l}</span></div>`).join('');
    } else if (btn.dataset.act === 'trash') {
      html = '<div class="fh">Удаление</div>' +
        `<div class="fi ${this.sel ? '' : 'off'}" data-del="sel">${ICONS.trash}<span>Удалить выбранный рисунок</span><em>Del</em></div>` +
        `<div class="fi" data-del="sym">${ICONS.trash}<span>Удалить все рисунки на ${baseOf(this.pc.sym || '')}</span></div>` +
        `<div class="fi" data-del="all">${ICONS.trash}<span>Удалить все рисунки на всех монетах</span></div>`;
    }
    fly.innerHTML = html;
    document.body.append(fly);
    fly.style.left = r.right + 6 + 'px';
    fly.style.top = Math.max(8, Math.min(r.top, window.innerHeight - fly.offsetHeight - 8)) + 'px';
    fly.addEventListener('click', (e) => this.onFlyClick(e));
    this.fly = fly;
    this.flyBtn = btn;
    const close = (e) => { if (!fly.contains(e.target) && !btn.contains(e.target)) this.closeFly(); };
    this.flyClose = close;
    setTimeout(() => document.addEventListener('pointerdown', close, true), 0);
  }

  closeFly() {
    if (!this.fly) return;
    this.fly.remove();
    this.fly = this.flyBtn = null;
    document.removeEventListener('pointerdown', this.flyClose, true);
  }

  async onFlyClick(e) {
    const star = e.target.closest('[data-fav]');
    if (star) {
      const t = star.dataset.fav;
      this.favs = this.favs.includes(t) ? this.favs.filter((x) => x !== t) : [...this.favs, t];
      lsSet('favs', this.favs);
      star.classList.toggle('on', this.favs.includes(t));
      const btn = this.flyBtn;
      this.buildTools();
      this.flyBtn = this.toolsEl.querySelector(`[data-group="${btn?.dataset.group}"]`) || btn;
      return;
    }
    const it = e.target.closest('.fi');
    if (!it) return;
    if (it.dataset.tool) { this.closeFly(); this.setTool(it.dataset.tool); return; }
    if (it.dataset.magnet) { this.magnet = it.dataset.magnet; lsSet('magnet', this.magnet); this.closeFly(); this.paintTools(); return; }
    const del = it.dataset.del;
    this.closeFly();
    if (del === 'sel' && this.sel) this.remove(this.sel);
    if (del === 'sym' && this.items.length && confirm(`Удалить все ваши рисунки на ${baseOf(this.pc.sym)} (${this.items.length} шт.)?`)) {
      for (const x of [...this.items]) this.record(clone(x), null);
      await fetch(`/api/drawings?symbol=${this.pc.sym}&all=1`, { method: 'DELETE' });
      this.items = [];
      this.sync('clear', this.pc.sym);
      this.select(null);
    }
    if (del === 'all' && confirm('Удалить ВСЕ ваши рисунки на всех монетах? Это нельзя отменить.')) {
      await fetch('/api/drawings?everything=1', { method: 'DELETE' });
      this.items = [];
      this.sync('clear-all', null);
      this.undoStack = [];
      this.redoStack = [];
      this.select(null);
    }
    this.paintTools();
    this.dirty = true;
  }

  // ---------- Панель свойств выделенного рисунка ----------
  buildPanel() {
    this.panel = document.createElement('div');
    this.panel.className = 'draw-panel';
    this.pc.el.append(this.panel);
    const change = (mut) => {
      const it = this.sel;
      if (!it) return;
      const before = clone(it);
      mut(it);
      this.record(before, clone(it));
      this.rememberStyle(it);
      this.save(it);
      this.dirty = true;
    };
    this.panel.addEventListener('click', (e) => {
      const it = this.sel;
      const b = e.target.closest('button');
      if (!it || !b) return;
      const act = b.dataset.act;
      if (b.dataset.color) { change((x) => { x.color = b.dataset.color; }); this.palOpen = false; }
      else if (act === 'pal') this.palOpen = !this.palOpen;
      else if (act === 'extL' || act === 'extR' || act === 'fill' || act === 'alert' || act === 'locked') change((x) => { x[act] = !(x[act] ?? act === 'fill'); });
      else if (act === 'clone') {
        const tf = TF_MS[this.pc.tf];
        const copy = clone(it);
        delete copy.id;
        copy.alert = false;
        copy.locked = false;
        copy.pts = copy.pts.map((q) => ({ t: q.t + 5 * tf, p: q.p }));
        this.create(copy);
        return;
      } else if (act === 'del') return this.remove(it);
      this.renderPanel();
    });
    this.panel.addEventListener('change', (e) => {
      const el = e.target;
      if (el.dataset.p === 'text') return;
      if (el.dataset.p) change((x) => { x[el.dataset.p] = el.dataset.p === 'style' ? el.value : +el.value; });
      if (el.dataset.act === 'custom') { change((x) => { x.color = el.value; }); this.palOpen = false; }
      this.renderPanel();
    });
    // Текст: правка видна сразу, в историю попадает одним шагом
    this.panel.addEventListener('focusin', (e) => { if (e.target.dataset.p === 'text' && this.sel) this.textBefore = clone(this.sel); });
    this.panel.addEventListener('input', (e) => {
      if (e.target.dataset.p !== 'text' || !this.sel) return;
      this.sel.text = e.target.value.slice(0, 200);
      this.dirty = true;
    });
    this.panel.addEventListener('focusout', (e) => {
      if (e.target.dataset.p !== 'text' || !this.sel || !this.textBefore) return;
      if (this.textBefore.text !== this.sel.text) { this.record(this.textBefore, clone(this.sel)); this.save(this.sel); }
      this.textBefore = null;
    });
    this.panel.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape') e.target.blur(); e.stopPropagation(); });
    this.panel.addEventListener('pointerdown', (e) => e.stopPropagation());
  }

  renderPanel() {
    if (!this.panel) return;
    const it = this.sel;
    if (!it) { this.panel.style.display = 'none'; return; }
    const def = TOOLS[it.type];
    const price = it.type === 'hline' || it.type === 'hray' ? ` ${fmtPrice(it.pts[0].p)}` : '';
    const col = it.color || def.color;
    const ib = (act, icon, title, on) => `<button class="pbtn ib ${on ? 'on' : ''}" data-act="${act}" title="${title}">${icon}</button>`;
    const hasStroke = !['text', 'callout', 'arrowup', 'arrowdown', 'long', 'short', 'fib', 'fibext'].includes(it.type);
    const hasText = def.text || TEXT_ON_LINE.has(it.type) || it.type === 'arrowup' || it.type === 'arrowdown';
    this.panel.style.display = 'flex';
    this.panel.innerHTML = `<span class="pn">${def.name}${price}</span>` +
      (it.type !== 'long' && it.type !== 'short' ? `<span class="palw"><button class="pbtn swb" data-act="pal" title="Цвет"><i style="background:${col}"></i></button>${this.palOpen
        ? `<span class="pal">${PALETTE.map((c) => `<button class="sw ${c === col ? 'on' : ''}" data-color="${c}" style="background:${c}"></button>`).join('')}<input type="color" data-act="custom" value="${col}" title="Свой цвет"></span>` : ''}</span>` : '') +
      (hasStroke ? `<select data-p="width" title="Толщина">${[1, 2, 3, 4].map((v) => `<option value="${v}" ${(it.width || 2) === v ? 'selected' : ''}>${v} px</option>`).join('')}</select>
        <select data-p="style" title="Стиль линии">${[['solid', '———'], ['dashed', '– – –'], ['dotted', '·······']].map(([v, l]) => `<option value="${v}" ${(it.style || 'solid') === v ? 'selected' : ''}>${l}</option>`).join('')}</select>` : '') +
      (def.text ? `<select data-p="size" title="Размер текста">${[11, 12, 14, 16, 20, 24, 32].map((v) => `<option value="${v}" ${(it.size || 14) === v ? 'selected' : ''}>${v}</option>`).join('')}</select>` : '') +
      (hasText ? `<input class="ptext" data-p="text" placeholder="${def.text ? 'Текст' : 'Подпись'}" value="${esc(it.text)}">` : '') +
      (def.line ? ib('extL', ICONS.extL, 'Продлить влево', it.extL) + ib('extR', ICONS.extR, 'Продлить вправо', it.extR) : '') +
      (it.type === 'fib' || it.type === 'fibext' ? ib('extR', ICONS.extR, 'Продлить уровни вправо', it.extR) : '') +
      (def.fill ? ib('fill', ICONS.fill, 'Заливка', it.fill !== false) : '') +
      (ALERTABLE.has(it.type) ? `<button class="pbtn ${it.alert ? 'on' : ''}" data-act="alert" title="Оповестить (и в Telegram), когда цена пересечёт линию">🔔 ${it.alert ? 'алерт вкл.' : 'алерт'}</button>` : '') +
      ib('locked', it.locked ? ICONS.lock : ICONS.unlock, it.locked ? 'Закреплён — нельзя сдвинуть. Нажмите, чтобы открепить' : 'Закрепить (защита от случайного сдвига)', it.locked) +
      ib('clone', ICONS.clone, 'Копировать рисунок', false) +
      ib('del', ICONS.trash, 'Удалить (Delete)', false);
  }

  destroy() {
    this.destroyed = true;
    cancelAnimationFrame(this.raf);
    this.closeFly();
    for (const f of this.cleanup) f();
  }
}
