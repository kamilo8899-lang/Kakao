// Szybka aktualizacja (co ok. 30–60 min): bieżące kursy surowców (data/live.json) oraz akcje Anthropic (ANT)
// z notowaniami przed i po sesji. Modele i sygnały liczy raz dziennie update.mjs (z cen zamknięcia).
// Powiadomienia, gdy zmiana względem poprzedniego zamknięcia przekroczy kolejny próg (raz na próg dziennie, osobno w górę i w dół):
// ANT co 5%, surowce co 2% (od 09.12.2026).
// Od 20.12.2026 także: przebieg ostatniej sesji co 15 min (wykres dnia), krzywa terminowa kakao
// (ceny kolejnych kontraktów) i nagłówki wiadomości o rynku kakao (data/news.json, co ok. 2 godziny).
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
// krzywa terminowa: ceny kolejnych kontraktów i różnica między dwoma pierwszymi płynnymi (≥ 1000 kontraktów w 5 sesji)
const CURVE_IDS = ['kakao'], CURVE_VOL = 1000, MCODE = 'FGHJKMNQUVXZ';
export function buildCurve(pts, prevC, now) {
  const mi = s => { const y = 2000 + +s.slice(3, 5), m = MCODE.indexOf(s[2]); return y * 12 + m; };
  pts = pts.filter(p => p.price > 0).sort((a, b) => mi(a.sym) - mi(b.sym));
  const liq = pts.filter(p => p.vol >= CURVE_VOL);
  if (liq.length < 2) return prevC || null;
  const a = liq[0], b = liq[1], months = mi(b.sym) - mi(a.sym), spread = b.price / a.price - 1;
  const ann = spread * 12 / months, state = ann < -0.03 ? 'backwardation' : ann > 0.03 ? 'contango' : 'płaska';
  const tMax = Math.max(...pts.map(p => p.time)), day = new Date(tMax * 1000).toISOString().slice(0, 10);
  const hist = (prevC?.hist || []).filter(h => h[0] !== day).concat([[day, +(spread * 100).toFixed(2), a.sym.slice(2, 5), b.sym.slice(2, 5)]]).slice(-400);
  return { time: tMax, pts: pts.map(p => ({ m: p.sym.slice(2, 5), price: p.price, vol: p.vol, time: p.time })),
    front: a.sym.slice(2, 5), next: b.sym.slice(2, 5), months, spread: +spread.toFixed(4), ann: +ann.toFixed(4), state,
    far: +(liq.at(-1).price / a.price - 1).toFixed(4), farM: liq.at(-1).sym.slice(2, 5), hist };
}
// wiadomości o rynku kakao: wyszukiwanie Google News (RSS) – tylko nagłówki, źródło i link do artykułu
const NEWS = new URL('../data/news.json', import.meta.url), NEWS_EVERY = 2 * 36e5;
const NEWS_Q = 'cocoa (price OR prices OR futures OR grindings OR grind OR harvest OR arrivals OR "Ivory Coast" OR Ghana OR ICCO) when:14d';
const NEWS_TAGS = [['Wybrzeże Kości Słoniowej', /ivory coast|côte d|cote d|ivorian/i], ['Ghana', /ghana|cocobod/i], ['Przemiał', /grind/i],
  ['Pogoda', /weather|rain|drought|dry|el ni|la ni|harmattan/i], ['Zbiory i dostawy', /harvest|crop|arrival|output|production|deliver/i],
  ['Zapasy', /inventor|stocks|warehouse/i], ['Ceny', /price|futures|rall|slump|surge|climb|fall|drop|record/i]];
// tylko nagłówki o rynku (ceny, podaż, przemiał, kraje produkcji) – bez przepisów i ciekawostek o czekoladzie
const NEWS_MARKET = /price|futures|market|grind|harvest|crop|arrival|export|ICCO|ivory|côte|ghana|cocobod|nigeria|cameroon|ecuador|supply|deficit|surplus|inventor|stocks|weather|rain|drought|farmer|farmgate|tariff|trader|hedge|fund|bean|mid-crop|main crop|season/i;
const decode = s => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).trim();
export function parseNews(xml, now = Date.now()) {
  const out = [], seen = new Set();
  for (const it of xml.split('<item>').slice(1)) {
    const g = k => { const m = it.match(new RegExp('<' + k + '[^>]*>([\\s\\S]*?)</' + k + '>')); return m ? decode(m[1]) : ''; };
    let t = g('title'); const src = g('source'), link = g('link'), at = Date.parse(g('pubDate'));
    if (src && t.endsWith(' - ' + src)) t = t.slice(0, -(src.length + 3));
    if (!t || !/^https:\/\//.test(link) || !isFinite(at) || at > now + 36e5 || !/cocoa|cacao|chocolate/i.test(t)) continue;
    if (/overview|price today|futures price|stock price|\bquote\b|recipe|ranked|best hot|mixes|suppliers|top products|^cropped/i.test(t) || !NEWS_MARKET.test(t)) continue;
    const key = t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 60); if (seen.has(key)) continue; seen.add(key);
    out.push({ t, src, link, at: new Date(at).toISOString(), tags: NEWS_TAGS.filter(([, re]) => re.test(t)).map(([n]) => n).slice(0, 2) });
  }
  return out.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 25);
}
export async function updateNews(now = Date.now()) {
  let prev = null; try { prev = JSON.parse(await readFile(NEWS, 'utf8')); } catch {}
  if (prev && prev.query === NEWS_Q && prev.v === 2 && now - Date.parse(prev.updated) < NEWS_EVERY) return;
  const url = 'https://news.google.com/rss/search?q=' + encodeURIComponent(NEWS_Q) + '&hl=en-US&gl=US&ceid=US:en';
  const r = await fetchImpl(url, { headers: { 'User-Agent': 'Mozilla/5.0 (kakao-app)' } });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const items = parseNews(await r.text(), now);
  if (items.length < 3) throw new Error('za mało wiadomości (' + items.length + ')');
  await writeFile(NEWS, JSON.stringify({ updated: new Date(now).toISOString(), v: 2, source: 'Google News', query: NEWS_Q, items }));
  console.log('Zapisano news.json:', items.length, 'nagłówków');
}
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
  const items = { ...(prev.items || {}) }, curve = { ...(prev.curve || {}) }; let changed = false;
  for (const [id, sym] of Object.entries(LIVE_SYMS)) {
    try {
      // kontrakt z największym obrotem w ostatnich dniach (kontrakt „ciągły” w okresie dostawy prawie nie ma obrotu)
      let best = null; const pts = [], isC = CURVE_IDS.includes(id);
      for (const cs of [sym, ...liveCandidates(sym, Math.floor(now / DAY), isC ? 7 : 3)]) {
        try { const r = await chart('range=5d&interval=1d', cs), q = r.indicators?.quote?.[0] || {}, vol = (q.volume || []).reduce((a, v) => a + (v || 0), 0);
          if (r.meta?.regularMarketPrice != null && (!best || vol > best.vol)) best = { cs, r, vol };
          if (isC && cs !== sym && r.meta?.regularMarketPrice != null && r.meta.regularMarketTime * 1000 > now - 10 * DAY) pts.push({ sym: cs, price: r.meta.regularMarketPrice, time: r.meta.regularMarketTime, vol }); } catch {}
      }
      if (isC) { const c = buildCurve(pts, prev.curve?.[id], now); if (c && JSON.stringify(c) !== JSON.stringify(prev.curve?.[id])) { curve[id] = c; changed = true; } }
      if (!best) continue;
      const m = best.r.meta, q = best.r.indicators.quote[0], dOf = t => Math.floor((t + (m.gmtoffset ?? -18000)) / 86400);
      const closes = best.r.timestamp.map((t, i) => [dOf(t), q.close[i]]).filter(e => e[1] != null && e[0] < dOf(m.regularMarketTime));
      const it = { sym: best.cs, name: m.shortName || best.cs, price: m.regularMarketPrice, time: m.regularMarketTime, prev: closes.length ? closes.at(-1)[1] : null,
        high: m.regularMarketDayHigh ?? null, low: m.regularMarketDayLow ?? null };
      const was = items[id];
      if (!was || was.time !== it.time || was.price !== it.price || !was.intra) {
        // przebieg ostatniej sesji co 15 min (wykres dnia)
        try { const h = await chart('range=5d&interval=15m', best.cs), hq = h.indicators?.quote?.[0] || {}, ld = dOf(m.regularMarketTime);
          const pr = Math.pow(10, Math.max(2, (String(it.price).split('.')[1] || '').length));
          it.intra = (h.timestamp || []).map((t, i) => [t, hq.close?.[i]]).filter(e => e[1] != null && dOf(e[0]) === ld && e[0] <= m.regularMarketTime).map(([t, c]) => [t, Math.round(c * pr) / pr]);
          if (!it.intra.length || it.intra.at(-1)[0] < m.regularMarketTime) it.intra.push([m.regularMarketTime, it.price]);
        } catch (e) { console.error('intra', id, e.message); if (was?.intra && was.time && dOf(was.time) === dOf(it.time)) it.intra = was.intra; }
        items[id] = it; changed = true;
      }
    } catch (e) { console.error('live', id, e.message); }
  }
  if (!changed) { console.log('Kursy bieżące bez zmian'); return; }
  const mv = moveAlerts(items, prev.alerts);
  await writeFile(LIVE, JSON.stringify({ updated: new Date(now).toISOString(), items, alerts: mv.alerts, curve }));
  await addParts(mv.parts, new Date(now).toISOString());
  console.log('Zapisano live.json', Object.fromEntries(Object.entries(items).map(([k, v]) => [k, v.price])));
}

export async function main(now = Date.now()) {
  await updateLive(now).catch(e => console.error('live', e.message));
  await updateNews(now).catch(e => console.error('news', e.message));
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
