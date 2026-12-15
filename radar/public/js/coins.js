// Вид «Монеты»: список слева, большой график в центре, справа стакан / плотности / формации / алерты.
import { state, prefs, savePrefs, on, get, post, baseOf, locked, hidden } from './state.js';
import { lockCard } from './lockpage.js';
import { ScreenerTable } from './screener.js';
import { PriceChart, fmtMin } from './chart.js';
import { OrderBook } from './orderbook.js';
import { TF_LABEL, fmtPrice, fmtUsd } from '/shared/indicators.js';
import { locale, tf } from './i18n.js';
import { keyOf, keyLabel } from './hotkeys.js';
import { priceAlerts, loadAlerts, addAlert as storeAdd, removeAlert } from './alertstore.js';

export const TFS = ['1m', '5m', '15m', '1h', '4h', '1d'];
const TOGGLES = [
  ['levels', 'Уровни', 'L'], ['hl', 'Хаи/лои', 'X'], ['mtf', 'Старший ТФ', 'H'], ['lines', 'Наклонные', 'T'], ['dens', 'Плотности', 'D'], ['forms', 'Формации', 'F'],
];


/** Статус сделки по сигналу: текст и цвет. */
export function sigStatus(f) {
  const n = f.tps.length;
  if (f.status === 'active') return { t: f.stage ? `в работе · тейков ${f.stage}/${n}` : 'в работе', c: 'active' };
  const t = {
    tp: n > 1 ? `все тейки ✓ ${n}/${n}` : 'тейк ✓',
    sl: f.stage ? `тейков ${f.stage}/${n} → стоп` : 'стоп ✗',
    be: `тейков ${f.stage}/${n} → безубыток`,
    tp1s: `тейков ${f.stage}/${n} → стоп на TP1`,
    time: 'время вышло',
  }[f.reason] || f.reason;
  return { t, c: f.result > 0 ? 'win' : 'loss' };
}
export const fmtPct = (v, d = 2) => (v == null ? '—' : `${v > 0 ? '+' : ''}${v.toFixed(d)}%`);
export const fmtTime = (t) => new Date(t).toLocaleString(locale(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

export function formationItem(f, sel) {
  const t = state.types[f.type] || { name: f.type, icon: '' };
  const st = sigStatus(f);
  const res = f.status === 'closed' ? `<b class="${f.result > 0 ? 'up' : 'down'}">${fmtPct(f.result)}</b>` : '';
  return `<div class="item ${sel ? 'sel' : ''}" data-id="${f.id}">
    <div class="row"><span><b>${baseOf(f.s)}</b> <span class="badge">${TF_LABEL[f.tf]}</span> <span class="badge ${f.dir}">${f.dir === 'long' ? 'Лонг' : 'Шорт'}</span> <span class="muted">${t.icon} ${t.name}</span></span>
      <span><span class="badge ${st.c}">${st.t}</span> ${res}</span></div>
    <div class="row sub"><span>вход ${fmtPrice(f.entry)} · стоп ${fmtPrice(f.stop)} · TP ${f.tps.map(fmtPrice).join(' / ')}</span>
      <span>${fmtTime(f.tc)}${f.score != null ? ` · <span title="Оценка качества сигнала">${f.score}/100</span>` : ''}</span></div>
  </div>`;
}

export function initCoins(root) {
  const $ = (r) => root.querySelector(`[data-role="${r}"]`);
  let side = prefs.side;
  let book = null;
  let forms = [];

  const table = new ScreenerTable($('table'), { cols: 'colsCompact', sort: 'sort', onSelect: (s) => select(s) });
  $('search').addEventListener('input', (e) => { table.search = e.target.value; table.render(); });
  const favBtn = $('fav-only');
  favBtn.classList.toggle('on', prefs.favOnly);
  favBtn.addEventListener('click', () => { prefs.favOnly = !prefs.favOnly; savePrefs(); favBtn.classList.toggle('on', prefs.favOnly); table.render(); });

  const chart = new PriceChart($('chart'), {
    overlays: prefs.overlays,
    drawTools: $('draw-tools'),
    onFormationClick: (f) => showFormation(f),
    onDensities: () => { if (side === 'dens') renderSide(); },
  });

  // Таймфреймы и переключатели слоёв
  const tfBox = $('tfs');
  const keyTitles = () => {
    tfBox.querySelectorAll('button').forEach((b, i) => { b.title = keyOf('tf' + (i + 1)) ? tf('Клавиша {0}', keyLabel(keyOf('tf' + (i + 1)))) : ''; });
    tgBox.querySelectorAll('button').forEach((b) => { b.title = keyOf(b.dataset.k) ? tf('Клавиша {0}', keyLabel(keyOf(b.dataset.k))) : ''; });
  };
  tfBox.innerHTML = TFS.map((x) => `<button data-tf="${x}">${TF_LABEL[x]}</button>`).join('');
  tfBox.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setTf(b.dataset.tf); });
  const tgBox = $('toggles');
  tgBox.innerHTML = TOGGLES.filter(([k]) => k !== 'forms' || !hidden('signals')).map(([k, label]) => `<button data-k="${k}">${label}</button>`).join('');
  keyTitles();
  on('hotkeys', keyTitles);
  tgBox.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) toggle(b.dataset.k); });
  // Подсказка «Как читать уровни» закрывается кликом мимо неё.
  const lvlHelp = root.querySelector('.lvl-help');
  document.addEventListener('click', (e) => { if (lvlHelp?.open && !lvlHelp.contains(e.target)) lvlHelp.open = false; });
  const paintButtons = () => {
    tfBox.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.tf === prefs.tf));
    tgBox.querySelectorAll('button').forEach((b) => b.classList.toggle('on', !!prefs.overlays[b.dataset.k]));
  };

  // Правая панель
  const sideTabs = $('side-tabs');
  const sideBody = $('side-body');
  // «Сигналы» только у администратора — вкладки «Формации» у остальных нет.
  sideTabs.querySelector('[data-side="forms"]').hidden = hidden('signals');
  if (side === 'forms' && hidden('signals')) side = 'book';
  sideTabs.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    side = b.dataset.side;
    prefs.side = side;
    savePrefs();
    renderSide(true);
  });

  async function renderSide(fresh = false) {
    sideTabs.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.side === side));
    const sym = state.current;
    if (side !== 'book' && book) { book.stop(); book = null; }
    if (side === 'book') {
      if (!book || fresh) {
        book?.stop();
        sideBody.innerHTML = '<div></div>';
        book = new OrderBook(sideBody.firstChild);
      }
      book.setSymbol(sym);
    } else if ((side === 'dens' && locked('densities')) || (side === 'forms' && locked('signals'))) {
      sideBody.innerHTML = lockCard(side === 'dens' ? 'densities' : 'signals');
    } else if (side === 'dens') {
      const list = chart.densities || [];
      sideBody.innerHTML = `<div class="section-title">Крупные заявки ${baseOf(sym)} (до 3% от цены)</div>` + (list.length
        ? list.map((d) => `<div class="item"><div class="row"><span class="${d.side === 'bid' ? 'up' : 'down'}">${d.side === 'bid' ? 'Покупка' : 'Продажа'} ${fmtPrice(d.price)}</span><b>${fmtUsd(d.usd)}</b></div>
            <div class="row sub"><span>${d.dist > 0 ? '+' : ''}${d.dist.toFixed(2)}% от цены</span><span>разъедание ${fmtMin(d.eat) || '—'} · стоит ${fmtMin((Date.now() - d.since) / 60000)}</span></div></div>`).join('')
        : '<div class="empty">Крупных заявок рядом с ценой нет</div>');
    } else if (side === 'forms') {
      if (fresh) sideBody.innerHTML = '<div class="empty">Загрузка…</div>';
      forms = await get(`/api/formations?symbol=${sym}&limit=60`).catch(() => []);
      if (sym !== state.current || side !== 'forms') return;
      sideBody.innerHTML = forms.length ? `<div class="list">${forms.map((f) => formationItem(f)).join('')}</div>` : '<div class="empty">По этой монете формаций пока нет</div>';
    } else if (side === 'alerts') {
      if (fresh) await loadAlerts().catch(() => {});
      if (side !== 'alerts') return;
      const mine = priceAlerts.list.filter((a) => a.s === sym && !a.done);
      const others = priceAlerts.list.filter((a) => a.s !== sym && !a.done);
      const price = state.metrics.get(sym)?.p;
      sideBody.innerHTML = `
        <div class="section-title">Алерт на цену ${baseOf(sym)}</div>
        <div class="form-row"><input type="number" step="any" data-a="price" value="${price ? fmtPrice(price) : ''}"><button class="btn small" data-a="add">Добавить</button></div>
        <div class="muted" style="padding:0 10px 6px">Или наведите курсор на нужную цену и нажмите «🔔+» у правого края графика.</div>
        ${mine.map((a) => `<div class="item"><div class="row"><span>🔔 ${fmtPrice(a.price)}</span><button class="btn danger small" data-del="${a.id}">Удалить</button></div></div>`).join('')}
        ${others.length ? `<div class="section-title">Другие монеты</div>` + others.map((a) => `<div class="item"><div class="row"><span>🔔 <b>${baseOf(a.s)}</b> ${fmtPrice(a.price)}</span><button class="btn danger small" data-del="${a.id}">Удалить</button></div></div>`).join('') : ''}
        <div class="section-title">Последние оповещения</div>
        ${(priceAlerts.recent || []).slice(-30).reverse().map((a) => `<div class="item" data-sym="${a.s}"><div class="row"><span><b>${baseOf(a.s)}</b> ${a.title}</span><span class="muted">${new Date(a.ts).toLocaleTimeString(locale())}</span></div><div class="desc">${a.text.replace(/\n/g, '<br>')}</div></div>`).join('') || '<div class="empty">Пока пусто</div>'}`;
    }
  }

  sideBody.addEventListener('click', async (e) => {
    const del = e.target.closest('[data-del]');
    if (del) { await removeAlert(del.dataset.del); return; }
    if (e.target.closest('[data-a="add"]')) {
      const v = parseFloat(sideBody.querySelector('[data-a="price"]').value.replace(',', '.'));
      if (v > 0) addAlert(state.current, v);
      return;
    }
    const it = e.target.closest('.item[data-id]');
    if (it) { const f = forms.find((x) => x.id === it.dataset.id); if (f) showFormation(f); return; }
    const s = e.target.closest('.item[data-sym]');
    if (s && s.dataset.sym !== state.current) select(s.dataset.sym);
  });

  const addAlert = (sym, price) => storeAdd(sym, price);

  async function showFormation(f) {
    if (f.s !== state.current) select(f.s);
    if (f.tf !== prefs.tf) { prefs.tf = f.tf; savePrefs(); paintButtons(); }
    if (chart.sym !== f.s || chart.tf !== f.tf) await chart.load(f.s, f.tf);
    chart.showTrade(f);
  }

  function renderTitle() {
    const m = state.metrics.get(state.current);
    const t = $('sym-title');
    if (!m) { t.textContent = state.current || '—'; return; }
    t.innerHTML = `${baseOf(m.s)}<small class="num">${fmtPrice(m.p)} <span class="${m.ch24 >= 0 ? 'up' : 'down'}">${m.ch24 >= 0 ? '+' : ''}${m.ch24.toFixed(2)}%</span></small>`;
  }

  // Информация о монете за 24 часа (сворачивается кнопкой ^)
  const big = (v) => (v >= 1e9 ? (v / 1e9).toFixed(2) + 'B' : v >= 1e6 ? (v / 1e6).toFixed(v >= 1e8 ? 0 : 1) + 'M' : v >= 1e3 ? (v / 1e3).toFixed(0) + 'K' : String(Math.round(v)));
  const signed = (v, d = 2) => (v == null ? '—' : `<b class="${v > 0 ? 'up' : v < 0 ? 'down' : ''}">${v > 0 ? '+' : ''}${v.toFixed(d)}%</b>`);
  function renderInfo() {
    const el = $('info');
    const m = state.metrics.get(state.current);
    const open = prefs.infoOpen !== false;
    const row = (k, v, hint) => `<div title="${hint}"><span>${k}</span>${v}</div>`;
    el.innerHTML = `<button class="ci-toggle" title="${open ? 'Свернуть' : 'Развернуть'}">${open ? '⌄' : '⌃'} <span>${m ? baseOf(m.s) : ''} за 24ч</span></button>` + (!open || !m ? '' : `<div class="ci-rows">
      ${row('Объём (24ч)', `<b>${big(m.v24)}$</b>`, 'Оборот за 24 часа в долларах')}
      ${row('Изм. цены (24ч)', signed(m.ch24), 'Изменение цены за 24 часа')}
      ${row('Волатильность (24ч)', m.vol24 == null ? '—' : `<b>${m.vol24.toFixed(2)}%</b>`, 'Насколько сильно цена колеблется: стандартное отклонение 5-минутных изменений цены, приведённое к суткам')}
      ${row('Сделки (24ч)', `<b>${m.n24 ? big(m.n24) : '—'}</b>`, 'Количество сделок на бирже за 24 часа')}
      ${row('Корреляция с BTC (24ч)', m.corr24 == null ? '—' : signed(m.corr24 * 100), 'Насколько монета ходит вместе с биткоином: 100% — точно как BTC, 0% — независимо, минус — в противоход')}
      ${row('Фандинг', m.fund == null ? '—' : signed(m.fund, 4), 'Текущая ставка финансирования')}
    </div>`);
  }
  $('info').addEventListener('click', (e) => {
    if (!e.target.closest('.ci-toggle')) return;
    prefs.infoOpen = prefs.infoOpen === false;
    savePrefs();
    renderInfo();
  });
  let infoPaint = 0;

  function select(sym) {
    if (!state.metrics.has(sym) && !state.symbols.has(sym)) return;
    state.current = sym;
    prefs.symbol = sym;
    savePrefs();
    renderTitle();
    renderInfo();
    chart.load(sym, prefs.tf);
    table.render();
    table.scrollTo(sym);
    renderSide(true);
    document.title = `${baseOf(sym)} — Радар`;
  }

  function setTf(tf) {
    prefs.tf = tf;
    savePrefs();
    paintButtons();
    chart.load(state.current, tf);
  }

  function toggle(k) {
    prefs.overlays[k] = !prefs.overlays[k];
    savePrefs();
    paintButtons();
    chart.setOverlays({ [k]: prefs.overlays[k] });
  }

  on('metrics', () => {
    renderTitle();
    if (Date.now() - infoPaint > 3000) { infoPaint = Date.now(); renderInfo(); }
  });
  on('formation', (f) => { if (f.s === state.current && side === 'forms') renderSide(); });
  on('alerts', () => { if (side === 'alerts') renderSide(); });

  paintButtons();
  loadAlerts().catch(() => {});

  return {
    select,
    setTf,
    toggle,
    next(step) { select(table.neighbor(state.current, step)); },
    focusSearch() { $('search').focus(); },
    // График грузим только когда вид уже на экране — иначе у него нулевой размер и сбивается масштаб.
    show() { if (state.current !== prefs.symbol) select(prefs.symbol); else { table.render(); renderSide(); } },
    hide() { if (book) { book.stop(); book = null; } },
  };
}
