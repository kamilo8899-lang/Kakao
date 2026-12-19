// Skaner okazji: surowce (21) i duże spółki z GPW (29). Uruchamiany codziennie po update.mjs.
// 1) Sygnały sprawdzone w teście i eksperymentalne – z plików data/*.json (modele liczy update.mjs).
// 2) Ustawienia techniczne (bez potwierdzonej skuteczności): wybicia 52 tyg., RSI, średnia 200 sesji,
//    złoty/krzyż śmierci, skok obrotu. Dla każdego ustawienia liczona jest historia: co działo się
//    w kolejnych 20 sesjach po podobnych sytuacjach (od 2015 r.), osobno dla surowców i akcji.
// Wynik: data/okazje.json. Powiadomienie o nowych okazjach dopisywane do wspólnego pliku powiadomień.
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DAY = 864e5, MIN_VOL = 1000, FWD = 20, FROM = '2014-01-01', STUDY_FROM = '2015-01-01';
const OUT = new URL('../data/okazje.json', import.meta.url), DATA = new URL('../data/', import.meta.url);
const dayOf = ms => Math.floor(ms / DAY), iso = d => new Date(d * DAY).toISOString().slice(0, 10);

export const COMMODITIES = {
  kakao: ['Kakao', 'CC=F', 'USD/t'], kawa: ['Kawa arabika', 'KC=F', 'USc/lb'], cukier: ['Cukier nr 11', 'SB=F', 'USc/lb'],
  ropa: ['Ropa WTI', 'CL=F', 'USD/bbl'], gaz: ['Gaz ziemny', 'NG=F', 'USD/MMBtu'], zloto: ['Złoto', 'GC=F', 'USD/oz'],
  srebro: ['Srebro', 'SI=F', 'USD/oz'], miedz: ['Miedź', 'HG=F', 'USD/lb'], platyna: ['Platyna', 'PL=F', 'USD/oz'],
  pszenica: ['Pszenica (Chicago)', 'ZW=F', 'USc/bu'], pszenica_hrw: ['Pszenica HRW (Kansas)', 'KE=F', 'USc/bu'],
  kukurydza: ['Kukurydza', 'ZC=F', 'USc/bu'], soja: ['Soja', 'ZS=F', 'USc/bu'], olej_sojowy: ['Olej sojowy', 'ZL=F', 'USc/lb'],
  sruta_sojowa: ['Śruta sojowa', 'ZM=F', 'USD/t krótka'], bawelna: ['Bawełna', 'CT=F', 'USc/lb'], bydlo: ['Bydło', 'LE=F', 'USc/lb'],
  wieprzowina: ['Wieprzowina', 'HE=F', 'USc/lb'], olej_opalowy: ['Olej opałowy', 'HO=F', 'USD/gal'], benzyna: ['Benzyna RBOB', 'RB=F', 'USD/gal'],
  sok_pomaranczowy: ['Sok pomarańczowy', 'OJ=F', 'USc/lb'] };
export const STOCKS = {
  PKN: 'Orlen', PKO: 'PKO BP', PZU: 'PZU', PEO: 'Pekao', KGH: 'KGHM', LPP: 'LPP', ALE: 'Allegro', CDR: 'CD Projekt', DNP: 'Dino',
  MBK: 'mBank', OPL: 'Orange Polska', PGE: 'PGE', KTY: 'Grupa Kęty', BDX: 'Budimex', ALR: 'Alior Bank', JSW: 'JSW', CPS: 'Cyfrowy Polsat',
  KRU: 'Kruk', PCO: 'Pepco', ZAB: 'Żabka', TPE: 'Tauron', ENA: 'Enea', ACP: 'Asseco Poland', MIL: 'Bank Millennium', XTB: 'XTB',
  ING: 'ING Bank Śląski', ASB: 'Asbis', BFT: 'Benefit Systems', GPW: 'GPW' };
// kontrakty terminowe: miesiące notowań (do przejścia na aktywny kontrakt, gdy „ciągły” jest w okresie dostawy)
const ALL = 'FGHJKMNQUVXZ';
const CONTRACTS = { CC: ['HKNUZ', '.NYB'], KC: ['HKNUZ', '.NYB'], SB: ['HKNV', '.NYB'], CT: ['HKNVZ', '.NYB'], OJ: ['FHKNUX', '.NYB'],
  ZW: ['HKNUZ', '.CBT'], KE: ['HKNUZ', '.CBT'], ZC: ['HKNUZ', '.CBT'], ZS: ['FHKNQUX', '.CBT'], ZL: ['FHKNQUVZ', '.CBT'], ZM: ['FHKNQUVZ', '.CBT'],
  LE: ['GJMQVZ', '.CME'], HE: ['GJKMNQVZ', '.CME'], CL: [ALL, '.NYM'], NG: [ALL, '.NYM'], HO: [ALL, '.NYM'], RB: [ALL, '.NYM'],
  GC: ['GJMQVZ', '.CMX'], SI: ['HKNUZ', '.CMX'], HG: ['HKNUZ', '.CMX'], PL: ['FJNV', '.NYM'] };
const MCODE = 'FGHJKMNQUVXZ';
// wynik testu filtra trendu dla akcji (badanie 07.12.2026, 29 spółek, koszt 0,2% za zmianę, tydzień)
export const STOCK_TREND_TEST = { rule: 'kurs powyżej średniej z 26 tygodni', sel: { ann: 0.111, dd: -0.21, sharpe: 0.97, bh: 0.127, bhDd: -0.40, bhSharpe: 0.63 },
  hold: { ann: 0.225, dd: -0.10, sharpe: 1.71, bh: 0.363, bhDd: -0.10, bhSharpe: 1.91 } };

let fetchImpl = globalThis.fetch;
export function setFetch(f) { fetchImpl = f; }
async function getJSON(url) {
  let err;
  for (let i = 0; i < 3; i++) {
    try { const r = await fetchImpl(url, { headers: { 'User-Agent': 'Mozilla/5.0 (kakao-app)', Accept: 'application/json' } }); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); }
    catch (e) { err = e; await new Promise(s => setTimeout(s, 1500 * (i + 1))); }
  }
  throw err;
}
async function yahoo(sym, fromDay) {
  const path = `/v8/finance/chart/${encodeURIComponent(sym)}?period1=${fromDay * 86400}&period2=${Math.floor(Date.now() / 1000) + 86400}&interval=1d`;
  let j; try { j = await getJSON('https://query1.finance.yahoo.com' + path); } catch { j = await getJSON('https://query2.finance.yahoo.com' + path); }
  const r = j.chart.result[0], q = r.indicators.quote[0], ac = r.indicators.adjclose?.[0]?.adjclose;
  const rows = r.timestamp.map((t, i) => ({ day: dayOf(t * 1000 + 6 * 3600e3), c: q.close[i], a: ac?.[i] ?? q.close[i], v: q.volume?.[i] ?? 0 }));
  // ostatnia sesja bywa bez kursu zamknięcia (jest tylko w meta.regularMarketPrice) – uzupełniamy ją
  const L = rows.at(-1), m = r.meta || {};
  if (L && L.c == null && m.regularMarketPrice != null && m.regularMarketTime && Math.floor(m.regularMarketTime / 86400) === L.day) { L.c = m.regularMarketPrice; L.a = m.regularMarketPrice; }
  // przed 20:00 UTC pomijamy niepełną świecę bieżącej sesji (poranna aktualizacja)
  const open = new Date().getUTCHours() < 20 ? dayOf(Date.now()) : Infinity;
  return { meta: r.meta, rows: rows.filter(e => e.c != null && e.day < open) };
}
function candidates(sym, day, n = 3) {
  const c = CONTRACTS[sym.slice(0, 2)]; if (!c) return [];
  const d = new Date(day * DAY), out = []; let y = d.getUTCFullYear(), m = d.getUTCMonth();
  for (let k = 0; k < 24 && out.length < n; k++, m++) { if (m > 11) { m = 0; y++; } if (c[0].includes(MCODE[m])) out.push(sym.slice(0, 2) + MCODE[m] + String(y % 100).padStart(2, '0') + c[1]); }
  return out;
}
// seria cen surowca: przy rzetelnym obrocie pomijamy sesje rolowania; gdy kontrakt ciągły jest w dostawie – przejście na aktywny
async function commoditySeries(sym) {
  const { meta, rows } = await yahoo(sym, dayOf(Date.parse(FROM)));
  // instrumenty bez wiarygodnego obrotu w Yahoo (np. metale) – wszystkie notowania; pozostałe – tylko sesje z obrotem
  const vols = rows.slice(-250).map(e => e.v || 0).sort((a, b) => a - b), med = vols[Math.floor(vols.length / 2)] || 0;
  if (med < MIN_VOL) return { rows: rows.map(e => ({ ...e, a: e.c })), meta, note: null };
  let liquid = rows.filter(e => e.v >= MIN_VOL), note = null;
  const ill = rows.slice(-10).find(e => e.v < MIN_VOL), nIll = rows.slice(-10).filter(e => e.v < MIN_VOL).length;
  if (rows.at(-1).day - liquid.at(-1).day > 3 || nIll >= 3) {
    if (nIll >= 3) liquid = liquid.filter(e => e.day < ill.day);
    let best = null;
    for (const cs of candidates(sym, liquid.at(-1).day)) {
      try { const r = await yahoo(cs, liquid.at(-1).day - 60), vol = r.rows.slice(-5).reduce((a, e) => a + (e.v || 0), 0); if (vol >= MIN_VOL && (!best || vol > best.vol)) best = { cs, vol, ...r }; } catch {}
    }
    const oldBy = new Map(liquid.map(e => [e.day, e.c])), ov = best && best.rows.filter(e => oldBy.has(e.day)).at(-1);
    if (ov) { const k = ov.c / oldBy.get(ov.day); liquid = [...liquid.filter(e => e.day <= ov.day).map(e => ({ ...e, c: e.c * k })), ...best.rows.filter(e => e.day > ov.day)]; note = best.meta.shortName || best.cs; }
  }
  return { rows: liquid.map(e => ({ ...e, a: e.c })), meta, note };
}

// ---------- wskaźniki ----------
function sma(a, n) { const o = new Array(a.length).fill(NaN); let s = 0; for (let i = 0; i < a.length; i++) { s += a[i]; if (i >= n) s -= a[i - n]; if (i >= n - 1) o[i] = s / n; } return o; }
function rsi(a, n = 14) {
  const o = new Array(a.length).fill(NaN); let g = 0, l = 0;
  for (let i = 1; i < a.length; i++) { const d = a[i] - a[i - 1], up = Math.max(d, 0), dn = Math.max(-d, 0);
    if (i <= n) { g += up / n; l += dn / n; if (i === n) o[i] = l ? 100 - 100 / (1 + g / l) : 100; }
    else { g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n; o[i] = l ? 100 - 100 / (1 + g / l) : 100; } }
  return o;
}
const SETUPS = {
  max52: { label: 'Nowe maksimum 52 tygodni', dir: 1, desc: 'Kurs zamknięcia najwyżej od roku – wybicie w górę.' },
  min52: { label: 'Nowe minimum 52 tygodni', dir: -1, desc: 'Kurs zamknięcia najniżej od roku – wybicie w dół.' },
  rsiLow: { label: 'Wyprzedanie (RSI poniżej 30)', dir: 1, desc: 'Silne spadki w ostatnich tygodniach; część inwestorów traktuje to jako okazję do odbicia.' },
  rsiHigh: { label: 'Wykupienie (RSI powyżej 70)', dir: -1, desc: 'Silne wzrosty w ostatnich tygodniach; rośnie ryzyko korekty.' },
  ma200Up: { label: 'Przebicie średniej 200 sesji w górę', dir: 1, desc: 'Kurs wrócił powyżej średniej z ok. 10 miesięcy.' },
  ma200Dn: { label: 'Przebicie średniej 200 sesji w dół', dir: -1, desc: 'Kurs spadł poniżej średniej z ok. 10 miesięcy.' },
  golden: { label: 'Złoty krzyż (średnia 50 nad 200)', dir: 1, desc: 'Krótsza średnia przecięła dłuższą od dołu – sygnał trendu wzrostowego.' },
  death: { label: 'Krzyż śmierci (średnia 50 pod 200)', dir: -1, desc: 'Krótsza średnia przecięła dłuższą od góry – sygnał trendu spadkowego.' },
  volUp: { label: 'Skok obrotu przy wzroście', dir: 1, desc: 'Obrót ponad 3× wyższy niż zwykle i duży wzrost kursu.' },
  volDn: { label: 'Skok obrotu przy spadku', dir: -1, desc: 'Obrót ponad 3× wyższy niż zwykle i duży spadek kursu.' } };
// zdarzenia dla każdego dnia serii (wskaźniki liczone wyłącznie z danych do danego dnia)
export function events(rows, withVolume) {
  const p = rows.map(e => e.a), n = p.length, s50 = sma(p, 50), s200 = sma(p, 200), r = rsi(p), out = [];
  const ret = p.map((v, i) => i ? Math.log(v / p[i - 1]) : NaN);
  for (let i = 253; i < n; i++) {
    const ev = [], win = p.slice(i - 252, i), mx = Math.max(...win), mn = Math.min(...win);
    if (p[i] > mx && p[i - 1] <= Math.max(...p.slice(i - 253, i - 1))) ev.push('max52');
    if (p[i] < mn && p[i - 1] >= Math.min(...p.slice(i - 253, i - 1))) ev.push('min52');
    if (r[i] < 30 && r[i - 1] >= 30) ev.push('rsiLow');
    if (r[i] > 70 && r[i - 1] <= 70) ev.push('rsiHigh');
    if (p[i] > s200[i] && p[i - 1] <= s200[i - 1]) ev.push('ma200Up');
    if (p[i] < s200[i] && p[i - 1] >= s200[i - 1]) ev.push('ma200Dn');
    if (s50[i] > s200[i] && s50[i - 1] <= s200[i - 1]) ev.push('golden');
    if (s50[i] < s200[i] && s50[i - 1] >= s200[i - 1]) ev.push('death');
    if (withVolume && i >= 61) {
      const v20 = rows.slice(i - 20, i).reduce((a, e) => a + (e.v || 0), 0) / 20, rs = ret.slice(i - 60, i).filter(isFinite);
      const sd = Math.sqrt(rs.reduce((a, x) => a + x * x, 0) / rs.length);
      if (v20 > 0 && rows[i].v > 3 * v20 && Math.abs(ret[i]) > 2 * sd) ev.push(ret[i] > 0 ? 'volUp' : 'volDn');
    }
    for (const k of ev) out.push({ i, k });
  }
  return { p, r, s200, out };
}
// historia: zwrot w kolejnych 20 sesjach po zdarzeniu (bez nakładania się zdarzeń tego samego typu w jednym instrumencie)
function study(all) {
  const acc = {};
  for (const { rows, ev, p } of all) {
    const fwd = i => (i + FWD < p.length ? p[i + FWD] / p[i] - 1 : null), base = [];
    for (let i = 253; i + FWD < p.length; i++) if (rows[i].day >= dayOf(Date.parse(STUDY_FROM))) base.push(fwd(i));
    const mb = base.length ? base.reduce((a, b) => a + b, 0) / base.length : 0, last = {};
    for (const { i, k } of ev) {
      if (rows[i].day < dayOf(Date.parse(STUDY_FROM)) || fwd(i) == null || (last[k] != null && i - last[k] < FWD)) continue;
      last[k] = i; (acc[k] ||= []).push({ r: fwd(i), x: fwd(i) - mb });
    }
  }
  const out = {};
  for (const [k, a] of Object.entries(acc)) {
    const n = a.length, m = a.reduce((s, e) => s + e.r, 0) / n, mx = a.reduce((s, e) => s + e.x, 0) / n;
    const sd = Math.sqrt(a.reduce((s, e) => s + (e.x - mx) ** 2, 0) / Math.max(1, n - 1)), t = sd ? mx / sd * Math.sqrt(n) : 0;
    const dir = SETUPS[k].dir, up = a.filter(e => e.r > 0).length / n;
    out[k] = { n, mean: +m.toFixed(4), excess: +mx.toFixed(4), up: +up.toFixed(3), t: +t.toFixed(2),
      verdict: n < 30 ? 'za mało przypadków' : t * dir >= 2.5 ? 'historycznie korzystne' : t * dir <= -2.5 ? 'historycznie wbrew kierunkowi' : 'brak wyraźnej przewagi' };
  }
  return out;
}

// ---------- sygnały modeli (z plików aplikacji) ----------
async function modelSignals() {
  const out = [], files = { kakao: 'data.json', kawa: 'kawa.json', cukier: 'cukier.json', ropa: 'ropa.json', gaz: 'gaz.json' };
  for (const [id, f] of Object.entries(files)) {
    try {
      const j = JSON.parse(await readFile(new URL(f, DATA), 'utf8')), S = j.cot?.signal; if (!S || S.enabled === false || !S.next) continue;
      const tested = !S.check; // model kakao przeszedł test; pozostałe są eksperymentalne (pole check)
      const ck = S.check, passBoth = ck ? ck.sel.ann > 0 && ck.hold.ann > 0 : true;
      out.push({ id, name: COMMODITIES[id][0], unit: COMMODITIES[id][2], label: S.next.label, pos: S.next.pos, from: S.next.from, why: S.next.why || (S.next.prob != null ? `Prawdopodobieństwo wzrostu w tygodniu: ${Math.round(S.next.prob * 100)}%.` : ''),
        tier: tested ? 'sprawdzony' : 'eksperymentalny', stats: { ann: S.stats.ann, annBH: S.stats.annBH, mdd: S.stats.mdd, hit: S.stats.hit, from: S.stats.from, to: S.stats.to },
        check: ck ? { sel: ck.sel.ann, hold: ck.hold.ann, holdBH: ck.hold.annBH, passBoth } : null, link: id === 'kakao' ? './#kakao' : './#' + id });
    } catch {}
  }
  return out;
}

export async function main(now = Date.now()) {
  let prev = {}; try { prev = JSON.parse(await readFile(OUT, 'utf8')); } catch {}
  const universe = [], com = [], stk = [], errors = [];
  for (const [id, [name, sym, unit]] of Object.entries(COMMODITIES)) {
    try { const s = await commoditySeries(sym); const e = events(s.rows, false); com.push({ id, name, group: 'surowce', unit, rows: s.rows, ev: e.out, p: e.p, r: e.r, s200: e.s200, note: s.note }); }
    catch (e) { errors.push(name + ': ' + e.message); }
  }
  for (const [tk, name] of Object.entries(STOCKS)) {
    try { const { rows } = await yahoo(tk + '.WA', dayOf(Date.parse(FROM))); const r = rows.filter(e => e.v > 0); const e = events(r, true);
      stk.push({ id: tk, name, group: 'akcje', unit: 'zł', rows: r, ev: e.out, p: e.p, r: e.r, s200: e.s200 }); }
    catch (e) { errors.push(name + ': ' + e.message); }
  }
  const hist = { surowce: study(com), akcje: study(stk) };
  // ostatnia sesja tylko z pełnych serii (uszkodzona seria Yahoo z 1 sesją nie może przesuwać daty przeglądu)
  const lastDay = Math.max(...[...com, ...stk].filter(x => x.rows.length >= 260).map(x => x.rows.at(-1)?.day || 0));
  const setups = [];
  for (const x of [...com, ...stk]) {
    const n = x.rows.length; if (n < 260) continue;
    if (x.rows[n - 1].day < lastDay - 10) { errors.push(x.name + ': brak aktualnych notowań w Yahoo (ostatnie ' + iso(x.rows[n - 1].day) + ')'); continue; }
    const c = x.rows.map(e => e.c), pa = x.p, ch = k => (n > k ? pa[n - 1] / pa[n - 1 - k] - 1 : null);
    const s130 = sma(pa, 130), trendUp = pa[n - 1] > s130[n - 1];
    const recent = x.ev.filter(e => e.i >= n - 3).map(e => ({ k: e.k, day: iso(x.rows[e.i].day), ...SETUPS[e.k], hist: hist[x.group][e.k] || null }));
    universe.push({ id: x.id, name: x.name, group: x.group, unit: x.unit, price: +c[n - 1].toPrecision(6), day: iso(x.rows[n - 1].day), d1: ch(1), w1: ch(5), m1: ch(21), y1: ch(252),
      rsi: +x.r[n - 1].toFixed(1), above200: pa[n - 1] > x.s200[n - 1], trend26: trendUp, contract: x.note || null, setups: recent.map(s => s.k),
      sp: c.slice(-22).map(v => +v.toPrecision(5)) }); // ostatnie ok. 22 sesje – mini-wykres na liście obserwowanych
    for (const s of recent) setups.push({ id: x.id, name: x.name, group: x.group, unit: x.unit, price: +c[n - 1].toPrecision(6), ...s });
  }
  const signals = await modelSignals();
  setups.sort((a, b) => (b.day > a.day ? 1 : b.day < a.day ? -1 : 0) || ((b.hist?.t || 0) * b.dir - (a.hist?.t || 0) * a.dir));
  const out = { updated: new Date(now).toISOString(), asOf: iso(lastDay), errors, signals, setups, hist, stockTrend: STOCK_TREND_TEST, universe,
    setupInfo: Object.fromEntries(Object.entries(SETUPS).map(([k, v]) => [k, { label: v.label, dir: v.dir, desc: v.desc }])) };
  await writeFile(OUT, JSON.stringify(out));
  console.log('Zapisano okazje.json', { instrumenty: universe.length, ustawienia: setups.length, sygnaly: signals.length, bledy: errors });
  // powiadomienie: nowe ustawienia (nieobecne w poprzednim przebiegu) i nowe sygnały KUP/SPRZEDAJ
  const key = s => s.id + ':' + s.k + ':' + s.day, was = new Set((prev.setups || []).map(key));
  const fresh = setups.filter(s => !was.has(key(s)) && s.day >= iso(lastDay - 4));
  const wasSig = new Set((prev.signals || []).filter(s => s.pos).map(s => s.id + ':' + s.label + ':' + s.from));
  const freshSig = signals.filter(s => s.pos && !wasSig.has(s.id + ':' + s.label + ':' + s.from));
  if (prev.updated && (fresh.length || freshSig.length)) {
    // części powiadomienia: sygnały modeli (kategoria = surowiec) i nowe ustawienia techniczne (osobno spółki GPW i surowce)
    const file = join(tmpdir(), 'kakao-notify.json');
    let old = null; try { old = JSON.parse(await readFile(file, 'utf8')); } catch {}
    const parts = old?.parts || (old?.title ? [{ cat: 'inne', title: old.title, short: old.title, body: old.body }] : []);
    for (const s of freshSig) if (!parts.some(p => p.cat === s.id))
      parts.push({ cat: s.id, title: `${s.name}: sygnał ${s.label}`, short: `${s.name} ${s.label}`, body: `${s.name}: sygnał ${s.label} od ${s.from.split('-').reverse().join('.')}.` });
    for (const [cat, grp, lab] of [['okazje_gpw', 'akcje', 'spółki GPW'], ['okazje_sur', 'surowce', 'surowce']]) {
      const names = fresh.filter(s => s.group === grp).map(s => `${s.name}: ${s.label.toLowerCase()}`);
      if (names.length) parts.push({ cat, title: `Nowe okazje – ${lab} (${names.length})`, short: `okazje – ${lab} (${names.length})`,
        body: names.slice(0, 5).join('; ') + (names.length > 5 ? ` i ${names.length - 5} innych` : '') + '. Szczegóły w zakładce Okazje.' });
    }
    await writeFile(file, JSON.stringify({ parts, at: out.updated })).catch(() => {});
    console.log('Powiadomienie:', parts.map(p => p.short).join(', '));
  }
}
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) await main();
