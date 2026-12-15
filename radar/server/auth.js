// Регистрация, вход и сессии.
// Регистрация по почте: почта, логин, пароль → на почту приходит код → аккаунт создаётся после ввода кода.
// Вход и регистрация через Google и Telegram, восстановление пароля по почте, журнал входов и адресов.
// Пароль хранится только как хэш scrypt с солью, код из письма — как хэш. В cookie — случайный токен,
// в базе — только его SHA-256, поэтому утечка файла базы не даёт ни паролей, ни действующих сессий.
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { db, tx, meta, setMeta } from './db.js';
import { LANGS } from '../shared/i18n.js';

const scrypt = promisify(crypto.scrypt);
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const KEYLEN = 64;
export const COOKIE = 'radar_sid';
const SESSION_MS = 30 * 86400e3; // сессия живёт 30 дней с последнего визита
const LOGIN_RE = /^[a-zA-Z0-9_.-]{3,32}$/;
const EMAIL_RE = /^[^\s@<>()",;:\\]+@[^\s@<>()",;:\\]+\.[^\s@<>()",;:\\]{2,}$/;
const MAX_FAILS = 8, FAIL_WINDOW = 15 * 60e3; // не больше 8 неудачных входов за 15 минут с одного адреса / на один логин
const CODE_TTL = 15 * 60e3, CODE_TRIES = 5, RESEND_MS = 60e3, MAX_SENDS = 5;
// Уведомления в Telegram по умолчанию: личные алерты, новые сделки и их ход, листинги.
// security — оповещения администратору о подозрительных входах.
export const TG_NOTIFY = { on: true, price: true, formation: true, result: true, listing: true, density: false, spike: false, move: false, security: true };

const err = (message, code = 400) => Object.assign(new Error(message), { code });
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const lc = (s) => String(s || '').trim().toLowerCase();
export const maskEmail = (e) => { const [u, d] = String(e).split('@'); return `${u.slice(0, Math.min(2, u.length - 1))}***@${d}`; };

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password.normalize('NFKC'), salt, KEYLEN, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

async function checkPassword(password, stored) {
  const [alg, N, r, p, salt, hash] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const want = Buffer.from(hash, 'base64');
  const got = await scrypt(password.normalize('NFKC'), Buffer.from(salt, 'base64'), want.length, { N: +N, r: +r, p: +p, maxmem: SCRYPT.maxmem });
  return crypto.timingSafeEqual(got, want);
}
// Для несуществующего логина всё равно считаем хэш — по времени ответа нельзя узнать, есть ли такой пользователь.
const DUMMY = await hashPassword(crypto.randomBytes(12).toString('hex'));

const LOOPBACK = /^(127\.|::1$|::ffff:127\.)/;
export const isLoopback = (ip) => LOOPBACK.test(String(ip || ''));
const IP_RE = /^[0-9a-f.:]{3,45}$/i;
let localIp = '';
// Все внешние адреса, которые были у этого компьютера: в «Админ» они подписаны «этот компьютер».
const localSeen = new Set((() => { try { return JSON.parse(meta('local_ips') || '[]'); } catch { return []; } })());
/** Внешний адрес этого компьютера (его узнаёт index.js): так записываются входы с самого компьютера, а не 127.0.0.1. */
export function setLocalIp(ip) {
  localIp = ip && IP_RE.test(ip) && !LOOPBACK.test(ip) ? ip : '';
  if (localIp && !localSeen.has(localIp)) { localSeen.add(localIp); setMeta('local_ips', JSON.stringify([...localSeen].slice(-30))); }
}
export const getLocalIp = () => localIp;
export const localIps = () => ['127.0.0.1', '::1', ...localSeen];
// Из какого заголовка прокси брать адрес посетителя. По умолчанию — последний адрес в X-Forwarded-For (его дописывает
// ближайший прокси: nginx, Caddy, Cloudflare Tunnel). cf-connecting-ip — для схемы «Cloudflare → nginx на сервере».
const IP_HEADER = String(process.env.RADAR_IP_HEADER || '').toLowerCase();
/**
 * Адрес посетителя. Радар слушает только этот компьютер; если его открыли в интернет через прокси или туннель
 * (nginx, Caddy, Cloudflare Tunnel и т. п.), запросы приходят с 127.0.0.1, а настоящий адрес — в заголовке прокси.
 * Запрос с самого компьютера без прокси — это его владелец: записываем внешний адрес компьютера (как на 2ip.ru).
 * CF-Connecting-IP без RADAR_IP_HEADER берётся последним: за nginx его может подделать сам посетитель.
 */
export function clientIp(req) {
  let ip = req.socket.remoteAddress || '';
  if (LOOPBACK.test(ip)) {
    const xff = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
    const real = IP_HEADER && IP_HEADER !== 'x-forwarded-for' ? req.headers[IP_HEADER]
      : xff[xff.length - 1] || req.headers['x-real-ip'] || req.headers['cf-connecting-ip'];
    if (real && real.length < 64 && /^[0-9a-f.:]+$/i.test(real)) ip = real;
    else if (localIp) ip = localIp;
  }
  return ip.replace(/^::ffff:/, '');
}
/** Время для сообщений сервера (бан до …): в UTC, чтобы было однозначно для любого часового пояса. */
export const utc = (t) => new Date(t).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
export const THEMES = ['dark', 'dim', 'black', 'light', 'system'];

const q = {
  count: db.prepare('SELECT COUNT(*) AS n FROM users'),
  admins: db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND blocked = 0"),
  byLogin: db.prepare('SELECT * FROM users WHERE login = ?'),
  byEmail: db.prepare('SELECT * FROM users WHERE email = ?'),
  byId: db.prepare('SELECT * FROM users WHERE id = ?'),
  byGoogle: db.prepare('SELECT * FROM users WHERE google_sub = ?'),
  byTg: db.prepare('SELECT * FROM users WHERE tg_id = ?'),
  insert: db.prepare(`INSERT INTO users (login, pass, pass_changed, role, created, last_login, email, email_ok,
                        google_sub, google_email, google_name, google_linked,
                        tg_id, tg_name, tg_username, tg_first, tg_last, tg_lang, tg_premium, tg_linked, lang, reg_ip, reg_ua, reg_method)
                      VALUES (:login, :pass, :pass_changed, :role, :now, :now, :email, :email_ok,
                        :google_sub, :google_email, :google_name, :google_linked,
                        :tg_id, :tg_name, :tg_username, :tg_first, :tg_last, :tg_lang, :tg_premium, :tg_linked, :lang, :ip, :ua, :method)`),
  // Всё о пользователе для администратора (без хэша пароля).
  list: db.prepare(`SELECT u.id, u.login, u.role, u.blocked, u.ban_until, u.ban_reason, u.ban_at, u.ban_by, u.created, u.last_login,
                      u.email, u.email_ok, u.pass <> '' AS has_pass, u.pass_changed, u.pass_temp,
                      u.google_sub, u.google_email, u.google_name, u.google_linked,
                      u.tg_id, u.tg_name, u.tg_username, u.tg_first, u.tg_last, u.tg_lang, u.tg_premium, u.tg_linked, u.tg_notify,
                      u.lang, u.theme, u.reg_ip, u.reg_ua, u.reg_method, u.ref_code, u.ref_at, u.tg_chat, u.tg_chat_title,
                      (SELECT r.login FROM users r WHERE r.id = u.ref_by) AS ref_login,
                      (SELECT COUNT(*) FROM users r WHERE r.ref_by = u.id) AS invited,
                      (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id AND s.expires > :now) AS sessions,
                      (SELECT ip FROM user_ips i WHERE i.user_id = u.id ORDER BY i.last DESC LIMIT 1) AS last_ip,
                      (SELECT ua FROM logins l WHERE l.user_id = u.id AND l.ok = 1 ORDER BY l.at DESC LIMIT 1) AS last_ua,
                      (SELECT COUNT(*) FROM user_ips i WHERE i.user_id = u.id) AS ips,
                      (SELECT COUNT(*) FROM user_ips i WHERE i.user_id = u.id AND i.last > :day) AS ips24,
                      (SELECT COUNT(*) FROM logins l WHERE l.user_id = u.id AND l.ok = 0 AND l.at > :day) AS fails24,
                      (SELECT COUNT(*) FROM security_events e WHERE e.user_id = u.id AND e.seen = 0) AS alerts,
                      (SELECT COUNT(*) FROM security_events e WHERE e.user_id = u.id) AS events,
                      (SELECT COUNT(*) FROM drawings d WHERE d.user_id = u.id) AS drawings,
                      (SELECT COUNT(*) FROM price_alerts a WHERE a.user_id = u.id AND a.done = 0) AS price_alerts
                    FROM users u ORDER BY u.id`),
  setPass: db.prepare('UPDATE users SET pass = ?, pass_changed = ?, pass_temp = 0 WHERE id = ?'),
  setTempPass: db.prepare('UPDATE users SET pass = ?, pass_changed = ?, pass_temp = 1 WHERE id = ?'),
  setRole: db.prepare('UPDATE users SET role = ? WHERE id = ?'),
  setEmail: db.prepare('UPDATE users SET email = ?, email_ok = ? WHERE id = ?'),
  setGoogle: db.prepare('UPDATE users SET google_sub = ?, google_email = ?, google_name = ?, google_linked = ? WHERE id = ?'),
  updGoogle: db.prepare('UPDATE users SET google_email = ?, google_name = ? WHERE id = ?'),
  setTg: db.prepare(`UPDATE users SET tg_id = ?, tg_name = ?, tg_username = ?, tg_first = ?, tg_last = ?, tg_lang = ?, tg_premium = ?, tg_linked = ?
                     WHERE id = ?`),
  updTg: db.prepare('UPDATE users SET tg_name = ?, tg_username = ?, tg_first = ?, tg_last = ?, tg_lang = ?, tg_premium = ? WHERE id = ?'),
  setTheme: db.prepare('UPDATE users SET theme = ? WHERE id = ?'),
  // баны
  setBan: db.prepare('UPDATE users SET blocked = 1, ban_until = ?, ban_reason = ?, ban_at = ?, ban_by = ? WHERE id = ?'),
  clearBan: db.prepare('UPDATE users SET blocked = 0, ban_until = NULL, ban_reason = NULL, ban_at = NULL, ban_by = NULL WHERE id = ?'),
  expiredBans: db.prepare('SELECT id FROM users WHERE blocked = 1 AND ban_until IS NOT NULL AND ban_until < ?'),
  ipBanAdd: db.prepare(`INSERT INTO ip_bans (ip, until, reason, user_id, login, at, by) VALUES (?, ?, ?, ?, ?, ?, ?)
                        ON CONFLICT(ip) DO UPDATE SET until = excluded.until, reason = excluded.reason, user_id = excluded.user_id,
                        login = excluded.login, at = excluded.at, by = excluded.by`),
  ipBanDel: db.prepare('DELETE FROM ip_bans WHERE ip = ?'),
  ipBanDelUser: db.prepare('DELETE FROM ip_bans WHERE user_id = ?'),
  ipBanExpired: db.prepare('DELETE FROM ip_bans WHERE until IS NOT NULL AND until < ?'),
  ipBansAll: db.prepare('SELECT ip, until, reason, user_id, login, at, by FROM ip_bans ORDER BY at DESC'),
  adminIps: db.prepare("SELECT DISTINCT i.ip FROM user_ips i JOIN users u ON u.id = i.user_id WHERE u.role = 'admin'"),
  setTgNotify: db.prepare('UPDATE users SET tg_notify = ? WHERE id = ?'),
  setLang: db.prepare('UPDATE users SET lang = ? WHERE id = ?'),
  remove: db.prepare('DELETE FROM users WHERE id = ?'),
  touchLogin: db.prepare('UPDATE users SET last_login = ? WHERE id = ?'),
  logLogin: db.prepare('INSERT INTO logins (user_id, at, ip, ua, method, ok) VALUES (?, ?, ?, ?, ?, ?)'),
  myLogins: db.prepare('SELECT at, ip, ua, method, ok FROM logins WHERE user_id = ? ORDER BY at DESC LIMIT ?'),
  ips: db.prepare('SELECT ip, first, last, hits FROM user_ips WHERE user_id = ? ORDER BY last DESC LIMIT 200'),
  events: db.prepare('SELECT id, at, kind, data, seen FROM security_events WHERE user_id = ? ORDER BY at DESC LIMIT 50'),
  allEvents: db.prepare(`SELECT e.id, e.user_id, u.login, e.at, e.kind, e.data, e.seen FROM security_events e
                         JOIN users u ON u.id = e.user_id ORDER BY e.at DESC LIMIT 100`),
  seenEvents: db.prepare('UPDATE security_events SET seen = 1 WHERE seen = 0'),
  newSession: db.prepare('INSERT INTO sessions (token, user_id, created, expires, seen, ip, ua) VALUES (?, ?, ?, ?, ?, ?, ?)'),
  session: db.prepare(`SELECT s.token, s.seen, s.expires, s.ip, u.id, u.login, u.role, u.blocked, u.ban_until, u.lang, u.theme, u.pass_temp
                       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?`),
  touchSession: db.prepare('UPDATE sessions SET seen = ?, expires = ?, ip = ? WHERE token = ?'),
  dropSession: db.prepare('DELETE FROM sessions WHERE token = ?'),
  dropUserSessions: db.prepare('DELETE FROM sessions WHERE user_id = ?'),
  dropOtherSessions: db.prepare('DELETE FROM sessions WHERE user_id = ? AND token <> ?'),
  dropExpired: db.prepare('DELETE FROM sessions WHERE expires < ?'),
  adoptDrawings: db.prepare('UPDATE drawings SET user_id = ? WHERE user_id = 0'),
  adoptAlerts: db.prepare('UPDATE price_alerts SET user_id = ? WHERE user_id = 0'),
  dropDrawings: db.prepare('DELETE FROM drawings WHERE user_id = ?'),
  dropAlerts: db.prepare('DELETE FROM price_alerts WHERE user_id = ?'),
  tgUsers: db.prepare('SELECT id, login, role, tg_id, tg_notify, tg_chat, tg_chat_mode, lang FROM users WHERE (tg_id IS NOT NULL OR tg_chat IS NOT NULL) AND blocked = 0'),
  setTgChat: db.prepare('UPDATE users SET tg_chat = ?, tg_chat_title = ?, tg_chat_mode = ? WHERE id = ?'),
  admins2: db.prepare("SELECT id, login, email, email_ok, tg_id, tg_notify, lang FROM users WHERE role = 'admin' AND blocked = 0"),
  // коды из писем
  addCode: db.prepare('INSERT INTO codes (id, purpose, email, user_id, data, code, expires, sent, ip) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'),
  getCode: db.prepare('SELECT * FROM codes WHERE id = ?'),
  tryCode: db.prepare('UPDATE codes SET attempts = attempts + 1 WHERE id = ?'),
  resendCode: db.prepare('UPDATE codes SET code = ?, expires = ?, sent = ?, sends = sends + 1, attempts = 0 WHERE id = ?'),
  delCode: db.prepare('DELETE FROM codes WHERE id = ?'),
  delCodesFor: db.prepare('DELETE FROM codes WHERE purpose = ? AND email = ?'),
  dropOldCodes: db.prepare('DELETE FROM codes WHERE expires < ?'),
};

/** Пользователь для интерфейса — без хэша пароля. */
const pub = (u) => u && { id: u.id, login: u.login, role: u.role, lang: u.lang, theme: u.theme || null };
/** Поля аккаунта из профиля Google / Telegram. */
const providerFields = (p, now) => (p.provider === 'google'
  ? { google_sub: p.id, google_email: p.email || null, google_name: p.name || null, google_linked: now }
  : { tg_id: p.id, tg_name: p.name || null, tg_username: p.username || null, tg_first: p.first || null, tg_last: p.last || null,
      tg_lang: p.tgLang || null, tg_premium: p.premium ? 1 : 0, tg_linked: now });
const NO_PROVIDER = { google_sub: null, google_email: null, google_name: null, google_linked: null,
  tg_id: null, tg_name: null, tg_username: null, tg_first: null, tg_last: null, tg_lang: null, tg_premium: null, tg_linked: null };

export function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) {
      try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch {}
    }
  }
  return out;
}

export class Auth {
  /**
   * mail — отправка писем: { ready() → bool, send(to, purpose, code, lang) → Promise }.
   * security — контроль адресов (server/security.js).
   */
  constructor({ mail, security } = {}) {
    this.mail = mail || { ready: () => false, send: async () => { throw err('Почта не настроена'); } };
    this.security = security;
    this.fails = new Map(); // ip|login → { n, until }
    this.hits = new Map();  // ограничения частоты: ключ → { n, until }
    this.onUserGone = () => {}; // (id, deleted) — пользователя удалили или заблокировали: закрыть его соединения, убрать данные
    this.onAdopt = () => {};    // (id) — первый пользователь получил рисунки и алерты, сохранённые до аккаунтов
    this.onBanned = () => {};   // (user, { until, reason }) — сообщить пользователю (в Telegram)
    this.ipBans = new Map();    // адрес → { until, reason }
    this.loadIpBans();
    const clean = () => {
      const now = Date.now();
      q.dropExpired.run(now); q.dropOldCodes.run(now);
      for (const { id } of q.expiredBans.all(now)) q.clearBan.run(id); // срок бана вышел
      if (q.ipBanExpired.run(now).changes) this.loadIpBans();
    };
    setInterval(clean, 3600e3).unref();
    clean();
  }

  /** Публичное состояние для окна входа. */
  state() {
    const hasUsers = q.count.get().n > 0;
    return { hasUsers, registration: !hasUsers || meta('registration') === 'open', mail: this.mail.ready() };
  }

  // ---------- Защита от подбора и от рассылки писем ----------
  checkLimit(keys) {
    const now = Date.now();
    for (const k of keys) {
      const f = this.fails.get(k);
      if (f && f.until > now && f.n >= MAX_FAILS) {
        throw err(`Слишком много неудачных попыток. Попробуйте через ${Math.ceil((f.until - now) / 60e3)} мин.`, 429);
      }
    }
  }
  fail(keys) {
    const now = Date.now();
    for (const k of keys) {
      const f = this.fails.get(k);
      if (!f || f.until <= now) this.fails.set(k, { n: 1, until: now + FAIL_WINDOW });
      else f.n++;
    }
    if (this.fails.size > 10000) for (const [k, f] of this.fails) if (f.until <= now) this.fails.delete(k);
  }
  /** Не больше max действий за window мс по ключу key. */
  limit(key, max, window) {
    const now = Date.now();
    const h = this.hits.get(key);
    if (!h || h.until <= now) { this.hits.set(key, { n: 1, until: now + window }); return; }
    if (h.n >= max) throw err(`Слишком часто. Попробуйте через ${Math.ceil((h.until - now) / 60e3)} мин.`, 429);
    h.n++;
    if (this.hits.size > 10000) for (const [k, x] of this.hits) if (x.until <= now) this.hits.delete(k);
  }

  // ---------- Баны ----------
  loadIpBans() { this.ipBans = new Map(q.ipBansAll.all().map((b) => [b.ip, b])); }
  /** Бан адреса или null. */
  ipBan(ip) {
    const b = this.ipBans.get(ip);
    if (!b) return null;
    if (b.until && b.until < Date.now()) { q.ipBanDel.run(ip); this.loadIpBans(); return null; }
    return b;
  }
  banError(base, b, extra = {}) {
    const e = err(base + (b.until ? ` Срок: до ${utc(b.until)}.` : ' Навсегда.') + (b.reason ? ` Причина: ${b.reason}` : ''), 403);
    e.ban = { until: b.until || null, reason: b.reason || '', ...extra };
    return e;
  }
  /** Нельзя входить и регистрироваться с забаненного адреса (администраторов не касается). */
  checkIp(ip, u = null) {
    if (u?.role === 'admin') return;
    const b = this.ipBan(ip);
    if (b) throw this.banError('Вход и регистрация с вашего адреса заблокированы администратором.', b, { ip: true });
  }
  /** Аккаунт в бане? Истёкший бан снимается сам. */
  checkBan(u) {
    if (!u.blocked) return;
    if (u.ban_until && u.ban_until < Date.now()) { q.clearBan.run(u.id); u.blocked = 0; return; }
    throw this.banError('Аккаунт заблокирован администратором.', { until: u.ban_until, reason: u.ban_reason });
  }

  // ---------- Проверка данных ----------
  checkLogin(login) {
    if (!LOGIN_RE.test(login)) throw err('Логин: от 3 до 32 символов — латинские буквы, цифры, точка, дефис или подчёркивание.');
  }
  checkPassword(password, login = '') {
    if (password.length < 8) throw err('Пароль должен быть не короче 8 символов.');
    if (password.length > 200) throw err('Слишком длинный пароль.');
    if (login && password.toLowerCase() === login.toLowerCase()) throw err('Пароль не должен совпадать с логином.');
  }
  checkEmail(email) {
    if (email.length > 254 || !EMAIL_RE.test(email)) throw err('Укажите почту в виде name@example.com.');
  }
  cleanLang(lang) { return LANGS[lang] ? lang : 'ru'; }

  // ---------- Коды из писем ----------
  async sendCode(purpose, email, { userId = null, data = {}, ip = '', lang = 'ru' } = {}) {
    if (!this.mail.ready()) throw err('Отправка писем ещё не настроена администратором.', 503);
    this.limit('mail|' + email, MAX_SENDS, 3600e3);
    const id = crypto.randomBytes(18).toString('base64url');
    const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
    q.delCodesFor.run(purpose, email); // старые коды того же назначения больше не действуют
    q.addCode.run(id, purpose, email, userId, JSON.stringify(data), sha(id + ':' + code), Date.now() + CODE_TTL, Date.now(), ip);
    try {
      await this.mail.send(email, purpose, code, lang);
    } catch (e) {
      q.delCode.run(id);
      console.error('Письмо не отправлено:', e.message);
      throw err('Не удалось отправить письмо: ' + e.message, 502);
    }
    return { id, email: maskEmail(email), resendIn: RESEND_MS / 1000, ttl: CODE_TTL / 60e3 };
  }

  /** Проверить код; при успехе запись кода удаляется. */
  useCode(id, code, purpose, info) {
    this.limit('code|' + info.ip, 30, FAIL_WINDOW);
    const row = q.getCode.get(String(id || ''));
    if (!row || row.purpose !== purpose) throw err('Код устарел — запросите новый.', 410);
    if (row.expires < Date.now()) { q.delCode.run(row.id); throw err('Срок действия кода истёк — запросите новый.', 410); }
    if (row.attempts >= CODE_TRIES) { q.delCode.run(row.id); throw err('Слишком много неверных попыток — запросите новый код.', 429); }
    const ok = crypto.timingSafeEqual(Buffer.from(sha(row.id + ':' + String(code || '').replace(/\D/g, ''))), Buffer.from(row.code));
    if (!ok) {
      q.tryCode.run(row.id);
      const left = CODE_TRIES - row.attempts - 1;
      throw err(left > 0 ? `Неверный код. Осталось попыток: ${left}.` : 'Неверный код. Попытки закончились — запросите новый код.', 400);
    }
    q.delCode.run(row.id);
    return { ...row, data: JSON.parse(row.data || '{}') };
  }

  async resend(id, info) {
    const row = q.getCode.get(String(id || ''));
    if (!row) throw err('Код устарел — начните заново.', 410);
    const wait = row.sent + RESEND_MS - Date.now();
    if (wait > 0) throw err(`Отправить код ещё раз можно через ${Math.ceil(wait / 1000)} с.`, 429);
    if (row.sends >= MAX_SENDS) throw err('Слишком много писем — начните заново позже.', 429);
    this.limit('mail|' + row.email, MAX_SENDS, 3600e3);
    const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
    q.resendCode.run(sha(row.id + ':' + code), Date.now() + CODE_TTL, Date.now(), row.id);
    const data = JSON.parse(row.data || '{}');
    if (row.purpose === 'reset' && !row.user_id) return { ok: true, resendIn: RESEND_MS / 1000 }; // адреса нет в базе — письмо не шлём
    try { await this.mail.send(row.email, row.purpose, code, data.lang || 'ru'); } catch (e) { throw err('Не удалось отправить письмо: ' + e.message, 502); }
    return { ok: true, resendIn: RESEND_MS / 1000 };
  }

  // ---------- Регистрация ----------
  /** Шаг 1: проверка данных и письмо с кодом. Пока аккаунтов нет и почта не настроена — первый (админ) создаётся сразу. */
  async register({ email, login, password, lang }, info) {
    email = lc(email);
    login = String(login || '').trim();
    password = String(password || '');
    lang = this.cleanLang(lang);
    this.checkEmail(email);
    this.checkLogin(login);
    this.checkPassword(password, login);
    if (!this.state().registration) throw err('Регистрация закрыта администратором.', 403);
    this.checkIp(info.ip);
    this.limit('signup|' + info.ip, 10, 3600e3);
    if (q.byLogin.get(login)) throw err('Такой логин уже занят.', 409);
    if (q.byEmail.get(email)) throw err('Эта почта уже зарегистрирована — войдите или восстановите пароль.', 409);
    const pass = await hashPassword(password);
    if (q.count.get().n === 0 && !this.mail.ready()) {
      return this.create({ login, pass, email, email_ok: 0, lang, method: 'password' }, info);
    }
    const verify = await this.sendCode('signup', email, { data: { login, pass, lang }, ip: info.ip, lang });
    return { verify };
  }

  /** Шаг 2: код из письма → аккаунт создан, вход выполнен. */
  async confirmSignup(id, code, info) {
    const row = this.useCode(id, code, 'signup', info);
    const { login, pass, lang } = row.data;
    if (!this.state().registration) throw err('Регистрация закрыта администратором.', 403);
    this.checkIp(info.ip);
    if (q.byLogin.get(login)) throw err('Пока вы вводили код, этот логин заняли. Зарегистрируйтесь с другим логином.', 409);
    if (q.byEmail.get(row.email)) throw err('Эта почта уже зарегистрирована — войдите или восстановите пароль.', 409);
    return this.create({ login, pass, email: row.email, email_ok: 1, lang, method: 'password' }, info);
  }

  /** Создать аккаунт и войти. Первый пользователь — администратор, ему же переходят рисунки и алерты без владельца. */
  create(f, info) {
    const user = tx(() => {
      if (q.byLogin.get(f.login)) throw err('Такой логин уже занят.', 409);
      const first = q.count.get().n === 0;
      const now = Date.now();
      const id = Number(q.insert.run({
        login: f.login, pass: f.pass || '', pass_changed: f.pass ? now : null, role: first ? 'admin' : 'user', now,
        email: f.email || null, email_ok: f.email_ok ? 1 : 0,
        ...NO_PROVIDER, ...(f.profile ? providerFields(f.profile, now) : {}),
        lang: this.cleanLang(f.lang),
        ip: String(info.ip || '').slice(0, 64), ua: String(info.ua || '').slice(0, 200), method: f.method,
      }).lastInsertRowid);
      if (first) { q.adoptDrawings.run(id); q.adoptAlerts.run(id); }
      return q.byId.get(id);
    });
    if (user.role === 'admin' && q.count.get().n === 1) this.onAdopt(user.id);
    else this.onCreated?.(user, info); // пришёл по партнёрской ссылке — запомнить партнёра
    return { user: pub(user), ...this.newSession(user, info, 'register:' + f.method), first: user.role === 'admin' && q.count.get().n === 1 };
  }

  /** Свободный логин на основе имени из Google / Telegram. */
  freeLogin(...hints) {
    let base = '';
    for (const h of hints) {
      base = String(h || '').toLowerCase().replace(/@.*$/, '').replace(/[^a-z0-9_.-]/g, '').replace(/^[._-]+/, '').slice(0, 24);
      if (base.length >= 3) break;
    }
    if (base.length < 3) base = 'user';
    if (!q.byLogin.get(base)) return base;
    for (let i = 2; i < 1000; i++) if (!q.byLogin.get(base + i)) return base + i;
    return base + crypto.randomInt(1000, 1e6);
  }

  // ---------- Вход ----------
  async login(identifier, password, info) {
    identifier = String(identifier || '').trim();
    password = String(password || '');
    const keys = ['ip|' + info.ip, 'login|' + identifier.toLowerCase()];
    this.checkLimit(keys);
    const u = identifier.includes('@') ? q.byEmail.get(lc(identifier)) : LOGIN_RE.test(identifier) ? q.byLogin.get(identifier) : null;
    this.checkIp(info.ip, u);
    const ok = await checkPassword(password, u?.pass || DUMMY);
    if (!u || !ok) {
      this.fail(keys);
      if (u) q.logLogin.run(u.id, Date.now(), info.ip, String(info.ua || '').slice(0, 200), 'password', 0);
      throw err('Неверный логин или пароль.', 401);
    }
    this.checkBan(u);
    for (const k of keys) this.fails.delete(k);
    return { user: pub(u), ...this.newSession(u, info, 'password') };
  }

  /**
   * Вход через Google или Telegram. p = { provider: 'google' | 'telegram', id, email, emailVerified, name, lang,
   *   и для Telegram: username, first, last, tgLang, premium }.
   * mode 'link' — привязать к аккаунту linkUid; 'login' — войти, а если такого аккаунта нет — зарегистрировать.
   */
  external(p, info, mode = 'login', linkUid = null) {
    const find = p.provider === 'google' ? q.byGoogle : q.byTg;
    const owner = find.get(p.id);
    if (mode === 'link') {
      const u = q.byId.get(linkUid);
      if (!u) throw err('Аккаунт не найден.', 404);
      if (owner && owner.id !== u.id) throw err(`Этот ${p.provider === 'google' ? 'аккаунт Google' : 'Telegram'} уже привязан к другому пользователю радара.`, 409);
      this.link(u.id, p);
      return { linked: true, user: pub(q.byId.get(u.id)) };
    }
    let u = owner, byMail = null;
    if (!u && p.provider === 'google' && p.email && p.emailVerified) {
      // Аккаунт с той же подтверждённой почтой — это тот же человек: привязываем Google и входим.
      byMail = q.byEmail.get(lc(p.email));
      if (byMail?.email_ok) u = byMail; else byMail = null;
    }
    this.checkIp(info.ip, u);
    if (u) {
      this.checkBan(u);
      if (byMail) { this.link(u.id, p); u = q.byId.get(u.id); } else this.refresh(u.id, p);
      return { user: pub(u), ...this.newSession(u, info, p.provider) };
    }
    if (!this.state().registration) throw err('Регистрация новых пользователей закрыта администратором.', 403);
    this.limit('signup|' + info.ip, 10, 3600e3);
    const email = p.email && p.emailVerified && !q.byEmail.get(lc(p.email)) ? lc(p.email) : null;
    return this.create({
      login: this.freeLogin(p.username, p.email, p.name), pass: '', email, email_ok: email ? 1 : 0, lang: p.lang, method: p.provider, profile: p,
    }, info);
  }

  link(uid, p) {
    const f = providerFields(p, Date.now());
    if (p.provider === 'google') q.setGoogle.run(f.google_sub, f.google_email, f.google_name, f.google_linked, uid);
    else q.setTg.run(f.tg_id, f.tg_name, f.tg_username, f.tg_first, f.tg_last, f.tg_lang, f.tg_premium, f.tg_linked, uid);
  }
  /** Обновить данные профиля при входе (имя, @username, почта Google могли измениться). */
  refresh(uid, p) {
    const f = providerFields(p, 0);
    if (p.provider === 'google') q.updGoogle.run(f.google_email, f.google_name, uid);
    else if (p.first || p.username) q.updTg.run(f.tg_name, f.tg_username, f.tg_first, f.tg_last, f.tg_lang, f.tg_premium, uid);
  }

  newSession(u, info, method) {
    const token = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    const ip = String(info.ip || '').slice(0, 64), ua = String(info.ua || '').slice(0, 200);
    q.newSession.run(sha(token), u.id, now, now + SESSION_MS, now, ip, ua);
    q.logLogin.run(u.id, now, ip, ua, method, 1);
    q.touchLogin.run(now, u.id);
    this.security?.seen(u, ip);
    return { token, maxAge: SESSION_MS / 1000 };
  }

  /** Пользователь по cookie запроса или null. Срок сессии продлевается не чаще раза в 5 минут. */
  user(req) {
    const token = parseCookies(req.headers.cookie)[COOKIE];
    if (!token || token.length > 100) return null;
    const h = sha(token);
    const s = q.session.get(h);
    const now = Date.now();
    if (!s || s.expires < now) return null;
    if (s.blocked) {
      if (!(s.ban_until && s.ban_until < now)) return null;
      q.clearBan.run(s.id); // срок бана вышел
    }
    const ip = clientIp(req);
    if (s.role !== 'admin' && this.ipBan(ip)) return null;
    if (now - s.seen > 5 * 60e3 || s.ip !== ip) q.touchSession.run(now, now + SESSION_MS, ip.slice(0, 64), h);
    const user = { id: s.id, login: s.login, role: s.role, lang: s.lang, theme: s.theme || null, passTemp: !!s.pass_temp, session: h };
    this.security?.seen(user, ip);
    return user;
  }

  logout(req) {
    const token = parseCookies(req.headers.cookie)[COOKIE];
    if (token) q.dropSession.run(sha(token));
  }
  logoutOthers(user) { q.dropOtherSessions.run(user.id, user.session); return { ok: true }; }

  // ---------- Восстановление пароля ----------
  async startReset(email, info, lang) {
    email = lc(email);
    this.checkEmail(email);
    this.limit('reset|' + info.ip, 10, 3600e3);
    const u = q.byEmail.get(email);
    if (!this.mail.ready()) throw err('Отправка писем ещё не настроена администратором. Обратитесь к нему.', 503);
    if (!u || !u.email_ok || u.blocked) {
      // Не выдаём, есть ли такой адрес: ответ тот же, но письмо не уходит и код никогда не подойдёт.
      const id = crypto.randomBytes(18).toString('base64url');
      q.addCode.run(id, 'reset', email, null, '{}', sha(crypto.randomBytes(16).toString('hex')), Date.now() + CODE_TTL, Date.now(), info.ip);
      return { verify: { id, email: maskEmail(email), resendIn: RESEND_MS / 1000, ttl: CODE_TTL / 60e3 } };
    }
    return { verify: await this.sendCode('reset', email, { userId: u.id, ip: info.ip, lang: this.cleanLang(lang || u.lang), data: { lang: lang || u.lang } }) };
  }

  async finishReset(id, code, password, info) {
    password = String(password || '');
    this.checkPassword(password);
    const row = this.useCode(id, code, 'reset', info);
    const u = row.user_id && q.byId.get(row.user_id);
    if (!u) throw err('Код устарел — запросите новый.', 410);
    this.checkBan(u);
    q.setPass.run(await hashPassword(password), Date.now(), u.id);
    q.setEmail.run(u.email, 1, u.id);
    q.dropUserSessions.run(u.id); // все прежние входы закрываются
    for (const k of ['login|' + u.login.toLowerCase(), 'login|' + u.email]) this.fails.delete(k);
    return { user: pub(u), ...this.newSession(u, info, 'reset') };
  }

  // ---------- Свой аккаунт ----------
  account(user) {
    const u = q.byId.get(user.id);
    return {
      id: u.id, login: u.login, role: u.role, lang: u.lang, theme: u.theme || null, created: u.created,
      email: u.email, emailOk: !!u.email_ok, hasPassword: !!u.pass, passTemp: !!u.pass_temp,
      google: u.google_sub ? { email: u.google_email } : null,
      telegram: u.tg_id ? { name: u.tg_name, username: u.tg_username, notify: { ...TG_NOTIFY, ...JSON.parse(u.tg_notify || '{}') } } : null,
      tgChat: u.tg_chat ? { id: u.tg_chat, title: u.tg_chat_title || u.tg_chat, mode: u.tg_chat_mode || 'both' } : null,
      paidUntil: u.paid_until || null, plan: u.plan || null,
      logins: q.myLogins.all(u.id, 10),
    };
  }

  async startEmail(user, email, info) {
    email = lc(email);
    this.checkEmail(email);
    const other = q.byEmail.get(email);
    if (other && other.id !== user.id) throw err('Эта почта уже используется другим аккаунтом.', 409);
    const u = q.byId.get(user.id);
    return { verify: await this.sendCode('email', email, { userId: user.id, ip: info.ip, lang: u.lang, data: { lang: u.lang } }) };
  }

  confirmEmail(user, id, code, info) {
    const row = this.useCode(id, code, 'email', info);
    if (row.user_id !== user.id) throw err('Код устарел — запросите новый.', 410);
    const other = q.byEmail.get(row.email);
    if (other && other.id !== user.id) throw err('Эта почта уже используется другим аккаунтом.', 409);
    q.setEmail.run(row.email, 1, user.id);
    return this.account(user);
  }

  async changePassword(user, oldPass, newPass) {
    const u = q.byId.get(user.id);
    if (u.pass && !(await checkPassword(String(oldPass || ''), u.pass))) throw err('Текущий пароль указан неверно.', 400);
    newPass = String(newPass || '');
    if (newPass.length < 8) throw err('Новый пароль должен быть не короче 8 символов.');
    if (newPass.length > 200) throw err('Слишком длинный пароль.');
    q.setPass.run(await hashPassword(newPass), Date.now(), u.id);
    q.dropOtherSessions.run(u.id, user.session); // на других устройствах придётся войти заново
    return { ok: true };
  }

  /** Отвязать Google или Telegram — если останется другой способ войти. */
  unlink(user, provider) {
    const u = q.byId.get(user.id);
    const ways = (u.pass ? 1 : 0) + (u.google_sub ? 1 : 0) + (u.tg_id ? 1 : 0);
    const has = provider === 'google' ? !!u.google_sub : !!u.tg_id;
    if (!has) return this.account(user);
    if (ways <= 1) throw err('Это единственный способ входа. Сначала задайте пароль или привяжите другой способ.');
    if (provider === 'google') q.setGoogle.run(null, null, null, null, u.id);
    else q.setTg.run(null, null, null, null, null, null, null, null, u.id);
    return this.account(user);
  }

  setLang(uid, lang) { q.setLang.run(this.cleanLang(lang), uid); }
  setTheme(uid, theme) { q.setTheme.run(THEMES.includes(theme) ? theme : null, uid); return { ok: true }; }
  setTgNotify(uid, prefs) {
    const clean = {};
    for (const k of Object.keys(TG_NOTIFY)) if (k in (prefs || {})) clean[k] = !!prefs[k];
    const u = q.byId.get(uid);
    q.setTgNotify.run(JSON.stringify({ ...JSON.parse(u.tg_notify || '{}'), ...clean }), uid);
  }
  byTg(tgId) { return q.byTg.get(tgId) || null; }
  byId(id) { return q.byId.get(id) || null; }
  /** Кому слать в Telegram: { id, login, role, tg_id, lang, notify }. */
  tgRecipients() { return q.tgUsers.all().map((u) => ({ ...u, notify: { ...TG_NOTIFY, ...JSON.parse(u.tg_notify || '{}') } })); }
  /** Свой чат или канал для уведомлений (null — убрать). mode: dm — только в личные, chat — только в чат, both — туда и туда. */
  setTgChat(uid, chat) {
    if (!chat) q.setTgChat.run(null, null, null, uid);
    else q.setTgChat.run(String(chat.id), String(chat.title || '').slice(0, 120) || null, ['dm', 'chat', 'both'].includes(chat.mode) ? chat.mode : 'both', uid);
  }
  adminContacts() { return q.admins2.all(); }

  isAdmin(uid) {
    const u = q.byId.get(uid);
    return !!u && u.role === 'admin' && !u.blocked;
  }

  // ---------- Управление пользователями (только администратор) ----------
  users() {
    const now = Date.now();
    return {
      list: q.list.all({ now, day: now - 86400e3 }).map((u) => ({
        ...u, blocked: !!u.blocked, email_ok: !!u.email_ok, has_pass: !!u.has_pass, tg_premium: !!u.tg_premium,
        tg_notify: u.tg_id ? { ...TG_NOTIFY, ...JSON.parse(u.tg_notify || '{}') } : null,
      })),
      registration: meta('registration') === 'open',
    };
  }

  history(id) {
    const u = q.byId.get(+id);
    if (!u) throw err('Пользователь не найден.', 404);
    return {
      login: u.login, reg_ip: u.reg_ip, reg_ua: u.reg_ua, reg_method: u.reg_method, created: u.created,
      logins: q.myLogins.all(u.id, 50), ips: q.ips.all(u.id),
      events: q.events.all(u.id).map((e) => ({ ...e, ...JSON.parse(e.data) })),
    };
  }

  securityEvents() { return q.allEvents.all().map((e) => ({ ...e, ...JSON.parse(e.data), data: undefined })); }
  markEventsSeen() { q.seenEvents.run(); return { ok: true }; }

  setRegistration(open) { setMeta('registration', open ? 'open' : 'closed'); return this.users(); }

  manage(admin, id, action, opts = {}) {
    const u = q.byId.get(+id);
    if (!u) throw err('Пользователь не найден.', 404);
    const lastAdmin = u.role === 'admin' && !u.blocked && q.admins.get().n <= 1;
    if (u.id === admin.id && action !== 'promote') throw err('Это ваш аккаунт: себя нельзя заблокировать, удалить или лишить прав.');
    if (lastAdmin && ['demote', 'block', 'ban', 'delete'].includes(action)) throw err('Нельзя оставить радар без администратора.');
    if (action === 'promote') q.setRole.run('admin', u.id);
    else if (action === 'demote') q.setRole.run('user', u.id);
    else if (action === 'ban' || action === 'block') return this.ban(admin, u, action === 'ban' ? opts : {});
    else if (action === 'unban' || action === 'unblock') { q.clearBan.run(u.id); q.ipBanDelUser.run(u.id); this.loadIpBans(); }
    else if (action === 'kick') { q.dropUserSessions.run(u.id); this.security?.forget(u.id); this.onUserGone(u.id, false); }
    else if (action === 'delete') {
      tx(() => { q.dropDrawings.run(u.id); q.dropAlerts.run(u.id); q.remove.run(u.id); });
      this.security?.forget(u.id);
      this.onUserGone(u.id, true);
    } else throw err('Неизвестное действие.');
    return this.users();
  }

  /**
   * Временный пароль от администратора (пользователь забыл свой, а почты нет). Сам пароль радар не хранит и не может
   * показать — только хэш, поэтому выдаётся новый: показывается администратору один раз, старый перестаёт работать,
   * все входы пользователя закрываются. При входе пользователю предлагается сменить его на свой.
   */
  async tempPassword(admin, id) {
    const u = q.byId.get(+id);
    if (!u) throw err('Пользователь не найден.', 404);
    if (u.id === admin.id) throw err('Свой пароль меняйте в Кабинете → Безопасность.');
    const abc = 'abcdefghjkmnpqrstuvwxyz23456789';
    const part = () => Array.from(crypto.randomBytes(4), (b) => abc[b % abc.length]).join('');
    const password = `${part()}-${part()}-${part()}`;
    q.setTempPass.run(await hashPassword(password), Date.now(), u.id);
    q.dropUserSessions.run(u.id);
    for (const k of ['login|' + u.login.toLowerCase(), 'login|' + (u.email || '')]) this.fails.delete(k);
    this.security?.forget(u.id);
    this.onUserGone(u.id, false);
    return { password, login: u.login };
  }

  /**
   * Бан за злоупотребление: { days: 0 — навсегда, reason, ips: забанить и адреса, с которых он заходил }.
   * Пользователь сразу выходит отовсюду; если привязан Telegram — получает сообщение с причиной.
   */
  ban(admin, u, { days = 0, reason = '', ips = false } = {}) {
    days = Math.max(0, Math.min(3650, Math.round(+days) || 0));
    reason = String(reason || '').replace(/\s+/g, ' ').trim().slice(0, 300);
    const now = Date.now(), until = days ? now + days * 86400e3 : null;
    const bannedIps = [];
    tx(() => {
      q.setBan.run(until, reason || null, now, admin.login, u.id);
      q.dropUserSessions.run(u.id);
      if (ips) {
        const safe = new Set(q.adminIps.all().map((r) => r.ip)); // адреса администраторов не трогаем
        for (const { ip } of q.ips.all(u.id)) {
          if (LOOPBACK.test(ip) || safe.has(ip) || ip === localIp) continue;
          q.ipBanAdd.run(ip, until, reason || null, u.id, u.login, now, admin.login);
          bannedIps.push(ip);
        }
      }
    });
    this.loadIpBans();
    this.security?.forget(u.id);
    this.onUserGone(u.id, false);
    this.onBanned(q.byId.get(u.id), { until, reason });
    return { ...this.users(), bannedIps };
  }

  ipBanList() {
    if (q.ipBanExpired.run(Date.now()).changes) this.loadIpBans();
    return q.ipBansAll.all();
  }
  addIpBan(admin, ip, { days = 0, reason = '' } = {}) {
    ip = String(ip || '').trim();
    if (!IP_RE.test(ip)) throw err('Укажите адрес IP, например 203.0.113.7.');
    if (LOOPBACK.test(ip) || ip === localIp || q.adminIps.all().some((r) => r.ip === ip)) throw err('Это адрес администратора — его нельзя забанить.');
    days = Math.max(0, Math.min(3650, Math.round(+days) || 0));
    const now = Date.now();
    q.ipBanAdd.run(ip, days ? now + days * 86400e3 : null, String(reason || '').trim().slice(0, 300) || null, null, null, now, admin.login);
    this.loadIpBans();
    return this.ipBanList();
  }
  removeIpBan(ip) { q.ipBanDel.run(String(ip || '')); this.loadIpBans(); return this.ipBanList(); }
}
