// Простое хранилище JSON-файлов в папке data/ (атомарная запись через временный файл).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// RADAR_DATA — другая папка данных (например, для проверки на копии, не трогая настоящую базу).
export const DATA_DIR = process.env.RADAR_DATA ? path.resolve(process.env.RADAR_DATA) : path.join(ROOT, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

export function load(name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(path.join(DATA_DIR, name), 'utf8'));
  } catch {
    return fallback;
  }
}

export function save(name, data) {
  const file = path.join(DATA_DIR, name);
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}

/** Отложенная запись: не чаще раза в `ms`. */
export function debouncedSaver(name, getData, ms = 15000) {
  let timer = null;
  const flush = () => {
    timer = null;
    try { save(name, getData()); } catch (e) { console.error('Ошибка записи', name, e.message); }
  };
  return {
    schedule() { if (!timer) timer = setTimeout(flush, ms); },
    flush() { if (timer) clearTimeout(timer); flush(); },
  };
}

/** Глубокое слияние настроек с значениями по умолчанию. */
export function deepMerge(base, over) {
  if (Array.isArray(base) || typeof base !== 'object' || base === null) return over === undefined ? base : over;
  const out = { ...base };
  for (const k of Object.keys(over || {})) {
    out[k] = k in base && typeof base[k] === 'object' && base[k] !== null && !Array.isArray(base[k])
      ? deepMerge(base[k], over[k])
      : over[k];
  }
  return out;
}
