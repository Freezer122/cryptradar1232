// Живые свечи Binance Futures для всех графиков страницы — через ОДНО соединение.
// В сетке может быть два-три десятка графиков сразу: у каждого своё соединение упёрлось бы в лимиты биржи,
// поэтому графики подписываются на потоки здесь, а соединение подписывается на них пачками (SUBSCRIBE / UNSUBSCRIBE).
const URL = 'wss://fstream.binance.com/market/stream';
const subs = new Map();     // поток → Set(функций)
let ws = null;
let ready = false;
let onServer = new Set();   // на что соединение уже подписано
let timer = 0, idle = 0, retry = 0, reqId = 0;

function connect() {
  clearTimeout(idle);
  ws = new WebSocket(URL);
  ready = false;
  onServer = new Set();
  ws.onopen = () => { ready = true; retry = 0; sync(); };
  ws.onmessage = (e) => {
    let d;
    try { d = JSON.parse(e.data); } catch { return; }
    const set = d.stream && subs.get(d.stream);
    if (set) for (const fn of set) fn(d.data);
  };
  ws.onclose = () => {
    ws = null;
    ready = false;
    if (subs.size) setTimeout(connect, Math.min(15000, 1000 * 2 ** retry++));
  };
  ws.onerror = () => {};
}

/** Отправить бирже разницу между тем, на что подписаны графики, и тем, на что подписано соединение. */
function sync() {
  timer = 0;
  if (!ready || !ws) return;
  const add = [...subs.keys()].filter((s) => !onServer.has(s));
  const del = [...onServer].filter((s) => !subs.has(s));
  for (let i = 0; i < del.length; i += 150) ws.send(JSON.stringify({ method: 'UNSUBSCRIBE', params: del.slice(i, i + 150), id: ++reqId }));
  for (let i = 0; i < add.length; i += 150) ws.send(JSON.stringify({ method: 'SUBSCRIBE', params: add.slice(i, i + 150), id: ++reqId }));
  for (const s of del) onServer.delete(s);
  for (const s of add) onServer.add(s);
  // Никто ничего не смотрит минуту — соединение закрываем (откроется снова при новой подписке).
  clearTimeout(idle);
  if (!subs.size) idle = setTimeout(() => { if (!subs.size && ws) { const w = ws; ws = null; ready = false; w.onclose = null; w.close(); } }, 60000);
}
const later = () => { if (!timer) timer = setTimeout(sync, 150); };

/** Подписка на поток (например, btcusdt@kline_5m). Возвращает функцию отписки. */
export function subscribe(stream, fn) {
  let set = subs.get(stream);
  if (!set) { set = new Set(); subs.set(stream, set); }
  set.add(fn);
  if (!ws) connect(); else later();
  return () => {
    set.delete(fn);
    if (!set.size && subs.get(stream) === set) { subs.delete(stream); later(); }
  };
}
