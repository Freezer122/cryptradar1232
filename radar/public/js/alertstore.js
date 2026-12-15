// Алерты на цену: один список на всю страницу. Графики (монета, сетка, полный график) и колокольчик в шапке
// перерисовываются по событию 'alerts', когда алерт добавили, удалили или он сработал.
import { get, post, emit, on } from './state.js';
import { needAuth } from './guest.js';

export const priceAlerts = { list: [], recent: [] };

export async function loadAlerts() {
  const r = await get('/api/alerts');
  priceAlerts.list = r.price;
  priceAlerts.recent = r.recent;
  emit('alerts');
  return r;
}

export async function addAlert(sym, price, note = '') {
  if (needAuth('alert')) return false;
  try {
    await post('/api/alerts', { s: sym, price, note });
    await loadAlerts();
    return true;
  } catch (e) {
    if (!e.auth) alert('Не получилось добавить алерт: ' + e.message);
    return false;
  }
}

export async function removeAlert(id) {
  await fetch('/api/alerts?id=' + encodeURIComponent(id), { method: 'DELETE' });
  await loadAlerts();
}

/** Активные алерты монеты. */
export const alertsOf = (sym) => priceAlerts.list.filter((a) => a.s === sym && !a.done);

// Сработал алерт — он больше не активен: обновить линии на графиках.
on('alert', (a) => {
  if (a.kind === 'price') loadAlerts().catch(() => {});
  else { priceAlerts.recent.push(a); if (priceAlerts.recent.length > 100) priceAlerts.recent.shift(); }
});
