// Контроль адресов (IP): с каких адресов заходят в каждый аккаунт. Если аккаунтом одновременно пользуются
// с разных адресов (разных сетей) — запись в журнале и оповещение администраторам: возможно, аккаунт передали другим.
import { db } from './db.js';

const q = {
  upsertIp: db.prepare(`INSERT INTO user_ips (user_id, ip, first, last, hits) VALUES (?, ?, ?, ?, 1)
    ON CONFLICT(user_id, ip) DO UPDATE SET last = excluded.last, hits = hits + 1`),
  addEvent: db.prepare('INSERT INTO security_events (user_id, at, kind, data) VALUES (?, ?, ?, ?)'),
};

const LOOPBACK = /^(127\.|::1$|::ffff:127\.)/;
/** Сеть адреса: для IPv4 — первые три числа (мобильный интернет часто меняет только последнее), для IPv6 — первые 4 группы. */
export const netOf = (ip) => (ip.includes(':') ? ip.split(':').slice(0, 4).join(':') : ip.split('.').slice(0, 3).join('.'));

export class Security {
  /** getCfg() → { multiIp: вкл/выкл, windowMin: «одновременно» = в пределах стольких минут }. */
  constructor(getCfg) {
    this.getCfg = getCfg;
    this.active = new Map(); // id пользователя → Map(адрес → когда был последний запрос)
    this.cool = new Map();   // не повторять одно и то же оповещение чаще раза в 6 часов
    this.told = new Map();   // id пользователя → когда последний раз сообщали администратору (не чаще раза в час)
    this.onAlert = () => {};
    setInterval(() => this.cleanup(), 10 * 60e3).unref();
  }

  /** Запрос от пользователя user с адреса ip. */
  seen(user, ip) {
    if (!ip) return;
    const cfg = { multiIp: true, windowMin: 30, ...this.getCfg() };
    const now = Date.now(), win = Math.max(1, +cfg.windowMin || 30) * 60e3;
    let m = this.active.get(user.id);
    if (!m) this.active.set(user.id, (m = new Map()));
    const prev = m.get(ip);
    m.set(ip, now);
    if (!prev || now - prev > 5 * 60e3) q.upsertIp.run(user.id, ip, now, now); // журнал адресов — не чаще раза в 5 минут
    if ((prev && now - prev < win) || !cfg.multiIp || LOOPBACK.test(ip)) return;
    const nets = new Set(), ips = [];
    for (const [a, t] of m) if (now - t < win && !LOOPBACK.test(a)) { nets.add(netOf(a)); ips.push(a); }
    if (nets.size < 2) return;
    ips.sort();
    const key = user.id + '|' + [...nets].sort().join(','); // новый адрес в уже известной сети — не новое событие
    if ((this.cool.get(key) || 0) > now) return;
    this.cool.set(key, now + 6 * 3600e3);
    const data = { ips, windowMin: +cfg.windowMin || 30 };
    const id = Number(q.addEvent.run(user.id, now, 'multi_ip', JSON.stringify(data)).lastInsertRowid);
    // В журнал — каждый новый набор адресов; в Telegram / на почту — не чаще раза в час на пользователя.
    const notify = now - (this.told.get(user.id) || 0) > 3600e3;
    if (notify) this.told.set(user.id, now);
    this.onAlert({ id, user_id: user.id, login: user.login, at: now, kind: 'multi_ip', notify, ...data });
  }

  /** Пользователь вышел отовсюду / заблокирован — забываем его активные адреса. */
  forget(uid) { this.active.delete(uid); }

  cleanup() {
    const now = Date.now();
    for (const [uid, m] of this.active) {
      for (const [ip, t] of m) if (now - t > 6 * 3600e3) m.delete(ip);
      if (!m.size) this.active.delete(uid);
    }
    for (const [k, t] of this.cool) if (t < now) this.cool.delete(k);
  }
}
