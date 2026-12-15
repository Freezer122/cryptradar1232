// Горячие клавиши: свои назначения хранятся в этом браузере (prefs.hotkeys).
// Клавиша запоминается физическая (e.code), поэтому работает в любой раскладке — русской и английской.
// Сочетание — строка вида «Alt+Shift+KeyB».
import { prefs, savePrefs, emit } from './state.js';
import { t, tf } from './i18n.js';

const BASE = [
  ['next', 'Следующая монета', 'Space'],
  ['prev', 'Предыдущая монета', 'Shift+Space'],
  ['search', 'Поиск монеты', 'Slash'],
  ['tf1', 'Таймфрейм 1м', 'Digit1'], ['tf2', 'Таймфрейм 5м', 'Digit2'], ['tf3', 'Таймфрейм 15м', 'Digit3'],
  ['tf4', 'Таймфрейм 1ч', 'Digit4'], ['tf5', 'Таймфрейм 4ч', 'Digit5'], ['tf6', 'Таймфрейм 1д', 'Digit6'],
  ['levels', 'Уровни', 'KeyL'], ['hl', 'Хаи/лои', 'KeyX'], ['mtf', 'Старший ТФ', 'KeyH'], ['lines', 'Наклонные', 'KeyT'],
  ['dens', 'Плотности', 'KeyD'], ['forms', 'Формации', 'KeyF'],
  ['fav', 'Избранное: добавить или убрать монету', 'KeyS'],
];
let DRAW = []; // инструменты рисования — регистрирует drawings.js
const DEF = () => Object.fromEntries([...BASE, ...DRAW].map(([a, , k]) => [a, k]));
let rev = null; // сочетание → действие

/** drawings.js сообщает свои инструменты: [[tool, название, буква]]. */
export function registerDrawTools(list) {
  DRAW = list.map(([tool, name, hk]) => ['draw:' + tool, name, 'Alt+Key' + hk.toUpperCase()]);
  rev = null;
}

export const keyOf = (action) => (prefs.hotkeys && action in prefs.hotkeys ? prefs.hotkeys[action] : DEF()[action]) || '';

export function comboOf(e) {
  if (['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock'].includes(e.key) || !e.code) return '';
  return (e.ctrlKey || e.metaKey ? 'Ctrl+' : '') + (e.altKey ? 'Alt+' : '') + (e.shiftKey ? 'Shift+' : '') + e.code;
}

/** Какое действие назначено на нажатие (или null). */
export function actionFor(e) {
  if (!rev) {
    rev = new Map();
    for (const a of Object.keys(DEF())) { const k = keyOf(a); if (k) rev.set(k, a); }
  }
  return rev.get(comboOf(e)) || null;
}

const NAMES = { Space: 'Пробел', Slash: '/', Backslash: '\\', Comma: ',', Period: '.', Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']',
  Minus: '-', Equal: '=', Backquote: '`', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Enter: 'Enter', Tab: 'Tab', Escape: 'Esc' };
/** Сочетание для человека: «Alt+KeyB» → «Alt + B». */
export function keyLabel(combo) {
  if (!combo) return '—';
  return combo.split('+').map((p) => {
    if (p.startsWith('Key')) return p.slice(3);
    if (p.startsWith('Digit')) return p.slice(5);
    if (p.startsWith('Numpad')) return 'Num ' + p.slice(6);
    return NAMES[p] ? t(NAMES[p]) : p;
  }).join(' + ');
}

function setKey(action, combo) {
  const h = { ...(prefs.hotkeys || {}) };
  if (combo) for (const a of Object.keys(DEF())) if (a !== action && keyOf(a) === combo) h[a] = ''; // клавиша была занята — освобождаем
  h[action] = combo;
  prefs.hotkeys = h;
  rev = null;
  savePrefs();
  emit('hotkeys');
}

// ---------- Окно «Горячие клавиши» ----------
let modal = null;
export const capturing = () => !!modal?.querySelector('.hk-key.wait');

export function openHotkeys() {
  if (modal) return;
  modal = document.createElement('div');
  modal.className = 'modal-back';
  const row = ([a, name]) => `<div class="hk-row"><span>${name}</span><button class="hk-key ${keyOf(a) !== DEF()[a] ? 'custom' : ''}" data-a="${a}">${keyLabel(keyOf(a))}</button></div>`;
  const render = () => {
    modal.innerHTML = `<div class="modal hk-modal" role="dialog">
      <div class="modal-head"><b>Горячие клавиши</b><button class="icon-btn" data-close title="Закрыть">✕</button></div>
      <p class="muted">Нажмите на клавишу справа от действия, затем — новую клавишу или сочетание (с Shift, Alt, Ctrl).
        Esc — отмена, Backspace — убрать назначение. Если клавиша уже занята, с прежнего действия она снимается.
        Работают в разделе «Монеты» и в полном графике из «Сетки».</p>
      <div class="hk-cols">
        <section><h4>Монеты и график</h4>${BASE.map(row).join('')}
          <h4>Всегда</h4>
          <div class="hk-row"><span>Следующая / предыдущая монета</span><span class="hk-fixed">↓ / ↑</span></div>
          <div class="hk-row"><span>Отменить / вернуть рисунок</span><span class="hk-fixed">Ctrl + Z / Ctrl + Y</span></div>
          <div class="hk-row"><span>Удалить выделенный рисунок</span><span class="hk-fixed">Del</span></div>
          <div class="hk-row"><span>Отменить инструмент, закрыть окно</span><span class="hk-fixed">Esc</span></div>
          <div class="hk-row"><span>Алерт на цене под курсором</span><span class="hk-fixed">Shift + клик</span></div></section>
        <section><h4>Рисование</h4>${DRAW.map(row).join('')}</section>
      </div>
      <div class="modal-foot"><button class="btn ghost small" data-reset>Сбросить все по умолчанию</button><button class="btn small" data-close>Готово</button></div>
    </div>`;
  };
  render();
  document.body.append(modal);
  const close = () => { modal?.remove(); modal = null; window.removeEventListener('keydown', onKey, true); };
  const onKey = (e) => {
    const wait = modal?.querySelector('.hk-key.wait');
    if (!wait) { if (e.key === 'Escape') { e.preventDefault(); close(); } return; }
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') { render(); return; }
    if (e.key === 'Backspace' || e.key === 'Delete') { setKey(wait.dataset.a, ''); render(); return; }
    const c = comboOf(e);
    if (!c) return; // нажат только модификатор — ждём основную клавишу
    setKey(wait.dataset.a, c);
    render();
  };
  window.addEventListener('keydown', onKey, true);
  modal.addEventListener('click', (e) => {
    if (e.target === modal || e.target.closest('[data-close]')) return close();
    if (e.target.closest('[data-reset]')) { prefs.hotkeys = {}; rev = null; savePrefs(); emit('hotkeys'); return render(); }
    const k = e.target.closest('.hk-key');
    if (k) {
      modal.querySelectorAll('.hk-key.wait').forEach((x) => { x.classList.remove('wait'); x.textContent = keyLabel(keyOf(x.dataset.a)); });
      k.classList.add('wait');
      k.textContent = t('Нажмите клавишу…');
    }
  });
}

/** Подсказка к кнопке: « (Alt + B)» или пусто. */
export const hint = (action) => (keyOf(action) ? tf(' ({0})', keyLabel(keyOf(action))) : '');
