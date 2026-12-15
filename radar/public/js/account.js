// Вид «Кабинет»: профиль (почта, язык, тема, Google), безопасность (пароль, входы), Telegram (привязка, уведомления,
// свой чат или канал), подписка (тариф и история оплат) и партнёрская программа (ссылка, начисления, вывод).
import { state, get, post, on, logout, locked } from './state.js';
import { langSelect, setLang, lang } from './i18n.js';
import { themeCards, setTheme } from './theme.js';
import { escHtml, fmtDate, METHOD, browserOf } from './util.js';
import { planName, statusLabel, txLink, left, payAmount, money } from './plans.js';

const TABS = [
  ['profile', 'Профиль', '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/>'],
  ['security', 'Безопасность', '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M9 12l2 2 4-4"/>'],
  ['telegram', 'Telegram', '<path d="M21 4L3 11l6 2 2 6 3-4 5 4z"/><path d="M9 13l8-6"/>'],
  ['plan', 'Подписка', '<rect x="3" y="6" width="18" height="13" rx="2"/><path d="M3 10h18M7 15h4"/>'],
  ['ref', 'Партнёрская программа', '<circle cx="8" cy="9" r="3"/><circle cx="17" cy="9" r="3"/><path d="M2 20c0-3 3-5 6-5s6 2 6 5M14 15c3 0 8 1 8 5"/>'],
];
const icon = (p) => `<svg viewBox="0 0 24 24" class="ico" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${p}</svg>`;
const NOTIFY = [['price', 'Мои алерты на цену и линии'], ['formation', 'Новые сделки по сигналам'], ['result', 'Ход сделок: тейки, стоп, итог'],
  ['listing', 'Листинги'], ['density', 'Плотности'], ['spike', 'Всплески объёма'], ['move', 'Резкие движения']];
const CHAT_MODES = [['both', 'в личные сообщения и в этот чат'], ['chat', 'только в этот чат'], ['dm', 'только в личные сообщения']];
const LEVEL = { admin: 'администратор', paid: 'полный доступ', trial: 'пробный доступ', free: 'бесплатный доступ', off: 'всё открыто' };
const PAYOUT_STATUS = { pending: ['ждёт выплаты', 'warn'], paid: ['выплачено', 'up'], rejected: ['отклонено', 'down'], spent: ['оплата тарифа', 'blue'] };

export function initAccount(root) {
  const box = root.querySelector('[data-role="account"]');
  let tab = localStorage.getItem('radar.accTab') || 'profile';
  let acc = null, bill = null, ref = null, emailVerify = null, tgPoll = null, visible = false;
  const $ = (r) => box.querySelector(`[data-role="${r}"]`);
  const say = (r, t) => { const el = $(r); if (el) el.textContent = t; };
  const yes = (t) => `<span class="up">${t}</span>`, no = (t) => `<span class="muted">${t}</span>`;

  box.innerHTML = `<div class="acc-layout">
    <aside class="acc-nav" data-role="acc-nav"></aside>
    <section class="acc-main" data-role="acc-main"><p class="muted">Загрузка…</p></section></div>`;

  async function load(sub = tab) {
    tab = TABS.some(([k]) => k === sub) ? sub : 'profile';
    localStorage.setItem('radar.accTab', tab);
    try {
      [acc, bill] = await Promise.all([get('/api/account'), tab === 'plan' || !bill ? get('/api/billing') : bill]);
      if (tab === 'ref') ref = await get('/api/ref');
    } catch (err) { $('acc-main').innerHTML = `<p class="down">Ошибка: ${escHtml(err.message)}</p>`; return; }
    render();
  }

  function nav() {
    const a = acc, b = a.billing || {};
    const lvl = b.level || 'off';
    $('acc-nav').innerHTML = `<div class="acc-who">
        <div class="avatar" translate="no">${escHtml(a.login.slice(0, 1).toUpperCase())}</div>
        <div><b translate="no">${escHtml(a.login)}</b><div class="lvl lvl-${lvl}">${LEVEL[lvl] || lvl}${b.until ? ` · ${left(b.until)}` : ''}</div></div>
      </div>
      <nav>${TABS.map(([k, l, ic]) => `<button data-acctab="${k}" class="${k === tab ? 'on' : ''}">${icon(ic)}<span>${l}</span></button>`).join('')}</nav>
      <button class="btn ghost small block" data-acc="logout">Выйти из аккаунта</button>`;
  }

  function render() {
    nav();
    const main = $('acc-main');
    main.innerHTML = tab === 'profile' ? profile() : tab === 'security' ? security() : tab === 'telegram' ? telegram() : tab === 'plan' ? plan() : partner();
  }

  // ---------- Профиль ----------
  function profile() {
    const a = acc, ig = a.integrations;
    return `<h2>Профиль</h2>
      <div class="card">
        <div class="kv">
          <span>Логин</span><b translate="no">${escHtml(a.login)}</b><span></span>
          <span>Роль</span><span>${a.role === 'admin' ? 'администратор — меняет общие настройки радара и управляет пользователями' : 'пользователь'}</span><span></span>
          <span>Аккаунт создан</span><span>${fmtDate(a.created)}</span><span></span>
          <span>Почта</span>
          <span>${a.email ? `<b translate="no">${escHtml(a.email)}</b> ${a.emailOk ? yes('✓ подтверждена') : no('не подтверждена')}` : no('не указана')}</span>
          <span><button class="btn ghost small" data-acc="email-edit">${a.email ? (a.emailOk ? 'Изменить' : 'Подтвердить') : 'Указать'}</button></span>
          ${ig.google || a.google ? `<span>Google</span>
            <span>${a.google ? `${yes('✓ привязан')} <span translate="no">${escHtml(a.google.email || '')}</span>` : no('не привязан')}</span>
            <span>${a.google ? '<button class="btn ghost small" data-acc="unlink-google">Отвязать</button>' : '<button class="btn ghost small" data-acc="link-google">Привязать</button>'}</span>` : ''}
          <span>Язык</span><span>${langSelect('lang-select inline')}</span><span></span>
        </div>
        ${a.email && a.emailOk ? '' : '<p class="ro-note">Укажите и подтвердите почту — по ней можно восстановить пароль.</p>'}
        <div class="acc-email" data-role="email-form" hidden>
          <div class="fields">
            <label class="field">Новая почта<input type="email" data-role="email-new" value="${escHtml(a.email || '')}" autocomplete="email"></label>
            <label class="field" data-role="email-code-f" hidden>Код из письма<input type="text" inputmode="numeric" maxlength="6" data-role="email-code" autocomplete="one-time-code"></label>
          </div>
          <div class="row-btns">
            <button class="btn ghost small" data-acc="email-send">Отправить код</button>
            <button class="btn small" data-acc="email-verify" hidden>Подтвердить</button>
            <span class="muted" data-role="email-msg"></span>
          </div>
        </div>
      </div>
      <div class="card"><h3>Тема оформления</h3><p class="muted">Запоминается в аккаунте — на другом устройстве будет та же.</p>${themeCards()}</div>
      <p class="muted">Рисунки на графиках и алерты на цену у каждого аккаунта свои. Колонки, подсветка и звук — в «Настройках».</p>`;
  }

  // ---------- Безопасность ----------
  function security() {
    const a = acc;
    return `<h2>Безопасность</h2>
      <div class="card"><h3>${a.hasPassword ? 'Сменить пароль' : 'Задать пароль'}</h3>
        ${a.hasPassword ? '' : '<p class="muted">Сейчас вход только через Google или Telegram. Задайте пароль, чтобы входить и по логину.</p>'}
        <div class="fields">
          ${a.hasPassword ? '<label class="field">Текущий пароль<input type="password" data-pw="old" autocomplete="current-password"></label>' : ''}
          <label class="field">Новый пароль (от 8 символов)<input type="password" data-pw="new" autocomplete="new-password"></label>
          <label class="field">Новый пароль ещё раз<input type="password" data-pw="new2" autocomplete="new-password"></label>
        </div>
        <div class="row-btns"><button class="btn" data-acc="password">${a.hasPassword ? 'Сменить пароль' : 'Задать пароль'}</button><span class="muted" data-role="pw-msg"></span></div>
        <p class="muted">После смены пароля на других устройствах нужно будет войти заново.</p>
      </div>
      <div class="card"><h3>Другие устройства</h3>
        <p>Если вы входили с чужого компьютера или видите незнакомый вход ниже — завершите все остальные входы.</p>
        <div class="row-btns"><button class="btn ghost" data-acc="logout-others">Выйти на других устройствах</button><span class="muted" data-role="lo-msg"></span></div>
      </div>
      <div class="card"><h3>Последние входы</h3>
        <div class="users-wrap"><table class="users"><thead><tr><th>Когда</th><th>Как</th><th>IP</th><th>Браузер</th></tr></thead><tbody>
        ${a.logins.map((l) => `<tr class="${l.ok ? '' : 'off'}"><td>${fmtDate(l.at)}</td><td>${l.ok ? METHOD[l.method] || l.method : '<span class="down">неверный пароль</span>'}</td>
          <td translate="no">${escHtml(l.ip || '—')}</td><td>${escHtml(browserOf(l.ua))}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">Входов пока нет.</td></tr>'}
        </tbody></table></div>
        <p class="muted">Видите вход, который делали не вы, — смените пароль и нажмите «Выйти на других устройствах».</p>
      </div>`;
  }

  // ---------- Telegram ----------
  function telegram() {
    const a = acc, ig = a.integrations;
    if (!ig.telegram && !a.telegram) return `<h2>Telegram</h2><div class="card"><p class="muted">Telegram-бот ещё не настроен администратором — привязать Telegram пока нельзя.</p></div>`;
    const c = a.tgChat;
    return `<h2>Telegram</h2>
      <div class="card"><h3>Аккаунт Telegram</h3>
        <div class="kv"><span>Статус</span>
          <span>${a.telegram ? `${yes('✓ привязан')} <span translate="no">${escHtml(a.telegram.name || '')}${a.telegram.username ? ' @' + escHtml(a.telegram.username) : ''}</span>` : no('не привязан')}</span>
          <span>${a.telegram ? '<button class="btn ghost small" data-acc="unlink-telegram">Отвязать</button>' : '<button class="btn small" data-acc="link-telegram">Привязать</button>'}</span>
          ${ig.telegram ? `<span>Бот</span><span translate="no">@${escHtml(ig.telegram)}</span><span></span>` : ''}</div>
        <div data-role="tg-link-msg" class="muted"></div>
        <p class="muted">Через бота можно входить в радар без пароля и получать уведомления.</p>
      </div>
      ${a.telegram ? `
      <div class="card"><h3>Уведомления</h3>
        ${locked('telegram') ? '<p class="warn">🔒 Уведомления в Telegram — в полном доступе. Сейчас бот присылает только сообщения о входе и об оплате. <a href="#plans" data-go-plans>Открыть доступ</a></p>' : ''}
        <div class="checks">
          <label><input type="checkbox" data-notify="on" ${a.telegram.notify.on ? 'checked' : ''}> <b>Уведомления включены</b></label>
          ${NOTIFY.filter(([k]) => !['formation', 'result'].includes(k) || !locked('signals') || state.user?.role === 'admin').map(([k, l]) => `<label><input type="checkbox" data-notify="${k}" ${a.telegram.notify[k] ? 'checked' : ''}> ${l}</label>`).join('')}
          ${a.role === 'admin' ? `<label><input type="checkbox" data-notify="security" ${a.telegram.notify.security !== false ? 'checked' : ''}> Подозрительные входы пользователей</label>` : ''}
        </div>
        <div class="row-btns"><button class="btn ghost small" data-acc="tgtest">Отправить тест</button><span class="muted" data-role="tg-msg"></span></div>
        <p class="muted">Какие плотности, всплески и движения вообще ищет радар, задаёт администратор. Выключить уведомления можно и в самом боте командой /stop.</p>
      </div>
      <div class="card"><h3>Свой чат или канал</h3>
        <p>Уведомления можно присылать не только в личные сообщения, но и в вашу группу или канал — например, чтобы их видела команда.</p>
        ${c ? `<div class="kv"><span>Чат</span><b translate="no">${escHtml(c.title)}</b><span><button class="btn danger small" data-acc="tgchat-remove">Отключить</button></span>
            <span>Куда присылать</span><span><select data-role="tgchat-mode">${CHAT_MODES.map(([v, l]) => `<option value="${v}" ${c.mode === v ? 'selected' : ''}>${l}</option>`).join('')}</select></span><span></span></div>`
          : `<ol class="muted steps">
              <li>Добавьте бота <b translate="no">@${escHtml(ig.telegram || '')}</b> в группу или канал (в канал — администратором с правом публикации).</li>
              <li>Вставьте ниже @имя канала, ссылку t.me или числовой ID чата и нажмите «Подключить».</li>
              <li>Подключить можно только чат, где вы сами администратор.</li></ol>
            <div class="form-row"><input data-role="tgchat" placeholder="@channel или -1001234567890" spellcheck="false" translate="no">
              <select data-role="tgchat-mode">${CHAT_MODES.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>
              <button class="btn" data-acc="tgchat-add">Подключить</button></div>`}
        <p class="muted" data-role="tgchat-msg"></p>
      </div>` : ''}`;
  }

  // ---------- Подписка ----------
  function plan() {
    const a = bill.access, h = bill.history;
    const st = a.level === 'paid' ? `Полный доступ («${planName(a.plan)}») до ${fmtDate(a.until)} — осталось ${left(a.until)}`
      : a.level === 'trial' ? `Пробный доступ до ${fmtDate(a.until)} — осталось ${left(a.until)}`
      : a.level === 'admin' ? 'Администратор — полный доступ без оплаты' : a.level === 'off' ? 'Тарифы выключены — всё открыто' : 'Бесплатный доступ: часть разделов закрыта';
    return `<h2>Подписка</h2>
      <div class="card sub-card lvl-${a.level}"><div><div class="muted">Сейчас</div><div class="sub-st">${st}</div></div>
        ${bill.enabled && a.level !== 'admin' ? `<button class="btn" data-go-plans>${a.level === 'paid' ? 'Продлить' : 'Открыть полный доступ'}</button>` : ''}</div>
      ${bill.balance > 0 ? `<p class="muted">На партнёрском балансе $${money(bill.balance)} — им можно оплатить тариф («С баланса» в способах оплаты).</p>` : ''}
      <div class="card"><h3>История оплат</h3>
        ${h.length ? `<div class="users-wrap"><table class="users"><thead><tr><th>Когда</th><th>Тариф</th><th>Сумма</th><th>Статус</th><th>Активен до</th><th>Транзакция</th></tr></thead><tbody>
          ${h.map((p) => { const [l, c] = statusLabel(p.status); return `<tr><td>${fmtDate(p.paid_at || p.created)}</td>
            <td>${p.status === 'revoked' ? '—' : `${planName(p.plan)} · ${p.days} дн.`}${p.promo ? ` <span class="muted" translate="no">${escHtml(p.promo)}</span>` : ''}</td>
            <td translate="no">${p.network === 'balance' ? `$${p.usd} <span class="muted">баланс</span>` : payAmount(p)}${p.net ? ` <span class="muted">${escHtml(p.net)}</span>` : ''}</td>
            <td class="${c}">${l}</td><td>${p.until ? fmtDate(p.until) : '—'}</td><td>${txLink(p.txid, p.txUrl)}</td></tr>`; }).join('')}
        </tbody></table></div>` : '<p class="muted">Оплат пока не было.</p>'}
      </div>`;
  }

  // ---------- Партнёрская программа ----------
  function partner() {
    const r = ref;
    if (!r.enabled) return `<h2>Партнёрская программа</h2><div class="card"><p class="muted">Партнёрская программа сейчас выключена администратором.</p></div>`;
    const link = `${location.origin}/?ref=${r.code}`;
    const canOut = r.balance >= r.minPayout && r.balance > 0 && !r.pending;
    return `<h2>Партнёрская программа</h2>
      <div class="card ref-hero">
        <div><div class="ref-pct">${r.pct}%</div><div>с ${r.firstOnly ? 'первой оплаты' : 'каждой оплаты'} приглашённых вами пользователей</div></div>
        <div class="ref-link"><div class="field">Ваша ссылка</div>
          <div class="form-row"><input readonly value="${escHtml(link)}" data-role="ref-link" translate="no"><button class="btn" data-acc="copy-ref">Скопировать</button></div>
          <span class="muted small" data-role="ref-msg"></span></div>
      </div>
      <div class="adm-stats">
        <div class="sbox"><span>Переходов по ссылке</span><b>${r.clicks}</b></div>
        <div class="sbox"><span>Зарегистрировались</span><b>${r.invited}</b></div>
        <div class="sbox"><span>Оплатили</span><b>${r.paying}</b></div>
        <div class="sbox up"><span>Заработано</span><b>$${money(r.earned)}</b></div>
        <div class="sbox"><span>Выведено и потрачено</span><b>$${money(r.withdrawn)}</b></div>
        <div class="sbox big"><span>На балансе</span><b>$${money(r.balance)}</b></div>
      </div>
      <div class="card"><h3>Как это работает</h3>
        <ol class="steps">
          <li>Поделитесь ссылкой — в чате, канале или с друзьями.</li>
          <li>Человек переходит по ней и регистрируется в течение 30 дней — он становится вашим рефералом.</li>
          <li>С каждой его оплаты в криптовалюте вам начисляется ${r.pct}% на партнёрский баланс.</li>
          <li>Баланс можно вывести в USDT или USDC (от $${money(r.minPayout)}) либо оплатить им свой тариф.</li>
        </ol>
        <p class="muted small">Не засчитываются: регистрация с вашего же адреса IP, активация промокода на бесплатные дни и оплата с партнёрского баланса.</p>
      </div>
      <div class="card"><h3>Вывод</h3>
        ${r.pending ? `<p class="warn">Заявка на $${money(r.pending)} ждёт выплаты — администратор переведёт деньги вручную.</p>` : ''}
        ${canOut ? `<div class="fields">
            <label class="field">Сумма, $<input type="number" min="${r.minPayout}" max="${r.balance}" step="0.01" data-role="po-amount" value="${r.balance}"></label>
            <label class="field">Монета и сеть<select data-role="po-method">${r.payoutMethods.map((m) => `<option value="${m.id}">${m.coin} · ${escHtml(m.net)}</option>`).join('')}</select></label>
            <label class="field wide">Адрес вашего кошелька<input data-role="po-address" spellcheck="false" translate="no" placeholder="адрес в выбранной сети"></label>
          </div>
          <div class="row-btns"><button class="btn" data-acc="payout">Вывести</button><span class="muted" data-role="po-msg"></span></div>
          <p class="muted small">Проверьте сеть и адрес: перевод в другой сети потеряется.</p>`
        : !r.pending ? `<p class="muted">Вывод доступен от $${money(r.minPayout)}. Сейчас на балансе $${money(r.balance)}.</p>` : ''}
        ${r.balance > 0 ? '<div class="row-btns"><button class="btn ghost" data-acc="pay-balance">Оплатить тариф с баланса</button></div>' : ''}
        ${r.payouts.length ? `<div class="users-wrap"><table class="users"><thead><tr><th>Когда</th><th>Сумма</th><th>Куда</th><th>Статус</th><th>Транзакция</th></tr></thead><tbody>
          ${r.payouts.map((p) => { const [l, c] = PAYOUT_STATUS[p.status] || [p.status, '']; const m = r.payoutMethods.find((x) => x.id === p.method);
            return `<tr><td>${fmtDate(p.at)}</td><td>$${money(p.amount)}</td><td translate="no">${p.method === 'balance' ? `<span class="muted">${escHtml(p.note || '')}</span>` : `${m ? `${m.coin} · ${escHtml(m.net)}` : escHtml(p.method)}<div class="sub">${escHtml(p.address || '')}</div>`}</td>
              <td class="${c}">${l}${p.status === 'rejected' && p.note ? `<div class="sub">${escHtml(p.note)}</div>` : ''}</td><td translate="no" class="ua">${escHtml(p.txid || '—')}</td></tr>`; }).join('')}
        </tbody></table></div>` : ''}
      </div>
      <div class="card"><h3>Рефералы и начисления</h3>
        ${r.rewards.length ? `<div class="users-wrap"><table class="users"><thead><tr><th>Когда</th><th>Пользователь</th><th>Оплата</th><th>Процент</th><th>Начислено</th></tr></thead><tbody>
          ${r.rewards.map((w) => `<tr><td>${fmtDate(w.at)}</td><td translate="no">${escHtml(w.from)}</td><td>$${money(w.base)}</td><td>${w.pct}%</td><td class="${w.status === 'ok' ? 'up' : 'muted'}">$${money(w.amount)}</td></tr>`).join('')}
        </tbody></table></div>` : '<p class="muted">Начислений пока нет.</p>'}
        ${r.referrals.length ? `<details><summary>Приглашённые пользователи — ${r.invited}</summary><div class="users-wrap"><table class="users"><thead><tr><th>Логин</th><th>Регистрация</th><th>Принёс</th></tr></thead><tbody>
          ${r.referrals.map((x) => `<tr><td translate="no">${escHtml(x.login)}</td><td>${fmtDate(x.created)}</td><td>$${money(x.earned)}</td></tr>`).join('')}</tbody></table></div></details>` : ''}
        <p class="muted small">Логины рефералов скрыты — видны только первые буквы.</p>
      </div>`;
  }

  // ---------- Действия ----------
  box.addEventListener('change', async (e) => {
    const t = e.target;
    if (t.dataset.role === 'lang') return setLang(t.value);
    if (t.dataset.notify) {
      try { acc = { ...acc, ...(await post('/api/account/notify', { [t.dataset.notify]: t.checked })) }; } catch (err) { t.checked = !t.checked; alert(err.message); }
      return;
    }
    if (t.dataset.role === 'tgchat-mode' && acc.tgChat) {
      try { acc = { ...acc, ...(await post('/api/account/tgchat', { mode: t.value })) }; say('tgchat-msg', 'Сохранено ✓'); } catch (err) { say('tgchat-msg', 'Ошибка: ' + err.message); }
    }
  });

  box.addEventListener('click', async (e) => {
    const nt = e.target.closest('[data-acctab]');
    if (nt) { tab = nt.dataset.acctab; return load(tab); }
    const th = e.target.closest('[data-theme-pick]');
    if (th) return setTheme(th.dataset.themePick);
    const b = e.target.closest('[data-acc]');
    if (b) action(b.dataset.acc, b);
  });

  async function action(act, btn) {
    try {
      if (act === 'logout') return logout();
      if (act === 'email-edit') { const f = $('email-form'); f.hidden = !f.hidden; if (!f.hidden) $('email-new').focus(); return; }
      if (act === 'email-send') {
        say('email-msg', 'Отправляю…');
        const r = await post('/api/account/email', { email: $('email-new').value.trim() });
        emailVerify = r.verify;
        $('email-code-f').hidden = false;
        box.querySelector('[data-acc="email-verify"]').hidden = false;
        btn.textContent = 'Отправить ещё раз';
        say('email-msg', `Код отправлен на ${r.verify.email}. Он действует ${r.verify.ttl} мин.`);
        $('email-code').focus();
        return;
      }
      if (act === 'email-verify') {
        if (!emailVerify) return;
        await post('/api/account/email/verify', { id: emailVerify.id, code: $('email-code').value.trim() });
        emailVerify = null;
        return load();
      }
      if (act === 'unlink-google' || act === 'unlink-telegram') {
        if (!confirm(`Отвязать ${act === 'unlink-google' ? 'Google' : 'Telegram'} от аккаунта?`)) return;
        await post('/api/account/unlink', { provider: act.slice(7) });
        return load();
      }
      if (act === 'link-google') { location.href = `/api/auth/google?mode=link&lang=${lang}`; return; }
      if (act === 'link-telegram') {
        const r = await post('/api/account/telegram', {});
        window.open(r.url, '_blank', 'noopener');
        $('tg-link-msg').innerHTML = `Откройте Telegram и нажмите «Start» в боте. Ждём… <a href="${escHtml(r.url)}" target="_blank" rel="noopener">Открыть Telegram</a>`;
        clearInterval(tgPoll);
        const started = Date.now();
        tgPoll = setInterval(async () => {
          const s = await get('/api/account/telegram?token=' + encodeURIComponent(r.token)).catch(() => ({ status: 'wait' }));
          if (s.status === 'ok') { clearInterval(tgPoll); load(); }
          else if (s.status === 'error') { clearInterval(tgPoll); say('tg-link-msg', 'Ошибка: ' + s.error); }
          else if (s.status === 'expired' || Date.now() - started > 5 * 60e3) { clearInterval(tgPoll); say('tg-link-msg', 'Ссылка устарела — нажмите «Привязать» ещё раз.'); }
        }, 2000);
        return;
      }
      if (act === 'tgtest') { say('tg-msg', 'Отправляю…'); await post('/api/account/tgtest', {}); say('tg-msg', 'Отправлено — проверьте Telegram ✓'); return; }
      if (act === 'tgchat-add') {
        const chat = $('tgchat').value.trim();
        if (!chat) return $('tgchat').focus();
        say('tgchat-msg', 'Проверяю чат…');
        acc = { ...acc, ...(await post('/api/account/tgchat', { chat, mode: $('tgchat-mode').value })) };
        render();
        return say('tgchat-msg', 'Чат подключён — бот написал в него ✓');
      }
      if (act === 'tgchat-remove') {
        if (!confirm('Отключить свой чат? Уведомления будут приходить только в личные сообщения.')) return;
        acc = { ...acc, ...(await post('/api/account/tgchat', { remove: true })) };
        return render();
      }
      if (act === 'password') {
        const v = (k) => box.querySelector(`[data-pw="${k}"]`)?.value || '';
        if (v('new').length < 8) return say('pw-msg', 'Новый пароль должен быть не короче 8 символов.');
        if (v('new') !== v('new2')) return say('pw-msg', 'Новые пароли не совпадают.');
        await post('/api/auth/password', { old: v('old'), password: v('new') });
        box.querySelectorAll('[data-pw]').forEach((el) => { el.value = ''; });
        say('pw-msg', 'Пароль сохранён ✓');
        if (!acc.hasPassword) load();
        return;
      }
      if (act === 'logout-others') { await post('/api/account/logout-others', {}); return say('lo-msg', 'Остальные входы завершены ✓'); }
      if (act === 'copy-ref') {
        const inp = $('ref-link');
        await navigator.clipboard?.writeText(inp.value).catch(() => { inp.select(); document.execCommand('copy'); });
        return say('ref-msg', 'Ссылка скопирована ✓');
      }
      if (act === 'payout') {
        const amount = +$('po-amount').value, address = $('po-address').value.trim(), method = $('po-method').value;
        if (!address) return $('po-address').focus();
        const m = ref.payoutMethods.find((x) => x.id === method);
        if (!confirm(`Вывести $${money(amount)} в ${m.coin} (${m.net}) на адрес ${address}? Проверьте сеть: перевод в другой сети потеряется.`)) return;
        ref = await post('/api/ref/payout', { amount, method, address });
        render();
        return say('po-msg', 'Заявка отправлена ✓');
      }
      if (act === 'pay-balance') {
        localStorage.setItem('radar.pay', JSON.stringify({ ...JSON.parse(localStorage.getItem('radar.pay') || '{}'), method: 'balance' }));
        location.hash = '#plans';
        return;
      }
    } catch (err) {
      const where = { 'email-send': 'email-msg', 'email-verify': 'email-msg', tgtest: 'tg-msg', 'link-telegram': 'tg-link-msg', 'tgchat-add': 'tgchat-msg', 'tgchat-remove': 'tgchat-msg',
        password: 'pw-msg', 'logout-others': 'lo-msg', payout: 'po-msg' }[act];
      if (where && $(where)) say(where, 'Ошибка: ' + err.message);
      else alert(err.message);
    }
  }

  // Telegram привязали в боте, оплата или выплата — обновить.
  on('account', () => { if (visible) load(); });
  on('billing', () => { if (visible) load(); });
  on('ref', () => { if (visible && tab === 'ref') load(); });

  return {
    show() { visible = true; load(); },
    hide() { visible = false; clearInterval(tgPoll); },
    open(sub) { tab = sub; if (visible) load(sub); else localStorage.setItem('radar.accTab', sub); },
  };
}
