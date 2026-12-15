// Переводы на сервере: письма и сообщения в Telegram — на языке получателя.
import { LANGS, SOURCE, makeTranslator } from '../shared/i18n.js';

const T = { [SOURCE]: (s) => s };
for (const code of Object.keys(LANGS)) {
  if (code === SOURCE) continue;
  try { T[code] = makeTranslator((await import(`../shared/i18n/${code}.js`)).default); } catch (e) { console.error(`Перевод ${code}:`, e.message); }
}

/** Перевести фразу (или текст из нескольких строк) на язык lang. */
export const tr = (lang, text) => (T[lang] || T[SOURCE])(text);
/** Перевести фразу с подстановками: fmt('en', 'Код: {0}', 123). */
export const fmt = (lang, key, ...args) => {
  const t = T[lang];
  return t?.fmt ? t.fmt(key, ...args) : key.replace(/\{(\d+)\}/g, (_, n) => args[+n] ?? '');
};
