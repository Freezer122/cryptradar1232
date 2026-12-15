// Партнёрская программа: у каждого своя ссылка /?ref=код. Кто зарегистрировался по ней, становится рефералом,
// и с каждой его оплаты (в криптовалюте) партнёру начисляется процент (по умолчанию 30%) на баланс в долларах.
// Баланс можно вывести (заявку выплачивает администратор вручную со своего кошелька) или оплатить им свой тариф.
import crypto from 'node:crypto';
import { db, tx } from './db.js';

const err = (message, code = 400) => Object.assign(new Error(message), { code });
const round2 = (x) => Math.round(x * 100) / 100;
export const REF_RE = /^[a-z0-9]{6,16}$/;

const q = {
  user: db.prepare('SELECT id, login, role, blocked, ref_code, ref_by, ref_at, ref_clicks, reg_ip, created FROM users WHERE id = ?'),
  byCode: db.prepare('SELECT id, login, blocked FROM users WHERE ref_code = ?'),
  setCode: db.prepare('UPDATE users SET ref_code = ? WHERE id = ? AND ref_code IS NULL'),
  setRef: db.prepare('UPDATE users SET ref_by = ?, ref_at = ? WHERE id = ? AND ref_by IS NULL'),
  click: db.prepare('UPDATE users SET ref_clicks = ref_clicks + 1 WHERE ref_code = ?'),
  sameIp: db.prepare('SELECT 1 FROM user_ips WHERE user_id = ? AND ip = ? LIMIT 1'),
  invited: db.prepare(`SELECT u.id, u.login, u.created,
      (SELECT COALESCE(SUM(amount), 0) FROM ref_rewards w WHERE w.user_id = ? AND w.from_user = u.id AND w.status = 'ok') earned
    FROM users u WHERE u.ref_by = ? ORDER BY u.created DESC LIMIT 200`),
  invitedCount: db.prepare('SELECT COUNT(*) n FROM users WHERE ref_by = ?'),
  rewards: db.prepare(`SELECT * FROM ref_rewards WHERE user_id = ? ORDER BY at DESC LIMIT 100`),
  earned: db.prepare(`SELECT COALESCE(SUM(amount), 0) s, COUNT(DISTINCT from_user) n FROM ref_rewards WHERE user_id = ? AND status = 'ok'`),
  out: db.prepare(`SELECT COALESCE(SUM(CASE WHEN status IN ('paid', 'spent') THEN amount END), 0) done,
      COALESCE(SUM(CASE WHEN status = 'pending' THEN amount END), 0) pending FROM ref_payouts WHERE user_id = ?`),
  payouts: db.prepare('SELECT * FROM ref_payouts WHERE user_id = ? ORDER BY created DESC LIMIT 100'),
  pendingOf: db.prepare(`SELECT 1 FROM ref_payouts WHERE user_id = ? AND status = 'pending' LIMIT 1`),
  hasReward: db.prepare(`SELECT 1 FROM ref_rewards WHERE user_id = ? AND from_user = ? AND status = 'ok' LIMIT 1`),
  addReward: db.prepare(`INSERT OR IGNORE INTO ref_rewards (user_id, from_user, from_login, payment_id, base, pct, amount, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),
  addPayout: db.prepare(`INSERT INTO ref_payouts (user_id, login, amount, method, address, status, created, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),
  payout: db.prepare('SELECT * FROM ref_payouts WHERE id = ?'),
  setPayout: db.prepare('UPDATE ref_payouts SET status = ?, done_at = ?, txid = ?, note = COALESCE(?, note), by = ? WHERE id = ?'),
  allPayouts: db.prepare(`SELECT * FROM ref_payouts WHERE method <> 'balance' ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, created DESC LIMIT 300`),
  pendingCount: db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(amount), 0) s FROM ref_payouts WHERE status = 'pending'`),
  partners: db.prepare(`SELECT u.id, u.login, u.ref_code, u.ref_clicks,
      (SELECT COUNT(*) FROM users r WHERE r.ref_by = u.id) invited,
      (SELECT COUNT(DISTINCT from_user) FROM ref_rewards w WHERE w.user_id = u.id AND w.status = 'ok') paying,
      (SELECT COALESCE(SUM(amount), 0) FROM ref_rewards w WHERE w.user_id = u.id AND w.status = 'ok') earned,
      (SELECT COALESCE(SUM(amount), 0) FROM ref_payouts p WHERE p.user_id = u.id AND p.status IN ('paid', 'spent', 'pending')) taken
    FROM users u WHERE u.ref_code IS NOT NULL OR EXISTS (SELECT 1 FROM users r WHERE r.ref_by = u.id)
    ORDER BY earned DESC, invited DESC, u.ref_clicks DESC LIMIT 300`),
  totals: db.prepare(`SELECT (SELECT COALESCE(SUM(amount), 0) FROM ref_rewards WHERE status = 'ok') earned,
      (SELECT COALESCE(SUM(amount), 0) FROM ref_payouts WHERE status = 'paid') paid,
      (SELECT COALESCE(SUM(amount), 0) FROM ref_payouts WHERE status = 'spent') spent,
      (SELECT COUNT(*) FROM users WHERE ref_by IS NOT NULL) invited`),
};

/** Своя партнёрская ссылка: код создаётся при первом обращении. */
export function refCode(uid) {
  const u = q.user.get(uid);
  if (!u) throw err('Пользователь не найден.', 404);
  if (u.ref_code) return u.ref_code;
  for (let i = 0; i < 5; i++) {
    const code = crypto.randomBytes(6).toString('base64url').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8);
    if (code.length < 6 || q.byCode.get(code)) continue;
    if (q.setCode.run(code, uid).changes) return code;
    return q.user.get(uid).ref_code;
  }
  throw err('Не удалось создать ссылку — попробуйте ещё раз.', 500);
}

/** Переход по ссылке /?ref=код (считаем для статистики партнёра). */
export function countClick(code) { if (REF_RE.test(code)) q.click.run(code); }
export const validRef = (code) => REF_RE.test(String(code || '')) && !!q.byCode.get(code);

/**
 * Новый аккаунт пришёл по ссылке партнёра — запомнить, кто пригласил.
 * Не засчитываем: себя самого, заблокированного партнёра и регистрацию с адреса IP, с которого входил сам партнёр.
 */
export function attachRef(user, code, ip) {
  if (!REF_RE.test(String(code || ''))) return false;
  const p = q.byCode.get(code);
  if (!p || p.blocked || p.id === user.id) return false;
  if (ip && q.sameIp.get(p.id, ip)) return false;
  return q.setRef.run(p.id, Date.now(), user.id).changes > 0;
}
/** Партнёр по промокоду: только если пользователь ещё ничей не реферал. */
export function attachPartner(userId, partnerId) {
  if (!partnerId || partnerId === userId) return false;
  const p = q.user.get(partnerId);
  if (!p || p.blocked) return false;
  return q.setRef.run(partnerId, Date.now(), userId).changes > 0;
}

export function balance(uid) {
  const e = q.earned.get(uid), o = q.out.get(uid);
  return { earned: round2(e.s), paying: e.n, withdrawn: round2(o.done), pending: round2(o.pending), balance: round2(e.s - o.done - o.pending) };
}

/** Начисление партнёру с оплаты реферала. → { partner, amount } или null. */
export function reward(pay, user, cfg) {
  if (!cfg?.enabled || !user?.ref_by || !(pay.usd_paid > 0)) return null;
  const partner = q.user.get(user.ref_by);
  if (!partner || partner.blocked) return null;
  if (cfg.firstOnly && q.hasReward.get(partner.id, user.id)) return null;
  const pct = Math.min(90, Math.max(0, +cfg.pct || 0));
  const base = round2(Math.min(pay.usd_paid, pay.usd || pay.usd_paid));
  const amount = round2((base * pct) / 100);
  if (!(amount > 0)) return null;
  if (!q.addReward.run(partner.id, user.id, user.login, pay.id, base, pct, amount, Date.now()).changes) return null;
  return { partner, amount, base, pct };
}

/** Оплата тарифа с партнёрского баланса (вызывается внутри транзакции billing.js). */
export function spend(uid, login, amount, note) {
  const b = balance(uid);
  if (b.balance + 1e-9 < amount) throw err(`На партнёрском балансе $${b.balance} — не хватает для оплаты.`, 402);
  q.addPayout.run(uid, login, round2(amount), 'balance', null, 'spent', Date.now(), note || null);
}

/** Заявка на вывод партнёрского баланса. */
export function requestPayout(user, cfg, { amount, method, address }, check) {
  amount = round2(+amount);
  const min = +cfg.minPayout || 0;
  return tx(() => {
    const b = balance(user.id);
    if (q.pendingOf.get(user.id)) throw err('Предыдущая заявка ещё не выплачена — дождитесь её.', 409);
    if (!(amount > 0)) throw err('Укажите сумму.');
    if (amount < min) throw err(`Минимальная сумма вывода — $${min}.`);
    if (amount > b.balance + 1e-9) throw err(`Доступно к выводу $${b.balance}.`);
    check(method, address);
    const id = q.addPayout.run(user.id, user.login, amount, method, address, 'pending', Date.now(), null).lastInsertRowid;
    return q.payout.get(Number(id));
  });
}

/** Для «Кабинет» → «Партнёрская программа». */
export function refInfo(uid, cfg, mask) {
  const u = q.user.get(uid);
  return {
    enabled: !!cfg.enabled, pct: +cfg.pct || 0, firstOnly: !!cfg.firstOnly, minPayout: +cfg.minPayout || 0,
    code: cfg.enabled ? refCode(uid) : u.ref_code, clicks: u.ref_clicks, invited: q.invitedCount.get(uid).n,
    ...balance(uid),
    referrals: q.invited.all(uid, uid).map((r) => ({ login: mask(r.login), created: r.created, earned: round2(r.earned) })),
    rewards: q.rewards.all(uid).map((r) => ({ at: r.at, from: mask(r.from_login || ''), base: r.base, pct: r.pct, amount: r.amount, status: r.status })),
    payouts: q.payouts.all(uid).map((p) => ({ id: p.id, at: p.created, amount: p.amount, method: p.method, address: p.address, status: p.status, done: p.done_at, txid: p.txid, note: p.note })),
  };
}

// ---------- Администратор ----------
export function refAdmin() {
  const t = q.totals.get();
  return {
    totals: { earned: round2(t.earned), paid: round2(t.paid), spent: round2(t.spent), invited: t.invited, ...(() => { const p = q.pendingCount.get(); return { pending: p.n, pendingSum: round2(p.s) }; })() },
    partners: q.partners.all().map((p) => ({ ...p, earned: round2(p.earned), balance: round2(p.earned - p.taken) })),
    payouts: q.allPayouts.all(),
  };
}
export const pendingPayouts = () => q.pendingCount.get().n;

/** Заявка выплачена (администратор перевёл деньги сам и указал хэш) или отклонена (деньги вернутся на баланс). */
export function payoutAction(admin, b) {
  const p = q.payout.get(+b.id);
  if (!p || p.status !== 'pending') throw err('Заявка не найдена или уже обработана.', 404);
  if (b.action === 'payout_paid') q.setPayout.run('paid', Date.now(), String(b.txid || '').trim().slice(0, 200) || null, String(b.note || '').slice(0, 300) || null, admin.login, p.id);
  else q.setPayout.run('rejected', Date.now(), null, String(b.note || '').slice(0, 300) || null, admin.login, p.id);
  return q.payout.get(p.id);
}
