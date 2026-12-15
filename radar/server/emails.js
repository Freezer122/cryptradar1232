// Письма с кодом: регистрация, восстановление пароля, смена почты — на языке пользователя.
import { fmt } from './i18n.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const PURPOSE = {
  signup: ['Подтверждение регистрации', 'Вы регистрируетесь в Радаре. Введите этот код на странице регистрации:'],
  reset: ['Восстановление пароля', 'Вы запросили восстановление пароля в Радаре. Введите этот код, чтобы задать новый пароль:'],
  email: ['Подтверждение почты', 'Вы указали эту почту в своём аккаунте Радара. Введите этот код в настройках аккаунта:'],
};

export function codeEmail(purpose, code, lang = 'ru') {
  const [title, lead] = PURPOSE[purpose].map((s) => fmt(lang, s));
  const ttl = fmt(lang, 'Код действует 15 минут.');
  const ignore = fmt(lang, 'Если это были не вы — просто не обращайте внимания на письмо: без кода ничего не произойдёт.');
  const subject = fmt(lang, 'Код {0} — {1}', code, title);
  const text = `${title}\n\n${lead}\n\n${code}\n\n${ttl}\n${ignore}\n\n— ${fmt(lang, 'Радар')}`;
  const html = `<!DOCTYPE html><html><body style="margin:0;padding:24px;background:#0b0f17;font-family:Segoe UI,Arial,sans-serif;color:#dfe6f2">
<div style="max-width:440px;margin:0 auto;background:#131a26;border:1px solid #263247;border-radius:10px;padding:24px">
<div style="font-size:20px;font-weight:700;margin-bottom:14px">◉ ${esc(fmt(lang, 'Радар'))}</div>
<div style="font-size:16px;font-weight:600;margin-bottom:8px">${esc(title)}</div>
<div style="color:#9aa7bd;line-height:1.5;margin-bottom:18px">${esc(lead)}</div>
<div style="font-size:32px;font-weight:700;letter-spacing:8px;text-align:center;background:#0b0f17;border-radius:8px;padding:14px;margin-bottom:18px">${esc(code)}</div>
<div style="color:#9aa7bd;font-size:13px;line-height:1.5">${esc(ttl)}<br>${esc(ignore)}</div>
</div></body></html>`;
  return { subject, text, html };
}
