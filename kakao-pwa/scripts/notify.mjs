// Wysyła powiadomienie push na iPhone'a, gdy update.mjs wykrył zmianę sygnału (albo w trybie testowym).
// Wymaga sekretów GitHub: PUSH_SUBSCRIPTION (z aplikacji) i VAPID_PRIVATE_KEY (z pliku dostarczonego osobno).
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import webpush from 'web-push';

export const VAPID_PUBLIC = 'BCfSbjg5zeANFMxuvG4WePtJkOgnXl84b0RbTWjlcPEoHvJKD28xpWoUK7zLzOK5EBQuBT7QBntfE9IiWB5CrL0';

export async function payload(test) {
  if (test) return { title: 'Kakao: test powiadomień', body: 'Powiadomienia działają. Dostaniesz wiadomość, gdy model zmieni sygnał.' };
  try { return JSON.parse(await readFile(join(tmpdir(), 'kakao-notify.json'), 'utf8')); } catch { return null; }
}

async function main() {
  const sub = process.env.PUSH_SUBSCRIPTION, priv = process.env.VAPID_PRIVATE_KEY, test = process.env.TEST_PUSH === 'true';
  if (!sub || !priv) { console.log('Brak sekretów PUSH_SUBSCRIPTION / VAPID_PRIVATE_KEY – pomijam powiadomienie.'); return; }
  const msg = await payload(test);
  if (!msg) { console.log('Sygnał bez zmian – brak powiadomienia.'); return; }
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'https://github.com', VAPID_PUBLIC, priv.trim());
  try {
    const r = await webpush.sendNotification(JSON.parse(sub), JSON.stringify(msg), { TTL: 86400, urgency: 'high' });
    console.log('Wysłano powiadomienie:', msg.title, r.statusCode);
  } catch (e) {
    console.error('Błąd wysyłki:', e.statusCode, e.body || e.message);
    if (e.statusCode === 404 || e.statusCode === 410) console.error('Subskrypcja wygasła – włącz powiadomienia ponownie w aplikacji i podmień sekret PUSH_SUBSCRIPTION.');
    process.exitCode = 1;
  }
}
await main();
