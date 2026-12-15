// Таблица скринера: метрики всех монет, сортировка по любой колонке, подсветка по правилам.
import { state, prefs, savePrefs, isFav, toggleFav, baseOf, on, favColor, FAV_COLORS } from './state.js';
import { fmtPrice, fmtUsd, TF_LABEL } from '/shared/indicators.js';
import { favMenu } from './favs.js';

const pct = (x) => (x > 0 ? '+' : '') + x.toFixed(2) + '%';
const num = (x) => (x >= 1e6 ? (x / 1e6).toFixed(1) + 'M' : x >= 1e3 ? (x / 1e3).toFixed(0) + 'K' : String(x));

export const COLUMNS = {
  s:     { label: 'Монета', l: true },
  p:     { label: 'Цена', fmt: fmtPrice },
  ch5:   { label: '5м', fmt: pct, sign: true, hint: 'Изменение цены за 5 минут' },
  ch15:  { label: '15м', fmt: pct, sign: true, hint: 'Изменение цены за 15 минут' },
  ch1h:  { label: '1ч', fmt: pct, sign: true, hint: 'Изменение цены за час' },
  ch4h:  { label: '4ч', fmt: pct, sign: true, hint: 'Изменение цены за 4 часа' },
  ch24:  { label: '24ч', fmt: pct, sign: true, hint: 'Изменение цены за сутки' },
  v5:    { label: 'Об. 5м', fmt: fmtUsd, hint: 'Объём текущей 5-минутки' },
  v15:   { label: 'Об. 15м', fmt: fmtUsd },
  v1h:   { label: 'Об. 1ч', fmt: fmtUsd, hint: 'Объём за последний час' },
  v24:   { label: 'Об. 24ч', fmt: fmtUsd },
  natr:  { label: 'NATR', fmt: (x) => x.toFixed(2) + '%', hint: 'Волатильность: средний диапазон 5м свечи (ATR 14) в % от цены' },
  spike: { label: 'Всплеск', fmt: (x) => '×' + x.toFixed(1), hint: 'Объём последней 5-минутки к среднему за 20 свечей' },
  n24:   { label: 'Сделки', fmt: num, hint: 'Число сделок за сутки' },
  fund:  { label: 'Фандинг', fmt: (x) => x.toFixed(4) + '%', sign: true },
  corr:  { label: 'Корр. BTC', fmt: (x) => x.toFixed(2), hint: 'Корреляция с BTC по 5м свечам за 4 часа' },
  lvl:   { label: 'До уровня', fmt: (x) => (x > 0 ? '↑ ' : '↓ ') + Math.abs(x).toFixed(2) + '%', sortVal: Math.abs, hint: 'Расстояние до ближайшего уровня на 1ч (↑ сопротивление выше, ↓ поддержка ниже)' },
  dens:  {
    label: 'Плотность', value: (m) => state.densBySym.get(m.s),
    fmt: (d) => `<span class="${d.side === 'bid' ? 'up' : 'down'}">${fmtUsd(d.usd)}</span> ${Math.abs(d.dist).toFixed(2)}%`,
    sortVal: (d) => d.usd, hint: 'Ближайшая к цене крупная заявка (сканер топ-монет)',
  },
  form:  {
    label: 'Формация', l: true,
    value: (m) => { const f = state.lastForm.get(m.s); return f && Date.now() - f.tc < 2 * 3600e3 ? f : null; },
    fmt: (f) => `<span class="badge ${f.dir}">${state.types[f.type]?.icon || ''} ${state.types[f.type]?.name || f.type} ${TF_LABEL[f.tf]}</span>`,
    sortVal: (f) => f.t, hint: 'Последняя найденная формация за 2 часа',
  },
};

export const HL_COLORS = { 'hl-y': 'жёлтый', 'hl-o': 'оранжевый', 'hl-r': 'красный', 'hl-g': 'зелёный', 'hl-b': 'синий', 'hl-p': 'фиолетовый' };
export const OPS = { '>': 'больше', '<': 'меньше', '|>|': 'по модулю больше', '|<|': 'по модулю меньше' };

function valueOf(key, m) {
  const col = COLUMNS[key];
  return col.value ? col.value(m) : m[key];
}

function ruleClass(key, v) {
  if (typeof v !== 'number') return '';
  let cls = '';
  for (const r of prefs.rules) {
    if (r.col !== key) continue;
    const a = Math.abs(v);
    if ((r.op === '>' && v > r.val) || (r.op === '<' && v < r.val) || (r.op === '|>|' && a > r.val) || (r.op === '|<|' && a < r.val)) cls = r.color;
  }
  return cls;
}

export class ScreenerTable {
  constructor(wrap, { cols = 'colsCompact', sort = 'sort', onSelect, extraFilter } = {}) {
    this.wrap = wrap;
    this.colsKey = cols;
    this.sortKey = sort;
    this.onSelect = onSelect;
    this.extraFilter = extraFilter;
    this.search = '';
    this.order = [];
    this.wrap.innerHTML = '<table class="grid"><thead></thead><tbody></tbody></table>';
    this.thead = this.wrap.querySelector('thead');
    this.tbody = this.wrap.querySelector('tbody');
    this.thead.addEventListener('click', (e) => {
      const th = e.target.closest('th[data-k]');
      if (!th) return;
      const k = th.dataset.k;
      const s = prefs[this.sortKey];
      prefs[this.sortKey] = s.key === k ? { key: k, dir: -s.dir } : { key: k, dir: k === 's' ? 1 : -1 };
      savePrefs();
      this.render(true);
    });
    this.tbody.addEventListener('click', (e) => {
      const tr = e.target.closest('tr[data-s]');
      if (!tr) return;
      const fav = e.target.closest('td.fav');
      if (fav) { favMenu(fav, tr.dataset.s); return; } // цвет метки или убрать из избранного
      this.onSelect?.(tr.dataset.s);
    });
    on('metrics', () => this.schedule());
    on('densities', () => this.schedule());
    on('favs', () => this.render(true));
  }

  get cols() { return prefs[this.colsKey].filter((k) => COLUMNS[k]); }

  schedule() {
    if (this.pending) return;
    this.pending = true;
    requestAnimationFrame(() => { this.pending = false; if (this.wrap.offsetParent) this.render(); });
  }

  rows() {
    const q = this.search.trim().toUpperCase();
    const { key, dir } = prefs[this.sortKey];
    const sv = COLUMNS[key]?.sortVal || ((x) => x);
    const list = [];
    for (const m of state.metrics.values()) {
      if (q && !m.s.includes(q)) continue;
      if (prefs.favOnly && !isFav(m.s)) continue;
      if (prefs.hideTradfi && m.tf) continue;
      if (this.extraFilter && !this.extraFilter(m)) continue;
      list.push(m);
    }
    const val = (m) => {
      const v = valueOf(key, m);
      if (key === 's') return m.s;
      return v == null ? null : sv(v);
    };
    list.sort((a, b) => {
      const va = val(a), vb = val(b);
      if (va == null && vb == null) return 0;
      if (va == null) return 1;
      if (vb == null) return -1;
      return (va > vb ? 1 : va < vb ? -1 : 0) * dir;
    });
    this.order = list.map((m) => m.s);
    return list;
  }

  render(full = false) {
    const cols = this.cols;
    const { key, dir } = prefs[this.sortKey];
    if (full || this.headSig !== cols.join() + key + dir) {
      this.headSig = cols.join() + key + dir;
      this.thead.innerHTML = '<tr><th></th>' + cols.map((k) => {
        const c = COLUMNS[k];
        return `<th data-k="${k}" class="${c.l ? 'l' : ''} ${k === key ? 'sorted' : ''}" title="${c.hint || ''}">${c.label}${k === key ? (dir < 0 ? ' ↓' : ' ↑') : ''}</th>`;
      }).join('') + '</tr>';
    }
    const rows = this.rows();
    let html = '';
    for (const m of rows) {
      html += `<tr data-s="${m.s}" class="${m.s === state.current ? 'sel' : ''}"><td class="fav ${isFav(m.s) ? 'on' : ''}"${isFav(m.s) ? ` style="color:${FAV_COLORS[favColor(m.s)].c}"` : ''}>★</td>`;
      for (const k of cols) {
        if (k === 's') { html += `<td class="l sym"><b>${baseOf(m.s)}</b></td>`; continue; }
        const c = COLUMNS[k];
        const v = valueOf(k, m);
        if (v == null || (typeof v === 'number' && !isFinite(v))) { html += `<td class="${c.l ? 'l' : ''}">—</td>`; continue; }
        const sign = c.sign && typeof v === 'number' ? (v > 0 ? 'up' : v < 0 ? 'down' : '') : '';
        html += `<td class="${c.l ? 'l ' : ''}${sign} ${ruleClass(k, v)}">${c.fmt ? c.fmt(v) : v}</td>`;
      }
      html += '</tr>';
    }
    this.tbody.innerHTML = html || `<tr><td colspan="${cols.length + 1}" class="empty">Нет монет по фильтру</td></tr>`;
  }

  scrollTo(sym) {
    const tr = this.tbody.querySelector(`tr[data-s="${sym}"]`);
    if (tr) tr.scrollIntoView({ block: 'nearest' });
  }

  neighbor(sym, step) {
    if (!this.order.length) this.rows();
    const i = this.order.indexOf(sym);
    if (i < 0) return this.order[0];
    return this.order[(i + step + this.order.length) % this.order.length];
  }
}
