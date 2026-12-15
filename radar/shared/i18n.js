// Перевод интерфейса. Исходный язык — русский: словарь другого языка (shared/i18n/<код>.js) сопоставляет
// русской фразе её перевод. Фраза может содержать подстановки {0}, {1}… — числа, монеты, другие фразы:
//   'Сделок открыто: {0}': 'Open trades: {0}'
// Переводчик работает и на сервере (Telegram, письма), и в браузере (вся страница переводится на лету).
// Чего нет в словаре, остаётся по-русски — так новый язык можно добавлять постепенно.

/** Языки сайта: код → название на самом языке. Новый язык — файл shared/i18n/<код>.js и строка здесь. */
export const LANGS = { ru: 'Русский', en: 'English', zh: '中文' };
export const SOURCE = 'ru';

const CYR = /[А-Яа-яЁё]/;
const norm = (s) => s.replace(/\s+/g, ' ').trim();
const firstTok = (s) => s.slice(0, s.indexOf(' ') >>> 0);
const lastTok = (s) => s.slice(s.lastIndexOf(' ') + 1);

/** Выбор языка по списку предпочтений браузера (navigator.languages / Accept-Language). */
export function pickLang(list) {
  for (const l of list || []) {
    const code = String(l).toLowerCase().split(/[-_;]/)[0].trim();
    if (['ru', 'uk', 'be', 'kk'].includes(code)) return 'ru';
    if (LANGS[code]) return code;
  }
  return 'en';
}

/** Переводчик по словарю: tr(text) → перевод или исходный текст, если перевести не удалось. */
export function makeTranslator(dict = {}) {
  const exact = new Map();
  const byFirst = new Map(), byLast = new Map(), slow = [];
  const add = (m, k, p) => { if (!m.has(k)) m.set(k, []); m.get(k).push(p); };

  for (const [k0, v] of Object.entries(dict)) {
    const k = norm(k0);
    if (!v) continue;
    if (!/\{\d+\}/.test(k)) { exact.set(k, v); continue; }
    const parts = k.split(/\{(\d+)\}/); // текст, номер, текст, номер, …, текст
    const lit = parts.filter((_, i) => i % 2 === 0);
    if (!CYR.test(lit.join(''))) continue; // переводить нечего
    const order = parts.filter((_, i) => i % 2).map(Number);
    const p = { lit, order, out: v, weight: lit.join('').length };
    const pre = parts[0], suf = parts[parts.length - 1];
    if (pre.includes(' ')) add(byFirst, firstTok(pre), p);
    else if (suf.includes(' ')) add(byLast, lastTok(suf), p);
    else slow.push(p);
  }
  // Сначала более «конкретные» шаблоны — с большим количеством постоянного текста.
  for (const m of [byFirst, byLast]) for (const list of m.values()) list.sort((a, b) => b.weight - a.weight);
  slow.sort((a, b) => b.weight - a.weight);

  const cache = new Map();

  // Подставленный кусок: без кириллицы — как есть, иначе переводим (пробелы по краям сохраняем).
  const piece = (c, depth) => {
    if (!CYR.test(c)) return c;
    const t = core(norm(c), depth + 1);
    return t == null ? null : pad(c, t);
  };

  /** Совпадение строки с шаблоном «текст {0} текст {1} …»: перебираем все разбиения, пока каждый кусок переводится. */
  function fit(p, s, depth) {
    const { lit } = p, n = lit.length - 1, head = lit[0], tail = lit[n];
    if (s.length <= head.length + tail.length || !s.startsWith(head) || !s.endsWith(tail)) return null;
    const end = s.length - tail.length, caps = [];
    const step = (pos, i) => {
      if (i === n - 1) { // последний кусок — до конца
        const c = piece(s.slice(pos, end), depth);
        if (c == null || pos >= end) return false;
        caps[i] = c;
        return true;
      }
      const next = lit[i + 1];
      for (let j = s.indexOf(next, pos + 1); j >= 0 && j + next.length < end; j = s.indexOf(next, j + 1)) {
        const c = piece(s.slice(pos, j), depth);
        if (c == null) continue;
        caps[i] = c;
        if (step(j + next.length, i + 1)) return true;
      }
      return false;
    };
    return step(head.length, 0) ? caps : null;
  }

  function pattern(s, depth) {
    const cand = [...(byFirst.get(firstTok(s)) || []), ...(byLast.get(lastTok(s)) || []), ...slow];
    for (const p of cand) {
      const caps = fit(p, s, depth);
      if (caps) return p.out.replace(/\{(\d+)\}/g, (_, n) => caps[p.order.indexOf(+n)] ?? '');
    }
    return null;
  }

  // Перевод нормализованной строки (без лишних пробелов) или null.
  function core(s, depth = 0) {
    if (!CYR.test(s)) return s;
    if (depth > 4) return null;
    const hit = exact.get(s);
    if (hit !== undefined) return hit;
    const was = cache.get(s); // перевод не зависит от глубины; «не переводится» на меньшей глубине — тем более на большей
    if (was && (was.r != null || was.depth <= depth)) return was.r;
    let r = pattern(s, depth);
    // Составные строки: «A · B», несколько предложений подряд.
    if (r == null) r = joined(s, / · /, ' · ', depth);
    if (r == null) r = joined(s, /(?<=[.!?…])\s+(?=[«"(А-ЯЁA-Z0-9🟢🔴✅❌⚠])/, ' ', depth);
    // Текст в обрамлении чисел, значков и т. п.: переводим середину.
    if (r == null) {
      const m = s.match(/^([^А-Яа-яЁё]*?)([А-Яа-яЁё](?:.*[А-Яа-яЁё])?)([^А-Яа-яЁё]*)$/s);
      if (m && (m[1] || m[3])) {
        const mid = core(m[2], depth + 1);
        if (mid != null) r = m[1] + mid + m[3];
        else { // «1д 0/0»: цифры перед словом — часть слова («1д» есть в словаре, «д» — нет)
          const d = m[1].match(/^(.*?)(\d+)$/s);
          const both = d && core(d[2] + m[2], depth + 1);
          if (both != null) r = d[1] + both + m[3];
          else if (m[1] && m[3]) { // «⛔ бан до 22.12 01:02»: значок впереди, а число — часть фразы
            const rest = core(m[2] + m[3], depth + 1);
            if (rest != null) r = m[1] + rest;
          }
        }
      }
    }
    if (cache.size > 20000) cache.clear();
    cache.set(s, { r, depth });
    return r;
  }

  function joined(s, sep, glue, depth) {
    const parts = s.split(sep);
    if (parts.length < 2) return null;
    const out = [];
    for (const p of parts) {
      const t = core(p, depth + 1);
      if (t == null) return null;
      out.push(t);
    }
    // После китайской точки «。» пробел между предложениями не нужен.
    return out.reduce((acc, t) => acc + (glue === ' ' && /[。！？]$/.test(acc) ? '' : glue) + t);
  }

  /** Перевести текст с сохранением пробелов по краям и переводов строк. */
  function tr(text) {
    if (!text || !CYR.test(text) || !exact.size) return text;
    const lines = text.split('\n');
    if (lines.filter((l) => l.trim()).length > 1) {
      // Сначала целиком (перенос строки — просто форматирование в коде), потом построчно (сообщения из нескольких строк).
      const whole = core(norm(text));
      if (whole != null) return pad(text, whole);
      return lines.map((l) => { const t = l.trim() ? core(norm(l)) : null; return t == null ? l : pad(l, t); }).join('\n');
    }
    const r = core(norm(text));
    return r == null ? text : pad(text, r);
  }
  const pad = (orig, t) => (/^\s/.test(orig) ? ' ' : '') + t + (/\s$/.test(orig) ? ' ' : '');

  /** Перевести и подставить значения: t('Сделок: {0}', 5). */
  tr.fmt = (key, ...args) => {
    const k = norm(key);
    const v = exact.get(k) ?? dict[key] ?? key;
    return v.replace(/\{(\d+)\}/g, (_, n) => args[+n] ?? '');
  };
  tr.size = exact.size;
  return tr;
}
