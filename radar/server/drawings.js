// Рисунки пользователей на графиках: линии, каналы, Фибоначчи, паттерны, позиции, фигуры, текст.
// Хранятся в базе (таблица drawings), у каждого пользователя свои. Точки — (время, цена), поэтому рисунок виден на любом таймфрейме.
// В памяти держим копию: по линиям с алертом цена проверяется на каждом тике.
import { db } from './db.js';

export const DRAW_TYPES = new Set([
  'trend', 'ray', 'extended', 'arrow', 'hline', 'hray', 'vline', 'channel', 'fib', 'fibext',
  'xabcd', 'abcd', 'hs', 'elliott', 'abc', 'long', 'short', 'prange', 'drange', 'dprange',
  'rect', 'ellipse', 'triangle', 'brush', 'text', 'callout', 'arrowup', 'arrowdown',
]);
const POINTS = { hline: 1, hray: 1, vline: 1, text: 1, arrowup: 1, arrowdown: 1, channel: 3, fibext: 3, triangle: 3, long: 3, short: 3, xabcd: 5, abcd: 4, hs: 7, elliott: 6, abc: 4 };
const ALERTABLE = new Set(['trend', 'ray', 'extended', 'hline', 'hray']);
const MAX = 5000; // рисунков на пользователя

/** Значение линии в момент времени t (для алертов на пересечение). null — линия в этот момент не действует. */
export function valueAt(d, t) {
  const [a, b] = d.pts;
  if (d.type === 'hline') return a.p;
  if (d.type === 'hray') return t >= a.t ? a.p : null;
  if (!b || b.t === a.t) return null;
  const extR = d.extR || d.type === 'ray' || d.type === 'extended';
  const extL = d.extL || d.type === 'extended';
  const beyondB = (t - b.t) * (b.t - a.t) > 0, beyondA = (t - a.t) * (a.t - b.t) > 0;
  if ((beyondB && !extR) || (beyondA && !extL)) return null;
  return a.p + ((b.p - a.p) * (t - a.t)) / (b.t - a.t);
}

const point = (p) => (p && isFinite(+p.t) && isFinite(+p.p) ? { t: Math.round(+p.t), p: +p.p } : null);

/** Старый формат (p1/p2) → массив точек. */
function migrate(d) {
  if (Array.isArray(d.pts)) return d;
  const { p1, p2, extend, ...rest } = d;
  return { ...rest, type: d.type === 'ray' ? 'hray' : d.type, pts: [p1, p2].filter(Boolean), extR: d.type === 'trend' ? !!extend : false };
}

const st = {
  all: db.prepare('SELECT user_id, data FROM drawings'),
  put: db.prepare(`INSERT INTO drawings (user_id, id, s, data, updated) VALUES (?, ?, ?, ?, ?)
                   ON CONFLICT(user_id, id) DO UPDATE SET s = excluded.s, data = excluded.data, updated = excluded.updated`),
  del: db.prepare('DELETE FROM drawings WHERE user_id = ? AND id = ?'),
  delSym: db.prepare('DELETE FROM drawings WHERE user_id = ? AND s = ?'),
  delAll: db.prepare('DELETE FROM drawings WHERE user_id = ?'),
  oldest: db.prepare('SELECT id FROM drawings WHERE user_id = ? ORDER BY updated LIMIT ?'),
};

export class Drawings {
  constructor() {
    this.list = [];
    for (const r of st.all.all()) {
      try {
        const d = migrate(JSON.parse(r.data));
        if (DRAW_TYPES.has(d.type) && d.pts?.length) this.list.push({ ...d, uid: r.user_id });
      } catch {}
    }
    this.rebuild();
  }

  /** Индекс линий с включённым алертом по монетам (проверяются на каждом тике цены). */
  rebuild() {
    this.alerting = new Map();
    for (const d of this.list) {
      if (!d.alert || !ALERTABLE.has(d.type) || !d.uid) continue;
      if (!this.alerting.has(d.s)) this.alerting.set(d.s, []);
      this.alerting.get(d.s).push(d);
    }
  }

  /** Рисунок изменился на сервере (сработал алерт) — сохранить. */
  changed(d) {
    if (d) st.put.run(d.uid, d.id, d.s, JSON.stringify(strip(d)), d.updated || Date.now());
    this.rebuild();
  }

  forSym(uid, sym) { return this.list.filter((d) => d.uid === uid && d.s === sym).map(strip); }

  upsert(uid, raw, isSymbol) {
    const bad = (m) => Object.assign(new Error(m), { code: 400 });
    if (!raw || !isSymbol(raw.s) || !DRAW_TYPES.has(raw.type)) throw bad('bad drawing');
    const brush = raw.type === 'brush';
    const pts = (Array.isArray(raw.pts) ? raw.pts : []).slice(0, brush ? 2000 : 12).map(point);
    const need = POINTS[raw.type] ?? 2;
    if (pts.some((p) => !p) || pts.length < (brush ? 2 : need)) throw bad('bad points');
    const d = {
      id: String(raw.id || Date.now().toString(36) + Math.random().toString(36).slice(2, 6)).slice(0, 40),
      s: raw.s, type: raw.type, pts: brush ? pts : pts.slice(0, need),
      color: /^#[0-9a-f]{6}$/i.test(raw.color) ? raw.color : '#ffffff',
      width: Math.min(4, Math.max(1, Math.round(+raw.width) || 2)),
      style: ['solid', 'dashed', 'dotted'].includes(raw.style) ? raw.style : 'solid',
      text: String(raw.text || '').slice(0, 200),
      extL: !!raw.extL, extR: !!raw.extR,
      alert: !!raw.alert && ALERTABLE.has(raw.type), locked: !!raw.locked,
      updated: Date.now(),
    };
    if (raw.size) d.size = Math.min(48, Math.max(8, +raw.size || 14));
    if (raw.fill !== undefined && raw.fill !== null) d.fill = !!raw.fill;
    st.put.run(uid, d.id, d.s, JSON.stringify(d), d.updated);
    const i = this.list.findIndex((x) => x.uid === uid && x.id === d.id);
    if (i >= 0) this.list[i] = { ...d, uid };
    else {
      this.list.push({ ...d, uid });
      const mine = this.list.filter((x) => x.uid === uid);
      if (mine.length > MAX) {
        const drop = new Set(st.oldest.all(uid, mine.length - MAX).map((r) => r.id));
        for (const id of drop) st.del.run(uid, id);
        this.list = this.list.filter((x) => x.uid !== uid || !drop.has(x.id));
      }
    }
    this.rebuild();
    return d;
  }

  remove(uid, id) {
    st.del.run(uid, String(id));
    this.list = this.list.filter((d) => !(d.uid === uid && d.id === id));
    this.rebuild();
  }

  removeAll(uid, sym) {
    if (sym) st.delSym.run(uid, sym); else st.delAll.run(uid);
    this.list = this.list.filter((d) => d.uid !== uid || (sym && d.s !== sym));
    this.rebuild();
  }

  /** Пользователь удалён — его рисунки уже стёрты в базе, убираем из памяти. */
  dropUser(uid) {
    this.list = this.list.filter((d) => d.uid !== uid);
    this.rebuild();
  }

  /** Первый пользователь получил рисунки, сохранённые до появления аккаунтов. */
  adopt(uid) {
    for (const d of this.list) if (d.uid === 0) d.uid = uid;
    this.rebuild();
  }
}

/** Рисунок для интерфейса — без служебного поля владельца. */
function strip(d) {
  const { uid, ...rest } = d;
  return rest;
}
