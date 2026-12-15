// Меню цветной метки избранного: клик по ★ / закладке → выбрать цвет или убрать из избранного.
import { FAV_COLORS, favColor, setFav, baseOf } from './state.js';
import { needAuth } from './guest.js';

let pop = null;
const close = () => { pop?.remove(); pop = null; document.removeEventListener('pointerdown', outside, true); };
const outside = (e) => { if (pop && !pop.contains(e.target)) close(); };

/** Значок-закладка (SVG) цвета метки; пустой контур — монета не в избранном. */
export function bookmarkIcon(sym) {
  const c = favColor(sym);
  return `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 3.5h11v17l-5.5-4-5.5 4z" fill="${c ? FAV_COLORS[c].c : 'none'}" stroke="${c ? FAV_COLORS[c].c : 'currentColor'}" stroke-width="1.8" stroke-linejoin="round"/></svg>`;
}

export function favMenu(anchor, sym) {
  close();
  if (needAuth('fav')) return; // избранное — в аккаунте
  const cur = favColor(sym);
  pop = document.createElement('div');
  pop.className = 'fav-pop';
  pop.innerHTML = `<div class="fp-title">${baseOf(sym)} — избранное</div><div class="fp-colors">${Object.entries(FAV_COLORS).map(([k, v]) =>
    `<button data-c="${k}" class="${k === cur ? 'on' : ''}" title="${v.name}" style="--c:${v.c}"></button>`).join('')}</div>
    ${cur ? '<button class="fp-del" data-c="">Убрать из избранного</button>' : ''}`;
  document.body.append(pop);
  const r = anchor.getBoundingClientRect();
  const w = pop.offsetWidth, h = pop.offsetHeight;
  pop.style.left = Math.max(6, Math.min(innerWidth - w - 6, r.left + r.width / 2 - w / 2)) + 'px';
  pop.style.top = (r.bottom + h + 8 > innerHeight ? r.top - h - 6 : r.bottom + 6) + 'px';
  pop.addEventListener('click', (e) => {
    const b = e.target.closest('[data-c]');
    if (!b) return;
    setFav(sym, b.dataset.c || null);
    close();
  });
  setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
}
