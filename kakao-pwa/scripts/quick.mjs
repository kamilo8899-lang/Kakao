// Szybka aktualizacja (co ok. 30–60 min): bieżące kursy surowców (data/live.json) oraz akcje Anthropic (ANT)
// z notowaniami przed i po sesji. Modele i sygnały liczy raz dziennie update.mjs (z cen zamknięcia).
// Powiadomienia, gdy zmiana względem poprzedniego zamknięcia przekroczy kolejny próg (raz na próg dziennie, osobno w górę i w dół):
// ANT co 5%, surowce co 2% (od 09.12.2026).
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const OUT = new URL('../data/ant.json', import.meta.url);
const SYM = 'ANT', STEP = 0.05, DAY = 864e5;

let fetchImpl = globalThis.fetch;
export function setFetch(f) { fetchImpl = f; }
async function chart(q, sym = SYM) {
  let err;
  for (const host of ['query1', 'query2']) for (let i = 0; i < 2; i++) {
    try {
      const r = await fetchImpl(`https://${host}.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?${q}`, { headers: { 'User-Agent': 'Mozilla/5.0 (kakao-app)' } });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return (await r.json()).chart.result[0];
    } catch (e) { err = e; await new Promise(s => setTimeout(s, 1500)); }
  }
  throw err;
}
const f2 = v => v.toFixed(2).replace('.', ',');
export function sessionOf(t, gmt) { const m = (((t + gmt) % 86400) + 86400) % 86400 / 60; return m < 570 ? 'przed sesją' : m < 960 ? 'sesja' : 'po sesji'; }

// bieżące kursy kontraktów (bez przeliczania modeli) – pokazywane w aplikacji jako „kurs bieżący”
const LIVE = new URL('../data/live.json', import.meta.url);
export const LIVE_SYMS = { kakao: 'CC=F', kawa: 'KC=F', cukier: 'SB=F', ropa: 'CL=F', gaz: 'NG=F' };
const LIVE_CONTRACTS = { 'CC=F': ['HKNUZ', '.NYB'], 'KC=F': ['HKNUZ', '.NYB'], 'SB=F': ['HKNV', '.NYB'] };
export function liveCandidates(sym, day, n = 3) {
  const c = LIVE_CONTRACTS[sym]; if (!c) return [];
  const d = new Date(day * DAY), out = []; let y = d.getUTCFullYear(), m = d.getUTCMonth();
  for (let k = 0; k < 24 && out.length < n; k++, m++) { if (m > 11) { m = 0; y++; } if (c[0].includes('FGHJKMNQUVXZ'[m])) out.push(sym.slice(0, 2) + 'FGHJKMNQUVXZ'[m] + String(y % 100).padStart(2, '0') + c[1]); }
  return out;
}
// części powiadomienia dopisywane do wspólnego pliku (notify.mjs łączy je i filtruje według wyboru w aplikacji)
async function addParts(parts, at) {
  if (!parts.length) return;
  const file = join(tmpdir(), 'kakao-notify.json');
  let old = null; try { old = JSON.parse(await readFile(file, 'utf8')); } catch {}
  await writeFile(file, JSON.stringify({ parts: [...(old?.parts || []), ...parts], at })).catch(() => {});
  console.log('Powiadomienie:', parts.map(p => p.short).join(', '));
}
// alerty ruchu kursu surowców: kolejne progi 2% od poprzedniego zamknięcia
const MOVE = 0.02, MOVE_INFO = { kakao: ['Kakao', 'USD/t', 0], kawa: ['Kawa', 'USc/lb', 2], cukier: ['Cukier', 'USc/lb', 2], ropa: ['Ropa WTI', 'USD/bbl', 2], gaz: ['Gaz ziemny', 'USD/MMBtu', 3] };
export function moveAlerts(items, alerts) {
  const parts = [], st = { ...(alerts || {}) };
  for (const [id, it] of Object.entries(items)) {
    const info = MOVE_INFO[id]; if (!info || !it?.prev || it.price == null) continue;
    const ch = it.price / it.prev - 1, lvl = Math.round(Math.trunc(ch / MOVE) * MOVE * 100) / 100;
    let a = st[id]; if (!a || a.ref !== it.prev || a.sym !== it.sym) a = { ref: it.prev, sym: it.sym, up: 0, dn: 0 };
    if ((lvl > 0 && lvl > a.up) || (lvl < 0 && lvl < a.dn)) {
      if (lvl > 0) a = { ...a, up: lvl }; else a = { ...a, dn: lvl };
      const [name, unit, dec] = info, fmt = v => v.toFixed(dec).replace('.', ','), pc = (ch > 0 ? '+' : '−') + Math.abs(ch * 100).toFixed(1).replace('.', ',') + '%';
      const hm = new Date(it.time * 1000).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Warsaw' });
      parts.push({ cat: 'ruch_' + id, title: `${name}: ${pc} od zamknięcia`, short: `${name} ${pc}`,
        body: `${name}: kurs ${fmt(it.price)} ${unit} (${pc}) wobec ${fmt(it.prev)} na poprzednim zamknięciu, notowanie z ${hm} (${it.name}).` });
    }
    st[id] = a;
  }
  return { parts, alerts: st };
}
export async function updateLive(now = Date.now()) {
  let prev = {}; try { prev = JSON.parse(await readFile(LIVE, 'utf8')); } catch {}
  const items = { ...(prev.items || {}) }; let changed = false;
  for (const [id, sym] of Object.entries(LIVE_SYMS)) {
    try {
      // kontrakt z największym obrotem w ostatnich dniach (kontrakt „ciągły” w okresie dostawy prawie nie ma obrotu)
      let best = null;
      for (const cs of [sym, ...liveCandidates(sym, Math.floor(now / DAY))]) {
        try { const r = await chart('range=5d&interval=1d', cs), q = r.indicators?.quote?.[0] || {}, vol = (q.volume || []).reduce((a, v) => a + (v || 0), 0);
          if (r.meta?.regularMarketPrice != null && (!best || vol > best.vol)) best = { cs, r, vol }; } catch {}
      }
      if (!best) continue;
      const m = best.r.meta, q = best.r.indicators.quote[0], dOf = t => Math.floor((t + (m.gmtoffset ?? -18000)) / 86400);
      const closes = best.r.timestamp.map((t, i) => [dOf(t), q.close[i]]).filter(e => e[1] != null && e[0] < dOf(m.regularMarketTime));
      const it = { sym: best.cs, name: m.shortName || best.cs, price: m.regularMarketPrice, time: m.regularMarketTime, prev: closes.length ? closes.at(-1)[1] : null,
        high: m.regularMarketDayHigh ?? null, low: m.regularMarketDayLow ?? null };
      const was = items[id];
      if (!was || was.time !== it.time || was.price !== it.price) { items[id] = it; changed = true; }
    } catch (e) { console.error('live', id, e.message); }
  }
  if (!changed) { console.log('Kursy bieżące bez zmian'); return; }
  const mv = moveAlerts(items, prev.alerts);
  await writeFile(LIVE, JSON.stringify({ updated: new Date(now).toISOString(), items, alerts: mv.alerts }));
  await addParts(mv.parts, new Date(now).toISOString());
  console.log('Zapisano live.json', Object.fromEntries(Object.entries(items).map(([k, v]) => [k, v.price])));
}

export async function main(now = Date.now()) {
  await updateLive(now).catch(e => console.error('live', e.message));
  let prev = {}; try { prev = JSON.parse(await readFile(OUT, 'utf8')); } catch {}
  const d = await chart('range=6mo&interval=1d'), h = await chart('range=5d&interval=60m&includePrePost=true');
  const m = d.meta, gmt = m.gmtoffset ?? -18000;
  const etDay = t => Math.floor((t + gmt) / 86400);
  const daily = d.timestamp.map((t, i) => [etDay(t), d.indicators.quote[0].close[i]]).filter(e => e[1] != null).map(([x, c]) => [x, +c.toFixed(2)]);
  const intra = h.timestamp.map((t, i) => [t, h.indicators.quote[0].close[i]]).filter(e => e[1] != null).map(([t, c]) => [t, +c.toFixed(2)]);
  let last = intra[intra.length - 1] || [m.regularMarketTime, m.regularMarketPrice];
  if (m.regularMarketTime > last[0]) last = [m.regularMarketTime, +m.regularMarketPrice.toFixed(2)];
  const lday = etDay(last[0]), session = sessionOf(last[0], gmt);
  const refRow = [...daily].reverse().find(r => r[0] < lday) || daily[0];
  const change = last[1] / refRow[1] - 1;
  if (prev.last && prev.last.time === last[0] && prev.last.price === last[1]) { console.log('ANT bez zmian'); return; }
  const rets = daily.slice(1).map((r, i) => Math.log(r[1] / daily[i][1]));
  const sd = rets.length >= 3 ? Math.sqrt(rets.reduce((a, x) => a + x * x, 0) / rets.length) : null;
  // powiadomienie przy przekroczeniu kolejnego progu 5% (w górę lub w dół) w danym dniu
  const lvl = Math.trunc(change / STEP) * STEP, dk = new Date(lday * DAY).toISOString().slice(0, 10);
  let alert = prev.alert && prev.alert.date === dk ? prev.alert : { date: dk, level: 0 };
  if (Math.abs(lvl) >= STEP && (Math.sign(lvl) !== Math.sign(alert.level) || Math.abs(lvl) > Math.abs(alert.level))) {
    alert = { date: dk, level: +lvl.toFixed(2) };
    const msg = { title: `Anthropic (ANT): ${change > 0 ? '+' : ''}${f2(change * 100)}%`, body: `Kurs ${f2(last[1])} USD (${session}) wobec ${f2(refRow[1])} USD na zamknięciu ${new Date(refRow[0] * DAY).toISOString().slice(0, 10).split('-').reverse().join('.')}.`, at: new Date(now).toISOString() };
    await addParts([{ cat: 'ant', title: msg.title, short: msg.title, body: msg.body }], msg.at);
  }
  const out = { updated: new Date(now).toISOString(), symbol: SYM, name: m.longName || 'Anthropic, PBC', exchange: m.fullExchangeName || 'Nasdaq', currency: m.currency || 'USD',
    firstTrade: m.firstTradeDate, gmtoffset: gmt, last: { price: last[1], time: last[0], session }, ref: { price: refRow[1], day: refRow[0] }, change,
    regular: { price: m.regularMarketPrice, time: m.regularMarketTime, high: m.regularMarketDayHigh, low: m.regularMarketDayLow, volume: m.regularMarketVolume },
    hi52: m.fiftyTwoWeekHigh, lo52: m.fiftyTwoWeekLow, sd, daily, intra, alert };
  await writeFile(OUT, JSON.stringify(out));
  console.log('Zapisano ant.json', { cena: last[1], zmiana: (change * 100).toFixed(2) + '%', sesja: session });
}
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) await main();
