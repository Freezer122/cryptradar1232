// Карта плотностей: все крупные заявки рынка на одном полотне + таблица.
import { state, on, baseOf } from './state.js';
import { fmtMin } from './chart.js';
import { fmtPrice, fmtUsd } from '/shared/indicators.js';
import { t } from './i18n.js';
import { cssVar, onTheme } from './theme.js';

export function initDensMap(root, openCoin) {
  const $ = (r) => root.querySelector(`[data-role="${r}"]`);
  const canvas = $('d-canvas');
  const tip = $('d-tip');
  let points = [];
  let visible = false;

  const list = () => {
    const minUsd = +$('d-min').value, maxDist = +$('d-dist').value, noBig = $('d-nobig').checked;
    return state.densities.filter((d) => d.usd >= minUsd && Math.abs(d.dist) <= maxDist && !(noBig && /^(BTC|ETH)USDT$/.test(d.s)));
  };

  function draw() {
    if (!visible) return;
    const dpr = window.devicePixelRatio || 1;
    const W = canvas.clientWidth, H = canvas.clientHeight;
    if (!W || !H) return;
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    const g = canvas.getContext('2d');
    g.scale(dpr, dpr);
    g.clearRect(0, 0, W, H);
    const data = list();
    const maxDist = +$('d-dist').value;
    const minUsd = +$('d-min').value;
    const maxUsd = Math.max(minUsd * 10, ...data.map((d) => d.usd)) * 1.3;
    const L = 60, R = 20, T = 20, B = 34;
    const x = (dist) => L + ((dist + maxDist) / (2 * maxDist)) * (W - L - R);
    const y = (usd) => H - B - ((Math.log10(usd) - Math.log10(minUsd)) / (Math.log10(maxUsd) - Math.log10(minUsd))) * (H - T - B);

    // Оси
    g.font = '11px Segoe UI, sans-serif';
    const C = { line: cssVar('--line', '#1c2330'), muted: cssVar('--muted', '#7d889b'), text: cssVar('--text', '#d5dbe5') };
    g.strokeStyle = C.line;
    g.fillStyle = C.muted;
    g.lineWidth = 1;
    const step = maxDist <= 1 ? 0.25 : maxDist <= 2 ? 0.5 : 1;
    for (let d = -maxDist; d <= maxDist + 1e-9; d += step) {
      const xx = Math.round(x(d)) + 0.5;
      g.beginPath(); g.moveTo(xx, T); g.lineTo(xx, H - B); g.stroke();
      g.textAlign = 'center';
      g.fillText((d > 0 ? '+' : '') + d.toFixed(step < 0.5 ? 2 : 1) + '%', xx, H - B + 16);
    }
    for (const v of [1e5, 2.5e5, 5e5, 1e6, 2.5e6, 5e6, 1e7, 2.5e7, 5e7, 1e8]) {
      if (v < minUsd || v > maxUsd) continue;
      const yy = Math.round(y(v)) + 0.5;
      g.beginPath(); g.moveTo(L, yy); g.lineTo(W - R, yy); g.stroke();
      g.textAlign = 'right';
      g.fillText(fmtUsd(v), L - 6, yy + 4);
    }
    g.strokeStyle = '#4c8dff';
    g.setLineDash([4, 4]);
    g.beginPath(); g.moveTo(x(0), T); g.lineTo(x(0), H - B); g.stroke();
    g.setLineDash([]);
    g.textAlign = 'left';
    g.fillStyle = '#22c38e'; g.fillText(t('← покупки'), L + 6, T + 4);
    g.textAlign = 'right';
    g.fillStyle = '#f0506e'; g.fillText(t('продажи →'), W - R - 6, T + 4);

    // Пузыри
    points = data.map((d) => ({ d, x: x(d.dist), y: y(d.usd), r: Math.max(4, Math.min(26, 4 + Math.sqrt(d.eat || 4) * 2.2)) }));
    points.sort((a, b) => b.r - a.r);
    for (const p of points) {
      const col = p.d.side === 'bid' ? '34,195,142' : '240,80,110';
      g.beginPath();
      g.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      g.fillStyle = `rgba(${col},${p.d.age > 600000 ? 0.55 : 0.3})`;
      g.fill();
      g.strokeStyle = `rgba(${col},0.95)`;
      g.stroke();
    }
    g.fillStyle = C.text;
    g.textAlign = 'center';
    for (const p of [...points].sort((a, b) => b.d.usd - a.d.usd).slice(0, 25)) g.fillText(baseOf(p.d.s), p.x, p.y - p.r - 4);
    if (!data.length) { g.fillStyle = C.muted; g.textAlign = 'center'; g.fillText(t('Нет заявок по фильтру. Сканер обходит топ-80 монет по объёму примерно за полторы минуты.'), W / 2, H / 2); }
  }

  function renderTable() {
    if (!visible) return;
    const data = list().sort((a, b) => b.usd - a.usd).slice(0, 200);
    $('d-table').innerHTML = `<table class="grid"><thead><tr><th class="l">Монета</th><th>Цена</th><th>Сумма</th><th>До цены</th><th>Разъедание</th><th>Стоит</th></tr></thead><tbody>
      ${data.map((d) => `<tr data-s="${d.s}"><td class="l"><b>${baseOf(d.s)}</b> <span class="${d.side === 'bid' ? 'up' : 'down'}">${d.side === 'bid' ? 'покупка' : 'продажа'}</span></td>
        <td>${fmtPrice(d.price)}</td><td>${fmtUsd(d.usd)}</td><td>${d.dist > 0 ? '+' : ''}${d.dist.toFixed(2)}%</td><td>${fmtMin(d.eat) || '—'}</td><td>${fmtMin(d.age / 60000)}</td></tr>`).join('')}
      </tbody></table>`;
  }

  const hit = (e) => {
    const r = canvas.getBoundingClientRect();
    const mx = e.clientX - r.left, my = e.clientY - r.top;
    let best = null;
    for (const p of points) {
      const dd = Math.hypot(p.x - mx, p.y - my);
      if (dd <= p.r + 3 && (!best || dd < best.dd)) best = { p, dd };
    }
    return { best: best?.p, mx, my };
  };
  canvas.addEventListener('mousemove', (e) => {
    const { best, mx, my } = hit(e);
    if (!best) { tip.style.display = 'none'; return; }
    const d = best.d;
    tip.innerHTML = `<b>${baseOf(d.s)}</b> · ${d.side === 'bid' ? '<span class="up">покупка</span>' : '<span class="down">продажа</span>'}<br>
      ${fmtUsd(d.usd)} на ${fmtPrice(d.price)} (${d.dist > 0 ? '+' : ''}${d.dist.toFixed(2)}%)<br>разъедание ${fmtMin(d.eat) || '—'} · стоит ${fmtMin(d.age / 60000)}`;
    tip.style.display = 'block';
    tip.style.left = Math.min(mx + 14, canvas.clientWidth - 220) + 'px';
    tip.style.top = my + 14 + 'px';
  });
  canvas.addEventListener('mouseleave', () => { tip.style.display = 'none'; });
  canvas.addEventListener('click', (e) => { const { best } = hit(e); if (best) openCoin(best.d.s); });
  $('d-table').addEventListener('click', (e) => { const tr = e.target.closest('tr[data-s]'); if (tr) openCoin(tr.dataset.s); });
  for (const r of ['d-min', 'd-dist', 'd-nobig']) $(r).addEventListener('change', () => { draw(); renderTable(); });
  onTheme(() => draw());
  on('densities', () => { draw(); renderTable(); });
  new ResizeObserver(() => draw()).observe(canvas);

  return {
    show() { visible = true; draw(); renderTable(); },
    hide() { visible = false; },
  };
}
