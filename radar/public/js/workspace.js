// Рабочие пространства «Сетки»: своя подборка монет — биржа, исключения, избранное по цветам, формации,
// фильтры по объёму, изменению цены, волатильности, сделкам и др., сортировка и таймфрейм. Хранятся в этом браузере.
import { state, prefs, savePrefs, FAV_COLORS, favColor, baseOf, hidden, locked } from './state.js';
import { TF_LABEL } from '/shared/indicators.js';
import { t } from './i18n.js';

export const GRID_TFS = ['1m', '5m', '15m', '1h', '4h', '1d'];

// Фильтры и сортировка. k — множитель «как вводит человек» → «как в метриках» (объём в млн $, сделки в тыс.).
export const METRICS = {
  v24: { name: 'Объём 24ч', unit: 'млн $', k: 1e6 },
  v1h: { name: 'Объём 1ч', unit: 'млн $', k: 1e6 },
  ch24: { name: 'Изм. цены 24ч', unit: '%' },
  ch1h: { name: 'Изм. цены 1ч', unit: '%' },
  ch15: { name: 'Изм. цены 15м', unit: '%' },
  vol24: { name: 'Волатильность 24ч', unit: '%' },
  natr: { name: 'NATR (5м)', unit: '%' },
  n24: { name: 'Сделки 24ч', unit: 'тыс.', k: 1e3 },
  corr24: { name: 'Корреляция с BTC 24ч', unit: '%', k: 0.01 },
  spike: { name: 'Всплеск объёма 5м', unit: '×' },
  fund: { name: 'Фандинг', unit: '%' },
  lvl: { name: 'До уровня 1ч (по модулю)', unit: '%', abs: true },
};
const SORTS = { ...Object.fromEntries(Object.entries(METRICS).map(([k, v]) => [k, v.name])), s: 'Название' };

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const blank = (o = {}) => ({ id: uid(), name: 'Новое пространство', tf: '15m', sort: 'v24', dir: -1, f: {}, exclude: '', only: '',
  favOnly: false, favColors: [], forms: [], formsH: 4, tradfi: false, ex: ['binance-futures'], tfs: {}, ...o });

export function workspaces() {
  if (!Array.isArray(prefs.workspaces) || !prefs.workspaces.length) {
    prefs.workspaces = [
      blank({ name: 'Все монеты' }),
      blank({ name: 'Топ роста', sort: 'ch24', f: { v24: { min: 20 } } }),
      blank({ name: 'Волатильные', sort: 'natr', f: { v24: { min: 20 } } }),
      blank({ name: 'Избранное', favOnly: true }),
    ];
    prefs.wsCur = prefs.workspaces[0].id;
    savePrefs();
  }
  return prefs.workspaces;
}
export const current = () => workspaces().find((w) => w.id === prefs.wsCur) || workspaces()[0];

const list = (s) => String(s || '').toUpperCase().split(/[\s,;]+/).map((x) => x.replace(/USDT$/, '')).filter(Boolean);
const valOf = (m, key) => { const v = m[key]; return v == null ? null : METRICS[key]?.abs ? Math.abs(v) : v; };

/** Монеты пространства по фильтрам и сортировке (символы). */
export function coinsOf(ws) {
  const ex = new Set(list(ws.exclude)), only = new Set(list(ws.only));
  const forms = !hidden('signals') && !locked('signals') && ws.forms?.length ? new Set(ws.forms) : null;
  const out = [];
  for (const m of state.metrics.values()) {
    const base = baseOf(m.s);
    if (m.tf && !ws.tradfi) continue;            // акции, золото и т. п. (TradFi)
    if (ex.has(base) || (only.size && !only.has(base))) continue;
    if (ws.favOnly) { const c = favColor(m.s); if (!c || (ws.favColors.length && !ws.favColors.includes(c))) continue; }
    if (forms) { const f = state.lastForm.get(m.s); if (!f || !forms.has(f.type) || Date.now() - (f.found || f.tc) > ws.formsH * 3600e3) continue; }
    let ok = true;
    for (const [key, r] of Object.entries(ws.f || {})) {
      const def = METRICS[key];
      if (!def || (r.min == null && r.max == null)) continue;
      const v = valOf(m, key);
      if (v == null) { ok = false; break; }
      const k = def.k || 1;
      if ((r.min != null && v < r.min * k) || (r.max != null && v > r.max * k)) { ok = false; break; }
    }
    if (ok) out.push(m);
  }
  const s = ws.sort || 'v24', dir = ws.dir || -1;
  out.sort((a, b) => {
    if (s === 's') return dir * a.s.localeCompare(b.s);
    const x = valOf(a, s), y = valOf(b, s);
    if (x == null) return y == null ? 0 : 1;
    if (y == null) return -1;
    return dir * (x - y);
  });
  return out.map((m) => m.s);
}

// ---------- Окно «Рабочее пространство» ----------
const num = (v) => (v == null || v === '' ? '' : String(v));
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const parse = (v) => { const x = parseFloat(String(v).replace(',', '.')); return Number.isFinite(x) ? x : null; };

/** Открыть редактор. ws — существующее пространство или null (новое). onSave(ws) — после «Сохранить». */
export function editWorkspace(ws, onSave) {
  const isNew = !ws;
  const w = JSON.parse(JSON.stringify(ws || blank()));
  const sigs = !hidden('signals') && !locked('signals');
  const back = document.createElement('div');
  back.className = 'modal-back';
  const fRow = (k) => `<div class="wf-row"><span>${METRICS[k].name}</span>
    <input type="text" inputmode="decimal" data-min="${k}" value="${num(w.f[k]?.min)}" placeholder="от">
    <input type="text" inputmode="decimal" data-max="${k}" value="${num(w.f[k]?.max)}" placeholder="до"><em>${METRICS[k].unit}</em></div>`;
  back.innerHTML = `<div class="modal ws-modal" role="dialog">
    <div class="modal-head"><b>${isNew ? 'Новое рабочее пространство' : 'Рабочее пространство'}</b><button class="icon-btn" data-close title="Закрыть">✕</button></div>
    <div class="ws-body">
      <section>
        <label class="wf-name">Название <input type="text" data-k="name" maxlength="40" value="${esc(w.name)}"></label>
        <h4>Биржи</h4>
        <label class="chk"><input type="checkbox" checked disabled> Binance Futures (USDT-M)</label>
        <p class="muted">Радар получает данные только с Binance Futures — другие биржи пока не подключены.</p>
        <label class="chk"><input type="checkbox" data-k="tradfi" ${w.tradfi ? 'checked' : ''}> Показывать TradFi (акции, золото, индексы)</label>
        <h4>Монеты</h4>
        <label class="wf-wide">Исключить <input type="text" data-k="exclude" value="${esc(w.exclude)}" placeholder="например: BTC, ETH, USDC"></label>
        <label class="wf-wide">Только эти <input type="text" data-k="only" value="${esc(w.only)}" placeholder="пусто — все монеты"></label>
        <h4>Избранное</h4>
        <label class="chk"><input type="checkbox" data-k="favOnly" ${w.favOnly ? 'checked' : ''}> Только избранные монеты</label>
        <div class="ws-colors">${Object.entries(FAV_COLORS).map(([k, v]) => `<label title="${v.name}"><input type="checkbox" data-color="${k}" ${w.favColors.includes(k) ? 'checked' : ''}><i style="--c:${v.c}"></i></label>`).join('')}</div>
        <p class="muted">Цвета не отмечены — любые избранные. Цвет метки задаётся кликом по закладке на графике или по ★ в таблице.</p>
        ${sigs ? `<h4>Формации</h4>
        <div class="ws-forms">${Object.entries(state.types).map(([k, v]) => `<label class="chk"><input type="checkbox" data-form="${k}" ${w.forms.includes(k) ? 'checked' : ''}> ${v.icon || ''} ${v.name}</label>`).join('')}</div>
        <label class="wf-wide">За последние <input type="number" min="1" max="48" data-k="formsH" value="${w.formsH}" style="width:60px"> ч</label>
        <p class="muted">Ничего не отмечено — монеты без отбора по формациям.</p>` : ''}
      </section>
      <section>
        <h4>Фильтры</h4>
        <p class="muted">Пустое поле — без ограничения.</p>
        ${Object.keys(METRICS).map(fRow).join('')}
        <h4>Сортировка и график</h4>
        <div class="wf-row"><span>Сортировать по</span><select data-k="sort">${Object.entries(SORTS).map(([k, v]) => `<option value="${k}" ${k === w.sort ? 'selected' : ''}>${v}</option>`).join('')}</select>
          <select data-k="dir"><option value="-1" ${w.dir < 0 ? 'selected' : ''}>по убыванию</option><option value="1" ${w.dir > 0 ? 'selected' : ''}>по возрастанию</option></select></div>
        <div class="wf-row"><span>Таймфрейм</span><select data-k="tf">${GRID_TFS.map((x) => `<option value="${x}" ${x === w.tf ? 'selected' : ''}>${TF_LABEL[x]}</option>`).join('')}</select></div>
        <div class="ws-count muted" data-count></div>
      </section>
    </div>
    <div class="modal-foot"><button class="btn ghost small" data-close>Отмена</button><button class="btn small" data-save>${isNew ? 'Создать' : 'Сохранить'}</button></div>
  </div>`;
  document.body.append(back);
  const read = () => {
    const q = (sel) => back.querySelector(sel);
    w.name = q('[data-k="name"]').value.trim() || t('Без названия');
    w.tradfi = q('[data-k="tradfi"]').checked;
    w.exclude = q('[data-k="exclude"]').value;
    w.only = q('[data-k="only"]').value;
    w.favOnly = q('[data-k="favOnly"]').checked;
    w.favColors = [...back.querySelectorAll('[data-color]:checked')].map((x) => x.dataset.color);
    if (sigs) {
      w.forms = [...back.querySelectorAll('[data-form]:checked')].map((x) => x.dataset.form);
      w.formsH = Math.max(1, Math.min(48, +q('[data-k="formsH"]').value || 4));
    }
    w.f = {};
    for (const k of Object.keys(METRICS)) {
      const min = parse(q(`[data-min="${k}"]`).value), max = parse(q(`[data-max="${k}"]`).value);
      if (min != null || max != null) w.f[k] = { min, max };
    }
    w.sort = q('[data-k="sort"]').value;
    w.dir = +q('[data-k="dir"]').value;
    w.tf = q('[data-k="tf"]').value;
    return w;
  };
  const count = () => { back.querySelector('[data-count]').textContent = t('Подходит монет сейчас: ') + coinsOf(read()).length; };
  count();
  back.addEventListener('input', count);
  back.addEventListener('change', count);
  const close = () => { back.remove(); window.removeEventListener('keydown', onEsc, true); };
  const onEsc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  window.addEventListener('keydown', onEsc, true);
  back.addEventListener('click', (e) => {
    if (e.target === back || e.target.closest('[data-close]')) return close();
    if (e.target.closest('[data-save]')) {
      read();
      if (isNew) prefs.workspaces.push(w);
      else prefs.workspaces = prefs.workspaces.map((x) => (x.id === w.id ? w : x));
      prefs.wsCur = w.id;
      savePrefs();
      close();
      onSave?.(w);
    }
  });
  back.querySelector('[data-k="name"]').select();
}

export function duplicateWorkspace(ws) {
  const c = { ...JSON.parse(JSON.stringify(ws)), id: uid(), name: ws.name + ' ' + t('(копия)') };
  prefs.workspaces.splice(prefs.workspaces.indexOf(ws) + 1, 0, c);
  prefs.wsCur = c.id;
  savePrefs();
  return c;
}

export function deleteWorkspace(ws) {
  if (prefs.workspaces.length <= 1) return false;
  prefs.workspaces = prefs.workspaces.filter((x) => x.id !== ws.id);
  prefs.wsCur = prefs.workspaces[0].id;
  savePrefs();
  return true;
}
