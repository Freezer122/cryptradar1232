// Колокольчик в шапке: лента оповещений (сработавшие алерты на цену, сигналы, плотности…), свои алерты на цену
// и быстрые настройки — звук и уведомления Windows. Число на колокольчике — непрочитанные оповещения.
import { state, prefs, savePrefs, on, baseOf, locked } from './state.js';
import { priceAlerts, loadAlerts, removeAlert } from './alertstore.js';
import { fmtPrice } from '/shared/indicators.js';
import { t, tf, locale } from './i18n.js';

const BELL = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 12 0v5l1.6 2.2H4.4z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M9.8 20.6a2.3 2.3 0 0 0 4.4 0" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function initBell(btn, { openCoin, openSettings }) {
  btn.innerHTML = BELL + '<span class="bell-n" hidden></span>';
  let pop = null, tab = 'feed';
  const unread = () => (priceAlerts.recent || []).filter((a) => a.ts > (prefs.notifSeen || 0)).length;
  const badge = () => {
    const n = unread(), b = btn.querySelector('.bell-n');
    b.hidden = !n;
    b.textContent = n > 99 ? '99+' : n;
    btn.classList.toggle('has', !!n);
  };

  function render() {
    if (!pop) return;
    const recent = (priceAlerts.recent || []).slice().reverse();
    const mine = priceAlerts.list.filter((a) => !a.done);
    const seen = pop.dataset.seen ? +pop.dataset.seen : 0;
    const time = (ts) => new Date(ts).toLocaleString(locale(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    const dist = (a) => { const p = state.metrics.get(a.s)?.p; if (!p) return ''; const d = (a.price / p - 1) * 100; return `${d >= 0 ? '+' : ''}${d.toFixed(2)}%`; };
    pop.innerHTML = `<div class="np-head"><b>Уведомления</b>
        <label title="Звук при оповещении"><input type="checkbox" data-pref="sound" ${prefs.sound ? 'checked' : ''}> звук</label>
        <label title="Уведомления Windows, когда вкладка свёрнута"><input type="checkbox" data-pref="desktop" ${prefs.desktop ? 'checked' : ''}> Windows</label></div>
      <div class="seg np-tabs"><button data-tab="feed" class="${tab === 'feed' ? 'on' : ''}">Лента</button><button data-tab="mine" class="${tab === 'mine' ? 'on' : ''}">Мои алерты <small>${mine.length}</small></button></div>
      <div class="np-body">${tab === 'feed'
        ? (recent.length ? recent.slice(0, 60).map((a) => `<div class="np-item ${a.ts > seen ? 'new' : ''}" data-sym="${a.s}">
            <div class="np-row"><span><b>${baseOf(a.s)}</b> ${esc(a.title)}</span><span class="muted">${time(a.ts)}</span></div>
            <div class="np-text">${esc(a.text).replace(/\n/g, '<br>')}</div></div>`).join('')
          : '<div class="empty">Пока пусто. Здесь появятся сработавшие алерты на цену и другие оповещения.</div>')
        : (mine.length ? mine.slice().sort((a, b) => a.s.localeCompare(b.s)).map((a) => `<div class="np-item" data-sym="${a.s}">
            <div class="np-row"><span>🔔 <b>${baseOf(a.s)}</b> ${fmtPrice(a.price)} <span class="muted">${dist(a)}</span></span><button class="btn danger small" data-del="${a.id}">Удалить</button></div></div>`).join('')
          : '<div class="empty">Активных алертов нет.</div>')}
      </div>
      <div class="np-foot"><span class="muted">Алерт на цену: наведите курсор на цену на любом графике и нажмите «🔔+» у правого края.</span>
        ${locked('alerts') ? '' : '<a href="#" data-settings>Настроить оповещения</a>'}</div>`;
  }

  function close() {
    pop?.remove();
    pop = null;
    btn.classList.remove('on');
    document.removeEventListener('pointerdown', outside, true);
  }
  const outside = (e) => { if (pop && !pop.contains(e.target) && !btn.contains(e.target)) close(); };

  btn.addEventListener('click', async () => {
    if (pop) return close();
    pop = document.createElement('div');
    pop.className = 'notif-pop';
    pop.dataset.seen = prefs.notifSeen || 0; // что было непрочитанным — подсветим в этот раз
    document.body.append(pop);
    btn.classList.add('on');
    const r = btn.getBoundingClientRect();
    pop.style.top = r.bottom + 6 + 'px';
    pop.style.right = Math.max(6, innerWidth - r.right - 60) + 'px';
    render();
    prefs.notifSeen = Date.now();
    savePrefs();
    badge();
    setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
    await loadAlerts().catch(() => {});
  });

  document.body.addEventListener('click', async (e) => {
    if (!pop || !pop.contains(e.target)) return;
    const tb = e.target.closest('[data-tab]');
    if (tb) { tab = tb.dataset.tab; return render(); }
    const del = e.target.closest('[data-del]');
    if (del) { del.disabled = true; await removeAlert(del.dataset.del); return; }
    if (e.target.closest('[data-settings]')) { e.preventDefault(); close(); return openSettings(); }
    const it = e.target.closest('[data-sym]');
    if (it && !e.target.closest('button, input, label')) { close(); openCoin(it.dataset.sym); }
  });
  document.body.addEventListener('change', (e) => {
    const c = e.target.closest('.notif-pop [data-pref]');
    if (!c) return;
    prefs[c.dataset.pref] = c.checked;
    savePrefs();
    if (c.dataset.pref === 'desktop' && c.checked && 'Notification' in window) Notification.requestPermission();
  });

  on('alerts', () => { badge(); render(); });
  on('alert', () => { badge(); if (pop) { prefs.notifSeen = Date.now(); savePrefs(); render(); badge(); } });
  loadAlerts().catch(() => {});
  return { close };
}
