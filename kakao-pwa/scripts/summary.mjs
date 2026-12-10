// Podsumowanie tygodnia (od 10.12.2026): w sobotę po aktualizacji danych zapisuje data/podsumowanie.json
// i dopisuje część powiadomienia (kategoria „tydzien”). Raz na tydzień; SUMMARY_FORCE=true wymusza utworzenie.
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DAY = 864e5;
const COM = [['kakao', 'Kakao', 'data.json'], ['kawa', 'Kawa', 'kawa.json'], ['cukier', 'Cukier', 'cukier.json'], ['ropa', 'Ropa', 'ropa.json'], ['gaz', 'Gaz', 'gaz.json']];
const dPL = s => s.slice(0, 10).split('-').reverse().join('.');
const pct = v => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v * 100).toFixed(1).replace('.', ',') + '%';
const weekKey = day => Math.floor((day + 3) / 7); // tydzień od poniedziałku (dni od 1970-01-01)

// zmiana z ostatniego tygodnia: ostatnie zamknięcie wobec ostatniego zamknięcia sprzed 7 dni
export function weekChange(rows) {
  if (!rows?.length) return null;
  const [d, c] = rows.at(-1), prev = [...rows].reverse().find(r => r[0] <= d - 7);
  return prev ? c / prev[1] - 1 : null;
}

export function build(files, now = Date.now()) {
  const today = Math.floor(now / DAY), lines = [], sig = [], moves = [];
  let from = null, settled = 0, hits = 0;
  for (const [id, name] of COM) {
    const J = files[id]; if (!J?.price?.rows) continue;
    const S = J.cot?.signal, n = S && S.enabled !== false ? S.next : null;
    if (n) { sig.push(`${name} ${n.label}`); from = from || n.from; }
    const w = weekChange(J.price.rows); if (w != null) moves.push([name, w]);
    for (const e of J.journal || []) if (e.exit != null && e.pos && e.exitDate && Date.parse(e.exitDate) / DAY > today - 8) { settled++; if (e.hit) hits++; }
  }
  if (files.ant?.daily?.length) { const w = weekChange(files.ant.daily); if (w != null) moves.push(['Anthropic', w]); }
  if (sig.length) lines.push(`Sygnały na nowy tydzień${from ? ' (od zamknięcia ' + dPL(from) + ')' : ''}: ${sig.join(', ')} (kakao – model sprawdzony, pozostałe eksperymentalne).`);
  if (moves.length) lines.push('Tydzień: ' + moves.map(([n, w]) => `${n.toLowerCase() === 'anthropic' ? 'Anthropic' : n.toLowerCase()} ${pct(w)}`).join(', ') + '.');
  const U = (files.okazje?.universe || []).filter(u => u.group === 'akcje' && u.w1 != null).sort((a, b) => b.w1 - a.w1);
  if (U.length >= 2) lines.push(`GPW (tydzień): najmocniej ${U[0].name} ${pct(U[0].w1)}, najsłabiej ${U.at(-1).name} ${pct(U.at(-1).w1)}.`);
  lines.push(settled ? `Dziennik: rozliczone pozycje w tym tygodniu: ${settled}, trafne: ${hits}.` : 'Dziennik: w tym tygodniu bez rozliczonych pozycji.');
  return { week: weekKey(today), created: new Date(now).toISOString(), title: 'Podsumowanie tygodnia', lines, body: lines.join(' ') };
}

async function main() {
  const now = Date.now(), d = new Date(now), force = process.env.SUMMARY_FORCE === 'true';
  const OUT = new URL('../data/podsumowanie.json', import.meta.url);
  let prev = null; try { prev = JSON.parse(await readFile(OUT, 'utf8')); } catch {}
  const day = Math.floor(now / DAY);
  // sobota od 8:00 UTC (po porannej aktualizacji i ewentualnie opóźnionym raporcie CFTC) albo niedziela
  const due = (d.getUTCDay() === 6 && d.getUTCHours() >= 8) || d.getUTCDay() === 0;
  if (!force && (!due || prev?.week === weekKey(day))) { console.log('Podsumowanie tygodnia: nie teraz.'); return; }
  const read = async f => { try { return JSON.parse(await readFile(new URL('../data/' + f, import.meta.url), 'utf8')); } catch { return null; } };
  const files = { ant: await read('ant.json'), okazje: await read('okazje.json') };
  for (const [id, , f] of COM) files[id] = await read(f);
  const S = build(files, now);
  await writeFile(OUT, JSON.stringify(S));
  const file = join(tmpdir(), 'kakao-notify.json');
  let old = null; try { old = JSON.parse(await readFile(file, 'utf8')); } catch {}
  await writeFile(file, JSON.stringify({ parts: [...(old?.parts || []), { cat: 'tydzien', title: S.title, short: 'podsumowanie tygodnia', body: S.body }], at: S.created }));
  console.log('Podsumowanie tygodnia:', S.body);
}
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) await main();
