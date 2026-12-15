// Вид «Сетка»: рабочие пространства (свои подборки монет с фильтрами) и графики ВСЕХ подходящих монет с прокруткой.
// Размер сетки (3×3 и т. п.) — сколько графиков помещается на экране. У каждой монеты свой таймфрейм,
// справа — общий для всех. Графики создаются, только когда ячейка видна (иначе сотни графиков тормозили бы браузер).
// Без тарифа — первые 10 монет подборки (фильтры и сортировки работают), последней ячейкой — что даёт полный доступ.
import { state, prefs, savePrefs, on, baseOf, favColor, FAV_COLORS, locked } from './state.js';
import { gridUpsell, FREE_GRID } from './lockpage.js';
import { PriceChart } from './chart.js';
import { TF_LABEL, fmtPrice } from '/shared/indicators.js';
import { favMenu, bookmarkIcon } from './favs.js';
import { openFullChart } from './fullchart.js';
import { workspaces, current, coinsOf, editWorkspace, duplicateWorkspace, deleteWorkspace, GRID_TFS } from './workspace.js';
import { t, tf } from './i18n.js';

const SIZES = ['2x2', '3x2', '3x3', '4x3', '4x4', '5x4', '6x5'];
const big = (v) => (v >= 1e9 ? (v / 1e9).toFixed(2) + 'B' : v >= 1e6 ? (v / 1e6).toFixed(v >= 1e8 ? 0 : 1) + 'M' : v >= 1e3 ? (v / 1e3).toFixed(0) + 'K' : String(Math.round(v)));
const sgn = (v, d = 2) => (v == null ? '—' : `<b class="${v > 0 ? 'up' : v < 0 ? 'down' : ''}">${v > 0 ? '+' : ''}${v.toFixed(d)}%</b>`);
const ICON = {
  full: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  edit: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/></svg>',
  copy: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="1.9"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3" fill="none" stroke="currentColor" stroke-width="1.9"/></svg>',
  del: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/></svg>',
  compact: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" fill="none" stroke="currentColor" stroke-width="1.9"/><path d="M3 9h18" stroke="currentColor" stroke-width="1.9"/></svg>',
  refresh: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};

export function initGrid(root, openCoin) {
  const $ = (r) => root.querySelector(`[data-role="${r}"]`);
  const box = $('grid');
  const cells = new Map();   // sym → { el, chart, timer }
  let syms = [];
  let visible = false;
  let io = null;

  // ---------- Панель ----------
  $('grid-size').innerHTML = SIZES.map((s) => `<option value="${s}">${s.replace('x', '×')}</option>`).join('');
  $('grid-size').value = SIZES.includes(prefs.gridSize) ? prefs.gridSize : '3x3';
  $('grid-tf').innerHTML = GRID_TFS.map((x) => `<button data-tf="${x}">${TF_LABEL[x]}</button>`).join('');
  $('grid-compact').innerHTML = ICON.compact;
  $('grid-refresh').innerHTML = ICON.refresh;

  const tfOf = (sym) => current().tfs?.[sym] || current().tf || '15m';

  function renderTabs() {
    const cur = current();
    $('ws-tabs').innerHTML = workspaces().map((w) => `<div class="ws-tab ${w.id === cur.id ? 'on' : ''}" data-ws="${w.id}">
      <span class="ws-name">${w.name.replace(/</g, '&lt;')}</span>${w.id === cur.id ? `<span class="ws-n">${syms.length}</span>
      <button class="ws-act" data-act="edit" title="Изменить">${ICON.edit}</button><button class="ws-act" data-act="copy" title="Копия">${ICON.copy}</button>${workspaces().length > 1 ? `<button class="ws-act" data-act="del" title="Удалить">${ICON.del}</button>` : ''}` : ''}</div>`).join('');
    $('grid-tf').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.tf === cur.tf));
    $('grid-compact').classList.toggle('on', !!prefs.gridCompact);
  }

  // ---------- Ячейки ----------
  function statsHtml(m) {
    if (!m) return '';
    return `<div><span>Об. 24ч</span><b>${big(m.v24)}$</b></div>
      <div><span>Изм. 24ч</span>${sgn(m.ch24)}</div>
      <div><span>Волат. 24ч</span><b>${m.vol24 == null ? '—' : m.vol24.toFixed(2) + '%'}</b></div>
      <div><span>Сделки 24ч</span><b>${m.n24 ? big(m.n24) : '—'}</b></div>
      <div><span>Корр. BTC</span><b>${m.corr24 == null ? '—' : (m.corr24 * 100).toFixed(0) + '%'}</b></div>`;
  }
  function paintCell(sym, c = cells.get(sym)) {
    if (!c) return;
    const m = state.metrics.get(sym);
    c.el.querySelector('.gc-ch').innerHTML = m ? `${fmtPrice(m.p)} ${sgn(m.ch24)}` : '';
    if (!prefs.gridCompact) c.el.querySelector('.gc-stats').innerHTML = statsHtml(m);
  }
  function paintFav(sym, c = cells.get(sym)) {
    if (!c) return;
    const b = c.el.querySelector('.gc-fav');
    b.innerHTML = bookmarkIcon(sym);
    b.title = favColor(sym) ? FAV_COLORS[favColor(sym)].name : t('Добавить в избранное');
  }
  function paintTf(sym, c = cells.get(sym)) {
    c?.el.querySelectorAll('.gc-tfs button').forEach((b) => b.classList.toggle('on', b.dataset.tf === tfOf(sym)));
  }

  function makeCell(sym) {
    const el = document.createElement('div');
    el.className = 'gcell';
    el.dataset.s = sym;
    el.innerHTML = `<div class="gc-head">
        <b class="gc-sym" data-open title="Открыть в разделе «Монеты»">${baseOf(sym)}</b><span class="gc-ch num"></span>
        <div class="gc-tfs">${GRID_TFS.map((x) => `<button data-tf="${x}">${TF_LABEL[x]}</button>`).join('')}</div>
        <span class="gc-sp"></span>
        <button class="gc-btn gc-fav" data-fav></button>
        <button class="gc-btn" data-full title="Открыть полный график">${ICON.full}</button>
      </div>
      <div class="gc-body"><div class="gc-stats"></div><div class="chart-box"></div></div>`;
    const c = { el, chart: null, timer: 0, seen: false };
    cells.set(sym, c);
    paintCell(sym, c);
    paintFav(sym, c);
    paintTf(sym, c);
    return el;
  }

  function startChart(sym) {
    const c = cells.get(sym);
    if (!c || c.chart) return;
    c.chart = new PriceChart(c.el.querySelector('.chart-box'), {
      compact: true,
      overlays: { levels: prefs.overlays.levels, hl: prefs.overlays.hl !== false, lines: prefs.overlays.lines, forms: prefs.overlays.forms, mtf: false, dens: false },
    });
    c.chart.load(sym, tfOf(sym));
  }
  function stopChart(sym) {
    const c = cells.get(sym);
    if (!c?.chart) return;
    c.chart.destroy();
    c.chart = null;
  }

  // Ячейка появилась на экране — через мгновение строим график (быстрая прокрутка мимо не грузит свечи);
  // ушла далеко — через несколько секунд график удаляем.
  function observe() {
    io?.disconnect();
    io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const sym = e.target.dataset.s, c = cells.get(sym);
        if (!c) continue;
        clearTimeout(c.timer);
        c.seen = e.isIntersecting;
        if (e.isIntersecting) { paintCell(sym, c); c.timer = setTimeout(() => startChart(sym), 120); }
        else c.timer = setTimeout(() => stopChart(sym), 4000);
      }
    }, { root: box, rootMargin: '40% 0px' });
    for (const c of cells.values()) io.observe(c.el);
  }

  function layout() {
    const [cols, rows] = $('grid-size').value.split('x').map(Number);
    const gap = 6;
    const h = Math.max(prefs.gridCompact ? 120 : 160, Math.floor((box.clientHeight - gap * (rows - 1)) / rows));
    box.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
    box.style.gridAutoRows = h + 'px';
  }

  function destroy() {
    io?.disconnect();
    for (const sym of cells.keys()) { clearTimeout(cells.get(sym).timer); stopChart(sym); }
    cells.clear();
    box.innerHTML = '';
  }

  function build() {
    destroy();
    const ws = current();
    syms = coinsOf(ws);
    const q = $('grid-search').value.trim().toUpperCase();
    const shown = q ? syms.filter((s) => baseOf(s).includes(q)) : syms;
    box.classList.toggle('compact', !!prefs.gridCompact);
    renderTabs();
    layout();
    box.scrollTop = 0;
    if (!shown.length) {
      box.innerHTML = `<div class="empty">${q ? t('Монет по запросу нет') : ws.favOnly
        ? t('В избранном пока нет монет этих цветов — отметьте монеты закладкой на графике или ★ в таблице')
        : t('Нет монет под фильтры этого пространства — измените фильтры (карандаш у названия)')}</div>`;
      return;
    }
    const list = locked('grid') ? shown.slice(0, FREE_GRID) : shown;
    const frag = document.createDocumentFragment();
    for (const sym of list) frag.append(makeCell(sym));
    if (list.length < shown.length) frag.append(gridUpsell(shown.length));
    box.append(frag);
    observe();
  }

  // ---------- События ----------
  box.addEventListener('click', (e) => {
    const cell = e.target.closest('.gcell');
    if (!cell) return;
    const sym = cell.dataset.s;
    if (e.target.closest('[data-open]')) return openCoin(sym);
    if (e.target.closest('[data-fav]')) return favMenu(e.target.closest('[data-fav]'), sym);
    if (e.target.closest('[data-full]')) {
      return openFullChart(sym, {
        tf: tfOf(sym), list: [...cells.keys()], onOpenCoin: openCoin,
        onTf: (s, x) => setCoinTf(s, x),
      });
    }
    const b = e.target.closest('.gc-tfs button');
    if (b) setCoinTf(sym, b.dataset.tf);
  });

  function setCoinTf(sym, x) {
    const ws = current();
    ws.tfs = { ...(ws.tfs || {}) };
    if (x === ws.tf) delete ws.tfs[sym]; else ws.tfs[sym] = x;
    savePrefs();
    paintTf(sym);
    const c = cells.get(sym);
    if (c?.chart && c.chart.tf !== x) c.chart.load(sym, x);
  }

  // Общий таймфрейм: для всех монет пространства (свои ТФ отдельных монет сбрасываются).
  $('grid-tf').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tf]');
    if (!b) return;
    const ws = current();
    ws.tf = b.dataset.tf;
    ws.tfs = {};
    savePrefs();
    renderTabs();
    for (const [sym, c] of cells) { paintTf(sym, c); if (c.chart) c.chart.load(sym, ws.tf); }
  });

  $('ws-tabs').addEventListener('click', (e) => {
    const tab = e.target.closest('[data-ws]');
    if (!tab) return;
    const ws = workspaces().find((w) => w.id === tab.dataset.ws);
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'edit') return editWorkspace(ws, build);
    if (act === 'copy') { duplicateWorkspace(ws); return build(); }
    if (act === 'del') {
      if (confirm(tf('Удалить рабочее пространство «{0}»?', ws.name)) && deleteWorkspace(ws)) build();
      return;
    }
    if (ws.id !== prefs.wsCur) { prefs.wsCur = ws.id; savePrefs(); $('grid-search').value = ''; build(); }
  });
  $('ws-add').addEventListener('click', () => editWorkspace(null, build));
  $('grid-size').addEventListener('change', () => { prefs.gridSize = $('grid-size').value; savePrefs(); layout(); });
  $('grid-compact').addEventListener('click', () => { prefs.gridCompact = !prefs.gridCompact; savePrefs(); build(); });
  $('grid-refresh').addEventListener('click', build);
  let qt = 0;
  $('grid-search').addEventListener('input', () => { clearTimeout(qt); qt = setTimeout(build, 250); });
  new ResizeObserver(() => visible && layout()).observe(box);

  // Цифры в ячейках — раз в 2 секунды и только у видимых.
  let painted = 0;
  on('metrics', () => {
    if (!visible || Date.now() - painted < 2000) return;
    painted = Date.now();
    for (const [sym, c] of cells) if (c.seen) paintCell(sym, c);
  });
  on('favs', () => {
    if (!visible) return;
    if (current().favOnly) return build(); // пространство «только избранные» — состав поменялся
    for (const sym of cells.keys()) paintFav(sym);
  });

  return {
    show() { visible = true; build(); },
    hide() { visible = false; destroy(); },
  };
}
