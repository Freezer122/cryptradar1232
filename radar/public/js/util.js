// Общие мелочи для карточек настроек и админки: даты, экранирование, браузер по строке UA.
import { locale } from './i18n.js';

export const escHtml = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
export const fmtDate = (t) => (t ? new Date(t).toLocaleString(locale(), { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');
export const METHOD = { password: 'пароль', google: 'Google', telegram: 'Telegram', reset: 'новый пароль по почте',
  'register:password': 'регистрация (почта)', 'register:google': 'регистрация через Google', 'register:telegram': 'регистрация через Telegram' };
export const browserOf = (ua = '') => [/Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : '',
  /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : ''].filter(Boolean).join(', ') || '—';
export const getPath = (o, p) => p.split('.').reduce((a, k) => a?.[k], o);
export const setPath = (o, p, v) => {
  const ks = p.split('.');
  let cur = o;
  for (const k of ks.slice(0, -1)) cur = cur[k] ??= {};
  cur[ks[ks.length - 1]] = v;
};
/** Поля формы внутри el → частичные настройки для POST /api/settings. */
export function collect(el) {
  const patch = {};
  el.querySelectorAll('[data-path]').forEach((f) => {
    const v = f.dataset.str ? f.value.trim() : +f.value * +(f.dataset.scale || 1);
    if (!f.dataset.str && !isFinite(v)) return;
    setPath(patch, f.dataset.path, v);
  });
  el.querySelectorAll('[data-bool]').forEach((f) => setPath(patch, f.dataset.bool, f.checked));
  el.querySelectorAll('[data-sel]').forEach((f) => setPath(patch, f.dataset.sel, f.value));
  const lists = {};
  el.querySelectorAll('[data-list]').forEach((f) => {
    lists[f.dataset.list] ??= [];
    if (f.checked) lists[f.dataset.list].push(f.value);
  });
  for (const [p, v] of Object.entries(lists)) setPath(patch, p, v);
  return patch;
}
