// Вид «Настройки», по вкладкам: «Интерфейс» и «Скринер» (личные, хранятся в браузере) — у всех;
// «Сигналы», «Плотности», «Оповещения» (общие для всех пользователей) — только у администратора.
// Аккаунт, пароль и Telegram — в «Кабинете» (account.js); пользователи, тарифы и ключи — в «Админ».
import { state, prefs, savePrefs, resetRules, get, post, emit, isAdmin } from './state.js';
import { themeCards, setTheme } from './theme.js';
import { getPath, collect } from './util.js';
import { COLUMNS, HL_COLORS, OPS } from './screener.js';
import { TF_LABEL } from '/shared/indicators.js';

const DET_TFS = ['5m', '15m', '1h', '4h'];
const ALERT_KINDS = [
  ['formation', 'Сделки по сигналам', [['minVol24', 'объём 24ч от, M$', 1e6]]],
  ['density', 'Плотности', [['minUsd', 'размер от, K$', 1e3], ['maxDist', 'до цены не дальше, %', 1]]],
  ['spike', 'Всплеск объёма', [['minX', 'во сколько раз', 1], ['minVol24', 'объём 24ч от, M$', 1e6]]],
  ['move', 'Резкое движение за 5м', [['minPct', 'движение от, %', 1], ['minVol24', 'объём 24ч от, M$', 1e6]]],
  ['listing', 'Листинги', []],
  ['price', 'Алерты на цену', []],
];

const PANES = [['ui', 'Интерфейс'], ['screener', 'Скринер'], ['signals', 'Сигналы', true], ['dens', 'Плотности', true], ['alerts', 'Оповещения', true]];

export function initSettings(root) {
  const box = root.querySelector('[data-role="settings"]');
  let srv = null;
  let pane = localStorage.getItem('radar.setTab') || 'ui';

  const num = (path, label, scale = 1, step = 'any') =>
    `<label class="field">${label}<input type="number" step="${step}" data-path="${path}" data-scale="${scale}" value="${+(getPath(srv, path) / scale).toFixed(4)}"></label>`;
  const checks = (path, options) =>
    `<div class="checks">${options.map(([v, l]) => `<label><input type="checkbox" data-list="${path}" value="${v}" ${getPath(srv, path).includes(v) ? 'checked' : ''}> ${l}</label>`).join('')}</div>`;
  const bool = (path, label) => `<label><input type="checkbox" data-bool="${path}" ${getPath(srv, path) ? 'checked' : ''}> ${label}</label>`;

  async function render() {
    srv = await get('/api/settings');
    const admin = isAdmin();
    const typeOpts = Object.entries(state.types).filter(([, t]) => !t.manual).map(([k, t]) => [k, `${t.icon} ${t.name}`]); // ручные сделки — не тип сигнала детектора
    const tfOpts = DET_TFS.map((tf) => [tf, TF_LABEL[tf]]);
    const panes = PANES.filter(([, , adm]) => !adm || admin);
    if (!panes.some(([k]) => k === pane)) pane = 'ui';
    box.innerHTML = `
    <div class="subtabs" data-role="set-tabs">${panes.map(([k, l]) => `<button data-pane="${k}" class="${k === pane ? 'on' : ''}">${l}</button>`).join('')}
      ${admin ? '<span class="muted">Сигналы, плотности и оповещения — общие для всех пользователей.</span>' : ''}</div>
    ${admin ? `<div class="set-pane" data-set="signals">
    <div class="card">
      <h3>Сигналы и сделки</h3>
      <p>Каждые 5 минут детектор проверяет все монеты с достаточным объёмом — и закрытые свечи, и ту, что ещё формируется, — и берёт только лучший сигнал,
        прошедший все фильтры. Уровни строятся только по прошлым свечам. Стоп и тейки отслеживаются в реальном времени: сделка уходит в «Профитные» или «Убыточные» сразу.</p>
      <div class="field">Таймфрейм сигналов</div>${checks('detector.tfs', tfOpts)}
      <p class="muted">Можно включить несколько ТФ сразу — сделки по каждому ТФ ведутся и считаются отдельно (вкладка «Сигналы» → «По типам и ТФ»): одна сделка на монету в каждом ТФ.
        Честно о младших ТФ: на проверке <b>5м в минусе при любых фильтрах</b>, 15м — около нуля, а на монетах, по которым правила не подбирались, в минусе.
        Поэтому по умолчанию включены только 1ч и 4ч. Проверить самому: «Сигналы» → «Проверка на истории».</p>
      <div class="field">Типы сигналов</div>${checks('detector.types', typeOpts)}
      <p class="muted">По умолчанию включены пробой, ретест и слом структуры. Ложный пробой (закол) выключен: на проверке он в минусе в обеих половинах истории.
        У остальных типов перевеса тоже нет.</p>
      <div class="fields">
        ${num('detector.minScore', 'Минимальная оценка качества (0–100)', 1, 1)}
        ${num('detector.minVr', 'Объём свечи сигнала от, × к среднему за 20 свечей', 1)}
        ${num('detector.maxVr', 'Объём свечи сигнала не больше, × (0 — без ограничения)', 1)}
        ${num('detector.minTouches', 'Касаний уровня не меньше (0 — любой уровень)', 1, 1)}
        ${num('detector.maxExtAtr', 'Вход не дальше от средней EMA20, ATR (0 — без ограничения)', 1)}
        ${num('detector.minTargetPct', 'Первый тейк не ближе, %', 1)}
        ${num('detector.minRR', 'Первый тейк не ближе, R (в стопах)', 1)}
        ${num('detector.maxStopPct', 'Стоп не дальше, %', 1)}
        ${num('detector.maxRiskAtr', 'Стоп не дальше, ATR', 1)}
        ${num('detector.minVol24', 'Объём монеты за 24ч от, M$', 1e6)}
        ${num('detector.feePct', 'Комиссия за сделку (вход + выход), %', 1)}
        ${num('detector.expireBars', 'Сколько свечей держать сделку', 1, 1)}
        <label class="field">Вход
          <select data-sel="detector.entry">
            ${[['close', 'сигнал виден сразу, вход по закрытию свечи (рекомендуется)'], ['instant', 'вход сразу, не дожидаясь закрытия свечи']]
              .map(([v, l]) => `<option value="${v}" ${(srv.detector.entry || 'close') === v ? 'selected' : ''}>${l}</option>`).join('')}
          </select></label>
        <label class="field">Перенос стопа
          <select data-sel="detector.mgmt">
            ${[['tp2', 'после TP2 — в безубыток (рекомендуется)'], ['tp1', 'после TP1 — в безубыток, после TP2 — на TP1'], ['none', 'не переносить']]
              .map(([v, l]) => `<option value="${v}" ${srv.detector.mgmt === v ? 'selected' : ''}>${l}</option>`).join('')}
          </select></label>
      </div>
      <p class="muted"><b>Вход с подтверждением</b> (по умолчанию): свеча с сигналом закрылась — радар ждёт ещё одну свечу. Если она закрылась в сторону сделки
        и не задела стоп — вход по её закрытию, если нет — сигнал снимается (вкладка «Сигналы» → «Ждут подтверждения»).
        Проверка по 30 монетам (15м — 3 месяца, 1ч — полгода, 4ч — 15 месяцев), комиссия учтена: на 15м/1ч/4ч старые правила — 27–31% сделок в плюсе, в среднем −0.06R и +0.06R
        в первой и второй половине истории; с подтверждением, фильтром объёма ×1.2 и без закола — 42–50% в плюсе, +0.06R и +0.39R.
        Сделок почти вчетверо меньше. Это прошлое, а не обещание прибыли. Вход «сразу, не дожидаясь закрытия» работает без подтверждения и на истории хуже.</p>
      <p class="muted"><b>Стоп</b> — за структуру: за вершину или дно закола, за свечу пробоя и пробитый уровень, за минимум ретеста.
        <b>Тейки</b> — уровни по ходу сделки (свои и старших ТФ), каждый чуть раньше уровня; если уровней впереди нет — один тейк на 3R.
        Оценка качества учитывает тренд старшего ТФ, тип сигнала, силу уровня, объём и наличие уровней-целей. Новые правила действуют на новые сигналы.</p>
      <div class="checks">${bool('detector.confirm', 'Вход только после подтверждения следующей свечой (рекомендуется)')}
        ${bool('detector.closeAtStrong', 'Закрывать всю позицию на первом сильном уровне (сопротивлении / поддержке)')}
        ${bool('detector.onePerCoin', 'Одна открытая сделка на монету (в каждом ТФ)')} ${bool('detector.tradfi', 'Включать TradFi-контракты (золото, акции)')}</div>
    </div></div>

    <div class="set-pane" data-set="dens">
    <div class="card">
      <h3>Плотности</h3>
      <p>Сканер по кругу запрашивает стакан самых ликвидных монет. Плотность — заявка крупнее всех трёх порогов: минимального размера, среднего размера заявок рядом с ценой × множитель и доли от часового объёма монеты.</p>
      <div class="fields">
        ${num('densities.topN', 'Сколько монет сканировать (топ по объёму)', 1, 1)}
        ${num('densities.minUsd', 'Минимальный размер, K$', 1e3)}
        ${num('densities.mult', 'Больше средней заявки в, раз', 1)}
        ${num('densities.volPct', 'Не меньше часового объёма, %', 1)}
        ${num('densities.maxDist', 'Искать не дальше от цены, %', 1)}
      </div>
    </div></div>

    <div class="set-pane" data-set="alerts">
    <div class="card">
      <h3>Оповещения</h3>
      <p>Всплывают в правом нижнем углу (со звуком). В Telegram каждый пользователь получает то, что отметил в «Кабинете» → «Telegram»;
        «в общий чат» — дублировать в общий чат или канал («Админ» → «Ключи и интеграции» → «Telegram-бот»).</p>
      ${ALERT_KINDS.map(([k, label, params]) => `<div class="alert-row">
          <b>${label}</b>
          <label><input type="checkbox" data-bool="alerts.${k}.on" ${srv.alerts[k].on ? 'checked' : ''}> вкл.</label>
          <label><input type="checkbox" data-bool="alerts.${k}.tg" ${srv.alerts[k].tg ? 'checked' : ''}> в общий чат</label>
          <div class="params">${params.map(([p, l, sc]) => `${l} <input type="number" step="any" data-path="alerts.${k}.${p}" data-scale="${sc}" value="${+(srv.alerts[k][p] / sc).toFixed(4)}">`).join('')}</div>
        </div>`).join('')}
      <div class="field" style="margin-top:10px">Какие формации присылать</div>
      ${checks('alerts.formation.types', typeOpts)}
      ${checks('alerts.formation.tfs', tfOpts)}
      <div class="checks">${bool('alerts.formation.results', 'Сообщать ход сделки: взятые тейки, стоп и итог')}</div>
    </div></div>
    <div class="save-bar set-pane" data-set="signals dens alerts"><button class="btn" data-act="save">Сохранить настройки</button><span class="muted" data-role="save-msg"></span></div>` : ''}

    <div class="set-pane" data-set="ui">
    <div class="card">
      <h3>Тема оформления</h3>
      <p class="muted">Запоминается в аккаунте — на другом устройстве будет та же.</p>
      ${themeCards()}
    </div>
    <div class="card">
      <h3>Звук и уведомления</h3>
      <p class="muted">Хранится в этом браузере.</p>
      <div class="checks">
        <label><input type="checkbox" data-pref="sound" ${prefs.sound ? 'checked' : ''}> Звук оповещений</label>
        <label><input type="checkbox" data-pref="desktop" ${prefs.desktop ? 'checked' : ''}> Уведомления Windows, когда вкладка свёрнута</label>
        <label><input type="checkbox" data-pref="hideTradfi" ${prefs.hideTradfi ? 'checked' : ''}> Скрыть TradFi-контракты в скринере</label>
      </div>
      <p class="muted">Уведомления в Telegram настраиваются в «Кабинете» → «Telegram».</p>
    </div></div>

    <div class="set-pane" data-set="screener">
    <div class="card">
      <h3>Колонки</h3>
      <p class="muted">Хранится в этом браузере.</p>
      <div class="field">Колонки в списке «Монеты»</div>
      <div class="checks">${Object.entries(COLUMNS).filter(([k]) => k !== 's').map(([k, c]) => `<label><input type="checkbox" data-cols="colsCompact" value="${k}" ${prefs.colsCompact.includes(k) ? 'checked' : ''}> ${c.label}</label>`).join('')}</div>
      <div class="field" style="margin-top:8px">Колонки во вкладке «Скринер»</div>
      <div class="checks">${Object.entries(COLUMNS).filter(([k]) => k !== 's').map(([k, c]) => `<label><input type="checkbox" data-cols="colsFull" value="${k}" ${prefs.colsFull.includes(k) ? 'checked' : ''}> ${c.label}</label>`).join('')}</div>
    </div>
    <div class="card">
      <h3>Подсветка ячеек</h3>
      <p class="muted">Правила применяются сверху вниз, нижнее важнее.</p>
      <div data-role="rules"></div>
      <div style="display:flex;gap:8px;margin-top:6px"><button class="btn ghost small" data-act="addrule">+ Правило</button><button class="btn ghost small" data-act="resetrules">Сбросить</button></div>
    </div></div>`;
    renderRules();
    showPane();
  }
  function showPane() {
    box.querySelectorAll('[data-pane]').forEach((b) => b.classList.toggle('on', b.dataset.pane === pane));
    box.querySelectorAll('.set-pane').forEach((p) => { p.hidden = !p.dataset.set.split(' ').includes(pane); });
  }

  function renderRules() {
    const colOpts = (sel) => Object.entries(COLUMNS).filter(([k]) => !['s', 'dens', 'form'].includes(k)).map(([k, c]) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${c.label}</option>`).join('');
    box.querySelector('[data-role="rules"]').innerHTML = prefs.rules.map((r, i) => `<div class="rule-row" data-i="${i}">
      <select data-r="col">${colOpts(r.col)}</select>
      <select data-r="op">${Object.entries(OPS).map(([k, l]) => `<option value="${k}" ${k === r.op ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <input type="number" step="any" data-r="val" value="${r.val}" style="width:110px">
      <select data-r="color" class="${r.color}">${Object.entries(HL_COLORS).map(([k, l]) => `<option value="${k}" ${k === r.color ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <button class="btn danger small" data-act="delrule">×</button></div>`).join('');
  }

  box.addEventListener('change', async (e) => {
    const t = e.target;
    if (t.dataset.pref) {
      prefs[t.dataset.pref] = t.checked;
      savePrefs();
      if (t.dataset.pref === 'desktop' && t.checked && 'Notification' in window) Notification.requestPermission();
      emit('metrics');
    } else if (t.dataset.cols) {
      const key = t.dataset.cols;
      const order = Object.keys(COLUMNS);
      const set = new Set(prefs[key]);
      t.checked ? set.add(t.value) : set.delete(t.value);
      set.add('s');
      prefs[key] = order.filter((k) => set.has(k));
      savePrefs();
      emit('favs');
    } else if (t.dataset.r) {
      const i = +t.closest('.rule-row').dataset.i;
      prefs.rules[i][t.dataset.r] = t.dataset.r === 'val' ? +t.value : t.value;
      savePrefs();
      if (t.dataset.r === 'color') t.className = t.value;
      emit('favs');
    }
  });

  box.addEventListener('click', async (e) => {
    const pb = e.target.closest('[data-pane]');
    if (pb) { pane = pb.dataset.pane; localStorage.setItem('radar.setTab', pane); return showPane(); }
    const th = e.target.closest('[data-theme-pick]');
    if (th) return setTheme(th.dataset.themePick);
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    const msg = (role, text) => { const el = box.querySelector(`[data-role="${role}"]`); if (el) el.textContent = text; };
    if (act === 'addrule') { prefs.rules.push({ col: 'natr', op: '>', val: 1, color: 'hl-y' }); savePrefs(); renderRules(); }
    if (act === 'delrule') { prefs.rules.splice(+e.target.closest('.rule-row').dataset.i, 1); savePrefs(); renderRules(); emit('favs'); }
    if (act === 'resetrules') { resetRules(); renderRules(); emit('favs'); }
    if (act === 'save') {
      try { await post('/api/settings', collect(box)); msg('save-msg', 'Сохранено ✓'); setTimeout(() => msg('save-msg', ''), 2500); }
      catch (err) { msg('save-msg', 'Ошибка: ' + err.message); }
    }
  });

  return { show: render, hide() {}, open(p) { pane = p; localStorage.setItem('radar.setTab', p); if (box.isConnected && srv) showPane(); } };
}
