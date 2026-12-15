// Тарифы радара: пробный период, доступ к разделам, счета в криптовалюте и автоматическая проверка оплаты,
// промокоды и партнёрская программа.
//
// Как узнаём, кто заплатил: у каждого счёта своя точная сумма (цена + «хвост», например 89.37 USDT или 0.00199730 BTC).
// Радар смотрит поступления на кошельки администратора в открытых блокчейнах (см. chains.js) и включает тариф тому,
// чья сумма пришла. Пришла другая сумма — пользователь вставляет хэш транзакции, и платёж уходит администратору на проверку.
// Деньги идут напрямую на кошельки администратора: радар их не держит и ключей от кошельков не знает.
import { EventEmitter } from 'node:events';
import { db, tx, meta, setMeta } from './db.js';
import { METHODS, METHOD_IDS, FAMILIES, SOURCES, ADDRESS_CHECK, ADDRESS_ERROR, fmtAmount, priceUsd, parseHash, txUrl } from './chains.js';
import * as promo from './promo.js';
import * as ref from './referral.js';

const DAY = 86400e3;
const round2 = (x) => Math.round(x * 100) / 100;
export const PLAN_IDS = ['m1', 'm3', 'm6', 'm12'];
export const FEATURES = ['signals', 'densities', 'grid', 'alerts', 'telegram'];
export const BILLING_DEFAULTS = {
  enabled: true,
  trialDays: 1,        // пробный период для новых аккаунтов, дней (0 — без него)
  trialPerIp: true,    // один пробный период на адрес IP (защита от новых аккаунтов ради пробного)
  invoiceHours: 2,     // сколько показывать счёт (оплату с точной суммой узнаём и позже — в течение 7 дней)
  contact: '',         // куда писать по вопросам оплаты (например, @username)
  wallets: { tron: '', evm: '', sol: '', ton: '', btc: '', ltc: '' }, // кошельки администратора по сетям
  methods: Object.fromEntries(METHOD_IDS.map((id) => [id, true])),     // какие способы оплаты предлагать (если указан кошелёк)
  tronKey: '',         // ключ TronGrid (необязательно)
  tonKey: '',          // ключ toncenter (необязательно)
  rpc: {},             // свои узлы вместо публичных: { eth, bsc, polygon, arbitrum, base, sol }
  plans: {
    m1: { days: 30, price: 89, on: true },
    m3: { days: 90, price: 239, on: true },
    m6: { days: 180, price: 449, on: true },
    m12: { days: 365, price: 799, on: true },
  },
  locked: ['signals', 'densities', 'grid', 'alerts', 'telegram'], // что закрыто без тарифа
  signals: 'admin',    // вкладка «Сигналы»: admin — только администраторам, plan — по тарифу, all — всем
  ref: { enabled: true, pct: 30, firstOnly: false, minPayout: 20 }, // партнёрская программа
};
export const PLAN_NAMES = { m1: 'Месяц', m3: '3 месяца', m6: 'Полгода', m12: 'Год', custom: 'Свой срок', promo: 'Промокод' };
export const MONTHS = { m1: 1, m3: 3, m6: 6, m12: 12 }; // цена «в месяц» и скидка — от цены месячного тарифа
const OFFCHAIN = ['manual', 'promo', 'balance'];

const err = (message, code = 400) => Object.assign(new Error(message), { code });
/** Логин партнёру показываем не целиком: «al***». */
export const maskLogin = (l) => (l ? String(l).slice(0, 2) + '***' : '—');

const USER_COLS = 'id, login, role, blocked, created, reg_ip, paid_until, plan, lang, tg_id, ref_by, trial_off';
const q = {
  user: db.prepare(`SELECT ${USER_COLS} FROM users WHERE id = ?`),
  userByLogin: db.prepare(`SELECT ${USER_COLS} FROM users WHERE login = ? COLLATE NOCASE`),
  earlierSameIp: db.prepare(`SELECT 1 FROM users WHERE reg_ip = ? AND id <> ? AND role <> 'admin' AND created < ? AND created > ? LIMIT 1`),
  allUsers: db.prepare('SELECT id, role, created, reg_ip, paid_until, plan FROM users'),
  setPaid: db.prepare('UPDATE users SET paid_until = ?, plan = ?, plan_remind = NULL WHERE id = ?'),
  setTrialOff: db.prepare('UPDATE users SET trial_off = ? WHERE id = ?'),
  insPay: db.prepare(`INSERT INTO payments (user_id, login, plan, days, price, amount, network, address, status, created, expires, paid_at, txid, paid_amount, from_addr, until, note, by,
                        coin, decimals, rate, usd, usd_paid, promo, discount)
                      VALUES (:uid, :login, :plan, :days, :price, :amount, :network, :address, :status, :created, :expires, :paid_at, :txid, :paid_amount, :from_addr, :until, :note, :by,
                        :coin, :decimals, :rate, :usd, :usd_paid, :promo, :discount)`),
  pay: db.prepare('SELECT * FROM payments WHERE id = ?'),
  setPay: db.prepare(`UPDATE payments SET status = :status, paid_at = :paid_at, txid = :txid, paid_amount = :paid_amount, from_addr = :from_addr,
                      until = :until, by = :by, usd_paid = :usd_paid, note = COALESCE(:note, note) WHERE id = :id`),
  setStatus: db.prepare('UPDATE payments SET status = ? WHERE id = ?'),
  // Отклонённый платёж отпускает транзакцию (её можно зачесть другому), а хэш остаётся в заметке.
  reject: db.prepare(`UPDATE payments SET status = 'rejected', note = 'TxID: ' || txid, txid = NULL WHERE id = ?`),
  wasRejected: db.prepare(`SELECT 1 FROM payments WHERE user_id = ? AND status = 'rejected' AND note = ? LIMIT 1`),
  openOf: db.prepare(`SELECT * FROM payments WHERE user_id = ? AND status = 'open' ORDER BY created DESC`),
  lastInvoice: db.prepare(`SELECT * FROM payments WHERE user_id = ? AND network NOT IN ('manual', 'promo', 'balance') AND status IN ('open', 'expired', 'cancelled')
                           AND created > ? ORDER BY created DESC LIMIT 1`),
  reviewOf: db.prepare(`SELECT * FROM payments WHERE user_id = ? AND status = 'review' ORDER BY created DESC LIMIT 1`),
  mine: db.prepare(`SELECT * FROM payments WHERE user_id = ? AND status NOT IN ('cancelled', 'expired', 'open') ORDER BY COALESCE(paid_at, created) DESC LIMIT 50`),
  paidBefore: db.prepare(`SELECT 1 FROM payments WHERE user_id = ? AND status = 'paid' AND network NOT IN ('balance') LIMIT 1`),
  recentInvoices: db.prepare('SELECT COUNT(*) n FROM payments WHERE user_id = ? AND created > ?'),
  usedAmounts: db.prepare(`SELECT amount FROM payments WHERE network = ? AND created > ? AND amount >= ? AND amount < ?`),
  matchAmount: db.prepare(`SELECT * FROM payments WHERE network = ? AND amount = ? AND address = ? AND status IN ('open', 'expired', 'cancelled')
                           AND created <= ? AND created > ? ORDER BY created DESC LIMIT 1`),
  expire: db.prepare(`UPDATE payments SET status = 'expired' WHERE status = 'open' AND expires < ?`),
  openMethods: db.prepare(`SELECT DISTINCT network FROM payments WHERE status = 'open' AND expires > ?`),
  insTx: db.prepare('INSERT OR IGNORE INTO chain_tx (txid, network, to_addr, from_addr, amount, ts, seen, hash, decimals) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'),
  getTx: db.prepare('SELECT * FROM chain_tx WHERE txid = ?'),
  txByHash: db.prepare('SELECT * FROM chain_tx WHERE hash = ? OR txid = ?'),
  linkTx: db.prepare('UPDATE chain_tx SET payment_id = ? WHERE txid = ?'),
  hideTx: db.prepare('UPDATE chain_tx SET hidden = 1 WHERE txid = ?'),
  unmatched: db.prepare('SELECT * FROM chain_tx WHERE payment_id IS NULL AND hidden = 0 ORDER BY ts DESC LIMIT 100'),
  allPays: db.prepare(`SELECT * FROM payments WHERE status NOT IN ('cancelled') ORDER BY COALESCE(paid_at, created) DESC LIMIT 500`),
  revenue: db.prepare(`SELECT COALESCE(SUM(usd_paid), 0) s, COUNT(*) n FROM payments WHERE status = 'paid' AND usd_paid IS NOT NULL AND paid_at > ?`),
  review: db.prepare(`SELECT COUNT(*) n FROM payments WHERE status = 'review'`),
  paidByUser: db.prepare(`SELECT user_id, COALESCE(SUM(usd_paid), 0) s, COUNT(*) n FROM payments WHERE status = 'paid' AND usd_paid IS NOT NULL GROUP BY user_id`),
  ending: db.prepare('SELECT id, login, lang, tg_id, paid_until, plan, plan_remind FROM users WHERE paid_until > ? AND paid_until < ? AND blocked = 0'),
  remind: db.prepare('UPDATE users SET plan_remind = ? WHERE id = ?'),
};

export class Billing extends EventEmitter {
  constructor(getCfg) {
    super();
    this.getCfg = getCfg;
    this.cache = new Map();       // uid → { at, a } — доступ, чтобы не читать базу на каждое событие
    this.preview = new Set();     // администраторы, которые смотрят сайт как пользователь без тарифа
    this.srcState = new Map();    // источник поступлений → { at, ok, error, found, fails, backoff, polling }
    this.checkAt = new Map();     // uid → когда пользователь последний раз нажимал «Проверить»
    // Пробный период у тех, кто зарегистрировался до появления тарифов, отсчитывается с момента их включения.
    if (!meta('billing_since')) setMeta('billing_since', Date.now());
    this.timer = setInterval(() => this.tick().catch(() => {}), 10e3);
    this.timer.unref?.();
    setTimeout(() => this.tick().catch(() => {}), 3000).unref?.();
  }

  cfg() { return this.getCfg(); }
  reset(uid) { uid ? this.cache.delete(uid) : this.cache.clear(); }
  /** Кошелёк администратора для сети (tron, evm, sol, ton, btc, ltc) или '' — если не указан или с ошибкой. */
  wallet(family) {
    const c = this.cfg();
    const a = String(c.wallets?.[family] || (family === 'tron' ? c.wallet || '' : '')).trim();
    return a && ADDRESS_CHECK[family](a) ? a : '';
  }
  /** Способы оплаты, которые видит пользователь: включены и для их сети указан кошелёк. */
  methodsOn() { const c = this.cfg(); return METHOD_IDS.filter((id) => c.methods?.[id] !== false && this.wallet(METHODS[id].family)); }
  ready() { return this.methodsOn().length > 0; }

  // ---------- Доступ ----------
  trialUntil(u) {
    const c = this.cfg();
    if (!(c.trialDays > 0) || u.role === 'admin' || u.trial_off) return 0; // trial_off — администратор забрал пробный период
    if (c.trialPerIp && u.reg_ip && q.earlierSameIp.get(u.reg_ip, u.id, u.created, u.created - 90 * DAY)) return 0;
    return Math.max(u.created, +meta('billing_since') || 0) + c.trialDays * DAY;
  }

  /** Уровень доступа: off (тарифы выключены), admin, paid, trial, free. hidden — разделы, которых пользователь не видит совсем. */
  access(uidOrUser) {
    const uid = typeof uidOrUser === 'object' ? uidOrUser.id : uidOrUser;
    const now = Date.now();
    const hit = this.cache.get(uid);
    if (hit && now - hit.at < 5000 && (!hit.a.until || hit.a.until > now)) return hit.a;
    const u = typeof uidOrUser === 'object' && 'paid_until' in uidOrUser && 'created' in uidOrUser && 'role' in uidOrUser && 'trial_off' in uidOrUser ? uidOrUser : q.user.get(uid);
    const c = this.cfg();
    const free = (c.locked || []).filter((f) => FEATURES.includes(f));
    let a;
    if (!u) a = { level: 'guest', locked: c.enabled ? free : [] }; // гость (не вошёл): видит то же, что бесплатный пользователь
    else if (u.role === 'admin' && this.preview.has(u.id)) a = { level: c.enabled ? 'free' : 'off', locked: c.enabled ? free : [], preview: true }; // «как без тарифа»
    else if (u.role === 'admin') a = { level: 'admin', locked: [] };
    else if (!c.enabled) a = { level: 'off', locked: [] };
    else {
      const trial = this.trialUntil(u);
      if (u.paid_until > now) a = { level: 'paid', until: u.paid_until, plan: u.plan, locked: [] };
      else if (trial > now) a = { level: 'trial', until: trial, locked: [] };
      else a = { level: 'free', locked: free, expired: u.paid_until || null, trialEnded: trial || null };
    }
    // «Сигналы»: пока раздел только у администраторов — у остальных его нет вовсе (и в тарифе тоже).
    const sig = c.signals || 'admin';
    a.hidden = [];
    if (u?.role !== 'admin' || a.preview) {
      if (sig === 'admin') { a.hidden = ['signals']; if (!a.locked.includes('signals')) a.locked = [...a.locked, 'signals']; }
      else if (sig === 'all') a.locked = a.locked.filter((f) => f !== 'signals');
    }
    this.cache.set(uid, { at: now, a });
    if (this.cache.size > 5000) this.cache.clear();
    return a;
  }
  can(uid, feature) { return !feature || !this.access(uid).locked.includes(feature); }
  brief(uid) { const a = this.access(uid); return { level: a.level, until: a.until || null, plan: a.plan || null, locked: a.locked, hidden: a.hidden, ...(a.preview ? { preview: true } : {}) }; }
  /** Администратор смотрит сайт как пользователь без тарифа (или возвращается обратно). До перезапуска радара. */
  setPreview(uid, on) {
    if (on) this.preview.add(uid); else this.preview.delete(uid);
    this.reset(uid);
    return this.brief(uid);
  }

  // ---------- Для пользователя ----------
  plans() {
    const c = this.cfg();
    const base = c.plans.m1?.price;
    return PLAN_IDS.filter((id) => c.plans[id]?.on !== false && c.plans[id]?.price > 0 && c.plans[id]?.days > 0).map((id) => {
      const p = c.plans[id];
      const perMonth = p.price / MONTHS[id];
      return { id, name: PLAN_NAMES[id], days: p.days, months: MONTHS[id], price: p.price, perMonth: Math.round(perMonth * 100) / 100,
        full: base > 0 ? Math.round(base * MONTHS[id] * 100) / 100 : p.price,
        save: base > 0 && id !== 'm1' ? Math.max(0, Math.round((1 - perMonth / base) * 100)) : 0 };
    });
  }
  methodsView() { return this.methodsOn().map((id) => { const m = METHODS[id]; return { id, coin: m.coin, net: m.net, family: m.family, stable: !!m.stable, slow: !!m.slow }; }); }

  mine(uid) {
    const c = this.cfg();
    const now = Date.now();
    const open = q.openOf.get(uid);
    const inv = open && open.expires > now ? open : q.reviewOf.get(uid);
    return {
      enabled: !!c.enabled, ready: this.ready(), contact: c.contact || '', trialDays: c.trialDays, signals: c.signals || 'admin',
      access: this.access(uid), plans: this.plans(), methods: this.methodsView(), lockable: FEATURES, lockedFree: c.locked,
      invoice: inv ? this.invoiceView(inv) : null,
      history: q.mine.all(uid).map((p) => this.payView(p)),
      paidBefore: !!q.paidBefore.get(uid),
      balance: c.ref?.enabled ? ref.balance(uid).balance : 0,
      ref: c.ref?.enabled ? { pct: +c.ref.pct || 0 } : null,
    };
  }

  /** Страница «Тариф» для гостя: цены и что входит, без счетов и истории. */
  guestView() {
    const c = this.cfg();
    return {
      enabled: !!c.enabled, ready: this.ready(), contact: c.contact || '', trialDays: c.trialDays, signals: c.signals || 'admin',
      access: this.access(0), plans: this.plans(), methods: this.methodsView(), lockable: FEATURES, lockedFree: c.locked,
      invoice: null, history: [], paidBefore: false, balance: 0, ref: c.ref?.enabled ? { pct: +c.ref.pct || 0 } : null, guest: true,
    };
  }

  invoiceView(p) {
    const m = METHODS[p.network];
    return { id: p.id, plan: p.plan, name: PLAN_NAMES[p.plan] || p.plan, days: p.days, price: p.price, usd: p.usd ?? p.price, discount: p.discount || 0, promo: p.promo || null,
      amount: fmtAmount(p.amount, p.decimals ?? 6), coin: p.coin || m?.coin || 'USDT', method: p.network, net: m?.net || p.network, stable: !!m?.stable, slow: !!m?.slow,
      rate: p.rate || 1, address: p.address, status: p.status, created: p.created, expires: p.expires,
      paid: p.paid_amount != null ? fmtAmount(p.paid_amount, p.decimals ?? 6) : null, txid: p.txid, txUrl: txUrl(p.network, p.txid) };
  }
  payView(p) {
    const m = METHODS[p.network];
    const amt = p.paid_amount ?? (m ? p.amount : null);
    return { id: p.id, plan: p.plan, name: PLAN_NAMES[p.plan] || p.plan, days: p.days, status: p.status, created: p.created, paid_at: p.paid_at,
      amount: amt != null && amt > 0 ? fmtAmount(amt, p.decimals ?? 6) : null, coin: p.coin || (m ? m.coin : null), net: m?.net || null,
      usd: p.usd_paid ?? (p.network === 'balance' ? p.usd : null), promo: p.promo || null, discount: p.discount || 0,
      txid: p.txid, txUrl: txUrl(p.network, p.txid), until: p.until, note: p.note, by: p.by, network: p.network };
  }

  /** Проверить промокод (до оплаты): скидка на тариф или бесплатные дни. */
  promoInfo(uid, code) {
    const p = promo.checkPromo(code, { uid, paidBefore: !!q.paidBefore.get(uid) });
    return promo.promoView(p);
  }

  /**
   * Новый счёт: тариф, способ оплаты (usdt_trc20, btc… или balance — с партнёрского баланса) и промокод.
   * Точная сумма — по ней узнаем платёж. Прежний неоплаченный счёт закрывается.
   */
  async invoice(uid, planId, methodId, promoCode) {
    const c = this.cfg();
    if (!c.enabled) throw err('Тарифы выключены — доступ открыт всем.');
    const p = c.plans[planId];
    if (!PLAN_IDS.includes(planId) || !p || p.on === false || !(p.price > 0) || !(p.days > 0)) throw err('Такого тарифа нет.');
    const u = q.user.get(uid);
    if (!u) throw err('Пользователь не найден.', 404);
    const now = Date.now();
    if (q.recentInvoices.get(uid, now - 3600e3).n >= 10) throw err('Слишком много счетов за час — попробуйте позже.', 429);
    let pr = null;
    if (String(promoCode || '').trim()) {
      pr = promo.checkPromo(promoCode, { uid, planId, paidBefore: !!q.paidBefore.get(uid) });
      if (pr.kind === 'days') throw err('Этот промокод даёт бесплатные дни — активируйте его кнопкой «Активировать».');
    }
    const discount = promo.promoDiscount(pr, p.price);
    const usd = round2(p.price - discount);
    const row = { uid, login: u.login, plan: planId, days: p.days, price: p.price, amount: 0, address: null, created: now, expires: null, paid_at: null, txid: null,
      paid_amount: null, from_addr: null, until: null, note: null, by: null, coin: null, decimals: null, rate: null, usd, usd_paid: null, promo: pr?.code || null, discount: discount || null };

    if (usd <= 0) { // скидка 100% — тариф сразу
      const id = Number(q.insPay.run({ ...row, network: 'promo', status: 'promo' }).lastInsertRowid);
      this.apply(q.pay.get(id), null, 'promo', null);
      return { ...this.mine(uid), done: 'promo' };
    }
    if (methodId === 'balance') { // с партнёрского баланса
      if (!c.ref?.enabled) throw err('Оплата с партнёрского баланса выключена.');
      let id;
      tx(() => {
        ref.spend(uid, u.login, usd, `${PLAN_NAMES[planId]}`);
        id = Number(q.insPay.run({ ...row, network: 'balance', status: 'open', coin: 'USD', decimals: 2, rate: 1, amount: Math.round(usd * 100) }).lastInsertRowid);
      });
      this.apply(q.pay.get(id), null, 'paid', null);
      return { ...this.mine(uid), done: 'balance' };
    }
    const m = METHODS[methodId];
    if (!m || !this.methodsOn().includes(methodId)) throw err(this.ready() ? 'Выберите способ оплаты.' : 'Оплата пока не настроена: администратор ещё не указал кошелёк.');
    const rate = m.stable ? 1 : await priceUsd(m.sym);
    const amount = this.uniqueAmount(m, usd / rate);
    tx(() => {
      for (const o of q.openOf.all(uid)) q.setStatus.run('cancelled', o.id);
      q.insPay.run({ ...row, amount, network: m.id, address: this.wallet(m.family), status: 'open', expires: now + Math.max(0.25, +c.invoiceHours || 2) * 3600e3,
        coin: m.coin, decimals: m.prec, rate });
    });
    this.emit('admin');
    this.pollSource(m.src).catch(() => {});
    return this.mine(uid);
  }

  /** Сумма + «хвост», которого нет ни у одного счёта этого способа за 7 дней: по сумме однозначно понятно, чей платёж. */
  uniqueAmount(m, coins) {
    const unit = 10 ** m.prec;
    const base = m.stable ? Math.round(coins * unit) : Math.ceil((coins * unit) / m.round) * m.round;
    const used = new Set(q.usedAmounts.all(m.id, Date.now() - 7 * DAY, base, base + 100 * m.step + 1).map((r) => r.amount));
    const pick = (list) => { for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [list[i], list[j]] = [list[j], list[i]]; } return list.find((a) => !used.has(a)); };
    // Сначала крупный шаг (у USDT — центы, их принимает любая биржа); если все заняты — мельче.
    const a = pick(Array.from({ length: 99 }, (_, i) => base + (i + 1) * m.step))
      ?? (m.fine < m.step ? pick(Array.from({ length: 999 }, (_, i) => base + (i + 1) * m.fine).filter((x) => (x - base) % m.step)) : undefined);
    if (!a) throw err('Слишком много неоплаченных счетов — попробуйте позже.', 429);
    return a;
  }

  cancel(uid) {
    for (const o of q.openOf.all(uid)) q.setStatus.run('cancelled', o.id);
    this.emit('admin');
    return this.mine(uid);
  }

  /** Промокод на бесплатные дни: доступ сразу. */
  redeem(uid, code) {
    const u = q.user.get(uid);
    if (!u) throw err('Пользователь не найден.', 404);
    const pr = promo.checkPromo(code, { uid, paidBefore: !!q.paidBefore.get(uid) });
    if (pr.kind !== 'days') throw err('Этот промокод даёт скидку — выберите тариф и введите код при оплате.');
    const id = Number(q.insPay.run({ uid, login: u.login, plan: 'promo', days: pr.value, price: 0, amount: 0, network: 'promo', address: null, status: 'promo',
      created: Date.now(), expires: null, paid_at: null, txid: null, paid_amount: null, from_addr: null, until: null, note: null, by: null,
      coin: null, decimals: null, rate: null, usd: 0, usd_paid: null, promo: pr.code, discount: null }).lastInsertRowid);
    this.apply(q.pay.get(id), null, 'promo', null);
    return { ...this.mine(uid), done: 'days', days: pr.value };
  }

  /** «Проверить сейчас»: внеочередная проверка поступлений по сети открытого счёта (не чаще раза в 15 секунд). */
  async check(uid) {
    const last = this.checkAt.get(uid) || 0;
    if (Date.now() - last > 15e3) {
      this.checkAt.set(uid, Date.now());
      const inv = q.openOf.get(uid);
      await (inv && METHODS[inv.network] ? this.pollSource(METHODS[inv.network].src) : this.pollAll()).catch(() => {});
    }
    return this.mine(uid);
  }

  /** Пользователь вставил хэш транзакции: точная сумма — зачесть сразу, другая — администратору на проверку. */
  async claim(uid, input) {
    const inv = q.lastInvoice.get(uid, Date.now() - 7 * DAY);
    if (!inv) throw err('Сначала выберите тариф и нажмите «Оплатить» — так понятно, за какой тариф платёж.');
    const m = METHODS[inv.network];
    const hash = parseHash(m.id, input);
    if (!hash) throw err(`Это не похоже на хэш транзакции в сети ${m.net}. Скопируйте TxID (хэш) из кошелька или биржи либо ссылку на обозреватель.`);
    const rows = () => q.txByHash.all(hash, hash).filter((r) => r.network === m.id);
    let list = rows();
    if (!list.length) { await this.pollSource(m.src).catch(() => {}); list = rows(); }
    const src = SOURCES[m.src];
    if (!list.length && src.byHash) {
      const items = await src.byHash({ address: inv.address, cfg: this.cfg() }, hash).catch(() => []);
      for (const t of items) if (t.method === m.id) this.store(t, false, true);
      list = rows();
    }
    if (!list.length) throw err(`Транзакция не найдена среди поступлений ${m.coin} (${m.net}) на кошелёк радара. Проверьте сеть и адрес. Если перевод отправлен только что — подождите несколько минут, пока он подтвердится.`, 404);
    const free = list.filter((r) => !r.payment_id);
    if (!free.length) {
      const own = list.map((r) => q.pay.get(r.payment_id)).find((p) => p?.user_id === uid);
      if (own) return { ...this.mine(uid), claim: own.status === 'review' ? 'review' : 'paid' };
      throw err('Эта транзакция уже зачтена или на проверке у другого платежа. Напишите администратору.', 409);
    }
    if (free.some((t) => q.wasRejected.get(uid, 'TxID: ' + t.txid))) throw err('Администратор уже отклонил этот платёж. Напишите администратору.', 409);
    const t = free.find((r) => r.amount === inv.amount) || free[0];
    if (t.amount === inv.amount && t.ts > inv.created - 120e3) {
      this.apply(inv, t, 'paid', null);
      return { ...this.mine(uid), claim: 'paid' };
    }
    tx(() => {
      q.setPay.run({ id: inv.id, status: 'review', paid_at: t.ts, txid: t.txid, paid_amount: t.amount, from_addr: t.from_addr, until: null, by: null, usd_paid: null, note: null });
      q.linkTx.run(inv.id, t.txid);
    });
    this.emit('review', { pay: q.pay.get(inv.id) });
    this.emit('admin');
    return { ...this.mine(uid), claim: 'review' };
  }

  // ---------- Зачисление ----------
  /** Зачесть платёж: продлить тариф пользователю. status: paid | manual | promo. */
  apply(p, t, status, by, note = null) {
    const now = Date.now();
    let until = null, user = null, partnerFromPromo = false;
    tx(() => {
      user = q.user.get(p.user_id);
      if (user) {
        until = Math.max(now, user.paid_until || 0) + p.days * DAY;
        q.setPaid.run(until, p.plan, user.id);
      }
      const paidAmount = t ? t.amount : p.paid_amount;
      const usdPaid = status === 'paid' && METHODS[p.network] && paidAmount != null ? round2((paidAmount / 10 ** (p.decimals ?? 6)) * (p.rate || 1)) : null;
      q.setPay.run({ id: p.id, status, paid_at: t?.ts || now, txid: t?.txid ?? p.txid ?? null, paid_amount: paidAmount ?? null,
        from_addr: t?.from_addr ?? p.from_addr ?? null, until, by, usd_paid: usdPaid, note: user ? note : 'пользователь удалён' });
      if (t?.txid) q.linkTx.run(p.id, t.txid);
      if (p.promo && user && ['paid', 'promo'].includes(status)) {
        const pr = promo.getPromo(p.promo);
        if (pr) { promo.usePromo(pr, user, p.id, p.discount); if (pr.partner_id) partnerFromPromo = ref.attachPartner(user.id, pr.partner_id); }
      }
    });
    this.reset(p.user_id);
    const pay = q.pay.get(p.id);
    // Партнёру — процент с оплаты реферала (только с настоящих оплат в криптовалюте).
    let rw = null;
    if (status === 'paid' && METHODS[p.network] && user) rw = ref.reward(pay, q.user.get(user.id), this.cfg().ref);
    this.emit('paid', { pay, user, until });
    if (rw) this.emit('ref-reward', { ...rw, from: user });
    if (partnerFromPromo) this.emit('ref-joined', { user });
    this.emit('changed', p.user_id);
    this.emit('admin');
    return pay;
  }

  // ---------- Проверка поступлений ----------
  /** Источники, которые нужно проверять: сеть → кошелёк и включённые способы. */
  activeSources() {
    const by = new Map();
    for (const id of this.methodsOn()) {
      const m = METHODS[id];
      const s = by.get(m.src) || { id: m.src, family: m.family, address: this.wallet(m.family), methods: [], slow: false };
      s.methods.push(id);
      s.slow ||= !!m.slow;
      by.set(m.src, s);
    }
    return [...by.values()];
  }
  stateOf(id) { if (!this.srcState.has(id)) this.srcState.set(id, { at: 0, ok: null, error: '', found: 0, fails: 0, backoff: 0, polling: null }); return this.srcState.get(id); }

  async tick() {
    const now = Date.now();
    q.expire.run(now);
    this.reminders(now);
    if (!this.cfg().enabled) return;
    // Есть неоплаченный счёт в этой сети — проверяем каждые 20 секунд (BTC и LTC — раз в минуту), иначе раз в 5 минут.
    const open = new Set(q.openMethods.all(now - 30 * 60e3).map((r) => r.network));
    for (const s of this.activeSources()) {
      const st = this.stateOf(s.id);
      if (st.polling || now < st.backoff) continue;
      const busy = s.methods.some((m) => open.has(m));
      const every = busy ? (s.slow ? 60e3 : 20e3) : 5 * 60e3;
      if (now - st.at >= every - 2000) this.pollSource(s.id).catch(() => {});
    }
  }

  pollAll() { return Promise.allSettled(this.activeSources().map((s) => this.pollSource(s.id))); }
  pollNow() { return this.pollAll(); }

  pollSource(id) {
    const st = this.stateOf(id);
    if (st.polling) return st.polling;
    st.polling = this.poll(id).finally(() => { st.polling = null; });
    return st.polling;
  }

  async poll(id) {
    const s = this.activeSources().find((x) => x.id === id);
    if (!s) return 0;
    const st = this.stateOf(id);
    const key = `billing_cursor_${id}_${s.address}`;
    // Первая проверка кошелька: старые поступления (не за счета радара) не показываем как неопознанные.
    const cursor = meta(key);
    const first = cursor === null;
    try {
      const r = await SOURCES[id].scan({ address: s.address, cursor, first, cfg: this.cfg(), methods: s.methods });
      let fresh = 0;
      for (const t of r.list.sort((a, b) => a.ts - b.ts)) if (s.methods.includes(t.method) && this.store(t, first)) fresh++;
      setMeta(key, r.cursor ?? '');
      Object.assign(st, { at: Date.now(), ok: true, error: '', found: fresh, fails: 0, backoff: 0 });
      if (fresh) this.emit('admin');
      return fresh;
    } catch (e) {
      st.fails += 1;
      st.backoff = Date.now() + Math.min(5 * 60e3, 15e3 * 2 ** st.fails); // сервис ограничил частоту — реже
      Object.assign(st, { at: Date.now(), ok: false, error: e.message });
      throw e;
    }
  }

  /** Сохранить поступление и сразу поискать счёт с такой суммой. → true, если оно новое. */
  store(t, quiet = false, claimed = false) {
    if (!q.insTx.run(t.txid, t.method, t.to, t.from || '', t.amount, t.ts, Date.now(), t.hash || t.txid, METHODS[t.method].prec).changes) return false;
    this.match({ ...t, from_addr: t.from }, quiet, claimed);
    return true;
  }

  /** Новое поступление: ищем счёт с точно такой суммой (счёт мог уже истечь — сумма уникальна 7 дней). */
  match(t, quiet = false, claimed = false) {
    const p = q.matchAmount.get(t.method, t.amount, t.to, t.ts + 120e3, t.ts - 7 * DAY);
    if (p) this.apply(p, t, 'paid', null);
    else if (quiet) q.hideTx.run(t.txid);
    else if (!claimed) this.emit('unmatched', { ...t, coin: METHODS[t.method].coin, net: METHODS[t.method].net, amountText: fmtAmount(t.amount, METHODS[t.method].prec) });
  }

  // ---------- Напоминания: за 3 дня и за 1 день до конца, и когда закончился ----------
  reminders(now) {
    if (this.lastRemind && now - this.lastRemind < 10 * 60e3) return;
    this.lastRemind = now;
    for (const u of q.ending.all(now - DAY, now + 3 * DAY)) {
      const stage = u.paid_until <= now ? 0 : u.paid_until - now < DAY ? 1 : 3;
      const key = `${u.paid_until}:${stage}`;
      if (u.plan_remind === key || (stage === 3 && u.plan_remind === `${u.paid_until}:1`)) continue;
      q.remind.run(key, u.id);
      if (stage === 0) this.reset(u.id);
      this.emit('remind', { user: u, stage });
      if (stage === 0) this.emit('changed', u.id);
    }
  }

  // ---------- Партнёрская программа (пользователь) ----------
  refInfo(uid) { return { ...ref.refInfo(uid, this.cfg().ref || {}, maskLogin), payoutMethods: this.payoutMethods() }; }
  payoutMethods() { return METHOD_IDS.filter((id) => METHODS[id].stable).map((id) => ({ id, coin: METHODS[id].coin, net: METHODS[id].net, family: METHODS[id].family })); }
  requestPayout(uid, b) {
    const c = this.cfg();
    if (!c.ref?.enabled) throw err('Партнёрская программа выключена.');
    const u = q.user.get(uid);
    const pay = ref.requestPayout(u, c.ref, { amount: b.amount, method: String(b.method || ''), address: String(b.address || '').trim() }, (method, address) => {
      const m = METHODS[method];
      if (!m?.stable) throw err('Выберите монету и сеть для выплаты.');
      if (!ADDRESS_CHECK[m.family](address)) throw err(ADDRESS_ERROR[m.family]);
    });
    this.emit('payout-request', { payout: pay, user: u });
    this.emit('admin');
    return this.refInfo(uid);
  }

  // ---------- Администратор ----------
  adminState() {
    const now = Date.now();
    const levels = { paid: 0, trial: 0, free: 0 };
    for (const u of q.allUsers.all()) { const l = this.access(u).level; if (l in levels) levels[l]++; }
    const r30 = q.revenue.get(now - 30 * DAY), all = q.revenue.get(0);
    const pays = q.allPays.all().map((p) => ({ ...this.payView(p), user_id: p.user_id, login: p.login, expected: METHODS[p.network] ? fmtAmount(p.amount, p.decimals ?? 6) : null,
      price: p.price, usdDue: p.usd ?? p.price, from: p.from_addr }));
    const c = this.cfg();
    return {
      enabled: !!c.enabled, ready: this.ready(),
      sources: this.activeSources().map((s) => { const st = this.stateOf(s.id); return { id: s.id, methods: s.methods, at: st.at, ok: st.ok, error: st.error }; }),
      catalog: METHOD_IDS.map((id) => { const m = METHODS[id]; return { id, coin: m.coin, net: m.net, family: m.family, stable: !!m.stable, on: c.methods?.[id] !== false, wallet: !!this.wallet(m.family) }; }),
      families: Object.fromEntries(Object.entries(FAMILIES).map(([k, f]) => [k, { ...f, set: !!this.wallet(k) }])),
      stats: { ...levels, revenue30: round2(r30.s), paid30: r30.n, revenueAll: round2(all.s), paidAll: all.n, review: q.review.get().n, payouts: ref.pendingPayouts() },
      payments: pays,
      unmatched: q.unmatched.all().map((t) => ({ txid: t.txid, from: t.from_addr, amount: fmtAmount(t.amount, t.decimals ?? 6), coin: METHODS[t.network]?.coin || '', net: METHODS[t.network]?.net || t.network,
        ts: t.ts, txUrl: txUrl(t.network, t.hash || t.txid) })),
      plans: this.plans(),
    };
  }

  promoAdmin() { return { promos: promo.listPromos(), plans: this.plans() }; }
  refAdmin() { return ref.refAdmin(); }

  /** Данные тарифа для списка пользователей в «Админ» → «Пользователи». */
  decorate(data) {
    const paid = new Map(q.paidByUser.all().map((r) => [r.user_id, r]));
    for (const u of data.list) {
      const a = this.access(u.id);
      const row = q.user.get(u.id);
      u.billing = { level: a.level, until: a.until || null, plan: row?.plan || null, paidUntil: row?.paid_until || null, trialUntil: row ? this.trialUntil(row) || null : null, trialOff: !!row?.trial_off,
        total: round2(paid.get(u.id)?.s || 0), count: paid.get(u.id)?.n || 0 };
    }
    return data;
  }

  userPayments(uid) { return q.mine.all(uid).map((p) => this.payView(p)); }

  async admin(admin, b) {
    const by = admin.login;
    const plans = this.cfg().plans;
    if (b.action === 'approve' || b.action === 'reject') {
      const p = q.pay.get(+b.id);
      if (!p || p.status !== 'review') throw err('Платёж не найден или уже обработан.', 404);
      if (b.action === 'reject') {
        tx(() => { if (p.txid) q.linkTx.run(null, p.txid); q.reject.run(p.id); });
        this.emit('rejected', { pay: q.pay.get(p.id) });
        this.emit('changed', p.user_id);
      } else this.apply(p, null, 'paid', by, b.note || null);
    } else if (b.action === 'assign') { // неопознанное поступление → зачесть пользователю
      const t = q.getTx.get(String(b.txid || ''));
      if (!t || t.payment_id) throw err('Поступление не найдено или уже зачтено.', 404);
      const u = this.findUser(b.user);
      const plan = plans[b.plan];
      if (!plan || !PLAN_IDS.includes(b.plan)) throw err('Выберите тариф.');
      const m = METHODS[t.network];
      const rate = m.stable ? 1 : await priceUsd(m.sym).catch(() => null);
      const id = q.insPay.run({ uid: u.id, login: u.login, plan: b.plan, days: plan.days, price: plan.price, amount: t.amount, network: t.network, address: t.to_addr,
        status: 'review', created: Date.now(), expires: null, paid_at: t.ts, txid: t.txid, paid_amount: t.amount, from_addr: t.from_addr, until: null, note: null, by,
        coin: m.coin, decimals: m.prec, rate, usd: plan.price, usd_paid: null, promo: null, discount: null }).lastInsertRowid;
      this.apply(q.pay.get(Number(id)), t, 'paid', by, b.note || null);
    } else if (b.action === 'hide') {
      q.hideTx.run(String(b.txid || ''));
    } else if (b.action === 'grant') { // выдать или продлить тариф вручную (оплата прошла другим способом, подарок, компенсация)
      const u = this.findUser(b.user);
      const plan = plans[b.plan];
      const days = b.plan === 'days' ? Math.round(+b.days) : plan?.days;
      if (!(days >= 1 && days <= 3650)) throw err('Укажите срок: от 1 до 3650 дней.');
      const id = q.insPay.run({ uid: u.id, login: u.login, plan: b.plan === 'days' ? 'custom' : b.plan, days, price: 0, amount: 0, network: 'manual', address: null,
        status: 'manual', created: Date.now(), expires: null, paid_at: null, txid: null, paid_amount: null, from_addr: null, until: null, note: null, by,
        coin: null, decimals: null, rate: null, usd: null, usd_paid: null, promo: null, discount: null }).lastInsertRowid;
      this.apply(q.pay.get(Number(id)), null, 'manual', by, String(b.note || '').slice(0, 300) || null);
    } else if (b.action === 'revoke') {
      const u = this.findUser(b.user);
      tx(() => {
        q.setPaid.run(null, null, u.id);
        q.insPay.run({ uid: u.id, login: u.login, plan: u.plan || '-', days: 0, price: 0, amount: 0, network: 'manual', address: null, status: 'revoked',
          created: Date.now(), expires: null, paid_at: Date.now(), txid: null, paid_amount: null, from_addr: null, until: null, note: String(b.note || '').slice(0, 300) || null, by,
          coin: null, decimals: null, rate: null, usd: null, usd_paid: null, promo: null, discount: null });
      });
      this.reset(u.id);
      this.emit('changed', u.id);
    } else if (b.action === 'trial_off' || b.action === 'trial_on') { // забрать или вернуть пробный период
      const u = this.findUser(b.user);
      q.setTrialOff.run(b.action === 'trial_off' ? 1 : 0, u.id);
      this.reset(u.id);
      this.emit('changed', u.id);
    } else if (b.action === 'promo_create') {
      const code = promo.createPromo(admin, b, PLAN_IDS);
      return { ...this.promoAdmin(), created: code };
    } else if (b.action === 'promo_toggle') {
      promo.setPromoActive(b.code, !!b.on);
      return this.promoAdmin();
    } else if (b.action === 'promo_delete') {
      promo.deletePromo(b.code);
      return this.promoAdmin();
    } else if (b.action === 'promo_uses') {
      return { uses: promo.promoUses(b.code) };
    } else if (b.action === 'payout_paid' || b.action === 'payout_reject') {
      const p = ref.payoutAction(admin, b);
      this.emit('payout-done', { payout: p });
      this.emit('admin');
      return this.refAdmin();
    } else throw err('Неизвестное действие.');
    this.emit('admin');
    return this.adminState();
  }

  findUser(x) {
    const id = +x;
    const u = Number.isInteger(id) && id > 0 ? q.user.get(id) : q.userByLogin.get(String(x || '').trim().replace(/^@/, ''));
    if (!u) throw err('Пользователь не найден.', 404);
    return u;
  }
}

/** Проверка настроек тарифов перед сохранением. */
export function checkBillingPatch(b) {
  if (!b) return;
  if (b.wallet !== undefined) { b.wallets = { ...(b.wallets || {}), tron: b.wallet }; delete b.wallet; } // прежнее поле — кошелёк Tron
  if (b.wallets) {
    for (const [fam, v] of Object.entries(b.wallets)) {
      if (!FAMILIES[fam]) { delete b.wallets[fam]; continue; }
      const a = String(v ?? '').trim();
      if (a && !ADDRESS_CHECK[fam](a)) throw err(`${ADDRESS_ERROR[fam]} Проверьте, нет ли опечатки — иначе оплаты уйдут не туда.`);
      b.wallets[fam] = a;
    }
  }
  if (b.methods) for (const k of Object.keys(b.methods)) { if (!METHODS[k]) delete b.methods[k]; else b.methods[k] = !!b.methods[k]; }
  if (b.plans) for (const [id, p] of Object.entries(b.plans)) {
    if (!PLAN_IDS.includes(id)) { delete b.plans[id]; continue; }
    if (p.price !== undefined && !(+p.price > 0 && +p.price < 1e6)) throw err('Цена тарифа — число больше нуля.');
    if (p.days !== undefined && !(Number.isInteger(+p.days) && +p.days >= 1 && +p.days <= 3650)) throw err('Срок тарифа — от 1 до 3650 дней.');
    if (p.price !== undefined) p.price = Math.round(+p.price * 100) / 100;
    if (p.days !== undefined) p.days = +p.days;
  }
  if (b.trialDays !== undefined && !(+b.trialDays >= 0 && +b.trialDays <= 90)) throw err('Пробный период — от 0 до 90 дней.');
  if (b.invoiceHours !== undefined && !(+b.invoiceHours >= 0.25 && +b.invoiceHours <= 72)) throw err('Срок счёта — от 0.25 до 72 часов.');
  if (b.locked !== undefined) b.locked = (Array.isArray(b.locked) ? b.locked : []).filter((f) => FEATURES.includes(f));
  if (b.contact !== undefined) b.contact = String(b.contact).trim().slice(0, 100);
  if (b.signals !== undefined && !['admin', 'plan', 'all'].includes(b.signals)) b.signals = 'admin';
  if (b.ref) {
    if (b.ref.pct !== undefined && !(+b.ref.pct >= 0 && +b.ref.pct <= 90)) throw err('Процент партнёру — от 0 до 90.');
    if (b.ref.minPayout !== undefined && !(+b.ref.minPayout >= 0 && +b.ref.minPayout <= 1e5)) throw err('Минимальная выплата — от 0 до 100000 $.');
  }
  if (b.rpc) for (const [k, v] of Object.entries(b.rpc)) {
    const s = String(v || '').trim();
    if (s && !/^https?:\/\/[^\s]+$/.test(s)) throw err('Адрес узла должен начинаться с https://');
    b.rpc[k] = s;
  }
}
