// База данных радара: data/radar.db (SQLite, встроен в Node — ставить ничего не нужно).
// Пользователи и их сессии, а также личные данные каждого пользователя: рисунки на графиках и алерты на цену.
// Общие для всех данные (журнал сделок, настройки детектора, история проверок) остаются в JSON-файлах data/.
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { DATA_DIR, load } from './store.js';

export const db = new DatabaseSync(path.join(DATA_DIR, 'radar.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');

// Миграции по номеру версии схемы (PRAGMA user_version): каждая выполняется один раз.
const MIGRATIONS = [
  `CREATE TABLE users (
     id         INTEGER PRIMARY KEY,
     login      TEXT    NOT NULL UNIQUE COLLATE NOCASE,
     pass       TEXT    NOT NULL,              -- scrypt: соль и хэш, сам пароль не хранится
     role       TEXT    NOT NULL DEFAULT 'user', -- 'admin' | 'user'
     blocked    INTEGER NOT NULL DEFAULT 0,
     created    INTEGER NOT NULL,
     last_login INTEGER
   );
   CREATE TABLE sessions (
     token   TEXT    PRIMARY KEY,              -- SHA-256 от токена из cookie (сам токен не хранится)
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     created INTEGER NOT NULL,
     expires INTEGER NOT NULL,
     seen    INTEGER NOT NULL,
     ip      TEXT,
     ua      TEXT
   );
   CREATE INDEX sessions_user ON sessions(user_id);
   -- Личные данные: user_id = 0 — данные, сохранённые до появления аккаунтов (их получит первый пользователь).
   CREATE TABLE drawings (
     user_id INTEGER NOT NULL,
     id      TEXT    NOT NULL,
     s       TEXT    NOT NULL,
     data    TEXT    NOT NULL,                 -- рисунок целиком, JSON
     updated INTEGER NOT NULL,
     PRIMARY KEY (user_id, id)
   );
   CREATE TABLE price_alerts (
     id      TEXT    PRIMARY KEY,
     user_id INTEGER NOT NULL,
     s       TEXT    NOT NULL,
     price   REAL    NOT NULL,
     note    TEXT    NOT NULL DEFAULT '',
     created INTEGER NOT NULL,
     done    INTEGER NOT NULL DEFAULT 0
   );
   CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
   INSERT INTO meta VALUES ('registration', 'open');`,

  // 2: почта с кодом подтверждения, вход через Google и Telegram, язык, журнал входов и адресов (IP).
  `ALTER TABLE users ADD COLUMN email TEXT;                       -- почта (в нижнем регистре)
   ALTER TABLE users ADD COLUMN email_ok INTEGER NOT NULL DEFAULT 0; -- почта подтверждена кодом из письма
   ALTER TABLE users ADD COLUMN google_sub TEXT;                  -- id аккаунта Google
   ALTER TABLE users ADD COLUMN google_email TEXT;
   ALTER TABLE users ADD COLUMN tg_id INTEGER;                    -- id пользователя Telegram (он же чат для уведомлений)
   ALTER TABLE users ADD COLUMN tg_name TEXT;
   ALTER TABLE users ADD COLUMN tg_notify TEXT NOT NULL DEFAULT '{}'; -- что присылать в Telegram, JSON
   ALTER TABLE users ADD COLUMN lang TEXT NOT NULL DEFAULT 'ru';
   ALTER TABLE users ADD COLUMN reg_ip TEXT;
   ALTER TABLE users ADD COLUMN reg_ua TEXT;
   ALTER TABLE users ADD COLUMN reg_method TEXT NOT NULL DEFAULT 'password'; -- password | google | telegram
   CREATE UNIQUE INDEX users_email ON users(email) WHERE email IS NOT NULL;
   CREATE UNIQUE INDEX users_google ON users(google_sub) WHERE google_sub IS NOT NULL;
   CREATE UNIQUE INDEX users_tg ON users(tg_id) WHERE tg_id IS NOT NULL;
   -- Коды из писем: регистрация, восстановление пароля, смена почты. Хранится только хэш кода.
   CREATE TABLE codes (
     id       TEXT    PRIMARY KEY,
     purpose  TEXT    NOT NULL,           -- signup | reset | email
     email    TEXT    NOT NULL,
     user_id  INTEGER,
     data     TEXT    NOT NULL DEFAULT '{}',
     code     TEXT    NOT NULL,
     expires  INTEGER NOT NULL,
     attempts INTEGER NOT NULL DEFAULT 0,
     sends    INTEGER NOT NULL DEFAULT 1,
     sent     INTEGER NOT NULL,
     ip       TEXT
   );
   -- Журнал входов: когда, откуда, каким способом; неудачные попытки на существующий аккаунт — с ok = 0.
   CREATE TABLE logins (
     id      INTEGER PRIMARY KEY,
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     at      INTEGER NOT NULL,
     ip      TEXT,
     ua      TEXT,
     method  TEXT    NOT NULL,
     ok      INTEGER NOT NULL DEFAULT 1
   );
   CREATE INDEX logins_user ON logins(user_id, at);
   -- Все адреса, с которых пользовался аккаунт.
   CREATE TABLE user_ips (
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     ip      TEXT    NOT NULL,
     first   INTEGER NOT NULL,
     last    INTEGER NOT NULL,
     hits    INTEGER NOT NULL DEFAULT 1,
     PRIMARY KEY (user_id, ip)
   );
   -- Подозрительная активность: аккаунт одновременно используется с разных адресов.
   CREATE TABLE security_events (
     id      INTEGER PRIMARY KEY,
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     at      INTEGER NOT NULL,
     kind    TEXT    NOT NULL,
     data    TEXT    NOT NULL DEFAULT '{}',
     seen    INTEGER NOT NULL DEFAULT 0
   );
   CREATE INDEX security_events_at ON security_events(at);
   UPDATE users SET reg_ip = (SELECT ip FROM sessions s WHERE s.user_id = users.id ORDER BY s.created LIMIT 1);
   INSERT INTO user_ips (user_id, ip, first, last)
     SELECT user_id, ip, MIN(created), MAX(seen) FROM sessions WHERE ip IS NOT NULL AND ip <> '' GROUP BY user_id, ip;`,
  // 3: баны со сроком и причиной, бан по IP, подробные данные Google и Telegram, тема оформления.
  `ALTER TABLE users ADD COLUMN ban_until INTEGER;      -- бан до (мс); при blocked = 1 и NULL — навсегда
   ALTER TABLE users ADD COLUMN ban_reason TEXT;
   ALTER TABLE users ADD COLUMN ban_at INTEGER;
   ALTER TABLE users ADD COLUMN ban_by TEXT;            -- логин администратора, выдавшего бан
   ALTER TABLE users ADD COLUMN pass_changed INTEGER;   -- когда пароль задан или сменён
   ALTER TABLE users ADD COLUMN theme TEXT;
   ALTER TABLE users ADD COLUMN google_name TEXT;
   ALTER TABLE users ADD COLUMN google_linked INTEGER;
   ALTER TABLE users ADD COLUMN tg_username TEXT;
   ALTER TABLE users ADD COLUMN tg_first TEXT;
   ALTER TABLE users ADD COLUMN tg_last TEXT;
   ALTER TABLE users ADD COLUMN tg_lang TEXT;           -- язык приложения Telegram
   ALTER TABLE users ADD COLUMN tg_premium INTEGER;
   ALTER TABLE users ADD COLUMN tg_linked INTEGER;
   UPDATE users SET pass_changed = created WHERE pass <> '';
   UPDATE users SET google_linked = created WHERE google_sub IS NOT NULL;
   UPDATE users SET tg_linked = created WHERE tg_id IS NOT NULL;
   -- Бан по адресу: с него нельзя войти и зарегистрироваться (обход бана новым аккаунтом).
   CREATE TABLE ip_bans (
     ip      TEXT    PRIMARY KEY,
     until   INTEGER,                 -- NULL — навсегда
     reason  TEXT,
     user_id INTEGER,                 -- за чей аккаунт
     login   TEXT,
     at      INTEGER NOT NULL,
     by      TEXT
   );`,
  // Тарифы: оплаченный срок у пользователя, счета и платежи, поступления на кошелёк.
  `ALTER TABLE users ADD COLUMN paid_until INTEGER;     -- до какого времени оплачен тариф (NULL — не оплачен)
   ALTER TABLE users ADD COLUMN plan TEXT;              -- последний оплаченный тариф: m1, m3, m6, m12
   ALTER TABLE users ADD COLUMN plan_remind TEXT;       -- о каком сроке уже напомнили (чтобы не повторять)
   CREATE TABLE payments (
     id          INTEGER PRIMARY KEY,
     user_id     INTEGER NOT NULL,       -- без каскада: учёт оплат остаётся и после удаления пользователя
     login       TEXT    NOT NULL,
     plan        TEXT    NOT NULL,
     days        INTEGER NOT NULL,
     price       REAL    NOT NULL,       -- цена тарифа, $
     amount      INTEGER NOT NULL,       -- точная сумма счёта в миллионных долях USDT (по ней узнаём платёж)
     network     TEXT    NOT NULL,       -- TRC20 | manual
     address     TEXT,                   -- кошелёк, на который выставлен счёт
     status      TEXT    NOT NULL,       -- open | expired | cancelled | paid | review | rejected | manual | revoked
     created     INTEGER NOT NULL,
     expires     INTEGER,
     paid_at     INTEGER,
     txid        TEXT    UNIQUE,
     paid_amount INTEGER,
     from_addr   TEXT,
     until       INTEGER,                -- до какого времени стал оплачен тариф после этого платежа
     note        TEXT,
     by          TEXT                    -- кто из администраторов выдал или подтвердил
   );
   CREATE INDEX payments_user ON payments(user_id, created);
   CREATE INDEX payments_status ON payments(status, created);
   CREATE TABLE chain_tx (                -- все поступления USDT на кошелёк радара
     txid       TEXT    PRIMARY KEY,
     network    TEXT    NOT NULL,
     to_addr    TEXT    NOT NULL,
     from_addr  TEXT,
     amount     INTEGER NOT NULL,
     ts         INTEGER NOT NULL,
     seen       INTEGER NOT NULL,
     payment_id INTEGER,                  -- за какой счёт зачтено (NULL — не опознано)
     hidden     INTEGER NOT NULL DEFAULT 0
   );`,
  // 5: оплата в разных монетах и сетях, промокоды, партнёрская программа, свой чат Telegram для уведомлений.
  `ALTER TABLE payments ADD COLUMN coin TEXT;            -- USDT, USDC, BTC, ETH…
   ALTER TABLE payments ADD COLUMN decimals INTEGER;     -- суммы amount / paid_amount — целые в долях 10^-decimals
   ALTER TABLE payments ADD COLUMN rate REAL;            -- курс монеты в $ на момент счёта (у стейблкоинов 1)
   ALTER TABLE payments ADD COLUMN usd REAL;             -- к оплате в $ (цена тарифа минус скидки)
   ALTER TABLE payments ADD COLUMN usd_paid REAL;        -- получено в $ (по курсу счёта)
   ALTER TABLE payments ADD COLUMN promo TEXT;           -- промокод
   ALTER TABLE payments ADD COLUMN discount REAL;        -- скидка по промокоду, $
   UPDATE payments SET network = 'usdt_trc20' WHERE network = 'TRC20';
   UPDATE payments SET coin = 'USDT', decimals = 6, rate = 1, usd = price WHERE network = 'usdt_trc20';
   UPDATE payments SET usd_paid = paid_amount / 1e6 WHERE network = 'usdt_trc20' AND status = 'paid' AND paid_amount IS NOT NULL;
   ALTER TABLE chain_tx ADD COLUMN hash TEXT;            -- хэш транзакции (txid бывает «хэш:номер перевода»)
   ALTER TABLE chain_tx ADD COLUMN decimals INTEGER;
   UPDATE chain_tx SET network = 'usdt_trc20', hash = txid, decimals = 6 WHERE network = 'TRC20';
   CREATE INDEX chain_tx_hash ON chain_tx(hash);
   CREATE INDEX payments_network ON payments(network, amount);

   ALTER TABLE users ADD COLUMN ref_code TEXT;           -- своя партнёрская ссылка: /?ref=код
   ALTER TABLE users ADD COLUMN ref_by INTEGER;          -- кто пригласил
   ALTER TABLE users ADD COLUMN ref_at INTEGER;
   ALTER TABLE users ADD COLUMN ref_clicks INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE users ADD COLUMN tg_chat TEXT;            -- чат или канал Telegram для уведомлений (кроме личных сообщений)
   ALTER TABLE users ADD COLUMN tg_chat_title TEXT;
   ALTER TABLE users ADD COLUMN tg_chat_mode TEXT;       -- куда слать: dm | chat | both
   CREATE UNIQUE INDEX users_ref_code ON users(ref_code);
   CREATE INDEX users_ref_by ON users(ref_by);

   CREATE TABLE promos (
     code      TEXT    PRIMARY KEY COLLATE NOCASE,
     kind      TEXT    NOT NULL,               -- percent (скидка %) | amount (скидка $) | days (дни доступа бесплатно)
     value     REAL    NOT NULL,
     plans     TEXT,                           -- JSON: для каких тарифов (NULL — для всех)
     max_uses  INTEGER,                        -- NULL — без ограничения
     uses      INTEGER NOT NULL DEFAULT 0,
     new_only  INTEGER NOT NULL DEFAULT 0,     -- только для тех, кто ещё не платил
     expires   INTEGER,
     partner_id INTEGER,                       -- партнёр: кто воспользовался кодом, становится его рефералом
     note      TEXT,
     active    INTEGER NOT NULL DEFAULT 1,
     created   INTEGER NOT NULL,
     by        TEXT
   );
   CREATE TABLE promo_uses (
     id         INTEGER PRIMARY KEY,
     code       TEXT    NOT NULL COLLATE NOCASE,
     user_id    INTEGER NOT NULL,
     login      TEXT,
     at         INTEGER NOT NULL,
     payment_id INTEGER,
     kind       TEXT,
     value      REAL,
     discount   REAL
   );
   CREATE INDEX promo_uses_code ON promo_uses(code);
   CREATE INDEX promo_uses_user ON promo_uses(user_id);

   CREATE TABLE ref_rewards (
     id         INTEGER PRIMARY KEY,
     user_id    INTEGER NOT NULL,              -- партнёр
     from_user  INTEGER,                       -- приглашённый, который заплатил
     from_login TEXT,
     payment_id INTEGER UNIQUE,
     base       REAL    NOT NULL,              -- оплата, $
     pct        REAL    NOT NULL,
     amount     REAL    NOT NULL,              -- начислено, $
     at         INTEGER NOT NULL,
     status     TEXT    NOT NULL DEFAULT 'ok'  -- ok | cancelled
   );
   CREATE INDEX ref_rewards_user ON ref_rewards(user_id);
   CREATE TABLE ref_payouts (
     id      INTEGER PRIMARY KEY,
     user_id INTEGER NOT NULL,
     login   TEXT,
     amount  REAL    NOT NULL,                 -- $
     method  TEXT,                             -- способ: usdt_trc20… или balance (оплата тарифа с баланса)
     address TEXT,
     status  TEXT    NOT NULL,                 -- pending | paid | rejected | spent
     created INTEGER NOT NULL,
     done_at INTEGER,
     txid    TEXT,
     note    TEXT,
     by      TEXT
   );
   CREATE INDEX ref_payouts_user ON ref_payouts(user_id);`,
  // 6: временный пароль от администратора — пользователю предлагается сменить его на свой.
  `ALTER TABLE users ADD COLUMN pass_temp INTEGER NOT NULL DEFAULT 0;`,
  // 7: администратор может забрать у пользователя пробный период.
  `ALTER TABLE users ADD COLUMN trial_off INTEGER NOT NULL DEFAULT 0;`,
];

let version = db.prepare('PRAGMA user_version').get().user_version;
for (; version < MIGRATIONS.length; version++) {
  db.exec('BEGIN');
  try {
    db.exec(MIGRATIONS[version]);
    db.exec(`PRAGMA user_version = ${version + 1}`);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/** Выполнить fn в транзакции. */
export function tx(fn) {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

const getMeta = db.prepare('SELECT value FROM meta WHERE key = ?');
const setMetaSt = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
export const meta = (key) => getMeta.get(key)?.value ?? null;
export const setMeta = (key, value) => setMetaSt.run(key, String(value));

// Рисунки и алерты, сохранённые до появления базы (JSON-файлы), переносим один раз.
if (!meta('imported_json')) {
  tx(() => {
    const ins = db.prepare('INSERT OR IGNORE INTO drawings (user_id, id, s, data, updated) VALUES (0, ?, ?, ?, ?)');
    for (const d of load('drawings.json', [])) if (d?.id && d.s) ins.run(String(d.id), d.s, JSON.stringify(d), d.updated || Date.now());
    const insA = db.prepare('INSERT OR IGNORE INTO price_alerts (id, user_id, s, price, note, created, done) VALUES (?, 0, ?, ?, ?, ?, ?)');
    for (const a of load('price-alerts.json', [])) if (a?.id && a.s && +a.price > 0) insA.run(String(a.id), a.s, +a.price, a.note || '', a.created || Date.now(), a.done || 0);
    setMeta('imported_json', Date.now());
  });
}
