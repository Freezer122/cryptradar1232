// Радар — личный скринер криптовалют. Точка входа: HTTP-сервер, API и поток событий для интерфейса.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { exec } from 'node:child_process';
import { Binance } from './binance.js';
import { Market } from './market.js';
import { DensityScanner } from './densities.js';
import { Detector } from './detector.js';
import { Backtest } from './backtest.js';
import { Alerts } from './alerts.js';
import { Drawings } from './drawings.js';
import { Auth, COOKIE, TG_NOTIFY, clientIp, parseCookies, setLocalIp, getLocalIp, localIps, utc } from './auth.js';
import { Security } from './security.js';
import { Billing, BILLING_DEFAULTS, PLAN_NAMES, checkBillingPatch } from './billing.js';
import { METHODS, fmtAmount, setLocalPrice } from './chains.js';
import { attachRef, countClick, validRef } from './referral.js';
import { TgBot, tgFlows } from './telegram.js';
import { Google, OAUTH_COOKIE } from './google.js';
import { sendMail, mailReady } from './mailer.js';
import { codeEmail } from './emails.js';
import { tr, fmt } from './i18n.js';
import { ROOT, load, save, deepMerge } from './store.js';
import { FORMATION_TYPES } from '../shared/formations.js';
import { LANGS } from '../shared/i18n.js';

const PORT = +process.env.PORT || 3777;
const ALL_TYPES = Object.keys(FORMATION_TYPES);
// По проверке на истории перевес дают пробой, ретест и ложный пробой (закол) по тренду старшего ТФ на 4ч.
// Ложный пробой (закол) выключен: на проверке по 30 монетам он в минусе и в первой, и во второй половине истории.
const GOOD_TYPES = ['breakout', 'retest', 'structure_break'];
const SETTINGS_VERSION = 6;

const DEFAULTS = {
  detector: {
    tfs: ['1h', '4h'], types: GOOD_TYPES, minVol24: 30e6, tradfi: false, feePct: 0.08, mgmt: 'tp2',
    minScore: 80, minTargetPct: 2, minRR: 1.5, maxRiskAtr: 3, maxStopPct: 10, expireBars: 72, onePerCoin: true,
    entry: 'close', closeAtStrong: true, confirm: true, minVr: 1.2, maxVr: 3, minTouches: 3, maxExtAtr: 1,
  },
  densities: { topN: 80, minUsd: 100000, mult: 6, volPct: 0.5, maxDist: 3, rateMs: 1100 },
  alerts: {
    formation: { on: true, tg: true, types: ALL_TYPES, tfs: ['5m', '15m', '1h', '4h'], minVol24: 30e6, results: true },
    density: { on: true, tg: false, minUsd: 2000000, maxDist: 1 },
    spike: { on: true, tg: false, minX: 5, minVol24: 20e6 },
    move: { on: false, tg: false, minPct: 3, minVol24: 20e6 },
    listing: { on: true, tg: true },
    price: { on: true, tg: true },
  },
  // Бот радара: вход через Telegram, привязка, уведомления. chatId — необязательный общий чат или канал для общих оповещений.
  telegram: { token: '', chatId: '', lang: 'ru' },
  // Почта, с которой радар отправляет коды подтверждения.
  mail: { host: '', port: 465, secure: 'ssl', user: '', pass: '', from: '', fromName: 'Радар' },
  google: { clientId: '', secret: '' },
  // Контроль адресов: оповещать, если аккаунтом пользуются с разных адресов в пределах windowMin минут.
  security: { multiIp: true, windowMin: 30, publicIp: true },
  // Тарифы, приём оплаты в криптовалюте, промокоды и партнёрская программа — см. server/billing.js.
  billing: BILLING_DEFAULTS,
};
// Секреты в настройках: администратору показываются только последние символы, пустое/скрытое значение не затирает сохранённое.
const SECRETS = ['telegram.token', 'mail.pass', 'google.secret', 'billing.tronKey', 'billing.tonKey'];

// Старые настройки детектора (до новых правил сигналов) сбрасываются на новые значения по умолчанию.
const saved = load('settings.json', {});
if ((saved.v || 1) < 3) {
  delete saved.detector;
  if (saved.alerts?.formation) { delete saved.alerts.formation.tfs; delete saved.alerts.formation.minVol24; }
}
if ((saved.v || 1) < 4) { // появились сделки на 5м — оповещения о них включены так же, как о других ТФ
  const t = saved.alerts?.formation?.tfs;
  if (Array.isArray(t) && !t.includes('5m')) t.unshift('5m');
}
// v5 — новые правила сигналов (вход с подтверждением, фильтр объёма): 5м и ложный пробой на проверке по 30 монетам
// в минусе при любых фильтрах — выключаем их один раз; включить обратно можно в «Настройки» → «Сигналы».
const oldRules = (saved.v || 1) < 5 && !!saved.detector;
if (oldRules) {
  const d = saved.detector;
  if (Array.isArray(d.tfs)) { d.tfs = d.tfs.filter((tf) => tf !== '5m'); if (!d.tfs.length) d.tfs = ['4h']; }
  if (Array.isArray(d.types)) { d.types = d.types.filter((t) => t !== 'false_breakout'); if (!d.types.length) d.types = [...GOOD_TYPES]; }
}
// v6 — фильтры входа (объём до ×3, уровень от 3 касаний, не дальше 1 ATR от EMA20). Проверка на 25 монетах, по которым
// правила не подбирались: 15м в минусе и с фильтрами, и без — выключаем его один раз (включить — «Настройки» → «Сигналы»).
const v6 = (saved.v || 1) < 6 && Array.isArray(saved.detector?.tfs);
if (v6) {
  const d = saved.detector;
  d.tfs = d.tfs.filter((tf) => tf !== '15m');
  if (!d.tfs.length) d.tfs = ['1h', '4h'];
}
// Кошелёк Tron раньше был одним полем billing.wallet — теперь кошельки по сетям (billing.wallets).
const legacyWallet = saved.billing && 'wallet' in saved.billing;
if (saved.billing?.wallet) { saved.billing.wallets = { ...(saved.billing.wallets || {}), tron: saved.billing.wallets?.tron || saved.billing.wallet }; }
if (saved.billing) delete saved.billing.wallet;
saved.v = SETTINGS_VERSION;
let settings = deepMerge({ ...DEFAULTS, v: SETTINGS_VERSION }, saved);
if (legacyWallet || oldRules || v6) save('settings.json', settings); // сразу записать новый формат
const getSettings = () => settings;

const api = new Binance();
const market = new Market(api);
const scanner = new DensityScanner(api, market, () => settings.densities);
const detector = new Detector(market, scanner, () => settings.detector);
const security = new Security(() => settings.security);
const mail = {
  ready: () => mailReady(settings.mail),
  send: (to, purpose, code, lang) => sendMail(settings.mail, { to, ...codeEmail(purpose, code, lang) }),
};
const auth = new Auth({ mail, security });
const bot = new TgBot(() => settings.telegram.token);
const billing = new Billing(() => settings.billing);
setLocalPrice((sym) => market.metrics.get(sym)?.p); // курс монет для счетов — из цен Binance, которые радар и так получает
auth.onCreated = (user, info) => { if (attachRef(user, info.ref, info.ip)) console.log(`Партнёрская программа: ${user.login} пришёл по ссылке`); };
const google = new Google(() => settings.google);
const drawings = new Drawings();
const alerts = new Alerts(market, detector, getSettings, drawings);
const backtest = new Backtest(api, detector, () => settings.detector);

// ---------- SSE: поток событий в браузер ----------
const clients = new Map(); // res → id пользователя
function send(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}
// feature — раздел по тарифу: событие получают только те, кому он открыт.
function broadcast(event, data, feature) {
  for (const [res, uid] of clients) if (!feature || billing.can(uid, feature)) send(res, event, data);
}
// Какому разделу принадлежит оповещение (без тарифа оно не приходит ни на сайт, ни в Telegram).
const KIND_FEATURE = { formation: 'signals', result: 'signals', density: 'densities', spike: 'alerts', move: 'alerts', listing: 'alerts' };
function sendUser(uid, event, data) {
  for (const [res, id] of clients) if (id === uid) send(res, event, data);
}
// Пользователя заблокировали или удалили: закрываем его потоки событий, удалённому — стираем данные из памяти.
auth.onUserGone = (uid, deleted) => {
  for (const [res, id] of clients) if (id === uid) { clients.delete(res); res.end(); }
  if (deleted) { drawings.dropUser(uid); alerts.dropUser(uid); }
  tgCache = null;
};
auth.onAdopt = (uid) => { drawings.adopt(uid); alerts.adopt(uid); };
const tg = tgFlows(bot, auth, { onLinked: (uid) => { tgCache = null; sendUser(uid, 'account', {}); } });
bot.onBlocked = (chatId) => { const u = auth.byTg(chatId); if (u) { auth.setTgNotify(u.id, { on: false }); tgCache = null; } };
// Забаненному — сообщение в Telegram (если привязан): срок и причина.
auth.onBanned = (u, { until, reason }) => {
  if (!bot.me || !u?.tg_id) return;
  const l = u.lang;
  bot.send(u.tg_id, `⛔ <b>${esc(fmt(l, 'Аккаунт заблокирован администратором.'))}</b>\n`
    + esc(until ? fmt(l, 'Срок: до {0}.', utc(until)) : fmt(l, 'Навсегда.')) + (reason ? '\n' + esc(fmt(l, 'Причина: {0}', reason)) : '')).catch(() => {});
};

// ---------- Внешний адрес этого компьютера ----------
// Радар открыт на этом же компьютере — запрос приходит с 127.0.0.1. Чтобы в журнале был настоящий адрес (как на 2ip.ru),
// спрашиваем его у публичного сервиса (в запросе нет никаких данных, только сам факт обращения). Выключается в «Админ» → «Безопасность».
async function findLocalIp() {
  if (process.env.RADAR_LOCAL_IP !== undefined) return setLocalIp(process.env.RADAR_LOCAL_IP); // для проверок
  if (settings.security?.publicIp === false) return setLocalIp('');
  for (const url of ['https://api.ipify.org', 'https://ipv4.icanhazip.com', 'https://checkip.amazonaws.com']) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(6000) });
      const ip = (await r.text()).trim();
      if (r.ok && /^[0-9a-f.:]{3,45}$/i.test(ip)) {
        if (ip !== getLocalIp()) console.log(`Внешний адрес этого компьютера: ${ip}`);
        return setLocalIp(ip);
      }
    } catch {}
  }
}
findLocalIp();
setInterval(findLocalIp, 15 * 60e3).unref();

// ---------- Уведомления в Telegram ----------
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
let tgCache = null, tgCacheAt = 0;
const tgUsers = () => { if (!tgCache || Date.now() - tgCacheAt > 10000) { tgCache = auth.tgRecipients(); tgCacheAt = Date.now(); } return tgCache; };
/** Куда слать уведомления пользователю: в личные сообщения и/или в свой чат (канал), как он выбрал в кабинете. */
function userChats(u) {
  const mode = u.tg_chat ? u.tg_chat_mode || 'both' : 'dm';
  return [mode !== 'chat' && u.tg_id, mode !== 'dm' && u.tg_chat].filter(Boolean);
}
/** Оповещение a → в Telegram: личное (a.uid) — владельцу, общее — всем, кто включил этот вид, и в общий чат. */
function notifyTelegram(a) {
  if (!bot.me) return;
  const msg = (lang) => `<b>${esc(tr(lang, a.title))}</b> · <code>${esc(a.s)}</code>\n${esc(tr(lang, a.text))}`;
  const kind = a.kind;
  const out = (u) => { for (const chat of userChats(u)) bot.send(chat, msg(u.lang)).catch(() => {}); };
  if (a.uid) {
    const u = tgUsers().find((x) => x.id === a.uid);
    if (u && u.notify.on && u.notify.price && billing.can(u.id, 'telegram')) out(u);
    return;
  }
  const rule = settings.alerts[kind === 'result' ? 'formation' : kind];
  if (rule?.tg && settings.telegram.chatId) bot.send(settings.telegram.chatId, msg(settings.telegram.lang || 'ru')).catch(() => {});
  for (const u of tgUsers()) {
    if (u.notify.on && u.notify[kind] && billing.can(u.id, 'telegram') && billing.can(u.id, KIND_FEATURE[kind])) out(u);
  }
}

// ---------- Тарифы: сообщения об оплате ----------
const tgTo = (u, text) => { if (bot.me && u?.tg_id) bot.send(u.tg_id, text).catch(() => {}); };
const toAdmins = (lines) => { for (const a of auth.adminContacts()) if (a.tg_id) tgTo(a, lines(a.lang)); };
const planName = (l, id) => fmt(l, PLAN_NAMES[id] || id);
const money = (p) => (METHODS[p.network] ? `${fmtAmount(p.paid_amount ?? p.amount, p.decimals ?? 6)} ${p.coin || METHODS[p.network].coin}` : `$${p.usd ?? 0}`);
let adminT = null;
billing.on('admin', () => { // списки в «Админ» → «Тарифы» обновляются сами
  clearTimeout(adminT);
  adminT = setTimeout(() => { for (const a of auth.adminContacts()) sendUser(a.id, 'billing-admin', {}); }, 500);
});
billing.on('changed', (uid) => sendUser(uid, 'billing', billing.brief(uid)));
billing.on('paid', ({ pay, user, until }) => {
  if (!user) return;
  const l = user.lang;
  if (pay.status === 'manual') tgTo(user, `🎁 <b>${esc(fmt(l, 'Администратор выдал тариф'))}</b>\n${esc(fmt(l, 'Доступ ко всем разделам открыт до {0}.', utc(until)))}`);
  else if (pay.status === 'promo') tgTo(user, `🎟 <b>${esc(fmt(l, 'Промокод активирован'))}</b>\n${esc(fmt(l, 'Доступ ко всем разделам открыт до {0}.', utc(until)))}`);
  else {
    tgTo(user, `✅ <b>${esc(fmt(l, 'Оплата получена'))}</b>\n${esc(fmt(l, 'Тариф «{0}» активен до {1}.', planName(l, pay.plan), utc(until)))}`);
    if (pay.network !== 'balance') toAdmins((al) => `💰 ${esc(fmt(al, 'Новая оплата: {0} — тариф «{1}», {2}.', user.login, planName(al, pay.plan), money(pay)))}`);
  }
  console.log(`Тариф: ${user.login} — ${pay.plan} до ${utc(until)} (${pay.status}${pay.paid_amount ? ', ' + money(pay) : ''}${pay.promo ? ', промокод ' + pay.promo : ''})`);
});
billing.on('review', ({ pay }) => {
  const coin = pay.coin || 'USDT';
  toAdmins((l) => `🧾 ${esc(fmt(l, 'Платёж на проверке: {0} прислал {1} вместо {2}. Зачесть или отклонить: Радар → Админ → Тарифы.', pay.login,
    `${fmtAmount(pay.paid_amount || 0, pay.decimals ?? 6)} ${coin}`, `${fmtAmount(pay.amount, pay.decimals ?? 6)} ${coin}`))}`);
});
billing.on('rejected', ({ pay }) => {
  const u = auth.byId(pay.user_id);
  if (u) tgTo(u, `❌ ${esc(fmt(u.lang, 'Платёж отклонён администратором. Если это ошибка — напишите администратору.'))}`);
});
billing.on('unmatched', (t) => {
  toAdmins((l) => `💸 ${esc(fmt(l, 'Поступило {0} без счёта (от {1}). Если это оплата — зачтите её: Радар → Админ → Тарифы.', `${t.amountText} ${t.coin} (${t.net})`, t.from || '—'))}`);
});
// Партнёрская программа: начисление, новая заявка на вывод, выплата.
billing.on('ref-reward', ({ partner, amount, from }) => {
  const p = auth.byId(partner.id);
  if (p) tgTo(p, `🤝 ${esc(fmt(p.lang, 'Партнёрская программа: начислено ${0} — оплата приглашённого пользователя {1}.', amount, from.login.slice(0, 2) + '***'))}`);
  console.log(`Партнёрская программа: ${partner.login} +$${amount} (оплата ${from.login})`);
});
billing.on('payout-request', ({ payout, user }) => {
  toAdmins((l) => `🤝 ${esc(fmt(l, 'Заявка на вывод партнёрского баланса: {0} — ${1} ({2}). Выплатить: Радар → Админ → Партнёры.', user.login, payout.amount, METHODS[payout.method]?.net || payout.method))}`);
});
billing.on('payout-done', ({ payout }) => {
  const u = auth.byId(payout.user_id);
  if (!u) return;
  tgTo(u, payout.status === 'paid'
    ? `✅ ${esc(fmt(u.lang, 'Партнёрская выплата ${0} отправлена.', payout.amount))}${payout.txid ? `\n<code>${esc(payout.txid)}</code>` : ''}`
    : `❌ ${esc(fmt(u.lang, 'Заявка на вывод ${0} отклонена — сумма вернулась на партнёрский баланс.', payout.amount))}${payout.note ? '\n' + esc(payout.note) : ''}`);
  sendUser(u.id, 'ref', {});
});
billing.on('remind', ({ user, stage }) => {
  const l = user.lang;
  tgTo(user, stage === 0
    ? `⌛ ${esc(fmt(l, 'Тариф закончился — сейчас открыты только бесплатные разделы. Продлить: Радар → Тариф.'))}`
    : `⏳ ${esc(fmt(l, 'Тариф заканчивается {0}. Продлить: Радар → Тариф.', utc(user.paid_until)))}`);
});

// Аккаунтом пользуются с разных адресов одновременно — сообщаем администраторам: в радаре, в Telegram, иначе на почту.
security.onAlert = (ev) => {
  console.log(`Внимание: аккаунт ${ev.login} одновременно используется с адресов ${ev.ips.join(', ')}`);
  const admins = auth.adminContacts();
  for (const a of admins) sendUser(a.id, 'security', ev);
  if (!ev.notify) return; // недавно уже сообщали об этом пользователе — событие только в журнале
  const lines = (lang) => [
    `⚠️ <b>${esc(fmt(lang, 'Подозрительная активность'))}</b>`,
    esc(fmt(lang, 'Аккаунт {0} используется одновременно с разных адресов: {1} (в пределах {2} мин).', ev.login, ev.ips.join(', '), ev.windowMin)),
    esc(fmt(lang, 'Возможно, аккаунтом пользуется кто-то ещё. Подробности и бан: Радар → Админ → Пользователи.')),
  ].join('\n');
  let sent = false;
  if (bot.me) {
    for (const a of admins) {
      if (!a.tg_id || { ...TG_NOTIFY, ...JSON.parse(a.tg_notify || '{}') }.security === false) continue;
      bot.send(a.tg_id, lines(a.lang)).catch(() => {});
      sent = true;
    }
    if (!sent && settings.telegram.chatId) { bot.send(settings.telegram.chatId, lines(settings.telegram.lang || 'ru')).catch(() => {}); sent = true; }
  }
  if (!sent && mail.ready()) {
    for (const a of admins) {
      if (!a.email || !a.email_ok) continue;
      const text = lines(a.lang).replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
      sendMail(settings.mail, { to: a.email, subject: `${fmt(a.lang, 'Подозрительная активность')} — ${fmt(a.lang, 'Радар')}`, text }).catch((e) => console.error('Письмо не отправлено:', e.message));
    }
  }
};
function status() {
  return {
    progress: market.progress,
    streams: market.streams.map((s) => ({ name: s.name, ok: s.connected })),
    weight: api.usedWeight(),
    queue: api.queue.length,
    errors: api.stats.errors,
    lastError: api.stats.lastError,
    telegram: { ...bot.status, bot: bot.me?.username || null },
    formations: detector.list.length,
    openTrades: [...detector.active.values()].reduce((a, s) => a + s.size, 0),
  };
}

market.on('metrics', () => broadcast('metrics', [...market.metrics.values()]));
detector.on('formation', (f) => broadcast('formation', f, 'signals'));
detector.on('update', (f) => broadcast('fupdate', f, 'signals'));
detector.on('removed', (d) => broadcast('fremove', d, 'signals'));
detector.on('pending', (list) => broadcast('pending', list, 'signals'));
// Разбор проверок большой (все формации по всем монетам) — шлём не чаще раза в 2 секунды.
let checksT = null;
detector.on('checks', () => { clearTimeout(checksT); checksT = setTimeout(() => broadcast('checks', detector.checksState(), 'signals'), 2000); });
backtest.on('progress', (b) => broadcast('backtest', b, 'signals'));
alerts.on('alert', (a) => { (a.uid ? sendUser(a.uid, 'alert', a) : broadcast('alert', a, KIND_FEATURE[a.kind])); notifyTelegram(a); });
alerts.on('drawing', (d) => { const { uid, ...rest } = d; sendUser(uid, 'drawing', rest); });
// Гостям (без входа) — только прогресс загрузки и связь с биржей, без служебных подробностей.
const publicStatus = (st) => ({ progress: st.progress, streams: st.streams, weight: 0, queue: 0, errors: 0, lastError: null, telegram: {}, formations: 0, openTrades: 0 });
setInterval(() => {
  const st = status(), pub = publicStatus(st);
  for (const [res, uid] of clients) send(res, 'status', uid ? st : pub);
}, 2000);
setInterval(() => broadcast('densities', scanner.all(), 'densities'), 5000);
setInterval(() => { for (const res of clients.keys()) res.write(': ping\n\n'); }, 20000);

// ---------- HTTP ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon' };
const STATIC = {
  '/public/': path.join(ROOT, 'public'),
  '/shared/': path.join(ROOT, 'shared'),
};
const VENDOR = { '/vendor/lwc.js': path.join(ROOT, 'node_modules/lightweight-charts/dist/lightweight-charts.standalone.production.js') };

function json(res, data, code = 200, headers = {}) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(JSON.stringify(data));
}

// ---------- Вход ----------
const REF_COOKIE = 'radar_ref';
const clientInfo = (req) => ({ ip: clientIp(req), ua: req.headers['user-agent'] || '', ref: parseCookies(req.headers.cookie)[REF_COOKIE] || '' });
const isHttps = (req) => req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https';
const originOf = (req) => `${isHttps(req) ? 'https' : 'http'}://${req.headers.host}`;
const cookie = (req, name, value, maxAge, cpath = '/') =>
  `${name}=${value}; HttpOnly; SameSite=Lax; Path=${cpath}; Max-Age=${maxAge}${isHttps(req) ? '; Secure' : ''}`;
function setSession(req, res, data, r, more = []) {
  json(res, data, 200, { 'set-cookie': [cookie(req, COOKIE, r.token, r.maxAge), ...more] });
}
function redirect(res, location, cookies = []) {
  res.writeHead(302, { location, 'cache-control': 'no-store', ...(cookies.length ? { 'set-cookie': cookies } : {}) });
  res.end();
}
const clearCookie = `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;
const forbidden = (m = 'Только для администратора.') => Object.assign(new Error(m), { code: 403 });
const TGL_COOKIE = 'radar_tgl';

// Окно входа, его стили и скрипты, переводы — отдаются всем (остальной сайт гостю — см. GUEST_ROUTES).
const PUBLIC_FILES = new Set(['/login', '/public/css/app.css', '/public/css/login.css', '/public/js/login.js', '/public/js/i18n.js', '/shared/i18n.js',
  '/public/js/theme-boot.js', '/public/js/theme.js']);
const isPublic = (p) => PUBLIC_FILES.has(p) || /^\/shared\/i18n\/[a-z]{2,3}\.js$/.test(p);
const authRoutes = {
  'GET /api/auth/state': (req, res) => json(res, { ...auth.state(), google: google.ready(), telegram: bot.me?.username || null, langs: LANGS }),
  // Регистрация: шаг 1 — письмо с кодом (verify), шаг 2 — код → аккаунт и вход.
  'POST /api/auth/register': async (req, res) => {
    const r = await auth.register(await body(req), clientInfo(req));
    if (r.verify) return json(res, r);
    setSession(req, res, { user: r.user, first: r.first }, r);
  },
  'POST /api/auth/verify': async (req, res) => {
    const b = await body(req);
    const r = await auth.confirmSignup(b.id, b.code, clientInfo(req));
    setSession(req, res, { user: r.user, first: r.first }, r);
  },
  'POST /api/auth/resend': async (req, res) => json(res, await auth.resend((await body(req)).id, clientInfo(req))),
  'POST /api/auth/login': async (req, res) => {
    const b = await body(req);
    const r = await auth.login(b.login, b.password, clientInfo(req));
    setSession(req, res, { user: r.user }, r);
  },
  // Забыли пароль: код на почту → новый пароль.
  'POST /api/auth/forgot': async (req, res) => { const b = await body(req); json(res, await auth.startReset(b.email, clientInfo(req), b.lang)); },
  'POST /api/auth/reset': async (req, res) => {
    const b = await body(req);
    const r = await auth.finishReset(b.id, b.code, b.password, clientInfo(req));
    setSession(req, res, { user: r.user }, r);
  },
  'POST /api/auth/logout': (req, res) => { auth.logout(req); json(res, { ok: true }, 200, { 'set-cookie': clearCookie }); },
  // Google: переход на страницу Google и возврат оттуда.
  'GET /api/auth/google': (req, res, q) => {
    const link = q.get('mode') === 'link';
    const user = link ? auth.user(req) : null;
    try {
      if (link && !user) return redirect(res, '/login');
      const { url, state } = google.start(originOf(req), link ? 'link' : 'login', user?.id ?? null, q.get('lang') || 'ru');
      redirect(res, url, [cookie(req, OAUTH_COOKIE, state, 600, '/api/auth/google')]);
    } catch (e) {
      redirect(res, (link ? '/?error=' : '/login?error=') + encodeURIComponent(e.message) + (link ? '#settings' : ''));
    }
  },
  'GET /api/auth/google/callback': async (req, res, q) => {
    const clear = cookie(req, OAUTH_COOKIE, '', 0, '/api/auth/google');
    let r = null;
    try {
      r = await google.finish(q, parseCookies(req.headers.cookie)[OAUTH_COOKIE]);
      if (r.mode === 'link') {
        const user = auth.user(req);
        if (!user || user.id !== r.uid) throw Object.assign(new Error('Войдите в аккаунт и привяжите Google ещё раз.'), { code: 401 });
        auth.external(r.profile, clientInfo(req), 'link', user.id);
        return redirect(res, '/?linked=google#settings', [clear]);
      }
      const s = auth.external(r.profile, clientInfo(req), 'login');
      redirect(res, '/', [clear, cookie(req, COOKIE, s.token, s.maxAge)]);
    } catch (e) {
      redirect(res, (r?.mode === 'link' ? '/?error=' : '/login?error=') + encodeURIComponent(e.message) + (r?.mode === 'link' ? '#settings' : ''), [clear]);
    }
  },
  // Telegram: ссылка на бота; затем страница опрашивает, подтвердил ли человек вход в боте.
  'POST /api/auth/telegram': async (req, res) => {
    if (!bot.me) throw Object.assign(new Error('Вход через Telegram ещё не настроен администратором.'), { code: 503 });
    const b = await body(req);
    const info = clientInfo(req);
    const { token, url } = tg.create('login', { ip: info.ip, ua: info.ua, lang: LANGS[b.lang] ? b.lang : 'ru' });
    json(res, { url, bot: bot.me.username }, 200, { 'set-cookie': cookie(req, TGL_COOKIE, token, 300, '/api/auth/telegram') });
  },
  'GET /api/auth/telegram': async (req, res) => {
    const token = parseCookies(req.headers.cookie)[TGL_COOKIE];
    const p = tg.get(token);
    if (!p || p.kind !== 'login') return json(res, { status: 'expired' });
    if (p.status === 'wait') return json(res, { status: 'wait' });
    tg.take(token);
    const clear = cookie(req, TGL_COOKIE, '', 0, '/api/auth/telegram');
    if (p.status !== 'ok') return json(res, { status: 'denied' }, 200, { 'set-cookie': clear });
    const r = auth.external({ ...p.from.profile, lang: p.lang }, clientInfo(req), 'login');
    setSession(req, res, { status: 'ok', user: r.user, first: r.first }, r, [clear]);
  },
};
// Что меняет общие для всех настройки, нагружает лимит API или касается других пользователей — только администратору.
const ADMIN_ONLY = new Set(['POST /api/settings', 'POST /api/telegram/test', 'GET /api/telegram/chats', 'POST /api/backtest',
  'GET /api/users', 'POST /api/users', 'POST /api/users/registration', 'GET /api/users/history',
  'GET /api/security', 'POST /api/security/seen', 'POST /api/mail/test', 'GET /api/integrations',
  'GET /api/ipbans', 'POST /api/ipbans', 'DELETE /api/ipbans', 'GET /api/billing/admin', 'POST /api/billing/admin', 'GET /api/billing/user',
  'GET /api/billing/promos', 'GET /api/billing/partners', 'POST /api/billing/preview',
  'POST /api/formations/delete', 'POST /api/formations/close', 'POST /api/formations/manual']);
// Разделы по тарифу: без него эти запросы отвечают «доступно по тарифу».
const FEATURE_ROUTES = { 'GET /api/formations': 'signals', 'GET /api/stats': 'signals', 'GET /api/pending': 'signals', 'GET /api/checks': 'signals',
  'GET /api/backtest': 'signals', 'GET /api/densities': 'densities' };

// ---------- Гости (не вошли) ----------
// Сайт открыт для просмотра: страница, данные рынка, свечи и цены тарифов. Всё, что сохраняет или меняет, — только после входа.
const GUEST_ROUTES = {
  'GET /api/auth/me': () => ({ user: null, guest: { billing: billing.brief(0) } }),
  'GET /api/init': (q) => { const d = routes['GET /api/init'](q); return { ...d, status: publicStatus(d.status || status()) }; }, // без служебного статуса сервера
  'GET /api/klines': (q) => routes['GET /api/klines'](q),
  'GET /api/densities': (q) => routes['GET /api/densities'](q),
  'GET /api/formations': (q) => routes['GET /api/formations'](q),
  'GET /api/billing': () => billing.guestView(),
  'GET /api/drawings': () => [],
  'GET /api/alerts': () => ({ price: [], recent: [] }),
};
// Защита от перегрузки: не больше 300 запросов в минуту и 6 открытых вкладок с одного адреса, всего 1000 гостевых вкладок.
const guestHits = new Map(); // ip → { n, t }
const guestStreams = new Map(); // ip → открытых потоков событий
let guestStreamsAll = 0;
function guestOk(ip) {
  const now = Date.now();
  let h = guestHits.get(ip);
  if (!h || now - h.t > 60e3) {
    if (guestHits.size > 20000) guestHits.clear();
    h = { n: 0, t: now };
    guestHits.set(ip, h);
  }
  return ++h.n <= 300;
}

const getPath = (o, p) => p.split('.').reduce((a, k) => a?.[k], o);
function maskSecrets(st) {
  const out = JSON.parse(JSON.stringify(st));
  for (const p of SECRETS) {
    const [a, b] = p.split('.');
    if (out[a]?.[b]) out[a][b] = '•••' + String(out[a][b]).slice(-4);
  }
  return out;
}

/** Файл интерфейса (скрипты, стили, библиотека графиков) по адресу или null. */
function staticFile(p) {
  if (VENDOR[p]) return VENDOR[p];
  for (const [prefix, dir] of Object.entries(STATIC)) {
    if (!p.startsWith(prefix)) continue;
    let rel;
    try { rel = decodeURIComponent(p.slice(prefix.length)); } catch { return null; }
    const file = path.normalize(path.join(dir, rel));
    return file.startsWith(dir + path.sep) ? file : null; // защита от выхода из папки
  }
  return null;
}

function serveFile(res, file) {
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(buf);
  });
}

const sigQuery = (q) => ({
  sym: q.get('symbol') || '', tf: q.get('tf') || '', type: q.get('type') || '', dir: q.get('dir') || '',
  status: q.get('status') || '', result: q.get('result') || '', period: q.get('period') || 'all',
});

async function body(req) {
  let s = '';
  for await (const chunk of req) { s += chunk; if (s.length > 1e6) throw new Error('too large'); }
  return s ? JSON.parse(s) : {};
}

const klineCache = new Map();
const VALID_TF = new Set(['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '1d']);

const routes = {
  'GET /api/init': () => ({
    symbols: [...market.symbols.values()],
    metrics: [...market.metrics.values()],
    status: status(),
    types: FORMATION_TYPES,
  }),
  'GET /api/klines': async (q) => {
    const sym = q.get('symbol'), tf = q.get('tf'), limit = Math.min(+q.get('limit') || 499, 1000);
    if (!market.symbols.has(sym) || !VALID_TF.has(tf)) throw Object.assign(new Error('bad symbol/tf'), { code: 400 });
    const key = `${sym}|${tf}|${limit}`;
    const c = klineCache.get(key);
    if (c && Date.now() - c.ts < 10000) return c.promise;
    const promise = api.klines(sym, tf, limit, 10);
    klineCache.set(key, { ts: Date.now(), promise });
    promise.catch(() => klineCache.delete(key));
    if (klineCache.size > 300) klineCache.delete(klineCache.keys().next().value);
    return promise;
  },
  'GET /api/densities': async (q) => {
    const sym = q.get('symbol');
    if (sym) {
      if (!market.symbols.has(sym)) throw Object.assign(new Error('bad symbol'), { code: 400 });
      return scanner.fresh(sym, settings.densities);
    }
    return scanner.all();
  },
  'GET /api/formations': (q) => detector.query({ ...sigQuery(q), limit: Math.min(+q.get('limit') || 300, 2000) }),
  'GET /api/stats': (q) => detector.stats(sigQuery(q)),
  'GET /api/pending': () => detector.pendingState(),
  'GET /api/checks': () => detector.checksState(),
  'GET /api/backtest': (q) => (q.get('full') === '1' ? backtest.state : backtest.brief()),
  'POST /api/backtest': async (q, req) => {
    const b = await body(req);
    backtest.run(b.coins).catch((e) => console.error('backtest', e));
    await new Promise((r) => setTimeout(r, 50));
    return backtest.brief();
  },
  'GET /api/settings': (q, req, user) => {
    if (user.role === 'admin') return maskSecrets(settings);
    const { telegram, mail: _m, google: _g, security: _s, billing: _b, ...rest } = settings;
    return rest;
  },
  'POST /api/settings': async (q, req) => {
    const patch = await body(req);
    checkBillingPatch(patch.billing);
    const wallets = JSON.stringify(settings.billing.wallets);
    for (const p of SECRETS) { // скрытый (•••) или пустой секрет не затирает сохранённый
      const [a, b] = p.split('.');
      const v = patch[a]?.[b];
      if (v !== undefined && (!v || String(v).startsWith('•••'))) delete patch[a][b];
    }
    const clear = Array.isArray(patch._clear) ? patch._clear.filter((p) => SECRETS.includes(p)) : [];
    delete patch._clear;
    settings = deepMerge(settings, patch);
    for (const p of clear) { const [a, b] = p.split('.'); settings[a][b] = ''; } // ✕ у секрета — удалить сохранённое значение
    if (!settings.detector.tfs?.length) settings.detector.tfs = ['4h'];
    save('settings.json', settings);
    if (patch.security && 'publicIp' in patch.security) findLocalIp();
    if (patch.billing) {
      billing.reset();
      if (JSON.stringify(settings.billing.wallets) !== wallets) billing.pollNow().catch(() => {});
      for (const uid of new Set(clients.values())) sendUser(uid, 'billing', billing.brief(uid)); // открытые вкладки сразу видят новый доступ
    }
    return { ok: true };
  },
  // Интеграции (только администратор): состояние бота, почты и Google, общий чат Telegram.
  'GET /api/integrations': (q, req) => ({
    bot: { username: bot.me?.username || null, ...bot.status },
    google: { ready: google.ready(), redirect: Google.redirectUri(originOf(req)) },
    mail: { ready: mail.ready() },
    localIp: getLocalIp() || null,
  }),
  'GET /api/telegram/chats': () => [...bot.chats.values()],
  'POST /api/telegram/test': async () => {
    if (!settings.telegram.chatId) throw Object.assign(new Error('Общий чат не указан. Свои уведомления проверяйте кнопкой «Отправить тест» в «Кабинет» → «Telegram».'), { code: 400 });
    await bot.send(settings.telegram.chatId, '✅ <b>' + esc(fmt(settings.telegram.lang || 'ru', 'Радар')) + '</b>: ' + esc(fmt(settings.telegram.lang || 'ru', 'тестовое сообщение. Общие оповещения будут приходить сюда.')));
    return { ok: true };
  },
  'POST /api/mail/test': async (q, req, user) => {
    const b = await body(req);
    const u = auth.byId(user.id);
    const to = String(b.to || u.email || '').trim();
    if (!to) throw Object.assign(new Error('Укажите, на какой адрес отправить проверочное письмо.'), { code: 400 });
    await sendMail(settings.mail, {
      to, subject: `${fmt(u.lang, 'Проверка почты')} — ${fmt(u.lang, 'Радар')}`,
      text: fmt(u.lang, 'Это проверочное письмо: радар умеет отправлять почту. Коды подтверждения будут приходить с этого адреса.'),
    });
    return { ok: true, to };
  },
  // Рисунки и алерты на цену — у каждого пользователя свои.
  'GET /api/drawings': (q, req, user) => drawings.forSym(user.id, q.get('symbol')),
  'POST /api/drawings': async (q, req, user) => drawings.upsert(user.id, await body(req), (s) => market.symbols.has(s)),
  'DELETE /api/drawings': (q, req, user) => {
    if (q.get('everything') === '1') drawings.removeAll(user.id, null);
    else if (q.get('all') === '1' && q.get('symbol')) drawings.removeAll(user.id, q.get('symbol'));
    else drawings.remove(user.id, q.get('id'));
    return { ok: true };
  },
  'GET /api/alerts': (q, req, user) => {
    const r = alerts.forUser(user.id);
    return { ...r, recent: r.recent.filter((a) => a.uid || billing.can(user.id, KIND_FEATURE[a.kind])) };
  },
  'POST /api/alerts': async (q, req, user) => {
    const b = await body(req);
    if (!market.symbols.has(b.s) || !(+b.price > 0)) throw Object.assign(new Error('bad alert'), { code: 400 });
    return alerts.addPriceAlert(user.id, b.s, b.price, String(b.note || '').slice(0, 100));
  },
  'DELETE /api/alerts': (q, req, user) => { alerts.removePriceAlert(user.id, q.get('id')); return { ok: true }; },
  // Свой аккаунт: почта, способы входа, язык, Telegram
  'GET /api/auth/me': (q, req, user) => ({ user: { id: user.id, login: user.login, role: user.role, lang: user.lang, theme: user.theme, passTemp: user.passTemp || undefined, billing: billing.brief(user.id) } }),
  // Тариф: свой доступ, тарифы, счёт и история оплат.
  'GET /api/billing': (q, req, user) => billing.mine(user.id),
  'POST /api/billing/invoice': async (q, req, user) => { const b = await body(req); return billing.invoice(user.id, b.plan, b.method, b.promo); },
  'POST /api/billing/promo': async (q, req, user) => billing.promoInfo(user.id, (await body(req)).code),
  'POST /api/billing/redeem': async (q, req, user) => billing.redeem(user.id, (await body(req)).code),
  // Партнёрская программа: своя ссылка, рефералы, начисления, вывод.
  'GET /api/ref': (q, req, user) => billing.refInfo(user.id),
  'POST /api/ref/payout': async (q, req, user) => billing.requestPayout(user.id, await body(req)),
  'GET /api/billing/promos': () => billing.promoAdmin(),
  'GET /api/billing/partners': () => billing.refAdmin(),
  'POST /api/billing/cancel': (q, req, user) => billing.cancel(user.id),
  'POST /api/billing/check': (q, req, user) => billing.check(user.id),
  'POST /api/billing/claim': async (q, req, user) => billing.claim(user.id, (await body(req)).txid),
  'GET /api/billing/admin': () => billing.adminState(),
  'POST /api/billing/admin': async (q, req, user) => billing.admin(user, await body(req)),
  // Посмотреть сайт как пользователь без тарифа (только администратор; до перезапуска радара или до выхода из просмотра).
  'POST /api/billing/preview': async (q, req, user) => { const b = await body(req); return billing.setPreview(user.id, !!b.on); },
  // Журнал сделок (только администратор): удалить сделку, закрыть по рынку, открыть свою.
  'POST /api/formations/delete': async (q, req) => { const b = await body(req); if (!detector.remove(String(b.id || ''))) throw Object.assign(new Error('Сделка не найдена.'), { code: 404 }); return { ok: true }; },
  'POST /api/formations/close': async (q, req) => detector.closeNow(String((await body(req)).id || '')),
  'POST /api/formations/manual': async (q, req, user) => detector.manual(await body(req), user.login),
  'GET /api/billing/user': (q) => billing.userPayments(+q.get('id')),
  'GET /api/account': (q, req, user) => ({ ...auth.account(user), billing: billing.brief(user.id), integrations: { google: google.ready(), telegram: bot.me?.username || null, mail: mail.ready() } }),
  // Свой чат или канал для уведомлений: бот должен быть в нём, а вы — его администратором.
  'POST /api/account/tgchat': async (q, req, user) => {
    const b = await body(req);
    const u = auth.byId(user.id);
    if (b.remove) { auth.setTgChat(user.id, null); tgCache = null; return auth.account(user); }
    if (b.mode && !b.chat && u.tg_chat) { auth.setTgChat(user.id, { id: u.tg_chat, title: u.tg_chat_title, mode: b.mode }); tgCache = null; return auth.account(user); }
    if (!bot.me) throw Object.assign(new Error('Telegram-бот ещё не настроен администратором.'), { code: 503 });
    if (!u.tg_id) throw Object.assign(new Error('Сначала привяжите Telegram — так бот проверит, что чат ваш.'), { code: 400 });
    let id = String(b.chat || '').trim().replace(/^https?:\/\/t\.me\//i, '@').replace(/\/$/, '');
    if (!/^(-?\d{5,20}|@[A-Za-z0-9_]{4,64})$/.test(id)) throw Object.assign(new Error('Укажите @имя канала или группы либо числовой ID чата (например -1001234567890).'), { code: 400 });
    let chat, member;
    try { chat = await bot.call('getChat', { chat_id: id }); } catch { throw Object.assign(new Error(`Бот не видит этот чат. Добавьте @${bot.me.username} в чат или канал (в канал — администратором) и попробуйте снова.`), { code: 400 }); }
    try { member = await bot.call('getChatMember', { chat_id: chat.id, user_id: u.tg_id }); } catch { member = null; }
    if (chat.type !== 'private' && !['creator', 'administrator'].includes(member?.status)) throw Object.assign(new Error('Вы не администратор этого чата: уведомления можно направить только в свой чат или канал.'), { code: 403 });
    if (chat.type === 'private' && String(chat.id) !== String(u.tg_id)) throw Object.assign(new Error('Это чужой личный чат.'), { code: 403 });
    try { await bot.send(chat.id, '✅ <b>' + esc(fmt(u.lang, 'Радар')) + '</b>: ' + esc(fmt(u.lang, 'уведомления будут приходить в этот чат.'))); }
    catch (e) { throw Object.assign(new Error(`Бот не может писать в этот чат: ${e.message}. В канале бот должен быть администратором с правом публикации.`), { code: 400 }); }
    auth.setTgChat(user.id, { id: chat.id, title: chat.title || (chat.username ? '@' + chat.username : String(chat.id)), mode: b.mode || 'both' });
    tgCache = null;
    return auth.account(user);
  },
  'POST /api/auth/password': async (q, req, user) => { const b = await body(req); return auth.changePassword(user, b.old, b.password); },
  'POST /api/account/email': async (q, req, user) => auth.startEmail(user, (await body(req)).email, clientInfo(req)),
  'POST /api/account/email/verify': async (q, req, user) => { const b = await body(req); return auth.confirmEmail(user, b.id, b.code, clientInfo(req)); },
  'POST /api/account/resend': async (q, req) => auth.resend((await body(req)).id, clientInfo(req)),
  'POST /api/account/lang': async (q, req, user) => { auth.setLang(user.id, (await body(req)).lang); tgCache = null; return { ok: true }; },
  'POST /api/account/theme': async (q, req, user) => auth.setTheme(user.id, (await body(req)).theme),
  'POST /api/account/unlink': async (q, req, user) => { const r = auth.unlink(user, (await body(req)).provider); tgCache = null; return r; },
  'POST /api/account/logout-others': (q, req, user) => auth.logoutOthers(user),
  'POST /api/account/notify': async (q, req, user) => { auth.setTgNotify(user.id, await body(req)); tgCache = null; return auth.account(user); },
  'POST /api/account/telegram': (q, req, user) => {
    if (!bot.me) throw Object.assign(new Error('Telegram-бот ещё не настроен администратором.'), { code: 503 });
    const info = clientInfo(req);
    return tg.create('link', { uid: user.id, ip: info.ip, ua: info.ua });
  },
  'GET /api/account/telegram': (q, req, user) => {
    const p = tg.get(q.get('token'));
    return !p || p.uid !== user.id ? { status: 'expired' } : { status: p.status, error: p.error || '' };
  },
  'POST /api/account/tgtest': async (q, req, user) => {
    const u = auth.byId(user.id);
    if (!u.tg_id) throw Object.assign(new Error('Сначала привяжите Telegram.'), { code: 400 });
    for (const chat of userChats(u)) await bot.send(chat, '✅ <b>' + esc(fmt(u.lang, 'Радар')) + '</b>: ' + esc(fmt(u.lang, 'тестовое сообщение. Уведомления будут приходить сюда.')));
    return { ok: true, chats: userChats(u).length };
  },
  // Пользователи и безопасность (только администратор)
  'GET /api/users': () => ({ ...billing.decorate(auth.users()), localIps: localIps() }),
  'GET /api/users/history': (q) => ({ ...auth.history(q.get('id')), localIps: localIps() }),
  'GET /api/security': () => auth.securityEvents(),
  'POST /api/security/seen': () => auth.markEventsSeen(),
  'POST /api/users': async (q, req, user) => {
    const b = await body(req);
    if (b.action === 'temppass') return auth.tempPassword(user, b.id);
    const r = auth.manage(user, b.id, b.action, b);
    return r?.list ? billing.decorate(r) : r;
  },
  'GET /api/ipbans': () => auth.ipBanList(),
  'POST /api/ipbans': async (q, req, user) => { const b = await body(req); return auth.addIpBan(user, b.ip, b); },
  'DELETE /api/ipbans': (q) => auth.removeIpBan(q.get('ip')),
  'POST /api/users/registration': async (q, req) => auth.setRegistration(!!(await body(req)).open),
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  try {
    // Запросы, меняющие данные, — только со страниц самого радара (защита от подделки запроса с чужого сайта).
    if (req.method !== 'GET' && req.headers.origin) {
      let host = '';
      try { host = new URL(req.headers.origin).host; } catch {}
      if (host !== req.headers.host) return json(res, { error: 'Запрос с чужого сайта отклонён.' }, 403);
    }
    const key = `${req.method} ${p}`;
    // Партнёрская ссылка /?ref=код: запомнить партнёра на 30 дней (засчитается, если человек зарегистрируется) и убрать код из адреса.
    if (req.method === 'GET' && (p === '/' || p === '/login') && url.searchParams.has('ref')) {
      const code = String(url.searchParams.get('ref') || '').toLowerCase();
      const cookies = [];
      if (!auth.user(req) && validRef(code) && parseCookies(req.headers.cookie)[REF_COOKIE] !== code) {
        countClick(code);
        cookies.push(cookie(req, REF_COOKIE, code, 30 * 86400));
      }
      url.searchParams.delete('ref');
      return redirect(res, p + (url.search || ''), cookies);
    }
    if (authRoutes[key]) return await authRoutes[key](req, res, url.searchParams);
    if (p === '/login' && auth.user(req)) return redirect(res, '/'); // уже вошёл
    if (isPublic(p)) return serveFile(res, p === '/login' ? path.join(ROOT, 'public/login.html') : path.join(ROOT, p.slice(1)));

    const user = auth.user(req);
    if (!user) {
      // Гость: смотреть можно всё, действовать — после входа (страница сама предложит войти или зарегистрироваться).
      if (p === '/' || p === '/index.html') return serveFile(res, path.join(ROOT, 'public/index.html'));
      const ip = clientInfo(req).ip || '?';
      if (req.method === 'GET' && GUEST_ROUTES[key]) {
        if (!guestOk(ip)) return json(res, { error: 'Слишком много запросов — подождите минуту.' }, 429);
        if (FEATURE_ROUTES[key] && !billing.can(0, FEATURE_ROUTES[key])) return json(res, { error: 'Этот раздел доступен по тарифу.', paywall: FEATURE_ROUTES[key] }, 402);
        return json(res, await GUEST_ROUTES[key](url.searchParams, req));
      }
      if (p === '/events') {
        const n = guestStreams.get(ip) || 0;
        if (n >= 6 || guestStreamsAll >= 1000) return json(res, { error: 'Слишком много открытых вкладок.' }, 429);
        guestStreams.set(ip, n + 1);
        guestStreamsAll++;
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        clients.set(res, 0);
        send(res, 'status', publicStatus(status()));
        req.on('close', () => {
          clients.delete(res);
          guestStreamsAll--;
          const m = (guestStreams.get(ip) || 1) - 1;
          if (m > 0) guestStreams.set(ip, m); else guestStreams.delete(ip);
        });
        return;
      }
      const file = req.method === 'GET' ? staticFile(p) : null;
      if (file) return serveFile(res, file);
      return json(res, { error: 'Нужно войти в аккаунт.', auth: false }, 401);
    }
    if (p === '/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      clients.set(res, user.id);
      send(res, 'status', status());
      req.on('close', () => clients.delete(res));
      return;
    }
    const route = routes[key];
    if (route) {
      if (ADMIN_ONLY.has(key) && user.role !== 'admin') throw forbidden();
      if (FEATURE_ROUTES[key] && !billing.can(user.id, FEATURE_ROUTES[key])) {
        return json(res, { error: 'Этот раздел доступен по тарифу.', paywall: FEATURE_ROUTES[key] }, 402);
      }
      return json(res, await route(url.searchParams, req, user));
    }
    if (p === '/' || p === '/index.html') return serveFile(res, path.join(ROOT, 'public/index.html'));
    const file = staticFile(p);
    if (file) return serveFile(res, file);
    res.writeHead(404); res.end('Not found');
  } catch (e) {
    json(res, { error: e.message, ...(e.ban ? { ban: e.ban } : {}) }, e.code || 500);
  }
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.log(`\n  Радар уже запущен в другом окне — открываю http://localhost:${PORT}\n`);
    if (process.argv.includes('--open')) exec(process.platform === 'win32' ? `start "" http://localhost:${PORT}` : `open http://localhost:${PORT}`);
    setTimeout(() => process.exit(0), 1500);
  } else throw e;
});

server.listen(PORT, process.env.HOST || '127.0.0.1', async () => {
  console.log(`\n  Радар запущен: http://localhost:${PORT}\n  (окно не закрывайте — пока оно открыто, скринер работает)\n`);
  if (process.argv.includes('--open')) exec(process.platform === 'win32' ? `start "" http://localhost:${PORT}` : `open http://localhost:${PORT}`);
  bot.start(); // бот работает и без связи с Binance: вход через Telegram не должен зависеть от биржи
  if (process.env.RADAR_OFFLINE) return console.log('Режим без биржи (RADAR_OFFLINE): данные Binance не загружаются.');
  try {
    await market.init();
    console.log(`Монет: ${market.symbols.size}. Загружаю историю свечей…`);
    detector.start();
    alerts.start();
    market.once('historyLoaded', () => scanner.start());
  } catch (e) {
    console.error('Не удалось подключиться к Binance:', e.message);
  }
});

const shutdown = () => { detector.saver.flush(); detector.pendSaver?.flush(); process.exit(0); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
