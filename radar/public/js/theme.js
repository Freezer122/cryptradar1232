// Темы оформления: выбор хранится в этом браузере (localStorage) и в аккаунте — на другом устройстве тема та же.
import { t } from './i18n.js';

export const THEMES = {
  dark: { name: 'Тёмная', bg: '#0a0d13', panel: '#0f131b', text: '#d5dbe5' },
  dim: { name: 'Сумерки', bg: '#161b24', panel: '#1b212c', text: '#dfe4ec' },
  black: { name: 'Чёрная (OLED)', bg: '#000000', panel: '#050608', text: '#d5dbe5' },
  light: { name: 'Светлая', bg: '#eef1f5', panel: '#ffffff', text: '#1a2130' },
  system: { name: 'Как в системе', bg: 'linear-gradient(135deg,#0a0d13 50%,#eef1f5 50%)', panel: 'linear-gradient(135deg,#0f131b 50%,#ffffff 50%)', text: '#7d889b' },
};
const KEY = 'radar.theme';
const media = matchMedia('(prefers-color-scheme: light)');
let onSave = null;

/** Выбранная тема (dark, dim, black, light, system). */
export const theme = () => (THEMES[localStorage.getItem(KEY)] ? localStorage.getItem(KEY) : 'dark');
/** Тема, которая сейчас на экране (system → dark или light). */
export const shown = () => document.documentElement.dataset.theme || 'dark';
export const isLight = () => shown() === 'light';

function apply() {
  const p = theme();
  const real = p === 'system' ? (media.matches ? 'light' : 'dark') : p;
  if (document.documentElement.dataset.theme === real) return;
  document.documentElement.dataset.theme = real;
  window.dispatchEvent(new Event('radar-theme')); // графики и холсты перекрашиваются
}
media.addEventListener?.('change', () => { if (theme() === 'system') apply(); });

/** Сменить тему; save — сохранить и в аккаунт (функция задаётся из app.js). */
export function setTheme(name, save = true) {
  if (!THEMES[name]) return;
  localStorage.setItem(KEY, name);
  apply();
  if (save) onSave?.(name);
  document.querySelectorAll('select[data-theme-select]').forEach((s) => { s.value = name; });
  document.querySelectorAll('.theme-card').forEach((c) => c.classList.toggle('on', c.dataset.themePick === name));
}
export function onThemeSave(fn) { onSave = fn; }
/** Подписка графиков на смену темы; возвращает отписку. */
export function onTheme(fn) { window.addEventListener('radar-theme', fn); return () => window.removeEventListener('radar-theme', fn); }

/** Цвет из переменной CSS текущей темы. */
export function cssVar(name, fallback = '') {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

/** Выпадающий список тем (шапка). */
export function themeSelect(cls = 'theme-select') {
  return `<select class="${cls}" data-theme-select title="${t('Тема оформления')}">${Object.entries(THEMES)
    .map(([k, v]) => `<option value="${k}" ${k === theme() ? 'selected' : ''}>${t(v.name)}</option>`).join('')}</select>`;
}

/** Карточки с образцами тем (Настройки → Интерфейс). */
export function themeCards() {
  const cur = theme();
  return `<div class="theme-grid">${Object.entries(THEMES).map(([k, v]) => `<button class="theme-card ${k === cur ? 'on' : ''}" data-theme-pick="${k}">
    <span class="pv" style="background:${v.bg}"><i style="background:${v.panel}"></i><span>
      <b style="height:14px;background:#22c38e"></b><b style="height:22px;background:#f0506e"></b><b style="height:10px;background:#22c38e"></b><b style="height:18px;background:#22c38e"></b>
      <b style="height:4px;width:28px;margin-left:auto;align-self:center;background:${v.text};opacity:.6"></b></span></span>
    ${v.name}</button>`).join('')}</div>`;
}

apply();
