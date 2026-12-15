// Отправка писем через SMTP (почтовый ящик, из которого радар шлёт коды): Gmail, Яндекс, Mail.ru или любой сервис рассылок.
// Без сторонних библиотек: SSL/TLS (порт 465) или STARTTLS (порт 587), вход AUTH PLAIN / LOGIN.
import net from 'node:net';
import tls from 'node:tls';
import crypto from 'node:crypto';

const LOCAL = /^(localhost|127\.\d+\.\d+\.\d+|::1)$/;
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const word = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`); // заголовок не на латинице — в base64 (RFC 2047)
const wrap = (s) => s.replace(/.{1,76}/g, '$&\r\n');

/** Настроена ли отправка почты. */
export const mailReady = (m) => !!(m && m.host && m.port && m.from);

class Smtp {
  constructor(socket, timeout) {
    this.timeout = timeout;
    this.queue = []; // ответы сервера, ещё не прочитанные
    this.waiting = null;
    this.attach(socket);
  }

  attach(socket) {
    if (this.socket) this.socket.removeAllListeners('data');
    this.socket = socket;
    let buf = '', lines = [];
    socket.setTimeout(this.timeout, () => socket.destroy(new Error('почтовый сервер не отвечает')));
    socket.on('data', (d) => {
      buf += d.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).replace(/\r$/, '');
        buf = buf.slice(i + 1);
        lines.push(line);
        if (/^\d{3}(?: |$)/.test(line)) { // последняя строка ответа: «250 OK» (а не «250-…»)
          this.push({ code: +line.slice(0, 3), text: lines.map((l) => l.slice(4)).join('\n') });
          lines = [];
        }
      }
    });
    socket.on('error', (e) => this.fail(e));
    socket.on('close', () => this.fail(new Error('почтовый сервер закрыл соединение')));
  }

  push(r) { if (this.waiting) { const w = this.waiting; this.waiting = null; w.resolve(r); } else this.queue.push(r); }
  fail(e) { this.error = e; if (this.waiting) { const w = this.waiting; this.waiting = null; w.reject(e); } }

  read() {
    if (this.queue.length) return Promise.resolve(this.queue.shift());
    if (this.error) return Promise.reject(this.error);
    return new Promise((resolve, reject) => { this.waiting = { resolve, reject }; });
  }

  async cmd(line, expect, hide) {
    this.socket.write(line + '\r\n');
    const r = await this.read();
    if (!expect.includes(r.code)) throw new Error(`${hide || line.split(' ')[0]}: ${r.code} ${r.text}`);
    return r;
  }
}

function open(cfg) {
  return new Promise((resolve, reject) => {
    const opts = { host: cfg.host, port: +cfg.port, servername: net.isIP(cfg.host) ? undefined : cfg.host };
    const s = cfg.secure === 'ssl' ? tls.connect(opts) : net.connect(opts);
    s.once(cfg.secure === 'ssl' ? 'secureConnect' : 'connect', () => resolve(s));
    s.once('error', reject);
  });
}

function upgrade(socket, host) {
  return new Promise((resolve, reject) => {
    const s = tls.connect({ socket, servername: net.isIP(host) ? undefined : host });
    s.once('secureConnect', () => resolve(s));
    s.once('error', reject);
  });
}

/**
 * Отправить письмо. cfg — настройки почты: { host, port, secure: 'ssl' | 'starttls' | 'none', user, pass, from, fromName }.
 * secure 'none' (без шифрования) разрешён только для сервера на этом же компьютере.
 */
export async function sendMail(cfg, { to, subject, text, html }) {
  if (!mailReady(cfg)) throw new Error('Почта не настроена');
  if (cfg.secure === 'none' && !LOCAL.test(cfg.host)) throw new Error('Без шифрования можно отправлять только через сервер на этом же компьютере');
  const socket = await open(cfg);
  const c = new Smtp(socket, 20000);
  try {
    const hello = await c.read();
    if (hello.code !== 220) throw new Error('почтовый сервер: ' + hello.text);
    const host = (cfg.from.split('@')[1] || 'localhost').replace(/[^a-z0-9.-]/gi, '');
    let ehlo = await c.cmd(`EHLO ${host}`, [250]);
    if (cfg.secure === 'starttls') {
      if (!/STARTTLS/i.test(ehlo.text)) throw new Error('сервер не поддерживает STARTTLS — выберите SSL/TLS (порт 465)');
      await c.cmd('STARTTLS', [220]);
      c.attach(await upgrade(c.socket, cfg.host));
      ehlo = await c.cmd(`EHLO ${host}`, [250]);
    }
    if (cfg.user) {
      if (/AUTH[ =][^\n]*PLAIN/i.test(ehlo.text)) await c.cmd(`AUTH PLAIN ${b64(`\0${cfg.user}\0${cfg.pass || ''}`)}`, [235], 'Вход в почту');
      else {
        await c.cmd('AUTH LOGIN', [334]);
        await c.cmd(b64(cfg.user), [334], 'Вход в почту');
        await c.cmd(b64(cfg.pass || ''), [235], 'Вход в почту');
      }
    }
    await c.cmd(`MAIL FROM:<${cfg.from}>`, [250]);
    await c.cmd(`RCPT TO:<${to}>`, [250, 251]);
    await c.cmd('DATA', [354]);
    const boundary = 'radar-' + crypto.randomBytes(8).toString('hex');
    const msg = [
      `From: ${cfg.fromName ? word(cfg.fromName) + ' ' : ''}<${cfg.from}>`,
      `To: <${to}>`,
      `Subject: ${word(subject)}`,
      `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
      `Message-ID: <${crypto.randomUUID()}@${host}>`,
      'MIME-Version: 1.0',
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
      '',
      `--${boundary}`, 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', wrap(b64(text)),
      `--${boundary}`, 'Content-Type: text/html; charset=utf-8', 'Content-Transfer-Encoding: base64', '', wrap(b64(html || text)),
      `--${boundary}--`, '',
    ].join('\r\n');
    await c.cmd(msg + '\r\n.', [250], 'Отправка письма');
    c.socket.write('QUIT\r\n');
    return { ok: true };
  } finally {
    setTimeout(() => c.socket.destroy(), 1000).unref();
  }
}
