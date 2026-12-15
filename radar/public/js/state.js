// Общее состояние интерфейса: данные с сервера, личные настройки (в браузере) и шина событий.

export const bus = new EventTarget();
export const on = (name, fn) => {
  const h = (e) => fn(e.detail);
  bus.addEventListener(name, h);
  return () => bus.removeEventListener(name, h);
};
export const emit = (name, detail) => bus.dispatchEvent(new CustomEvent(name, { detail }));

export const state = {
  symbols: new Map(),   // sym → { symbol, base, tick, tradfi }
  metrics: new Map(),   // sym → метрики
  densities: [],        // все плотности рынка
  densBySym: new Map(),
  lastForm: new Map(),  // sym → последняя живая формация
  types: {},
  status: null,
  current: null,        // выбранная монета
};

// ---------- Личные настройки (localStorage) ----------
const PREF_KEY = 'radar.prefs.v1';
const DEFAULT_PREFS = {
  view: 'coins',
  symbol: 'BTCUSDT',
  tf: '5m',
  favs: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'],
  favOnly: false,
  sort: { key: 'v24', dir: -1 },
  sortFull: { key: 'v1h', dir: -1 },
  minVol: 0,
  overlays: { levels: true, hl: true, mtf: true, lines: true, dens: true, forms: true },
  colsCompact: ['s', 'p', 'ch24', 'ch1h', 'v24', 'natr', 'spike', 'lvl'],
  colsFull: ['s', 'p', 'ch5', 'ch15', 'ch1h', 'ch24', 'v5', 'v1h', 'v24', 'natr', 'spike', 'n24', 'fund', 'corr', 'lvl', 'dens', 'form'],
  rules: [
    { col: 'natr', op: '>', val: 1, color: 'hl-y' },
    { col: 'natr', op: '>', val: 2, color: 'hl-o' },
    { col: 'spike', op: '>', val: 3, color: 'hl-p' },
    { col: 'lvl', op: '|<|', val: 0.3, color: 'hl-b' },
    { col: 'v1h', op: '>', val: 50e6, color: 'hl-y' },
    { col: 'ch1h', op: '|>|', val: 5, color: 'hl-o' },
  ],
  sound: true,
  desktop: false,
  side: 'book',
  hideTradfi: true,
};

function loadPrefs() {
  let p;
  try { p = { ...DEFAULT_PREFS, ...JSON.parse(localStorage.getItem(PREF_KEY) || '{}') }; } catch { p = { ...DEFAULT_PREFS }; }
  p.overlays = { ...DEFAULT_PREFS.overlays, ...p.overlays }; // новые слои графика — включены и у тех, кто уже настраивал старые
  return p;
}
export const prefs = loadPrefs();
export function savePrefs() { localStorage.setItem(PREF_KEY, JSON.stringify(prefs)); }
export function resetRules() { prefs.rules = JSON.parse(JSON.stringify(DEFAULT_PREFS.rules)); savePrefs(); }

// Избранное — с цветными метками (как закладки): по цвету можно собирать свои подборки в «Сетке».
export const FAV_COLORS = {
  yellow: { name: 'Жёлтый', c: '#f5c242' }, red: { name: 'Красный', c: '#f0506e' }, orange: { name: 'Оранжевый', c: '#f59e42' },
  green: { name: 'Зелёный', c: '#22c38e' }, blue: { name: 'Синий', c: '#4c8dff' }, purple: { name: 'Фиолетовый', c: '#a07cf0' },
};
export function isFav(sym) { return prefs.favs.includes(sym); }
/** Цвет метки избранной монеты (yellow, red…) или null, если монета не в избранном. */
export function favColor(sym) { return isFav(sym) ? (FAV_COLORS[prefs.favColor?.[sym]] ? prefs.favColor[sym] : 'yellow') : null; }
/** Добавить в избранное с цветом или убрать (color = null). */
export function setFav(sym, color) {
  prefs.favColor = { ...(prefs.favColor || {}) };
  if (color) {
    if (!isFav(sym)) prefs.favs = [...prefs.favs, sym];
    prefs.favColor[sym] = color;
  } else {
    prefs.favs = prefs.favs.filter((s) => s !== sym);
    delete prefs.favColor[sym];
  }
  savePrefs();
  emit('favs');
}
export function toggleFav(sym) { setFav(sym, isFav(sym) ? null : 'yellow'); }

// ---------- Запросы к серверу ----------
// Сессия закончилась (вышли на другом устройстве, сменили пароль, заблокировали) — на окно входа.
// Гостя никуда не уводим: действие, которому нужен аккаунт, открывает окно «Войдите или зарегистрируйтесь».
const toLogin = () => location.replace('/login' + location.hash);
const needLogin = (ask) => {
  if (!state.user?.guest) toLogin();
  else if (ask) emit('need-auth');
  return Object.assign(new Error('Нужно войти в аккаунт'), { auth: true });
};
export async function get(path) {
  const r = await fetch(path);
  if (r.status === 401) throw needLogin(false);
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
  return r.json();
}
export async function post(path, data, method = 'POST') {
  const r = await fetch(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
  const body = await r.json().catch(() => ({}));
  if (r.status === 401) throw needLogin(true);
  if (!r.ok) throw new Error(body.error || r.statusText);
  return body;
}
export const isAdmin = () => state.user?.role === 'admin';
/** Раздел закрыт тарифом? (signals, densities, grid, alerts, telegram) */
export const locked = (feature) => !!state.user?.billing?.locked?.includes(feature);
/** Раздела нет совсем (например, «Сигналы», пока они только у администратора). */
export const hidden = (feature) => !!state.user?.billing?.hidden?.includes(feature);
export async function logout() {
  await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
  location.replace('/login');
}

export async function connect() {
  const me = await get('/api/auth/me');
  // Не вошёл — гость: смотрит сайт с доступом бесплатного пользователя.
  state.user = me.user || { id: 0, guest: true, login: '', role: 'guest', billing: me.guest?.billing || { level: 'guest', locked: [], hidden: [] } };
  // Администратор смотрит сайт «как без подписки»: интерфейс — как у обычного пользователя, выход — по полосе сверху.
  if (state.user.billing?.preview) { state.user.preview = true; state.user.role = 'user'; }
  emit('user', state.user);
  const init = await get('/api/init');
  for (const s of init.symbols) state.symbols.set(s.symbol, s);
  for (const m of init.metrics) state.metrics.set(m.s, m);
  state.types = init.types;
  state.status = init.status;
  emit('metrics');
  emit('status', init.status);

  if (!locked('signals')) {
    const live = await get('/api/formations?limit=300').catch(() => []);
    for (const f of live.reverse()) if (f.found > Date.now() - 4 * 3600e3) state.lastForm.set(f.s, f);
  }

  const es = new EventSource('/events');
  es.addEventListener('metrics', (e) => {
    for (const m of JSON.parse(e.data)) state.metrics.set(m.s, m);
    emit('metrics');
  });
  es.addEventListener('status', (e) => { state.status = JSON.parse(e.data); emit('status', state.status); });
  es.addEventListener('densities', (e) => {
    state.densities = JSON.parse(e.data);
    state.densBySym = new Map();
    for (const d of state.densities) {
      const prev = state.densBySym.get(d.s);
      if (!prev || Math.abs(d.dist) < Math.abs(prev.dist)) state.densBySym.set(d.s, d);
    }
    emit('densities');
  });
  es.addEventListener('formation', (e) => {
    const f = JSON.parse(e.data);
    state.lastForm.set(f.s, f);
    emit('formation', f);
  });
  es.addEventListener('fupdate', (e) => emit('fupdate', JSON.parse(e.data)));
  es.addEventListener('fremove', (e) => emit('fremove', JSON.parse(e.data))); // сделку удалили из журнала
  es.addEventListener('backtest', (e) => emit('backtest', JSON.parse(e.data)));
  es.addEventListener('pending', (e) => emit('pending', JSON.parse(e.data)));
  es.addEventListener('checks', (e) => emit('checks', JSON.parse(e.data)));
  es.addEventListener('alert', (e) => emit('alert', JSON.parse(e.data)));
  es.addEventListener('drawing', (e) => emit('drawing', JSON.parse(e.data)));
  es.addEventListener('account', (e) => emit('account', JSON.parse(e.data)));   // привязали Telegram и т. п.
  es.addEventListener('security', (e) => emit('security', JSON.parse(e.data))); // только администратору
  es.addEventListener('billing', (e) => emit('billing', JSON.parse(e.data)));   // оплата, выдали или отменили тариф
  es.addEventListener('billing-admin', () => emit('billing-admin'));            // только администратору: новые платежи
  es.addEventListener('ref', () => emit('ref'));                                // партнёрская выплата обработана
  es.onerror = () => {
    emit('status', null);
    if (!state.user?.guest) fetch('/api/auth/me').then((r) => { if (r.status === 401) toLogin(); }).catch(() => {});
  };
}

export function symInfo(sym) { return state.symbols.get(sym) || { symbol: sym, base: sym.replace(/USDT$/, ''), tick: 0.0001 }; }
export function baseOf(sym) { return sym.replace(/USDT$/, ''); }
