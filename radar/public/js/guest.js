// Гость (не вошёл в аккаунт): сайт можно смотреть целиком — разделы, графики, сетку, фильтры, тарифы.
// Всё, что сохраняет или меняет (рисунки, алерты, избранное, свои подборки, настройки, оплата), — после входа:
// нажатие на такую кнопку открывает окно «Войдите или зарегистрируйтесь».
import { state, on } from './state.js';
import { t } from './i18n.js';

export const isGuest = () => !!state.user?.guest;

const LOCK = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

// Что сказать человеку — по тому, что он нажал.
const REASONS = {
  default: ['Войдите, чтобы продолжить', 'Смотреть радар можно без аккаунта. Рисовать на графиках, ставить алерты, сохранять избранное и свои подборки — после входа. Регистрация бесплатная.'],
  fav: ['Избранное с цветными метками', 'Отмечайте монеты цветом и собирайте из них подборки в «Сетке» и в списке монет. Нужен аккаунт — регистрация бесплатная.'],
  draw: ['Рисование на графике', 'Линии, уровни, Фибоначчи, позиции и заметки сохраняются в вашем аккаунте и видны на всех таймфреймах и в «Сетке».'],
  alert: ['Алерт на цене', 'Наведите курсор на цену, нажмите «🔔+» — и радар сообщит, когда цена до неё дойдёт: на сайте, звуком или в Telegram.'],
  full: ['Полный график', 'Большой график монеты с рисованием, уровнями, хаями и лоями и алертами на цене — после входа в аккаунт.'],
  workspace: ['Свои рабочие пространства', 'Собирайте подборки монет со своими фильтрами: объём, изменение цены, волатильность, сделки, формации.'],
  bell: ['Уведомления', 'Лента оповещений и ваши алерты на цену появятся после входа в аккаунт.'],
  settings: ['Настройки', 'Звук, уведомления Windows, колонки и подсветка скринера сохраняются в аккаунте — войдите, чтобы настроить радар под себя.'],
  access: ['Полный доступ', 'Зарегистрируйтесь (это бесплатно и займёт минуту) — после этого можно выбрать тариф и оплатить его на странице «Тариф».'],
};

let back = null;
function close() { back?.remove(); back = null; document.removeEventListener('keydown', onEsc, true); }
function onEsc(e) { if (e.key === 'Escape') { e.stopPropagation(); close(); } }

/** Окно «Войдите или зарегистрируйтесь». */
export function authPrompt(reason = 'default') {
  close();
  const [title, text] = REASONS[reason] || REASONS.default;
  back = document.createElement('div');
  back.className = 'modal-back auth-back';
  back.innerHTML = `<div class="modal auth-modal" role="dialog" aria-modal="true">
    <button class="icon-btn auth-x" data-close title="Закрыть">✕</button>
    <div class="auth-ico">${LOCK}</div>
    <h3>${t(title)}</h3>
    <p>${t(text)}</p>
    <div class="auth-btns"><button class="btn big" data-auth="register">Зарегистрироваться</button><button class="btn ghost big" data-auth="login">Войти</button></div>
    <button class="link-btn muted" data-close>Не сейчас</button>
  </div>`;
  back.addEventListener('click', (e) => { if (e.target === back || e.target.closest('[data-close]')) close(); });
  document.body.append(back);
  document.addEventListener('keydown', onEsc, true);
  back.querySelector('[data-auth="register"]').focus();
}

/** Гость → показать окно входа и вернуть true (действие не выполнять). */
export function needAuth(reason) {
  if (!isGuest()) return false;
  authPrompt(reason);
  return true;
}

/** На страницу входа (mode: login | register); после входа радар вернёт в тот же раздел. */
export function goLogin(mode = 'login') {
  location.href = '/login' + (mode === 'register' ? '?mode=register' : '') + location.hash;
}

// Что гостю можно нажимать: переключать разделы, тему и язык, смотреть графики, фильтровать и сортировать.
const OPEN = [
  '#tabs', '.brand', '[data-role="theme-btn"]', '.hd-pop', '[data-role="lang-box"]', '[data-role="hotkeys-btn"]', '.hk-modal',
  '.auth-modal', '[data-auth]', '[data-go-plans="compare"]', '.lock-note',
  // Монеты и Скринер: поиск, сортировка, таймфреймы и слои графика, вкладки боковой панели
  '[data-role="search"]', '[data-role="fav-only"]', '[data-role="minvol"]', '[data-role="tfs"]', '[data-role="toggles"]', '.lvl-help',
  '[data-role="side-tabs"]', 'th',
  // Сетка: рабочие пространства, поиск, таймфреймы, размер, компактный режим, обновить
  '.grid-tools', '.gc-tfs', '[data-open]',
  // Тариф: выбрать период и способ оплаты можно, оформить — после входа (сервер ответит «нужно войти»)
  '.view[data-view="plans"]',
].join(',');
// А это — только после входа, даже внутри открытых мест.
const CLOSED = [
  ['td.fav, [data-fav], .fav-pop', 'fav'], ['[data-full]', 'full'], ['.alert-plus', 'alert'], ['.draw-tools, .draw-panel, .draw-fly', 'draw'],
  ['[data-role="ws-add"], .ws-act', 'workspace'], ['[data-role="bell"]', 'bell'], ['[data-go-plans]:not([data-go-plans="compare"])', 'access'],
];
const CLICKABLE = 'button, a[href], input, select, textarea, label, summary, [role="button"], td.fav, .ws-tab';

function guard(e) {
  if (!isGuest()) return;
  const el = e.target.closest?.(CLICKABLE);
  if (!el) return; // график, строки таблиц, пустые места — можно
  const closed = CLOSED.find(([sel]) => el.closest(sel));
  if (!closed && el.closest(OPEN)) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  authPrompt(closed?.[1] || 'default');
}

/** Включить защиту кнопок для гостя (вызывается один раз при загрузке). */
export function initGuest() {
  document.addEventListener('click', (e) => {
    const a = e.target.closest?.('[data-auth]');
    if (a) { e.preventDefault(); goLogin(a.dataset.auth); }
  });
  if (!isGuest()) return;
  document.addEventListener('click', guard, true);
  on('need-auth', (reason) => authPrompt(reason || 'default'));
}
