// Вид «Тариф»: период, способ оплаты (монета и сеть), промокод, счёт с точной суммой,
// сравнение «Бесплатно / Полный доступ» и ответы на частые вопросы. История оплат — в «Кабинете».
import { state, get, post, on, hidden } from './state.js';
import { escHtml, fmtDate } from './util.js';
import { locale } from './i18n.js';

// Разделы, которые можно закрыть без тарифа (что именно закрыто — решает администратор).
export const FEATURE_NAMES = {
  signals: 'Сигналы: сделки, статистика, проверка на истории',
  densities: 'Плотности: карта и крупные заявки на графике',
  grid: 'Сетка графиков',
  alerts: 'Оповещения рынка: всплески, резкие движения, листинги',
  telegram: 'Уведомления в Telegram',
};
const STATUS = { paid: ['оплачен', 'up'], manual: ['выдан администратором', 'up'], promo: ['по промокоду', 'up'], review: ['на проверке', 'warn'],
  rejected: ['отклонён', 'down'], revoked: ['отменён администратором', 'down'], open: ['ждёт оплаты', 'blue'], expired: ['не оплачен', 'muted'] };
export const PLAN_NAMES = { m1: 'Месяц', m3: '3 месяца', m6: 'Полгода', m12: 'Год' };
const PERIOD = { m1: '1 месяц', m3: '3 месяца', m6: '6 месяцев', m12: '12 месяцев' };
export const planName = (id) => PLAN_NAMES[id] || (id === 'custom' ? 'Свой срок' : id === 'promo' ? 'Промокод' : escHtml(id || '—'));
export const statusLabel = (s) => STATUS[s] || [s, ''];
/** Ссылка на транзакцию в обозревателе её сети (адрес ссылки даёт сервер). */
export const txLink = (txid, url) => {
  if (!txid) return '—';
  const h = String(txid).replace(/:\w+$/, '');
  const short = `${escHtml(h.slice(0, 8))}…${escHtml(h.slice(-6))}`;
  return url ? `<a href="${escHtml(url)}" target="_blank" rel="noopener" translate="no" title="${escHtml(h)}">${short}</a>` : `<span translate="no" title="${escHtml(h)}">${short}</span>`;
};
/** Сумма платежа: «89.37 USDT» или «$71.20». */
export const payAmount = (p) => (p.amount && p.coin && p.coin !== 'USD' ? `${p.amount} ${p.coin}` : p.usd ? `$${p.usd}` : '—');

/** «осталось 5 дн.» / «3 ч» / «12 мин» */
export function left(until) {
  const ms = until - Date.now();
  if (ms <= 0) return '0 мин';
  if (ms >= 86400e3) return `${Math.floor(ms / 86400e3)} дн.`;
  if (ms >= 3600e3) return `${Math.floor(ms / 3600e3)} ч`;
  return `${Math.max(1, Math.floor(ms / 60e3))} мин`;
}
const clock = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
const day = (t) => new Date(t).toLocaleDateString(locale(), { day: 'numeric', month: 'short', year: 'numeric' });
export const money = (x) => (Math.round(x * 100) / 100).toFixed(2).replace(/\.00$/, '');
const CHECK = '<svg viewBox="0 0 16 16" class="ico-check" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const DASH = '<span class="cmp-no">—</span>';
const COINS = ['USDT', 'USDC', 'BTC', 'ETH', 'SOL', 'TON', 'TRX', 'LTC'];

// Сравнение «Бесплатно / Полный доступ»: [название, раздел (null — открыто всегда)]; второй список — «все возможности».
const GROUPS = [
  ['Графики и скринер', [
    ['Монеты: графики, уровни, свои рисунки', null],
    ['Скринер: все монеты, колонки и подсветка', null],
    ['Алерты на цену на сайте', null],
  ], [
    ['Уровни поддержки и сопротивления на всех таймфреймах', null],
    ['Наклонные линии, свои рисунки и заметки на графике', null],
    ['Стакан монеты в реальном времени', null],
    ['Объём, NATR, всплески, фандинг и корреляция в скринере', null],
    ['Избранное, поиск и горячие клавиши', null],
  ]],
  ['Инструменты трейдера', [
    ['Сетка графиков', 'grid'],
    ['Плотности: карта и крупные заявки на графике', 'densities'],
    ['Оповещения рынка: всплески, резкие движения, листинги', 'alerts'],
    ['Уведомления в Telegram', 'telegram'],
    ['Сигналы: сделки, статистика, проверка на истории', 'signals'],
  ], [
    ['Сетка: все монеты, свои рабочие пространства и фильтры', 'grid'],
    ['Время разъедания плотностей и сколько заявка стоит', 'densities'],
    ['Уведомления в свой канал или группу Telegram', 'telegram'],
    ['Звук и уведомления Windows, когда вкладка свёрнута', 'alerts'],
  ]],
];

export function initPlans(root) {
  const box = root.querySelector('[data-role="plans"]');
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem('radar.pay') || '{}'); } catch {}
  const sel = { plan: saved.plan || null, coin: saved.coin || 'USDT', method: saved.method || null, promoInput: '' };
  let d = null, promo = null, promoErr = '', timer = null, refresh = null, visible = false, more = false, busy = false;
  const $ = (r) => box.querySelector(`[data-role="${r}"]`);
  const remember = () => localStorage.setItem('radar.pay', JSON.stringify({ plan: sel.plan, coin: sel.coin, method: sel.method }));

  async function load() {
    try { d = await get('/api/billing'); } catch (err) { box.innerHTML = `<p class="down">Ошибка: ${escHtml(err.message)}</p>`; return; }
    fix();
    render();
  }

  /** Выбор периода и способа оплаты — из того, что сейчас доступно. */
  function fix() {
    if (!d.plans.some((p) => p.id === sel.plan)) sel.plan = (d.plans.find((p) => p.id === 'm3') || d.plans[0])?.id || null;
    if (sel.method === 'balance' && !(d.balance > 0)) sel.method = null;
    if (sel.method !== 'balance') {
      const coins = coinList();
      if (!coins.includes(sel.coin)) sel.coin = coins[0] || 'USDT';
      if (!d.methods.some((m) => m.id === sel.method && m.coin === sel.coin)) sel.method = d.methods.find((m) => m.coin === sel.coin)?.id || null;
    }
  }
  const coinList = () => COINS.filter((c) => d.methods.some((m) => m.coin === c));
  const plan = () => d.plans.find((p) => p.id === sel.plan);

  /** Расчёт заказа: цена, скидка за период, промокод, итог. */
  function order() {
    const p = plan();
    if (!p) return null;
    const promoOk = !!promo && promo.kind !== 'days' && (!promo.plans || promo.plans.includes(p.id));
    const promoOff = promoOk ? Math.min(p.price, promo.kind === 'percent' ? Math.round(p.price * promo.value) / 100 : promo.value) : 0;
    const total = Math.max(0, Math.round((p.price - promoOff) * 100) / 100);
    const a = d.access;
    const start = a.level === 'paid' && a.until > Date.now() ? a.until : Date.now();
    return { p, promoOk, promoOff, total, perMonth: Math.round((total / p.months) * 100) / 100, start, end: start + p.days * 86400e3, periodOff: Math.max(0, p.full - p.price) };
  }

  function banner(a) {
    const name = planName(a.plan);
    if (a.level === 'admin') return '<div class="plan-status ok">Вы администратор — у вас полный доступ. Ниже — как эту страницу видят пользователи.</div>';
    if (a.level === 'off') return '<div class="plan-status ok">Тарифы выключены — всё открыто бесплатно.</div>';
    if (a.level === 'guest') return '<div class="plan-status free">Вы не вошли в аккаунт. Тарифы можно посмотреть, а оформить — после входа. <a href="#" data-auth="register">Зарегистрироваться</a> · <a href="#" data-auth="login">Войти</a></div>';
    if (a.level === 'paid') return `<div class="plan-status ok">✓ Полный доступ («${name}») до ${fmtDate(a.until)} — осталось ${left(a.until)}</div>`;
    if (a.level === 'trial') return `<div class="plan-status trial">🎁 Пробный доступ: всё открыто до ${fmtDate(a.until)} — осталось ${left(a.until)}</div>`;
    const why = a.expired ? `Тариф закончился ${fmtDate(a.expired)}.` : a.trialEnded ? `Пробный доступ закончился ${fmtDate(a.trialEnded)}.` : '';
    return `<div class="plan-status free">${why} Сейчас бесплатный доступ: часть разделов закрыта.</div>`;
  }

  function render() {
    const a = d.access;
    const o = order();
    const best = d.plans.reduce((m, p) => (p.save > (m?.save ?? 0) ? p : m), null);
    const minMonth = d.plans.length ? Math.min(...d.plans.map((p) => p.perMonth)) : 0;
    const rowsOf = (rows) => rows.filter(([, f]) => f !== 'signals' || !hidden('signals'));
    box.innerHTML = `
      <section class="pr-hero">
        <div class="pr-kicker">Тариф</div>
        <h1>Полный доступ к Радару</h1>
        <p class="pr-lead">Все разделы без ограничений: сетка графиков, карта плотностей, оповещения рынка и уведомления в Telegram.</p>
        ${banner(a)}
      </section>
      ${!d.enabled || !o ? '' : `
      ${d.ready ? '' : `<p class="warn pr-note">Оплата пока не настроена: администратор ещё не указал кошелёк.${d.contact ? ` Напишите: <b translate="no">${escHtml(d.contact)}</b>` : ''}</p>`}
      <div class="pr-periods" role="tablist">${d.plans.map((p) => `<button data-period="${p.id}" class="${p.id === sel.plan ? 'on' : ''}" role="tab">
        <span>${p.name}</span>${p.save ? `<small class="plan-save">−${p.save}%</small>` : ''}</button>`).join('')}</div>
      <div class="pr-main">
        <div class="pr-card pr-plan">
          <div class="pf-top"><span class="pf-badge">Полный доступ</span>${best && o.p.id === best.id ? '<span class="pf-best">Выгоднее всего</span>' : ''}</div>
          <div class="pf-price"><span class="pf-big">$${money(o.p.perMonth)}</span><span class="pf-per">/ месяц</span>${o.p.save ? ` <s class="muted">$${money(o.p.full / o.p.months)}</s>` : ''}</div>
          <div class="pf-total">$${money(o.p.price)} за ${PERIOD[o.p.id]}${o.p.save ? ` <span class="plan-save">выгода $${money(o.periodOff)}</span>` : ''}</div>
          <ul class="lock-list">${rowsOf(GROUPS.flatMap((g) => g[1])).map(([n]) => `<li>${CHECK}<span>${n}</span></li>`).join('')}
            <li>${CHECK}<span>Новые функции — без доплаты</span></li></ul>
          ${d.trialDays > 0 ? `<p class="muted small">Новый аккаунт получает пробный доступ ко всему на ${d.trialDays} дн.</p>` : ''}
        </div>
        <div class="pr-card pr-order" data-role="order">${d.invoice ? invoiceHtml(d.invoice) : orderHtml(o)}</div>
      </div>`}

      <section class="pr-compare" id="compare" data-role="compare">
        <h2>Сравнение тарифов</h2>
        <div class="cmp-wrap"><table class="cmp"><thead><tr><th></th><th><span>Бесплатно</span><b>$0</b></th>
          <th class="cmp-full"><span>Полный доступ</span><b>от $${money(minMonth)}<small> / мес</small></b></th></tr></thead>
        ${GROUPS.map(([title, rows, extra]) => `<tbody><tr class="cmp-group"><td colspan="3">${title}</td></tr>
          ${[...rowsOf(rows).map((r) => [r, false]), ...rowsOf(extra).map((r) => [r, true])].map(([[n, f], isMore]) => `<tr class="${isMore ? 'cmp-more' : ''}" ${isMore && !more ? 'hidden' : ''}>
            <td>${n}</td><td>${!f || !d.lockedFree.includes(f) ? CHECK : f === 'grid' && !isMore ? '<span class="cmp-part">первые 10 монет</span>' : DASH}</td><td class="cmp-full">${CHECK}</td></tr>`).join('')}</tbody>`).join('')}
        </table></div>
        <button class="btn ghost" data-act="more">${more ? 'Свернуть' : 'Показать все возможности'}</button>
      </section>

      <section class="pr-faq">
        <h2>Частые вопросы</h2>
        <details><summary>Как оплатить?</summary><p>Выберите период и способ оплаты, нажмите «Перейти к оплате» и переведите точную сумму на указанный адрес. Тариф включится сам, как только сеть подтвердит перевод — обычно за 1–3 минуты (Bitcoin и Litecoin — до часа).</p></details>
        <details><summary>Какие монеты и сети принимаются?</summary><p>${d.methods.length ? coinList().map((c) => `<b translate="no">${c}</b>: ${d.methods.filter((m) => m.coin === c).map((m) => escHtml(m.net)).join(', ')}`).join('<br>') : 'Оплата пока не настроена.'}</p></details>
        <details><summary>Я отправил другую сумму или ошибся сетью</summary><p>Вставьте хэш транзакции (TxID) в счёте — радар найдёт перевод, а если сумма другая, его проверит администратор. Перевод в сети, которой нет в списке, радар не увидит — напишите администратору.</p></details>
        <details><summary>Можно ли продлить заранее?</summary><p>Да: новые дни добавятся к оставшимся, ничего не потеряется.</p></details>
        <details><summary>Есть ли автопродление?</summary><p>Нет. Радар не списывает деньги сам — каждый период вы оплачиваете вручную. За 3 дня и за день до конца придёт напоминание.</p></details>
        <details><summary>Что даёт промокод?</summary><p>Скидку на тариф или бесплатные дни. Введите его в блоке «Ваш заказ» и нажмите «Применить».</p></details>
        ${d.ref ? `<details><summary>Партнёрская программа</summary><p>Приглашайте друзей по своей ссылке и получайте ${d.ref.pct}% с каждой их оплаты. Ссылка и баланс — в «Кабинете» → «Партнёрская программа». Балансом можно оплатить свой тариф.</p></details>` : ''}
      </section>
      ${d.contact ? `<p class="muted">Вопросы по оплате: <b translate="no">${escHtml(d.contact)}</b></p>` : ''}
      <p class="muted small">История оплат — в «Кабинете» → «Подписка». Не является инвестиционной рекомендацией: радар показывает данные рынка, решения о сделках вы принимаете сами.</p>`;
    tickTimer();
  }

  function orderHtml(o) {
    const p = o.p;
    const coins = coinList();
    const nets = d.methods.filter((m) => m.coin === sel.coin);
    const m = d.methods.find((x) => x.id === sel.method);
    const useBal = sel.method === 'balance';
    const days = promo?.kind === 'days';
    const lowBal = useBal && d.balance < o.total;
    const startsLater = o.start > Date.now() + 60e3;
    const cant = o.total > 0 && !useBal && (!d.ready || !m);
    return `<h3>Ваш заказ</h3>
      <div class="ord-row"><span>Тариф</span><b>Полный доступ</b></div>
      <div class="ord-row"><span>Период</span><b>${PERIOD[p.id]} · ${p.days} дн.</b></div>
      <div class="ord-timeline"><div class="tl-bar"><i></i></div>
        <div class="tl-dates"><span>${startsLater ? `с ${day(o.start)}` : 'сегодня'}</span><span>до ${day(o.end)}</span></div></div>
      ${startsLater ? '<p class="muted small">Новые дни добавятся после текущего тарифа.</p>' : ''}
      ${o.periodOff ? `<div class="ord-row"><span>Цена без скидки</span><span><s>$${money(p.full)}</s></span></div>
        <div class="ord-row up"><span>Скидка за период −${p.save}%</span><span>−$${money(o.periodOff)}</span></div>` : ''}
      <div class="ord-promo">
        ${promo ? `<div class="promo-chip"><b translate="no">${escHtml(promo.code)}</b>
            <span>${promo.kind === 'days' ? `+${promo.value} дн. бесплатно` : promo.kind === 'percent' ? `−${promo.value}%` : `−$${money(promo.value)}`}</span>
            <button class="icon-btn" data-act="promo-clear" title="Убрать промокод">✕</button></div>
          ${promo.plans && !o.promoOk && !days ? `<p class="warn small">Промокод действует только на: ${promo.plans.map(planName).join(', ')}.</p>` : ''}`
        : `<div class="form-row"><input data-role="promo" placeholder="Промокод" value="${escHtml(sel.promoInput)}" spellcheck="false" autocomplete="off" translate="no">
            <button class="btn ghost" data-act="promo-apply">Применить</button></div>
          ${promoErr ? `<p class="down small">${escHtml(promoErr)}</p>` : ''}`}
      </div>
      ${o.promoOff ? `<div class="ord-row up"><span>Промокод</span><span>−$${money(o.promoOff)}</span></div>` : ''}
      ${days ? `<div class="ord-days"><p>Промокод даёт <b>${promo.value} дн.</b> полного доступа бесплатно — без оплаты.</p>
          <button class="btn big block" data-act="redeem">Активировать промокод</button></div>` : `
      <div class="ord-total"><span>Итого</span><b>$${money(o.total)}</b></div>
      ${p.months > 1 && o.total > 0 ? `<div class="ord-per">= $${money(o.perMonth)} в месяц</div>` : ''}
      ${o.total > 0 ? `<div class="field">Способ оплаты</div>
      <div class="chips" data-role="coins">${coins.map((c) => `<button class="chip ${!useBal && c === sel.coin ? 'on' : ''}" data-coin="${c}" translate="no">${c}</button>`).join('')}
        ${d.balance > 0 ? `<button class="chip ${useBal ? 'on' : ''}" data-coin="balance">С баланса · $${money(d.balance)}</button>` : ''}</div>
      ${!useBal && nets.length > 1 ? `<div class="field">Сеть</div><div class="chips small" data-role="nets">${nets.map((n) => `<button class="chip ${n.id === sel.method ? 'on' : ''}" data-method="${n.id}" translate="no">${escHtml(n.net)}</button>`).join('')}</div>` : ''}
      ${!useBal && m ? `<p class="muted small">${m.stable ? `${m.coin} в сети ${escHtml(m.net)}: 1 ${m.coin} = $1.` : `Сумма в ${m.coin} считается по курсу на момент выставления счёта.`}${m.slow ? ` Сеть ${escHtml(m.net)} подтверждает перевод дольше — до часа.` : ''}</p>` : ''}
      ${useBal ? '<p class="muted small">Оплата с партнёрского баланса — сразу, без перевода.</p>' : ''}
      ${lowBal ? `<p class="warn small">На партнёрском балансе $${money(d.balance)} — не хватает $${money(o.total - d.balance)}. Выберите другой период или способ.</p>` : ''}` : ''}
      <button class="btn big block" data-act="pay" ${cant || lowBal || busy ? 'disabled' : ''}>${o.total <= 0 ? 'Активировать бесплатно' : useBal ? `Оплатить с баланса · $${money(o.total)}` : `Перейти к оплате · $${money(o.total)}`}</button>
      ${d.access.level === 'paid' ? '<p class="muted small">Оплата продлит тариф: новые дни добавятся к оставшимся.</p>' : ''}`}`;
  }

  function invoiceHtml(inv) {
    const name = PERIOD[inv.plan] || inv.name;
    if (inv.status === 'review') {
      return `<h3>🧾 Платёж на проверке</h3>
        <p>Пришло <b translate="no">${inv.paid} ${inv.coin}</b>, а счёт был на <b translate="no">${inv.amount} ${inv.coin}</b>, поэтому платёж проверит администратор. Полный доступ включится, как только он подтвердит.</p>
        <p class="muted">Транзакция: ${txLink(inv.txid, inv.txUrl)}${d.contact ? ` · Вопросы: <b translate="no">${escHtml(d.contact)}</b>` : ''}</p>`;
    }
    return `<h3>Счёт: полный доступ на ${name}</h3>
      <div class="inv-sum"><span class="muted">К оплате</span>
        <div class="inv-amt"><code class="copy big" translate="no" title="Нажмите, чтобы скопировать">${escHtml(inv.amount)}</code> <b translate="no">${inv.coin}</b></div>
        <span class="muted">≈ $${money(inv.usd)}${inv.promo ? ` · промокод <b translate="no">${escHtml(inv.promo)}</b>` : ''}</span></div>
      <ol class="pay-steps">
        <li><b>Отправьте ${inv.coin} в сети ${escHtml(inv.net)}.</b> Другие сети и монеты не подходят — такой перевод потеряется.</li>
        <li>На адрес <code class="copy addr" translate="no" title="Нажмите, чтобы скопировать">${escHtml(inv.address)}</code></li>
        <li>Ровно <code class="copy" translate="no" title="Нажмите, чтобы скопировать">${escHtml(inv.amount)}</code> ${inv.coin} — по точной сумме радар узнаёт ваш платёж.
          Платите с биржи — комиссию биржи добавьте сверху: на адрес должна прийти ровно эта сумма.</li>
      </ol>
      ${inv.stable ? '' : `<p class="muted small">Сумма рассчитана по курсу ${inv.coin} $${money(inv.rate)} на момент выставления счёта.</p>`}
      <div class="pay-wait"><span class="spin"></span> <span>${inv.slow ? `Ждём платёж. Сеть ${escHtml(inv.net)} подтверждает перевод 10–60 минут — тариф включится после подтверждения.` : 'Ждём платёж — обычно тариф включается через 1–3 минуты после отправки.'}</span></div>
      <p class="muted small">Осталось времени на оплату: <b data-role="inv-left">${clock(inv.expires - Date.now())}</b>. Если оплатили позже — платёж с этой суммой всё равно засчитается в течение 7 дней.</p>
      <div class="row-btns"><button class="btn ghost" data-act="check">Проверить сейчас</button><button class="btn ghost" data-act="cancel">Отменить счёт</button>
        <span class="muted" data-role="inv-msg"></span></div>
      <details class="claim"><summary>Отправили другую сумму?</summary>
        <p class="muted">Вставьте хэш транзакции (TxID) из кошелька или биржи. Точная сумма — тариф включится сразу; другая — платёж проверит администратор.</p>
        <div class="form-row"><input data-role="txid" placeholder="Хэш транзакции или ссылка на обозреватель" spellcheck="false"><button class="btn" data-act="claim">Отправить</button></div>
      </details>`;
  }

  function tickTimer() {
    clearInterval(timer);
    clearInterval(refresh);
    if (!visible || d?.invoice?.status !== 'open') return;
    timer = setInterval(() => {
      const el = $('inv-left');
      const ms = d.invoice.expires - Date.now();
      if (el) el.textContent = clock(ms);
      if (ms <= 0) load();
    }, 1000);
    refresh = setInterval(load, 20000); // на случай, если поток событий прервался
  }

  box.addEventListener('input', (e) => { if (e.target.dataset.role === 'promo') sel.promoInput = e.target.value; });
  box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.dataset.role === 'promo') box.querySelector('[data-act="promo-apply"]')?.click(); });

  box.addEventListener('click', async (e) => {
    const copy = e.target.closest('code.copy');
    if (copy) { navigator.clipboard?.writeText(copy.textContent.trim()).then(() => { copy.classList.add('copied'); setTimeout(() => copy.classList.remove('copied'), 1200); }); return; }
    const per = e.target.closest('[data-period]');
    if (per) { sel.plan = per.dataset.period; remember(); return render(); }
    const coin = e.target.closest('[data-coin]');
    if (coin) {
      if (coin.dataset.coin === 'balance') sel.method = 'balance';
      else { sel.coin = coin.dataset.coin; sel.method = d.methods.find((m) => m.coin === sel.coin)?.id || null; }
      remember();
      return render();
    }
    const net = e.target.closest('[data-method]');
    if (net) { sel.method = net.dataset.method; remember(); return render(); }
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    const msg = (t) => { const m = $('inv-msg'); if (m) m.textContent = t; };
    try {
      if (act === 'more') { more = !more; return render(); }
      if (act === 'promo-apply') {
        const code = (sel.promoInput || '').trim();
        if (!code) return $('promo')?.focus();
        try { promo = await post('/api/billing/promo', { code }); promoErr = ''; } catch (err) { promo = null; promoErr = err.auth ? '' : err.message; }
        return render();
      }
      if (act === 'promo-clear') { promo = null; promoErr = ''; sel.promoInput = ''; return render(); }
      if (act === 'redeem') { d = await post('/api/billing/redeem', { code: promo.code }); afterPay(); return; }
      if (act === 'pay') {
        const o = order();
        busy = true;
        render();
        try { d = await post('/api/billing/invoice', { plan: sel.plan, method: sel.method, promo: o.promoOk ? promo.code : '' }); } finally { busy = false; }
        if (afterPay()) return;
        render();
        $('order')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
      if (act === 'check') {
        msg('Проверяю…');
        d = await post('/api/billing/check', {});
        if (!afterPay()) { render(); msg(d.invoice?.status === 'open' ? 'Пока не пришло — проверим ещё.' : ''); }
        return;
      }
      if (act === 'cancel') {
        if (!confirm('Отменить счёт? Если вы уже отправили деньги, не отменяйте — дождитесь зачисления.')) return;
        d = await post('/api/billing/cancel', {});
        return render();
      }
      if (act === 'claim') {
        const txid = $('txid').value.trim();
        if (!txid) return $('txid').focus();
        d = await post('/api/billing/claim', { txid });
        if (!afterPay()) { render(); if (d.claim === 'review') alert('Платёж отправлен на проверку администратору. Тариф включится, когда он подтвердит.'); }
      }
    } catch (err) {
      if (act === 'check') msg('Ошибка: ' + err.message);
      else if (!err.auth) { alert(err.message); if (d) render(); } // гостю уже показано окно входа
    }
  });

  // Оплата прошла — перезагружаем страницу: откроются закрытые разделы.
  function afterPay() {
    const was = state.user?.billing?.level;
    if (d.done) { location.href = `/?paid=${d.done === 'balance' ? '1' : 'promo'}#plans`; return true; }
    if ((d.access.level === 'paid' && was !== 'paid') || d.claim === 'paid') { location.href = '/?paid=1#plans'; return true; }
    return false;
  }

  on('billing', () => { if (visible) load(); });

  return {
    show() { visible = true; load(); },
    hide() { visible = false; clearInterval(timer); clearInterval(refresh); },
    /** Прокрутить к сравнению тарифов. */
    async compare() { if (!d) await load(); setTimeout(() => $('compare')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50); },
  };
}
