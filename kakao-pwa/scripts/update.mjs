// Aktualizacja danych aplikacji "Kakao – kurs i prognoza".
// Uruchamiany codziennie przez GitHub Actions (Node 20+, bez zależności).
// Pobiera: notowania CC=F i indeks dolara (Yahoo Finance), pozycje funduszy (CFTC),
// opady w regionach upraw (Open-Meteo). Liczy model pozycji funduszy i zapisuje data/data.json.
// Każde źródło jest niezależne: gdy któreś zawiedzie, zostaje poprzednia wersja tej sekcji.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DAY = 864e5;
const OUT = new URL('../data/data.json', import.meta.url);
const W0 = 2088;                 // tydzień od 2010-01-04 (poniedziałek)
const TRAIN_FROM = '2013-01-07'; // początek próby uczącej (zgodnie z badaniem z 02.12.2026)
const TEST_FROM = '2018-01-01';
const MIN_VOL = 1000;            // sesje o mniejszym obrocie = rolowanie kontraktu
const SIG_K = 0.5;               // próg sygnału: |P(wzrost) − 0,5| > 0,5 odchylenia std. wcześniejszych ocen (od 08.12.2026; wcześniej 1,0)
const LOGIT_C = 0.5;             // siła kary L2 klasyfikatora kakao (od 20.12.2026; wcześniej 0,1)
// Test 20.12.2026: C=0,5 – Sharpe 1,60 (2018–23) i 1,75 (2024–26), obsunięcie −19%; C=0,1 – 1,30 i 1,62, obsunięcie −25%. Wyniki lepsze w całym zakresie C=0,2–1.
// Test 08.12.2026: k=0,5 – Sharpe 1,30 (2018–23) i 1,58 (2024–26), obsunięcie −25%; k=1 – 1,06 i 1,29, obsunięcie −11%; k=0,75 – 1,23 i 0,83.
const COST = 0.001;              // koszt zmiany pozycji w teście (0,1%)
const LOCS = { lat: [5.78, 6.88, 4.75, 5.84, 6.73, 6.69, 7.34, 6.21], lon: [-6.60, -6.45, -6.64, -5.36, -3.49, -1.62, -2.33, -2.49] };
const CI = [0, 1, 2, 3, 4], GH = [5, 6, 7];

export const dayOf = ms => Math.floor(ms / DAY);
export const weekOf = day => Math.floor((day + 3) / 7);
export const weekDate = w => new Date((w * 7 - 3) * DAY).toISOString().slice(0, 10);
const iso = day => new Date(day * DAY).toISOString().slice(0, 10);

let fetchImpl = globalThis.fetch;
export function setFetch(f) { fetchImpl = f; }
async function getJSON(url, tries = 3, text = false) {
  let err;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetchImpl(url, { headers: { 'User-Agent': 'Mozilla/5.0 (kakao-app)', Accept: 'application/json' } });
      if (!r.ok) throw new Error(r.status + ' ' + url);
      return text ? await r.text() : await r.json();
    } catch (e) { err = e; await new Promise(s => setTimeout(s, 2000 * (i + 1))); }
  }
  throw err;
}
async function yahoo(sym, fromDay) {
  const p2 = Math.floor(Date.now() / 1000) + 86400;
  const path = `/v8/finance/chart/${encodeURIComponent(sym)}?period1=${fromDay * 86400}&period2=${p2}&interval=1d`;
  let j;
  try { j = await getJSON('https://query1.finance.yahoo.com' + path); }
  catch { j = await getJSON('https://query2.finance.yahoo.com' + path); }
  const r = j.chart.result[0], q = r.indicators.quote[0];
  return { meta: r.meta, rows: lastClose(r, r.timestamp.map((t, i) => ({ day: dayOf(t * 1000 + 6 * 3600e3), c: q.close[i], v: q.volume?.[i] ?? 0 }))).filter(e => e.c != null && e.day < openDay()) };
}
// Przed 20:00 UTC bieżąca sesja jeszcze trwa (poranna aktualizacja) – jej niepełną świecę pomijamy.
// Po 20:00 UTC sesje ICE są zamknięte; NYMEX po 23:00 UTC otwiera już kolejną sesję, dlatego zamknięcie
// poprzedniego dnia uzupełnia poranna aktualizacja (od 10.12.2026).
export function openDay(now = Date.now()) { return new Date(now).getUTCHours() < 20 ? dayOf(now) : Infinity; }
// Yahoo często podaje ostatnią sesję z pustym kursem zamknięcia (jest tylko w meta.regularMarketPrice) – uzupełniamy ją
function lastClose(r, rows) {
  const L = rows.at(-1), m = r.meta || {};
  if (L && L.c == null && m.regularMarketPrice != null && m.regularMarketTime && Math.floor(m.regularMarketTime / 86400) === L.day) L.c = m.regularMarketPrice;
  return rows;
}

// ---------- statystyka ----------
const mean = a => a.reduce((s, x) => s + x, 0) / a.length;
function rolling(arr, n, minp, f) {
  return arr.map((_, i) => { const w = arr.slice(Math.max(0, i - n + 1), i + 1).filter(x => x != null && !isNaN(x)); return w.length >= minp ? f(w) : NaN; });
}
const sd1 = w => { const m = mean(w); return Math.sqrt(w.reduce((s, x) => s + (x - m) ** 2, 0) / (w.length - 1)); };
function solve3(A, b) { // eliminacja Gaussa
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
  }
  return M.map((r, i) => r[n] / r[i]);
}
// regresja grzbietowa na standaryzowanych cechach (jak sklearn: StandardScaler + Ridge)
export function ridge(X, y, alpha = 50) {
  const k = X[0].length, n = X.length;
  const mx = [...Array(k)].map((_, j) => mean(X.map(r => r[j])));
  const sx = [...Array(k)].map((_, j) => Math.sqrt(mean(X.map(r => (r[j] - mx[j]) ** 2))) || 1);
  const Z = X.map(r => r.map((v, j) => (v - mx[j]) / sx[j])), my = mean(y);
  const A = [...Array(k)].map((_, a) => [...Array(k)].map((_, b) => Z.reduce((s, r) => s + r[a] * r[b], 0) + (a === b ? alpha : 0)));
  const bz = solve3(A, [...Array(k)].map((_, a) => Z.reduce((s, r, i) => s + r[a] * (y[i] - my), 0)));
  const b = bz.map((v, j) => v / sx[j]);
  return { b, b0: my - b.reduce((s, v, j) => s + v * mx[j], 0) };
}
const predict = (m, x) => m.b0 + m.b.reduce((s, v, j) => s + v * x[j], 0);
// regresja logistyczna z karą L2 (jak sklearn: StandardScaler + LogisticRegression(C=0.1)), metoda Newtona
export function logit(X, y, C = 0.1) {
  const k = X[0].length, mx = [...Array(k)].map((_, j) => mean(X.map(r => r[j])));
  const sx = [...Array(k)].map((_, j) => Math.sqrt(mean(X.map(r => (r[j] - mx[j]) ** 2))) || 1);
  const Z = X.map(r => [1, ...r.map((v, j) => (v - mx[j]) / sx[j])]), K = k + 1; let w = new Array(K).fill(0);
  for (let it = 0; it < 50; it++) {
    const g = new Array(K).fill(0), Hs = [...Array(K)].map(() => new Array(K).fill(0));
    Z.forEach((z, i) => { const p = 1 / (1 + Math.exp(-z.reduce((s, v, j) => s + v * w[j], 0))), d = p - y[i], h = p * (1 - p);
      for (let a = 0; a < K; a++) { g[a] += d * z[a]; for (let b = 0; b < K; b++) Hs[a][b] += h * z[a] * z[b]; } });
    for (let a = 1; a < K; a++) { g[a] += w[a] / C; Hs[a][a] += 1 / C; }
    const st = solve3(Hs, g); w = w.map((v, j) => v - st[j]);
    if (Math.max(...st.map(Math.abs)) < 1e-10) break;
  }
  const b = w.slice(1).map((v, j) => v / sx[j]);
  return { b, b0: w[0] - b.reduce((s, v, j) => s + v * mx[j], 0) };
}
const prob = (m, x) => 1 / (1 + Math.exp(-predict(m, x)));

// ---------- model pozycji funduszy ----------
export function cotModel(wPrice, wMM, wNow) {
  const N = wNow - W0 + 1, idx = w => w - W0;
  const lp = [...Array(N)].map((_, i) => wPrice.has(W0 + i) ? Math.log(wPrice.get(W0 + i)) : NaN);
  const mm = [...Array(N)].map((_, i) => wMM.has(W0 + i) ? wMM.get(W0 + i) : NaN);
  const lag = mm.map((_, i) => i >= 1 ? mm[i - 1] : NaN);
  const ch4 = lag.map((v, i) => i >= 5 ? mm[i - 1] - mm[i - 5] : NaN);
  const mu = rolling(lag, 156, 52, mean), sg = rolling(lag, 156, 52, sd1);
  const z = lag.map((v, i) => (v - mu[i]) / sg[i]);
  const feats = i => [lag[i], ch4[i], z[i]];
  const ok = v => v != null && isFinite(v);
  const trainFrom = idx(weekOf(Date.parse(TRAIN_FROM) / DAY)), testFrom = idx(weekOf(Date.parse(TEST_FROM) / DAY));
  const res = {};
  for (const H of [1, 2]) {
    const D = [];
    for (let i = trainFrom; i < N - H; i++) { const x = feats(i), y = lp[i + H] - lp[i]; if (x.every(ok) && ok(y)) D.push({ i, x, y }); }
    const test = D.filter(d => d.i >= testFrom); let m = null; const P = [], Y = [];
    test.forEach((d, k) => {
      if (k % 8 === 0) { const tr = D.filter(e => e.i <= d.i - H); m = ridge(tr.map(e => e.x), tr.map(e => e.y)); }
      P.push(predict(m, d.x)); Y.push(d.y);
    });
    if (H === 1) { // sygnały: klasyfikator logistyczny – p = prawdopodobieństwo wzrostu − 0,5
      let lm = null; const Q = [];
      test.forEach((d, k) => { if (k % 8 === 0) { const tr = D.filter(e => e.i <= d.i - H); lm = logit(tr.map(e => e.x), tr.map(e => e.y > 0 ? 1 : 0), LOGIT_C); } Q.push(prob(lm, d.x) - 0.5); });
      res.wf = test.map((d, k) => ({ w: W0 + d.i, p: Q[k], y: d.y }));
      res.fullL = logit(D.map(e => e.x), D.map(e => e.y > 0 ? 1 : 0), LOGIT_C);
    }
    const full = ridge(D.map(e => e.x), D.map(e => e.y)), xNow = feats(N - 1);
    if (H === 1) res.feats = feats;
    res[H] = { pred: xNow.every(ok) ? predict(full, xNow) : 0, x: xNow, n: Y.length,
      maeM: mean(Y.map((y, k) => Math.abs(Math.exp(y) - Math.exp(P[k])))), maeN: mean(Y.map(y => Math.abs(Math.exp(y) - 1))),
      hit: mean(Y.map((y, k) => Math.sign(y) === Math.sign(P[k]) ? 1 : 0)), up: mean(Y.map(y => y > 0 ? 1 : 0)) };
  }
  const hist = []; for (let i = Math.max(0, N - 157); i < N; i++) if (ok(mm[i])) hist.push([W0 + i, mm[i]]);
  const signal = signals(res.wf, x => prob(res.fullL, x) - 0.5, res.feats, N, ok);
  return { pred1: res[1].pred, pred2: res[2].pred, x: res[1].x, last: hist[hist.length - 1], hist, period: TEST_FROM.slice(0, 4) + '–' + new Date().getUTCFullYear(),
    bt: { 1: (({ n, maeM, maeN, hit, up }) => ({ n, maeM, maeN, hit, up }))(res[1]), 2: (({ n, maeM, maeN, hit, up }) => ({ n, maeM, maeN, hit, up }))(res[2]) }, signal };
}

// ---------- sygnały KUP / SPRZEDAJ / CZEKAJ ----------
// Pozycja ustalana na zamknięciu ostatniej sesji tygodnia i trzymana do zamknięcia kolejnego tygodnia.
// Próg liczony wyłącznie z prognoz dostępnych wcześniej (bez zaglądania w przyszłość).
const LABEL = { 1: 'KUP', '-1': 'SPRZEDAJ', 0: 'CZEKAJ' };
export function signals(wf, pf, feats, N, ok) {
  const pos = [], thrs = [];
  wf.forEach((e, k) => {
    const past = wf.slice(0, k).map(x => x.p);
    const thr = past.length >= 20 ? SIG_K * sd1(past) : NaN;
    thrs.push(thr); pos.push(isFinite(thr) ? (e.p > thr ? 1 : e.p < -thr ? -1 : 0) : 0);
  });
  let eq = 1, peak = 1, mdd = 0, prev = 0, trades = 0, act = 0, hits = 0; const years = {}, curve = [];
  wf.forEach((e, k) => {
    const r = pos[k] * (Math.exp(e.y) - 1) - Math.abs(pos[k] - prev) * COST;
    if (pos[k] !== prev) trades++; prev = pos[k];
    if (pos[k]) { act++; if (pos[k] * e.y > 0) hits++; }
    eq *= 1 + r; peak = Math.max(peak, eq); mdd = Math.min(mdd, eq / peak - 1);
    const y = weekDate(e.w).slice(0, 4); years[y] = (years[y] ?? 1) * (1 + r);
    curve.push([e.w, +eq.toFixed(4)]);
  });
  const days = (Date.parse(weekDate(wf.at(-1).w)) - Date.parse(weekDate(wf[0].w))) / DAY;
  const bh = wf.reduce((a, e) => a * Math.exp(e.y), 1);
  const thrNow = SIG_K * sd1(wf.map(x => x.p));
  const sig = i => { const x = feats(i); if (!x.every(ok)) return null; const p = pf(x); return { p, prob: p + 0.5, pos: p > thrNow ? 1 : p < -thrNow ? -1 : 0 }; };
  const nxt = sig(N - 1), cur = sig(N - 2);
  return {
    k: SIG_K, thr: thrNow, cost: COST, model: 'logit',
    next: nxt && { ...nxt, label: LABEL[nxt.pos], from: iso((N - 1 + W0) * 7 - 3 + 4) },   // od zamknięcia piątku bieżącego tygodnia
    current: cur && { ...cur, label: LABEL[cur.pos], from: iso((N - 2 + W0) * 7 - 3 + 4) }, // trzymana od zamknięcia poprzedniego piątku
    stats: { ann: Math.pow(eq, 365.25 / days) - 1, annBH: Math.pow(bh, 365.25 / days) - 1, mdd, trades, inMarket: act / wf.length, hit: act ? hits / act : 0, weeks: wf.length,
      years: Object.fromEntries(Object.entries(years).map(([y, v]) => [y, v - 1])), from: weekDate(wf[0].w), to: weekDate(wf.at(-1).w) },
    hist: wf.map((e, k) => [e.w, pos[k]]), curve
  };
}

// ---------- sygnały dla pozostałych surowców (03.12.2026) ----------
// Dla każdego surowca sprawdzono 28 wariantów (klasyfikator pozycji funduszy, trend cenowy, skrajne pozycje funduszy;
// z pozycją na spadek i bez niej). Wariant wybrany wyłącznie na latach 2018–2023 (najwyższy wskaźnik Sharpe),
// lata 2024–2026 służą jako niezależne sprawdzenie (pole check).
export function variantSignal(wPrice, wMM, wNow, V) {
  const N = wNow - W0 + 1, ok = v => v != null && isFinite(v);
  const lp = [...Array(N)].map((_, i) => wPrice.has(W0 + i) ? Math.log(wPrice.get(W0 + i)) : NaN);
  const mm = [...Array(N)].map((_, i) => wMM.has(W0 + i) ? wMM.get(W0 + i) : NaN);
  const lag = mm.map((_, i) => i >= 1 ? mm[i - 1] : NaN);
  const ch4 = lag.map((_, i) => i >= 5 ? mm[i - 1] - mm[i - 5] : NaN);
  const mu = rolling(lag, 156, 52, mean), sg = rolling(lag, 156, 52, sd1), z = lag.map((v, i) => (v - mu[i]) / sg[i]);
  const lpf = []; lp.forEach((v, i) => lpf.push(isFinite(v) ? v : (i ? lpf[i - 1] : NaN)));
  const ret = L => lpf.map((v, i) => i >= L ? v - lpf[i - L] : NaN);
  const B = { lag, ch4, z, r4: ret(4), r13: ret(13), r26: ret(26) };
  const y = lp.map((v, i) => i + 1 < N ? lp[i + 1] - v : NaN);
  const trainFrom = weekOf(Date.parse(TRAIN_FROM) / DAY) - W0, testFrom = weekOf(Date.parse(TEST_FROM) / DAY) - W0;
  const lo = p => (V.lo && p < 0 ? 0 : p), f1 = v => (v * 100).toFixed(1).replace('.', ',').replace('-', '−');
  const P = []; let rule;
  if (V.type === 'logit') {
    const F = i => V.feats.map(f => B[f][i]), D = [];
    for (let i = trainFrom; i < N - 1; i++) { const x = F(i); if (x.every(ok) && ok(y[i])) D.push({ i, x, y: y[i] }); }
    const test = D.filter(d => d.i >= testFrom), Q = []; let m = null;
    test.forEach((d, k) => { if (k % 8 === 0) { const tr = D.filter(e => e.i <= d.i - 1); m = logit(tr.map(e => e.x), tr.map(e => e.y > 0 ? 1 : 0)); } Q.push(prob(m, d.x) - 0.5); });
    test.forEach((d, k) => { const past = Q.slice(0, k), thr = past.length >= 20 ? V.k * sd1(past) : NaN;
      P.push({ w: W0 + d.i, y: d.y, pos: lo(isFinite(thr) ? (Q[k] > thr ? 1 : Q[k] < -thr ? -1 : 0) : 0) }); });
    const full = logit(D.map(e => e.x), D.map(e => e.y > 0 ? 1 : 0)), thr = V.k * sd1(Q);
    rule = i => { const x = F(i); if (!x.every(ok)) return null; const p = prob(full, x) - 0.5;
      return { p, prob: p + 0.5, pos: lo(p > thr ? 1 : p < -thr ? -1 : 0),
        why: `Prawdopodobieństwo wzrostu w tygodniu: ${Math.round((p + 0.5) * 100)}%. KUP powstaje powyżej ${Math.round((0.5 + thr) * 100)}%` + (V.lo ? '; pozycji na spadek model nie zajmuje.' : `, SPRZEDAJ poniżej ${Math.round((0.5 - thr) * 100)}%.`) }; };
  } else {
    rule = i => { const v = B[V.f][i]; if (!ok(v)) return null;
      const pos = lo(V.type === 'trend' ? Math.sign(v) : v > V.Z ? -1 : v < -V.Z ? 1 : 0);
      const why = V.type === 'trend' ? `Kurs jest ${v > 0 ? 'wyżej' : 'niżej'} niż ${V.f.slice(1)} tygodnie wcześniej (${v > 0 ? '+' : ''}${f1(Math.exp(v) - 1)}%).`
        : `Pozycja netto funduszy odbiega od średniej z 3 lat o ${(v).toFixed(1).replace('.', ',').replace('-', '−')} odchylenia standardowego; KUP powstaje poniżej −${String(V.Z).replace('.', ',')}.`;
      return { v, pos, why }; };
    for (let i = testFrom; i < N - 1; i++) if (ok(y[i])) { const r = rule(i); P.push({ w: W0 + i, y: y[i], pos: r ? r.pos : 0 }); }
  }
  const perf = (a, b) => { let eq = 1, pk = 1, dd = 0, prev = 0, n = 0, hit = 0, bh = 1, w0 = null, w1 = null, trades = 0; const R = [], years = {}, curve = [];
    P.forEach(e => { const yr = weekDate(e.w).slice(0, 4); if (yr < a || yr > b) { prev = e.pos; return; } if (w0 === null) w0 = e.w; w1 = e.w;
      const r = e.pos * (Math.exp(e.y) - 1) - Math.abs(e.pos - prev) * COST; if (e.pos !== prev) trades++; prev = e.pos;
      eq *= 1 + r; pk = Math.max(pk, eq); dd = Math.min(dd, eq / pk - 1); bh *= Math.exp(e.y); R.push(r); if (e.pos) { n++; if (e.pos * e.y > 0) hit++; }
      years[yr] = (years[yr] ?? 1) * (1 + r); curve.push([e.w, +eq.toFixed(4)]); });
    const yrs = (w1 - w0) / 52.18;
    return { ann: eq ** (1 / yrs) - 1, annBH: bh ** (1 / yrs) - 1, mdd: dd, hit: n ? hit / n : 0, inMarket: n / R.length, trades, weeks: R.length,
      sharpe: mean(R) / sd1(R) * Math.sqrt(52), years: Object.fromEntries(Object.entries(years).map(([k, v]) => [k, v - 1])), curve, from: weekDate(w0), to: weekDate(w1) }; };
  const all = perf('2018', '2099'), sel = perf('2018', '2023'), hold = perf('2024', '2099');
  const pick = s => ({ ann: s.ann, annBH: s.annBH, mdd: s.mdd, hit: s.hit, sharpe: s.sharpe, from: s.from, to: s.to });
  const nxt = rule(N - 1), cur = rule(N - 2), L = p => LABEL[p];
  const { curve, sharpe, ...stats } = all;
  return { k: V.k ?? null, cost: COST, model: V.type, variant: V.id, desc: V.desc, enabled: true, thr: null,
    next: nxt && { ...nxt, label: L(nxt.pos), from: iso((N - 1 + W0) * 7 - 3 + 4) },
    current: cur && { ...cur, label: L(cur.pos), from: iso((N - 2 + W0) * 7 - 3 + 4) },
    stats, check: { sel: pick(sel), hold: pick(hold) }, hist: P.map(e => [e.w, e.pos]), curve };
}

// ---------- dziennik sygnałów (rzeczywista skuteczność od wdrożenia) ----------
// Wpis = sygnał obowiązujący od zamknięcia piątku. Do piątku włącznie może się zmienić, potem jest zamrożony.
// Rozliczenie: kurs zamknięcia w dniu wejścia i 7 dni później (ostatnia sesja do tej daty).
export function journal(prevJ, sg, rows, today) {
  const J = (prevJ || []).map(e => ({ ...e }));
  if (!rows?.length) return J;
  if (sg?.next) {
    const f = sg.next.from, fd = dayOf(Date.parse(f)); let e = J.find(x => x.from === f);
    if (!e) { e = { from: f }; J.push(e); }
    if (today <= fd || e.label == null) Object.assign(e, { label: sg.next.label, pos: sg.next.pos }, sg.next.prob != null ? { prob: +sg.next.prob.toFixed(4) } : {});
  }
  const lastDay = rows[rows.length - 1][0];
  const closeOn = d => { let c = null; for (const [x, v] of rows) if (x <= d) c = v; return c; };
  for (const e of J) {
    const fd = dayOf(Date.parse(e.from));
    if (lastDay >= fd && e.exit == null) e.entry = closeOn(fd); // do rozliczenia z tej samej serii cen (także po zmianie kontraktu)
    if (e.entry != null && lastDay >= fd + 7 && (e.exit == null || today <= fd + 7)) {
      e.exit = closeOn(fd + 7); e.exitDate = iso(fd + 7); e.move = +(e.exit / e.entry - 1).toFixed(5);
      e.ret = +(e.pos * e.move).toFixed(5); e.hit = e.pos ? e.pos * e.move > 0 : null;
    }
  }
  return J.sort((a, b) => a.from < b.from ? -1 : 1).slice(-104);
}

// ---------- źródła ----------
// Kontrakty „ciągłe” Yahoo (np. CC=F) w okresie dostawy prawie nie mają obrotu – wtedy dane się urywają
// (sesje z obrotem < MIN_VOL są pomijane). Przechodzimy wówczas na najbardziej aktywny z kolejnych kontraktów
// i korygujemy wcześniejsze ceny o stosunek cen obu kontraktów z ostatniego wspólnego dnia (zmiany % bez zmian).
const CONTRACTS = { CC: ['HKNUZ', '.NYB'], KC: ['HKNUZ', '.NYB'], SB: ['HKNV', '.NYB'], CL: ['FGHJKMNQUVXZ', '.NYM'], NG: ['FGHJKMNQUVXZ', '.NYM'] };
const MCODE = 'FGHJKMNQUVXZ';
export function contractCandidates(sym, day, n = 3) {
  const c = CONTRACTS[sym.slice(0, 2)]; if (!c) return [];
  const d = new Date(day * DAY), out = []; let y = d.getUTCFullYear(), m = d.getUTCMonth();
  for (let k = 0; k < 24 && out.length < n; k++, m++) { if (m > 11) { m = 0; y++; } if (c[0].includes(MCODE[m])) out.push(sym.slice(0, 2) + MCODE[m] + String(y % 100).padStart(2, '0') + c[1]); }
  return out;
}
async function activeContract(sym, fromDay) {
  let best = null;
  for (const cs of contractCandidates(sym, fromDay)) {
    try { const r = await yahoo(cs, fromDay - 60), vol = r.rows.slice(-5).reduce((a, e) => a + (e.v || 0), 0);
      if (vol >= MIN_VOL && (!best || vol > best.vol)) best = { sym: cs, vol, ...r }; } catch {}
  }
  return best;
}
// Zapasowe źródło (od 19.12.2026): gdy Yahoo psuje historię kontraktu ciągłego, do poprzednich notowań (prevRows)
// dopisujemy zamknięcia aktywnego kontraktu (z korektą historii o stosunek cen z ostatniego wspólnego dnia).
// Bez historii od 2010 r. model i sygnał nie są przeliczane (weekly = null) – zostaje ich poprzednia wersja.
async function fallbackPrices(sym, dec, prevRows, n) {
  const rnd = v => +v.toFixed(dec);
  if (!prevRows?.length) throw new Error(`Yahoo zwróciło niepełną historię ${sym} (${n} sesji) i brak poprzednich notowań`);
  const nx = await activeContract(sym, dayOf(Date.now()) - 10);
  const oldBy = new Map(prevRows.map(([d, c]) => [d, c])), ov = nx && nx.rows.filter(e => e.v >= MIN_VOL && oldBy.has(e.day)).at(-1);
  if (!ov) throw new Error(`Yahoo zwróciło niepełną historię ${sym} (${n} sesji), a aktywny kontrakt nie pokrywa się z poprzednimi notowaniami – zostają poprzednie dane`);
  const k = ov.c / oldBy.get(ov.day);
  const daily = [...prevRows.filter(([d]) => d <= ov.day).map(([d, c]) => [d, rnd(c * k)]), ...nx.rows.filter(e => e.day > ov.day && e.v >= MIN_VOL).map(e => [e.day, rnd(e.c)])];
  console.log(sym + `: zapasowe źródło – ${nx.sym} od ${iso(ov.day)}, korekta ×${k.toFixed(5)}`);
  return { daily, weekly: null, asOf: new Date((nx.meta.regularMarketTime || Date.now() / 1000) * 1000).toISOString(),
    roll: { symbol: nx.sym, name: nx.meta.shortName || nx.sym, from: iso(ov.day), factor: +k.toFixed(5), fallback: true },
    note: `Yahoo zwróciło niepełną historię ${sym} (${n} sesji) – kurs z kontraktu ${nx.meta.shortName || nx.sym}, model i sygnał z poprzedniej aktualizacji` };
}
async function getPrices(sym = 'CC=F', dec = 0, prevRows = null) {
  const rnd = v => +v.toFixed(dec);
  const { meta, rows } = await yahoo(sym, dayOf(Date.parse('2010-01-01')));
  // Yahoo bywa chwilowo uszkodzone (np. 19.12.2026 CC=F zwracało 1 sesję zamiast historii od 2010 r.)
  if (rows.length < 500) return fallbackPrices(sym, dec, prevRows, rows.length);
  let liquid = rows.filter(e => e.v >= MIN_VOL), asOf = meta.regularMarketTime, roll = null;
  // okres dostawy: brak sesji z obrotem od kilku dni albo co najmniej 3 z ostatnich 10 sesji bez obrotu
  // (Yahoo potrafi wtedy pokazać pojedynczą sesję z innego kontraktu – nie może ona blokować przejścia)
  const ill = rows.slice(-10).find(e => e.v < MIN_VOL), nIll = rows.slice(-10).filter(e => e.v < MIN_VOL).length;
  if (rows.length && liquid.length && (rows.at(-1).day - liquid.at(-1).day > 3 || nIll >= 3)) {
    if (nIll >= 3) liquid = liquid.filter(e => e.day < ill.day);
    const nx = await activeContract(sym, liquid.at(-1).day);
    const oldBy = new Map(liquid.map(e => [e.day, e.c])), ov = nx && nx.rows.filter(e => oldBy.has(e.day)).at(-1);
    if (ov) {
      const k = ov.c / oldBy.get(ov.day);
      liquid = [...liquid.filter(e => e.day <= ov.day).map(e => ({ ...e, c: e.c * k })), ...nx.rows.filter(e => e.day > ov.day)];
      asOf = nx.meta.regularMarketTime || asOf;
      roll = { symbol: nx.sym, name: nx.meta.shortName || nx.sym, from: iso(ov.day), factor: +k.toFixed(5) };
      console.log(sym + ': kontrakt ' + nx.sym + ' od ' + roll.from + ', korekta historii ×' + roll.factor);
    }
  }
  const weekly = new Map(); for (const e of liquid) weekly.set(weekOf(e.day), rnd(e.c));
  const from = dayOf(Date.parse('2023-01-01'));
  return { daily: liquid.filter(e => e.day >= from).map(e => [e.day, rnd(e.c)]), weekly, asOf: new Date(asOf * 1000).toISOString(), roll };
}
async function getDxy() {
  const { rows } = await yahoo('DX-Y.NYB', dayOf(Date.parse('2026-01-01')) - 400);
  const weekly = new Map(); for (const e of rows) weekly.set(weekOf(e.day), e.c);
  const v = [...weekly.values()], L = v.length;
  return { last: v[L - 1], ch1: v[L - 1] / v[L - 2] - 1, ch4: v[L - 1] / v[L - 5] - 1 };
}
async function getCot(code = '073732') {
  const u = 'https://publicreporting.cftc.gov/resource/72hh-3qpy.json?$select=report_date_as_yyyy_mm_dd,m_money_positions_long_all,m_money_positions_short_all,prod_merc_positions_long,prod_merc_positions_short,swap_positions_long_all,swap__positions_short_all,open_interest_all&cftc_contract_market_code=' + code + '&$where=report_date_as_yyyy_mm_dd%3E%3D%272010-01-01%27&$order=report_date_as_yyyy_mm_dd&$limit=5000';
  const j = await getJSON(u), m = new Map(), ex = [];
  for (const e of j) {
    const w = weekOf(dayOf(Date.parse(e.report_date_as_yyyy_mm_dd.slice(0, 10) + 'T00:00:00Z'))), oi = +e.open_interest_all;
    m.set(w, Math.round((e.m_money_positions_long_all - e.m_money_positions_short_all) / oi * 1000) / 10);
    ex.push({ date: e.report_date_as_yyyy_mm_dd.slice(0, 10), pm: (e.prod_merc_positions_long - e.prod_merc_positions_short) / oi * 100, sw: (e.swap_positions_long_all - e.swap__positions_short_all) / oi * 100, oi });
  }
  m.extra = ex;
  return m;
}
// pozostałe grupy z raportu CFTC – pokazywane jako kontekst (w teście nie poprawiły sygnałów)
function cotFactors(ex) {
  if (!ex?.length || ex.length < 5) return {};
  const a = ex[ex.length - 1], b = ex[ex.length - 5], r1 = v => Math.round(v * 10) / 10;
  return { cftcDate: a.date, pm: { last: r1(a.pm), ch4: r1(a.pm - b.pm) }, sw: { last: r1(a.sw), ch4: r1(a.sw - b.sw) }, oi: { last: a.oi, ch4: Math.round((a.oi / b.oi - 1) * 1000) / 1000 } };
}
// El Niño / La Niña – indeks ONI (NOAA CPC), publikowany co miesiąc
async function getOni() {
  const t = await getJSON('https://www.cpc.ncep.noaa.gov/data/indices/oni.ascii.txt', 3, true);
  const rows = t.trim().split('\n').slice(1).map(l => l.trim().split(/\s+/)).filter(r => r.length >= 4 && isFinite(+r[3]));
  const [season, year, , anom] = rows[rows.length - 1], prev = rows[rows.length - 4];
  return { season, year: +year, value: +anom, ch3: Math.round((+anom - +prev[3]) * 100) / 100 };
}
async function getGbp() {
  const { rows } = await yahoo('GBPUSD=X', dayOf(Date.parse('2026-01-01')) - 400);
  const weekly = new Map(); for (const e of rows) weekly.set(weekOf(e.day), e.c);
  const v = [...weekly.values()], L = v.length;
  return { last: v[L - 1], ch4: v[L - 1] / v[L - 5] - 1 };
}
async function getWeather(today) {
  const q = `latitude=${LOCS.lat}&longitude=${LOCS.lon}&timezone=GMT`;
  const fc = await getJSON(`https://api.open-meteo.com/v1/forecast?${q}&daily=precipitation_sum&past_days=31&forecast_days=16`);
  const ar = await getJSON(`https://archive-api.open-meteo.com/v1/archive?${q}&daily=precipitation_sum&start_date=2010-01-01&end_date=2025-12-31`);
  const doy = t => { const d = new Date(t + 'T00:00:00Z'); return Math.min(364, Math.floor((d - Date.UTC(d.getUTCFullYear(), 0, 1)) / DAY)); };
  const clim = ar.map(loc => { // norma dzienna, wygładzona ±7 dni
    const s = new Array(365).fill(0), n = new Array(365).fill(0);
    loc.daily.time.forEach((t, i) => { const v = loc.daily.precipitation_sum[i]; if (v == null) return; const k = doy(t); for (let o = -7; o <= 7; o++) { const j = (k + o + 365) % 365; s[j] += v; n[j]++; } });
    return s.map((x, i) => n[i] ? x / n[i] : 0);
  });
  const T = fc[0].daily.time, tIso = iso(today), end14 = iso(today + 13);
  const agg = (ids, a, b) => { let x = 0, c = 0; for (const i of ids) fc[i].daily.time.forEach((t, k) => { if (t < a || t > b) return; x += fc[i].daily.precipitation_sum[k] ?? 0; c += clim[i][doy(t)]; }); return [Math.round(x / ids.length), Math.round(c / ids.length)]; };
  const all = [...CI, ...GH];
  const daily = T.map((t, k) => [t, +(mean(all.map(i => fc[i].daily.precipitation_sum[k] ?? 0))).toFixed(1), +(mean(all.map(i => clim[i][doy(t)]))).toFixed(1)]);
  return { today: tIso, past30: { ci: agg(CI, T[0], iso(today - 1)), gh: agg(GH, T[0], iso(today - 1)) }, next14: { ci: agg(CI, tIso, end14), gh: agg(GH, tIso, end14) }, daily };
}

// ---------- pozostałe instrumenty (obserwacja + prognoza; sygnały tylko po pozytywnym teście) ----------
// Test 03.12.2026 (2018–2026, ten sam model): kawa −4,3%/rok, cukier −9,3%/rok, ropa −1,2%/rok, gaz +12,7%/rok przy trafności 52% w 2024–26 i spadku do −39% – sygnały wyłączone.
export const INSTRUMENTS = [
  { id: 'kawa', name: 'Kawa arabika', yahoo: 'KC=F', cftc: '083731', dec: 2, unit: 'USc/lb',
    sig: { id: 'trend-r4', type: 'trend', f: 'r4', lo: false, desc: 'KUP, gdy kurs na zamknięciu tygodnia jest wyżej niż 4 tygodnie wcześniej; SPRZEDAJ (pozycja na spadek), gdy jest niżej. Model zawsze zajmuje pozycję i podąża za krótkim trendem. Sygnał na kolejny tydzień ustala się na zamknięciu piątkowej sesji – do tego czasu może się jeszcze zmienić.' } },
  { id: 'cukier', name: 'Cukier nr 11', yahoo: 'SB=F', cftc: '080732', dec: 2, unit: 'USc/lb',
    sig: { id: 'contra-z1.5-long', type: 'contra', f: 'z', Z: 1.5, lo: true, desc: 'KUP, gdy fundusze inwestycyjne są wyjątkowo mocno nastawione na spadek (pozycja netto ponad 1,5 odchylenia standardowego poniżej średniej z 3 lat) – po takim skrajnym pesymizmie rynek częściej odbijał. W pozostałych tygodniach CZEKAJ; sygnałów SPRZEDAJ nie ma.' } },
  { id: 'ropa', name: 'Ropa WTI', yahoo: 'CL=F', cftc: '067651', dec: 2, unit: 'USD/bbl',
    sig: { id: 'trend-r4-long', type: 'trend', f: 'r4', lo: true, desc: 'KUP, gdy kurs na zamknięciu tygodnia jest wyżej niż 4 tygodnie wcześniej; w przeciwnym razie CZEKAJ. Sygnałów SPRZEDAJ nie ma. Sygnał na kolejny tydzień ustala się na zamknięciu piątkowej sesji – do tego czasu może się jeszcze zmienić.' } },
  { id: 'gaz', name: 'Gaz ziemny', yahoo: 'NG=F', cftc: '023651', dec: 3, unit: 'USD/MMBtu',
    sig: { id: 'fund-k1-long', type: 'logit', feats: ['lag', 'ch4', 'z'], k: 1, lo: true, desc: 'Ten sam klasyfikator pozycji funduszy co dla kakao, ale tylko pozycje na wzrost: KUP, gdy prawdopodobieństwo wzrostu w kolejnym tygodniu jest wyraźnie powyżej 50%; w pozostałych tygodniach CZEKAJ.' } }];
async function updateOther(I, wNow, today) {
  const file = new URL(`../data/${I.id}.json`, import.meta.url);
  let prev = {}; try { prev = JSON.parse(await readFile(file, 'utf8')); } catch {}
  const out = { ...prev, id: I.id, name: I.name, unit: I.unit, updated: new Date().toISOString(), errors: [] };
  const step = async (name, fn) => { try { return await fn(); } catch (e) { out.errors.push(name + ': ' + e.message); console.error(I.id, name, e.message); return null; } };
  const px = await step('notowania', () => getPrices(I.yahoo, I.dec, prev.price?.rows));
  if (px?.note) out.errors.push('notowania: ' + px.note);
  if (px) out.price = { asOf: px.asOf, rows: px.daily, roll: px.roll };
  const mm = await step('CFTC', () => getCot(I.cftc));
  if (px?.weekly && mm) { const c = await step('model', async () => cotModel(px.weekly, mm, wNow)); if (c) out.cot = c;
    const sg = await step('sygnał', async () => variantSignal(px.weekly, mm, wNow, I.sig)); if (out.cot) { const { hist, curve, ...st } = out.cot.signal; out.cot.signal = sg || { ...st, enabled: false }; } }
  out.fresh = { price: !!px, cot: !!mm };
  if (!out.price) return null;
  // dziennik sygnałów (od 08.12.2026) – rzeczywista skuteczność sygnałów eksperymentalnych
  if (out.cot?.signal?.enabled) out.journal = journal(prev.journal, out.cot.signal, out.price.rows, today);
  const was = prev.cot?.signal?.enabled === false ? null : prev.cot?.signal?.next, nxt = out.cot?.signal?.enabled ? out.cot.signal.next : null;
  let note = null;
  if (nxt && (!was || nxt.label !== was.label)) {
    const last = String(out.price.rows.at(-1)[1]).replace('.', ',');
    note = { cat: I.id, short: I.name + ' ' + nxt.label, title: I.name + ': sygnał ' + nxt.label,
      body: `${I.name}: sygnał ${nxt.label}${was ? ' (wcześniej ' + was.label + ')' : ''} od zamknięcia sesji ${nxt.from.split('-').reverse().join('.')}. Kurs ${last} ${I.unit}.` };
  }
  await writeFile(file, JSON.stringify(out));
  console.log('Zapisano ' + I.id + '.json', { sesji: out.price.rows.length, sygnal: out.cot?.signal?.next?.label, bledy: out.errors });
  return note;
}

// ---------- główna procedura ----------
export async function main() {
  let prev = {}; try { prev = JSON.parse(await readFile(OUT, 'utf8')); } catch {}
  const now = Date.now(), today = dayOf(now), wNow = weekOf(today), out = { ...prev, updated: new Date(now).toISOString(), errors: [] };
  const step = async (name, fn) => { try { return await fn(); } catch (e) { out.errors.push(name + ': ' + e.message); console.error(name, e); return null; } };
  const px = await step('notowania', () => getPrices('CC=F', 0, prev.price?.rows));
  if (px?.note) out.errors.push('notowania: ' + px.note);
  if (px) out.price = { asOf: px.asOf, rows: px.daily, roll: px.roll };
  const mm = await step('CFTC', getCot);
  if (px?.weekly && mm) { const c = await step('model', async () => cotModel(px.weekly, mm, wNow)); if (c) out.cot = c; }
  const dx = await step('dolar', getDxy); if (dx) out.dxy = dx;
  const on = await step('ENSO', getOni), gb = await step('funt', getGbp);
  out.factors = { ...(prev.factors || {}), ...(mm ? cotFactors(mm.extra) : {}), ...(on ? { oni: on } : {}), ...(gb ? { gbp: gb } : {}) };
  const wx = await step('pogoda', () => getWeather(today)); if (wx) out.wx = wx;
  out.fresh = { price: !!px, cot: !!mm, dxy: !!dx, wx: !!wx };
  out.journal = journal(prev.journal, out.cot?.signal, out.price.rows, today);
  const was = prev.cot?.signal?.next, nxt = out.cot?.signal?.next;
  if (nxt && (!was || nxt.label !== was.label)) {
    const last = out.price.rows.at(-1)[1];
    out.notify = { title: 'Kakao: sygnał ' + nxt.label, body: `Model zmienił sygnał${was ? ' z ' + was.label : ''} na ${nxt.label} od zamknięcia sesji ${nxt.from.split('-').reverse().join('.')}. Kurs ${last} USD/t.`, at: out.updated };
  } else delete out.notify;
  const notes = out.notify ? [{ cat: 'kakao', title: out.notify.title, short: 'Kakao ' + nxt.label, body: 'Kakao: ' + out.notify.body }] : [];
  if (!out.price) throw new Error('Brak notowań – nie zapisuję pliku. ' + out.errors.join('; '));
  await mkdir(new URL('../data/', import.meta.url), { recursive: true });
  await writeFile(OUT, JSON.stringify(out));
  console.log('Zapisano data.json', { sesji: out.price.rows.length, bledy: out.errors });
  for (const I of INSTRUMENTS) { const n = await updateOther(I, wNow, today); if (n) notes.push(n); }
  // części powiadomienia (kategoria = instrument); notify.mjs łączy je w jedno i pomija kategorie wyłączone w aplikacji
  if (notes.length) {
    await writeFile(join(tmpdir(), 'kakao-notify.json'), JSON.stringify({ parts: notes, at: out.updated })).catch(() => {});
    console.log('Powiadomienie:', notes.map(n => n.short).join(', '));
  }
}
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) await main();
