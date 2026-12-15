// Telegram-бот радара (один на весь радар, токен — в настройках администратора):
//  • вход и регистрация через Telegram: сайт даёт ссылку t.me/<бот>?start=login_…, человек подтверждает вход кнопкой в боте;
//  • привязка Telegram к аккаунту: ссылка t.me/<бот>?start=link_…;
//  • уведомления каждому пользователю в его Telegram.
// Сообщения бот получает сам (getUpdates), поэтому радару не нужен ни домен, ни открытый порт.
import crypto from 'node:crypto';
import { pickLang, LANGS, SOURCE } from '../shared/i18n.js';
import { fmt, tr } from './i18n.js';

const API = process.env.TELEGRAM_API || 'https://api.telegram.org';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const TTL = 5 * 60e3; // ссылка для входа / привязки действует 5 минут

export class TgBot {
  constructor(getToken) {
    this.getToken = getToken;
    this.token = '';
    this.me = null;                       // { id, username, first_name } — когда бот запущен
    this.status = { ok: null, error: '' };
    this.offset = 0;
    this.chats = new Map();               // группы и каналы, куда добавлен бот (для общего чата оповещений)
    this.queue = [];
    this.busy = false;
    this.onCommand = async () => null;    // (команда, параметр, from) → { text, buttons } | null
    this.onCallback = async () => null;   // (data, from) → { toast, edit } | null
    this.onBlocked = () => {};            // (chatId) — пользователь заблокировал бота
  }

  async call(method, params = {}, timeoutMs = 15000) {
    const r = await fetch(`${API}/bot${this.token}/${method}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(params), signal: AbortSignal.timeout(timeoutMs),
    });
    const body = await r.json().catch(() => ({}));
    if (!body.ok) throw Object.assign(new Error(body.description || 'HTTP ' + r.status), { code: body.error_code || r.status, retry: body.parameters?.retry_after });
    return body.result;
  }

  start() {
    this.loop();
    setInterval(() => this.flush(), 50).unref();
  }

  async loop() {
    for (;;) {
      const token = this.getToken() || '';
      if (token !== this.token) { this.token = token; this.me = null; this.offset = 0; this.status = { ok: null, error: '' }; }
      if (!token) { await sleep(3000); continue; }
      try {
        if (!this.me) {
          this.me = await this.call('getMe');
          for (const lang of Object.keys(LANGS)) { // подсказки команд — на языке Telegram у пользователя
            await this.call('setMyCommands', {
              commands: [
                { command: 'start', description: fmt(lang, 'Включить уведомления / помощь') },
                { command: 'stop', description: fmt(lang, 'Выключить уведомления') },
              ],
              ...(lang === SOURCE ? {} : { language_code: lang }),
            }).catch(() => {});
          }
        }
        const ups = await this.call('getUpdates', { offset: this.offset, timeout: 25, allowed_updates: ['message', 'callback_query', 'my_chat_member'] }, 40000);
        this.status = { ok: true, error: '' };
        for (const u of ups) {
          this.offset = u.update_id + 1;
          this.handle(u).catch((e) => console.error('Telegram:', e.message));
        }
      } catch (e) {
        if ((this.getToken() || '') !== this.token) continue; // токен сменили — начинаем заново
        const bad = e.code === 401 || e.code === 404;
        this.status = {
          ok: false,
          error: bad ? 'Неверный токен бота.'
            : e.code === 409 ? 'Бот уже получает сообщения в другой программе или у него включён вебхук. Создайте для радара отдельного бота.'
              : e.message,
        };
        if (bad) this.me = null;
        await sleep(bad ? 30000 : e.code === 409 ? 15000 : 5000);
      }
    }
  }

  async handle(u) {
    if (u.my_chat_member) {
      const c = u.my_chat_member.chat;
      if (c.type !== 'private') {
        const st = u.my_chat_member.new_chat_member?.status;
        if (['member', 'administrator', 'creator'].includes(st)) this.chats.set(c.id, { id: c.id, title: c.title || c.username || String(c.id), type: c.type });
        else this.chats.delete(c.id);
      }
      return;
    }
    if (u.callback_query) {
      const cq = u.callback_query;
      const r = await this.onCallback(cq.data || '', cq.from);
      await this.call('answerCallbackQuery', { callback_query_id: cq.id, text: r?.toast || '' }).catch(() => {});
      if (r?.edit && cq.message) {
        await this.call('editMessageText', { chat_id: cq.message.chat.id, message_id: cq.message.message_id, text: r.edit, parse_mode: 'HTML' }).catch(() => {});
      }
      return;
    }
    const m = u.message;
    if (!m?.chat) return;
    if (m.chat.type !== 'private') { this.chats.set(m.chat.id, { id: m.chat.id, title: m.chat.title || String(m.chat.id), type: m.chat.type }); return; }
    if (!m.text) return;
    const [cmd, payload = ''] = m.text.trim().split(/\s+/, 2);
    const r = await this.onCommand(cmd.replace(/@\w+$/, '').toLowerCase(), payload, m.from);
    if (r) await this.send(m.chat.id, r.text, r.buttons);
  }

  /** Отправить сообщение (HTML). Сообщения уходят по очереди, с учётом ограничений Telegram. */
  send(chatId, text, buttons) {
    if (!this.me) return Promise.reject(new Error('Бот не запущен: проверьте токен в настройках'));
    return new Promise((resolve, reject) => {
      this.queue.push({ params: { chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true, ...(buttons ? { reply_markup: { inline_keyboard: buttons } } : {}) }, resolve, reject });
      if (this.queue.length > 500) this.queue.shift().reject(new Error('очередь переполнена'));
    });
  }

  async flush() {
    if (this.busy || !this.queue.length || !this.me) return;
    this.busy = true;
    const item = this.queue.shift();
    try {
      item.resolve(await this.call('sendMessage', item.params));
    } catch (e) {
      if (e.code === 429 && e.retry) { this.queue.unshift(item); await sleep(e.retry * 1000); }
      else {
        if (e.code === 403) this.onBlocked(item.params.chat_id);
        item.reject(e);
      }
    }
    this.busy = false;
  }

  link(kind, token) { return `https://t.me/${this.me.username}?start=${kind}_${token}`; }
}

/**
 * Вход и привязка через бота. auth — server/auth.js. Возвращает:
 *  create(kind, extra) — новая ссылка (kind: 'login' | 'link'); get(token); take(token).
 */
export function tgFlows(bot, auth, { onLinked = () => {} } = {}) {
  const pending = new Map(); // токен → { kind, uid, created, ip, ua, status: wait|ok|denied, from }
  const cleanup = () => { const now = Date.now(); for (const [t, p] of pending) if (now - p.created > TTL) pending.delete(t); };
  const name = (f) => (f.username ? '@' + f.username : [f.first_name, f.last_name].filter(Boolean).join(' ')) || String(f.id);
  const langOf = (f) => auth.byTg(f.id)?.lang || pickLang([f.language_code]);
  // Всё, что Telegram сообщает боту о человеке. Свой IP Telegram ботам не передаёт — адрес берём у браузера, с которого входят.
  const profile = (f) => ({ provider: 'telegram', id: f.id, name: name(f), username: f.username || null, first: f.first_name || null,
    last: f.last_name || null, tgLang: f.language_code || null, premium: !!f.is_premium });
  const browser = (ua = '') => [/Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : '',
    /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : ''].filter(Boolean).join(', ');

  function live(token, kind) {
    const p = pending.get(token);
    return p && p.kind === kind && Date.now() - p.created < TTL ? p : null;
  }

  bot.onCommand = async (cmd, payload, from) => {
    const lang = langOf(from);
    const T = (k, ...a) => fmt(lang, k, ...a);
    if (cmd === '/start' && payload.startsWith('login_')) {
      const p = live(payload.slice(6), 'login');
      if (!p) return { text: T('Ссылка для входа устарела. Нажмите «Войти через Telegram» на сайте ещё раз.') };
      p.from = { id: from.id, name: name(from), username: from.username, lang, profile: profile(from) };
      const token = payload.slice(6);
      return {
        text: `🔐 <b>${esc(T('Вход в Радар'))}</b>\n${esc(T('Запрос со страницы входа: {0}.', [p.ip, browser(p.ua)].filter(Boolean).join(', ')))}\n\n`
          + esc(T('Если это вы — нажмите «Подтвердить вход». Если вы не открывали сайт, нажмите «Отмена»: возможно, вам прислали чужую ссылку.')),
        buttons: [[{ text: '✅ ' + T('Подтвердить вход'), callback_data: 'ok:' + token }], [{ text: T('Отмена'), callback_data: 'no:' + token }]],
      };
    }
    if (cmd === '/start' && payload.startsWith('link_')) {
      const p = live(payload.slice(5), 'link');
      if (!p) return { text: T('Ссылка для привязки устарела. Нажмите «Привязать Telegram» в настройках радара ещё раз.') };
      try {
        const r = auth.external(profile(from), { ip: p.ip || '', ua: p.ua || '' }, 'link', p.uid);
        p.status = 'ok';
        onLinked(p.uid);
        const ulang = auth.byId(p.uid)?.lang || lang;
        return { text: `✅ ${esc(fmt(ulang, 'Telegram привязан к аккаунту {0}.', r.user.login))}\n`
          + esc(fmt(ulang, 'Сюда будут приходить уведомления радара. Что присылать — в Радаре: Кабинет → Telegram. Выключить уведомления: /stop')) };
      } catch (e) {
        p.status = 'error';
        p.error = e.message;
        return { text: '⚠️ ' + esc(tr(lang, e.message)) };
      }
    }
    const u = auth.byTg(from.id);
    if (u && cmd === '/stop') { auth.setTgNotify(u.id, { on: false }); return { text: esc(T('Уведомления выключены. Включить снова: /start')) }; }
    if (u && cmd === '/start') { auth.setTgNotify(u.id, { on: true }); return { text: esc(T('Уведомления включены для аккаунта {0}. Выключить: /stop', u.login)) }; }
    return { text: esc(T('Это бот радара. Чтобы получать уведомления, откройте Радар → Кабинет → Telegram → «Привязать». Войти на сайт можно кнопкой «Войти через Telegram».')) };
  };

  bot.onCallback = async (data, from) => {
    const [act, token] = data.split(':');
    const p = live(token, 'login');
    const T = (k) => fmt(langOf(from), k);
    if (!p || p.from?.id !== from.id) return { toast: T('Ссылка для входа устарела.'), edit: esc(T('Ссылка для входа устарела. Нажмите «Войти через Telegram» на сайте ещё раз.')) };
    p.status = act === 'ok' ? 'ok' : 'denied';
    return act === 'ok'
      ? { toast: '✅', edit: '✅ ' + esc(T('Вход подтверждён — вернитесь на сайт.')) }
      : { toast: T('Вход отменён'), edit: esc(T('Вход отменён.')) };
  };

  return {
    create(kind, extra = {}) {
      cleanup();
      const token = crypto.randomBytes(16).toString('base64url');
      pending.set(token, { kind, created: Date.now(), status: 'wait', ...extra });
      return { token, url: bot.link(kind, token) };
    },
    get: (token) => (token ? pending.get(token) || null : null),
    take: (token) => pending.delete(token),
  };
}
