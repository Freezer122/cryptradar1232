// «Админ» → «Тарифы»: доход и подписчики, платежи на проверке, неопознанные поступления, цены, пробный доступ,
// способы оплаты, вкладка «Сигналы», партнёрская программа, ручная выдача тарифа.
// «Админ» → «Промокоды» и «Партнёры» — тоже здесь. Кошельки для оплаты — во вкладке «Ключи и интеграции».
import { get, post } from './state.js';
import { escHtml, fmtDate, getPath, collect } from './util.js';
import { FEATURE_NAMES, PLAN_NAMES, planName, statusLabel, txLink, left, payAmount, money } from './plans.js';

const PAY_FILTERS = [['all', 'Все'], ['paid', 'Оплачены'], ['review', 'На проверке'], ['manual', 'Выданы вручную'], ['promo', 'По промокоду'], ['open', 'Счета'], ['rejected', 'Отклонены']];
const PLAN_OPTS = (sel = 'm1') => Object.entries(PLAN_NAMES).map(([id, n]) => `<option value="${id}" ${id === sel ? 'selected' : ''}>${n}</option>`).join('');
export const LEVELS = { paid: ['тариф', 'up'], trial: ['пробный', 'blue'], free: ['бесплатный', 'muted'], admin: ['админ', 'muted'], off: ['—', 'muted'] };
const SIGNALS = [['admin', 'Только администраторам (вкладка скрыта у всех остальных)'], ['plan', 'По тарифу (как остальные закрытые разделы)'], ['all', 'Всем, включая бесплатный доступ']];
const PROMO_KINDS = { percent: 'Скидка, %', amount: 'Скидка, $', days: 'Бесплатные дни' };
const coinNet = (x) => `${escHtml(x.coin || '')}${x.net ? ` <span class="muted">· ${escHtml(x.net)}</span>` : ''}`;

/** Короткая отметка тарифа для строки пользователя. */
export function levelCell(b) {
  if (!b) return '—';
  const [l, c] = LEVELS[b.level] || [b.level, ''];
  return `<span class="${c}">${l}</span>${b.until ? `<div class="sub">до ${fmtDate(b.until)}</div>` : ''}`;
}

/** Раздел «Тариф» в карточке пользователя. */
export function userSection(u, pays) {
  const b = u.billing || {};
  const [l, c] = LEVELS[b.level] || [b.level, ''];
  return `<section class="u-billing"><h4>Тариф</h4>
    <dl class="u-dl"><dt>Сейчас</dt><dd><b class="${c}">${l}</b>${b.until ? ` до ${fmtDate(b.until)} (осталось ${left(b.until)})` : ''}</dd>
      <dt>Последний тариф</dt><dd>${b.plan ? planName(b.plan) : '—'}${b.paidUntil ? ` <span class="muted">· оплачен до ${fmtDate(b.paidUntil)}</span>` : ''}</dd>
      <dt>Пробный доступ</dt><dd>${b.trialOff ? '<span class="down">забран администратором</span>' : b.trialUntil ? `до ${fmtDate(b.trialUntil)}` : 'нет'}
        ${u.role === 'admin' ? '' : b.trialOff ? ' <button class="btn ghost small" data-bill="trial_on">Вернуть пробный</button>'
          : b.level === 'trial' ? ' <button class="btn ghost small danger" data-bill="trial_off" title="Пробный доступ закончится сразу, разделы по тарифу закроются">Забрать пробный</button>' : ''}</dd>
      <dt>Оплачено всего</dt><dd>${b.count ? `$${b.total} (${b.count})` : '—'}</dd>
      ${u.ref_login ? `<dt>Пришёл по ссылке</dt><dd translate="no">${escHtml(u.ref_login)}</dd>` : ''}
      ${u.invited ? `<dt>Пригласил</dt><dd>${u.invited}</dd>` : ''}</dl>
    ${pays.length ? `<table class="users"><thead><tr><th>Когда</th><th>Тариф</th><th>Сумма</th><th>Статус</th><th>До</th></tr></thead><tbody>
      ${pays.slice(0, 8).map((p) => { const [sl, sc] = statusLabel(p.status); return `<tr><td>${fmtDate(p.paid_at || p.created)}</td><td>${p.status === 'revoked' ? '—' : `${planName(p.plan)} · ${p.days} дн.`}</td>
        <td>${payAmount(p)}${p.promo ? ` <span class="muted" translate="no">${escHtml(p.promo)}</span>` : ''}</td><td class="${sc}">${sl}${p.by ? ` <span class="muted" translate="no">${escHtml(p.by)}</span>` : ''}</td><td>${p.until ? fmtDate(p.until) : '—'}</td></tr>`; }).join('')}</tbody></table>` : ''}
    <div class="grant-form">
      <select data-g="plan">${PLAN_OPTS()}<option value="days">свой срок, дней</option></select>
      <input type="number" data-g="days" min="1" max="3650" step="1" value="7" hidden>
      <input data-g="note" maxlength="300" placeholder="заметка: оплата картой, подарок…">
      <button class="btn small" data-bill="grant">${b.level === 'paid' ? 'Продлить' : 'Выдать тариф'}</button>
      ${b.paidUntil && b.paidUntil > Date.now() ? '<button class="btn danger small" data-bill="revoke">Отменить тариф</button>' : ''}
    </div>
  </section>`;
}

/** Кнопки раздела «Тариф» в карточке пользователя. → true, если нужно перерисовать. */
export async function userAction(btn, u) {
  const sec = btn.closest('.u-billing');
  const v = (k) => sec.querySelector(`[data-g="${k}"]`).value;
  if (btn.dataset.bill === 'grant') {
    const plan = v('plan');
    const what = plan === 'days' ? `${v('days')} дн.` : PLAN_NAMES[plan];
    if (!confirm(`Выдать ${u.login} тариф: ${what}? Дни добавятся к оставшимся, пользователь получит сообщение в Telegram.`)) return false;
    await post('/api/billing/admin', { action: 'grant', user: u.id, plan, days: +v('days'), note: v('note').trim() });
    return true;
  }
  if (btn.dataset.bill === 'trial_off' || btn.dataset.bill === 'trial_on') {
    const off = btn.dataset.bill === 'trial_off';
    if (!confirm(off ? `Забрать пробный период у ${u.login}? Доступ сразу станет бесплатным, разделы по тарифу закроются. Вернуть можно тут же.`
      : `Вернуть пробный период ${u.login}? Если его срок ещё не вышел, разделы по тарифу снова откроются.`)) return false;
    await post('/api/billing/admin', { action: btn.dataset.bill, user: u.id });
    return true;
  }
  if (btn.dataset.bill === 'revoke') {
    const note = prompt(`Отменить оплаченный тариф ${u.login}? Доступ сразу станет бесплатным. Деньги радар не возвращает — это вы решаете сами.\nПричина (необязательно):`, '');
    if (note === null) return false;
    await post('/api/billing/admin', { action: 'revoke', user: u.id, note });
    return true;
  }
  return false;
}

export function initBillingTab(body, { srv }) {
  let d = null, filter = 'all';
  const el = document.createElement('div');
  el.className = 'bill-tab';
  body.replaceChildren(el);
  const $ = (r) => el.querySelector(`[data-role="${r}"]`);
  const say = (r, t) => { const x = $(r); if (x) x.textContent = t; };

  async function load() {
    try { d = await get('/api/billing/admin'); } catch (err) { el.innerHTML = `<p class="down">Ошибка: ${escHtml(err.message)}</p>`; return; }
    render();
  }

  function sourcesHtml() {
    if (!d.ready) return '<b class="warn">Ни одного кошелька не указано — оплата не работает.</b> Укажите адреса во вкладке «Ключи и интеграции» → «Приём оплаты».';
    const name = (s) => [...new Set(s.methods.map((id) => d.catalog.find((m) => m.id === id)).filter(Boolean).map((m) => `${m.coin} ${m.net}`))].join(', ');
    const bad = d.sources.filter((s) => s.at && !s.ok);
    const last = Math.max(0, ...d.sources.map((s) => s.at || 0));
    return `${bad.length ? `<b class="down">Ошибка проверки: ${bad.map((s) => `${escHtml(name(s))} — ${escHtml(s.error || '')}`).join('; ')}</b>`
      : last ? `<span class="up">✓</span> Поступления проверены ${fmtDate(last)} · сетей: ${d.sources.length}` : 'Проверка поступлений запускается…'}`;
  }

  function render() {
    const st = d.stats;
    const b = srv.billing;
    const review = d.payments.filter((p) => p.status === 'review');
    const r = b.ref || {};
    el.innerHTML = `
      <div class="preview-cta"><button class="btn small" data-preview-on>👁 Посмотреть сайт как пользователь без подписки</button>
        <span class="muted">Интерфейс станет таким, как у человека без тарифа: замки, 10 монет в сетке, закрытые разделы. Вернуться — кнопкой на полосе сверху.</span></div>
      <div class="adm-stats">
        <div class="sbox up"><span>Платят сейчас</span><b>${st.paid}</b></div>
        <div class="sbox blue"><span>Пробный доступ</span><b>${st.trial}</b></div>
        <div class="sbox"><span>Бесплатный доступ</span><b>${st.free}</b></div>
        <div class="sbox big"><span>Получено за 30 дней</span><b>${st.revenue30} $</b></div>
        <div class="sbox"><span>Оплат за 30 дней</span><b>${st.paid30}</b></div>
        <div class="sbox"><span>Получено всего</span><b>${st.revenueAll} $</b></div>
        <div class="sbox ${st.review ? 'down' : ''}"><span>На проверке</span><b>${st.review}</b></div>
        <div class="sbox ${st.payouts ? 'down' : ''}"><span>Заявки на выплату</span><b>${st.payouts}</b></div>
      </div>
      <p>${d.enabled ? '' : '<b class="warn">Тарифы выключены — всё открыто всем.</b> '}${sourcesHtml()}
        <button class="btn ghost small" data-bact="poll">Проверить сейчас</button></p>

      ${review.length ? `<div class="card sec-box alarm"><h3>🧾 Платежи на проверке — ${review.length}</h3>
        <p class="muted">Пришла не та сумма, что в счёте. Откройте транзакцию в обозревателе сети и решите: зачесть (тариф включится) или отклонить.</p>
        <div class="users-wrap"><table class="users"><thead><tr><th>Пользователь</th><th>Тариф</th><th>Ожидалось</th><th>Пришло</th><th>Сеть</th><th>Когда</th><th>Транзакция</th><th></th></tr></thead><tbody>
        ${review.map((p) => `<tr><td translate="no"><b>${escHtml(p.login)}</b></td><td>${planName(p.plan)} · $${p.usdDue}</td><td>${p.expected ? `${p.expected} ${escHtml(p.coin || '')}` : '—'}</td>
          <td><b>${p.amount ?? '—'} ${escHtml(p.coin || '')}</b></td><td>${escHtml(p.net || '—')}</td><td>${fmtDate(p.paid_at)}</td><td>${txLink(p.txid, p.txUrl)}</td>
          <td><button class="btn small" data-bact="approve" data-id="${p.id}">Зачесть</button> <button class="btn danger small" data-bact="reject" data-id="${p.id}">Отклонить</button></td></tr>`).join('')}
        </tbody></table></div></div>` : ''}

      ${d.unmatched.length ? `<div class="card"><h3>💸 Неопознанные поступления — ${d.unmatched.length}</h3>
        <p class="muted">Деньги пришли на ваш кошелёк, но ни к одному счёту сумма не подошла (перевели без счёта, не в той сети или биржа удержала комиссию).
          Если знаете, чей это платёж, — зачтите его пользователю. Не оплата — скройте.</p>
        <div class="users-wrap"><table class="users"><thead><tr><th>Когда</th><th>Сумма</th><th>Откуда</th><th>Транзакция</th><th></th></tr></thead><tbody>
        ${d.unmatched.map((t) => `<tr data-tx="${escHtml(t.txid)}"><td>${fmtDate(t.ts)}</td><td><b>${t.amount}</b> ${coinNet(t)}</td><td translate="no" class="ua">${escHtml(t.from || '—')}</td><td>${txLink(t.txid, t.txUrl)}</td>
          <td class="assign"><input data-a="user" placeholder="логин" spellcheck="false"><select data-a="plan">${PLAN_OPTS()}</select>
            <button class="btn small" data-bact="assign">Зачесть</button> <button class="btn ghost small" data-bact="hide">Скрыть</button></td></tr>`).join('')}
        </tbody></table></div></div>` : ''}

      <div class="card" data-card="plans">
        <h3>Тарифы и цены</h3>
        <div class="checks"><label><input type="checkbox" data-bool="billing.enabled" ${b.enabled ? 'checked' : ''}> <b>Тарифы включены</b> — без тарифа часть разделов закрыта (выключите — всё откроется всем)</label></div>
        <table class="users plan-edit"><thead><tr><th>Тариф</th><th>Продаётся</th><th>Цена, $</th><th>Дней</th><th>В месяц</th><th>Скидка</th></tr></thead><tbody>
          ${Object.keys(PLAN_NAMES).map((id) => { const p = b.plans[id] || {}; const pl = d.plans.find((x) => x.id === id); return `<tr><td><b>${PLAN_NAMES[id]}</b></td>
            <td><input type="checkbox" data-bool="billing.plans.${id}.on" ${p.on !== false ? 'checked' : ''}></td>
            <td><input type="number" min="1" step="0.01" data-path="billing.plans.${id}.price" value="${p.price ?? ''}"></td>
            <td><input type="number" min="1" step="1" data-path="billing.plans.${id}.days" value="${p.days ?? ''}"></td>
            <td>${pl ? '$' + pl.perMonth : '—'}</td><td>${pl?.save ? '−' + pl.save + '%' : '—'}</td></tr>`; }).join('')}
        </tbody></table>
        <div class="fields">
          <label class="field">Пробный доступ для новых аккаунтов, дней (0 — без него)<input type="number" min="0" max="90" step="1" data-path="billing.trialDays" value="${b.trialDays}"></label>
          <label class="field">Сколько показывать счёт, часов<input type="number" min="0.25" max="72" step="0.25" data-path="billing.invoiceHours" value="${b.invoiceHours}"></label>
          <label class="field">Контакт для вопросов по оплате<input data-path="billing.contact" data-str="1" value="${escHtml(b.contact || '')}" placeholder="@username или почта" spellcheck="false"></label>
        </div>
        <div class="checks"><label><input type="checkbox" data-bool="billing.trialPerIp" ${b.trialPerIp !== false ? 'checked' : ''}> Один пробный доступ на адрес IP: новый аккаунт с того же адреса пробного не получит</label></div>
        <div class="field" style="margin-top:8px">Что закрыто без тарифа (после пробного доступа)</div>
        <div class="checks">${Object.entries(FEATURE_NAMES).map(([k, n]) => `<label><input type="checkbox" data-list="billing.locked" value="${k}" ${b.locked.includes(k) ? 'checked' : ''}> ${n}</label>`).join('')}</div>
        <label class="field" style="margin-top:10px;max-width:520px">Кому видна вкладка «Сигналы»
          <select data-sel="billing.signals">${SIGNALS.map(([k, n]) => `<option value="${k}" ${(b.signals || 'admin') === k ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
        <p class="muted">«Монеты» (графики, уровни, рисунки), «Скринер» и алерты на цену открыты всегда. У администраторов доступ полный.
          Цены меняются только для новых счетов. Пока «Сигналы» только у администраторов, в сравнении тарифов их нет, а у пользователей скрыта вкладка и панель «Сделки» в «Монетах».</p>
        <div class="row-btns"><button class="btn" data-bsave="plans">Сохранить</button><span class="muted" data-role="msg-plans"></span></div>
      </div>

      <div class="card" data-card="methods">
        <h3>Способы оплаты</h3>
        <p class="muted">Пользователь выбирает монету и сеть. Показываются только включённые способы, для сети которых указан кошелёк («Ключи и интеграции» → «Приём оплаты»).
          Для BTC, ETH, SOL, TON, TRX и LTC сумма считается по курсу Binance в момент выставления счёта.</p>
        <div class="users-wrap"><table class="users"><thead><tr><th>Монета</th><th>Сеть</th><th>Включён</th><th>Кошелёк</th></tr></thead><tbody>
          ${d.catalog.map((m) => `<tr><td><b>${escHtml(m.coin)}</b>${m.stable ? '' : ' <span class="muted">по курсу</span>'}</td><td>${escHtml(m.net)}</td>
            <td><input type="checkbox" data-bool="billing.methods.${m.id}" ${m.on ? 'checked' : ''}></td>
            <td>${m.wallet ? '<span class="up">✓</span>' : `<span class="warn">не указан (${escHtml(d.families[m.family]?.name || m.family)})</span>`}</td></tr>`).join('')}
        </tbody></table></div>
        <div class="row-btns"><button class="btn" data-bsave="methods">Сохранить</button><span class="muted" data-role="msg-methods"></span></div>
      </div>

      <div class="card" data-card="ref">
        <h3>Партнёрская программа</h3>
        <p class="muted">У каждого пользователя в «Кабинете» есть своя ссылка. Кто зарегистрировался по ней и оплатил тариф криптовалютой,
          приносит партнёру процент от оплаты на партнёрский баланс. Баланс можно вывести (переводите вы сами, заявки — во вкладке «Партнёры») или оплатить им тариф.</p>
        <div class="checks"><label><input type="checkbox" data-bool="billing.ref.enabled" ${r.enabled !== false ? 'checked' : ''}> <b>Партнёрская программа включена</b></label>
          <label><input type="checkbox" data-bool="billing.ref.firstOnly" ${r.firstOnly ? 'checked' : ''}> Платить только за первую оплату приглашённого</label></div>
        <div class="fields">
          <label class="field">Процент партнёру, %<input type="number" min="0" max="90" step="1" data-path="billing.ref.pct" value="${r.pct ?? 30}"></label>
          <label class="field">Минимальная выплата, $<input type="number" min="0" step="1" data-path="billing.ref.minPayout" value="${r.minPayout ?? 20}"></label>
        </div>
        <div class="row-btns"><button class="btn" data-bsave="ref">Сохранить</button><span class="muted" data-role="msg-ref"></span></div>
      </div>

      <div class="card">
        <h3>Выдать тариф вручную</h3>
        <p class="muted">Оплатили другим способом, подарок или компенсация. Дни добавятся к оставшимся. Отменить тариф — в карточке пользователя («Пользователи» → нажать на строку).</p>
        <div class="grant-form" data-role="grant">
          <input data-g="user" placeholder="логин пользователя" spellcheck="false">
          <select data-g="plan">${PLAN_OPTS()}<option value="days">свой срок, дней</option></select>
          <input type="number" data-g="days" min="1" max="3650" step="1" value="7" hidden>
          <input data-g="note" maxlength="300" placeholder="заметка">
          <button class="btn" data-bact="grant">Выдать</button><span class="muted" data-role="msg-grant"></span>
        </div>
      </div>

      <div class="card">
        <h3>Все платежи</h3>
        <div class="seg" data-role="pay-filter">${PAY_FILTERS.map(([k, l]) => `<button data-pf="${k}" class="${k === filter ? 'on' : ''}">${l}</button>`).join('')}</div>
        <div class="users-wrap"><table class="users"><thead><tr><th>Когда</th><th>Пользователь</th><th>Тариф</th><th>Счёт</th><th>Пришло</th><th>Статус</th><th>Активен до</th><th>Транзакция / заметка</th></tr></thead>
          <tbody data-role="pay-rows"></tbody></table></div>
      </div>`;
    renderPays();
  }

  function renderPays() {
    const rows = d.payments.filter((p) => filter === 'all' || (filter === 'open' ? ['open', 'expired'].includes(p.status) : p.status === filter));
    $('pay-rows').innerHTML = rows.map((p) => { const [l, c] = statusLabel(p.status); return `<tr><td>${fmtDate(p.paid_at || p.created)}</td><td translate="no"><b>${escHtml(p.login)}</b></td>
      <td>${p.status === 'revoked' ? '—' : `${planName(p.plan)} · ${p.days} дн.`}</td>
      <td>${p.expected ? `${p.expected} ${coinNet(p)}` : p.network === 'balance' ? 'партнёрский баланс' : '—'}${p.promo ? `<div class="sub" translate="no">${escHtml(p.promo)}${p.discount ? ` −$${money(p.discount)}` : ''}</div>` : ''}</td>
      <td>${['paid', 'review'].includes(p.status) ? `${p.amount ?? '—'} ${escHtml(p.coin || '')}${p.usd ? `<div class="sub">≈ $${money(p.usd)}</div>` : ''}` : '—'}</td>
      <td class="${c}">${l}${p.by ? ` <span class="muted" translate="no">${escHtml(p.by)}</span>` : ''}</td><td>${p.until ? fmtDate(p.until) : '—'}</td>
      <td>${p.txid ? txLink(p.txid, p.txUrl) : ''} ${p.note ? `<span class="muted" translate="no">${escHtml(p.note)}</span>` : ''}</td></tr>`; }).join('')
      || '<tr><td colspan="8" class="muted">Платежей пока нет.</td></tr>';
  }

  el.addEventListener('change', (e) => {
    if (e.target.dataset.g === 'plan') e.target.parentElement.querySelector('[data-g="days"]').hidden = e.target.value !== 'days';
  });

  el.addEventListener('click', async (e) => {
    if (e.target.closest('[data-preview-on]')) {
      await post('/api/billing/preview', { on: true }).catch((err) => alert(err.message));
      location.href = '/#grid';
      location.reload();
      return;
    }
    const pf = e.target.closest('[data-pf]');
    if (pf) { filter = pf.dataset.pf; el.querySelectorAll('[data-pf]').forEach((b) => b.classList.toggle('on', b === pf)); return renderPays(); }
    const sv = e.target.closest('[data-bsave]');
    if (sv) {
      const key = sv.dataset.bsave;
      try {
        await post('/api/settings', collect(sv.closest('[data-card]')));
        srv = await get('/api/settings');
        say('msg-' + key, 'Сохранено ✓');
        setTimeout(load, 600);
      } catch (err) { say('msg-' + key, 'Ошибка: ' + err.message); }
      return;
    }
    const btn = e.target.closest('[data-bact]');
    if (!btn) return;
    const act = btn.dataset.bact;
    try {
      if (act === 'poll') { btn.disabled = true; await post('/api/billing/check', {}).catch(() => {}); return load(); }
      if (act === 'approve' || act === 'reject') {
        const p = d.payments.find((x) => x.id === +btn.dataset.id);
        if (act === 'approve' && !confirm(`Зачесть платёж ${p.login}: пришло ${p.amount} ${p.coin} вместо ${p.expected}? Тариф «${planName(p.plan)}» включится.`)) return;
        if (act === 'reject' && !confirm(`Отклонить платёж ${p.login}? Тариф не включится, транзакция вернётся в «Неопознанные поступления».`)) return;
        d = await post('/api/billing/admin', { action: act, id: p.id });
      } else if (act === 'assign') {
        const tr = btn.closest('tr');
        const user = tr.querySelector('[data-a="user"]').value.trim();
        if (!user) return tr.querySelector('[data-a="user"]').focus();
        d = await post('/api/billing/admin', { action: 'assign', txid: tr.dataset.tx, user, plan: tr.querySelector('[data-a="plan"]').value });
      } else if (act === 'hide') {
        d = await post('/api/billing/admin', { action: 'hide', txid: btn.closest('tr').dataset.tx });
      } else if (act === 'grant') {
        const g = (k) => $('grant').querySelector(`[data-g="${k}"]`).value.trim();
        if (!g('user')) return $('grant').querySelector('[data-g="user"]').focus();
        const user = g('user');
        d = await post('/api/billing/admin', { action: 'grant', user, plan: g('plan'), days: +g('days'), note: g('note') });
        render();
        return say('msg-grant', `Выдано: ${user} ✓`);
      }
      render();
    } catch (err) { alert(err.message); }
  });

  load();
  return { refresh: load };
}

// ---------- «Админ» → «Промокоды» ----------
export function initPromosTab(body) {
  let d = null;
  const el = document.createElement('div');
  el.className = 'bill-tab';
  body.replaceChildren(el);
  const $ = (r) => el.querySelector(`[data-role="${r}"]`);
  const say = (r, t) => { const x = $(r); if (x) x.textContent = t; };
  const what = (p) => (p.kind === 'percent' ? `−${p.value}%` : p.kind === 'amount' ? `−$${money(p.value)}` : `+${p.value} дн. доступа`);
  const limits = (p) => [p.plans?.length ? p.plans.map((x) => PLAN_NAMES[x] || x).join(', ') : '', p.newOnly ? 'только для первой оплаты' : '',
    p.expires ? `до ${fmtDate(p.expires)}` : ''].filter(Boolean).join(' · ') || 'без ограничений';

  async function load() {
    try { d = await get('/api/billing/promos'); } catch (err) { el.innerHTML = `<p class="down">Ошибка: ${escHtml(err.message)}</p>`; return; }
    render();
  }

  function render() {
    const active = d.promos.filter((p) => p.active && !(p.expires && p.expires < Date.now()) && !(p.maxUses != null && p.uses >= p.maxUses));
    el.innerHTML = `
      <div class="adm-stats">
        <div class="sbox"><span>Промокодов</span><b>${d.promos.length}</b></div>
        <div class="sbox up"><span>Действуют</span><b>${active.length}</b></div>
        <div class="sbox blue"><span>Применений всего</span><b>${d.promos.reduce((n, p) => n + p.uses, 0)}</b></div>
      </div>
      <div class="card" data-role="promo-form">
        <h3>Новый промокод</h3>
        <p class="muted">Скидка в % или $ работает при оплате тарифа. «Бесплатные дни» включают доступ сразу, без оплаты.
          Скидка 100% тоже включает выбранный тариф без оплаты. Если указать партнёра, пользователь по этому коду станет его приглашённым,
          и партнёр получит свой процент от оплат (код для блогера).</p>
        <div class="fields">
          <label class="field">Код (пусто — придумать)<input data-p="code" maxlength="32" placeholder="например SALE20" spellcheck="false" style="text-transform:uppercase" translate="no"></label>
          <label class="field">Что даёт<select data-p="kind">${Object.entries(PROMO_KINDS).map(([k, n]) => `<option value="${k}">${n}</option>`).join('')}</select></label>
          <label class="field" data-role="val-label">Размер<input type="number" data-p="value" min="1" step="1" value="20"></label>
          <label class="field">Сколько раз можно применить (пусто — без ограничения)<input type="number" data-p="maxUses" min="1" step="1" placeholder="∞"></label>
          <label class="field">Действует до (пусто — бессрочно)<input type="date" data-p="expires"></label>
          <label class="field">Партнёр — логин (необязательно)<input data-p="partner" placeholder="логин" spellcheck="false"></label>
          <label class="field wide">Заметка для себя<input data-p="note" maxlength="200" placeholder="например: розыгрыш в канале"></label>
        </div>
        <div class="field" data-role="plans-pick" style="margin-top:8px">На какие тарифы (ничего не отмечено — на любые)</div>
        <div class="checks" data-role="plans-pick">${Object.entries(PLAN_NAMES).map(([id, n]) => `<label><input type="checkbox" data-pp value="${id}"> ${n}</label>`).join('')}</div>
        <div class="checks"><label><input type="checkbox" data-p="newOnly"> Только для тех, кто ещё ни разу не платил</label></div>
        <div class="row-btns"><button class="btn" data-pact="create">Создать промокод</button><span class="muted" data-role="msg-promo"></span></div>
      </div>
      <div class="card">
        <h3>Промокоды</h3>
        ${d.promos.length ? `<div class="users-wrap"><table class="users"><thead><tr><th>Код</th><th>Что даёт</th><th>Условия</th><th>Применён</th><th>Партнёр</th><th>Создан</th><th>Включён</th><th></th></tr></thead><tbody>
          ${d.promos.map((p) => `<tr data-code="${escHtml(p.code)}" class="${p.active ? '' : 'off'}"><td><code class="copy" translate="no">${escHtml(p.code)}</code>${p.note ? `<div class="sub" translate="no">${escHtml(p.note)}</div>` : ''}</td>
            <td><b>${what(p)}</b></td><td class="muted">${limits(p)}</td><td>${p.uses}${p.maxUses != null ? ` / ${p.maxUses}` : ''}</td>
            <td translate="no">${p.partner ? escHtml(p.partner) : '—'}</td><td>${fmtDate(p.created)} <span class="muted" translate="no">${escHtml(p.by)}</span></td>
            <td><input type="checkbox" data-pact="toggle" ${p.active ? 'checked' : ''}></td>
            <td class="acts"><button class="btn ghost small" data-pact="uses">Кто применил</button> <button class="btn danger small" data-pact="delete">Удалить</button></td></tr>
            <tr class="hist-row" data-uses="${escHtml(p.code)}" hidden><td colspan="8"></td></tr>`).join('')}
        </tbody></table></div>` : '<p class="muted">Промокодов пока нет.</p>'}
      </div>`;
    syncKind();
  }

  function syncKind() {
    const kind = el.querySelector('[data-p="kind"]').value;
    const lab = $('val-label');
    lab.firstChild.textContent = kind === 'percent' ? 'Скидка, %' : kind === 'amount' ? 'Скидка, $' : 'Дней доступа';
    el.querySelectorAll('[data-role="plans-pick"]').forEach((x) => { x.hidden = kind === 'days'; });
  }

  el.addEventListener('change', async (e) => {
    if (e.target.dataset.p === 'kind') return syncKind();
    if (e.target.dataset.pact === 'toggle') {
      const code = e.target.closest('tr').dataset.code;
      try { d = await post('/api/billing/admin', { action: 'promo_toggle', code, on: e.target.checked }); render(); } catch (err) { e.target.checked = !e.target.checked; alert(err.message); }
    }
  });

  el.addEventListener('click', async (e) => {
    const copy = e.target.closest('code.copy');
    if (copy) { navigator.clipboard?.writeText(copy.textContent).then(() => { copy.classList.add('copied'); setTimeout(() => copy.classList.remove('copied'), 1200); }); return; }
    const btn = e.target.closest('button[data-pact]');
    if (!btn) return;
    const act = btn.dataset.pact;
    try {
      if (act === 'create') {
        const f = $('promo-form');
        const v = (k) => f.querySelector(`[data-p="${k}"]`);
        const exp = v('expires').value ? new Date(v('expires').value + 'T23:59:59').getTime() : null;
        const r = await post('/api/billing/admin', { action: 'promo_create', code: v('code').value.trim(), kind: v('kind').value, value: +v('value').value,
          maxUses: v('maxUses').value, expires: exp, partner: v('partner').value.trim(), note: v('note').value.trim(), newOnly: v('newOnly').checked,
          plans: [...f.querySelectorAll('[data-pp]:checked')].map((x) => x.value) });
        d = r;
        render();
        return say('msg-promo', `Создан промокод ${r.created} ✓`);
      }
      const code = btn.closest('tr').dataset.code;
      if (act === 'delete') {
        if (!confirm(`Удалить промокод ${code}? Его больше нельзя будет применить; уже выданные скидки и дни останутся. Чтобы временно остановить код — снимите галочку «Включён».`)) return;
        d = await post('/api/billing/admin', { action: 'promo_delete', code });
        return render();
      }
      if (act === 'uses') {
        const row = el.querySelector(`tr[data-uses="${CSS.escape(code)}"]`);
        if (!row.hidden) { row.hidden = true; return; }
        const { uses } = await post('/api/billing/admin', { action: 'promo_uses', code });
        row.firstElementChild.innerHTML = uses.length ? `<table class="users"><thead><tr><th>Когда</th><th>Пользователь</th><th>Что получил</th></tr></thead><tbody>
          ${uses.map((u) => `<tr><td>${fmtDate(u.at)}</td><td translate="no">${escHtml(u.login)}</td><td>${u.kind === 'days' ? `+${u.value} дн.` : u.discount ? `скидка $${money(u.discount)}` : '—'}</td></tr>`).join('')}</tbody></table>`
          : '<span class="muted">Код ещё никто не применил.</span>';
        row.hidden = false;
      }
    } catch (err) { act === 'create' ? say('msg-promo', 'Ошибка: ' + err.message) : alert(err.message); }
  });

  load();
  return { refresh: load };
}

// ---------- «Админ» → «Партнёры» ----------
export function initPartnersTab(body) {
  let d = null;
  const el = document.createElement('div');
  el.className = 'bill-tab';
  body.replaceChildren(el);
  const PST = { pending: ['ждёт выплаты', 'warn'], paid: ['выплачено', 'up'], rejected: ['отклонено', 'down'], spent: ['оплачен тариф', 'muted'] };
  const mName = (id) => ({ usdt_trc20: 'USDT · Tron (TRC20)', usdt_bep20: 'USDT · BNB Chain (BEP20)', usdt_erc20: 'USDT · Ethereum (ERC20)', usdt_sol: 'USDT · Solana',
    usdt_ton: 'USDT · TON', usdt_polygon: 'USDT · Polygon', usdt_arbitrum: 'USDT · Arbitrum One', usdc_erc20: 'USDC · Ethereum (ERC20)', usdc_bep20: 'USDC · BNB Chain (BEP20)',
    usdc_sol: 'USDC · Solana', usdc_base: 'USDC · Base', usdc_polygon: 'USDC · Polygon', usdc_arbitrum: 'USDC · Arbitrum One' })[id] || id;

  async function load() {
    try { d = await get('/api/billing/partners'); } catch (err) { el.innerHTML = `<p class="down">Ошибка: ${escHtml(err.message)}</p>`; return; }
    render();
  }

  function render() {
    const t = d.totals;
    const pend = d.payouts.filter((p) => p.status === 'pending');
    el.innerHTML = `
      <div class="adm-stats">
        <div class="sbox"><span>Приглашено пользователей</span><b>${t.invited}</b></div>
        <div class="sbox up"><span>Начислено партнёрам</span><b>${money(t.earned)} $</b></div>
        <div class="sbox"><span>Выплачено</span><b>${money(t.paid)} $</b></div>
        <div class="sbox blue"><span>Оплачено тарифами с баланса</span><b>${money(t.spent)} $</b></div>
        <div class="sbox ${t.pending ? 'down' : ''}"><span>Ждут выплаты</span><b>${t.pending}${t.pending ? ` · ${money(t.pendingSum)} $` : ''}</b></div>
      </div>
      ${pend.length ? `<div class="card sec-box alarm"><h3>💸 Заявки на выплату — ${pend.length}</h3>
        <p class="muted">Переведите сумму сами со своего кошелька на адрес партнёра в указанной сети, затем вставьте хэш транзакции и нажмите «Выплачено» —
          партнёр получит сообщение. «Отклонить» вернёт сумму на его баланс.</p>
        <div class="users-wrap"><table class="users"><thead><tr><th>Когда</th><th>Партнёр</th><th>Сумма</th><th>Куда</th><th></th></tr></thead><tbody>
        ${pend.map((p) => `<tr data-po="${p.id}"><td>${fmtDate(p.created)}</td><td translate="no"><b>${escHtml(p.login)}</b></td><td><b>${money(p.amount)} $</b></td>
          <td>${escHtml(mName(p.method))}<div><code class="copy" translate="no">${escHtml(p.address || '')}</code></div></td>
          <td class="assign"><input data-po="txid" placeholder="хэш транзакции" spellcheck="false" style="width:180px">
            <button class="btn small" data-poact="payout_paid">Выплачено</button> <button class="btn danger small" data-poact="payout_reject">Отклонить</button></td></tr>`).join('')}
        </tbody></table></div></div>` : ''}
      <div class="card">
        <h3>Партнёры</h3>
        ${d.partners.length ? `<div class="users-wrap"><table class="users"><thead><tr><th>Пользователь</th><th>Переходов</th><th>Регистраций</th><th>Оплатили</th><th>Начислено</th><th>Баланс</th></tr></thead><tbody>
          ${d.partners.map((p) => `<tr><td translate="no"><b>${escHtml(p.login)}</b>${p.ref_code ? ` <span class="muted">?ref=${escHtml(p.ref_code)}</span>` : ''}</td><td>${p.ref_clicks || 0}</td><td>${p.invited}</td>
            <td>${p.paying}</td><td>${money(p.earned)} $</td><td>${money(p.balance)} $</td></tr>`).join('')}
        </tbody></table></div>` : '<p class="muted">Партнёров пока нет: здесь появятся те, кто поделился своей ссылкой из «Кабинета» или получил партнёрский промокод.</p>'}
      </div>
      <div class="card">
        <h3>История выплат</h3>
        ${d.payouts.length ? `<div class="users-wrap"><table class="users"><thead><tr><th>Когда</th><th>Партнёр</th><th>Сумма</th><th>Куда</th><th>Статус</th><th>Транзакция / заметка</th></tr></thead><tbody>
          ${d.payouts.map((p) => { const [l, c] = PST[p.status] || [p.status, '']; return `<tr><td>${fmtDate(p.done_at || p.created)}</td><td translate="no">${escHtml(p.login)}</td><td>${money(p.amount)} $</td>
            <td>${escHtml(mName(p.method))}</td><td class="${c}">${l}${p.by ? ` <span class="muted" translate="no">${escHtml(p.by)}</span>` : ''}</td>
            <td translate="no">${p.txid ? escHtml(p.txid.slice(0, 10) + '…' + p.txid.slice(-6)) : ''} <span class="muted">${escHtml(p.note || '')}</span></td></tr>`; }).join('')}
        </tbody></table></div>` : '<p class="muted">Выплат пока не было.</p>'}
      </div>`;
  }

  el.addEventListener('click', async (e) => {
    const copy = e.target.closest('code.copy');
    if (copy) { navigator.clipboard?.writeText(copy.textContent).then(() => { copy.classList.add('copied'); setTimeout(() => copy.classList.remove('copied'), 1200); }); return; }
    const btn = e.target.closest('[data-poact]');
    if (!btn) return;
    const tr = btn.closest('tr');
    const p = d.payouts.find((x) => x.id === +tr.dataset.po);
    const action = btn.dataset.poact;
    let note = '';
    const txid = tr.querySelector('[data-po="txid"]').value.trim();
    if (action === 'payout_paid') {
      if (!txid && !confirm('Отметить выплату без хэша транзакции?')) return;
      if (!confirm(`Вы перевели ${money(p.amount)} $ партнёру ${p.login} (${mName(p.method)})? Партнёр получит сообщение, что выплата отправлена.`)) return;
    } else {
      note = prompt(`Отклонить заявку ${p.login} на ${money(p.amount)} $? Сумма вернётся на его партнёрский баланс.\nПричина (партнёр её увидит):`, '');
      if (note === null) return;
    }
    try { d = await post('/api/billing/admin', { action, id: p.id, txid, note }); render(); } catch (err) { alert(err.message); }
  });

  load();
  return { refresh: load };
}

/** Карточка «Приём оплаты» во вкладке «Ключи и интеграции»: кошельки по сетям. */
export function walletCard(srv, field) {
  const b = srv.billing || {};
  const w = b.wallets || {};
  const any = Object.values(w).some((x) => x);
  const addr = (fam, label, ph, hint) => `<label class="field">${label}<input type="text" data-path="billing.wallets.${fam}" data-str="1" value="${escHtml(w[fam] || '')}" placeholder="${ph}" spellcheck="false" translate="no">
    <span class="muted small">${hint}</span></label>`;
  const rpc = (k, label) => `<label class="field">${label}<input type="text" data-path="billing.rpc.${k}" data-str="1" value="${escHtml(getPath(srv, 'billing.rpc.' + k) || '')}" placeholder="https://…" spellcheck="false" translate="no"></label>`;
  return `<div class="card" data-card="wallet">
    <h3>💰 Приём оплаты: кошельки по сетям</h3>
    <p><span>Пользователи платят за тариф на ваши кошельки, а радар сам находит платёж в блокчейне и включает тариф.
      Укажите адреса тех сетей, в которых хотите принимать оплату, — остальные просто не будут показаны.</span>
      ${any ? '<b class="up">Кошельки указаны ✓</b>' : '<b class="warn">Ни одного кошелька — оплатить тариф нельзя.</b>'}</p>
    <div class="fields">
      ${addr('tron', 'Tron — USDT (TRC20) и TRX', 'T…', 'Начинается с T, 34 символа')}
      ${addr('evm', 'Ethereum, BNB Chain, Polygon, Arbitrum, Base — USDT, USDC, ETH', '0x…', 'Один адрес 0x… подходит для всех этих сетей')}
      ${addr('sol', 'Solana — SOL, USDT, USDC', 'адрес Solana', 'Обычный адрес кошелька (не адрес токена)')}
      ${addr('ton', 'TON — TON и USDT', 'UQ… / EQ…', 'Без memo: адрес собственного кошелька')}
      ${addr('btc', 'Bitcoin — BTC', 'bc1… / 1… / 3…', 'Подтверждение ~10–30 минут')}
      ${addr('ltc', 'Litecoin — LTC', 'ltc1… / L… / M…', 'Подтверждение ~5–15 минут')}
    </div>
    <div class="fields" style="margin-top:10px">
      ${field('billing.tronKey', 'Ключ TronGrid (необязательно)', 'например 1a2b3c4d-…')}
      ${field('billing.tonKey', 'Ключ toncenter (необязательно)', '')}
    </div>
    <details class="acc-logins"><summary>Свои узлы сетей (необязательно)</summary>
      <p class="muted">Радар читает блокчейн через публичные узлы. Если они ограничивают частоту запросов, укажите свой адрес узла (Alchemy, Infura, QuickNode и т. п.). Пусто — публичный узел.</p>
      <div class="fields">${rpc('eth', 'Ethereum')}${rpc('bsc', 'BNB Chain')}${rpc('polygon', 'Polygon')}${rpc('arbitrum', 'Arbitrum')}${rpc('base', 'Base')}${rpc('sol', 'Solana')}</div>
    </details>
    <p class="muted">Радару нужны только адреса: он читает открытые данные блокчейна. Ключи, seed-фразы и пароли от кошельков не нужны — никогда их сюда не вводите.
      Радар проверяет контрольную сумму адресов Tron, EVM (если адрес записан с заглавными буквами), TON, Bitcoin и Litecoin, чтобы опечатка не увела деньги;
      у адресов Solana контрольной суммы нет — сверьте адрес глазами.<br>
      Адрес на бирже может меняться или требовать комментарий (memo/tag) — надёжнее собственный кошелёк. Нативный BNB не принимается; в BNB Chain — USDT и USDC.<br>
      Включить или выключить отдельные монеты и сети — «Тарифы» → «Способы оплаты».</p>
    <div class="row-btns"><button class="btn" data-save="wallet">Сохранить</button><span class="muted" data-role="msg-wallet"></span></div>
  </div>`;
}
