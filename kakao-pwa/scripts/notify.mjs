// Wysyła powiadomienie push na iPhone'a, gdy update.mjs wykrył zmianę sygnału (albo w trybie testowym).
// Wymaga sekretów GitHub: PUSH_SUBSCRIPTION (z aplikacji) i VAPID_PRIVATE_KEY (z pliku dostarczonego osobno).
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import webpush from 'web-push';

export const VAPID_PUBLIC = 'BCfSbjg5zeANFMxuvG4WePtJkOgnXl84b0RbTWjlcPEoHvJKD28xpWoUK7zLzOK5EBQuBT7QBntfE9IiWB5CrL0';

export async function payload(test) {
  if (test) return { title: 'Notowania: test powiadomień', body: 'Powiadomienia działają. Dostaniesz wiadomość, gdy model zmieni sygnał.' };
  try { return JSON.parse(await readFile(join(tmpdir(), 'kakao-notify.json'), 'utf8')); } catch { return null; }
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
  const msg = await payload(test);
  if (!msg) { console.log('Sygnał bez zmian – brak powiadomienia.'); return; }
  const { problems, priv, sub } = check(process.env.PUSH_SUBSCRIPTION, process.env.VAPID_PRIVATE_KEY);
  if (problems.length) { problems.forEach(p => console.error('Błąd: ' + p)); process.exitCode = 1; return; }
  console.log('Sekrety w poprawnym formacie. Usługa powiadomień:', new URL(sub.endpoint).host);
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'https://github.com', VAPID_PUBLIC, priv);
  try {
    const r = await webpush.sendNotification(sub, JSON.stringify(msg), { TTL: 86400, urgency: 'high' });
    console.log('Wysłano powiadomienie:', msg.title, r.statusCode);
  } catch (e) {
    console.error('Błąd wysyłki:', e.statusCode, e.body || e.message);
    if (e.statusCode === 403) console.error('Klucz VAPID nie pasuje do subskrypcji – sprawdź VAPID_PRIVATE_KEY albo włącz powiadomienia w aplikacji ponownie i podmień PUSH_SUBSCRIPTION.');
    if (e.statusCode === 404 || e.statusCode === 410) console.error('Subskrypcja wygasła – włącz powiadomienia ponownie w aplikacji i podmień sekret PUSH_SUBSCRIPTION.');
    process.exitCode = 1;
  }
}
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) await main();
