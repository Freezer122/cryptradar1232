// Сбор всех русских текстов интерфейса из исходников — для перевода сайта на другие языки.
//   node tools/i18n-extract.mjs            — список фраз (tools/i18n-keys.txt)
//   node tools/i18n-extract.mjs en         — каких фраз не хватает в shared/i18n/en.js (и лишние)
// Фраза — это текст, как он виден на странице: HTML-теги убраны, пробелы схлопнуты,
// подстановки ${…} и склейки через + заменены на {0}, {1}… Перевод ищется по такой фразе (см. shared/i18n.js).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CYR = /[А-Яа-яЁё]/;
const DIRS = ['public', 'public/js', 'shared', 'server'];
const SKIP = new Set(['server/db.js', 'server/store.js']); // только служебные сообщения в консоль
const ATTRS = ['title', 'placeholder', 'aria-label', 'alt'];
const PH = '\u0001'; // место подстановки
const NL = '\u0002'; // перевод строки \n внутри строки — отдельные фразы

const ENT = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', laquo: '«', raquo: '»', mdash: '—', ndash: '–', hellip: '…', times: '×', larr: '←', rarr: '→' };
const decode = (s) => s.replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e) => (e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENT[e.toLowerCase()] ?? m));

/** Значение строки (с метками подстановок) → фразы. */
function phrases(value, out) {
  const parts = [];
  const looksHtml = /<\/?[a-z][^>]*>/i.test(value);
  if (looksHtml) {
    let last = 0;
    for (const m of value.matchAll(/<[^>]*>/g)) {
      parts.push(value.slice(last, m.index));
      for (const a of ATTRS) {
        const am = m[0].match(new RegExp(`\\s${a}="([^"]*)"`));
        if (am) parts.push(am[1]);
      }
      last = m.index + m[0].length;
    }
    parts.push(value.slice(last));
  } else {
    // Кусок тега, собранного из нескольких строк: ' title="…"'
    const attrs = [...value.matchAll(new RegExp(`(?:^|\\s)(?:${ATTRS.join('|')})="([^"]*)"`, 'g'))];
    if (attrs.length) for (const am of attrs) parts.push(am[1]);
    else parts.push(value);
  }
  for (const p of parts) {
    for (let seg of p.split(NL)) {
      seg = decode(seg).replace(/\s+/g, ' ').trim();
      if (!CYR.test(seg)) continue;
      let n = 0;
      seg = seg.replace(new RegExp(PH, 'g'), () => `{${n++}}`);
      out.add(seg);
    }
  }
}

// ---------- Разбор JS: строки, шаблоны `${}`, комментарии, регулярные выражения ----------
const ESC = { n: NL, t: ' ', r: '', b: '', f: '', v: '', 0: '' };
function readEscape(src, i) { // src[i] === '\\'
  const c = src[i + 1];
  if (c === 'u') {
    if (src[i + 2] === '{') { const j = src.indexOf('}', i); return [String.fromCodePoint(parseInt(src.slice(i + 3, j), 16)), j + 1]; }
    return [String.fromCharCode(parseInt(src.slice(i + 2, i + 6), 16)), i + 6];
  }
  if (c === 'x') return [String.fromCharCode(parseInt(src.slice(i + 2, i + 4), 16)), i + 4];
  if (c === '\n') return ['', i + 2];
  return [ESC[c] ?? c, i + 2];
}

function scanJs(src, out) {
  let i = 0, prev = ''; // prev — последний значимый символ/слово (для отличия / деления от регулярки)
  const n = src.length;
  const sigBefore = (k) => { let j = k - 1; while (j >= 0 && /\s/.test(src[j])) j--; return j >= 0 ? src[j] : ''; };
  const plusAfter = (k) => { let j = k; while (j < n && /\s/.test(src[j])) j++; return src[j] === '+' && src[j + 1] !== '+' && src[j + 1] !== '='; };
  // Строки в console.*() и в строках с пометкой «i18n-skip» (например, клавиши) не переводятся.
  const lineHasConsole = (k) => {
    const e = src.indexOf('\n', k);
    const line = src.slice(src.lastIndexOf('\n', k) + 1, e < 0 ? src.length : e);
    return /console\.\w+\(|i18n-skip/.test(line);
  };

  function readTemplate(start) { // src[start] === '`'; → [value, end]
    let j = start + 1, val = '';
    while (j < n && src[j] !== '`') {
      if (src[j] === '\\') { const [c, k] = readEscape(src, j); val += c; j = k; continue; }
      if (src[j] === '$' && src[j + 1] === '{') {
        const end = scanCode(j + 2, '}');
        val += PH;
        j = end + 1;
        continue;
      }
      val += src[j] === '\n' ? ' ' : src[j];
      j++;
    }
    return [val, j + 1];
  }

  // Разбирает код с позиции k до закрывающего символа close на том же уровне вложенности; возвращает позицию close.
  function scanCode(k, close) {
    let depth = 0;
    while (k < n) {
      const c = src[k];
      if (c === '/' && src[k + 1] === '/') { k = src.indexOf('\n', k); if (k < 0) return n; continue; }
      if (c === '/' && src[k + 1] === '*') { k = src.indexOf('*/', k) + 2; if (k < 2) return n; continue; }
      if (c === '"' || c === "'") {
        let j = k + 1, val = '';
        while (j < n && src[j] !== c) {
          if (src[j] === '\\') { const [ch, e] = readEscape(src, j); val += ch; j = e; continue; }
          val += src[j++];
        }
        if (CYR.test(val) && !lineHasConsole(k)) {
          const before = sigBefore(k) === '+' && src[k - 1] !== '+' ? PH + ' ' : '';
          const after = plusAfter(j + 1) ? ' ' + PH : '';
          phrases(before + val + after, out);
        }
        k = j + 1; prev = 'str'; continue;
      }
      if (c === '`') {
        const [val, e] = readTemplate(k);
        if (CYR.test(val) && !lineHasConsole(k)) phrases(val, out);
        k = e; prev = 'str'; continue;
      }
      if (c === '/') {
        const p = prev;
        const isRegex = p === '' || /[(,=:[!&|?{};+\-*%<>~^]/.test(p) || /^(return|typeof|case|of|in)$/.test(p);
        if (isRegex) {
          let j = k + 1, cls = false;
          while (j < n) {
            if (src[j] === '\\') { j += 2; continue; }
            if (src[j] === '[') cls = true; else if (src[j] === ']') cls = false;
            else if (src[j] === '/' && !cls) break;
            else if (src[j] === '\n') break;
            j++;
          }
          k = j + 1; while (/[a-z]/i.test(src[k])) k++;
          prev = 're'; continue;
        }
      }
      if (c === '{' || c === '(' || c === '[') depth++;
      else if (c === '}' || c === ')' || c === ']') {
        if (depth === 0 && c === close) return k;
        depth--;
      }
      if (/[A-Za-z_$0-9]/.test(c)) {
        let j = k; while (j < n && /[A-Za-z_$0-9]/.test(src[j])) j++;
        prev = src.slice(k, j); k = j; continue;
      }
      if (!/\s/.test(c)) prev = c;
      k++;
    }
    return n;
  }
  scanCode(0, null);
}

function scanHtml(src, out) {
  const body = src.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<!--[\s\S]*?-->/g, '');
  phrases(body.replace(/\n/g, ' '), out);
  const title = src.match(/<title>([^<]*)<\/title>/);
  if (title) phrases(title[1], out);
}

export function extract() {
  const out = new Set();
  for (const d of DIRS) {
    for (const f of fs.readdirSync(path.join(ROOT, d))) {
      const rel = `${d}/${f}`;
      if (SKIP.has(rel)) continue;
      const file = path.join(ROOT, d, f);
      if (!fs.statSync(file).isFile()) continue;
      const src = fs.readFileSync(file, 'utf8');
      if (f.endsWith('.js')) scanJs(src, out);
      else if (f.endsWith('.html')) scanHtml(src, out);
    }
  }
  return [...out];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const keys = extract();
  const lang = process.argv[2];
  if (!lang) {
    fs.writeFileSync(path.join(ROOT, 'tools/i18n-keys.txt'), keys.join('\n') + '\n');
    console.log(`Фраз: ${keys.length} → tools/i18n-keys.txt`);
  } else {
    const dict = (await import(pathToFileURL(path.join(ROOT, `shared/i18n/${lang}.js`)).href)).default;
    const missing = keys.filter((k) => !(k in dict));
    const extra = Object.keys(dict).filter((k) => !keys.includes(k));
    console.log(`${lang}: переведено ${keys.length - missing.length} из ${keys.length}`);
    if (missing.length) console.log('\nНет перевода:\n' + missing.map((k) => '  ' + k).join('\n'));
    if (extra.length) console.log('\nВ словаре, но в коде уже нет (можно удалить):\n' + extra.map((k) => '  ' + k).join('\n'));
  }
}
