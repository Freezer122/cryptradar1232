// Стакан выбранной монеты в реальном времени (20 уровней с каждой стороны, обновление 100 мс).
import { fmtPrice, fmtUsd } from '/shared/indicators.js';

export class OrderBook {
  constructor(el) {
    this.el = el;
    this.bids = [];
    this.asks = [];
  }

  setSymbol(sym) {
    if (sym === this.sym && this.ws) return;
    this.stop();
    this.sym = sym;
    this.bids = [];
    this.asks = [];
    this.el.innerHTML = '<div class="empty">Подключаюсь к стакану…</div>';
    const ws = new WebSocket(`wss://fstream.binance.com/public/stream?streams=${sym.toLowerCase()}@depth20@100ms`);
    this.ws = ws;
    ws.onmessage = (e) => {
      const d = JSON.parse(e.data).data;
      if (!d) return;
      this.bids = d.b;
      this.asks = d.a;
      if (!this.raf) this.raf = setTimeout(() => { this.raf = null; this.render(); }, 250);
    };
    ws.onclose = () => { if (this.ws === ws) setTimeout(() => this.ws === ws && (this.ws = null, this.setSymbol(sym)), 2000); };
  }

  stop() {
    if (this.ws) { const w = this.ws; this.ws = null; w.onclose = null; try { w.close(); } catch {} }
    clearTimeout(this.raf);
    this.raf = null;
  }

  render() {
    if (!this.el.isConnected) return;
    const rows = (list, side) => list.map(([p, q]) => ({ p: +p, q: +q, usd: +p * +q, side }));
    const asks = rows(this.asks.slice(0, 16), 'ask').reverse();
    const bids = rows(this.bids.slice(0, 16), 'bid');
    const all = [...asks, ...bids];
    if (!all.length) return;
    const max = Math.max(...all.map((r) => r.usd));
    const avg = all.reduce((s, r) => s + r.usd, 0) / all.length;
    const big = Math.max(avg * 4, 50000);
    const row = (r) => `<div class="book-row ${r.side} ${r.usd >= big ? 'big' : ''}">
        <div class="bar" style="width:${((r.usd / max) * 100).toFixed(1)}%"></div>
        <span>${fmtPrice(r.p)}</span><span>${r.q < 10 ? r.q.toFixed(3) : r.q.toFixed(0)}</span><span>${fmtUsd(r.usd)}</span></div>`;
    const bestA = asks[asks.length - 1]?.p, bestB = bids[0]?.p;
    const spread = bestA && bestB ? ((bestA - bestB) / bestB) * 100 : 0;
    this.el.innerHTML = `<div class="book">
      <div class="book-head"><span>Цена</span><span>Кол-во</span><span>Сумма</span></div>
      ${asks.map(row).join('')}
      <div class="book-mid"><span>${fmtPrice((bestA + bestB) / 2)}</span><span class="muted">спред ${spread.toFixed(3)}%</span></div>
      ${bids.map(row).join('')}
      <div class="muted" style="padding:8px">Жёлтым — заявки крупнее среднего в 4+ раза.</div>
    </div>`;
  }
}
