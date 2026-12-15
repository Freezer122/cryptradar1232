// Клиент публичного API Binance USDⓈ-M Futures: REST с учётом лимитов веса и WebSocket с переподключением.
// Ключи API не нужны — только открытые рыночные данные.

const REST = 'https://fapi.binance.com';
const WS = {
  market: 'wss://fstream.binance.com/market/stream?streams=', // свечи, тикеры, фандинг
  public: 'wss://fstream.binance.com/public/stream?streams=', // стакан
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function klineWeight(limit) {
  return limit < 100 ? 1 : limit < 500 ? 2 : limit <= 1000 ? 5 : 10;
}

export function parseKline(k) {
  return { t: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[7], n: k[8] };
}

export class Binance {
  constructor({ budget = 1900 } = {}) {
    this.budget = budget;        // наш потолок веса в минуту (лимит биржи 2400)
    this.minute = 0;
    this.used = 0;               // вес, потраченный в текущей минуте
    this.queue = [];
    this.active = 0;
    this.pausedUntil = 0;
    this.stats = { requests: 0, errors: 0, lastError: '' };
  }

  usedWeight() {
    const m = Math.floor(Date.now() / 60000);
    return m === this.minute ? this.used : 0;
  }

  /** GET-запрос в очередь. priority: больше — раньше (графики пользователя важнее фоновой загрузки). */
  get(path, params = {}, weight = 1, priority = 0) {
    return new Promise((resolve, reject) => {
      this.queue.push({ path, params, weight, priority, resolve, reject, tries: 0 });
      this.queue.sort((a, b) => b.priority - a.priority);
      this.pump();
    });
  }

  async pump() {
    while (this.queue.length && this.active < 8) {
      const now = Date.now();
      if (now < this.pausedUntil) { setTimeout(() => this.pump(), this.pausedUntil - now + 5); return; }
      const m = Math.floor(now / 60000);
      if (m !== this.minute) { this.minute = m; this.used = 0; }
      const job = this.queue[0];
      // Срочным запросам (графики) оставляем запас сверх фонового бюджета.
      const cap = job.priority >= 10 ? 2250 : this.budget;
      if (this.used + job.weight > cap) {
        setTimeout(() => this.pump(), (m + 1) * 60000 - now + 50);
        return;
      }
      this.queue.shift();
      this.used += job.weight;
      this.active++;
      this.run(job).finally(() => { this.active--; this.pump(); });
    }
  }

  async run(job) {
    const qs = new URLSearchParams(job.params).toString();
    const url = `${REST}${job.path}${qs ? '?' + qs : ''}`;
    try {
      this.stats.requests++;
      const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
      const hdr = +res.headers.get('x-mbx-used-weight-1m');
      if (hdr && hdr > this.used) this.used = hdr;
      if (res.status === 429 || res.status === 418) {
        const wait = (+res.headers.get('retry-after') || 60) * 1000;
        this.pausedUntil = Date.now() + wait;
        console.warn(`Binance: превышен лимит (${res.status}), пауза ${wait / 1000} с`);
        throw new Error('rate limit ' + res.status);
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
      job.resolve(await res.json());
    } catch (e) {
      this.stats.errors++;
      this.stats.lastError = e.message;
      if (++job.tries < 3) {
        await sleep(1000 * job.tries);
        this.queue.push(job);
        this.queue.sort((a, b) => b.priority - a.priority);
      } else job.reject(e);
    }
  }

  exchangeInfo() { return this.get('/fapi/v1/exchangeInfo', {}, 1, 5); }
  tickers() { return this.get('/fapi/v1/ticker/24hr', {}, 40, 5); }
  premium() { return this.get('/fapi/v1/premiumIndex', {}, 10, 5); }
  async klines(symbol, interval, limit = 300, priority = 0, endTime = null) {
    const params = { symbol, interval, limit };
    if (endTime) params.endTime = endTime;
    const raw = await this.get('/fapi/v1/klines', params, klineWeight(limit), priority);
    return raw.map(parseKline);
  }
  depth(symbol, limit = 500, priority = 0) {
    const w = limit <= 50 ? 2 : limit <= 100 ? 5 : limit <= 500 ? 10 : 20;
    return this.get('/fapi/v1/depth', { symbol, limit }, w, priority);
  }
}

/** Управляемое WebSocket-подключение к комбинированному потоку с авто-переподключением. */
export class Stream {
  constructor(streams, onData, { base = 'market', name = 'stream', onReconnect } = {}) {
    this.streams = streams;
    this.onData = onData;
    this.base = base;
    this.name = name;
    this.onReconnect = onReconnect;
    this.connected = false;
    this.lastMsg = 0;
    this.closed = false;
    this.backoff = 1000;
    this.everConnected = false;
    this.connect();
    this.watchdog = setInterval(() => {
      if (this.connected && Date.now() - this.lastMsg > 90000) {
        console.warn(`[${this.name}] нет данных 90 с — переподключаюсь`);
        try { this.ws.close(); } catch {}
      }
    }, 30000);
  }

  connect() {
    if (this.closed) return;
    const ws = new WebSocket(WS[this.base] + this.streams.join('/'));
    this.ws = ws;
    ws.onopen = () => {
      this.connected = true;
      this.backoff = 1000;
      this.lastMsg = Date.now();
      if (this.everConnected && this.onReconnect) this.onReconnect();
      this.everConnected = true;
    };
    ws.onmessage = (e) => {
      this.lastMsg = Date.now();
      try {
        const m = JSON.parse(e.data);
        if (m.stream) this.onData(m.stream, m.data);
      } catch (err) { console.error(`[${this.name}]`, err.message); }
    };
    ws.onclose = () => {
      this.connected = false;
      if (this.closed) return;
      setTimeout(() => this.connect(), this.backoff);
      this.backoff = Math.min(this.backoff * 2, 30000);
    };
    ws.onerror = () => {};
  }

  close() {
    this.closed = true;
    clearInterval(this.watchdog);
    try { this.ws.close(); } catch {}
  }
}
