// Способы оплаты: монеты и сети, проверка адресов кошельков и поиск поступлений в открытых блокчейнах.
//
// Радар только читает публичные данные (TronGrid, публичные узлы EVM, Blockscout, Solana RPC, toncenter, mempool.space):
// ключи от кошельков ему не нужны и не хранятся. Каждая сеть — «источник»: он находит новые поступления на адрес
// администратора, а billing.js сопоставляет их со счетами по точной сумме.
import crypto from 'node:crypto';

const env = (k, d) => process.env[k] || d; // адреса сервисов подменяются для проверок
const sha256 = (b) => crypto.createHash('sha256').update(b).digest();

// ---------- Кошельки: какой адрес нужен для каких сетей ----------
export const FAMILIES = {
  tron: { name: 'Tron', hint: 'T…' },
  evm: { name: 'Ethereum, BNB Chain, Polygon, Arbitrum, Base', hint: '0x…' },
  sol: { name: 'Solana', hint: '' },
  ton: { name: 'TON', hint: 'UQ… / EQ…' },
  btc: { name: 'Bitcoin', hint: 'bc1… / 1… / 3…' },
  ltc: { name: 'Litecoin', hint: 'ltc1… / L… / M…' },
};

// Сети EVM: публичный узел (можно заменить своим в настройках billing.rpc), сколько блоков за запрос,
// сколько подтверждений ждать и обозреватель для ссылок.
export const EVM_CHAINS = {
  eth: { name: 'Ethereum', rpc: 'https://ethereum-rpc.publicnode.com', range: 5000, conf: 5, block: 12, scan: 'https://etherscan.io', blockscout: 'https://eth.blockscout.com' },
  bsc: { name: 'BNB Chain', rpc: 'https://bsc-rpc.publicnode.com', range: 5000, conf: 15, block: 0.75, scan: 'https://bscscan.com' },
  polygon: { name: 'Polygon', rpc: 'https://polygon.drpc.org', range: 100, conf: 40, block: 2, scan: 'https://polygonscan.com' },
  arbitrum: { name: 'Arbitrum', rpc: 'https://arb1.arbitrum.io/rpc', range: 5000, conf: 40, block: 0.25, scan: 'https://arbiscan.io', blockscout: 'https://arbitrum.blockscout.com' },
  base: { name: 'Base', rpc: 'https://base-rpc.publicnode.com', range: 5000, conf: 15, block: 2, scan: 'https://basescan.org', blockscout: 'https://base.blockscout.com' },
};

// ---------- Способы оплаты ----------
// prec — сколько знаков после точки хранит радар (суммы в базе — целые числа в этих долях).
// Стейблкоины: сумма = цена + центы. Остальные монеты: цена в $ по курсу Binance, округлённая вверх до round,
// плюс уникальный «хвост» k × step (k = 1…99), по которому узнаём платёж.
const STABLE = { prec: 6, stable: true, step: 1e4, fine: 1e3 };
export const METHODS = {
  usdt_trc20: { ...STABLE, family: 'tron', src: 'tron_usdt', coin: 'USDT', net: 'Tron (TRC20)', contract: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', dec: 6 },
  usdt_bep20: { ...STABLE, family: 'evm', chain: 'bsc', src: 'evm_bsc', coin: 'USDT', net: 'BNB Chain (BEP20)', contract: '0x55d398326f99059fF775485246999027B3197955', dec: 18 },
  usdt_erc20: { ...STABLE, family: 'evm', chain: 'eth', src: 'evm_eth', coin: 'USDT', net: 'Ethereum (ERC20)', contract: '0xdAC17F958D2ee523a2206206994597C13D831ec7', dec: 6 },
  usdt_sol: { ...STABLE, family: 'sol', src: 'sol_usdt', coin: 'USDT', net: 'Solana', mint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', dec: 6 },
  usdt_ton: { ...STABLE, family: 'ton', src: 'ton_usdt', coin: 'USDT', net: 'TON', master: 'EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs', dec: 6 },
  usdt_polygon: { ...STABLE, family: 'evm', chain: 'polygon', src: 'evm_polygon', coin: 'USDT', net: 'Polygon', contract: '0xc2132D05D31c914a87C6611C10748AEb04B58e8F', dec: 6 },
  usdt_arbitrum: { ...STABLE, family: 'evm', chain: 'arbitrum', src: 'evm_arbitrum', coin: 'USDT', net: 'Arbitrum One', contract: '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9', dec: 6 },
  usdc_erc20: { ...STABLE, family: 'evm', chain: 'eth', src: 'evm_eth', coin: 'USDC', net: 'Ethereum (ERC20)', contract: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', dec: 6 },
  usdc_bep20: { ...STABLE, family: 'evm', chain: 'bsc', src: 'evm_bsc', coin: 'USDC', net: 'BNB Chain (BEP20)', contract: '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d', dec: 18 },
  usdc_sol: { ...STABLE, family: 'sol', src: 'sol_usdc', coin: 'USDC', net: 'Solana', mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', dec: 6 },
  usdc_base: { ...STABLE, family: 'evm', chain: 'base', src: 'evm_base', coin: 'USDC', net: 'Base', contract: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', dec: 6 },
  usdc_polygon: { ...STABLE, family: 'evm', chain: 'polygon', src: 'evm_polygon', coin: 'USDC', net: 'Polygon', contract: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359', dec: 6 },
  usdc_arbitrum: { ...STABLE, family: 'evm', chain: 'arbitrum', src: 'evm_arbitrum', coin: 'USDC', net: 'Arbitrum One', contract: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', dec: 6 },
  btc: { family: 'btc', src: 'btc', coin: 'BTC', net: 'Bitcoin', sym: 'BTCUSDT', prec: 8, round: 1000, step: 10, fine: 1, slow: true },
  eth: { family: 'evm', chain: 'eth', src: 'evmnative_eth', coin: 'ETH', net: 'Ethereum', sym: 'ETHUSDT', prec: 8, round: 1e4, step: 10, fine: 1, dec: 18 },
  eth_arbitrum: { family: 'evm', chain: 'arbitrum', src: 'evmnative_arbitrum', coin: 'ETH', net: 'Arbitrum One', sym: 'ETHUSDT', prec: 8, round: 1e4, step: 10, fine: 1, dec: 18 },
  eth_base: { family: 'evm', chain: 'base', src: 'evmnative_base', coin: 'ETH', net: 'Base', sym: 'ETHUSDT', prec: 8, round: 1e4, step: 10, fine: 1, dec: 18 },
  sol: { family: 'sol', src: 'sol_native', coin: 'SOL', net: 'Solana', sym: 'SOLUSDT', prec: 9, round: 1e6, step: 1e3, fine: 1e2 },
  ton: { family: 'ton', src: 'ton_native', coin: 'TON', net: 'TON', sym: 'TONUSDT', prec: 9, round: 1e6, step: 1e3, fine: 1e2 },
  trx: { family: 'tron', src: 'tron_trx', coin: 'TRX', net: 'Tron', sym: 'TRXUSDT', prec: 6, round: 1e6, step: 1e4, fine: 1e3 },
  ltc: { family: 'ltc', src: 'ltc', coin: 'LTC', net: 'Litecoin', sym: 'LTCUSDT', prec: 8, round: 1e5, step: 100, fine: 10, slow: true },
};
export const METHOD_IDS = Object.keys(METHODS);
for (const [id, m] of Object.entries(METHODS)) m.id = id;

/** Ссылка на транзакцию в обозревателе сети. */
export function txUrl(methodId, hash) {
  const m = METHODS[methodId] || METHODS.usdt_trc20;
  if (!hash) return '';
  const h = encodeURIComponent(String(hash).replace(/:\d+$/, ''));
  if (m.family === 'tron') return `https://tronscan.org/#/transaction/${h}`;
  if (m.family === 'evm') return `${EVM_CHAINS[m.chain].scan}/tx/${h}`;
  if (m.family === 'sol') return `https://solscan.io/tx/${h}`;
  if (m.family === 'ton') return `https://tonviewer.com/transaction/${h}`;
  if (m.family === 'btc') return `https://mempool.space/tx/${h}`;
  if (m.family === 'ltc') return `https://litecoinspace.org/tx/${h}`;
  return '';
}

// ---------- Суммы ----------
/** Целое число в долях prec → строка: 89370000, 6 → "89.37" (не меньше двух знаков после точки). */
export function fmtAmount(n, prec = 6) {
  if (n == null) return '';
  const neg = n < 0;
  let s = String(Math.abs(Math.round(n))).padStart(prec + 1, '0');
  s = (s.slice(0, -prec) || '0') + '.' + s.slice(-prec);
  const [int, frac = ''] = s.replace(/0+$/, '').split('.');
  return (neg ? '-' : '') + int + '.' + frac.padEnd(2, '0');
}
/** Значение из блокчейна (строка в единицах токена с dec знаками) → целое в долях prec (лишние знаки отбрасываются). */
export function toUnits(raw, dec, prec) {
  let v;
  try { v = BigInt(String(raw)); } catch { return null; }
  if (v <= 0n) return null;
  if (dec > prec) v /= 10n ** BigInt(dec - prec);
  else if (dec < prec) v *= 10n ** BigInt(prec - dec);
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

// ---------- Курс монет ($) ----------
let priceCache = { at: 0, map: {} };
export let localPrice = () => null; // index.js подставляет цены фьючерсов Binance, которые радар и так получает
export const setLocalPrice = (fn) => { localPrice = fn; };
/** Цена монеты в долларах (BTCUSDT → 44641.14). Сначала данные радара, иначе публичный курс Binance (кэш 30 с). */
export async function priceUsd(sym) {
  const local = +localPrice(sym);
  if (local > 0) return local;
  if (Date.now() - priceCache.at > 30e3 || !(priceCache.map[sym] > 0)) {
    const syms = [...new Set(Object.values(METHODS).map((m) => m.sym).filter(Boolean))];
    const url = `${env('PRICE_API', 'https://api.binance.com')}/api/v3/ticker/price?symbols=${encodeURIComponent(JSON.stringify(syms))}`;
    const r = await fetch(url, { signal: AbortSignal.timeout(10000) });
    const j = await r.json().catch(() => null);
    if (!r.ok || !Array.isArray(j)) throw new Error('Не удалось получить курс монеты — попробуйте другой способ оплаты или повторите позже.');
    priceCache = { at: Date.now(), map: Object.fromEntries(j.map((x) => [x.symbol, +x.price])) };
  }
  const p = priceCache.map[sym];
  if (!(p > 0)) throw new Error('Не удалось получить курс монеты — попробуйте другой способ оплаты или повторите позже.');
  return p;
}

// ---------- Адреса ----------
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function b58decode(s) {
  let n = 0n;
  for (const ch of String(s)) {
    const i = B58.indexOf(ch);
    if (i < 0) return null;
    n = n * 58n + BigInt(i);
  }
  let hex = n.toString(16);
  if (hex.length % 2) hex = '0' + hex;
  const lead = String(s).match(/^1*/)[0].length;
  return Buffer.concat([Buffer.alloc(lead), Buffer.from(n ? hex : '', 'hex')]);
}
export function b58encode(buf) {
  let n = BigInt('0x' + (buf.toString('hex') || '0'));
  let s = '';
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of buf) { if (b) break; s = '1' + s; }
  return s;
}
const b58check = (a, versions, len = 25) => {
  const raw = b58decode(a);
  if (!raw || raw.length !== len || !versions.includes(raw[0])) return false;
  return sha256(sha256(raw.subarray(0, len - 4))).subarray(0, 4).equals(raw.subarray(len - 4));
};

/** Tron: T…, 34 символа, контрольная сумма. */
export const isTronAddress = (a) => typeof a === 'string' && /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(a) && b58check(a, [0x41]);
export const tronHex = (a) => b58decode(a).subarray(0, 21).toString('hex'); // T… → 41…
export function hexToTron(hex) {
  const raw = Buffer.concat([Buffer.from([0x41]), Buffer.from(String(hex).replace(/^0x/, '').replace(/^41(?=[0-9a-f]{40}$)/i, ''), 'hex')]);
  return b58encode(Buffer.concat([raw, sha256(sha256(raw)).subarray(0, 4)]));
}

// Keccak-256 (нужен для контрольной суммы адресов EVM, EIP-55). В Node есть только SHA3-256 — это другой хэш.
const RC = [0x1n, 0x8082n, 0x800000000000808an, 0x8000000080008000n, 0x808bn, 0x80000001n, 0x8000000080008081n, 0x8000000000008009n, 0x8an, 0x88n,
  0x80008009n, 0x8000000an, 0x8000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n, 0x8000000000008002n, 0x8000000000000080n,
  0x800an, 0x800000008000000an, 0x8000000080008081n, 0x8000000000008080n, 0x80000001n, 0x8000000080008008n];
const ROT = [0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14];
const M64 = (1n << 64n) - 1n;
const rotl = (x, n) => (n ? ((x << BigInt(n)) | (x >> BigInt(64 - n))) & M64 : x);
export function keccak256(data) {
  const buf = Buffer.from(data);
  const rate = 136;
  const padLen = rate - (buf.length % rate);
  const msg = Buffer.concat([buf, Buffer.alloc(padLen)]);
  msg[buf.length] ^= 0x01;
  msg[msg.length - 1] ^= 0x80;
  const s = new Array(25).fill(0n);
  for (let off = 0; off < msg.length; off += rate) {
    for (let i = 0; i < rate / 8; i++) s[i] ^= msg.readBigUInt64LE(off + i * 8);
    for (let r = 0; r < 24; r++) {
      const c = [0, 1, 2, 3, 4].map((x) => s[x] ^ s[x + 5] ^ s[x + 10] ^ s[x + 15] ^ s[x + 20]);
      for (let x = 0; x < 5; x++) { const d = c[(x + 4) % 5] ^ rotl(c[(x + 1) % 5], 1); for (let y = 0; y < 25; y += 5) s[x + y] ^= d; }
      const b = new Array(25);
      for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) b[y + 5 * ((2 * x + 3 * y) % 5)] = rotl(s[x + 5 * y], ROT[x + 5 * y]);
      for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) s[x + 5 * y] = b[x + 5 * y] ^ (~b[(x + 1) % 5 + 5 * y] & M64 & b[(x + 2) % 5 + 5 * y]);
      s[0] ^= RC[r];
    }
  }
  const out = Buffer.alloc(32);
  for (let i = 0; i < 4; i++) out.writeBigUInt64LE(s[i], i * 8);
  return out;
}
/** EVM: 0x + 40 hex; адрес со смешанным регистром проверяется по контрольной сумме (EIP-55). */
export function isEvmAddress(a) {
  if (typeof a !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(a)) return false;
  const body = a.slice(2);
  if (body === body.toLowerCase() || body === body.toUpperCase()) return !/^0+$/.test(body);
  const h = keccak256(Buffer.from(body.toLowerCase())).toString('hex');
  for (let i = 0; i < 40; i++) {
    const up = parseInt(h[i], 16) >= 8;
    if (/[a-f]/i.test(body[i]) && (body[i] === body[i].toUpperCase()) !== up) return false;
  }
  return true;
}
/** Solana: base58, 32 байта. */
export const isSolAddress = (a) => typeof a === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a) && b58decode(a)?.length === 32;

// TON: «дружественный» адрес (48 символов base64, контрольная сумма CRC16) или «сырой» 0:hex.
function crc16(buf) {
  let crc = 0;
  for (const b of buf) { crc ^= b << 8; for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff; }
  return crc;
}
/** TON-адрес → сырой вид «0:HEX» (как его показывает toncenter) или null, если адрес неверный. */
export function tonRaw(a) {
  a = String(a || '').trim();
  const raw = a.match(/^(-1|0):([0-9a-fA-F]{64})$/);
  if (raw) return `${raw[1]}:${raw[2].toUpperCase()}`;
  if (!/^[A-Za-z0-9_+/-]{48}$/.test(a)) return null;
  const b = Buffer.from(a.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  if (b.length !== 36 || ![0x11, 0x51].includes(b[0])) return null; // 0x80 — тестовая сеть, не подходит
  if (crc16(b.subarray(0, 34)) !== b.readUInt16BE(34)) return null;
  const wc = b[1] === 0xff ? -1 : b[1];
  if (wc !== 0 && wc !== -1) return null;
  return `${wc}:${b.subarray(2, 34).toString('hex').toUpperCase()}`;
}
export const isTonAddress = (a) => !!tonRaw(a);

// Bitcoin и Litecoin: bech32 / bech32m (bc1…, ltc1…) и старые base58 (1…, 3…, L…, M…).
const BECH = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
function bechPolymod(values) {
  const G = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) { const top = chk >>> 25; chk = ((chk & 0x1ffffff) << 5) ^ v; for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= G[i]; }
  return chk >>> 0;
}
function segwitOk(a, hrp) {
  const s = a.toLowerCase();
  if (a !== s && a !== a.toUpperCase()) return false;
  const pos = s.lastIndexOf('1');
  if (s.slice(0, pos) !== hrp || s.length - pos < 8 || s.length > 90) return false;
  const data = [...s.slice(pos + 1)].map((c) => BECH.indexOf(c));
  if (data.includes(-1)) return false;
  const exp = [...hrp].map((c) => c.charCodeAt(0) >> 5).concat(0, [...hrp].map((c) => c.charCodeAt(0) & 31));
  const pm = bechPolymod(exp.concat(data));
  const ver = data[0];
  if (pm !== (ver === 0 ? 1 : 0x2bc830a3) || ver > 16) return false;
  let acc = 0, bits = 0;
  const prog = [];
  for (const v of data.slice(1, -6)) { acc = (acc << 5) | v; bits += 5; while (bits >= 8) { bits -= 8; prog.push((acc >> bits) & 0xff); } }
  if (bits >= 5 || (acc & ((1 << bits) - 1))) return false;
  return ver === 0 ? [20, 32].includes(prog.length) : prog.length >= 2 && prog.length <= 40;
}
export const isBtcAddress = (a) => typeof a === 'string' && (/^bc1/i.test(a) ? segwitOk(a, 'bc') : /^[13][1-9A-HJ-NP-Za-km-z]{25,34}$/.test(a) && b58check(a, [0x00, 0x05]));
export const isLtcAddress = (a) => typeof a === 'string' && (/^ltc1/i.test(a) ? segwitOk(a, 'ltc') : /^[LM3][1-9A-HJ-NP-Za-km-z]{25,34}$/.test(a) && b58check(a, [0x30, 0x32, 0x05]));

export const ADDRESS_CHECK = { tron: isTronAddress, evm: isEvmAddress, sol: isSolAddress, ton: isTonAddress, btc: isBtcAddress, ltc: isLtcAddress };
export const ADDRESS_ERROR = {
  tron: 'Это не адрес Tron: он начинается с T, в нём 34 символа.',
  evm: 'Это не адрес EVM: он начинается с 0x, дальше 40 символов 0–9 и a–f.',
  sol: 'Это не адрес Solana.',
  ton: 'Это не адрес TON: нужен адрес вида UQ… или EQ… (48 символов) основной сети.',
  btc: 'Это не адрес Bitcoin: bc1…, 1… или 3….',
  ltc: 'Это не адрес Litecoin: ltc1…, L… или M….',
};

// ---------- Запросы к сервисам ----------
async function getJson(url, opt = {}) {
  const r = await fetch(url, { ...opt, signal: AbortSignal.timeout(20000) });
  const text = await r.text();
  let j = null;
  try { j = JSON.parse(text); } catch {}
  if (!r.ok || j === null) throw new Error(`${new URL(url).host}: HTTP ${r.status}${j?.error ? ' — ' + (j.error.message || j.error) : ''}`);
  return j;
}
async function rpc(url, method, params) {
  const j = await getJson(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  if (j.error) throw new Error(`${new URL(url).host}: ${j.error.message || JSON.stringify(j.error)}`);
  return j.result;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- Источники: где искать поступления ----------
// Каждый источник: scan(ctx) → { list: [{ txid, hash, method, from, to, amount, ts }], cursor }.
// ctx = { address, cursor (что сохранили в прошлый раз), first (первая проверка этого кошелька), cfg (настройки billing) }.
// first: прошлые поступления (до подключения радара) не показываем как неопознанные — их пометит billing.js.
const SOURCES = {};

// Tron: USDT (TRC20) и TRX. Курсор — время последнего поступления, мс.
const TRONGRID = () => env('TRONGRID_API', 'https://api.trongrid.io');
const tronHeaders = (cfg) => (cfg.tronKey ? { 'TRON-PRO-API-KEY': cfg.tronKey } : {});
SOURCES.tron_usdt = {
  family: 'tron', methods: ['usdt_trc20'],
  async scan({ address, cursor, cfg }) {
    const since = +cursor || Date.now() - 3600e3;
    const out = [];
    let fingerprint = '', max = since;
    for (let page = 0; page < 10; page++) {
      const q = new URLSearchParams({ only_to: 'true', only_confirmed: 'true', limit: '200', contract_address: METHODS.usdt_trc20.contract,
        min_timestamp: String(Math.max(0, Math.floor(since - 10 * 60e3))), order_by: 'block_timestamp,asc' });
      if (fingerprint) q.set('fingerprint', fingerprint);
      const j = await getJson(`${TRONGRID()}/v1/accounts/${encodeURIComponent(address)}/transactions/trc20?${q}`, { headers: tronHeaders(cfg) });
      if (!j.success) throw new Error(j.error || 'TronGrid: ошибка');
      for (const t of j.data || []) {
        if (t.type !== 'Transfer' || t.to !== address || t.token_info?.address !== METHODS.usdt_trc20.contract || +t.token_info.decimals !== 6) continue;
        const amount = toUnits(t.value, 6, 6);
        if (!amount) continue;
        max = Math.max(max, +t.block_timestamp);
        out.push({ txid: String(t.transaction_id), hash: String(t.transaction_id), method: 'usdt_trc20', from: String(t.from || ''), to: address, amount, ts: +t.block_timestamp });
      }
      fingerprint = j.meta?.fingerprint || '';
      if (!fingerprint || !(j.data || []).length) break;
    }
    return { list: out, cursor: max };
  },
};
SOURCES.tron_trx = {
  family: 'tron', methods: ['trx'],
  async scan({ address, cursor, cfg }) {
    const since = +cursor || Date.now() - 3600e3;
    const me = tronHex(address).toLowerCase();
    const out = [];
    let fingerprint = '', max = since;
    for (let page = 0; page < 10; page++) {
      const q = new URLSearchParams({ only_to: 'true', only_confirmed: 'true', limit: '200', min_timestamp: String(Math.max(0, Math.floor(since - 10 * 60e3))), order_by: 'block_timestamp,asc' });
      if (fingerprint) q.set('fingerprint', fingerprint);
      const j = await getJson(`${TRONGRID()}/v1/accounts/${encodeURIComponent(address)}/transactions?${q}`, { headers: tronHeaders(cfg) });
      if (!j.success) throw new Error(j.error || 'TronGrid: ошибка');
      for (const t of j.data || []) {
        const c = t.raw_data?.contract?.[0];
        const v = c?.parameter?.value;
        if (c?.type !== 'TransferContract' || t.ret?.[0]?.contractRet !== 'SUCCESS' || String(v?.to_address || '').toLowerCase() !== me) continue;
        const amount = toUnits(v.amount, 6, 6);
        if (!amount) continue;
        max = Math.max(max, +t.block_timestamp);
        out.push({ txid: t.txID, hash: t.txID, method: 'trx', from: v.owner_address ? hexToTron(v.owner_address) : '', to: address, amount, ts: +t.block_timestamp });
      }
      fingerprint = j.meta?.fingerprint || '';
      if (!fingerprint || !(j.data || []).length) break;
    }
    return { list: out, cursor: max };
  },
};

// EVM: переводы токенов (события Transfer на наш адрес) — одним запросом по всем токенам сети. Курсор — номер блока.
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const evmRpc = (chain, cfg) => env('EVM_RPC_' + chain.toUpperCase(), cfg.rpc?.[chain] || EVM_CHAINS[chain].rpc);
const pad32 = (a) => '0x' + a.toLowerCase().replace(/^0x/, '').padStart(64, '0');
const topicAddr = (t) => '0x' + String(t).slice(-40);
function evmTokenItem(log, chain, address, ts) {
  const m = Object.values(METHODS).find((x) => x.chain === chain && x.contract && x.contract.toLowerCase() === String(log.address).toLowerCase());
  if (!m || log.removed || topicAddr(log.topics?.[2]).toLowerCase() !== address.toLowerCase()) return null;
  const amount = toUnits(BigInt(log.data || '0x0').toString(), m.dec, m.prec);
  if (!amount) return null;
  return { txid: `${log.transactionHash}:${parseInt(log.logIndex, 16)}`, hash: log.transactionHash, method: m.id, from: topicAddr(log.topics[1]), to: address, amount, ts };
}
for (const chain of Object.keys(EVM_CHAINS)) {
  const tokens = Object.values(METHODS).filter((m) => m.chain === chain && m.contract);
  if (!tokens.length) continue;
  SOURCES['evm_' + chain] = {
    family: 'evm', methods: tokens.map((m) => m.id),
    async scan({ address, cursor, cfg, methods }) {
      const ch = EVM_CHAINS[chain];
      const url = evmRpc(chain, cfg);
      const latest = parseInt(await rpc(url, 'eth_blockNumber', []), 16) - ch.conf;
      let from = cursor ? +cursor + 1 : latest - Math.min(ch.range, Math.round(600 / ch.block));
      if (latest - from > (86400 / ch.block)) from = latest - Math.round(86400 / ch.block); // радар был выключен дольше суток — смотрим последние сутки
      const contracts = tokens.filter((m) => methods.includes(m.id)).map((m) => m.contract);
      const out = [];
      let done = from - 1;
      for (let i = 0; i < 30 && from <= latest; i++) {
        const to = Math.min(from + ch.range - 1, latest);
        const logs = await rpc(url, 'eth_getLogs', [{ fromBlock: '0x' + from.toString(16), toBlock: '0x' + to.toString(16), address: contracts, topics: [TRANSFER, null, pad32(address)] }]);
        for (const log of logs || []) {
          let ts = log.blockTimestamp ? parseInt(log.blockTimestamp, 16) * 1000 : 0;
          if (!ts) ts = parseInt((await rpc(url, 'eth_getBlockByNumber', [log.blockNumber, false]))?.timestamp, 16) * 1000 || Date.now();
          const it = evmTokenItem(log, chain, address, ts);
          if (it) out.push(it);
        }
        done = to;
        from = to + 1;
      }
      return { list: out, cursor: done };
    },
    /** Транзакция по хэшу (пользователь вставил TxID): события Transfer на наш адрес в ней. */
    async byHash({ address, cfg }, hash) {
      const url = evmRpc(chain, cfg);
      const rc = await rpc(url, 'eth_getTransactionReceipt', [hash]);
      if (!rc || rc.status !== '0x1') return [];
      const latest = parseInt(await rpc(url, 'eth_blockNumber', []), 16);
      if (latest - parseInt(rc.blockNumber, 16) < EVM_CHAINS[chain].conf) return [];
      const blk = await rpc(url, 'eth_getBlockByNumber', [rc.blockNumber, false]);
      const ts = parseInt(blk?.timestamp, 16) * 1000 || Date.now();
      return (rc.logs || []).filter((l) => l.topics?.[0] === TRANSFER).map((l) => evmTokenItem(l, chain, address, ts)).filter(Boolean);
    },
  };
}

// ETH (Ethereum, Arbitrum, Base) — обычные переводы монеты: публичный Blockscout. Курсор — время, мс.
for (const m of Object.values(METHODS).filter((x) => x.src?.startsWith('evmnative_'))) {
  const ch = EVM_CHAINS[m.chain];
  SOURCES[m.src] = {
    family: 'evm', methods: [m.id],
    async scan({ address, cursor }) {
      const since = +cursor || Date.now() - 3600e3;
      const base = env('BLOCKSCOUT_' + m.chain.toUpperCase(), ch.blockscout);
      const out = [];
      let max = since, next = null;
      for (let page = 0; page < 5; page++) {
        const q = new URLSearchParams({ filter: 'to', ...(next || {}) });
        const j = await getJson(`${base}/api/v2/addresses/${address}/transactions?${q}`);
        let older = false;
        for (const t of j.items || []) {
          const ts = Date.parse(t.timestamp);
          if (ts < since - 10 * 60e3) { older = true; continue; }
          if (t.result !== 'success' || String(t.to?.hash || '').toLowerCase() !== address.toLowerCase() || (t.confirmations ?? 99) < ch.conf) continue;
          const amount = toUnits(t.value, 18, m.prec);
          if (!amount) continue;
          max = Math.max(max, ts);
          out.push({ txid: t.hash, hash: t.hash, method: m.id, from: t.from?.hash || '', to: address, amount, ts });
        }
        next = j.next_page_params;
        if (older || !next) break;
        await sleep(300);
      }
      return { list: out, cursor: max };
    },
    async byHash({ address, cfg }, hash) {
      const url = evmRpc(m.chain, cfg);
      const [t, rc] = await Promise.all([rpc(url, 'eth_getTransactionByHash', [hash]), rpc(url, 'eth_getTransactionReceipt', [hash])]);
      if (!t || !rc || rc.status !== '0x1' || String(t.to || '').toLowerCase() !== address.toLowerCase()) return [];
      const latest = parseInt(await rpc(url, 'eth_blockNumber', []), 16);
      if (latest - parseInt(rc.blockNumber, 16) < ch.conf) return [];
      const amount = toUnits(BigInt(t.value).toString(), 18, m.prec);
      const blk = await rpc(url, 'eth_getBlockByNumber', [rc.blockNumber, false]);
      return amount ? [{ txid: hash, hash, method: m.id, from: t.from, to: address, amount, ts: parseInt(blk?.timestamp, 16) * 1000 || Date.now() }] : [];
    },
  };
}

// Solana: подписи транзакций по адресу (новые — с прошлой проверки), затем каждая транзакция: на сколько вырос баланс.
const SOLRPC = (cfg) => env('SOLANA_RPC', cfg.rpc?.sol || 'https://api.mainnet-beta.solana.com');
async function solTx(cfg, sig) {
  return rpc(SOLRPC(cfg), 'getTransaction', [sig, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'finalized' }]);
}
/** Поступления из транзакции Solana на кошелёк owner: SOL (mint = null) или токен mint. */
function solItems(t, sig, owner, methodIds) {
  if (!t || t.meta?.err) return [];
  const ts = (t.blockTime || Date.now() / 1000) * 1000;
  const out = [];
  for (const id of methodIds) {
    const m = METHODS[id];
    if (m.mint) {
      const amt = (list) => { const e = (list || []).find((b) => b.owner === owner && b.mint === m.mint); return e ? BigInt(e.uiTokenAmount.amount) : 0n; };
      const delta = amt(t.meta.postTokenBalances) - amt(t.meta.preTokenBalances);
      if (delta <= 0n) continue;
      const amount = toUnits(delta.toString(), m.dec, m.prec);
      const sender = (t.meta.preTokenBalances || []).find((b) => b.mint === m.mint && b.owner !== owner)?.owner || '';
      if (amount) out.push({ txid: sig + ':' + id, hash: sig, method: id, from: sender, to: owner, amount, ts });
    } else {
      const keys = (t.transaction?.message?.accountKeys || []).map((k) => (typeof k === 'string' ? k : k.pubkey));
      const i = keys.indexOf(owner);
      if (i < 0) continue;
      const delta = (t.meta.postBalances[i] || 0) - (t.meta.preBalances[i] || 0);
      if (delta <= 0) continue;
      out.push({ txid: sig + ':' + id, hash: sig, method: id, from: keys[0] !== owner ? keys[0] : '', to: owner, amount: delta, ts });
    }
  }
  return out;
}
async function solNewSigs(cfg, account, until, first) {
  const sigs = await rpc(SOLRPC(cfg), 'getSignaturesForAddress', [account, { limit: first ? 20 : 100, ...(until ? { until } : {}), commitment: 'finalized' }]);
  return (sigs || []).filter((s) => !s.err);
}
SOURCES.sol_native = {
  family: 'sol', methods: ['sol'],
  async scan({ address, cursor, cfg, first }) {
    const sigs = await solNewSigs(cfg, address, cursor || null, first);
    const out = [];
    if (!first) for (const s of sigs.slice(0, 40).reverse()) { out.push(...solItems(await solTx(cfg, s.signature), s.signature, address, ['sol'])); await sleep(150); }
    return { list: out, cursor: sigs[0]?.signature || cursor || '' };
  },
  async byHash({ address, cfg }, sig) { return solItems(await solTx(cfg, sig), sig, address, ['sol']); },
};
for (const [src, id] of [['sol_usdt', 'usdt_sol'], ['sol_usdc', 'usdc_sol']]) {
  SOURCES[src] = {
    family: 'sol', methods: [id],
    // У токенов свои счета (token account) — подписи смотрим по каждому; курсор — { счёт: последняя подпись }.
    async scan({ address, cursor, cfg, first }) {
      const accs = await rpc(SOLRPC(cfg), 'getTokenAccountsByOwner', [address, { mint: METHODS[id].mint }, { encoding: 'jsonParsed' }]);
      const cur = cursor ? JSON.parse(cursor) : {};
      const out = [];
      for (const a of (accs?.value || []).slice(0, 5)) {
        const sigs = await solNewSigs(cfg, a.pubkey, cur[a.pubkey] || null, first);
        if (!first) for (const s of sigs.slice(0, 40).reverse()) { out.push(...solItems(await solTx(cfg, s.signature), s.signature, address, [id])); await sleep(150); }
        if (sigs[0]) cur[a.pubkey] = sigs[0].signature;
        else cur[a.pubkey] ??= '';
      }
      return { list: out, cursor: JSON.stringify(cur) };
    },
    async byHash({ address, cfg }, sig) { return solItems(await solTx(cfg, sig), sig, address, [id]); },
  };
}

// TON: toncenter v3. Монета TON — входящие сообщения с суммой; USDT — переводы жетона. Курсор — время, мс.
const TONCENTER = () => env('TONCENTER_API', 'https://toncenter.com');
const tonHeaders = (cfg) => (cfg.tonKey ? { 'X-API-Key': cfg.tonKey } : {});
const tonHash = (h) => (/^[0-9a-f]{64}$/i.test(h) ? h.toLowerCase() : Buffer.from(String(h).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('hex'));
SOURCES.ton_native = {
  family: 'ton', methods: ['ton'],
  async scan({ address, cursor, cfg }) {
    const since = +cursor || Date.now() - 3600e3;
    const me = tonRaw(address);
    const q = new URLSearchParams({ account: address, limit: '100', sort: 'desc', start_utime: String(Math.floor((since - 10 * 60e3) / 1000)) });
    const j = await getJson(`${TONCENTER()}/api/v3/transactions?${q}`, { headers: tonHeaders(cfg) });
    const out = [];
    let max = since;
    for (const t of j.transactions || []) {
      const m = t.in_msg;
      // Простой перевод: есть отправитель, сумма, не возврат, без служебного кода (уведомления о жетонах и сдача — не оплата).
      if (!m?.source || t.description?.aborted || m.bounced || String(m.destination).toUpperCase() !== me) continue;
      if (m.opcode && !['0x00000000', '0'].includes(String(m.opcode))) continue;
      const amount = toUnits(m.value, 9, 9);
      if (!amount) continue;
      const ts = t.now * 1000;
      max = Math.max(max, ts);
      const hash = tonHash(t.hash);
      out.push({ txid: hash, hash, method: 'ton', from: m.source, to: address, amount, ts });
    }
    return { list: out, cursor: max };
  },
};
SOURCES.ton_usdt = {
  family: 'ton', methods: ['usdt_ton'],
  async scan({ address, cursor, cfg }) {
    const since = +cursor || Date.now() - 3600e3;
    const me = tonRaw(address);
    const master = tonRaw(METHODS.usdt_ton.master);
    const q = new URLSearchParams({ owner_address: address, jetton_master: METHODS.usdt_ton.master, direction: 'in', limit: '100', sort: 'desc',
      start_utime: String(Math.floor((since - 10 * 60e3) / 1000)) });
    const j = await getJson(`${TONCENTER()}/api/v3/jetton/transfers?${q}`, { headers: tonHeaders(cfg) });
    const out = [];
    let max = since;
    for (const t of j.jetton_transfers || []) {
      if (t.transaction_aborted || String(t.destination).toUpperCase() !== me || String(t.jetton_master).toUpperCase() !== master) continue;
      const amount = toUnits(t.amount, 6, 6);
      if (!amount) continue;
      const ts = t.transaction_now * 1000;
      max = Math.max(max, ts);
      const hash = tonHash(t.transaction_hash);
      out.push({ txid: hash, hash, method: 'usdt_ton', from: t.source || '', to: address, amount, ts });
    }
    return { list: out, cursor: max };
  },
};

// Bitcoin и Litecoin: mempool.space / litecoinspace.org (последние транзакции адреса, только подтверждённые).
for (const [src, id, def] of [['btc', 'btc', 'https://mempool.space'], ['ltc', 'ltc', 'https://litecoinspace.org']]) {
  const item = (t, address) => {
    if (!t?.status?.confirmed) return null;
    const amount = (t.vout || []).filter((o) => o.scriptpubkey_address === address).reduce((s, o) => s + (+o.value || 0), 0);
    if (!(amount > 0)) return null;
    return { txid: t.txid, hash: t.txid, method: id, from: t.vin?.[0]?.prevout?.scriptpubkey_address || '', to: address, amount, ts: (t.status.block_time || Date.now() / 1000) * 1000 };
  };
  SOURCES[src] = {
    family: id, methods: [id],
    async scan({ address, cursor }) {
      const base = env(id.toUpperCase() + '_API', def);
      const list = await getJson(`${base}/api/address/${address}/txs`);
      const out = (Array.isArray(list) ? list : []).map((t) => item(t, address)).filter(Boolean);
      return { list: out, cursor: Math.max(+cursor || 0, ...out.map((x) => x.ts)) };
    },
    async byHash({ address }, hash) {
      const base = env(id.toUpperCase() + '_API', def);
      const it = item(await getJson(`${base}/api/tx/${hash}`), address);
      return it ? [it] : [];
    },
  };
}

export { SOURCES };
/** Источник, где ищем поступления способа оплаты. */
export const sourceOf = (methodId) => SOURCES[METHODS[methodId]?.src];

/** Хэш транзакции из того, что вставил пользователь (хэш или ссылка на обозреватель), для сети способа m. */
export function parseHash(methodId, input) {
  const m = METHODS[methodId];
  const s = String(input || '').trim();
  if (!m) return null;
  if (m.family === 'sol') return s.match(/[1-9A-HJ-NP-Za-km-z]{64,90}/g)?.pop() || null;
  if (m.family === 'ton') {
    const hex = s.match(/\b[0-9a-fA-F]{64}\b/);
    if (hex) return hex[0].toLowerCase();
    const b64 = s.match(/[A-Za-z0-9+/_-]{43}=?/g)?.pop();
    return b64 ? tonHash(b64) : null;
  }
  const hex = s.match(/(?:0x)?([0-9a-fA-F]{64})/);
  if (!hex) return null;
  return m.family === 'evm' ? '0x' + hex[1].toLowerCase() : hex[1].toLowerCase();
}
