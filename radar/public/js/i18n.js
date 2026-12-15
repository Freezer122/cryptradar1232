// Язык интерфейса. Страница пишется по-русски, а при другом языке весь текст на ней переводится на лету
// по словарю shared/i18n/<язык>.js — и то, что уже есть, и всё, что появляется позже (таблицы, всплывающие окна).
import { LANGS, SOURCE, makeTranslator, pickLang } from '/shared/i18n.js';

const KEY = 'radar.lang';
const CYR = /[А-Яа-яЁё]/;
const ATTRS = ['title', 'placeholder', 'aria-label', 'alt'];
const SKIP = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'INPUT']);

export const lang = (() => {
  const saved = localStorage.getItem(KEY);
  return LANGS[saved] ? saved : pickLang(navigator.languages || [navigator.language]);
})();
export { LANGS };
let tr = (s) => s;

/** Перевести фразу (для того, что рисуется не в HTML: графики, системные окна). */
export const t = (s) => tr(s);
/** Перевести фразу с подстановками: tf('Сделок: {0}', 5). */
export const tf = (key, ...args) => (tr.fmt ? tr.fmt(key, ...args) : key.replace(/\{(\d+)\}/g, (_, n) => args[+n] ?? ''));
/** Локаль для дат и чисел. */
export const locale = () => {
  if (lang === 'ru') return 'ru-RU';
  const nav = (navigator.languages || []).find((l) => l.toLowerCase().startsWith(lang));
  return nav || ({ en: 'en-GB', zh: 'zh-CN' })[lang] || lang;
};

/** Сменить язык: запоминаем в браузере (и в аккаунте — для писем и Telegram) и перерисовываем страницу. */
export async function setLang(code, saveToAccount = true) {
  if (!LANGS[code]) return;
  localStorage.setItem(KEY, code);
  if (saveToAccount) {
    await fetch('/api/account/lang', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ lang: code }) }).catch(() => {});
  }
  location.reload();
}

/** Выпадающий список языков (названия языков не переводятся). */
export function langSelect(cls = 'lang-select') {
  return `<select class="${cls}" data-role="lang" translate="no" title="Язык / Language">
    ${Object.entries(LANGS).map(([c, n]) => `<option value="${c}" ${c === lang ? 'selected' : ''}>🌐 ${n}</option>`).join('')}</select>`;
}

const done = new WeakMap(); // текстовый узел → текст, который мы в него записали (чтобы не переводить повторно)
function trText(node) {
  const v = node.data;
  if (done.get(node) === v || !CYR.test(v)) return;
  const p = node.parentElement;
  if (!p || SKIP.has(p.tagName) || p.closest('[translate="no"]')) return;
  const out = tr(v);
  if (out !== v) node.data = out;
  done.set(node, node.data);
}
function trAttrs(el) {
  if (el.parentElement?.closest('[translate="no"]')) return; // подсказка у самого элемента с translate="no" (например, «скопировать») — переводится

  for (const a of ATTRS) {
    const v = el.getAttribute(a);
    if (v && CYR.test(v)) {
      const out = tr(v);
      if (out !== v) el.setAttribute(a, out);
    }
  }
}
function walk(root) {
  if (root.nodeType === 3) return trText(root);
  if (root.nodeType !== 1 || SKIP.has(root.tagName) && root.tagName !== 'INPUT') return;
  trAttrs(root);
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let n;
  while ((n = w.nextNode())) {
    if (n.nodeType === 3) trText(n);
    else trAttrs(n);
  }
}

/** Загрузить словарь и переводить страницу. Вызывать до первой отрисовки. */
export async function initI18n() {
  document.documentElement.lang = lang;
  if (lang === SOURCE) return;
  try {
    tr = makeTranslator((await import(`/shared/i18n/${lang}.js`)).default);
  } catch (e) {
    console.error('Не удалось загрузить перевод', lang, e);
    return;
  }
  for (const f of ['alert', 'confirm', 'prompt']) {
    const orig = window[f].bind(window);
    window[f] = (msg, ...rest) => orig(typeof msg === 'string' ? tr(msg) : msg, ...rest);
  }
  walk(document.documentElement);
  new MutationObserver((muts) => {
    for (const m of muts) {
      if (m.type === 'characterData') trText(m.target);
      else if (m.type === 'attributes') trAttrs(m.target);
      else for (const n of m.addedNodes) walk(n);
    }
  }).observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
}
