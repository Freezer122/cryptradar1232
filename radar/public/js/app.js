// Точка входа интерфейса: переключение разделов, статус, уведомления, горячие клавиши.
import { state, prefs, savePrefs, on, connect, baseOf, post, get, isAdmin, locked, hidden, toggleFav } from './state.js';
import { initCoins, TFS } from './coins.js';
import { ScreenerTable } from './screener.js';
import { initGrid } from './grid.js';
import { initFormations } from './formsview.js';
import { initDensMap } from './densmap.js';
import { initSettings } from './settings.js';
import { initAdmin } from './admin.js';
import { initPlans, left, planName } from './plans.js';
import { initAccount } from './account.js';
import { lockPage, authPage } from './lockpage.js';
import { isGuest, needAuth, initGuest } from './guest.js';
import { setTheme, theme, onThemeSave, THEMES } from './theme.js';
import { actionFor, openHotkeys, capturing } from './hotkeys.js';
import { fullChart } from './fullchart.js';
import { initBell } from './notify.js';
import { initI18n, t, langSelect, setLang, locale } from './i18n.js';

const views = {};
let current = null;

// ---------- Тариф: закрытые разделы ----------
// «Сетка» без тарифа открыта частично (первые 10 монет) — её ограничивает сам раздел, а не страница-заглушка.
const VIEW_FEATURE = { formations: 'signals', densities: 'densities' };
// Разделы, которым нужен аккаунт: гостю вместо них — «что внутри и как войти».
const GUEST_VIEW = { screener: 'screener', settings: 'settings', account: 'settings' };
const LOCK_ICO = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2.5" fill="none" stroke="currentColor" stroke-width="2.2"/><path d="M8 11V8a4 4 0 0 1 8 0v3" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>';
/** Раздел закрыт тарифом → вместо него страница «что внутри и как открыть». */
function paywall(name) {
  const v = document.querySelector(`.view[data-view="${name}"]`);
  const f = VIEW_FEATURE[name];
  const page = isGuest() && GUEST_VIEW[name] ? authPage(GUEST_VIEW[name]) : f && locked(f) ? lockPage(f) : null;
  v?.classList.toggle('locked', !!page);
  v?.querySelector(':scope > .paywall')?.remove();
  if (page) v.prepend(page);
  return !!page;
}
function renderLocks() {
  const b = state.user?.billing || { level: 'off', locked: [] };
  for (const [view, f] of Object.entries(VIEW_FEATURE)) {
    const btn = document.querySelector(`#tabs button[data-view="${view}"]`);
    btn?.querySelector('.lock')?.remove();
    if (btn) btn.hidden = hidden(f);
    if (locked(f) && !hidden(f)) btn?.insertAdjacentHTML('beforeend', `<small class="lock" title="Полный доступ">${LOCK_ICO}</small>`);
  }
  for (const view of ['screener', 'settings']) {
    const btn = document.querySelector(`#tabs button[data-view="${view}"]`);
    btn?.querySelector('.lock')?.remove();
    if (isGuest()) btn?.insertAdjacentHTML('beforeend', `<small class="lock" title="Нужен вход в аккаунт">${LOCK_ICO}</small>`);
  }
  renderChip();
  const tab = document.querySelector('[data-role="plans-tab"]');
  tab.hidden = b.level === 'off' && !isAdmin();
  const badge = tab.querySelector('[data-role="plan-badge"]');
  const soon = b.until && b.until - Date.now() < 3 * 86400e3;
  badge.textContent = b.level === 'trial' ? left(b.until) : b.level === 'paid' && soon ? left(b.until) : '';
  badge.className = b.level === 'trial' ? 'up' : soon ? 'warn' : '';
  if (current && hidden(VIEW_FEATURE[current])) return showView('coins');
  if (current) {
    paywall(current);
    if (!locked(VIEW_FEATURE[current])) views[current]?.show?.();
  }
  // Пробный период или тариф закончится, пока страница открыта, — обновить доступ в этот момент.
  clearTimeout(renderLocks.t);
  if (b.until && b.until - Date.now() < 20 * 86400e3) renderLocks.t = setTimeout(refreshBilling, Math.max(1000, b.until - Date.now() + 1500));
}
async function refreshBilling() {
  try { setBilling((await get('/api/auth/me')).user.billing); } catch {}
}
function setBilling(b) {
  const before = state.user.billing || { locked: [], hidden: [] };
  if (!!b.preview !== !!before.preview) { location.reload(); return; } // включили или выключили просмотр «без подписки»
  state.user.billing = b;
  // Оплата прошла — перезагрузить: откроются разделы и придут их данные.
  if (b.locked.length < before.locked.length && b.level === 'paid') { location.href = '/?paid=1#plans'; return; }
  // Администратор открыл или скрыл раздел «Сигналы» — перезагрузить, чтобы пришли (или перестали приходить) его данные.
  if ((b.hidden || []).join() !== (before.hidden || []).join()) { location.reload(); return; }
  if (b.locked.join() !== before.locked.join() || b.until !== before.until) renderLocks();
}

/** Полоса «вы смотрите как пользователь без подписки» и кнопка возврата (только администратору в режиме просмотра). */
function previewBar() {
  const bar = document.createElement('div');
  bar.className = 'preview-bar';
  bar.innerHTML = `<span>👁 Вы смотрите радар как пользователь <b>без подписки</b>: так его видят люди, у которых нет тарифа и закончился пробный период.</span>
    <button class="btn small" data-preview-off>Вернуться в режим администратора</button>`;
  document.body.prepend(bar);
  bar.querySelector('[data-preview-off]').addEventListener('click', async () => {
    await post('/api/billing/preview', { on: false }).catch(() => {});
    location.href = '/#admin';
    location.reload();
  });
}

function showView(name) {
  const [base, sub] = String(name || '').split('/');
  name = base;
  if (!views[name] || hidden(VIEW_FEATURE[name])) name = 'coins';
  if (sub) views[name].open?.(sub);
  if (current && current !== name) views[current].hide?.();
  current = name;
  prefs.view = name;
  savePrefs();
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.dataset.view === name));
  document.querySelectorAll('#tabs button, [data-role="user-chip"]').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
  if (!paywall(name)) views[name].show?.();
  if (location.hash.slice(1).split('/')[0] !== name) history.replaceState(null, '', '#' + name);
}

function openCoin(sym) {
  prefs.symbol = sym;
  showView('coins');
}

// ---------- Статус ----------
function renderStatus(st) {
  const el = document.getElementById('status');
  const text = el.querySelector('.status-text');
  if (!st) { el.className = 'status bad'; text.textContent = 'Нет связи с сервером — запущен ли start.bat?'; return; }
  const p = st.progress;
  const down = st.streams.filter((s) => !s.ok).length;
  el.className = 'status ' + (down ? 'bad' : p.ready ? 'ok' : '');
  const TFN = { '5m': '5м', '15m': '15м', '1h': '1ч', '4h': '4ч', '1d': '1д' };
  const load = p.ready ? '' : 'История: ' + Object.entries(p.loaded).map(([tf, n]) => `${TFN[tf] || tf} ${n}/${p.total}`).join(' · ') + ' · ';
  const parts = down ? ['потоков без связи: ' + down] : [];
  text.textContent = (load + parts.join(' · ')).replace(/ · $/, ''); // по частям — так их переводит словарь
  el.title = (text.textContent || 'Онлайн: данные биржи приходят') + (isAdmin() ? `\nВес API ${st.weight}/2400` : '') + (isAdmin() && st.lastError ? '\nПоследняя ошибка: ' + st.lastError : '');
}

// ---------- Уведомления ----------
let audio;
function beep(kind) {
  if (!prefs.sound) return;
  try {
    audio ??= new AudioContext();
    const tones = { formation: [660, 880], density: [520, 520], spike: [440, 660], price: [880, 1100], listing: [700, 900, 1100], move: [500, 400] }[kind] || [600];
    tones.forEach((f, i) => {
      const o = audio.createOscillator(), g = audio.createGain();
      o.frequency.value = f;
      o.type = 'sine';
      const t = audio.currentTime + i * 0.13;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.12, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
      o.connect(g).connect(audio.destination);
      o.start(t);
      o.stop(t + 0.13);
    });
  } catch {}
}

function toast(a) {
  const box = document.getElementById('toasts');
  const el = document.createElement('div');
  el.className = 'toast ' + (a.dir || '');
  el.innerHTML = `<div class="t1"><span>${baseOf(a.s)} · ${a.title}</span><span class="muted">${new Date(a.ts).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })}</span></div><div class="t2"></div>`;
  el.querySelector('.t2').textContent = a.text;
  el.addEventListener('click', () => { openCoin(a.s); el.remove(); });
  box.append(el);
  while (box.children.length > 5) box.firstChild.remove();
  setTimeout(() => el.remove(), 15000);
  beep(a.kind);
  if (prefs.desktop && document.hidden && 'Notification' in window && Notification.permission === 'granted') {
    const n = new Notification(`${baseOf(a.s)} · ${t(a.title)}`, { body: t(a.text), tag: a.id });
    n.onclick = () => { window.focus(); openCoin(a.s); };
  }
}

// ---------- Горячие клавиши ----------
// Назначения меняются в окне «Горячие клавиши» (кнопка ⌨ в шапке). Действуют в «Монетах» и в полном графике из «Сетки».
function onKey(e) {
  if (capturing()) return;
  if (e.target.matches?.('input, select, textarea')) {
    if (e.key === 'Escape') e.target.blur();
    return;
  }
  if (document.querySelector('.modal-back:not(.fc-back)')) return; // открыто другое окно
  const c = fullChart() || (current === 'coins' ? views.coins : null);
  if (!c) return;
  if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
    e.preventDefault();
    return c.next(e.key === 'ArrowDown' ? 1 : -1);
  }
  const a = actionFor(e);
  if (!a || a.startsWith('draw:')) return; // инструменты рисования ловит слой рисунков
  e.preventDefault();
  if (a === 'next') c.next(1);
  else if (a === 'prev') c.next(-1);
  else if (a === 'search') c.focusSearch?.();
  else if (a === 'fav') { if (!needAuth('fav')) toggleFav(c === views.coins ? state.current : c.sym()); }
  else if (/^tf\d$/.test(a)) c.setTf(TFS[+a.slice(2) - 1]);
  else c.toggle(a);
}

// ---------- Тема оформления (рядом с языком) ----------
const THEME_ICO = {
  light: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4.2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M5.3 18.7l1.6-1.6M17.1 6.9l1.6-1.6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  dark: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
  system: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor"/></svg>',
};
function initThemeMenu(btn) {
  const paint = () => { const th = theme(); btn.innerHTML = THEME_ICO[th === 'light' ? 'light' : th === 'system' ? 'system' : 'dark']; };
  paint();
  let pop = null;
  const close = () => { pop?.remove(); pop = null; document.removeEventListener('pointerdown', outside, true); };
  const outside = (e) => { if (pop && !pop.contains(e.target) && !btn.contains(e.target)) close(); };
  btn.addEventListener('click', () => {
    if (pop) return close();
    pop = document.createElement('div');
    pop.className = 'hd-pop';
    pop.innerHTML = Object.entries(THEMES).map(([k, v]) => `<button data-th="${k}" class="${k === theme() ? 'on' : ''}">
      <i style="background:${v.bg}"><b style="background:${v.panel}"></b></i>${v.name}</button>`).join('');
    document.body.append(pop);
    const r = btn.getBoundingClientRect();
    pop.style.top = r.bottom + 6 + 'px';
    pop.style.left = Math.min(innerWidth - pop.offsetWidth - 8, r.left - 40) + 'px';
    pop.addEventListener('click', (e) => { const b = e.target.closest('[data-th]'); if (b) { setTheme(b.dataset.th); paint(); close(); } });
    setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
  });
  window.addEventListener('radar-theme', paint);
}

// ---------- Аккаунт в шапке ----------
const LEVEL_SHORT = { admin: 'админ', paid: 'полный доступ', trial: 'пробный', free: 'бесплатный', off: '' };
function renderUser(u) {
  const box = document.getElementById('user-box');
  if (!u) { box.hidden = true; return; }
  box.hidden = false;
  const lb = box.querySelector('[data-role="lang-box"]');
  lb.innerHTML = langSelect('lang-select small');
  lb.onchange = (e) => setLang(e.target.value);
  document.querySelector('[data-role="admin-tab"]').hidden = u.role !== 'admin';
  // Гость: вместо аккаунта — «Войти» и «Регистрация».
  document.querySelector('[data-role="user-chip"]').hidden = !!u.guest;
  document.querySelector('[data-role="guest-box"]').hidden = !u.guest;
  renderChip();
  // Тема из аккаунта (выбрана на другом устройстве) важнее сохранённой в этом браузере.
  if (u.theme && u.theme !== theme()) setTheme(u.theme, false);
}
/** Кнопка аккаунта в шапке: буква, логин и уровень доступа. Открывает «Кабинет». */
function renderChip() {
  const u = state.user;
  const chip = document.querySelector('[data-role="user-chip"]');
  if (!u || u.guest || !chip) return;
  const b = u.billing || {};
  const lvl = u.role === 'admin' ? 'admin' : b.level || 'off';
  chip.querySelector('.avatar').textContent = u.login.slice(0, 1).toUpperCase();
  chip.querySelector('.chip-name').textContent = u.login;
  const l = chip.querySelector('.chip-lvl');
  l.textContent = LEVEL_SHORT[lvl] || '';
  l.className = 'chip-lvl lvl-' + lvl;
  chip.title = b.until ? `${LEVEL_SHORT[lvl]} — ${planName(b.plan || '')} до ${new Date(b.until).toLocaleDateString()}` : 'Кабинет';
}
document.querySelector('[data-role="user-chip"]').addEventListener('click', () => showView('account'));

// Администратору: аккаунтом пользуются с разных адресов одновременно.
function securityToast(ev) {
  const box = document.getElementById('toasts');
  const el = document.createElement('div');
  el.className = 'toast short';
  el.innerHTML = '<div class="t1"><span>⚠ Подозрительная активность</span></div><div class="t2"></div>';
  el.querySelector('.t2').textContent = `Аккаунт ${ev.login} используется одновременно с разных адресов: ${ev.ips.join(', ')}. Подробности: Админ → Безопасность.`;
  el.addEventListener('click', () => { showView('admin'); views.admin?.open('security'); el.remove(); });
  box.append(el);
  setTimeout(() => el.remove(), 60000);
  beep('listing');
}

// Возврат со страницы Google (привязка), после оплаты или ошибка входа: показать и убрать из адреса.
function urlNotice() {
  const q = new URLSearchParams(location.search);
  if (!q.has('linked') && !q.has('error') && !q.has('paid')) return;
  history.replaceState(null, '', '/' + location.hash);
  if (q.get('error')) setTimeout(() => alert(q.get('error')), 300);
  if (q.has('paid')) {
    const box = document.getElementById('toasts');
    const el = document.createElement('div');
    el.className = 'toast short paid';
    el.innerHTML = q.get('paid') === 'promo'
      ? '<div class="t1"><span>🎟 Промокод активирован</span></div><div class="t2">Полный доступ открыт — все разделы доступны.</div>'
      : '<div class="t1"><span>✅ Оплата получена</span></div><div class="t2">Тариф активен — все разделы открыты. Спасибо!</div>';
    el.addEventListener('click', () => el.remove());
    box.append(el);
    setTimeout(() => el.remove(), 20000);
  }
}

async function main() {
  const root = (name) => document.querySelector(`.view[data-view="${name}"]`);
  await initI18n();
  onThemeSave((name) => { if (!isGuest()) post('/api/account/theme', { theme: name }).catch(() => {}); });
  on('status', renderStatus);
  on('user', renderUser);
  try {
    await connect();
  } catch (e) {
    if (!state.user) return; // не вошли — уже уходим на окно входа
    renderStatus(null);
    document.getElementById('views').innerHTML = `<div class="empty" style="padding:60px">Не удалось связаться с сервером Радара: ${e.message}.<br>Запустите <b>start.bat</b> и обновите страницу.</div>`;
    return;
  }
  initGuest();
  if (state.user.preview) previewBar();
  views.coins = initCoins(root('coins'));
  const sRoot = root('screener');
  const table = new ScreenerTable(sRoot.querySelector('[data-role="table"]'), {
    cols: 'colsFull', sort: 'sortFull', onSelect: openCoin, extraFilter: (m) => m.v24 >= prefs.minVol,
  });
  sRoot.querySelector('[data-role="search"]').addEventListener('input', (e) => { table.search = e.target.value; table.render(); });
  const minVol = sRoot.querySelector('[data-role="minvol"]');
  minVol.value = String(prefs.minVol || 0);
  if (minVol.selectedIndex < 0) minVol.value = '0';
  minVol.addEventListener('change', () => { prefs.minVol = +minVol.value; savePrefs(); table.render(); });
  const favBtn = sRoot.querySelector('[data-role="fav-only"]');
  favBtn.classList.toggle('on', prefs.favOnly);
  favBtn.addEventListener('click', () => { prefs.favOnly = !prefs.favOnly; savePrefs(); favBtn.classList.toggle('on', prefs.favOnly); table.render(); });
  views.screener = { show: () => table.render(true) };
  views.grid = initGrid(root('grid'), openCoin);
  views.formations = initFormations(root('formations'), openCoin);
  views.densities = initDensMap(root('densities'), openCoin);
  views.settings = initSettings(root('settings'));
  views.plans = initPlans(root('plans'));
  views.account = initAccount(root('account'));
  if (isAdmin()) views.admin = initAdmin(root('admin'));
  renderLocks();
  on('billing', setBilling);
  document.addEventListener('click', (e) => { // «Открыть доступ» в закрытых разделах, ссылки на «Кабинет»
    const go = e.target.closest('[data-go-plans]');
    if (go) { e.preventDefault(); showView('plans'); if (go.dataset.goPlans === 'compare') views.plans.compare(); return; }
    const acc = e.target.closest('[data-go-account]');
    if (acc) { e.preventDefault(); showView('account/' + (acc.dataset.goAccount || 'profile')); }
  });
  window.addEventListener('hashchange', () => { const h = location.hash.slice(1); if (h && h.split('/')[0] !== current) showView(h); });

  document.getElementById('tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-view]');
    if (b) showView(b.dataset.view);
  });
  window.addEventListener('keydown', onKey);
  document.querySelector('[data-role="hotkeys-btn"]').addEventListener('click', openHotkeys);
  initThemeMenu(document.querySelector('[data-role="theme-btn"]'));
  initBell(document.querySelector('[data-role="bell"]'), {
    openCoin,
    openSettings: () => { views.settings.open?.('alerts'); showView('settings'); },
  });
  on('alert', toast);
  on('security', securityToast);
  urlNotice();
  if (state.user.passTemp) { // вошёл по паролю, который выдал администратор
    const box = document.getElementById('toasts');
    const el = document.createElement('div');
    el.className = 'toast short';
    el.innerHTML = '<div class="t1"><span>🔑 Временный пароль</span></div><div class="t2">Вы вошли по паролю, который выдал администратор. Задайте свой: Кабинет → Безопасность (нажмите здесь).</div>';
    el.addEventListener('click', () => { showView('account/security'); el.remove(); });
    box.append(el);
  }

  state.current = null;
  if (!state.metrics.has(prefs.symbol)) prefs.symbol = 'BTCUSDT';
  showView(location.hash.slice(1) || prefs.view);
}

main();
