// График монеты: свечи + объём + автоуровни + наклонные + уровни старшего ТФ + плотности + формации.
import { findLevels, findTrendlines, findExtremes, lineValue } from '/shared/levels.js';
import { DrawingLayer } from './drawings.js';
import { subscribe } from './klinehub.js';
import { addAlert, alertsOf } from './alertstore.js';
import { TF_MS, TF_LABEL, fmtPrice, fmtUsd } from '/shared/indicators.js';
import { get, symInfo, baseOf, on, locked } from './state.js';
import { t, tf, locale } from './i18n.js';
import { cssVar, onTheme, isLight } from './theme.js';

const LW = window.LightweightCharts;
// Lightweight Charts показывает время в UTC — сдвигаем на часовой пояс компьютера.
const T = (ms) => Math.floor(ms / 1000) - new Date(ms).getTimezoneOffset() * 60;
const DAY = 86400e3;
const MTF = { '1m': '1h', '5m': '1h', '15m': '1h', '30m': '4h', '1h': '4h', '4h': '1d' };
const SHORT = {
  breakout: 'Пробой', retest: 'Ретест', false_breakout: 'Ложный', bounce: 'Отскок', tl_break: 'Накл. пробой',
  tl_bounce: 'Накл. отскок', structure_break: 'Слом', range_breakout: 'Флет', volume_spike: 'Объём', impulse: 'Импульс', density_bounce: 'Плотн.',
};
const C = { green: '#22c38e', red: '#f0506e', blue: '#4c8dff', yellow: '#f5c242', grid: '#121822', text: '#8b95a7',
  level: '#9fa1a4',  // уровни — нейтральный серый (поддержка и сопротивление одним цветом)
  htf: '#d3d5d8',    // уровни старшего ТФ — светлее и пунктиром
  trend: '#937bee',  // наклонные — фиолетовые
};
// Цвета фона, сетки и уровней зависят от темы оформления (переменные CSS --chart-…).
function themeColors() {
  Object.assign(C, { grid: cssVar('--chart-grid', '#121822'), text: cssVar('--chart-text', '#8b95a7'), level: cssVar('--chart-level', '#9fa1a4'),
    htf: cssVar('--chart-htf', '#d3d5d8'), bg: cssVar('--panel', '#0f131b'), border: cssVar('--line', '#1c2330') });
}
const themeOpts = () => ({
  layout: { background: { type: 'solid', color: C.bg }, textColor: C.text },
  grid: { vertLines: { color: C.grid }, horzLines: { color: C.grid } },
  rightPriceScale: { borderColor: C.border }, timeScale: { borderColor: C.border },
});
const rgba = (hex, a) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
};
const decimals = (tick) => (tick ? Math.max(0, Math.min(10, Math.round(-Math.log10(tick)))) : 4);

export class PriceChart {
  constructor(el, opts = {}) {
    this.el = el;
    this.opts = { compact: false, overlays: { levels: true, hl: true, mtf: true, lines: true, dens: true, forms: true }, ...opts };
    themeColors();
    this.chart = LW.createChart(el, {
      autoSize: true,
      layout: { background: { type: 'solid', color: C.bg }, textColor: C.text, fontSize: this.opts.compact ? 10 : 11, attributionLogo: false },
      grid: { vertLines: { color: C.grid }, horzLines: { color: C.grid } },
      rightPriceScale: { borderColor: C.border, scaleMargins: { top: 0.08, bottom: 0.18 } },
      timeScale: { borderColor: C.border, timeVisible: true, secondsVisible: false, rightOffset: 6 },
      crosshair: { mode: LW.CrosshairMode.Normal },
      localization: { locale: locale() },
    });
    this.candle = this.chart.addSeries(LW.CandlestickSeries, {
      upColor: C.green, downColor: C.red, borderVisible: false, wickUpColor: C.green, wickDownColor: C.red,
    });
    this.vol = this.chart.addSeries(LW.HistogramSeries, { priceScaleId: 'vol', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false });
    this.chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });
    this.markers = LW.createSeriesMarkers(this.candle, []);
    this.pools = { levels: [], lines: [], trade: [] };
    this.priceLines = { mtf: [], dens: [], alerts: [] };
    this.data = [];
    this.forms = [];
    this.densities = [];
    this.token = 0;

    this.legend = document.createElement('div');
    this.legend.className = 'legend';
    this.msgEl = document.createElement('div');
    this.msgEl.className = 'chart-msg';
    el.append(this.legend, this.msgEl);
    // Свои рисунки: на основном графике — с панелью инструментов, на остальных — только показ.
    this.draw = this.opts.drawings === false ? null : new DrawingLayer(this, this.opts.drawTools || null);
    this.offTheme = onTheme(() => this.applyTheme());
    if (this.opts.onAlertPrice === undefined) this.opts.onAlertPrice = (sym, price) => addAlert(sym, price);
    this.offAlerts = on('alerts', () => this.setAlerts());
    if (this.opts.alertPlus !== false) this.makePlus();

    this.chart.subscribeCrosshairMove((p) => {
      const bar = p.time ? p.seriesData.get(this.candle) : null;
      this.hovering = !!bar;
      this.renderLegend(bar ? { o: bar.open, h: bar.high, l: bar.low, c: bar.close } : this.data[this.data.length - 1]);
      this.movePlus(p.point);
    });
    this.chart.subscribeClick((p) => {
      const id = p.hoveredInfo?.objectId ?? p.hoveredObjectId;
      if (id && this.opts.onFormationClick) {
        const f = this.forms.find((x) => x.id === id);
        if (f) return this.opts.onFormationClick(f);
      }
      if (p.sourceEvent?.shiftKey && p.point && this.opts.onAlertPrice) {
        const raw = this.candle.coordinateToPrice(p.point.y);
        const price = raw ? this.roundTick(raw) : 0;
        if (price) this.opts.onAlertPrice(this.sym, price);
      }
    });
    this.offFormation = on('formation', (f) => {
      if (f.s === this.sym && f.tf === this.tf) { this.forms.push(f); this.drawMarkers(); }
    });
  }

  roundTick(raw) {
    const tick = symInfo(this.sym).tick || 0;
    return tick ? +(Math.round(raw / tick) * tick).toFixed(decimals(tick)) : +raw.toPrecision(6);
  }

  // ---------- Алерт в один клик: кнопка «🔔+» у правого края, на высоте курсора ----------
  makePlus() {
    const b = this.plus = document.createElement('button');
    b.type = 'button';
    b.className = 'alert-plus';
    b.innerHTML = `<span class="ap-pct"></span><span class="ap-btn"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M10 20.5a2 2 0 0 0 4 0" fill="none" stroke="currentColor" stroke-width="2"/></svg>+</span>`;
    this.el.append(b);
    b.addEventListener('pointerenter', () => { this.plusHover = true; clearTimeout(this.plusHide); });
    b.addEventListener('pointerleave', () => { this.plusHover = false; this.hidePlus(); });
    b.addEventListener('pointerdown', (e) => e.stopPropagation());
    b.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!this.plusPrice || !this.sym) return;
      b.classList.add('busy');
      const ok = await this.opts.onAlertPrice?.(this.sym, this.plusPrice);
      b.classList.remove('busy');
      if (ok !== false) { b.classList.add('done'); setTimeout(() => b.classList.remove('done'), 900); }
    });
  }

  movePlus(pt) {
    const b = this.plus;
    if (!b || this.plusHover) return;
    if (!pt || !this.data.length) return this.hidePlus();
    const raw = this.candle.coordinateToPrice(pt.y);
    if (raw == null || raw <= 0) return this.hidePlus();
    clearTimeout(this.plusHide);
    const price = this.roundTick(raw);
    const last = this.data[this.data.length - 1].c;
    const pct = last ? (price / last - 1) * 100 : 0;
    this.plusPrice = price;
    const w = this.el.clientWidth - this.chart.priceScale('right').width();
    b.style.left = w - 4 + 'px';
    b.style.top = pt.y + 'px';
    b.querySelector('.ap-pct').textContent = `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`;
    b.title = tf('Алерт на цене {0} — оповещение, когда цена до неё дойдёт', fmtPrice(price));
    b.classList.add('on');
  }

  // Курсор ушёл с графика (в том числе на саму кнопку) — прячем чуть позже, чтобы по кнопке можно было попасть.
  hidePlus() {
    clearTimeout(this.plusHide);
    this.plusHide = setTimeout(() => { if (!this.plusHover) this.plus?.classList.remove('on'); }, 160);
  }

  msg(text) { this.msgEl.textContent = text; this.msgEl.style.display = text ? 'grid' : 'none'; }

  async load(sym, tf) {
    const token = ++this.token;
    this.sym = sym;
    this.tf = tf;
    this.closeWs();
    clearInterval(this.densTimer);
    this.clearTrade();
    this.msg('Загрузка…');
    const info = symInfo(sym);
    const prec = decimals(info.tick);
    this.candle.applyOptions({ priceFormat: { type: 'price', precision: prec, minMove: info.tick || 10 ** -prec } });
    let raw;
    try {
      raw = await get(`/api/klines?symbol=${sym}&tf=${tf}&limit=${this.opts.limit || (this.opts.compact ? 300 : 499)}`);
    } catch (e) {
      if (token === this.token) this.msg('Не удалось загрузить свечи: ' + e.message);
      return;
    }
    if (token !== this.token) return;
    this.data = raw;
    this.candle.setData(raw.map(toBar));
    this.vol.setData(raw.map(toVol));
    const n = raw.length;
    this.chart.timeScale().setVisibleLogicalRange({ from: n - (this.opts.compact ? 90 : 160), to: n + 4 });
    this.msg(n ? '' : 'Нет данных');
    this.renderLegend(raw[n - 1]);
    this.recalc();
    this.setAlerts();
    if (this.draw) { if (this.draw.sym !== sym) this.draw.load(sym); this.draw.dirty = true; }
    this.openWs(token);
    this.loadDay(token);
    this.loadMtf(token);
    this.loadFormations(token);
    if (this.opts.overlays.dens && !this.opts.compact) {
      this.loadDens(token);
      this.densTimer = setInterval(() => this.loadDens(token), 8000);
    } else this.setPriceLines('dens', []);
  }

  setOverlays(ov) {
    Object.assign(this.opts.overlays, ov);
    if (!this.sym) return;
    this.recalc();
    this.loadDay(this.token);
    this.loadMtf(this.token);
    this.drawMarkers();
    clearInterval(this.densTimer);
    if (this.opts.overlays.dens && !this.opts.compact) {
      const t = this.token;
      this.loadDens(t);
      this.densTimer = setInterval(() => this.loadDens(t), 8000);
    } else this.setPriceLines('dens', []);
  }

  // ---------- Живые свечи ----------
  // Одно соединение с биржей на все графики страницы (klinehub.js).
  openWs(token) {
    this.unsubWs = subscribe(`${this.sym.toLowerCase()}@kline_${this.tf}`, (d) => {
      if (token !== this.token) return;
      const k = d?.k;
      if (!k) return;
      const c = { t: k.t, o: +k.o, h: +k.h, l: +k.l, c: +k.c, v: +k.q, n: k.n };
      const last = this.data[this.data.length - 1];
      if (last && last.t === c.t) this.data[this.data.length - 1] = c;
      else if (!last || c.t > last.t) {
        this.data.push(c);
        if (this.draw) this.draw.dirty = true;
        if (last && last.t + TF_MS[this.tf] <= Date.now()) this.recalc(); // предыдущая свеча закрылась
      } else return;
      this.candle.update(toBar(c));
      this.vol.update(toVol(c));
      this.trackDay(c);
      if (!this.hovering) this.renderLegend(c);
      if (k.x) this.recalc();
    });
  }

  closeWs() {
    this.unsubWs?.();
    this.unsubWs = null;
  }

  // ---------- Уровни и наклонные ----------
  closedData() {
    const tfMs = TF_MS[this.tf], now = Date.now();
    let end = this.data.length;
    while (end > 0 && this.data[end - 1].t + tfMs > now) end--;
    return this.data.slice(0, end);
  }

  pooled(name, i) {
    const pool = this.pools[name];
    if (!pool[i]) {
      pool[i] = this.chart.addSeries(LW.LineSeries, {
        lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false,
        pointMarkersVisible: false, autoscaleInfoProvider: () => null,
      });
    }
    return pool[i];
  }

  hidePool(name, from) {
    for (let i = from; i < this.pools[name].length; i++) this.pools[name][i].setData([]);
  }

  recalc() {
    const closed = this.closedData();
    const last = this.data[this.data.length - 1];
    const ov = this.opts.overlays;
    let used = 0;
    // При разборе сделки (showTrade) уровни строятся так, как их видел детектор: только по свечам ДО сигнала.
    const base = this.asOf ? this.data.filter((k) => k.t < this.asOf) : closed;
    if (ov.levels && base.length > 40 && last) {
      // Те же уровни, что видит детектор сигналов (последние 300 свечей, от 2 касаний), но на графике —
      // только значимые и ближайшие к цене: по 3 сверху и снизу, иначе график превращается в «расчёску».
      const all = findLevels(base.slice(-300), { maxLevels: 12 }).filter((L) => L.touches >= 2 && (L.strength >= 2 || L.touches >= 3));
      const px = base[base.length - 1].c, per = this.opts.compact ? 2 : 3;
      // Уровень сигнала рисуется отдельно (выделенным) — его двойник среди обычных не нужен.
      const dup = (L) => this.focus != null && Math.abs(L.price - this.focus) <= px * 0.0015;
      const levels = all.filter((L) => L.price >= px && !dup(L)).sort((a, b) => a.price - b.price).slice(0, per)
        .concat(all.filter((L) => L.price < px && !dup(L)).sort((a, b) => b.price - a.price).slice(0, per));
      this.levels = levels;
      for (const L of levels) {
        const s = this.pooled('levels', used++);
        const label = !this.opts.compact;
        s.applyOptions({
          // Все уровни тонкие; сильнее уровень — ярче линия.
          color: rgba(C.level, L.strength === 3 ? 0.85 : L.strength === 2 ? 0.65 : 0.45),
          lineWidth: 1,
          lineStyle: LW.LineStyle.Solid,
          lastValueVisible: label,
          // Подпись на шкале: ТФ, на котором найден уровень, и сколько раз цена от него разворачивалась (точки на графике).
          title: label ? tf('{0} · {1} кас.', t(TF_LABEL[this.tf] || this.tf), L.touches) : '',
        });
        const from = Math.min(T(L.firstT), T(last.t) - 1);
        s.setData(from < T(last.t) ? [{ time: from, value: L.price }, { time: T(last.t), value: L.price }] : []);
      }
    } else this.levels = [];
    this.hidePool('levels', used);
    // Непробитые хаи и лои — по всем загруженным свечам (текущая, ещё не закрытая, тоже «пробивает»).
    const extBase = this.asOf ? base : this.data;
    this.ext = ov.hl !== false && extBase.length > 40 ? findExtremes(extBase, { near: this.opts.compact ? 1 : 2 }) : [];
    this.pushMarks();
    // Точки касаний — развороты цены, из которых сложился уровень (рисует слой рисунков, только на большом графике).
    if (this.draw) { this.draw.levelPts = this.opts.compact ? [] : this.levels.flatMap((L) => L.pts || []); this.draw.dirty = true; }

    used = 0;
    if (ov.lines && closed.length > 40 && last) {
      const win = closed.slice(-300), off = closed.length - win.length;
      const lines = findTrendlines(win, { maxLines: this.opts.compact ? 1 : 2 });
      for (const L of lines) { // индексы окна → индексы графика
        L.i1 += off; L.i2 += off; L.endI += off; L.lastTouch += off;
        if (L.breakI >= 0) L.breakI += off;
      }
      this.lines = lines;
      for (const L of lines) {
        const broken = L.breakI >= 0;
        const endI = broken ? L.endI : this.data.length - 1;
        const s = this.pooled('lines', used++);
        s.applyOptions({
          color: rgba(C.trend, broken ? 0.4 : 0.95),
          lineWidth: 1,
          lineStyle: broken ? LW.LineStyle.Dashed : LW.LineStyle.Solid,
        });
        s.setData([{ time: T(L.t1), value: L.p1 }, { time: T(this.data[endI].t), value: lineValue(L, endI) }]);
      }
    } else this.lines = [];
    this.hidePool('lines', used);
  }

  // ---------- Хай и лой дня (сутки по UTC — как дневная свеча Binance) ----------
  async loadDay(token) {
    this.day = null;
    if (this.opts.overlays.hl === false || !this.data.length) return this.pushMarks();
    const start = Math.floor(Date.now() / DAY) * DAY, tfMs = TF_MS[this.tf];
    let hi = -Infinity, lo = Infinity;
    const take = (k) => { if (k.t + tfMs > start) { hi = Math.max(hi, k.h); lo = Math.min(lo, k.l); } };
    if (tfMs < DAY && this.data[0].t > start) { // загруженные свечи не достают до начала суток — берём дневную свечу
      try {
        const r = await get(`/api/klines?symbol=${this.sym}&tf=1d&limit=2`);
        if (token !== this.token) return;
        const k = r[r.length - 1];
        if (k?.t === start) { hi = k.h; lo = k.l; }
      } catch {}
    }
    this.data.forEach(take);
    this.day = hi > -Infinity ? { start, hi, lo } : null;
    this.pushMarks();
  }

  trackDay(c) {
    if (!this.day) return;
    const start = Math.floor(Date.now() / DAY) * DAY;
    if (start !== this.day.start) this.day = { start, hi: c.h, lo: c.l };
    else if (c.h > this.day.hi || c.l < this.day.lo) { this.day.hi = Math.max(this.day.hi, c.h); this.day.lo = Math.min(this.day.lo, c.l); }
    else return;
    this.pushMarks();
  }

  /** Хаи/лои и хай/лой дня рисует слой рисунков (линии с подписями). */
  pushMarks() {
    if (!this.draw) return;
    const on = this.opts.overlays.hl !== false;
    this.draw.marks = on ? { ext: this.ext || [], day: this.asOf ? null : this.day, tf: this.tf, compact: this.opts.compact } : null;
    this.draw.dirty = true;
  }

  async loadMtf(token) {
    const htf = MTF[this.tf];
    if (!htf || !this.opts.overlays.mtf || this.opts.compact) return this.setPriceLines('mtf', []);
    try {
      const c = await get(`/api/klines?symbol=${this.sym}&tf=${htf}&limit=499`);
      if (token !== this.token) return;
      // Старший ТФ: только сильные уровни, по 2 ближайших сверху и снизу, без дублей уровней текущего ТФ.
      const hc = c.slice(0, -1).slice(-300);
      const px = hc[hc.length - 1]?.c || 0;
      const near = (p) => (this.levels || []).some((L) => Math.abs(L.price - p) <= px * 0.004);
      const strong = findLevels(hc, { maxLevels: 10 }).filter((L) => (L.strength === 3 || L.touches >= 4) && !near(L.price));
      const levels = strong.filter((L) => L.price >= px).sort((a, b) => a.price - b.price).slice(0, 2)
        .concat(strong.filter((L) => L.price < px).sort((a, b) => b.price - a.price).slice(0, 2));
      this.setPriceLines('mtf', levels.map((L) => ({
        price: L.price, color: rgba(C.htf, 0.7), lineWidth: 1,
        lineStyle: LW.LineStyle.LargeDashed, axisLabelVisible: true, title: tf('{0} · {1} кас.', t(TF_LABEL[htf]), L.touches), // подписи на графике рисуются не в HTML — переводим сами
      })));
    } catch {}
  }

  setPriceLines(kind, list) {
    for (const pl of this.priceLines[kind]) this.candle.removePriceLine(pl);
    this.priceLines[kind] = list.map((o) => this.candle.createPriceLine(o));
  }

  // ---------- Плотности ----------
  async loadDens(token) {
    if (locked('densities')) return; // без тарифа плотностей нет
    try {
      const r = await get(`/api/densities?symbol=${this.sym}`);
      if (token !== this.token) return;
      this.densities = r.densities || [];
      const max = Math.max(1, ...this.densities.map((d) => d.usd));
      this.setPriceLines('dens', this.densities.slice(0, 5).map((d) => ({
        price: d.price, color: rgba(d.side === 'bid' ? C.green : C.red, 0.95),
        lineWidth: d.usd >= max * 0.6 ? 3 : 2, lineStyle: LW.LineStyle.Solid, axisLabelVisible: true,
        title: `${fmtUsd(d.usd)}${d.eat ? ' · ' + fmtMin(d.eat) : ''}`,
      })));
      this.opts.onDensities?.(this.densities);
    } catch {}
  }

  // ---------- Формации ----------
  async loadFormations(token) {
    if (!this.opts.overlays.forms || locked('signals')) { this.forms = []; return this.drawMarkers(); }
    try {
      const list = await get(`/api/formations?symbol=${this.sym}&tf=${this.tf}&limit=300`);
      if (token !== this.token) return;
      this.forms = list;
      this.drawMarkers();
    } catch {}
  }

  drawMarkers() {
    if (!this.opts.overlays.forms || !this.data.length) return this.markers.setMarkers([]);
    const first = this.data[0].t;
    const sorted = this.forms.filter((f) => f.t >= first).sort((a, b) => a.t - b.t);
    const labelFrom = sorted.length - 8; // подписываем только последние формации, чтобы не загромождать график
    const ms = sorted
      .map((f, i) => ({
        id: f.id,
        time: T(f.t),
        position: f.dir === 'long' ? 'belowBar' : 'aboveBar',
        shape: f.dir === 'long' ? 'arrowUp' : 'arrowDown',
        color: f.dir === 'long' ? C.green : C.red,
        text: this.opts.compact || i < labelFrom ? '' : SHORT[f.type] + (f.status === 'closed' ? (f.result > 0 ? ' ✓' : ' ✗') : ''),
        size: this.opts.compact ? 0.8 : 1,
      }));
    this.markers.setMarkers(ms);
  }

  /** План сделки по сигналу прямо на графике: вход, стоп, три тейка и ход сделки. */
  showTrade(f) {
    this.clearTrade();
    if (!this.data.length || !this.draw) return;
    // Уровни — как в момент сигнала, уровень сигнала — выделен (с точками его касаний, если он с этого ТФ).
    this.asOf = f.t;
    this.focus = f.level ?? null;
    this.recalc();
    const sigLvl = f.level != null ? findLevels(this.data.filter((k) => k.t < f.t).slice(-300), { maxLevels: 12 })
      .find((L) => Math.abs(L.price - f.level) <= f.level * 0.0015) : null;
    this.draw.setTemp([{ type: 'signal', f, pts: sigLvl?.pts || [] }]);
    // Масштаб цены — чтобы весь план сделки (стоп и все тейки) был на графике, а не за его краем.
    const lo = Math.min(f.stop, ...f.tps), hi = Math.max(f.stop, ...f.tps);
    this.candle.applyOptions({ autoscaleInfoProvider: (base) => {
      const r = base();
      if (!r?.priceRange) return r;
      return { ...r, priceRange: { minValue: Math.min(r.priceRange.minValue, lo), maxValue: Math.max(r.priceRange.maxValue, hi) } };
    } });
    const idx = this.data.findIndex((k) => k.t >= f.t);
    if (idx >= 0) this.chart.timeScale().setVisibleLogicalRange({ from: idx - 70, to: idx + 50 });
  }

  clearTrade() {
    this.draw?.setTemp([]);
    this.candle.applyOptions({ autoscaleInfoProvider: (base) => base() }); // обычный масштаб
    if (this.asOf != null || this.focus != null) {
      this.asOf = this.focus = null;
      if (this.data.length) this.recalc();
    }
  }

  /** Линии активных алертов на цену этой монеты (общий список — alertstore.js). */
  setAlerts() {
    if (!this.sym) return;
    this.setPriceLines('alerts', alertsOf(this.sym).map((a) => ({
      price: a.price, color: C.yellow, lineWidth: 1, lineStyle: LW.LineStyle.Dotted, axisLabelVisible: true, title: '🔔',
    })));
  }

  renderLegend(k) {
    if (!k) { this.legend.innerHTML = ''; return; }
    const chg = k.o ? ((k.c - k.o) / k.o) * 100 : 0;
    const cls = chg >= 0 ? 'up' : 'down';
    this.legend.innerHTML = this.opts.compact
      ? `<span class="${cls}">${fmtPrice(k.c)} ${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%</span>`
      : `<span><b>${baseOf(this.sym || '')}</b> ${TF_LABEL[this.tf] || this.tf}</span>
         <span>О <b>${fmtPrice(k.o)}</b></span><span>М <b>${fmtPrice(k.h)}</b></span>
         <span>Н <b>${fmtPrice(k.l)}</b></span><span>З <b class="${cls}">${fmtPrice(k.c)}</b></span>
         <span class="${cls}">${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%</span>
         ${k.v != null ? `<span>Об. <b>${fmtUsd(k.v)}</b></span>` : ''}`;
  }

  /** Сменилась тема оформления: перекрасить фон, сетку и уровни. */
  applyTheme() {
    themeColors();
    this.chart.applyOptions(themeOpts());
    if (this.sym) this.setOverlays({});
    if (this.draw) { this.draw.dirty = true; this.draw.frame(); }
  }

  destroy() {
    this.destroyed = true;
    this.offTheme?.();
    this.token++;
    this.offFormation();
    this.offAlerts();
    clearTimeout(this.plusHide);
    this.draw?.destroy();
    this.closeWs();
    clearInterval(this.densTimer);
    this.chart.remove();
    this.el.innerHTML = '';
  }
}

function toBar(k) { return { time: T(k.t), open: k.o, high: k.h, low: k.l, close: k.c }; }
function toVol(k) { return { time: T(k.t), value: k.v, color: k.c >= k.o ? 'rgba(34,195,142,.35)' : 'rgba(240,80,110,.35)' }; }
export function fmtMin(m) {
  if (m == null) return '';
  if (m < 1) return '<1' + t('м');
  if (m < 60) return Math.round(m) + t('м');
  return (m / 60).toFixed(m < 600 ? 1 : 0) + t('ч');
}
