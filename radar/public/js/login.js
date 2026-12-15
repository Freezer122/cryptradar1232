// Окно входа и регистрации.
// Регистрация: почта, логин, пароль дважды → код на почту → аккаунт. Вход: логин или почта и пароль, Google или Telegram.
// После успешного входа сервер ставит cookie сессии — переходим в радар.
import { initI18n, langSelect, setLang, lang, locale, t, tf } from './i18n.js';

const $ = (r, root = document) => root.querySelector(`[data-role="${r}"]`);
const form = (s) => document.querySelector(`[data-step="${s}"]`);
const steps = [...document.querySelectorAll('[data-step]')];
const LOGIN_RE = /^[a-zA-Z0-9_.-]{3,32}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const VKEY = 'radar.verify'; // ожидаемый код — переживает перезагрузку страницы (например, пока человек ходил в почту)
let st = { hasUsers: true, registration: true, mail: true, google: false, telegram: null };
let verify = null; // { kind: 'signup' | 'reset', id, email, ttl, resendIn, sentAt }
let tgTimer = null, waitTimer = null;

const errorOf = (s) => form(s)?.querySelector('.auth-error');
const fail = (s, m, field) => { const e = errorOf(s); if (e) e.textContent = m; field?.focus(); };

function setVerify(v) {
  verify = v;
  if (v) sessionStorage.setItem(VKEY, JSON.stringify(v)); else sessionStorage.removeItem(VKEY);
}

function show(s) {
  clearInterval(tgTimer);
  for (const el of steps) el.hidden = el.dataset.step !== s;
  const mode = s === 'register' || (s === 'code' && verify?.kind === 'signup') ? 'register' : 'login';
  document.querySelectorAll('.auth-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
  const entry = s === 'login' || s === 'register';
  $('tabs').hidden = !entry;
  $('social').hidden = !entry || (!st.google && !st.telegram);
  $('social-hint').hidden = !st.registration;
  for (const e of document.querySelectorAll('.auth-error')) e.textContent = '';
  note(s);
  if (s === 'code') renderCode();
  const f = form(s);
  const empty = [...(f?.querySelectorAll('input') || [])].find((i) => !i.closest('[hidden]') && !i.value);
  (empty || f?.querySelector('input'))?.focus();
}

function note(s) {
  const el = $('note');
  let text = '';
  if (!st.hasUsers) {
    text = 'Аккаунтов ещё нет. Первый зарегистрированный пользователь станет администратором: он управляет настройками радара и другими пользователями.';
    if (!st.mail) text += ' Отправка писем ещё не настроена, поэтому код подтверждения для первого аккаунта не нужен — почту можно подтвердить позже в настройках.';
  } else if (s === 'register' && !st.mail) {
    text = 'Регистрация по почте временно недоступна: администратор ещё не настроил отправку писем.'
      + (st.google || st.telegram ? ' Зарегистрироваться можно через Google или Telegram — кнопки ниже.' : '');
  } else if (s === 'login' && !st.registration) {
    text = 'Регистрация новых пользователей закрыта администратором.';
  }
  el.hidden = !text;
  el.textContent = text;
  $('reg-submit').disabled = st.hasUsers && !st.mail;
  $('reg-submit').textContent = !st.hasUsers ? (st.mail ? 'Получить код на почту' : 'Создать аккаунт администратора') : 'Получить код на почту';
}

function renderCode() {
  const reset = verify?.kind === 'reset';
  $('reset-fields').hidden = !reset;
  $('code-text').textContent = reset
    ? `Если аккаунт с почтой ${verify.email} существует, мы отправили на неё код. Введите его и новый пароль — код действует ${verify.ttl || 15} мин.`
    : `Мы отправили код на ${verify.email}. Введите его ниже — код действует ${verify.ttl || 15} мин.`;
  $('code-submit').textContent = reset ? 'Сменить пароль и войти' : 'Подтвердить и войти';
  document.querySelector('[data-act="back"]').textContent = reset ? 'Другая почта' : 'Изменить данные';
  tickResend();
}

function tickResend() {
  clearInterval(waitTimer);
  const link = document.querySelector('[data-act="resend"]'), wait = $('resend-wait');
  const upd = () => {
    const left = Math.ceil(((verify?.sentAt || 0) + (verify?.resendIn || 60) * 1000 - Date.now()) / 1000);
    link.classList.toggle('off', left > 0);
    wait.textContent = left > 0 ? `(через ${left} с)` : '';
    if (left <= 0) clearInterval(waitTimer);
  };
  upd();
  waitTimer = setInterval(upd, 1000);
}

/** Текст ошибки; бан — со сроком по местному времени и причиной. */
function errText(body, status) {
  const b = body.ban;
  if (!b) return body.error || 'Ошибка ' + status;
  const when = b.until ? new Date(b.until).toLocaleString(locale(), { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
  // Причину пишет администратор — её не переводим, переводим только сам текст сообщения.
  return [t(b.ip ? 'Вход и регистрация с вашего адреса заблокированы администратором.' : 'Аккаунт заблокирован администратором.'),
    when ? tf('Срок: до {0}.', when) : t('Навсегда.'), b.reason ? tf('Причина: {0}', b.reason) : ''].filter(Boolean).join(lang === 'zh' ? '' : ' ');
}

/** POST на сервер; ошибка показывается в шаге s. Возвращает ответ или null. */
async function call(url, data, s) {
  const btn = form(s)?.querySelector('[type="submit"]');
  if (btn) btn.disabled = true;
  try {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(errText(body, r.status));
    return body;
  } catch (err) {
    fail(s, err.message === 'Failed to fetch' ? 'Нет связи с радаром — он запущен?' : err.message);
    return null;
  } finally {
    if (btn) btn.disabled = s === 'register' && st.hasUsers && !st.mail;
  }
}

function enter() {
  setVerify(null);
  location.replace('/' + (location.hash || ''));
}

// ---------- Вход ----------
form('login').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target, login = f.login.value.trim(), password = f.password.value;
  if (!login) return fail('login', 'Введите логин или почту.', f.login);
  if (!password) return fail('login', 'Введите пароль.', f.password);
  if (await call('/api/auth/login', { login, password }, 'login')) enter();
});

// ---------- Регистрация ----------
form('register').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target, email = f.email.value.trim(), login = f.login.value.trim(), password = f.password.value;
  if (!EMAIL_RE.test(email)) return fail('register', 'Укажите почту в виде name@example.com.', f.email);
  if (!LOGIN_RE.test(login)) return fail('register', 'Логин: от 3 до 32 символов — латинские буквы, цифры, точка, дефис или подчёркивание.', f.login);
  if (password.length < 8) return fail('register', 'Пароль должен быть не короче 8 символов.', f.password);
  if (password.toLowerCase() === login.toLowerCase()) return fail('register', 'Пароль не должен совпадать с логином.', f.password);
  if (password !== f.password2.value) return fail('register', 'Пароли не совпадают.', f.password2);
  const r = await call('/api/auth/register', { email, login, password, lang }, 'register');
  if (!r) return;
  if (!r.verify) return enter(); // первый аккаунт без настроенной почты — создан сразу
  setVerify({ kind: 'signup', ...r.verify, sentAt: Date.now() });
  form('code').code.value = '';
  show('code');
});

// ---------- Код из письма ----------
const codeForm = form('code');
codeForm.code.addEventListener('input', () => {
  codeForm.code.value = codeForm.code.value.replace(/\D/g, '').slice(0, 6);
  if (codeForm.code.value.length === 6 && verify?.kind === 'signup') codeForm.requestSubmit();
});
codeForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target, code = f.code.value.trim();
  if (!/^\d{6}$/.test(code)) return fail('code', 'Введите 6 цифр из письма.', f.code);
  if (verify.kind === 'reset') {
    if (f.password.value.length < 8) return fail('code', 'Пароль должен быть не короче 8 символов.', f.password);
    if (f.password.value !== f.password2.value) return fail('code', 'Пароли не совпадают.', f.password2);
    if (await call('/api/auth/reset', { id: verify.id, code, password: f.password.value }, 'code')) enter();
  } else if (await call('/api/auth/verify', { id: verify.id, code }, 'code')) enter();
});
codeForm.addEventListener('click', async (e) => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (!act) return;
  e.preventDefault();
  if (act === 'back') { const k = verify?.kind; setVerify(null); show(k === 'reset' ? 'forgot' : 'register'); }
  if (act === 'resend' && !e.target.classList.contains('off')) {
    const r = await call('/api/auth/resend', { id: verify.id }, 'code');
    if (r) { setVerify({ ...verify, sentAt: Date.now(), resendIn: r.resendIn }); tickResend(); fail('code', ''); $('resend-wait').textContent = '✓'; }
  }
});

// ---------- Забыли пароль ----------
form('forgot').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target, email = f.email.value.trim();
  if (!EMAIL_RE.test(email)) return fail('forgot', 'Укажите почту в виде name@example.com.', f.email);
  const r = await call('/api/auth/forgot', { email, lang }, 'forgot');
  if (!r) return;
  setVerify({ kind: 'reset', ...r.verify, sentAt: Date.now() });
  codeForm.reset();
  show('code');
});

// ---------- Telegram ----------
$('telegram').addEventListener('click', async () => {
  const r = await call('/api/auth/telegram', { lang }, 'login');
  if (!r) return;
  show('telegram');
  $('tg-bot').textContent = '@' + r.bot;
  $('tg-open').href = r.url;
  $('tg-status').textContent = 'Ждём подтверждения…';
  const started = Date.now();
  tgTimer = setInterval(async () => {
    if (Date.now() - started > 5 * 60e3) { clearInterval(tgTimer); return fail('telegram', 'Время ожидания вышло — нажмите «Войти через Telegram» ещё раз.'); }
    try {
      const res = await fetch('/api/auth/telegram');
      const b = await res.json().catch(() => ({}));
      if (!res.ok) { clearInterval(tgTimer); return fail('telegram', errText(b, res.status)); }
      if (b.status === 'ok') { clearInterval(tgTimer); $('tg-status').textContent = '✅'; enter(); }
      else if (b.status === 'denied') { clearInterval(tgTimer); $('tg-status').textContent = ''; fail('telegram', 'Вход отменён в Telegram.'); }
      else if (b.status === 'expired') { clearInterval(tgTimer); $('tg-status').textContent = ''; fail('telegram', 'Ссылка для входа устарела — нажмите «Войти через Telegram» ещё раз.'); }
    } catch {}
  }, 2000);
});

// ---------- Общее ----------
document.querySelector('.auth-tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-mode]');
  if (b && !b.disabled) { setVerify(null); show(b.dataset.mode); }
});
document.addEventListener('click', (e) => {
  const go = e.target.closest('[data-go]');
  if (go) { e.preventDefault(); if (go.dataset.go === 'login') setVerify(null); show(go.dataset.go); }
  const eye = e.target.closest('[data-role="eye"]');
  if (eye) {
    const f = eye.closest('form');
    const showPass = eye.closest('.pass-wrap').querySelector('input').type === 'password';
    for (const i of f.querySelectorAll('input[name^="password"]')) i.type = showPass ? 'text' : 'password';
    eye.classList.toggle('on', showPass);
    eye.title = showPass ? 'Скрыть пароль' : 'Показать пароль';
  }
});

(async () => {
  await initI18n();
  $('lang-box').innerHTML = langSelect();
  $('lang-box').addEventListener('change', (e) => setLang(e.target.value, false));
  try { st = { ...st, ...(await (await fetch('/api/auth/state')).json()) }; } catch {}
  const reg = document.querySelector('[data-mode="register"]');
  reg.disabled = !st.registration;
  reg.title = st.registration ? '' : 'Регистрация закрыта администратором';
  $('google').hidden = !st.google;
  $('google').href = `/api/auth/google?lang=${lang}`;
  $('telegram').hidden = !st.telegram;
  try { verify = JSON.parse(sessionStorage.getItem(VKEY) || 'null'); } catch { verify = null; }
  const params = new URLSearchParams(location.search);
  $('back').href = '/' + location.hash; // посмотреть сайт без входа — в тот же раздел
  if (verify?.id) show('code');
  else show(!st.hasUsers || (params.get('mode') === 'register' && st.registration) ? 'register' : 'login');
  if (params.get('error')) {
    fail(verify?.id ? 'code' : st.hasUsers ? 'login' : 'register', params.get('error'));
    history.replaceState(null, '', '/login' + location.hash);
  }
})();
