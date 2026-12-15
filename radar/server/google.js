// Вход через Google (OAuth 2.0, Authorization Code + PKCE). Ключи — Client ID и Client Secret из Google Cloud,
// их вводит администратор в настройках. Адрес возврата: <адрес радара>/api/auth/google/callback.
import crypto from 'node:crypto';

const AUTH_URL = process.env.GOOGLE_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token';
const ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);
const TTL = 10 * 60e3;
export const OAUTH_COOKIE = 'radar_oauth';
const b64url = (buf) => Buffer.from(buf).toString('base64url');
const err = (message, code = 400) => Object.assign(new Error(message), { code });

export class Google {
  constructor(getCfg) {
    this.getCfg = getCfg; // () → { clientId, secret }
    this.pending = new Map(); // state → { verifier, mode, uid, created, redirect, lang }
  }

  ready() { const g = this.getCfg() || {}; return !!(g.clientId && g.secret); }

  /** Адрес возврата — тот, по которому открыт радар (его нужно добавить в Google Cloud). */
  static redirectUri(origin) { return `${origin}/api/auth/google/callback`; }

  /** Ссылка на страницу входа Google. mode: 'login' | 'link' (привязать к аккаунту uid). */
  start(origin, mode, uid = null, lang = 'ru') {
    if (!this.ready()) throw err('Вход через Google ещё не настроен администратором.', 503);
    const now = Date.now();
    for (const [k, p] of this.pending) if (now - p.created > TTL) this.pending.delete(k);
    const state = b64url(crypto.randomBytes(24));
    const verifier = b64url(crypto.randomBytes(32));
    const redirect = Google.redirectUri(origin);
    this.pending.set(state, { verifier, mode, uid, created: now, redirect, lang });
    const url = new URL(AUTH_URL);
    url.search = new URLSearchParams({
      client_id: this.getCfg().clientId, redirect_uri: redirect, response_type: 'code', scope: 'openid email profile',
      state, code_challenge: b64url(crypto.createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256',
      prompt: 'select_account',
    });
    return { url: url.href, state };
  }

  /** Возврат от Google: проверка state (и что он из этого же браузера), обмен кода на данные аккаунта. */
  async finish(params, cookieState) {
    const state = params.get('state') || '';
    const p = this.pending.get(state);
    this.pending.delete(state);
    if (!p || Date.now() - p.created > TTL || !cookieState || cookieState !== state) throw err('Ссылка входа через Google устарела — попробуйте ещё раз.', 400);
    if (params.get('error')) throw err(params.get('error') === 'access_denied' ? 'Вход через Google отменён.' : 'Google: ' + params.get('error'), 400);
    const { clientId, secret } = this.getCfg();
    const r = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: params.get('code') || '', client_id: clientId, client_secret: secret, redirect_uri: p.redirect,
        grant_type: 'authorization_code', code_verifier: p.verifier,
      }),
      signal: AbortSignal.timeout(15000),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok || !body.id_token) throw err('Google не подтвердил вход: ' + (body.error_description || body.error || 'HTTP ' + r.status), 502);
    // id_token получен напрямую от Google по HTTPS — подпись можно не проверять, но поля проверяем.
    let claims;
    try { claims = JSON.parse(Buffer.from(body.id_token.split('.')[1], 'base64url').toString('utf8')); } catch { throw err('Google прислал непонятный ответ.', 502); }
    if (!ISSUERS.has(claims.iss) || claims.aud !== clientId || !(claims.exp * 1000 > Date.now()) || !claims.sub) throw err('Google прислал неверный ответ.', 502);
    return {
      mode: p.mode, uid: p.uid,
      profile: { provider: 'google', id: String(claims.sub), email: claims.email || null, emailVerified: claims.email_verified === true || claims.email_verified === 'true', name: claims.name || [claims.given_name, claims.family_name].filter(Boolean).join(' '), lang: p.lang },
    };
  }
}
