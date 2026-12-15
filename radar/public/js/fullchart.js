// «Открыть полный график»: большой график монеты во всплывающем окне поверх «Сетки» — с инструментами рисования,
// уровнями, алертами и таймфреймами. Пробел / Shift+Пробел — следующая / предыдущая монета подборки, Esc — закрыть.
import { state, prefs, savePrefs, on, baseOf, hidden, favColor, FAV_COLORS } from './state.js';
import { PriceChart } from './chart.js';
import { TF_LABEL, fmtPrice } from '/shared/indicators.js';
import { favMenu, bookmarkIcon } from './favs.js';
import { GRID_TFS } from './workspace.js';
import { hint } from './hotkeys.js';

const TOGGLES = [['levels', 'Уровни'], ['hl', 'Хаи/лои'], ['mtf', 'Старший ТФ'], ['lines', 'Наклонные'], ['dens', 'Плотности'], ['forms', 'Формации']];
let api = null;

/** Открытое окно полного графика (для горячих клавиш) или null. */
export const fullChart = () => api;

/**
 * sym — монета, tf — таймфрейм, list — монеты подборки (для перехода к следующей),
 * onOpenCoin(sym) — «Открыть в разделе Монеты», onTf(sym, tf) — сменили таймфрейм (сетка запомнит его для монеты).
 */
export function openFullChart(sym, { tf = '15m', list = [], onOpenCoin, onTf } = {}) {
  api?.close();
  const back = document.createElement('div');
  back.className = 'modal-back fc-back';
  back.innerHTML = `<div class="fc-win" role="dialog">
    <div class="fc-head">
      <button class="icon-btn fc-fav" data-fav title="Избранное"></button>
      <div class="fc-title" data-title></div>
      <div class="seg" data-tfs>${GRID_TFS.map((x) => `<button data-tf="${x}">${TF_LABEL[x]}</button>`).join('')}</div>
      <div class="seg toggles" data-tg>${TOGGLES.filter(([k]) => k !== 'forms' || !hidden('signals')).map(([k, n]) => `<button data-k="${k}" title="${n}${hint(k)}">${n}</button>`).join('')}</div>
      <span class="fc-sp"></span>
      ${list.length > 1 ? '<button class="icon-btn" data-step="-1" title="Предыдущая монета (Shift+Пробел)">‹</button><span class="muted" data-pos></span><button class="icon-btn" data-step="1" title="Следующая монета (Пробел)">›</button>' : ''}
      ${onOpenCoin ? '<button class="btn ghost small" data-coin>Открыть в «Монетах»</button>' : ''}
      <button class="icon-btn" data-close title="Закрыть (Esc)">✕</button>
    </div>
    <div class="fc-main"><div class="draw-tools" data-tools></div><div class="chart-box" data-chart></div></div>
  </div>`;
  document.body.append(back);
  const $ = (s) => back.querySelector(s);
  const chart = new PriceChart($('[data-chart]'), { overlays: { ...prefs.overlays }, drawTools: $('[data-tools]') });
  let cur = sym, curTf = tf;

  const paint = () => {
    const m = state.metrics.get(cur);
    $('[data-title]').innerHTML = `<b>${baseOf(cur)}</b>${m ? `<small class="num">${fmtPrice(m.p)} <span class="${m.ch24 >= 0 ? 'up' : 'down'}">${m.ch24 >= 0 ? '+' : ''}${m.ch24.toFixed(2)}%</span></small>` : ''}`;
    back.querySelectorAll('[data-tf]').forEach((b) => b.classList.toggle('on', b.dataset.tf === curTf));
    back.querySelectorAll('[data-k]').forEach((b) => b.classList.toggle('on', prefs.overlays[b.dataset.k] !== false));
    const fb = $('[data-fav]');
    fb.innerHTML = bookmarkIcon(cur);
    fb.title = favColor(cur) ? FAV_COLORS[favColor(cur)].name : 'Добавить в избранное';
    const pos = $('[data-pos]');
    if (pos) pos.textContent = `${list.indexOf(cur) + 1} / ${list.length}`;
  };
  const load = () => { chart.load(cur, curTf); paint(); };

  const setTf = (x) => { curTf = x; onTf?.(cur, x); load(); };
  const toggle = (k) => {
    prefs.overlays[k] = prefs.overlays[k] === false;
    savePrefs();
    chart.setOverlays({ [k]: prefs.overlays[k] });
    paint();
  };
  const next = (step) => {
    if (list.length < 2) return;
    const i = list.indexOf(cur);
    cur = list[(i + step + list.length) % list.length];
    load();
  };

  const offM = on('metrics', () => { if (Date.now() - (paint.t || 0) > 2000) { paint.t = Date.now(); paint(); } });
  const offF = on('favs', paint);
  const onEsc = (e) => {
    if (e.key !== 'Escape' || e.target.matches?.('input, textarea, select')) return;
    const d = chart.draw;
    if (d && (d.tool !== 'cursor' || d.sel || d.draft || d.ruler)) return; // сначала Esc отменяет инструмент рисования
    if (document.querySelector('.modal-back:not(.fc-back), .fav-pop')) return;
    e.preventDefault();
    close();
  };
  window.addEventListener('keydown', onEsc, true);
  function close() {
    window.removeEventListener('keydown', onEsc, true);
    offM(); offF();
    chart.destroy();
    back.remove();
    api = null;
  }
  back.addEventListener('click', (e) => {
    if (e.target === back || e.target.closest('[data-close]')) return close();
    const b = e.target.closest('[data-tf]');
    if (b) return setTf(b.dataset.tf);
    const k = e.target.closest('[data-k]');
    if (k) return toggle(k.dataset.k);
    const st = e.target.closest('[data-step]');
    if (st) return next(+st.dataset.step);
    if (e.target.closest('[data-fav]')) return favMenu($('[data-fav]'), cur);
    if (e.target.closest('[data-coin]')) { const s = cur; close(); onOpenCoin(s); }
  });

  api = { close, next, setTf, toggle, chart, sym: () => cur, focusSearch() {} };
  load();
  return api;
}
