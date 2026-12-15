// Закрытый раздел: что в нём есть, сколько стоит доступ и как он выглядит (картинка на демонстрационных данных).
// Гостю (не вошёл) — то же самое плюс «Уже есть аккаунт? Войти»; разделам, которым нужен аккаунт, — страница входа.
import { state, get } from './state.js';
import { fmtDate } from './util.js';
import { t, tf } from './i18n.js';

const CHECK = '<svg viewBox="0 0 16 16" class="ico-check" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const LOCK = '<svg viewBox="0 0 24 24" class="ico-lock" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
const USER = '<svg viewBox="0 0 24 24" class="ico-lock" aria-hidden="true"><circle cx="12" cy="8.5" r="3.8" fill="none" stroke="currentColor" stroke-width="2"/><path d="M4.5 20c1.3-3.6 4.2-5.5 7.5-5.5s6.2 1.9 7.5 5.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
export const FREE_GRID = 10; // сколько монет «Сетки» видно без тарифа

const isGuest = () => !!state.user?.guest;

// Что рассказать о разделе.
const INFO = {
  grid: {
    title: 'Сетка графиков',
    text: 'Графики всех монет биржи на одной прокручиваемой странице — со своими подборками, фильтрами и избранным.',
    bullets: ['Рабочие пространства: фильтры по объёму, изменению цены, волатильности, сделкам, формациям', 'От 2×2 до 6×5 графиков на экране, свой таймфрейм у каждой монеты', 'Полный график в один клик — рисование, уровни, алерт на цене'],
    demo: demoGrid,
  },
  densities: {
    title: 'Крупные заявки всего рынка на одной карте',
    text: 'Где стоят большие покупатели и продавцы, насколько они близко к цене и как быстро их съедают — по всем ликвидным монетам сразу.',
    bullets: ['Заявки от 100K$ рядом с ценой: фильтры по размеру и расстоянию до цены', 'Сколько заявка уже стоит и за сколько её разъедят при текущем темпе', 'Плотности прямо на графике и в панели монеты'],
    demo: demoDens,
  },
  signals: {
    title: 'Сигналы',
    text: 'Сделки по уровням и формациям: вход, стоп и тейки, статистика и проверка стратегии на истории.',
    bullets: ['Пробой, ретест, ложный пробой и слом структуры', 'Стоп и тейки отслеживаются в реальном времени', 'Статистика по типам сигналов и таймфреймам'],
    demo: demoGrid,
  },
  alerts: {
    title: 'Оповещения о том, что важно',
    text: 'Радар следит за всеми монетами и сообщает о нужном движении: на сайте, звуком, уведомлением Windows или в Telegram.',
    bullets: ['Всплески объёма и резкие движения за 5 минут', 'Новые листинги на Binance Futures', 'Алерты на цене и на ваших линиях прямо с графика'],
    demo: demoAlerts,
  },
};

// Цена «от $X в месяц» — из тарифов (один раз за сессию).
let pricePromise = null;
function minPerMonth() {
  pricePromise ??= get('/api/billing').then((d) => {
    const p = d.plans.reduce((m, x) => (x.perMonth < (m?.perMonth ?? Infinity) ? x : m), null);
    return p ? { perMonth: p.perMonth, trialDays: d.trialDays } : null;
  }).catch(() => { pricePromise = null; return null; });
  return pricePromise;
}
export function fillPrice(el) {
  minPerMonth().then((p) => {
    el.querySelectorAll('[data-role="lock-price"]').forEach((x) => { x.textContent = p ? tf('от ${0} в месяц', p.perMonth) : ''; x.hidden = !p; });
  });
}

/** Почему закрыто: пробный доступ закончился, тариф истёк или его не было. */
function reason() {
  const b = state.user?.billing || {};
  if (b.expired) return tf('Ваш тариф закончился {0} — продлите его, чтобы вернуть доступ.', fmtDate(b.expired));
  if (b.trialEnded) return tf('Пробный доступ закончился {0}.', fmtDate(b.trialEnded));
  return '';
}
const loginLine = () => (isGuest() ? '<p class="muted lock-why">Уже есть аккаунт? <a href="#" data-auth="login">Войти</a> · Нет аккаунта? <a href="#" data-auth="register">Зарегистрироваться</a></p>' : '');
const gridNote = () => `<p class="lock-note">${t('«Сетка» открыта бесплатно: первые 10 монет любой подборки.')} <a href="#grid">${t('Открыть сетку')}</a></p>`;

/** Страница вместо закрытого раздела. */
export function lockPage(feature) {
  const i = INFO[feature] || INFO.grid;
  const why = reason();
  const el = document.createElement('div');
  el.className = 'paywall';
  el.innerHTML = `<div class="lock-page">
    <div class="lock-text">
      <div class="lock-kicker">${LOCK}<span>Раздел полного доступа</span></div>
      <h2>${i.title}</h2>
      <p class="lock-lead">${i.text}</p>
      <ul class="lock-list">${i.bullets.map((b) => `<li>${CHECK}<span>${b}</span></li>`).join('')}</ul>
      <div class="lock-price">${LOCK}<span>Входит в Полный доступ</span><b data-role="lock-price" hidden></b></div>
      <div class="lock-btns"><button class="btn big" data-go-plans>Открыть доступ</button><button class="btn ghost big" data-go-plans="compare">Сравнить тарифы →</button></div>
      ${why ? `<p class="muted lock-why">${why}</p>` : ''}${loginLine()}
    </div>
    <figure class="lock-demo">${i.demo()}<figcaption>Пример на демонстрационных данных</figcaption></figure>
  </div>${gridNote()}`;
  fillPrice(el);
  return el;
}

// Разделы, которым нужен аккаунт (гостю).
const AUTH_INFO = {
  screener: {
    title: 'Скринер всего рынка',
    text: 'Все монеты Binance Futures в одной таблице: объём, изменение цены, волатильность, сделки, фандинг и расстояние до уровней. Сортировка в один клик и подсветка того, что важно вам.',
    bullets: ['Больше 500 монет, данные обновляются в реальном времени', 'Свои колонки и правила подсветки: NATR, объём, изменение за 5 минут', 'Фильтр по объёму и избранному, переход к графику в один клик'],
    demo: demoScreener,
  },
  settings: {
    title: 'Радар под себя',
    text: 'Звук и уведомления, колонки и подсветка скринера, Telegram и тема оформления — всё хранится в вашем аккаунте и работает на любом устройстве.',
    bullets: ['Звук и уведомления Windows, когда вкладка свёрнута', 'Свои колонки скринера и правила подсветки', 'Уведомления в Telegram — в личку или в свой канал'],
    demo: demoSettings,
  },
};
/** Страница «нужен аккаунт» вместо раздела (для гостя). */
export function authPage(kind) {
  const i = AUTH_INFO[kind] || AUTH_INFO.settings;
  const el = document.createElement('div');
  el.className = 'paywall';
  el.innerHTML = `<div class="lock-page">
    <div class="lock-text">
      <div class="lock-kicker">${USER}<span>Нужен аккаунт</span></div>
      <h2>${i.title}</h2>
      <p class="lock-lead">${i.text}</p>
      <ul class="lock-list">${i.bullets.map((b) => `<li>${CHECK}<span>${b}</span></li>`).join('')}</ul>
      <div class="lock-btns"><button class="btn big" data-auth="register">Зарегистрироваться</button><button class="btn ghost big" data-auth="login">Войти</button></div>
      <p class="muted lock-why">Регистрация бесплатная. Смотреть монеты, скринер и сетку можно и без неё.</p>
    </div>
    <figure class="lock-demo">${i.demo()}<figcaption>Пример на демонстрационных данных</figcaption></figure>
  </div>`;
  return el;
}

/** Последняя ячейка «Сетки» без тарифа: что откроется с полным доступом. */
export function gridUpsell(total) {
  const el = document.createElement('div');
  el.className = 'gcell g-upsell';
  el.innerHTML = `<div class="gu-head">${LOCK}<span>Все монеты</span></div>
    <div class="gu-body">
      <h3>${tf('Все {0} монет, а не только первые 10', total)}</h3>
      <p>Без тарифа сетка показывает первые 10 монет подборки. С полным доступом — весь список, любые фильтры и сортировки, свои рабочие пространства.</p>
    </div>
    <div class="gu-foot">
      <div class="lock-price">${LOCK}<span>Входит в Полный доступ</span><b data-role="lock-price" hidden></b></div>
      <div class="lock-btns"><button class="btn" data-go-plans>Открыть доступ</button><button class="btn ghost" data-go-plans="compare">Сравнить тарифы →</button></div>
      ${isGuest() ? '<p class="muted">Уже есть аккаунт? <a href="#" data-auth="login">Войти</a></p>' : ''}
    </div>`;
  fillPrice(el);
  return el;
}

/** Небольшая карточка «закрыто» для боковой панели и вкладок внутри разделов. */
export function lockCard(feature) {
  const i = INFO[feature] || INFO.grid;
  const html = `<div class="lock-card">${LOCK}<b>${i.title}</b><p>${i.text}</p>
    <button class="btn small" data-go-plans>Открыть доступ</button><span class="muted" data-role="lock-price" hidden></span></div>`;
  setTimeout(() => document.querySelectorAll('.lock-card').forEach((x) => fillPrice(x)), 0);
  return html;
}

// ---------- Демонстрационные картинки (выдуманные данные, не рынок) ----------
function series(seed, n = 40) {
  let x = seed * 9301 + 49297, v = 50;
  const out = [];
  for (let i = 0; i < n; i++) { x = (x * 9301 + 49297) % 233280; v += (x / 233280 - 0.48) * 9; v = Math.max(8, Math.min(92, v)); out.push(v); }
  return out;
}
function demoGrid() {
  const names = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE', 'FFF'];
  const cells = names.map((n, k) => {
    const x0 = (k % 3) * 160 + 8, y0 = Math.floor(k / 3) * 120 + 8;
    const s = series(k + 3);
    const pts = s.map((v, i) => `${x0 + 6 + i * 3.6},${y0 + 108 - v}`).join(' ');
    const up = s[s.length - 1] >= s[0];
    const lvl = y0 + 108 - (s.reduce((a, b) => Math.max(a, b)) - 4);
    return `<rect x="${x0}" y="${y0}" width="152" height="112" rx="8" class="d-cell"/>
      <text x="${x0 + 10}" y="${y0 + 18}" class="d-label">${n}</text>
      <line x1="${x0 + 6}" x2="${x0 + 146}" y1="${lvl}" y2="${lvl}" class="d-level"/>
      <polyline points="${pts}" class="${up ? 'd-up' : 'd-down'}"/>`;
  }).join('');
  return `<svg viewBox="0 0 488 256" class="demo-svg" role="img" aria-label="Сетка графиков">${cells}</svg>`;
}
// Стакан с крупной заявкой: продажи сверху, покупки снизу, длина полоски — объём.
function demoDens() {
  const asks = [['1.2634', 64], ['1.2627', 118], ['1.2619', 41], ['1.2612', 172], ['1.2605', 88], ['1.2598', 52]];
  const bids = [['1.2584', 77], ['1.2577', 133], ['1.2570', 3860, true], ['1.2563', 96], ['1.2556', 58]];
  const max = 420;
  const row = ([p, v, big], side) => `<div class="dm-row ${side}${big ? ' big' : ''}"><span class="num">${p}</span>
    <i style="width:${Math.min(100, (v / max) * 100).toFixed(0)}%"></i><b class="num">${v >= 1000 ? (v / 1000).toFixed(2) + 'M' : v + 'K'}</b>
    ${big ? `<em>${t('Плотность')} · ${t('разъедание ~7 мин')}</em>` : ''}</div>`;
  return `<div class="demo-box dm-book" role="img" aria-label="Стакан с плотностью">
    <div class="dm-head"><span>Цена</span><span>Объём, $</span></div>
    ${asks.map((r) => row(r, 'ask')).join('')}
    <div class="dm-mid"><b class="num">1.2591</b><small>последняя цена</small></div>
    ${bids.map((r) => row(r, 'bid')).join('')}
  </div>`;
}
// Лента оповещений: что, по какой монете и когда.
function demoAlerts() {
  const rows = [
    ['up', '⚡', 'AAA', 'Всплеск объёма', '×5.4 к среднему за 5 минут', '12:41'],
    ['up', '↗', 'BBB', 'Резкое движение', '+3.8% за 5 минут', '12:37'],
    ['warn', '🔔', 'CCC', 'Цена дошла до вашего алерта', '0.4185', '12:30'],
    ['blue', '―', 'DDD', 'Пересечение вашего уровня', '2.315 (1ч)', '12:22'],
    ['new', '✦', 'EEE', 'Новый листинг', 'появилась на Binance Futures', '12:05'],
  ];
  return `<div class="demo-box da-list" role="img" aria-label="Лента оповещений">${rows.map(([c, ico, s, title, text, time]) => `
    <div class="da-item"><span class="da-ico ${c}">${ico}</span><div class="da-txt"><b>${s}</b><span>${t(title)}</span><small>${t(text)}</small></div><time>${time}</time></div>`).join('')}</div>`;
}
// Скринер: таблица монет с подсветкой.
function demoScreener() {
  const rows = [
    ['AAA', '412.6M', '+8.42%', '3.1%', '1.25M', 'y'], ['BBB', '188.0M', '−4.17%', '2.4%', '640K', 'o'], ['CCC', '96.3M', '+1.05%', '0.9%', '210K', ''],
    ['DDD', '74.9M', '+12.60%', '4.8%', '905K', 'y'], ['EEE', '51.2M', '−0.62%', '0.7%', '133K', ''], ['FFF', '38.7M', '+2.31%', '1.6%', '98K', ''],
  ];
  const num = (v) => `<td class="num ${v.startsWith('+') ? 'up' : v.startsWith('−') ? 'down' : ''}">${v}</td>`;
  return `<div class="demo-box dsc" role="img" aria-label="Скринер"><table>
    <thead><tr><th>${t('Монета')}</th><th>${t('Объём 24ч')}</th><th>${t('Изм. 24ч')}</th><th>NATR</th><th>${t('Сделки')}</th></tr></thead>
    <tbody>${rows.map(([s, vol, ch, natr, tr, hl]) => `<tr><td><b>${s}</b></td><td class="num">${vol}</td>${num(ch)}<td class="num${hl ? ' hl-' + hl : ''}">${natr}</td><td class="num">${tr}</td></tr>`).join('')}</tbody>
  </table></div>`;
}
// Настройки: переключатели.
function demoSettings() {
  const rows = [['Звук при оповещении', true], ['Уведомления Windows', true], ['Уведомления в Telegram', true], ['Подсветка: NATR > 2%', true], ['Показывать TradFi', false]];
  return `<div class="demo-box ds-list" role="img" aria-label="Настройки">${rows.map(([n, on]) => `
    <div class="ds-row"><span>${t(n)}</span><i class="ds-sw ${on ? 'on' : ''}"><b></b></i></div>`).join('')}
    <div class="ds-row"><span>${t('Тема')}</span><span class="ds-pill">${t('Тёмная')}</span></div></div>`;
}
