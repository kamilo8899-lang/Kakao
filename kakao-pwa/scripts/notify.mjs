// Wysyła powiadomienie push na iPhone'a, gdy update.mjs wykrył zmianę sygnału (albo w trybie testowym).
// Wymaga sekretów GitHub: PUSH_SUBSCRIPTION (z aplikacji) i VAPID_PRIVATE_KEY (z pliku dostarczonego osobno).
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import webpush from 'web-push';

export const VAPID_PUBLIC = 'BCfSbjg5zeANFMxuvG4WePtJkOgnXl84b0RbTWjlcPEoHvJKD28xpWoUK7zLzOK5EBQuBT7QBntfE9IiWB5CrL0';

// Kategorie powiadomień (wybierane w aplikacji, zapisane w polu prefs sekretu PUSH_SUBSCRIPTION)
export const CATS = { kakao: 'Kakao', kawa: 'Kawa', cukier: 'Cukier', ropa: 'Ropa', gaz: 'Gaz', ant: 'Anthropic', okazje_gpw: 'Okazje – spółki GPW', okazje_sur: 'Okazje – surowce',
  ruch_kakao: 'Kakao – ruch ±2%', ruch_kawa: 'Kawa – ruch ±2%', ruch_cukier: 'Cukier – ruch ±2%', ruch_ropa: 'Ropa – ruch ±2%', ruch_gaz: 'Gaz – ruch ±2%', tydzien: 'Podsumowanie tygodnia' };

const URLS = { kakao: './#kakao', kawa: './#kawa', cukier: './#cukier', ropa: './#ropa', gaz: './#gaz', ant: 'ant.html', okazje_gpw: 'okazje.html', okazje_sur: 'okazje.html',
  ruch_kakao: './#kakao', ruch_kawa: './#kawa', ruch_cukier: './#cukier', ruch_ropa: './#ropa', ruch_gaz: './#gaz', tydzien: 'pulpit.html' };

export async function payload(test, prefs) {
  if (test) return { title: 'Notowania: test powiadomień', body: 'Powiadomienia działają.' + (Array.isArray(prefs) ? ' Wybrane: ' + (prefs.map(c => CATS[c] || c).join(', ') || 'żadne') + '.' : ' Dostaniesz wiadomość, gdy model zmieni sygnał.') };
  let raw; try { raw = JSON.parse(await readFile(join(tmpdir(), 'kakao-notify.json'), 'utf8')); } catch { return null; }
  return compose(raw, prefs);
}
// Łączy części w jedno powiadomienie, pomijając kategorie wyłączone w aplikacji (brak prefs = wszystkie).
export function compose(raw, prefs) {
  if (!raw) return null;
  if (!raw.parts) return raw.title ? raw : null;               // stary format
  const parts = raw.parts.filter(p => !Array.isArray(prefs) || prefs.includes(p.cat) || p.cat === 'inne');
  if (!parts.length) return null;
  if (parts.length === 1) return { title: parts[0].title, body: parts[0].body, at: raw.at, url: URLS[parts[0].cat] || './' };
  return { title: 'Notowania: ' + parts.map(p => p.short).join(', '), body: parts.map(p => p.body).join(' '), at: raw.at, url: './' };
}

// Usuwa typowe błędy przy wklejaniu: spacje, nowe linie, cudzysłowy dookoła.
const clean = s => (s || '').trim().replace(/^["'`]+|["'`]+$/g, '').trim();

// Sprawdza sekrety i zwraca listę problemów (bez ujawniania ich treści w logu).
export function check(subRaw, privRaw) {
  const problems = [], priv = clean(privRaw).replace(/=+$/, ''), subS = clean(subRaw);
  const keyLike = s => /^[A-Za-z0-9_-]{43}$/.test(s);
  let sub = null;
  if (!keyLike(priv)) {
    if (priv.startsWith('{')) problems.push('VAPID_PRIVATE_KEY zawiera subskrypcję z aplikacji – sekrety są zamienione miejscami.');
    else problems.push(`VAPID_PRIVATE_KEY ma niepoprawny format: ${priv.length} znaków, oczekiwano 43 znaków (litery, cyfry, - i _). Wklej dokładnie zawartość pliku VAPID_PRIVATE_KEY.txt.`);
  }
  try {
    sub = JSON.parse(subS);
    if (!sub.endpoint || !sub.keys?.p256dh || !sub.keys?.auth) { problems.push('PUSH_SUBSCRIPTION nie ma pól endpoint/keys – skopiuj tekst z aplikacji przyciskiem Kopiuj.'); sub = null; }
  } catch {
    if (keyLike(subS)) problems.push('PUSH_SUBSCRIPTION zawiera klucz z pliku VAPID_PRIVATE_KEY.txt – sekrety są zamienione miejscami.');
    else problems.push(`PUSH_SUBSCRIPTION nie jest poprawnym tekstem z aplikacji (${subS.length} znaków; powinien zaczynać się od {"endpoint": i kończyć klamrą }).`);
  }
  return { problems, priv, sub };
}

async function main() {
  const test = process.env.TEST_PUSH === 'true';
  if (!process.env.PUSH_SUBSCRIPTION || !process.env.VAPID_PRIVATE_KEY) { console.log('Brak sekretów PUSH_SUBSCRIPTION / VAPID_PRIVATE_KEY – pomijam powiadomienie.'); return; }
  if (!test && !(await payload(false, null))) { console.log('Sygnał bez zmian – brak powiadomienia.'); return; }
  const { problems, priv, sub } = check(process.env.PUSH_SUBSCRIPTION, process.env.VAPID_PRIVATE_KEY);
  if (problems.length) { problems.forEach(p => console.error('Błąd: ' + p)); process.exitCode = 1; return; }
  const prefs = Array.isArray(sub.prefs) ? sub.prefs : null;
  const msg = await payload(test, prefs);
  if (!msg) { console.log('Brak powiadomienia (bez zmian albo kategorie wyłączone w aplikacji).'); return; }
  console.log('Sekrety w poprawnym formacie. Usługa powiadomień:', new URL(sub.endpoint).host);
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'https://github.com', VAPID_PUBLIC, priv);
  try {
    const r = await webpush.sendNotification({ endpoint: sub.endpoint, keys: sub.keys }, JSON.stringify(msg), { TTL: 86400, urgency: 'high' });
    console.log('Wysłano powiadomienie:', msg.title, r.statusCode);
  } catch (e) {
    console.error('Błąd wysyłki:', e.statusCode, e.body || e.message);
    if (e.statusCode === 403) console.error('Klucz VAPID nie pasuje do subskrypcji – sprawdź VAPID_PRIVATE_KEY albo włącz powiadomienia w aplikacji ponownie i podmień PUSH_SUBSCRIPTION.');
    if (e.statusCode === 404 || e.statusCode === 410) console.error('Subskrypcja wygasła – włącz powiadomienia ponownie w aplikacji i podmień sekret PUSH_SUBSCRIPTION.');
    process.exitCode = 1;
  }
}
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) await main();
