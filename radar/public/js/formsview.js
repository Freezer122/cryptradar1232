// Вид «Сигналы»: сводка по живым сделкам (сколько в плюсе и в минусе, профит и убыток в %),
// общий список открытых и закрытых сделок по всем монетам, статистика по типам и отдельная проверка на истории.
import { state, prefs, savePrefs, on, get, post, baseOf, isAdmin } from './state.js';
import { PriceChart } from './chart.js';
import { sigStatus, fmtPct, fmtTime } from './coins.js';
import { TF_LABEL, fmtPrice } from '/shared/indicators.js';
import { locale, t, tf } from './i18n.js';
import { escHtml } from './util.js';
import { openPct, lockedPct, scoreWhy } from '/shared/formations.js';

const PERIODS = [['d1', '24 часа'], ['d7', '7 дней'], ['d30', '30 дней'], ['all', 'Всё время']];
const TABS = [['open', 'Открытые'], ['wait', 'Ждут подтверждения'], ['seen', 'Что видит детектор'], ['plus', 'Профитные'], ['minus', 'Убыточные'], ['types', 'По типам и ТФ'], ['bt', 'Проверка на истории']];
const LISTS = new Set(['open', 'wait', 'seen', 'plus', 'minus']);
const PASSED = new Set(['trade', 'pending', 'late', 'wait']);
const DROP = {
  confirmed: ['✅', 'стал сделкой'], closed: ['✗', 'не подтвердился: к закрытию свечи условия сигнала не выполнялись'],
  restart: ['⏸', 'радар был выключен в момент закрытия свечи — подтвердить было некому'],
  gone: ['✗', 'снят до закрытия свечи: цена ушла, условия сигнала перестали выполняться'], replaced: ['↻', 'заменён другим сигналом по этой монете'],
  towait: ['⏳', 'свеча закрылась с сигналом — теперь ждёт подтверждения следующей свечой'],
  nc_against: ['✗', 'не подтвердился: следующая свеча закрылась не в сторону сделки'],
  nc_stop: ['✗', 'не подтвердился: следующая свеча задела стоп'],
  nc_tp: ['✗', 'не открыт: цена уже дошла до тейка — входить поздно'],
  nc_nodata: ['⏸', 'не подтвердился: нет свечи для проверки (радар перезапускался)'],
};
const MMR = 0.005;
const TF_MS_OF = { '5m': 300e3, '15m': 900e3, '1h': 3600e3, '4h': 14400e3, '1d': 86400e3 };
const TF_MS_ORDER = ['5m', '15m', '1h', '4h', '1d']; // примерная ставка поддерживающей маржи для оценки цены ликвидации
const MGMT = { tp2: 'после TP2 стоп в безубыток', tp1: 'после TP1 стоп в безубыток, после TP2 — на TP1', none: 'стоп не переносится' };
const REASON = { tp: 'все тейки', sl: 'стоп', be: 'безубыток', tp1s: 'стоп на TP1', time: 'время вышло', manual: 'закрыта вручную' };
const EV = {
  tp1: ['✅', 'TP1 взят'], tp2: ['✅', 'TP2 взят'], tp3: ['✅', 'TP3 взят'], tp: ['🏁', 'Все тейки взяты — сделка закрыта'],
  sl: ['❌', 'Стоп'], be: ['➖', 'Остаток закрыт в безубыток'], tp1s: ['✅', 'Остаток закрыт по стопу на TP1'], time: ['⏱', 'Время вышло — остаток закрыт по рынку'],
  manual: ['✋', 'Закрыта администратором по рынку'],
};
const ago = (t) => {
  const m = Math.max(0, (Date.now() - t) / 60000);
  return m < 60 ? `${Math.round(m)} мин` : m < 2880 ? `${Math.round(m / 60)} ч` : `${Math.round(m / 1440)} дн`;
};
const side = (f) => (f.dir === 'long' ? 1 : -1);
const dist = (f, p) => ((p - f.entry) / f.entry) * 100 * side(f);

export function initFormations(root, openCoin) {
  const $ = (r) => root.querySelector(`[data-role="${r}"]`);
  const p0 = prefs.sigView || {};
  const ui = { period: p0.period || 'd30', tab: TABS.some(([v]) => v === p0.tab) ? p0.tab : 'open', tf: '', type: '', dir: '', q: '' };
  let open = [], closed = [], pending = [], dropped = [], checks = [], stats = null, bt = null, btFull = null;
  // Виртуальная позиция для расчёта PnL как на бирже: маржа и плечо (только для отображения).
  const pos = () => ({ margin: Math.max(1, +prefs.pos?.margin || 100), lev: Math.min(125, Math.max(1, +prefs.pos?.lev || 10)) });
  const usd = (v) => `${v >= 0 ? '+' : '−'}${Math.abs(v) >= 1000 ? (Math.abs(v) / 1000).toFixed(2) + 'K' : Math.abs(v).toFixed(2)}$`;
  const liqPrice = (f, lev) => f.entry * (f.dir === 'long' ? 1 - 1 / lev + MMR : 1 + 1 / lev - MMR);
  const maxLev = (f) => Math.max(1, Math.floor(1 / (Math.abs(f.entry - f.stop) / f.entry + MMR + 0.002)));
  const left = (f) => (f.tps.length - (f.stage || 0)) / f.tps.length; // доля позиции, ещё не закрытая тейками
  const markOf = (s) => { const m = state.metrics.get(s); return m?.mark || m?.p || null; };
  let selected = null, chart = null, visible = false;
  const remember = () => { prefs.sigView = { period: ui.period, tab: ui.tab }; savePrefs(); };

  // ---------- Сводка (только живые сделки) ----------
  function box(label, value, cls = '', hint = '') {
    return `<div class="sbox ${cls}" title="${hint}"><span>${label}</span><b>${value}</b></div>`;
  }
  function summaryBoxes(s, openNow = null) {
    const wr = s.closed ? (s.plus / s.closed) * 100 : null;
    const net = s.profit + s.loss;
    const avgW = s.plus ? s.profit / s.plus : null, avgL = s.minus ? s.loss / s.minus : null;
    return `<div class="sum-boxes">
      ${box('Закрыто сделок', s.closed, '', 'Сделки, по которым уже известен итог')}
      ${box('В плюсе', s.plus, 'up', 'Итог сделки больше нуля с учётом комиссии')}
      ${box('В минусе', s.minus, 'down', 'Итог сделки ноль или меньше с учётом комиссии')}
      ${box('Винрейт', wr == null ? '—' : wr.toFixed(0) + '%', '', 'Доля сделок в плюсе')}
      ${box('Профит', fmtPct(s.profit, 1), 'up', 'Сумма всех плюсовых сделок, % движения цены')}
      ${box('Убыток', fmtPct(s.loss, 1), 'down', 'Сумма всех минусовых сделок, % движения цены')}
      ${box('Итого', fmtPct(net, 1), net > 0 ? 'up big' : net < 0 ? 'down big' : 'big', 'Профит + убыток')}
      ${box('Средний плюс / минус', `${avgW == null ? '—' : fmtPct(avgW, 1)} / ${avgL == null ? '—' : fmtPct(avgL, 1)}`, '', 'Средний результат плюсовой и минусовой сделки')}
      ${box('Тейков взято', `${s.tp1} · ${s.tp2} · ${s.tp3}`, '', 'Сколько сделок дошли до TP1 · TP2 · TP3')}
      ${openNow == null ? '' : box('Открыто сейчас', openNow, 'blue', 'Сделки в работе — итог ещё неизвестен')}
      ${box(`PnL (маржа ${pos().margin}$ × ${pos().lev})`, s.closed ? usd(((net / 100) * pos().margin * pos().lev)) : '—', net > 0 ? 'up' : net < 0 ? 'down' : '', 'Сколько принесли бы закрытые сделки, если на каждую выделять такую маржу с таким плечом (комиссия учтена)')}
    </div>`;
  }

  function renderSummary() {
    if (!stats) return;
    const s = stats.all;
    const first = open.concat(closed).reduce((m, f) => Math.min(m, f.found || f.t), Infinity);
    $('summary').innerHTML = `
      <div class="sum-head"><b>Живые сделки</b>
        <div class="seg" data-seg="period">${PERIODS.map(([v, l]) => `<button data-v="${v}" class="${ui.period === v ? 'on' : ''}">${l}</button>`).join('')}</div>
        <span class="muted">Каждая сделка записывается в журнал в момент сигнала, итог дописывается, когда цена дошла до стопа или тейка.
          ${isFinite(first) ? `Журнал ведётся с ${fmtTime(first)}.` : 'Сделок пока нет. Детектор проверяет монеты каждые 5 минут: сигнал появляется сразу, сделка открывается по закрытию свечи 4ч (или сразу — см. «Настройки» → «Вход»).'}</span></div>
      ${summaryBoxes(s, s.active)}`;
  }
  $('summary').addEventListener('click', (e) => {
    const b = e.target.closest('[data-seg="period"] button');
    if (!b) return;
    ui.period = b.dataset.v;
    remember();
    loadClosed();
    loadStats();
  });

  // ---------- Вкладки и фильтры ----------
  const typeOpts = () => Object.entries(state.types).map(([k, t]) => `<option value="${k}">${t.icon} ${t.name}</option>`).join('');
  function renderHead() {
    $('tabs').innerHTML = TABS.map(([v, l]) => {
      const n = v === 'open' ? open.length : v === 'wait' ? pending.length : v === 'plus' ? closed.filter((f) => f.result > 0).length : v === 'minus' ? closed.filter((f) => !(f.result > 0)).length : '';
      return `<button data-tab="${v}" class="${ui.tab === v ? 'on' : ''}">${l}${n !== '' ? ` <small>${n}</small>` : ''}</button>`;
    }).join('') + (isAdmin() ? '<button class="add-trade" data-act="manual" title="Открыть свою сделку: монета, вход, стоп, тейки. Видна в журнале и уходит в Telegram, как сигналы радара">+ Своя сделка</button>' : '');
    $('filters').style.display = LISTS.has(ui.tab) ? '' : 'none';
  }
  $('filters').innerHTML = `
    <select data-f="tf"><option value="">Все ТФ</option><option value="5m">5м</option><option value="15m">15м</option><option value="1h">1ч</option><option value="4h">4ч</option></select>
    <select data-f="type"><option value="">Все сигналы</option>${typeOpts()}</select>
    <select data-f="dir"><option value="">Лонг и шорт</option><option value="long">Лонг</option><option value="short">Шорт</option></select>
    <input type="search" data-f="q" placeholder="Монета">
    <span class="posset" title="Для расчёта PnL как на бирже: сколько маржи выделяется на каждую сделку и с каким плечом. Только отображение — радар не торгует.">
      Маржа <input type="number" data-pos="margin" min="1" step="10" value="${pos().margin}">$ Плечо <input type="number" data-pos="lev" min="1" max="125" value="${pos().lev}">×</span>`;
  $('filters').addEventListener('change', (e) => {
    const k = e.target.dataset.pos;
    if (!k) return;
    prefs.pos = { ...pos(), [k]: +e.target.value };
    savePrefs();
    renderSummary();
    renderBody();
    if (selected) renderCard(selected);
  });
  $('tabs').addEventListener('click', (e) => {
    if (e.target.closest('[data-act="manual"]')) { manualForm(); return; }
    const b = e.target.closest('[data-tab]');
    if (!b) return;
    ui.tab = b.dataset.tab;
    remember();
    renderHead();
    renderBody();
    if (ui.tab === 'bt') loadBt(true);
  });
  $('filters').addEventListener('input', (e) => {
    const k = e.target.dataset.f;
    if (!k) return;
    ui[k] = e.target.value.trim();
    renderBody();
  });
  const pass = (f) => (!ui.tf || f.tf === ui.tf) && (!ui.type || f.type === ui.type) && (!ui.dir || f.dir === ui.dir) &&
    (!ui.q || baseOf(f.s).includes(ui.q.toUpperCase()));

  // ---------- Таблицы сделок ----------
  const sigCell = (f) => {
    const t = state.types[f.type] || { icon: '', name: f.type };
    return `<span class="badge ${f.dir}">${f.dir === 'long' ? 'Лонг' : 'Шорт'}</span> <span class="tname">${t.icon} ${t.name}</span>`;
  };
  const tpsCell = (f) => f.tps.map((p, i) => `<span class="tp ${f.stage > i ? 'hit' : ''}" title="TP${i + 1} ${fmtPrice(p)} — ${f.tpWhy?.[i] || ''}">TP${i + 1} ${fmtPct(dist(f, p), 1)}${f.stage > i ? ' ✓' : ''}</span>`).join('');
  const coinCell = (f) => `<b class="coin" data-open="${f.s}" title="Открыть в «Монетах»">${baseOf(f.s)}</b> <span class="muted">${TF_LABEL[f.tf]}</span>`;

  // Ждут подтверждения: сигналы на ещё не закрытой свече — это ещё не сделки.
  function waitView(list, gone) {
    const at = (t) => new Date(t).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
    const head = `<div class="pend-head"><b>⏳ Сигналы, которые ещё не стали сделками</b>
      <span class="muted">Сделка открывается в два шага. 1) Свеча с сигналом должна закрыться — пока она формируется, сигнал может исчезнуть.
        2) Следующая свеча должна закрыться в сторону сделки и не задеть стоп — тогда вход по её закрытию. Так отсекается много ложных пробоев:
        на истории вход с подтверждением давал 40–45% сделок в плюсе против 27% без него. Не подтвердился — сигнал снимается и попадает в список ниже.</span></div>`;
    const stage = (f) => (f.wait
      ? `<span class="badge">шаг 2</span> ждёт подтверждения: свеча должна закрыться ${f.dir === 'long' ? 'выше' : 'ниже'} ${fmtPrice(f.entry)}`
      : '<span class="badge">шаг 1</span> свеча с сигналом ещё формируется');
    const cur = !list.length ? '<div class="empty">Сейчас таких сигналов нет.</div>'
      : `<table class="trades pend"><thead><tr><th class="l">Монета</th><th class="l">Сигнал</th><th>Оц.</th><th>Цена сейчас</th><th>Стоп</th><th class="l">Тейки</th><th class="l">Что ждём</th><th>Решится</th></tr></thead><tbody>
      ${list.map((f) => `<tr data-id="${f.id}" class="${selected?.id === f.id ? 'sel' : ''}">
        <td class="l">${coinCell(f)}</td><td class="l">${sigCell(f)}</td><td>${f.score ?? '—'}</td>
        <td>${fmtPrice(markOf(f.s) ?? f.entry)}</td><td class="down">${fmtPct(dist(f, f.stop), 1)}</td>
        <td class="l tps">${tpsCell(f)}</td><td class="l muted">${stage(f)}</td><td class="muted">в ${at(f.closesAt)}</td></tr>`).join('')}</tbody></table>`;
    const old = !gone.length ? '' : `<h4>Сняты за сутки (${gone.length})</h4>
      <table class="trades"><thead><tr><th class="l">Монета</th><th class="l">Сигнал</th><th>Цена тогда</th><th class="l">Что стало</th><th>Был виден</th></tr></thead><tbody>
      ${gone.map((f) => `<tr data-id="${f.id}" data-drop="1" class="${selected?.id === f.id ? 'sel' : ''}">
        <td class="l">${coinCell(f)}</td><td class="l">${sigCell(f)}</td><td>${fmtPrice(f.entry)}</td>
        <td class="l ${f.why === 'confirmed' ? 'up' : ''}">${DROP[f.why]?.[0] || ''} ${DROP[f.why]?.[1] || f.why}</td>
        <td class="muted">${at(f.seenAt)}–${at(f.droppedAt)}</td></tr>`).join('')}</tbody></table>`;
    return head + cur + old;
  }

  // Что видит детектор: все формации последних проверок и почему каждая не стала сделкой.
  function verdict(r, p) {
    const t = {
      trade: ['up', '✅ открыта сделка'], pending: ['up', '⏳ прошёл все фильтры — ждёт закрытия свечи'],
      wait: ['up', '⏳ прошёл все фильтры — ждёт подтверждения следующей свечой'],
      volume: ['', `объём свечи ×${r.vr} к среднему — меньше ×${r.minVr}: движение без участия крупных денег`],
      climax: ['', `объём свечи ×${r.vr} — больше ×${r.maxVr}: похоже на кульминацию движения, а не на его начало`],
      weak: ['', `уровень всего с ${r.touches} касан. — нужно от ${r.minTouches}`],
      ext: ['', `цена уже ушла от средней на ${r.ext} ATR — больше ${r.maxExtAtr}: вход вдогонку`],
      late: ['up', '✅ прошёл все фильтры (свеча закрылась до запуска радара — сделку не открывали, вход был бы поздним)'],
      second: ['', 'прошёл, но по монете выбран сигнал с большей оценкой'],
      type: ['muted', 'тип выключен в настройках'],
      risk: ['', r.riskPct > p.maxStopPct
        ? `стоп ${r.riskPct}% — больше лимита ${p.maxStopPct}% (стоп за структурой слишком далеко)`
        : `стоп ${r.riskAtr} ATR (${r.riskPct}%) — дальше лимита ${p.maxRiskAtr} ATR`],
      wall: ['', `сильный уровень ${r.wall != null ? fmtPrice(r.wall) : ''} всего в ${r.wallPct}% — ближе ${p.minRR} стопов, цене некуда идти`],
      target: ['', `первый тейк ${r.tp1Pct}% — меньше ${p.minTargetPct}%, не окупит комиссию и риск`],
      score: ['', `оценка ${r.score} — ниже ${p.minScore}`],
    }[r.reason] || ['', r.reason];
    return t;
  }
  const REASON_SHORT = { trade: 'сделка', pending: 'ждёт закрытия', wait: 'ждёт подтверждения', volume: 'слабый объём', late: 'прошёл фильтры', second: 'второй сигнал по монете', risk: 'стоп слишком далеко', wall: 'сильный уровень вплотную', target: 'тейк меньше минимума', score: 'низкая оценка', type: 'тип выключен' };
  function seenView() {
    const hm = (t) => new Date(t).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
    const intro = `<p class="muted">Здесь всё, что детектор нашёл на последних проверках, и почему каждая формация не стала сделкой.
      Фильтры подобраны по проверке на истории: без них сделок в разы больше, но в сумме они в минусе. Поменять фильтры — «Настройки», проверить, что выйдет, — «Проверка на истории».</p>`;
    const list = checks.filter((c) => !ui.tf || c.tf === ui.tf)
      .sort((a, b) => (a.tf === b.tf ? (a.kind === 'forming' ? -1 : 1) : TF_MS_ORDER.indexOf(b.tf) - TF_MS_ORDER.indexOf(a.tf)));
    if (!list.length) return intro + '<div class="empty">Детектор ещё не проверял монеты: после запуска радара 1–2 минуты грузится история свечей.</div>';
    return intro + list.map((c) => {
      const p = c.params;
      const rows = c.rows.filter((r) => (!ui.type || r.type === ui.type) && (!ui.dir || r.dir === ui.dir) && (!ui.q || baseOf(r.sym).includes(ui.q.toUpperCase())));
      const rank = (r) => (PASSED.has(r.reason) ? 0 : r.reason === 'second' ? 1 : r.reason === 'type' ? 3 : 2);
      rows.sort((a, b) => rank(a) - rank(b) || (b.score ?? -1) - (a.score ?? -1));
      const cnt = {};
      for (const r of c.rows) cnt[r.reason] = (cnt[r.reason] || 0) + 1;
      const passed = c.rows.filter((r) => PASSED.has(r.reason)).length;
      const title = c.kind === 'forming'
        ? `Формирующаяся свеча ${TF_LABEL[c.tf]} (закроется в ${hm(c.candleT + TF_MS_OF[c.tf])}) · проверка в ${hm(c.at)}, повторяется каждые 5 минут`
        : `Закрытие свечи ${TF_LABEL[c.tf]} в ${hm(c.candleT + TF_MS_OF[c.tf])}${c.dry ? ' · разбор после запуска радара' : ''}`;
      const skip = [c.skip.busy && `уже в сделке ${c.skip.busy}`, c.skip.cool && `сделка на этой свече уже закрылась ${c.skip.cool}`, c.skip.nodata && `нет свежих свечей ${c.skip.nodata}`].filter(Boolean).join(' · ');
      return `<div class="seen-block"><div class="pend-head"><b>${title}</b>
        <span class="muted">Монет в работе ${c.coins} из ${c.allCoins} (объём за сутки от ${(p.minVol24 / 1e6).toFixed(0)}M$) · проверено ${c.checked}${skip ? ' · ' + skip : ''} ·
          формаций найдено <b>${c.rows.length}</b> → прошли все фильтры <b class="${passed ? 'up' : ''}">${passed}</b></span>
        <div class="chips">${Object.entries(cnt).sort((a, b) => b[1] - a[1]).map(([k, n]) => `<span class="chip ${PASSED.has(k) ? 'up' : ''}">${REASON_SHORT[k] || k}: ${n}</span>`).join('')}</div></div>
        ${!rows.length ? '<div class="empty">Ни одной формации на этой свече.</div>' : `<table class="trades seen"><thead><tr><th class="l">Монета</th><th class="l">Сигнал</th><th>Цена</th><th>Оц.</th><th>Стоп</th><th>TP1</th><th class="l">Почему не сделка</th></tr></thead><tbody>
        ${rows.map((r) => {
          const [cls, txt] = verdict(r, p), t = state.types[r.type] || { icon: '', name: r.type };
          return `<tr class="${r.reason === 'type' ? 'off' : ''}"><td class="l"><b class="coin" data-open="${r.sym}" title="Открыть в «Монетах»">${baseOf(r.sym)}</b></td>
            <td class="l"><span class="badge ${r.dir}">${r.dir === 'long' ? 'Лонг' : 'Шорт'}</span> <span class="tname" title="${(r.desc || '').replace(/"/g, '&quot;')}">${t.icon} ${t.name}</span></td>
            <td>${fmtPrice(r.price)}</td><td>${r.score ?? '—'}</td><td class="down">${r.riskPct != null ? r.riskPct + '%' : '—'}</td><td class="up">${r.tp1Pct != null ? '+' + r.tp1Pct + '%' : '—'}</td>
            <td class="l ${cls}">${txt}</td></tr>`;
        }).join('')}</tbody></table>`}</div>`;
    }).join('');
  }

  const lev2 = (f) => `<span class="badge ${f.dir}">${f.dir === 'long' ? 'Лонг' : 'Шорт'} ${pos().lev}×</span>`;
  const tpsl = (f, sl) => `${tpsCell(f)}<span class="sl" title="${f.stopWhy}">SL ${fmtPrice(sl)} ${fmtPct(dist(f, sl), 1)}${sl !== f.stop ? ' (перенесён)' : ''}</span>`;
  // Администратор может удалить сделку из журнала: крестик у названия монеты (таблица широкая — в конце строки его не видно).
  const delBtn = (f) => (isAdmin() ? `<button class="row-del" data-del="${f.id}" title="Удалить сделку из журнала">✕</button>` : '');
  const sigShort = (f) => { const t = state.types[f.type] || { icon: '', name: f.type }; return `<span class="tname">${t.icon} ${t.name}</span><small class="muted"> · ${f.score ?? '—'}</small>`; };

  // Открытые позиции — как на бирже: размер, вход, маркировка, ликвидация, PnL и ROE, зафиксировано, TP/SL.
  function openTable(list) {
    if (!list.length) return `<div class="empty">Открытых сделок нет. Сделка открывается по закрытию свечи, если сигнал удержался${pending.length ? ` — сейчас ${pending.length} ждут подтверждения (вкладка «Ждут подтверждения»)` : ''}.
      Сделок немного специально: в среднем 1–2 в день на 4ч. Что детектор нашёл и почему не открыл — вкладка «Что видит детектор».</div>`;
    const { margin, lev } = pos(), notional = margin * lev;
    return `<table class="trades pos"><thead><tr><th class="l">Контракт</th><th>Размер</th><th>Цена входа<br><small>маркировки</small></th><th>Ликвидация ≈</th>
      <th title="Нереализованный PnL открытой части позиции и ROE — доход на маржу (зафиксированное тейками включено в ROE). Комиссия не учтена.">PnL (ROE)</th><th title="Зафиксировано частичными тейками">Реализ.</th><th class="l">TP / SL</th><th class="l">Сигнал</th><th>Открыта</th></tr></thead><tbody>
      ${list.map((f) => {
        const p = markOf(f.s);
        const tot = p ? openPct(f, p) : null, lock = lockedPct(f);
        const unreal = tot == null ? null : ((tot - lock) / 100) * notional, real = (lock / 100) * notional;
        const roe = tot == null ? null : tot * lev;
        const liq = liqPrice(f, lev), risky = f.dir === 'long' ? liq >= f.sl : liq <= f.sl;
        const cls = unreal > 0 ? 'up' : unreal < 0 ? 'down' : '';
        return `<tr data-id="${f.id}" class="${selected?.id === f.id ? 'sel' : ''}">
          <td class="l">${delBtn(f)}${coinCell(f)}<br>${lev2(f)}</td>
          <td title="${f.stage ? `Осталось ${f.tps.length - f.stage} из ${f.tps.length} частей — остальное закрыто тейками` : 'Вся позиция'}">${((notional / f.entry) * left(f)).toPrecision(4)} ${baseOf(f.s)}<br><small class="muted">${(notional * left(f)).toFixed(0)}$${f.stage ? ` из ${notional.toFixed(0)}$` : ''}</small></td>
          <td>${fmtPrice(f.entry)}<br><small class="muted">${p ? fmtPrice(p) : '—'}</small></td>
          <td class="${risky ? 'warn' : 'muted'}" title="${risky ? `При плече ${lev}× ликвидация наступит раньше стопа. Для этого стопа плечо не выше ${maxLev(f)}×` : 'Примерно, изолированная маржа'}">${fmtPrice(liq)}${risky ? ' ⚠' : ''}</td>
          <td class="${cls}"><b>${unreal == null ? '—' : usd(unreal)}</b><br><small>${roe == null ? '' : fmtPct(roe)}</small></td>
          <td class="${real > 0 ? 'up' : 'muted'}">${f.stage ? usd(real) : '—'}</td>
          <td class="l tps">${tpsl(f, f.sl)}</td>
          <td class="l">${sigShort(f)}</td>
          <td class="muted" title="${fmtTime(f.tc)}">${ago(f.tc)}</td></tr>`;
      }).join('')}</tbody></table>`;
  }

  function closedTable(list, empty) {
    if (!list.length) return `<div class="empty">${empty}</div>`;
    const { margin, lev } = pos(), notional = margin * lev;
    return `<table class="trades pos"><thead><tr><th class="l">Контракт</th><th>Цена входа<br><small>выхода</small></th>
      <th title="Закрытый PnL при выбранной марже и плече, комиссия учтена; ROE — доход на маржу">Закрытый PnL<br><small>ROE</small></th><th title="Изменение цены в пользу сделки, комиссия учтена">Итог</th>
      <th class="l">Чем закончилась</th><th class="l">TP / SL</th><th class="l">Сигнал</th><th>Открыта → закрыта</th></tr></thead><tbody>
      ${list.map((f) => {
        const pnl = (f.result / 100) * notional, cls = f.result > 0 ? 'up' : 'down';
        return `<tr data-id="${f.id}" class="${selected?.id === f.id ? 'sel' : ''}">
          <td class="l">${delBtn(f)}${coinCell(f)}<br>${lev2(f)}</td>
          <td>${fmtPrice(f.entry)}<br><small class="muted">${f.exit != null ? fmtPrice(f.exit) : '—'}</small></td>
          <td class="${cls}"><b>${usd(pnl)}</b><br><small>${fmtPct(f.result * lev)}</small></td>
          <td class="${cls}">${fmtPct(f.result)}</td>
          <td class="l"><span class="badge ${sigStatus(f).c}">${sigStatus(f).t}</span></td>
          <td class="l tps">${tpsl(f, f.stop)}</td>
          <td class="l">${sigShort(f)}</td>
          <td class="muted">${fmtTime(f.tc)} →<br>${fmtTime(f.closedAt)}</td></tr>`;
      }).join('')}</tbody></table>`;
  }

  function tfsTable(st) {
    const tfs = ['5m', '15m', '1h', '4h', '1d'].filter((t) => st.tfs?.[t]?.n);
    if (!tfs.length) return '';
    return typesTable(st, tfs.map((t) => [`Таймфрейм ${TF_LABEL[t]}`, st.tfs[t]]), 'Таймфрейм');
  }
  function typesTable(st, rows = null, first = 'Сигнал') {
    const row = (name, s) => {
      const wr = s.closed ? (s.plus / s.closed) * 100 : null;
      const net = s.profit + s.loss;
      const pf = s.loss ? s.profit / -s.loss : null;
      return `<tr><td class="l">${name}</td><td>${s.closed}</td><td class="up">${s.plus}</td><td class="down">${s.minus}</td>
        <td>${wr == null ? '—' : wr.toFixed(0) + '%'}</td><td class="up">${s.closed ? fmtPct(s.profit, 1) : '—'}</td><td class="down">${s.closed ? fmtPct(s.loss, 1) : '—'}</td>
        <td class="${net > 0 ? 'up' : net < 0 ? 'down' : ''}"><b>${s.closed ? fmtPct(net, 1) : '—'}</b></td>
        <td>${pf == null ? '—' : pf.toFixed(2)}</td><td>${s.tp1}</td><td class="muted">${s.active || ''}</td></tr>`;
    };
    const list = rows || Object.keys(state.types).filter((t) => st.types[t]?.n).map((t) => [`${state.types[t].icon} ${state.types[t].name}`, st.types[t]]);
    return `<table class="stats"><thead><tr><th class="l">${first}</th><th title="Закрыто сделок">Сделок</th><th>+</th><th>−</th><th>Винрейт</th><th>Профит</th><th>Убыток</th><th>Итого</th><th title="Профит-фактор: профит / убыток">PF</th><th title="Сколько сделок взяли хотя бы TP1">TP1</th><th title="Открыто сейчас">Откр.</th></tr></thead>
      <tbody>${list.map(([name, x]) => row(name, x)).join('')}
      <tr class="total">${row('Всего', st.all).slice(4)}</tbody></table>`;
  }

  // ---------- Проверка на истории ----------
  function btView() {
    const b = bt || { status: 'none' };
    const running = b.status === 'running';
    const head = `<div class="bt-head">
      <p>Это <b>не</b> сделки журнала. Кнопка скачивает с Binance историю по самым ликвидным монетам (4ч — около 16 месяцев, 1ч — полгода, 15м — 3 месяца, 5м — месяц;
        в режиме «вход сразу» ещё и младшие свечи, чтобы видеть, что было внутри свечи)
        и прогоняет по ней текущие правила из «Настроек»: уровни — только по свечам до сигнала, одна сделка на монету,
        если стоп и тейк задеты одной свечой — засчитывается стоп. Поэтому результат за месяцы появляется за 1–2 минуты.</p>
      <div class="bt-run"><label>Монет <input type="number" data-role="bt-coins" min="5" max="100" value="${prefs.btCoins || 40}"></label>
        <button class="btn" data-act="bt-run" ${running || !isAdmin() ? 'disabled' : ''} ${isAdmin() ? '' : 'title="Проверку запускает администратор: она надолго занимает лимит запросов к Binance"'}>${running ? 'Идёт проверка…' : 'Запустить проверку'}</button>
        ${isAdmin() ? '' : '<span class="muted">Запускает администратор — результат последней проверки виден всем.</span>'}
        ${running ? `<div class="bar"><i style="width:${(b.done / (b.total || 1)) * 100}%"></i></div><span class="muted">${b.done} / ${b.total} монет</span>` : ''}
        ${b.status === 'error' ? `<span class="down">Ошибка: ${b.error}</span>` : ''}</div></div>`;
    if (b.status !== 'done' || !b.stats) return head + (running ? '' : '<div class="empty">Проверка ещё не запускалась.</div>');
    const p = b.params;
    return head + `<div class="bt-meta muted">Проверено ${b.coins} монет · свечи ${p.tfs.map((t) => TF_LABEL[t]).join(', ')} с ${fmtTime(b.from)} по ${fmtTime(b.to)} ·
        вход ${p.entry === 'instant' ? 'сразу (внутрь свечи смотрим по 1ч свечам, вживую — каждые 5 минут)' : p.confirm ? 'после подтверждения следующей свечой' : 'по закрытию свечи'} ·
        ${p.minVr ? `объём от ×${p.minVr}${p.maxVr ? ` до ×${p.maxVr}` : ''} · ` : ''}${p.minTouches ? `уровень от ${p.minTouches} касан. · ` : ''}${p.maxExtAtr ? `от средней до ${p.maxExtAtr} ATR · ` : ''}оценка от ${p.minScore} · первый тейк от ${p.minTargetPct}% и ${p.minRR}R${p.closeAtStrong ? ' · вся позиция закрывается на первом сильном уровне' : ''} · ${MGMT[p.mgmt]} · комиссия ${p.fee}% · проверка от ${fmtTime(b.finished)}</div>
      ${summaryBoxes(b.stats.all)}
      ${tfsTable(b.stats)}
      ${typesTable(b.stats)}
      <h4>Сделки проверки, новые сверху${b.count > 800 ? ` (последние 800 из ${b.count})` : ''}${b.stats.all.active ? ` · ещё ${b.stats.all.active} не закрылись к концу истории` : ''}</h4>
      ${closedTable((btFull?.trades || []).filter((f) => f.status === 'closed'), 'Загрузка…')}`;
  }
  async function loadBt(full = false) {
    bt = await get('/api/backtest').catch(() => null);
    if (full && bt?.status === 'done' && (!btFull || btFull.finished !== bt.finished)) btFull = await get('/api/backtest?full=1').catch(() => null);
    if (ui.tab === 'bt') renderBody();
  }
  $('body').addEventListener('click', async (e) => {
    if (e.target.closest('[data-act="bt-run"]')) {
      const n = +$('body').querySelector('[data-role="bt-coins"]').value || 40;
      prefs.btCoins = n;
      savePrefs();
      bt = await post('/api/backtest', { coins: n }).catch((err) => ({ status: 'error', error: err.message }));
      renderBody();
      return;
    }
    const coin = e.target.closest('[data-open]');
    if (coin) { openCoin(coin.dataset.open); return; }
    const del = e.target.closest('[data-del]');
    if (del) { delTrade(open.concat(closed).find((x) => x.id === del.dataset.del)); return; }
    const tr = e.target.closest('tr[data-id]');
    if (!tr) return;
    const pool = ui.tab === 'bt' ? btFull?.trades || [] : open.concat(closed, pending, dropped);
    const f = pool.find((x) => x.id === tr.dataset.id);
    if (f) select(f);
  });
  on('backtest', (b) => {
    bt = b;
    if (!visible || ui.tab !== 'bt') return;
    if (b.status === 'done') loadBt(true); else renderBody();
  });

  function renderBody() {
    const el = $('body');
    const keep = el.scrollTop;
    if (ui.tab === 'open') el.innerHTML = openTable(open.filter(pass));
    else if (ui.tab === 'wait') el.innerHTML = waitView(pending.filter(pass), dropped.filter(pass));
    else if (ui.tab === 'seen') el.innerHTML = seenView();
    else if (ui.tab === 'plus') el.innerHTML = closedTable(closed.filter((f) => f.result > 0 && pass(f)), 'За выбранный период профитных сделок нет. Сделка попадает сюда, как только закрылась в плюс (взяты тейки).');
    else if (ui.tab === 'minus') el.innerHTML = closedTable(closed.filter((f) => !(f.result > 0) && pass(f)), 'За выбранный период убыточных сделок нет. Сделка попадает сюда сразу, как только её выбило по стопу.');
    else if (ui.tab === 'types') el.innerHTML = stats ? `<p class="muted">Живые сделки: закрытые за выбранный период и открытые сейчас.</p>${tfsTable(stats)}${typesTable(stats)}` : '';
    else el.innerHTML = btView();
    el.scrollTop = keep;
  }

  // ---------- Загрузка ----------
  async function loadOpen() {
    let pst;
    [open, pst, checks] = await Promise.all([get('/api/formations?status=open&limit=1000').catch(() => []), get('/api/pending').catch(() => null), get('/api/checks').catch(() => [])]);
    pending = pst?.list || [];
    dropped = pst?.dropped || [];
    renderHead();
    if (ui.tab === 'open' || ui.tab === 'wait' || ui.tab === 'seen') renderBody();
  }
  async function loadClosed() {
    closed = await get(`/api/formations?status=closed&period=${ui.period}&limit=1000`).catch(() => []);
    renderHead();
    if (ui.tab === 'plus' || ui.tab === 'minus') renderBody();
  }
  async function loadStats() {
    stats = await get('/api/stats?period=' + ui.period).catch(() => null);
    renderSummary();
    if (ui.tab === 'types') renderBody();
  }

  // ---------- Карточка и график сделки ----------
  async function select(f) {
    selected = f;
    renderBody();
    if (!chart) chart = new PriceChart($('f-chart'), { limit: 1000, overlays: { levels: true, lines: false, forms: false, mtf: false, dens: false } });
    $('f-title').innerHTML = `<span class="coin" data-open="${f.s}">${baseOf(f.s)} <small>${TF_LABEL[f.tf]} · открыть в «Монетах» →</small></span>`;
    renderCard(f);
    if (chart.sym !== f.s || chart.tf !== f.tf) await chart.load(f.s, f.tf);
    if (selected === f) chart.showTrade(f);
  }

  /** Вход по шагам простыми словами: уровень → сигнал → подтверждение → стоп → цели. */
  function howEntry(f) {
    if (f.manual) {
      // Фраза целиком через tf: в ней логин и способ сопровождения, по кусочкам она бы не перевелась.
      return `<p>${tf('Эту сделку открыл администратор вручную{0} — вход, стоп и тейки его, а не сигнала радара. Радар только ведёт её: отмечает тейки, переносит стоп ({1}) и считает итог. По времени она не закрывается.',
        f.by ? ` (${escHtml(f.by)})` : '', t(MGMT[f.mgmt] || ''))}</p>
        ${f.desc ? `<p class="manual-note">${escHtml(f.desc)}</p>` : ''}`;
    }
    const long = f.dir === 'long', hm = (t) => new Date(t).toLocaleString(locale(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    const q = f.q || {};
    const steps = [];
    if (f.level != null) {
      steps.push(`<b>Уровень ${fmtPrice(f.level)}</b> — разворотов цены от него до сигнала: ${q.touches || 2}${q.htf ? `, он совпадает с уровнем старшего ТФ ${TF_LABEL[q.htf] || q.htf}` : ''}.
        На графике он выделен жёлтым, точки на нём — те самые развороты.`);
    }
    // Описание — отдельным элементом: у старых записей журнала оно может не переводиться, а подпись шага переведётся всё равно.
    steps.push(`<b>Сигнал</b> — свеча ${TF_LABEL[f.tf]} от ${hm(f.t)}: <span>${(f.desc || '').replace(/ Тренд: .*$/, '')}</span>`); // тренд — отдельным шагом ниже
    if (f.confirmT) steps.push(`<b>Подтверждение</b> — следующая свеча закрылась ${long ? 'выше' : 'ниже'} цены сигнала (${fmtPrice(f.sigEntry)} → ${fmtPrice(f.entry)}) и не задела стоп. Вход по её закрытию.`);
    else if (f.wait) steps.push(`<b>Подтверждение</b> — ждём: следующая свеча должна закрыться ${long ? 'выше' : 'ниже'} ${fmtPrice(f.entry)} и не задеть стоп ${fmtPrice(f.stop)}.`);
    else if (!f.pending && !f.dropped && !f.early) steps.push('<b>Подтверждение</b> — не требовалось: сделка открыта по старым правилам, сразу по закрытию сигнальной свечи.');
    steps.push(`<b>Стоп ${fmtPrice(f.stop)}</b> — ${f.stopWhy}. Если цена дойдёт сюда, идея сигнала не сработала.`);
    steps.push(`<b>${f.tps.length > 1 ? 'Цели' : 'Цель'}</b> — ${f.tps.map((p, i) => `TP${i + 1} ${fmtPrice(p)} (${f.tpWhy?.[i] || ''})`).join('; ')}.`);
    const tr = { up: 'восходящий', down: 'нисходящий', flat: 'боковик' };
    steps.push(`<b>Тренд</b> — на ${TF_LABEL[f.tf]}: ${tr[q.trend || f.trend] || '—'}, на старшем ТФ: ${tr[q.htfTrend] || '—'}; объём свечи сигнала ×${q.vr ?? f.vr} к среднему.`);
    return `<ol class="how">${steps.map((x) => `<li>${x}</li>`).join('')}</ol>`;
  }

  function renderCard(f) {
    const t = state.types[f.type] || { icon: '', name: f.type };
    const st = sigStatus(f);
    const n = f.tps.length;
    const part = n === 1 ? 'вся позиция' : `1/${n} позиции`;
    const when = f.dropped
      ? `<span class="badge">сигнал снят</span> ${DROP[f.why]?.[1] || ''}; был виден ${new Date(f.seenAt).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })}–${new Date(f.droppedAt).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })}`
      : f.pending
      ? `<span class="badge">ждёт закрытия свечи</span> сигнал найден ${new Date(f.seenAt).toLocaleString(locale())} на ещё не закрытой свече; сделка откроется по её закрытию в ${new Date(f.closesAt).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })}, если сигнал удержится`
      : f.hist
        ? `<span class="badge">проверка на истории</span> не из журнала: найдена при прогоне правил по прошлым свечам${f.early ? ', вход сразу — до закрытия свечи' : ''}`
        : `<span class="badge live">живая</span> <span>записана в журнал ${new Date(f.found).toLocaleString(locale())} — до того, как стал известен результат.</span>${f.early ? ' <span>Вход сразу, не дожидаясь закрытия свечи.</span>' : f.seenAt ? ` <span>Сигнал был виден заранее, с ${new Date(f.seenAt).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })}.</span>` : ''}`; // хвост — отдельной фразой, чтобы перевод находился и без него
    const evs = f.pending || f.dropped ? [`<li><span class="muted">${fmtTime(f.seenAt)}</span> ⏳ Сигнал на формирующейся свече</li>`] : [`<li><span class="muted">${fmtTime(f.manual ? f.found : f.tc)}</span> 📝 Вход ${fmtPrice(f.entry)}</li>`]
      .concat(f.events.map((e) => {
        const [ic, txt] = EV[e.k] || ['•', e.k];
        const d = dist(f, e.p);
        return `<li><span class="muted">${fmtTime(e.t)}</span> ${ic} ${txt} ${fmtPrice(e.p)} <span class="${d > 0 ? 'up' : d < 0 ? 'down' : ''}">(${fmtPct(d)})</span></li>`;
      }));
    if (f.status === 'active' && !f.pending && !f.dropped) {
      const p = state.metrics.get(f.s)?.p;
      evs.push(`<li class="muted">… в работе${p ? `, цена ${fmtPrice(p)}, сейчас ${fmtPct(openPct(f, p))}` : ''}, стоп ${fmtPrice(f.sl)}</li>`);
    }
    $('f-desc').innerHTML = `
      <div class="card-head"><b>${t.icon} ${t.name}</b> ${f.dir === 'long' ? '<span class="badge long">Лонг</span>' : '<span class="badge short">Шорт</span>'}
        ${f.pending || f.dropped ? '' : `<span class="badge ${st.c}">${st.t}</span>`}
        ${f.status === 'closed' ? `<b class="${f.result > 0 ? 'up' : 'down'}">${fmtPct(f.result)}</b> <span class="muted">(${f.resultR > 0 ? '+' : ''}${f.resultR}R, комиссия учтена)</span>` : ''}
        <span class="muted when">${when}</span>
        ${isAdmin() && !f.pending && !f.dropped && !f.hist ? `<span class="card-adm">${f.status === 'active' ? '<button class="btn ghost small" data-fact="close" title="Закрыть остаток позиции по текущей цене">Закрыть по рынку</button>' : ''}<button class="btn ghost small danger" data-fact="delete">Удалить</button></span>` : ''}</div>
      <div class="plan">
        <div><span class="k">Вход</span> <b>${fmtPrice(f.entry)}</b> <span class="muted">${f.manual ? 'указан вручную' : f.dropped ? 'цена в момент сигнала; сделка не открывалась' : f.wait ? `цена закрытия сигнальной свечи; вход — по закрытию следующей, если она закроется ${f.dir === 'long' ? 'выше' : 'ниже'}` : f.pending ? 'цена сейчас; вход будет по цене закрытия свечи' : f.early ? 'сразу, по цене в момент сигнала' : f.confirmT ? 'по закрытию свечи, подтвердившей сигнал' : 'по закрытию сигнальной свечи'}</span></div>
        <div><span class="k down">Стоп</span> <b>${fmtPrice(f.stop)}</b> <span class="down">${fmtPct(dist(f, f.stop))}</span> <span class="muted">— ${f.stopWhy}</span></div>
        ${f.tps.map((p, i) => `<div><span class="k up">TP${i + 1}</span> <b>${fmtPrice(p)}</b> <span class="up">${fmtPct(dist(f, p))}</span> <span class="muted">— ${f.tpWhy[i]}, ${part}</span>${f.stage > i ? ' ✅' : ''}</div>`).join('')}
      </div>
      <div class="cols"><div><b>Ход сделки</b><ul class="timeline">${evs.join('')}</ul></div>
        <div><b>Как радар вошёл в сделку</b>${howEntry(f)}
          ${f.score != null ? `<p><b>Оценка ${f.score}/100:</b> <span class="muted">${scoreWhy(f).join(' · ')}</span></p>` : ''}
          <p class="muted">Риск ${Math.abs(dist(f, f.stop)).toFixed(2)}% · до последнего тейка ${f.rr}R · ${MGMT[f.mgmt] || ''} · комиссия ${f.fee}%</p>
          <p class="muted">При марже ${pos().margin}$ и плече ${pos().lev}×: стоп — ${usd((dist(f, f.stop) / 100) * pos().margin * pos().lev)} (${fmtPct(dist(f, f.stop) * pos().lev)} маржи),
            ${f.tps.length === 1 ? 'тейк' : 'все тейки'} — ${usd(((f.tps.reduce((a, p) => a + dist(f, p), 0) / f.tps.length) / 100) * pos().margin * pos().lev)}.
            Ликвидация ≈ ${fmtPrice(liqPrice(f, pos().lev))}; чтобы стоп сработал раньше ликвидации, плечо не выше <b>${maxLev(f)}×</b>.</p></div></div>`;
  }
  $('f-title').addEventListener('click', (e) => { const o = e.target.closest('[data-open]'); if (o) openCoin(o.dataset.open); });
  $('f-desc').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-fact]');
    if (!b || !selected) return;
    if (b.dataset.fact === 'delete') return delTrade(selected);
    if (!confirm(tf('Закрыть сделку {0} по текущей цене? Остаток позиции закроется по рынку, итог запишется в журнал.', baseOf(selected.s)))) return;
    try { await post('/api/formations/close', { id: selected.id }); } catch (err) { alert(err.message); }
  });

  // ---------- Администратор: удалить сделку, открыть свою ----------
  async function delTrade(f) {
    if (!f) return;
    if (!confirm(tf('Удалить сделку {0} ({1}) из журнала? Она пропадёт из списков и статистики. Копия останется в файле data/trades-deleted.json.', baseOf(f.s), state.types[f.type]?.name || f.type))) return;
    try { await post('/api/formations/delete', { id: f.id }); dropLocal(f.id); } catch (err) { alert(err.message); }
  }
  function dropLocal(id) {
    open = open.filter((x) => x.id !== id);
    closed = closed.filter((x) => x.id !== id);
    if (selected?.id === id) { selected = null; $('f-desc').innerHTML = ''; chart?.clearTrade?.(); }
    if (!visible) return;
    renderHead();
    if (LISTS.has(ui.tab)) renderBody();
    clearTimeout(loadStats.t);
    loadStats.t = setTimeout(loadStats, 500);
  }
  on('fremove', (d) => dropLocal(d.id));

  function manualForm() {
    const back = document.createElement('div');
    back.className = 'modal-back';
    const sym0 = selected?.s || state.current || 'BTCUSDT';
    back.innerHTML = `<div class="modal mt-modal" role="dialog" aria-label="Своя сделка">
      <div class="modal-head"><b>Своя сделка</b><button class="icon-btn" data-x title="Закрыть">✕</button></div>
      <form class="mt-form">
        <label>Монета <input name="sym" value="${escHtml(baseOf(sym0))}" required autocomplete="off" translate="no"></label>
        <label>ТФ графика <select name="tf">${['5m', '15m', '1h', '4h', '1d'].map((x) => `<option value="${x}" ${x === '1h' ? 'selected' : ''}>${TF_LABEL[x]}</option>`).join('')}</select></label>
        <div class="seg mt-dir"><button type="button" data-dir="long" class="on">Лонг</button><button type="button" data-dir="short">Шорт</button></div>
        <label>Цена входа <input name="entry" type="number" step="any" min="0" placeholder="пусто — по текущей цене"></label>
        <label>Стоп <input name="sl" type="number" step="any" min="0" required></label>
        <div class="mt-tps">${[1, 2, 3, 4, 5].map((i) => `<label>TP${i} <input name="tp${i}" type="number" step="any" min="0" ${i === 1 ? 'required' : ''} placeholder="${i === 1 ? '' : 'необязательно'}"></label>`).join('')}</div>
        <label>После тейков <select name="mgmt">${Object.entries(MGMT).map(([k, v]) => `<option value="${k}" ${k === 'tp2' ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
        <label class="wide">Комментарий <textarea name="note" maxlength="500" rows="2" placeholder="почему входите — увидят все, кто получает сделки"></textarea></label>
        <p class="muted wide" data-role="mt-price"></p>
        <p class="down wide" data-role="mt-err"></p>
      </form>
      <div class="modal-foot"><span class="muted">Сделка сразу появится в «Открытых» и уйдёт в Telegram тем, кто получает сделки. Радар не торгует — это запись в журнал.</span>
        <button class="btn ghost" data-x>Отмена</button><button class="btn" data-go>Открыть сделку</button></div></div>`;
    document.body.append(back);
    const form = back.querySelector('form');
    let dir = 'long';
    const close = () => back.remove();
    const symOf = () => { const v = form.sym.value.trim().toUpperCase(); return state.metrics.has(v) ? v : v + 'USDT'; };
    const showPrice = () => {
      const p = markOf(symOf());
      back.querySelector('[data-role="mt-price"]').textContent = p ? tf('Цена сейчас: {0}', fmtPrice(p)) : t('Монета не найдена на Binance Futures.');
    };
    showPrice();
    form.sym.addEventListener('input', showPrice);
    back.addEventListener('click', async (e) => {
      if (e.target === back || e.target.closest('[data-x]')) return close();
      const d = e.target.closest('[data-dir]');
      if (d) { dir = d.dataset.dir; back.querySelectorAll('[data-dir]').forEach((x) => x.classList.toggle('on', x === d)); return; }
      if (!e.target.closest('[data-go]')) return;
      const err = back.querySelector('[data-role="mt-err"]');
      const tps = [1, 2, 3, 4, 5].map((i) => +form['tp' + i].value).filter((v) => v > 0);
      try {
        const f = await post('/api/formations/manual', { sym: symOf(), tf: form.tf.value, dir, entry: +form.entry.value || null, sl: +form.sl.value, tps, mgmt: form.mgmt.value, note: form.note.value });
        close();
        ui.tab = 'open';
        remember();
        if (!open.some((x) => x.id === f.id)) open.unshift(f);
        renderHead();
        renderBody();
        select(f);
      } catch (x) { err.textContent = x.message; }
    });
  }

  // ---------- Живые обновления ----------
  on('formation', (f) => {
    open.unshift(f);
    if (!visible) return;
    renderHead();
    if (ui.tab === 'open') renderBody();
    loadStats();
  });
  on('fupdate', (f) => {
    const i = open.findIndex((x) => x.id === f.id);
    if (f.status === 'closed') {
      if (i >= 0) open.splice(i, 1); // стоп или все тейки — сделка уходит из открытых в закрытые
      if (!closed.some((x) => x.id === f.id)) closed.unshift(f);
    } else if (i >= 0) open[i] = f;
    if (selected?.id === f.id) { selected = f; if (visible) { renderCard(f); chart?.showTrade(f); } }
    if (!visible) return;
    renderHead();
    if (LISTS.has(ui.tab)) renderBody();
    clearTimeout(loadStats.t);
    loadStats.t = setTimeout(loadStats, 1000);
  });
  on('pending', (st) => {
    pending = st.list || [];
    dropped = st.dropped || [];
    if (selected?.pending && !pending.some((x) => x.id === selected.id)) selected = open.find((x) => x.s === selected.s) || selected;
    if (!visible) return;
    renderHead();
    if (ui.tab === 'wait' || ui.tab === 'open') renderBody();
  });
  on('checks', (list) => {
    checks = list;
    if (visible && ui.tab === 'seen') renderBody();
  });
  // Текущая цена в открытых сделках
  let lastPaint = 0;
  on('metrics', () => {
    if (!visible || Date.now() - lastPaint < 2000) return;
    lastPaint = Date.now();
    if ((ui.tab === 'open' && open.length) || (ui.tab === 'wait' && pending.length)) renderBody();
    if (selected && selected.status === 'active' && !selected.pending) renderCard(selected);
  });
  setInterval(() => visible && loadStats(), 60000);

  return {
    async show() {
      visible = true;
      renderHead();
      await Promise.all([loadOpen(), loadClosed(), loadStats(), loadBt(ui.tab === 'bt')]);
      renderBody();
    },
    hide() { visible = false; },
  };
}
