// Промокоды: скидка в процентах или долларах на тариф, либо бесплатные дни доступа.
// Ограничения: срок действия, число использований, только первая оплата, только выбранные тарифы.
// Партнёрский код: кто им воспользовался (и ещё ничей не реферал), становится рефералом партнёра.
import crypto from 'node:crypto';
import { db, tx } from './db.js';

export const PROMO_KINDS = ['percent', 'amount', 'days'];
const err = (message, code = 400) => Object.assign(new Error(message), { code });
const round2 = (x) => Math.round(x * 100) / 100;
export const normCode = (c) => String(c || '').trim().toUpperCase().replace(/\s+/g, '');

const q = {
  get: db.prepare('SELECT * FROM promos WHERE code = ?'),
  ins: db.prepare(`INSERT INTO promos (code, kind, value, plans, max_uses, new_only, expires, partner_id, note, active, created, by)
                   VALUES (:code, :kind, :value, :plans, :max_uses, :new_only, :expires, :partner_id, :note, 1, :created, :by)`),
  all: db.prepare(`SELECT p.*, u.login AS partner FROM promos p LEFT JOIN users u ON u.id = p.partner_id ORDER BY p.created DESC LIMIT 500`),
  usedBy: db.prepare('SELECT 1 FROM promo_uses WHERE code = ? AND user_id = ? LIMIT 1'),
  addUse: db.prepare('INSERT INTO promo_uses (code, user_id, login, at, payment_id, kind, value, discount) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
  inc: db.prepare('UPDATE promos SET uses = uses + 1 WHERE code = ?'),
  uses: db.prepare('SELECT * FROM promo_uses WHERE code = ? ORDER BY at DESC LIMIT 300'),
  setActive: db.prepare('UPDATE promos SET active = ? WHERE code = ?'),
  del: db.prepare('DELETE FROM promos WHERE code = ?'),
  userByLogin: db.prepare('SELECT id, login FROM users WHERE login = ? COLLATE NOCASE'),
};

/** Промокод для показа пользователю и в админке. */
export function promoView(p) {
  return { code: p.code, kind: p.kind, value: p.value, plans: p.plans ? JSON.parse(p.plans) : null, newOnly: !!p.new_only,
    expires: p.expires || null, maxUses: p.max_uses ?? null, uses: p.uses, active: !!p.active, partner: p.partner || null,
    note: p.note || '', created: p.created, by: p.by || '' };
}

/** Можно ли применить код: бросает ошибку с понятной причиной. planId — для скидки на конкретный тариф. */
export function checkPromo(code, { uid, planId = null, paidBefore = false } = {}) {
  code = normCode(code);
  if (!code) throw err('Введите промокод.');
  const p = q.get.get(code);
  if (!p || !p.active) throw err('Такого промокода нет.', 404);
  if (p.expires && p.expires < Date.now()) throw err('Срок действия промокода закончился.', 410);
  if (p.max_uses != null && p.uses >= p.max_uses) throw err('Промокод уже использован максимальное число раз.', 410);
  if (uid && q.usedBy.get(p.code, uid)) throw err('Вы уже использовали этот промокод.', 409);
  if (p.new_only && paidBefore) throw err('Этот промокод — только для первой оплаты.', 409);
  const plans = p.plans ? JSON.parse(p.plans) : null;
  if (planId && plans && !plans.includes(planId)) throw err('Промокод не действует на этот тариф.', 409);
  return p;
}

/** Скидка по промокоду на цену price, $. */
export function promoDiscount(p, price) {
  if (!p) return 0;
  if (p.kind === 'percent') return Math.min(price, round2((price * p.value) / 100));
  if (p.kind === 'amount') return Math.min(price, round2(p.value));
  return 0;
}

/** Код использован (оплата прошла или дни выданы). */
export function usePromo(p, user, paymentId, discount) {
  q.addUse.run(p.code, user.id, user.login, Date.now(), paymentId ?? null, p.kind, p.value, discount ?? null);
  q.inc.run(p.code);
}

export function createPromo(admin, b, planIds) {
  const code = normCode(b.code) || 'RADAR-' + crypto.randomBytes(4).toString('hex').toUpperCase().slice(0, 6);
  if (!/^[A-Z0-9_-]{3,32}$/.test(code)) throw err('Код — от 3 до 32 символов: латинские буквы, цифры, «-» и «_».');
  if (q.get.get(code)) throw err('Такой промокод уже есть.', 409);
  const kind = String(b.kind);
  if (!PROMO_KINDS.includes(kind)) throw err('Выберите, что даёт промокод.');
  const value = +b.value;
  if (kind === 'percent' && !(value > 0 && value <= 100)) throw err('Скидка — от 1 до 100%.');
  if (kind === 'amount' && !(value > 0 && value < 1e6)) throw err('Скидка в долларах — больше нуля.');
  if (kind === 'days' && !(Number.isInteger(value) && value >= 1 && value <= 3650)) throw err('Дней — от 1 до 3650.');
  const plans = Array.isArray(b.plans) ? b.plans.filter((x) => planIds.includes(x)) : [];
  const maxUses = b.maxUses === '' || b.maxUses == null ? null : Math.round(+b.maxUses);
  if (maxUses != null && !(maxUses >= 1 && maxUses <= 1e6)) throw err('Число использований — от 1 (или пусто — без ограничения).');
  const expires = b.expires ? +b.expires : null;
  if (expires != null && !(expires > Date.now())) throw err('Дата окончания должна быть в будущем.');
  let partner = null;
  if (String(b.partner || '').trim()) {
    partner = q.userByLogin.get(String(b.partner).trim().replace(/^@/, ''));
    if (!partner) throw err('Партнёр не найден: проверьте логин.', 404);
  }
  q.ins.run({ code, kind, value: kind === 'days' ? value : round2(value), plans: plans.length && kind !== 'days' ? JSON.stringify(plans) : null,
    max_uses: maxUses, new_only: b.newOnly ? 1 : 0, expires, partner_id: partner?.id ?? null, note: String(b.note || '').slice(0, 200) || null,
    created: Date.now(), by: admin.login });
  return code;
}

export const listPromos = () => q.all.all().map(promoView);
export const promoUses = (code) => q.uses.all(normCode(code));
export function setPromoActive(code, on) { if (!q.setActive.run(on ? 1 : 0, normCode(code)).changes) throw err('Промокод не найден.', 404); }
export function deletePromo(code) { tx(() => { if (!q.del.run(normCode(code)).changes) throw err('Промокод не найден.', 404); }); }
export const getPromo = (code) => q.get.get(normCode(code)) || null;
