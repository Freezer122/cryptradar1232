// Вид «Админ» (только администратор): пользователи со всеми данными и банами, тарифы и оплаты, безопасность (адреса, баны по IP),
// промокоды, партнёры и выплаты, ключи и интеграции (Telegram-бот, Google, почта, кошельки для оплаты).
import { state, get, post, on } from './state.js';
import { LANGS } from './i18n.js';
import { THEMES } from './theme.js';
import { escHtml, fmtDate, METHOD, browserOf, getPath, collect } from './util.js';
import { initBillingTab, initPromosTab, initPartnersTab, userSection, userAction as billAction, levelCell, walletCard } from './billing-admin.js';

const TABS = [['users', '👥 Пользователи'], ['billing', '💰 Тарифы'], ['promos', '🎟 Промокоды'], ['partners', '🤝 Партнёры'], ['security', '🛡 Безопасность'], ['keys', '🔑 Ключи и интеграции']];
const FILTERS = [['all', 'Все'], ['paying', '💰 Платят'], ['trial', 'Пробный'], ['admins', 'Админы'], ['banned', 'Забаненные'], ['alerts', '⚠ Тревоги'], ['google', 'Google'], ['telegram', 'Telegram'], ['email', 'Почта']];
const BAN_DAYS = [[1, '1 день'], [3, '3 дня'], [7, '7 дней'], [30, '30 дней'], [365, '1 год'], [0, 'навсегда']];
const NOTIFY_NAMES = { price: 'алерты на цену', formation: 'сделки', result: 'ход сделок', listing: 'листинги', density: 'плотности', spike: 'всплески', move: 'резкие движения', security: 'подозрительные входы' };

export function initAdmin(root) {
  const box = root.querySelector('[data-role="admin"]');
  let tab = localStorage.getItem('radar.adminTab') || 'users';
  let data = null, filter = 'all', search = '';
  const opened = new Set(); // раскрытые карточки пользователей
  let srv = null, ints = null;

  box.innerHTML = `<div class="admin-head"><div class="seg ttabs" data-role="atabs">${TABS.map(([k, l]) => `<button data-atab="${k}">${l}<small data-role="cnt-${k}"></small></button>`).join('')}</div>
    <span class="muted">Видно только администраторам.</span></div>
    <div class="admin-body" data-role="abody"></div>`;
  const body = box.querySelector('[data-role="abody"]');
  const $ = (r, el = box) => el.querySelector(`[data-role="${r}"]`);
  const say = (r, text, el = box) => { const x = $(r, el); if (x) x.textContent = text; };

  // ---------- Пользователи ----------
  const banText = (u) => (!u.blocked ? '' : u.ban_until ? `бан до ${fmtDate(u.ban_until)}` : 'бан навсегда');
  const ways = (u) => [u.has_pass ? '<span title="Пароль">🔑</span>' : '', u.google_sub ? '<span title="Google">G</span>' : '', u.tg_id ? '<span title="Telegram">✈</span>' : ''].filter(Boolean).join(' ');
  const matches = (u) => {
    if (filter === 'admins' && u.role !== 'admin') return false;
    if (filter === 'paying' && u.billing?.level !== 'paid') return false;
    if (filter === 'trial' && u.billing?.level !== 'trial') return false;
    if (filter === 'banned' && !u.blocked) return false;
    if (filter === 'alerts' && !u.alerts) return false;
    if (filter === 'google' && !u.google_sub) return false;
    if (filter === 'telegram' && !u.tg_id) return false;
    if (filter === 'email' && !u.has_pass) return false;
    if (!search) return true;
    const hay = [u.id, u.login, u.email, u.google_email, u.google_name, u.tg_username, u.tg_name, u.tg_id, u.reg_ip, u.last_ip].join(' ').toLowerCase();
    return search.toLowerCase().split(/\s+/).every((w) => hay.includes(w.replace(/^@/, '')));
  };

  async function loadUsers() {
    try { data = await get('/api/users'); } catch (err) { body.innerHTML = `<p class="down">Ошибка: ${escHtml(err.message)}</p>`; return null; }
    const alerts = data.list.reduce((n, u) => n + u.alerts, 0);
    say('cnt-users', ' ' + data.list.length);
    const c = $('cnt-security');
    if (c) { c.textContent = alerts ? ' ⚠' + alerts : ''; c.className = alerts ? 'down' : ''; }
    const top = document.querySelector('[data-role="admin-badge"]'); // кнопка «Админ» в шапке
    if (top) { top.textContent = alerts ? ' ⚠' + alerts : ''; top.className = alerts ? 'down' : ''; }
    return data;
  }

  async function renderUsers() {
    if (!(await loadUsers()) || tab !== 'users') return;
    const L = data.list;
    const count = (f) => L.filter(f).length;
    body.innerHTML = `
      <div class="adm-stats">
        <div class="sbox"><span>Всего</span><b>${L.length}</b></div>
        <div class="sbox"><span>Администраторы</span><b>${count((u) => u.role === 'admin')}</b></div>
        <div class="sbox"><span>Сейчас вошли</span><b>${count((u) => u.sessions > 0)}</b></div>
        <div class="sbox"><span>Забанены</span><b class="${count((u) => u.blocked) ? 'down' : ''}">${count((u) => u.blocked)}</b></div>
        <div class="sbox"><span>С тревогами</span><b class="${count((u) => u.alerts) ? 'down' : ''}">${count((u) => u.alerts)}</b></div>
        <div class="sbox"><span>Регистрация</span><label class="reg-toggle"><input type="checkbox" data-act="registration" ${data.registration ? 'checked' : ''}> открыта</label></div>
      </div>
      <div class="adm-tools">
        <input type="search" data-role="u-search" placeholder="Поиск: логин, почта, Telegram, IP" value="${escHtml(search)}">
        <div class="seg" data-role="u-filter">${FILTERS.map(([k, l]) => `<button data-filter="${k}" class="${k === filter ? 'on' : ''}">${l}</button>`).join('')}</div>
        <button class="btn ghost small" data-act="csv" title="Все пользователи и их данные — файлом для Excel">⬇ CSV</button>
      </div>
      <div class="users-wrap"><table class="users adm-users"><thead><tr><th>Пользователь</th><th>Как зарегистрирован</th><th>Последний вход</th>
        <th title="Разных адресов за последние 24 часа">IP 24ч</th><th title="Активные входы (устройства)">Входы</th><th>Тариф</th><th>Статус</th><th></th></tr></thead>
        <tbody data-role="u-rows"></tbody></table></div>
      ${allHere() ? `<p class="ip-note">Все входы — <b>с этого компьютера</b>: радар пока открыт только здесь, поэтому у всех пользователей один адрес —
        внешний адрес компьютера (в старых записях — 127.0.0.1). Настоящие адреса людей появятся, когда радар будет открыт в интернет через сервер или туннель.</p>` : ''}
      <p class="muted">Нажмите на строку — откроются все данные пользователя, история адресов и входов, бан. Пароли хранятся только в виде необратимого хэша
        (scrypt): увидеть их не может никто, в том числе администратор.</p>`;
    renderRows();
  }

  // Адреса этого компьютера (входы с него самого) — подписываем, чтобы их не принимали за чужие.
  const isHere = (ip) => !!ip && (data?.localIps || []).includes(ip);
  const here = (ip) => (isHere(ip) ? ' <span class="muted ip-here" title="Вход с этого компьютера: записан его внешний адрес (127.0.0.1 — старые записи)">· этот компьютер</span>' : '');
  const allHere = () => data.list.length > 0 && data.list.every((u) => (!u.reg_ip || isHere(u.reg_ip)) && (!u.last_ip || isHere(u.last_ip)));

  function renderRows() {
    const tb = $('u-rows');
    if (!tb) return;
    const me = state.user.id;
    const list = data.list.filter(matches);
    tb.innerHTML = list.map((u) => `<tr class="u-row ${u.blocked ? 'blocked' : ''} ${opened.has(u.id) ? 'open' : ''}" data-uid="${u.id}">
      <td><b translate="no">${escHtml(u.login)}</b>${u.id === me ? ' <span class="muted">(вы)</span>' : ''}${u.role === 'admin' ? ' <span class="chip">админ</span>' : ''}${u.alerts ? ' <span class="down" title="Подозрительная активность">⚠</span>' : ''}
        <div class="sub"><span translate="no">${escHtml(u.email || u.google_email || (u.tg_username ? '@' + u.tg_username : u.tg_name) || '')}</span> ${ways(u)}</div></td>
      <td>${METHOD['register:' + u.reg_method] || escHtml(u.reg_method || '—')}<div class="sub">${fmtDate(u.created)} · <span translate="no">${escHtml(u.reg_ip || '—')}</span>${here(u.reg_ip)}</div></td>
      <td>${fmtDate(u.last_login)}<div class="sub"><span translate="no">${escHtml(u.last_ip || '—')}</span>${here(u.last_ip)}</div></td>
      <td class="${u.ips24 > 1 ? 'warn' : ''}">${u.ips24}</td><td>${u.sessions}</td><td>${levelCell(u.billing)}</td>
      <td>${u.blocked ? `<span class="down">${banText(u)}</span>` : '<span class="up">активен</span>'}</td>
      <td class="caret">${opened.has(u.id) ? '▴' : '▾'}</td></tr>
      ${opened.has(u.id) ? `<tr class="u-detail-row" data-for="${u.id}"><td colspan="8"><div class="u-detail"><p class="muted">Загрузка…</p></div></td></tr>` : ''}`).join('')
      || '<tr><td colspan="8" class="muted">Никого не нашлось.</td></tr>';
    for (const id of opened) { const u = data.list.find((x) => x.id === id); if (u && list.includes(u)) renderDetail(u); }
  }

  const dl = (rows) => `<dl class="u-dl">${rows.filter(Boolean).map(([k, v]) => `<dt>${k}</dt><dd>${v ?? '—'}</dd>`).join('')}</dl>`;
  const no = (t) => `<span class="muted">${t}</span>`;
  const code = (v) => (v == null || v === '' ? '—' : `<code class="copy" translate="no" title="Нажмите, чтобы скопировать">${escHtml(v)}</code>`);

  async function renderDetail(u) {
    const cell = box.querySelector(`tr[data-for="${u.id}"] .u-detail`);
    if (!cell) return;
    let h, pays = [];
    try { [h, pays] = await Promise.all([get('/api/users/history?id=' + u.id), get('/api/billing/user?id=' + u.id).catch(() => [])]); }
    catch (err) { cell.innerHTML = `<p class="down">${escHtml(err.message)}</p>`; return; }
    const me = u.id === state.user.id;
    const notify = u.tg_notify ? Object.entries(u.tg_notify).filter(([k, v]) => v && k !== 'on').map(([k]) => NOTIFY_NAMES[k] || k).join(', ') : '';
    cell.innerHTML = `
      ${u.blocked ? `<div class="ban-box"><b>⛔ ${banText(u)}</b>${u.ban_reason ? ` — причина: <span translate="no">${escHtml(u.ban_reason)}</span>` : ''}
        <span class="muted">${u.ban_by ? `выдал <span translate="no">${escHtml(u.ban_by)}</span>, ` : ''}${fmtDate(u.ban_at)}</span></div>` : ''}
      <div class="u-grid">
        <section><h4>Аккаунт</h4>${dl([
          ['ID', code(u.id)], ['Логин', code(u.login)], ['Роль', u.role === 'admin' ? 'администратор' : 'пользователь'],
          ['Создан', fmtDate(u.created)], ['Последний вход', fmtDate(u.last_login)],
          ['Язык', `<span translate="no">${escHtml(LANGS[u.lang] || u.lang || '—')}</span>`], ['Тема', THEMES[u.theme] ? THEMES[u.theme].name : no('по умолчанию')],
          ['Активные входы', u.sessions], ['Рисунков', u.drawings], ['Алертов на цену', u.price_alerts],
        ])}</section>
        <section><h4>Почта и пароль</h4>${dl([
          ['Почта', u.email ? `${code(u.email)} ${u.email_ok ? '<span class="up">✓ подтверждена</span>' : no('не подтверждена')}` : no('не указана')],
          ['Пароль', u.has_pass ? `<span class="up">задан</span>${u.pass_temp ? ' <span class="warn">временный — выдан администратором</span>' : ''}${u.pass_changed ? ` ${no('· изменён ' + fmtDate(u.pass_changed))}` : ''}` : no('не задан — входит через Google или Telegram')],
          ['Неудачных входов за 24ч', u.fails24 ? `<span class="warn">${u.fails24}</span>` : '0'],
        ])}<p class="muted">Сам пароль радар не хранит — только необратимый хэш, поэтому посмотреть его не может никто, и при утечке базы пароли
          пользователей не узнать. Забыл пароль — «Забыли пароль?» на странице входа (код на почту) или кнопка «Выдать временный пароль» ниже:
          вы получите новый пароль и передадите его пользователю.</p>
          <div class="temp-pass" data-role="temp-pass" hidden></div></section>
        <section><h4>Google</h4>${u.google_sub ? dl([
          ['Почта Google', code(u.google_email)], ['Имя', escHtml(u.google_name || '—')], ['Google ID', code(u.google_sub)], ['Привязан', fmtDate(u.google_linked)],
        ]) : `<p class="muted">Не привязан.</p>`}</section>
        <section><h4>Telegram</h4>${u.tg_id ? dl([
          ['Telegram ID', code(u.tg_id)],
          ['Username', u.tg_username ? `<a href="https://t.me/${encodeURIComponent(u.tg_username)}" target="_blank" rel="noopener" translate="no">@${escHtml(u.tg_username)}</a>` : no('нет')],
          ['Имя', `<span translate="no">${escHtml([u.tg_first, u.tg_last].filter(Boolean).join(' ') || u.tg_name || '—')}</span>`],
          ['Язык Telegram', escHtml(u.tg_lang || '—')], ['Telegram Premium', u.tg_premium ? 'да' : 'нет'], ['Привязан', fmtDate(u.tg_linked)],
          ['Уведомления', u.tg_notify?.on ? (notify || 'включены') : no('выключены')],
        ]) : '<p class="muted">Не привязан.</p>'}
          <p class="muted">Telegram не сообщает ботам IP-адрес пользователя. Адрес входа через Telegram — это адрес браузера, где нажали «Войти через Telegram» (он в истории входов).</p></section>
        <section><h4>Регистрация</h4>${dl([
          ['Когда', fmtDate(h.created)], ['Способ', METHOD['register:' + h.reg_method] || escHtml(h.reg_method || '—')],
          ['IP', code(h.reg_ip) + here(h.reg_ip)], ['Браузер', escHtml(browserOf(h.reg_ua))],
          ['User-Agent', h.reg_ua ? `<span class="ua" translate="no">${escHtml(h.reg_ua)}</span>` : '—'],
          ['Последний браузер', u.last_ua ? `<span class="ua" translate="no">${escHtml(u.last_ua)}</span>` : '—'],
        ])}</section>
        ${userSection(u, pays)}
      </div>
      <div class="row-btns">${me ? '<span class="muted">Это ваш аккаунт: себя нельзя забанить, удалить или лишить прав.</span>' : `
        ${u.blocked ? '<button class="btn small" data-user="unban">Разбанить</button>' : '<button class="btn danger small" data-user="ban-open">⛔ Забанить…</button>'}
        ${u.has_pass || !u.google_sub && !u.tg_id ? '<button class="btn ghost small" data-user="temppass" title="Новый пароль, если пользователь забыл свой">🔑 Выдать временный пароль</button>' : ''}
        <button class="btn ghost small" data-user="kick">Выйти везде</button>
        <button class="btn ghost small" data-user="${u.role === 'admin' ? 'demote' : 'promote'}">${u.role === 'admin' ? 'Снять админа' : 'Сделать админом'}</button>
        <button class="btn danger small" data-user="delete">Удалить</button>`}
      </div>
      <div class="ban-form" data-role="ban-form" hidden>
        <div class="fields">
          <label class="field">Срок<select data-ban="days">${BAN_DAYS.map(([d, l]) => `<option value="${d}" ${d === 7 ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
          <label class="field">Причина — её увидит пользователь<input data-ban="reason" maxlength="300" placeholder="например: спам, обход ограничений, продажа доступа"></label>
        </div>
        <div class="checks"><label><input type="checkbox" data-ban="ips"> Забанить и адреса IP, с которых он заходил (${h.ips.length}) — с них нельзя будет войти и зарегистрироваться</label></div>
        <p class="muted">Пользователь сразу выйдет на всех устройствах; при входе увидит срок и причину; если привязан Telegram — получит сообщение.
          Адреса администраторов и этого компьютера не банятся. Срок вышел — бан снимается сам.</p>
        <div class="row-btns"><button class="btn danger small" data-user="ban">Забанить</button><button class="btn ghost small" data-user="ban-close">Отмена</button></div>
      </div>
      ${h.events.length ? `<p class="down">⚠ Одновременное использование с разных адресов: ${h.events.map((e) => `${fmtDate(e.at)} — <span translate="no">${escHtml((e.ips || []).join(', '))}</span>`).join('; ')}</p>` : ''}
      <div class="hist-cols">
        <div><div class="field">Адреса (IP) — всего ${h.ips.length}</div><table class="users"><thead><tr><th>IP</th><th>Первый раз</th><th>Последний раз</th><th>Визитов</th><th></th></tr></thead><tbody>
          ${h.ips.map((i) => `<tr><td><span translate="no">${escHtml(i.ip)}</span>${here(i.ip)}</td><td>${fmtDate(i.first)}</td><td>${fmtDate(i.last)}</td><td>${i.hits}</td>
            <td>${me ? '' : `<button class="btn ghost small" data-ipban="${escHtml(i.ip)}" title="С этого адреса нельзя будет войти и зарегистрироваться">Бан IP</button>`}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">—</td></tr>'}
        </tbody></table></div>
        <div><div class="field">Входы (последние 50)</div><table class="users"><thead><tr><th>Когда</th><th>Как</th><th>IP</th><th>Браузер</th></tr></thead><tbody>
          ${h.logins.map((l) => `<tr class="${l.ok ? '' : 'off'}"><td>${fmtDate(l.at)}</td><td>${l.ok ? METHOD[l.method] || l.method : '<span class="down">неверный пароль</span>'}</td>
            <td><span translate="no">${escHtml(l.ip || '—')}</span>${here(l.ip)}</td><td title="${escHtml(l.ua || '')}">${escHtml(browserOf(l.ua))}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">—</td></tr>'}
        </tbody></table></div>
      </div>`;
  }

  function exportCsv() {
    const cols = [['id', 'id'], ['login', 'login'], ['role', 'role'], ['status', (u) => (u.blocked ? banText(u) : 'active')], ['ban_reason', 'ban_reason'],
      ['email', 'email'], ['email_confirmed', (u) => (u.email_ok ? 'yes' : 'no')], ['password_set', (u) => (u.has_pass ? 'yes' : 'no')],
      ['google_email', 'google_email'], ['google_name', 'google_name'], ['google_id', 'google_sub'],
      ['telegram_id', 'tg_id'], ['telegram_username', 'tg_username'], ['telegram_name', (u) => [u.tg_first, u.tg_last].filter(Boolean).join(' ') || u.tg_name],
      ['telegram_lang', 'tg_lang'], ['telegram_premium', (u) => (u.tg_id ? (u.tg_premium ? 'yes' : 'no') : '')],
      ['registered_via', 'reg_method'], ['registered', (u) => new Date(u.created).toISOString()], ['reg_ip', 'reg_ip'],
      ['last_login', (u) => (u.last_login ? new Date(u.last_login).toISOString() : '')], ['last_ip', 'last_ip'], ['ips_total', 'ips'], ['sessions', 'sessions'],
      ['lang', 'lang'], ['drawings', 'drawings'], ['price_alerts', 'price_alerts'],
      ['access', (u) => u.billing?.level], ['plan', (u) => u.billing?.plan], ['access_until', (u) => (u.billing?.until ? new Date(u.billing.until).toISOString() : '')],
      ['paid_total_usdt', (u) => u.billing?.total], ['payments', (u) => u.billing?.count]];
    const cell = (v) => { const s = String(v ?? ''); return /[",;\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const rows = [cols.map((c) => c[0]).join(';'), ...data.list.map((u) => cols.map(([, f]) => cell(typeof f === 'function' ? f(u) : u[f])).join(';'))];
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + rows.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
    a.download = `radar-users-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // ---------- Безопасность ----------
  async function renderSecurity() {
    [srv, ints] = await Promise.all([get('/api/settings'), get('/api/integrations').catch(() => ({}))]);
    let events = [], bans = [];
    try { [events, bans] = await Promise.all([get('/api/security'), get('/api/ipbans')]); } catch {}
    if (tab !== 'security') return;
    const fresh = events.filter((e) => !e.seen);
    const bool = (path, label) => `<label><input type="checkbox" data-bool="${path}" ${getPath(srv, path) !== false ? 'checked' : ''}> ${label}</label>`;
    body.innerHTML = `
      <div class="card ${fresh.length ? 'sec-box alarm' : ''}">
        <h3>⚠ Подозрительная активность${fresh.length ? ` — новых: ${fresh.length}` : ''}</h3>
        ${events.length ? `<table class="users"><thead><tr><th>Когда</th><th>Пользователь</th><th>Адреса одновременно</th></tr></thead><tbody>
          ${events.slice(0, 50).map((e) => `<tr class="${e.seen ? 'off' : ''}"><td>${fmtDate(e.at)}</td><td translate="no"><b>${escHtml(e.login)}</b></td>
            <td translate="no">${escHtml((e.ips || []).join(', '))}</td></tr>`).join('')}</tbody></table>
          ${fresh.length ? '<button class="btn ghost small" data-act="sec-seen">Отметить просмотренным</button>' : ''}`
          : '<p class="muted">Пока ничего подозрительного.</p>'}
      </div>

      <div class="card" data-card="ipctl">
        <h3>Контроль адресов (IP)</h3>
        <div class="checks">${bool('security.multiIp', 'Сообщать, если одним аккаунтом пользуются с разных адресов одновременно')}</div>
        <div class="fields"><label class="field">«Одновременно» — в пределах, мин<input type="number" step="1" data-path="security.windowMin" value="${srv.security.windowMin}"></label></div>
        <div class="checks">${bool('security.publicIp', 'Входы с этого компьютера записывать с его внешним адресом, а не 127.0.0.1')}</div>
        <p>Внешний адрес этого компьютера: <b translate="no">${escHtml(ints.localIp || '—')}</b>${ints.localIp ? '' : ' <span class="muted">(не удалось узнать или выключено)</span>'}</p>
        <p class="muted">Радар работает на этом компьютере, поэтому запросы из своего же браузера приходят с адреса 127.0.0.1. Чтобы в журнале был ваш настоящий адрес
          (тот, что показывает 2ip.ru), радар раз в 15 минут узнаёт внешний адрес компьютера у публичного сервиса (api.ipify.org) — в запросе нет никаких данных.
          Когда радар откроют через интернет (свой домен, прокси или туннель), адрес каждого посетителя берётся из заголовков прокси — у каждого свой.</p>
        <p class="muted">Если аккаунт за короткое время используется из разных сетей, вы получите сообщение в Telegram (если привязали свой Telegram в «Кабинет» → «Telegram»),
          иначе — на почту, и пометку ⚠ здесь. Два адреса бывают и у одного человека: например, компьютер дома и телефон в мобильном интернете.</p>
        <div class="row-btns"><button class="btn" data-save="ipctl">Сохранить</button><span class="muted" data-role="msg-ipctl"></span></div>
      </div>

      <div class="card">
        <h3>Баны по IP</h3>
        <p>С забаненного адреса нельзя войти и зарегистрироваться — так новый аккаунт не поможет обойти бан. Администраторов это не касается.</p>
        <div class="fields ipban-add">
          <label class="field">Адрес IP<input data-ipb="ip" placeholder="203.0.113.7" spellcheck="false"></label>
          <label class="field">Срок<select data-ipb="days">${BAN_DAYS.map(([d, l]) => `<option value="${d}" ${d === 30 ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
          <label class="field">Причина<input data-ipb="reason" maxlength="300"></label>
          <label class="field">&nbsp;<button class="btn danger" data-act="ipban-add">Забанить адрес</button></label>
        </div>
        <span class="muted" data-role="msg-ipban"></span>
        <table class="users"><thead><tr><th>Адрес</th><th>За аккаунт</th><th>Причина</th><th>До</th><th>Выдал</th><th></th></tr></thead><tbody>
          ${bans.map((b) => `<tr><td translate="no"><b>${escHtml(b.ip)}</b></td><td translate="no">${escHtml(b.login || '—')}</td><td translate="no">${escHtml(b.reason || '—')}</td>
            <td>${b.until ? fmtDate(b.until) : 'навсегда'}</td><td><span translate="no">${escHtml(b.by || '—')}</span> <span class="muted">${fmtDate(b.at)}</span></td>
            <td><button class="btn ghost small" data-ipunban="${escHtml(b.ip)}">Снять</button></td></tr>`).join('') || '<tr><td colspan="6" class="muted">Забаненных адресов нет.</td></tr>'}
        </tbody></table>
      </div>`;
  }

  // ---------- Ключи и интеграции ----------
  async function renderKeys() {
    [srv, ints] = await Promise.all([get('/api/settings'), get('/api/integrations').catch(() => ({ bot: {}, google: {}, mail: {} }))]);
    if (tab !== 'keys') return;
    const secret = (path, label, ph = '') => `<label class="field">${label}<span class="secret-wrap"><input type="password" data-path="${path}" data-str="1" value="${escHtml(getPath(srv, path) || '')}" placeholder="${ph}" autocomplete="off">
      ${getPath(srv, path) ? `<button class="btn ghost small" data-clear="${path}" title="Удалить сохранённое значение">✕</button>` : ''}</span></label>`;
    const text = (path, label, ph = '') => `<label class="field">${label}<input type="text" data-path="${path}" data-str="1" value="${escHtml(getPath(srv, path) ?? '')}" placeholder="${ph}" spellcheck="false"></label>`;
    const ok = (on, yes, nope) => (on ? `<b class="up">${yes}</b>` : `<b class="warn">${nope}</b>`);
    const bot = ints.bot || {};
    const botState = bot.username ? `<b class="up">Бот <span translate="no">@${escHtml(bot.username)}</span> работает ✓</b>`
      : bot.error ? `<b class="down">Ошибка: ${escHtml(bot.error)}</b>` : srv.telegram.token ? '<b class="warn">Запускается…</b>' : '<b class="warn">Не настроен.</b>';
    body.innerHTML = `
      <div class="adm-stats">
        <div class="sbox"><span>Telegram-бот</span>${bot.username ? '<b class="up">✓</b>' : '<b class="muted">—</b>'}</div>
        <div class="sbox"><span>Вход через Google</span>${ints.google?.ready ? '<b class="up">✓</b>' : '<b class="muted">—</b>'}</div>
        <div class="sbox"><span>Почта для кодов</span>${ints.mail?.ready ? '<b class="up">✓</b>' : '<b class="muted">—</b>'}</div>
      </div>
      <p class="muted">Ключи хранятся только на этом компьютере (файл data/settings.json) и никому не показываются: после сохранения в поле видны лишь точки.
        Каждая карточка сохраняется своей кнопкой.</p>

      <div class="card" data-card="tg">
        <h3>✈ Telegram-бот</h3>
        <p><span>Через бота пользователи входят на сайт («Войти через Telegram»), привязывают Telegram к аккаунту и получают уведомления.</span> ${botState}</p>
        <div class="fields">${secret('telegram.token', 'Токен бота', '123456:ABC…')}</div>
        <p class="muted">1. В Telegram найдите <b>@BotFather</b>, отправьте <code>/newbot</code>, придумайте имя и адрес бота — он пришлёт токен.<br>
          2. Вставьте токен и нажмите «Сохранить». Через несколько секунд здесь появится «бот работает».<br>
          3. Привяжите свой Telegram в «Кабинет» → «Telegram» — туда будут приходить уведомления, в том числе о подозрительных входах.<br>
          Нужен отдельный бот для радара: если этот же токен использует другая программа, бот не сможет получать сообщения.</p>
        <div class="field" style="margin-top:10px">Общий чат или канал (необязательно)</div>
        <div class="fields">
          ${text('telegram.chatId', 'Chat id', '-100…')}
          <label class="field">Язык сообщений в общем чате<select data-sel="telegram.lang" translate="no">
            ${Object.entries(LANGS).map(([c, n]) => `<option value="${c}" ${(srv.telegram.lang || 'ru') === c ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
        </div>
        <p class="muted">Сюда приходят общие оповещения, у которых в «Настройки» → «Оповещения» отмечено «в общий чат». Добавьте бота в группу или канал
          (в канал — администратором), напишите там любое сообщение и нажмите «Найти чат». Личные алерты пользователей сюда не отправляются.</p>
        <div class="row-btns"><button class="btn" data-save="tg">Сохранить</button><button class="btn ghost" data-act="chatid">Найти чат</button>
          <button class="btn ghost" data-act="tgtest">Тест общего чата</button><span class="muted" data-role="msg-tg"></span></div>
      </div>

      ${walletCard(srv, secret)}

      <div class="card" data-card="google">
        <h3><span class="g-mark">G</span> Вход через Google</h3>
        <p><span>Кнопка «Войти через Google» появится на странице входа, когда здесь будут ключи.</span> ${ok(ints.google?.ready, 'Вход через Google включён ✓', 'Не настроено.')}</p>
        <div class="fields">${text('google.clientId', 'Client ID', '…apps.googleusercontent.com')}${secret('google.secret', 'Client Secret', 'GOCSPX-…')}</div>
        <p class="muted">1. Откройте <b>console.cloud.google.com</b>, создайте проект.<br>
          2. «APIs &amp; Services» → «OAuth consent screen»: тип External, название приложения, ваша почта → сохраните.
             Пока приложение в режиме «Testing», войти смогут только адреса из списка «Test users» — добавьте их там или нажмите «Publish app».<br>
          3. «Credentials» → «Create credentials» → «OAuth client ID» → тип «Web application».<br>
          4. В «Authorized redirect URIs» добавьте адрес: <code class="copy" translate="no" title="Нажмите, чтобы скопировать">${escHtml(ints.google?.redirect || '')}</code><br>
          5. Скопируйте Client ID и Client Secret сюда и нажмите «Сохранить».<br>
          Если радар откроют по другому адресу (свой домен), этот адрес тоже нужно добавить в Google — он показывается здесь, когда настройки открыты по нему.</p>
        <div class="row-btns"><button class="btn" data-save="google">Сохранить</button><span class="muted" data-role="msg-google"></span></div>
      </div>

      <div class="card" data-card="mail">
        <h3>✉ Почта для кодов подтверждения</h3>
        <p><span>Почтовый ящик, с которого радар отправляет коды при регистрации, восстановлении пароля и смене почты. Пока почта не настроена,
          зарегистрироваться по почте нельзя (через Google и Telegram — можно).</span> ${ok(ints.mail?.ready, 'Почта настроена ✓', 'Почта не настроена.')}</p>
        <div class="fields">
          ${text('mail.host', 'Сервер SMTP', 'smtp.gmail.com')}
          <label class="field">Порт<input type="number" step="1" data-path="mail.port" value="${srv.mail.port}"></label>
          <label class="field">Шифрование<select data-sel="mail.secure">
            ${[['ssl', 'SSL/TLS (обычно порт 465)'], ['starttls', 'STARTTLS (обычно порт 587)'], ['none', 'без шифрования (только сервер на этом компьютере)']]
              .map(([v, l]) => `<option value="${v}" ${srv.mail.secure === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
          ${text('mail.user', 'Логин (обычно — сам адрес)', 'radar@gmail.com')}
          ${secret('mail.pass', 'Пароль приложения', '••••••••')}
          ${text('mail.from', 'Адрес отправителя', 'radar@gmail.com')}
          ${text('mail.fromName', 'Имя отправителя', 'Радар')}
        </div>
        <p class="muted"><b>Gmail:</b> smtp.gmail.com, 465, SSL/TLS; нужен «пароль приложения»: аккаунт Google → Безопасность → Двухэтапная аутентификация (включить) → Пароли приложений.
          <b>Яндекс:</b> smtp.yandex.ru, 465; пароль приложения: Яндекс ID → Безопасность → Пароли приложений → Почта.
          <b>Mail.ru:</b> smtp.mail.ru, 465; пароль для внешних приложений в настройках безопасности.
          Обычный пароль от почты здесь не подойдёт. Для большого числа писем удобнее сервис рассылок (Brevo, Resend, SendGrid) — у них тоже есть SMTP.</p>
        <div class="row-btns"><button class="btn" data-save="mail">Сохранить</button><button class="btn ghost" data-act="mailtest">Отправить проверочное письмо</button>
          <span class="muted" data-role="msg-mail"></span></div>
      </div>`;
  }

  // ---------- Тарифы ----------
  let billTab = null;
  async function renderBilling() {
    srv = await get('/api/settings');
    if (tab !== 'billing') return;
    billTab = initBillingTab(body, { srv });
  }
  function renderPromos() { billTab = initPromosTab(body); }
  function renderPartners() { billTab = initPartnersTab(body); }
  async function billingBadge() { // платежи на проверке — на кнопке «Тарифы», заявки на выплату — на «Партнёры»
    try {
      const st = (await get('/api/billing/admin')).stats;
      const c = $('cnt-billing');
      if (c) { c.textContent = st.review ? ' 🧾' + st.review : ''; c.className = st.review ? 'warn' : ''; }
      const p = $('cnt-partners');
      if (p) { p.textContent = st.payouts ? ' 💸' + st.payouts : ''; p.className = st.payouts ? 'warn' : ''; }
    } catch {}
  }

  // ---------- Переключение и действия ----------
  function show(name = tab) {
    tab = TABS.some(([k]) => k === name) ? name : 'users';
    localStorage.setItem('radar.adminTab', tab);
    box.querySelectorAll('[data-atab]').forEach((b) => b.classList.toggle('on', b.dataset.atab === tab));
    billTab = null;
    if (tab !== 'users') loadUsers(); // счётчики на кнопках
    billingBadge();
    return tab === 'users' ? renderUsers() : tab === 'billing' ? renderBilling() : tab === 'promos' ? renderPromos() : tab === 'partners' ? renderPartners()
      : tab === 'security' ? renderSecurity() : renderKeys();
  }

  box.addEventListener('input', (e) => {
    if (e.target.dataset.role === 'u-search') { search = e.target.value.trim(); renderRows(); }
  });

  box.addEventListener('change', async (e) => {
    const t = e.target;
    if (t.dataset.g === 'plan' && t.closest('.u-billing')) t.parentElement.querySelector('[data-g="days"]').hidden = t.value !== 'days';
    if (t.dataset.act === 'registration') {
      try { await post('/api/users/registration', { open: t.checked }); } catch (err) { t.checked = !t.checked; alert(err.message); }
    }
  });

  box.addEventListener('click', async (e) => {
    const at = e.target.closest('[data-atab]');
    if (at) return show(at.dataset.atab);
    const f = e.target.closest('[data-filter]');
    if (f) { filter = f.dataset.filter; box.querySelectorAll('[data-filter]').forEach((b) => b.classList.toggle('on', b === f)); return renderRows(); }
    const copy = e.target.closest('code.copy');
    if (copy) { navigator.clipboard?.writeText(copy.textContent).then(() => { copy.classList.add('copied'); setTimeout(() => copy.classList.remove('copied'), 1200); }); return; }

    // Пользователи
    const bb = e.target.closest('[data-bill]');
    if (bb) {
      const u = data.list.find((x) => x.id === +bb.closest('tr').dataset.for);
      try { if (u && (await billAction(bb, u))) renderUsers(); } catch (err) { alert(err.message); }
      return;
    }
    const ub = e.target.closest('[data-user]');
    if (ub) return userAction(ub);
    const ipb = e.target.closest('[data-ipban]');
    if (ipb) {
      const ip = ipb.dataset.ipban;
      const reason = prompt(`Забанить адрес ${ip} навсегда? С него нельзя будет войти и зарегистрироваться. Снять бан — во вкладке «Безопасность».\nПричина (необязательно):`, '');
      if (reason === null) return;
      try { await post('/api/ipbans', { ip, days: 0, reason }); ipb.replaceWith(Object.assign(document.createElement('span'), { className: 'down', textContent: 'забанен' })); }
      catch (err) { alert(err.message); }
      return;
    }
    const row = e.target.closest('tr.u-row');
    if (row && !e.target.closest('a, button, input')) {
      const id = +row.dataset.uid;
      opened.has(id) ? opened.delete(id) : opened.add(id);
      return renderRows();
    }

    // Сохранение карточки
    const sv = e.target.closest('[data-save]');
    if (sv) {
      const card = sv.closest('[data-card]');
      const key = sv.dataset.save;
      try {
        await post('/api/settings', collect(card));
        say('msg-' + key, 'Сохранено ✓');
        if (tab === 'keys') setTimeout(() => tab === 'keys' && renderKeys(), key === 'tg' ? 2500 : 300); // бот запускается пару секунд
        else setTimeout(() => say('msg-' + key, ''), 2500);
      } catch (err) { say('msg-' + key, 'Ошибка: ' + err.message); }
      return;
    }
    const clr = e.target.closest('[data-clear]');
    if (clr) {
      if (!confirm('Удалить сохранённое значение? Соответствующая функция перестанет работать.')) return;
      try { await post('/api/settings', { _clear: [clr.dataset.clear] }); renderKeys(); } catch (err) { alert(err.message); }
      return;
    }
    const unb = e.target.closest('[data-ipunban]');
    if (unb) { await post('/api/ipbans?ip=' + encodeURIComponent(unb.dataset.ipunban), {}, 'DELETE').catch((err) => alert(err.message)); return renderSecurity(); }

    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'csv') return exportCsv();
    if (act === 'sec-seen') { await post('/api/security/seen', {}).catch(() => {}); return show('security'); }
    if (act === 'ipban-add') {
      const v = (k) => box.querySelector(`[data-ipb="${k}"]`).value.trim();
      try { await post('/api/ipbans', { ip: v('ip'), days: +v('days'), reason: v('reason') }); renderSecurity(); }
      catch (err) { say('msg-ipban', 'Ошибка: ' + err.message); }
      return;
    }
    if (act === 'mailtest') {
      say('msg-mail', 'Отправляю…');
      try { const r = await post('/api/mail/test', { to: prompt('На какой адрес отправить проверочное письмо? (пусто — на вашу почту)', '') || '' }); say('msg-mail', `Письмо отправлено на ${r.to} ✓`); }
      catch (err) { say('msg-mail', 'Ошибка: ' + err.message); }
      return;
    }
    if (act === 'tgtest') {
      say('msg-tg', 'Отправляю…');
      try { await post('/api/telegram/test', {}); say('msg-tg', 'Отправлено — проверьте чат ✓'); } catch (err) { say('msg-tg', 'Ошибка: ' + err.message); }
      return;
    }
    if (act === 'chatid') {
      try {
        const chats = await get('/api/telegram/chats');
        if (!chats.length) return say('msg-tg', 'Бот пока не видит ни одной группы или канала. Добавьте его туда, напишите сообщение и повторите.');
        const c = chats[chats.length - 1];
        box.querySelector('[data-path="telegram.chatId"]').value = c.id;
        say('msg-tg', `Найден чат: ${c.title}. Нажмите «Сохранить».`);
      } catch (err) { say('msg-tg', 'Ошибка: ' + err.message); }
    }
  });

  async function userAction(btn) {
    const detail = btn.closest('.u-detail');
    const id = +btn.closest('tr').dataset.for;
    const u = data.list.find((x) => x.id === id);
    if (!u) return;
    const action = btn.dataset.user;
    const form = $('ban-form', detail);
    if (action === 'ban-open') { form.hidden = false; form.querySelector('[data-ban="reason"]').focus(); return; }
    if (action === 'ban-close') { form.hidden = true; return; }
    const extra = {};
    if (action === 'ban') {
      extra.days = +form.querySelector('[data-ban="days"]').value;
      extra.reason = form.querySelector('[data-ban="reason"]').value.trim();
      extra.ips = form.querySelector('[data-ban="ips"]').checked;
      if (!extra.reason && !confirm('Забанить без причины? Пользователь увидит только срок.')) return;
    }
    if (action === 'delete' && !confirm(`Удалить пользователя ${u.login}? Его аккаунт, рисунки и алерты будут стёрты без возможности восстановления.`)) return;
    if (action === 'kick' && !confirm(`Завершить все входы ${u.login}? Ему придётся войти заново на всех устройствах.`)) return;
    if (action === 'unban' && !confirm(`Разбанить ${u.login}? Бан его адресов IP тоже снимется.`)) return;
    if (action === 'temppass') {
      if (!confirm(`Выдать ${u.login} новый временный пароль? Старый пароль перестанет работать, пользователь выйдет на всех устройствах.`)) return;
      try {
        const r = await post('/api/users', { id, action });
        const box = $('temp-pass', detail);
        box.hidden = false;
        box.innerHTML = `<b>Новый пароль для <span translate="no">${escHtml(r.login)}</span>:</b> <code class="copy big" translate="no" title="Нажмите, чтобы скопировать">${escHtml(r.password)}</code>
          <p class="muted">Показывается один раз — скопируйте и передайте пользователю (например, в Telegram). Войти: логин
          <b translate="no">${escHtml(r.login)}</b> и этот пароль. После входа радар предложит сменить его на свой (Кабинет → Безопасность).</p>`;
      } catch (err) { alert(err.message); }
      return;
    }
    try {
      const r = await post('/api/users', { id, action, ...extra });
      if (r.bannedIps?.length) alert(`Забанены адреса: ${r.bannedIps.join(', ')}`);
    } catch (err) { alert(err.message); }
    if (action === 'delete') opened.delete(id);
    renderUsers();
  }

  // Новое подозрительное событие — обновить списки и счётчики.
  on('security', () => { if (box.offsetParent) show(tab); else loadUsers(); });
  // Новый платёж или счёт — обновить «Тарифы», если открыты, и счётчик на кнопке.
  on('billing-admin', () => { billingBadge(); if (box.offsetParent && billTab) billTab.refresh(); });

  return { show: () => show(tab), hide() {}, open: (name) => show(name) };
}
