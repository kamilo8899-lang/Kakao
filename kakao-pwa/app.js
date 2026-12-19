// ===== Model analityczny (wspólny dla strony i testów) =====
const M = (() => {
  const DAY = 864e5;
  const GAP = 6; // przerwa > 6 dni kalendarzowych = rolowanie kontraktu / brak płynnych notowań
  function decode(str, firstISO) {
    let day = Math.round(Date.parse(firstISO + 'T00:00:00Z') / DAY);
    const rows = [];
    str.trim().split(',').forEach((t, i) => {
      if (i === 0) { rows.push({ d: day, c: +t }); return; }
      const [g, c] = t.split(':'); day += +g; rows.push({ d: day, c: +c });
    });
    return rows;
  }
  function iso(d) { return new Date(d * DAY).toISOString().slice(0, 10); }
  // zwroty logarytmiczne; null przy przerwie w danych
  function returns(rows) {
    const r = [null];
    for (let i = 1; i < rows.length; i++)
      r.push(rows[i].d - rows[i - 1].d > GAP ? null : Math.log(rows[i].c / rows[i - 1].c));
    return r;
  }
  function validBefore(r, t, n) { // ostatnie n prawidłowych zwrotów do indeksu t włącznie
    const out = [];
    for (let i = t; i > 0 && out.length < n; i--) if (r[i] != null) out.unshift(r[i]);
    return out;
  }
  function ewmaVol(r, t, lam = 0.94, n = 250) {
    const x = validBefore(r, t, n); if (x.length < 20) return null;
    let v = x.slice(0, 20).reduce((a, b) => a + b * b, 0) / 20;
    for (const e of x.slice(20)) v = lam * v + (1 - lam) * e * e;
    return Math.sqrt(v);
  }
  // AR(1) na zwrotach, OLS z ostatnich n obserwacji (tylko pary bez przerwy)
  function ar1(r, t, n = 250) {
    const xs = [], ys = [];
    for (let i = t; i > 1 && xs.length < n; i--)
      if (r[i] != null && r[i - 1] != null) { xs.push(r[i - 1]); ys.push(r[i]); }
    if (xs.length < 30) return { a: 0, b: 0 };
    const mx = xs.reduce((a, b) => a + b) / xs.length, my = ys.reduce((a, b) => a + b) / ys.length;
    let sxy = 0, sxx = 0;
    for (let k = 0; k < xs.length; k++) { sxy += (xs[k] - mx) * (ys[k] - my); sxx += (xs[k] - mx) ** 2; }
    let b = sxx ? sxy / sxx : 0; b = Math.max(-0.5, Math.min(0.5, b));
    return { a: my - b * mx, b };
  }
  // prognoza skumulowanego zwrotu logarytmicznego na h sesji
  function meanPath(r, t, H) {
    const { a, b } = ar1(r, t);
    let last = null; for (let i = t; i > 0; i--) if (r[i] != null) { last = r[i]; break; }
    // momentum: średnia krocząca wykładnicza zwrotów (halflife ~10 sesji), wygaszana
    const x = validBefore(r, t, 60); let ema = 0, w = 0; const lam = Math.pow(0.5, 1 / 10);
    x.forEach((e, k) => { const wt = Math.pow(lam, x.length - 1 - k); ema += wt * e; w += wt; });
    ema = w ? ema / w : 0;
    const path = []; let cumAR = 0, prev = last ?? 0, cumMom = 0;
    for (let h = 1; h <= H; h++) {
      prev = a * 0.5 + b * prev; // dryf AR zmniejszony o połowę (ostrożność)
      cumAR += prev;
      cumMom += ema * 0.35 * Math.pow(0.85, h - 1);
      path.push(0.5 * cumAR + 0.5 * cumMom);
    }
    return path;
  }
  // backtest typu walk-forward: kalibruje przedziały i mierzy trafność
  function backtest(rows, r, h, N = 250) {
    const res = [];
    const end = rows.length - 1 - h;
    for (let t = end; t > 60 && res.length < N; t--) {
      let ok = true; for (let k = t + 1; k <= t + h; k++) if (r[k] == null) { ok = false; break; }
      if (!ok) continue;
      const s = ewmaVol(r, t); if (!s) continue;
      const mu = 0;
      const act = Math.log(rows[t + h].c / rows[t].c);
      res.push({ t, mu, act, z: (act - mu) / (s * Math.sqrt(h)) });
    }
    const n = res.length;
    const maeM = res.reduce((a, e) => a + Math.abs(Math.exp(e.act) - Math.exp(e.mu)), 0) / n;
    const maeN = res.reduce((a, e) => a + Math.abs(Math.exp(e.act) - 1), 0) / n;
    const dirN = res.filter(e => e.mu !== 0 && e.act !== 0);
    const hit = dirN.filter(e => Math.sign(e.mu) === Math.sign(e.act)).length / dirN.length;
    const up = res.filter(e => e.act > 0).length / n;
    const zs = res.map(e => e.z).sort((a, b) => a - b);
    const q = p => zs[Math.min(n - 1, Math.max(0, Math.round(p * (n - 1))))];
    return { n, maeM, maeN, hit, up, q10: q(0.10), q90: q(0.90), q025: q(0.025), q975: q(0.975),
      cov80: res.filter(e => Math.abs(e.z) <= 1.2816 * (q(0.90) - q(0.10)) / (2 * 1.2816)).length / n };
  }
  function sma(rows, n) {
    return rows.map((_, i) => i < n - 1 ? null : rows.slice(i - n + 1, i + 1).reduce((a, e) => a + e.c, 0) / n);
  }
  function rsi(r, n = 14) { // Wilder, na prawidłowych zwrotach
    const out = r.map(() => null); let ag = 0, al = 0, k = 0;
    for (let i = 1; i < r.length; i++) {
      if (r[i] == null) { out[i] = out[i - 1]; continue; }
      const g = Math.max(r[i], 0), l = Math.max(-r[i], 0); k++;
      if (k <= n) { ag += g / n; al += l / n; if (k < n) continue; }
      else { ag = (ag * (n - 1) + g) / n; al = (al * (n - 1) + l) / n; }
      out[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
    }
    return out;
  }
  function histVol(r, t, n = 20) {
    const x = validBefore(r, t, n); if (x.length < n) return null;
    const m = x.reduce((a, b) => a + b) / n;
    return Math.sqrt(x.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1) * 252);
  }
  function nextSessions(d, H) { // kolejne dni robocze (bez świąt giełdowych)
    const out = []; let x = d;
    while (out.length < H) { x++; const wd = new Date(x * DAY).getUTCDay(); if (wd && wd !== 6) out.push(x); }
    return out;
  }
  // średnia ścieżka z modelu pozycji funduszy (CFTC): prognoza tygodniowa p1 i dwutygodniowa p2
  function cotPath(F, H) {
    const p1 = F ? F.cot.pred1 : 0, p2 = F ? F.cot.pred2 : 0, out = [];
    for (let h = 1; h <= H; h++) out.push(h <= 5 ? p1 * h / 5 : p1 + (p2 - p1) * (h - 5) / 5);
    return out;
  }
  function analyse(rows, F) {
    const r = returns(rows), t = rows.length - 1, H = 7;
    const s = ewmaVol(r, t), path = cotPath(F, H);
    const bt = { 3: backtest(rows, r, 3), 7: backtest(rows, r, 7) };
    // kalibracja przedziałów: symetryczny mnożnik szerokości z backtestu (rozstęp kwantyli błędów)
    const k80 = b => (b.q90 - b.q10) / (2 * 1.2816), k95 = b => (b.q975 - b.q025) / (2 * 1.96);
    const kk = (h, f) => { const a = f(bt[3]), c = f(bt[7]); return h <= 3 ? a : a + (c - a) * (h - 3) / 4; };
    const days = nextSessions(rows[t].d, H), last = rows[t].c;
    const fc = path.map((mu, i) => {
      const h = i + 1, sd = s * Math.sqrt(h), z80 = 1.2816 * kk(h, k80), z95 = 1.96 * kk(h, k95);
      return { d: days[i], h, p: last * Math.exp(mu), lo: last * Math.exp(mu - z80 * sd), hi: last * Math.exp(mu + z80 * sd),
        lo95: last * Math.exp(mu - z95 * sd), hi95: last * Math.exp(mu + z95 * sd) };
    });
    return { r, s, fc, bt, sma20: sma(rows, 20), sma50: sma(rows, 50), sma200: sma(rows, 200), rsi: rsi(r),
      vol20: histVol(r, t), vol250: histVol(r, t, 250), GAP };
  }
  return { decode, iso, returns, analyse, DAY, GAP };
})();


{
let FUND = null;
const VAPID_PUBLIC = 'BCfSbjg5zeANFMxuvG4WePtJkOgnXl84b0RbTWjlcPEoHvJKD28xpWoUK7zLzOK5EBQuBT7QBntfE9IiWB5CrL0';
let nf = new Intl.NumberFormat('pl-PL', { maximumFractionDigits: 0 });
// instrumenty: kakao (pełny model z sygnałami) i pozostałe surowce (obserwacja + prognoza)
const INSTS = {
  kakao: { id: 'kakao', file: 'data/data.json', name: 'Kakao', unit: 'USD/t', dec: 0, meta: 'Kakao · ICE US (CC=F) · USD za tonę' },
  kawa: { id: 'kawa', file: 'data/kawa.json', name: 'Kawa arabika', unit: 'USc/lb', dec: 2, meta: 'Kawa arabika · ICE US (KC=F) · centy USD za funt' },
  cukier: { id: 'cukier', file: 'data/cukier.json', name: 'Cukier nr 11', unit: 'USc/lb', dec: 2, meta: 'Cukier nr 11 · ICE US (SB=F) · centy USD za funt' },
  ropa: { id: 'ropa', file: 'data/ropa.json', name: 'Ropa WTI', unit: 'USD/bbl', dec: 2, meta: 'Ropa WTI · NYMEX (CL=F) · USD za baryłkę' },
  gaz: { id: 'gaz', file: 'data/gaz.json', name: 'Gaz ziemny', unit: 'USD/MMBtu', dec: 3, meta: 'Gaz ziemny Henry Hub · NYMEX (NG=F) · USD za mln BTU' } };
let INST = INSTS.kakao;
function pickInst() {
  INST = INSTS[location.hash.slice(1)] || INSTS.kakao;
  nf = new Intl.NumberFormat('pl-PL', { maximumFractionDigits: INST.dec, minimumFractionDigits: INST.dec });
  document.body.dataset.inst = INST.id; document.title = INST.name + ' – kurs i prognoza';
  document.querySelectorAll('.inav a').forEach(a => a.setAttribute('aria-current', a.dataset.i === INST.id ? 'page' : 'false'));
}
const pf = new Intl.NumberFormat('pl-PL', { maximumFractionDigits: 1, minimumFractionDigits: 1, signDisplay: 'exceptZero' });
const pc = new Intl.NumberFormat('pl-PL', { maximumFractionDigits: 0, style: 'percent' });
const fmtD = (d, y = true) => { const x = new Date(d * M.DAY); const s = String(x.getUTCDate()).padStart(2, '0') + '.' + String(x.getUTCMonth() + 1).padStart(2, '0'); return y ? s + '.' + x.getUTCFullYear() : s; };
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = id => document.getElementById(id);
let rows, A, note, range = 126;
try { range = +(localStorage.getItem('kakao-range') || 126); } catch (e) {}

function render() {
  A = M.analyse(rows, FUND);
  const t = rows.length - 1, last = rows[t], prev = rows[t - 1], f3 = A.fc[2], f7 = A.fc[6];
  const ch = (last.c / prev.c - 1) * 100, gap = last.d - prev.d > M.GAP;
  const w7 = (f7.hi - f7.lo) / 2, d7 = f7.p - last.c;
  const dir = Math.abs(d7) < w7 * 0.25 ? 'model nie widzi wyraźnego kierunku na tydzień' : d7 > 0 ? 'model wskazuje lekką przewagę wzrostów na tydzień' : 'model wskazuje lekką przewagę spadków na tydzień';
  const SG = FUND.cot && FUND.cot.signal;
  $('title').textContent = INST.name + ' po ' + nf.format(last.c) + ' ' + INST.unit + ' – ' + (SG && SG.next && SG.enabled !== false ? 'sygnał modelu: ' + SG.next.label : dir);
  renderSignal(SG);
  $('meta').textContent = INST.meta + ' · ' + note;
  const k = [
    ['Ostatni kurs', nf.format(last.c), pf.format(ch) + '% od ' + fmtD(prev.d, false) + (gap ? ' (po rolowaniu)' : '')],
    ['Prognoza: 3 sesje (' + fmtD(f3.d, false) + ')', nf.format(f3.p), '80%: ' + nf.format(f3.lo) + '–' + nf.format(f3.hi), 1],
    ['Prognoza: 7 sesji (' + fmtD(f7.d, false) + ')', nf.format(f7.p), '80%: ' + nf.format(f7.lo) + '–' + nf.format(f7.hi), 1],
    ['Fundusze (CFTC)', pf.format(FUND.cot.last[1]) + '%', 'netto, % otwartych kontraktów'],
    ['Zmienność 20 sesji', pc.format(A.vol20), 'roczna; średnio w roku ' + pc.format(A.vol250)]];
  $('kpis').innerHTML = k.map(x => `<div class="kpi${x[3] ? ' acc' : ''}"><span class="lab">${esc(x[0])}</span><b>${esc(x[1])}</b><span>${esc(x[2])}</span></div>`).join('');

  $('fct').innerHTML = '<thead><tr><th>Sesja</th><th>Data</th><th>Prognoza</th><th>Zmiana</th><th>Przedział 80%</th><th>Przedział 95%</th></tr></thead><tbody>' +
    A.fc.map(f => `<tr class="${f.h === 3 || f.h === 7 ? 'hl' : ''}"><td>+${f.h}</td><td>${fmtD(f.d)}</td><td>${nf.format(f.p)}</td><td>${pf.format((f.p / last.c - 1) * 100)}%</td><td>${nf.format(f.lo)}–${nf.format(f.hi)}</td><td>${nf.format(f.lo95)}–${nf.format(f.hi95)}</td></tr>`).join('') + '</tbody>';

  const s20 = A.sma20[t], s50 = A.sma50[t], s200 = A.sma200[t], rs = A.rsi[t];
  const sg = [
    ['Krótki trend', last.c > s20 ? '▲ kurs powyżej średniej 20 sesji (' + nf.format(s20) + ')' : '▼ kurs poniżej średniej 20 sesji (' + nf.format(s20) + ')'],
    ['Średni trend', s20 > s50 ? '▲ średnia 20 powyżej średniej 50 (' + nf.format(s50) + ')' : '▼ średnia 20 poniżej średniej 50 (' + nf.format(s50) + ')'],
    ['Długi trend', s200 == null ? 'za mało danych' : last.c > s200 ? '▲ kurs powyżej średniej 200 sesji (' + nf.format(s200) + ')' : '▼ kurs poniżej średniej 200 sesji (' + nf.format(s200) + ')'],
    ['Momentum', 'RSI ' + nf.format(rs) + (rs > 70 ? ' – wykupienie' : rs < 30 ? ' – wyprzedanie' : ' – neutralnie')],
    ['Zmienność', A.vol20 < A.vol250 ? 'niższa niż średnia roczna' : 'wyższa niż średnia roczna']];
  $('sig').innerHTML = sg.map(x => `<dt>${esc(x[0])}</dt><dd>${esc(x[1])}</dd>`).join('');

  const pp = v => new Intl.NumberFormat('pl-PL', { maximumFractionDigits: 1, minimumFractionDigits: 1 }).format(v * 100) + '%';
  const b1 = FUND.cot.bt['1'], b2 = FUND.cot.bt['2'];
  $('bt').innerHTML = '<table><thead><tr><th>Test ' + FUND.cot.period + '</th><th>1 tydzień</th><th>2 tygodnie</th></tr></thead><tbody>' + [
    ['Średni błąd modelu', pp(b1.maeM), pp(b2.maeM)],
    ['Średni błąd „bez zmian”', pp(b1.maeN), pp(b2.maeN)],
    ['Trafność kierunku', pc.format(b1.hit), pc.format(b2.hit)],
    ['Okresy zakończone wzrostem', pc.format(b1.up), pc.format(b2.up)],
    ['Liczba prognoz', b1.n, b2.n]].map(r => `<tr><td>${r[0]}</td><td>${r[1]}</td><td>${r[2]}</td></tr>`).join('') + '</tbody></table>' +
    `<p class="note" style="margin-bottom:0">Pokrycie przedziału 80% w teście dziennym (250 prognoz): ${pc.format(A.bt[3].cov80)} dla 3 sesji, ${pc.format(A.bt[7].cov80)} dla 7 sesji.</p>`;
  if (INST.id === 'kakao') renderFund();
  const h = rows.slice(-60).reverse();
  $('hist').innerHTML = '<thead><tr><th>Data</th><th>Zamknięcie</th><th>Zmiana</th><th>Średnia 20</th><th>RSI</th></tr></thead><tbody>' + h.map(e => {
    const i = rows.indexOf(e), r = A.r[i];
    return `<tr><td>${fmtD(e.d)}</td><td>${nf.format(e.c)}</td><td>${r == null ? '–' : pf.format((Math.exp(r) - 1) * 100) + '%'}</td><td>${A.sma20[i] == null ? '–' : nf.format(A.sma20[i])}</td><td>${A.rsi[i] == null ? '–' : nf.format(A.rsi[i])}</td></tr>`;
  }).join('') + '</tbody>';
  draw(); drawRsi();
}

// ---------- wykres główny ----------
const svg = $('c1'), tip = $('t1');
let geo = null;
function seg(pts, X, Y, gaps) { // ścieżka z przerwami w miejscach rolowania; gaps=true zwraca łączniki przerw
  let d = '', gd = '', p = null;
  for (const e of pts) { if (e.v == null) { p = null; continue; }
    const xy = X(e.d).toFixed(1) + ' ' + Y(e.v).toFixed(1);
    if (p && e.d - p.d > M.GAP) gd += 'M' + X(p.d).toFixed(1) + ' ' + Y(p.v).toFixed(1) + 'L' + xy;
    d += (p && e.d - p.d <= M.GAP ? 'L' : 'M') + xy; p = e; }
  return gaps ? gd : d;
}
function draw() {
  const W = svg.clientWidth, H = svg.clientHeight; if (!W || !A) return;
  const sm = W < 520, pl = sm ? 44 : 56, pr = 12, pt = 12, pb = 28;
  const i0 = range ? Math.max(0, rows.length - range) : 0, vis = rows.slice(i0);
  const fc = A.fc, d0 = vis[0].d, d1 = fc[fc.length - 1].d;
  let lo = Infinity, hi = -Infinity;
  vis.forEach(e => { lo = Math.min(lo, e.c); hi = Math.max(hi, e.c); });
  fc.forEach(f => { lo = Math.min(lo, f.lo); hi = Math.max(hi, f.hi); });
  const padv = (hi - lo) * 0.06; lo -= padv; hi += padv;
  const dl = rows[rows.length - 1].d, xs = pl + (W - pl - pr) * (sm ? 0.80 : 0.86);
  const X = d => d <= dl ? pl + (d - d0) / Math.max(1, dl - d0) * (xs - pl) : xs + (d - dl) / (d1 - dl) * (W - pr - xs), Y = v => pt + (hi - v) / (hi - lo) * (H - pt - pb);
  const step = Math.pow(10, Math.floor(Math.log10((hi - lo) / 4))); const nice = [1, 2, 2.5, 5, 10].map(m => m * step).find(s => (hi - lo) / s <= 6);
  let g = '';
  for (let v = Math.ceil(lo / nice) * nice; v <= hi; v += nice) g += `<line x1="${pl}" x2="${W - pr}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--line)"/><text x="${pl - 8}" y="${Y(v) + 4}" text-anchor="end" font-size="12" fill="var(--mute)">${nf.format(v)}</text>`;
  const span = d1 - d0, mstep = span > 900 ? 6 : span > 400 ? 3 : span > 150 ? (sm ? 2 : 1) : 1;
  const mn = ['sty', 'lut', 'mar', 'kwi', 'maj', 'cze', 'lip', 'sie', 'wrz', 'paź', 'lis', 'gru'];
  const s0 = new Date(d0 * M.DAY); let m = new Date(Date.UTC(s0.getUTCFullYear(), s0.getUTCMonth() + 1, 1));
  while (m.getTime() / M.DAY <= dl) {
    if (m.getUTCMonth() % mstep === 0) { const x = X(m.getTime() / M.DAY); g += `<line x1="${x}" x2="${x}" y1="${H - pb}" y2="${H - pb + 4}" stroke="var(--mute)"/><text x="${x}" y="${H - 8}" text-anchor="middle" font-size="12" fill="var(--mute)">${mn[m.getUTCMonth()]}${m.getUTCMonth() === 0 || sm ? '' : ''}${m.getUTCMonth() === 0 ? ' ' + m.getUTCFullYear() : ''}</text>`; }
    m = new Date(Date.UTC(m.getUTCFullYear(), m.getUTCMonth() + 1, 1));
  }
  const last = rows[rows.length - 1], f0 = [{ d: last.d, lo: last.c, hi: last.c, lo95: last.c, hi95: last.c, p: last.c }, ...fc];
  const band = (a, b) => 'M' + f0.map(f => X(f.d).toFixed(1) + ' ' + Y(f[a]).toFixed(1)).join('L') + 'L' + f0.slice().reverse().map(f => X(f.d).toFixed(1) + ' ' + Y(f[b]).toFixed(1)).join('L') + 'Z';
  g += `<rect x="${xs}" y="${pt}" width="${W - pr - xs}" height="${H - pt - pb}" fill="var(--card)"/><text x="${(xs + W - pr) / 2}" y="${H - 8}" text-anchor="middle" font-size="12" fill="var(--mute)">prognoza</text>`;
  const SGh = FUND && FUND.cot && FUND.cot.signal;
  if (SGh && SGh.hist) {
    const held = SGh.hist.map(([w, p], i, a) => [w * 7 + 1, (i + 1 < a.length ? a[i + 1][0] : w + 1) * 7 + 1, p]); // od piątku tygodnia w do piątku kolejnego wpisu (pozycja trzymana także w tygodniach rolowania)
    if (SGh.current) { const f = Math.round(Date.parse(SGh.current.from + 'T00:00:00Z') / M.DAY); if (held.length) held[held.length - 1][1] = Math.min(held[held.length - 1][1], f); held.push([f, f + 7, SGh.current.pos]); }
    for (const [a, b, p] of held) { if (!p || b < d0 || a > dl) continue; const x1 = X(Math.max(a, d0)), x2 = X(Math.min(b, dl));
      g += `<rect x="${x1.toFixed(1)}" y="${pt}" width="${Math.max(0, x2 - x1).toFixed(1)}" height="${H - pt - pb}" fill="var(${p > 0 ? '--lbuy' : '--lsell'})"/>`; }
  }
  g += `<path d="${band('hi95', 'lo95')}" fill="var(--accw2)"/><path d="${band('hi', 'lo')}" fill="var(--accw)"/>`;
  g += `<path d="${seg(vis.map((e, k) => ({ d: e.d, v: A.sma50[i0 + k] })), X, Y)}" fill="none" stroke="var(--s3)" stroke-width="1.5" stroke-dasharray="5 4"/>`;
  g += `<path d="${seg(vis.map((e, k) => ({ d: e.d, v: A.sma20[i0 + k] })), X, Y)}" fill="none" stroke="var(--s2)" stroke-width="1.5"/>`;
  g += `<path d="${seg(vis.map(e => ({ d: e.d, v: e.c })), X, Y, true)}" fill="none" stroke="var(--s1)" stroke-width="1" stroke-dasharray="2 4" opacity=".7"/>`;
  g += `<path d="${seg(vis.map(e => ({ d: e.d, v: e.c })), X, Y)}" fill="none" stroke="var(--s1)" stroke-width="2" stroke-linejoin="round"/>`;
  g += `<path d="M${f0.map(f => X(f.d).toFixed(1) + ' ' + Y(f.p).toFixed(1)).join('L')}" fill="none" stroke="var(--acc)" stroke-width="2" stroke-dasharray="4 3"/>`;
  g += `<circle cx="${X(last.d)}" cy="${Y(last.c)}" r="4" fill="var(--s1)" stroke="var(--bg)" stroke-width="2"/>`;
  g += `<g id="hov"></g><rect x="${pl}" y="${pt}" width="${W - pl - pr}" height="${H - pt - pb}" fill="transparent" id="hit"/>`;
  svg.innerHTML = g;
  geo = { X, Y, pts: [...vis.map((e, k) => ({ d: e.d, c: e.c, i: i0 + k })), ...fc.map(f => ({ d: f.d, f }))], pt, H, pb };
}
function hover(ev) {
  if (!geo) return; const b = svg.getBoundingClientRect(), x = ev.clientX - b.left;
  let best = null, bd = Infinity; for (const p of geo.pts) { const dd = Math.abs(geo.X(p.d) - x); if (dd < bd) { bd = dd; best = p; } }
  if (!best) return; const px = geo.X(best.d);
  let html, y;
  if (best.f) { const f = best.f; y = geo.Y(f.p);
    html = `<div>${fmtD(f.d)} · prognoza +${f.h} ses.</div><div><span class="k" style="border-color:var(--acc)"></span><b>${nf.format(f.p)}</b> ${esc(INST.unit)}</div><div>80%: ${nf.format(f.lo)}–${nf.format(f.hi)}</div><div>95%: ${nf.format(f.lo95)}–${nf.format(f.hi95)}</div>`;
  } else { const i = best.i; y = geo.Y(best.c);
    html = `<div>${fmtD(best.d)}</div><div><span class="k" style="border-color:var(--s1)"></span><b>${nf.format(best.c)}</b> zamknięcie</div>` +
      (A.sma20[i] != null ? `<div><span class="k" style="border-color:var(--s2)"></span><b>${nf.format(A.sma20[i])}</b> średnia 20</div>` : '') +
      (A.sma50[i] != null ? `<div><span class="k" style="border-color:var(--s3)"></span><b>${nf.format(A.sma50[i])}</b> średnia 50</div>` : '');
  }
  svg.querySelector('#hov').innerHTML = `<line x1="${px}" x2="${px}" y1="${geo.pt}" y2="${geo.H - geo.pb}" stroke="var(--mute)" stroke-width="1"/><circle cx="${px}" cy="${y}" r="5" fill="${best.f ? 'var(--acc)' : 'var(--s1)'}" stroke="var(--bg)" stroke-width="2"/>`;
  tip.innerHTML = html; tip.style.display = 'block';
  const tw = tip.offsetWidth; tip.style.left = (px + 14 + tw > b.width ? px - tw - 14 : px + 14) + 'px'; tip.style.top = Math.max(4, y - 40) + 'px';
}
svg.addEventListener('pointermove', hover);
svg.addEventListener('pointerleave', () => { tip.style.display = 'none'; const h = svg.querySelector('#hov'); if (h) h.innerHTML = ''; });
const ro1 = new ResizeObserver(() => { draw(); drawRsi(); }); ro1.observe(svg);

// ---------- RSI ----------
const svg2 = $('c2'), tip2 = $('t2'); let geo2 = null;
function drawRsi() {
  const W = svg2.clientWidth, H = svg2.clientHeight; if (!W || !A) return;
  const pl = W < 520 ? 44 : 56, pr = 12, pt = 8, pb = 8, i0 = range ? Math.max(0, rows.length - range) : 0, vis = rows.slice(i0);
  const d0 = vis[0].d, d1 = vis[vis.length - 1].d;
  const X = d => pl + (d - d0) / Math.max(1, d1 - d0) * (W - pl - pr), Y = v => pt + (100 - v) / 100 * (H - pt - pb);
  let g = `<rect x="${pl}" y="${Y(70)}" width="${W - pl - pr}" height="${Y(30) - Y(70)}" fill="var(--card)"/>`;
  [30, 50, 70].forEach(v => g += `<line x1="${pl}" x2="${W - pr}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--line)"/><text x="${pl - 8}" y="${Y(v) + 4}" text-anchor="end" font-size="12" fill="var(--mute)">${v}</text>`);
  g += `<path d="${seg(vis.map((e, k) => ({ d: e.d, v: A.rsi[i0 + k] })), X, Y)}" fill="none" stroke="var(--s1)" stroke-width="2"/><g id="hov2"></g>`;
  svg2.innerHTML = g; geo2 = { X, Y, vis, i0, pt, H, pb };
}
svg2.addEventListener('pointermove', ev => {
  if (!geo2) return; const b = svg2.getBoundingClientRect(), x = ev.clientX - b.left;
  let bi = 0, bd = Infinity; geo2.vis.forEach((e, k) => { const dd = Math.abs(geo2.X(e.d) - x); if (dd < bd) { bd = dd; bi = k; } });
  const e = geo2.vis[bi], v = A.rsi[geo2.i0 + bi]; if (v == null) return;
  const px = geo2.X(e.d), py = geo2.Y(v);
  svg2.querySelector('#hov2').innerHTML = `<line x1="${px}" x2="${px}" y1="${geo2.pt}" y2="${geo2.H - geo2.pb}" stroke="var(--mute)"/><circle cx="${px}" cy="${py}" r="4" fill="var(--s1)" stroke="var(--bg)" stroke-width="2"/>`;
  tip2.innerHTML = `<div>${fmtD(e.d)}</div><b>RSI ${nf.format(v)}</b>`; tip2.style.display = 'block';
  const tw = tip2.offsetWidth; tip2.style.left = (px + 12 + tw > b.width ? px - tw - 12 : px + 12) + 'px'; tip2.style.top = '4px';
});
svg2.addEventListener('pointerleave', () => { tip2.style.display = 'none'; const h = svg2.querySelector('#hov2'); if (h) h.innerHTML = ''; });


// ---------- sygnały ----------
const cls = l => l === 'KUP' ? 'buy' : l === 'SPRZEDAJ' ? 'sell' : '';
const dPL = s => s.split('-').reverse().join('.');
const pct1 = v => new Intl.NumberFormat('pl-PL', { maximumFractionDigits: 1, minimumFractionDigits: 1, signDisplay: 'exceptZero' }).format(v * 100) + '%';
const pct2 = v => new Intl.NumberFormat('pl-PL', { maximumFractionDigits: 2, minimumFractionDigits: 2, signDisplay: 'exceptZero' }).format(v * 100) + '%';
function renderSignal(SG) {
  document.body.classList.toggle('nosig', !!SG && SG.enabled === false);
  if (SG && SG.enabled === false) { const S = SG.stats;
    $('sbox').innerHTML = `<span class="pill">BRAK</span><p>Sygnały KUP/SPRZEDAJ są wyłączone dla tego instrumentu: w teście ${esc(S.from.slice(0, 4))}–${esc(S.to.slice(0, 4))} model pozycji funduszy nie dawał wiarygodnej przewagi (średnio ${esc(pct1(S.ann))} rocznie wobec ${esc(pct1(S.annBH))} przy kupnie i trzymaniu, największy spadek ${esc(pct1(S.mdd))}, trafność ${esc(pc.format(S.hit))}). Aplikacja pokazuje notowania i zakres prognozy.<br><small>Wynik modelu statystycznego, nie rekomendacja inwestycyjna.</small></p>`; return; }
  if (!SG || !SG.next) { $('sbox').innerHTML = '<p>Sygnał modelu niedostępny – brak danych CFTC.</p>'; return; }
  const n = SG.next, c = SG.current, thr = SG.thr;
  const why = n.why || (n.prob != null
    ? `Prawdopodobieństwo wzrostu w tygodniu: ${pc.format(n.prob)}. Sygnał KUP powstaje powyżej ${pc.format(0.5 + thr)}, SPRZEDAJ poniżej ${pc.format(0.5 - thr)}.`
    : (n.pos ? `Odczyt modelu ${pct2(n.p)} na tydzień przekracza próg ±${pct2(thr).replace('+', '')}.` : `Odczyt modelu ${pct2(n.p)} na tydzień mieści się w progu ±${pct2(thr).replace('+', '')} – bez pozycji.`));
  $('sbox').innerHTML = `<span class="pill ${cls(n.label)}">${esc(n.label)}</span><p>Sygnał na tydzień od zamknięcia sesji ${esc(dPL(n.from))}. ${esc(why)}${c ? ` Obecnie: ${esc(c.label)} (od ${esc(dPL(c.from))}).` : ''}<br><small>Wynik modelu statystycznego, nie rekomendacja inwestycyjna.</small></p>`;
  if (SG.check) { const k = SG.check, y4 = d => d.slice(0, 4);
    $('sbox').querySelector('p').insertAdjacentHTML('beforeend', `<br><small>Sygnał eksperymentalny: wariant dobrany na latach ${y4(k.sel.from)}–${y4(k.sel.to)} (średnio ${esc(pct1(k.sel.ann))} rocznie), w niezależnym sprawdzeniu ${y4(k.hold.from)}–${y4(k.hold.to)}: ${esc(pct1(k.hold.ann))} rocznie (kup i trzymaj: ${esc(pct1(k.hold.annBH))}). Przewaga nie jest statystycznie potwierdzona.</small>`); }
  if ($('sdesc')) $('sdesc').textContent = SG.desc || '';
  const S = SG.stats;
  $('sstat').innerHTML = [[pct1(S.ann), 'średnio rocznie (kup i trzymaj: ' + pct1(S.annBH) + ')'], [pct1(S.mdd), 'największe obsunięcie'], [pc.format(S.hit), 'trafnych tygodni w pozycji'], [pc.format(S.inMarket), 'czasu w pozycji'], [String(S.trades), 'zmian pozycji w ' + S.from.slice(0, 4) + '–' + S.to.slice(0, 4)]]
    .map(([b, s]) => `<div><b>${esc(b)}</b><span>${esc(s)}</span></div>`).join('');
  const ys = Object.entries(S.years), mx = Math.max(...ys.map(([, v]) => Math.abs(v)), 0.01);
  $('syears').innerHTML = ys.map(([y, v]) => { const w = Math.abs(v) / mx * 50; return `<div class="yr"><span>${esc(y)}</span><span class="tr"><i style="${v >= 0 ? 'left:50%' : 'right:50%'};width:${w.toFixed(1)}%;background:${v >= 0 ? '#2b8a3e' : '#c92a2a'}"></i></span><span>${esc(pct1(v))}</span></div>`; }).join('');
  const ch = []; SG.hist.forEach((h, i, a) => { if (i && h[1] !== a[i - 1][1]) ch.push(h); });
  const lab = p => p > 0 ? 'KUP' : p < 0 ? 'SPRZEDAJ' : 'CZEKAJ';
  const items = ch.slice(-7).map(([w, p]) => [dPL(new Date((w * 7 + 1) * M.DAY).toISOString().slice(0, 10)), lab(p), 'test']);
  if (c) items.push([dPL(c.from), c.label, 'obecnie']); items.push([dPL(n.from), n.label, 'od najbliższego zamknięcia']);
  $('schg').innerHTML = items.reverse().map(([d, l, k]) => `<li><span>${esc(d)} <small class="note">${esc(k === 'test' ? '' : '· ' + k)}</small></span><span class="tag ${cls(l)}">${esc(l)}</span></li>`).join('');
  drawCurve(); renderJournal();
}
function renderJournal() {
  const J = (FUND && FUND.journal) || []; if (!$('jlist')) return;
  const done = J.filter(e => e.exit != null), pos = done.filter(e => e.pos), hits = pos.filter(e => e.hit).length;
  const cum = done.reduce((a, e) => a * (1 + (e.ret || 0)), 1) - 1;
  const pl = n => n === 1 ? 'pozycja' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'pozycje' : 'pozycji';
  $('jsum').textContent = !J.length ? 'Dziennik zacznie się od najbliższego sygnału.'
    : pos.length ? `Od ${dPL(J[0].from)}: ${pos.length} ${pl(pos.length)} rozliczonych, trafnych ${hits} (${pc.format(hits / pos.length)}), łączny wynik ${pct1(cum)}.`
    : `Od ${dPL(J[0].from)}: rozliczonych tygodni ${done.length}, na razie bez pozycji. Wpisy rozliczają się tydzień po wejściu.`;
  $('jlist').innerHTML = J.slice(-10).reverse().map(e => {
    const st = e.exit != null ? `${nf.format(e.entry)} → ${nf.format(e.exit)} (${pct1(e.move)})${e.hit === true ? ' · trafny' : e.hit === false ? ' · chybiony' : ''}`
      : e.entry != null ? `w trakcie · wejście ${nf.format(e.entry)}` : 'czeka na zamknięcie sesji';
    return `<li><span>${esc(dPL(e.from))} <small class="note">· ${esc(st)}</small></span><span class="tag ${cls(e.label)}">${esc(e.label || '–')}</span></li>`;
  }).join('');
}
const svg5 = $('c5'), tip5 = $('t5'); let g5 = null;
function drawCurve() {
  const W = svg5.clientWidth, H = svg5.clientHeight; const SG = FUND && FUND.cot && FUND.cot.signal; if (!W || !SG) return;
  const c = SG.curve, pl = 40, pr = 8, pt = 8, pb = 22, lo = Math.min(...c.map(e => e[1]), 1) * 0.95, hi = Math.max(...c.map(e => e[1])) * 1.05;
  const X = w => pl + (w - c[0][0]) / (c[c.length - 1][0] - c[0][0]) * (W - pl - pr), Y = v => pt + (hi - v) / (hi - lo) * (H - pt - pb);
  let g = '';
  const st = hi - lo > 2 ? 1 : 0.5; for (let v = Math.ceil(lo / st) * st; v <= hi; v += st) g += `<line x1="${pl}" x2="${W - pr}" y1="${Y(v)}" y2="${Y(v)}" stroke="${v === 1 ? 'var(--mute)' : 'var(--line)'}"/><text x="${pl - 6}" y="${Y(v) + 4}" text-anchor="end" font-size="12" fill="var(--mute)">${String(v).replace('.', ',')}</text>`;
  let yr = +SG.stats.from.slice(0, 4) + 1; const step = W < 520 ? 2 : 1;
  while (yr <= +SG.stats.to.slice(0, 4)) { const x = X((Date.UTC(yr, 0, 1) / M.DAY + 3) / 7); if ((yr - 1) % step === 0) g += `<text x="${x}" y="${H - 6}" text-anchor="middle" font-size="12" fill="var(--mute)">${yr}</text>`; yr++; }
  g += `<path d="M${c.map(e => X(e[0]).toFixed(1) + ' ' + Y(e[1]).toFixed(1)).join('L')}" fill="none" stroke="var(--s1)" stroke-width="2"/><g id="hov5"></g>`;
  svg5.innerHTML = g; g5 = { X, Y, c, pt, H, pb };
}
svg5.addEventListener('pointermove', ev => { if (!g5) return; const b = svg5.getBoundingClientRect(), x = ev.clientX - b.left;
  let e = g5.c[0], bd = Infinity; for (const k of g5.c) { const dd = Math.abs(g5.X(k[0]) - x); if (dd < bd) { bd = dd; e = k; } }
  const px = g5.X(e[0]), py = g5.Y(e[1]);
  svg5.querySelector('#hov5').innerHTML = `<line x1="${px}" x2="${px}" y1="${g5.pt}" y2="${g5.H - g5.pb}" stroke="var(--mute)"/><circle cx="${px}" cy="${py}" r="4" fill="var(--s1)" stroke="var(--bg)" stroke-width="2"/>`;
  tip5.innerHTML = `<div>${fmtD(e[0] * 7 + 1)}</div><b>${new Intl.NumberFormat('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(e[1])}</b> USD`; tip5.style.display = 'block';
  const tw = tip5.offsetWidth; tip5.style.left = (px + 12 + tw > b.width ? px - tw - 12 : px + 12) + 'px'; tip5.style.top = '4px'; });
svg5.addEventListener('pointerleave', () => { tip5.style.display = 'none'; const h = svg5.querySelector('#hov5'); if (h) h.innerHTML = ''; });
new ResizeObserver(() => drawCurve()).observe(svg5);

// ---------- powiadomienia push ----------
const b64u = s => { const p = '='.repeat((4 - s.length % 4) % 4), r = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from([...r].map(c => c.charCodeAt(0))); };
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const PUSH_CATS = [['kakao', 'Kakao', 'zmiana sygnału (model sprawdzony)'], ['kawa', 'Kawa', 'zmiana sygnału eksperymentalnego'], ['cukier', 'Cukier', 'zmiana sygnału eksperymentalnego'],
  ['ropa', 'Ropa', 'zmiana sygnału eksperymentalnego'], ['gaz', 'Gaz', 'zmiana sygnału eksperymentalnego'], ['ant', 'Anthropic', 'ruch kursu o kolejne 5% w ciągu dnia'],
  ['okazje_gpw', 'Okazje – spółki GPW', 'nowe ustawienia techniczne'], ['okazje_sur', 'Okazje – surowce', 'nowe ustawienia techniczne'],
  ...[['kakao', 'Kakao'], ['kawa', 'Kawa'], ['cukier', 'Cukier'], ['ropa', 'Ropa'], ['gaz', 'Gaz']].map(([id, n]) => ['ruch_' + id, n + ' – ruch ±2%', 'kurs zmienia się o kolejne 2% od poprzedniego zamknięcia (w górę lub w dół)']),
  ['tydzien', 'Podsumowanie tygodnia', 'w sobotę: sygnały na nowy tydzień, wyniki dziennika i największe ruchy tygodnia']];
async function renderPush(msg) {
  const box = $('push');
  const ok = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  if (!ok || !standalone()) {
    box.innerHTML = `<p style="margin-top:0">Powiadomienia działają, gdy aplikacja jest dodana do ekranu początkowego iPhone'a (iOS 16.4 lub nowszy): w Safari stuknij <b>Udostępnij</b> → <b>Do ekranu początkowego</b>, a potem otwórz aplikację z ikony i wróć do tej sekcji.</p>`;
    return;
  }
  const reg = await navigator.serviceWorker.ready, sub = await reg.pushManager.getSubscription();
  if (!sub) {
    box.innerHTML = `<p style="margin-top:0">Powiadomienia o zmianach sygnałów, dużych ruchach kursu Anthropic i nowych okazjach. Po włączeniu wybierzesz, które chcesz dostawać.</p><button id="pon" type="button">Włącz powiadomienia</button><p class="note" id="pmsg">${esc(msg || '')}</p>`;
    $('pon').addEventListener('click', async () => {
      try {
        const perm = await Notification.requestPermission();
        if (perm !== 'granted') { renderPush('Brak zgody na powiadomienia – możesz ją włączyć w Ustawieniach iPhone\'a → Powiadomienia → Notowania.'); return; }
        await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64u(VAPID_PUBLIC) });
        renderPush();
      } catch (e) { renderPush('Nie udało się włączyć powiadomień: ' + e.message); }
    });
    return;
  }
  // wybór kategorii zapisywany w polu prefs tekstu subskrypcji (sekret PUSH_SUBSCRIPTION) – GitHub wysyła tylko wybrane
  let prefs = PUSH_CATS.map(c => c[0]), copied = null;
  try { const p = JSON.parse(localStorage.getItem('notify-prefs')), known = JSON.parse(localStorage.getItem('notify-known') || 'null');
    if (Array.isArray(p)) prefs = [...p, ...PUSH_CATS.map(c => c[0]).filter(c => Array.isArray(known) && !known.includes(c) && !p.includes(c))]; // nowe kategorie domyślnie włączone
    localStorage.setItem('notify-known', JSON.stringify(PUSH_CATS.map(c => c[0]))); copied = localStorage.getItem('notify-copied'); } catch (e) {}
  const json = () => JSON.stringify({ ...sub.toJSON(), prefs });
  box.innerHTML = `<p style="margin-top:0"><b>Powiadomienia są włączone na tym telefonie.</b> Wybierz, o czym chcesz dostawać wiadomości:</p>
   <div class="pcats">${PUSH_CATS.map(([id, lab, d]) => `<label><input type="checkbox" value="${id}"${prefs.includes(id) ? ' checked' : ''}> <span><b>${esc(lab)}</b> <small class="note">${esc(d)}</small></span></label>`).join('')}</div>
   <p>Potem skopiuj poniższy tekst i zapisz go w GitHubie jako sekret <b>PUSH_SUBSCRIPTION</b> (repozytorium → Settings → Secrets and variables → Actions → PUSH_SUBSCRIPTION → Update, a za pierwszym razem New repository secret). Po każdej zmianie wyboru tekst trzeba skopiować i zapisać ponownie.</p>
   <textarea id="psub" readonly></textarea><div class="bar" style="margin-top:8px"><button id="pcopy" type="button">Kopiuj</button><button id="poff" type="button">Wyłącz powiadomienia</button></div><p class="note" id="pmsg">${esc(msg || '')}</p>`;
  const sync = () => { $('psub').value = json(); if (copied && copied !== json()) $('pmsg').textContent = 'Wybór zmieniony – skopiuj tekst i podmień sekret PUSH_SUBSCRIPTION w GitHubie, inaczej obowiązuje poprzedni wybór.'; };
  sync();
  box.querySelectorAll('.pcats input').forEach(cb => cb.addEventListener('change', () => {
    prefs = [...box.querySelectorAll('.pcats input:checked')].map(x => x.value);
    try { localStorage.setItem('notify-prefs', JSON.stringify(prefs)); } catch (e) {}
    if (!copied) copied = '-'; sync();
  }));
  $('pcopy').addEventListener('click', async () => {
    const t = json();
    try { await navigator.clipboard.writeText(t); $('pmsg').textContent = 'Skopiowano. Wklej tekst jako sekret PUSH_SUBSCRIPTION w GitHubie.'; } catch (e) { $('psub').select(); $('pmsg').textContent = 'Zaznaczono tekst – skopiuj go ręcznie.'; }
    copied = t; try { localStorage.setItem('notify-copied', t); } catch (e) {}
  });
  $('poff').addEventListener('click', async () => { await sub.unsubscribe(); renderPush('Powiadomienia wyłączone. Usuń też sekret PUSH_SUBSCRIPTION w GitHubie.'); });
}
renderPush();

// ---------- fundamenty ----------
const wkD = w => w * 7 - 3;
const W0d = s => s + 'T00:00:00Z'; // tydzień -> poniedziałek (dni od 1970-01-01)
function renderFund() {
  const C = FUND.cot, x = C.x, sgn = v => (v > 0 ? '+' : '') ;
  $('fasof').textContent = 'Stan na ' + FUND.asof + '. Ostatni raport CFTC z ' + fmtD(wkD(C.last[0]) + 1) + '; pogoda: 30 dni wstecz i prognoza do ' + fmtD(Math.round(Date.parse(W0d(FUND.wx.daily[FUND.wx.daily.length - 1][0])) / M.DAY)) + '.';
  const p1 = C.pred1 * 100, p2 = C.pred2 * 100, pp1 = new Intl.NumberFormat('pl-PL', { maximumFractionDigits: 1, minimumFractionDigits: 1, signDisplay: 'exceptZero' });
  $('cotk').innerHTML = `<div class="big">${esc(pp1.format(C.last[1]))}%</div><p style="margin:4px 0 8px">Fundusze ${C.last[1] < 0 ? 'utrzymują przewagę pozycji na spadek' : 'utrzymują przewagę pozycji na wzrost'}; zmiana w 4 tygodnie: ${esc(pp1.format(x[1]))} pkt, poziom ${x[2] < -1 ? 'wyraźnie niższy' : x[2] > 1 ? 'wyraźnie wyższy' : 'zbliżony'} niż średnia z 3 lat. Sygnał modelu: <b>${esc(pp1.format(p1))}%</b> w tydzień, <b>${esc(pp1.format(p2))}%</b> w 2 tygodnie.</p>`;
  const W = FUND.wx, row = (lab, a, n) => { const mx = Math.max(a, n) * 1.15 || 1, d = Math.round((a / n - 1) * 100);
    return `<div class="hb"><span>${lab}</span><span class="tr"><i style="width:${(a / mx * 100).toFixed(1)}%"></i><b style="left:${(n / mx * 100).toFixed(1)}%"></b></span><span>${a} mm <small>(${d > 0 ? '+' : ''}${d}%)</small></span></div>`; };
  $('wxk').innerHTML = `<p class="note" style="margin:0">Słupek – opady, kreska – norma dla tego okresu.</p>
   <div style="font-size:14px;font-weight:600;margin-top:6px">Ostatnie 30 dni</div>${row('Wyb. Kości Sł.', ...W.past30.ci)}${row('Ghana', ...W.past30.gh)}
   <div style="font-size:14px;font-weight:600;margin-top:6px">Prognoza na 14 dni</div>${row('Wyb. Kości Sł.', ...W.next14.ci)}${row('Ghana', ...W.next14.gh)}`;
  const D = FUND.dxy, pr = v => pp1.format(v * 100) + '%';
  $('dxk').innerHTML = `<div class="big">${esc(new Intl.NumberFormat('pl-PL', { minimumFractionDigits: 2 }).format(D.last))}</div><p style="margin:4px 0 0">${esc(pr(D.ch1))} w tydzień, ${esc(pr(D.ch4))} w 4 tygodnie.</p>`;
  drawCot(); drawWx(); renderFactors();
}
function renderFactors() {
  const f = FUND.factors || {}, C = FUND.cot || {}, D = FUND.dxy, W = FUND.wx, p1 = v => pct1(v / 100), IN = 'w modelu', NO = 'sprawdzony – bez poprawy', NA = 'niesprawdzony – brak danych';
  const pp = new Intl.NumberFormat('pl-PL', { maximumFractionDigits: 2, minimumFractionDigits: 2, signDisplay: 'exceptZero' });
  const onP = f.oni ? (f.oni.value >= 1.5 ? 'silne El Niño' : f.oni.value >= 0.5 ? 'El Niño' : f.oni.value <= -1.5 ? 'silna La Niña' : f.oni.value <= -0.5 ? 'La Niña' : 'faza neutralna') : '';
  const m = new Date().getMonth();
  const rows = [
    ['Pozycje funduszy (CFTC, managed money)', C.last ? `${p1(C.last[1])} otwartych kontraktów netto; zmiana 4 tyg. ${pct1(C.x[1] / 100).replace('%', ' pkt')}` : '–', IN, 'Jedyny czynnik, który poprawił sygnały w obu okresach.'],
    ['Producenci i przetwórcy (CFTC)', f.pm ? `${p1(f.pm.last)} netto (zabezpieczenia sprzedaży); zmiana 4 tyg. ${pct1(f.pm.ch4 / 100).replace('%', ' pkt')}` : '–', NO, 'Gorsze wyniki w obu okresach.'],
    ['Dealerzy swap (CFTC)', f.sw ? `${p1(f.sw.last)} netto; zmiana 4 tyg. ${pct1(f.sw.ch4 / 100).replace('%', ' pkt')}` : '–', NO, 'Niższa trafność, duże obsunięcia w 2024–2026.'],
    ['Otwarte kontrakty', f.oi ? `${nf.format(f.oi.last)} kontraktów; ${pct1(f.oi.ch4)} w 4 tyg.` : '–', NO, 'Gorsze wyniki w 2024–2026.'],
    ['El Niño / La Niña (indeks ONI)', f.oni ? `${pp.format(f.oni.value)} (${f.oni.season} ${f.oni.year}) – ${onP}` : '–', NO, 'Nie pomaga w horyzoncie tygodnia. El Niño bywa łączone z suchszą pogodą w Afryce Zachodniej i słabszymi zbiorami w kolejnych miesiącach.'],
    ['Opady w regionach upraw', W ? `30 dni: Wyb. Kości Sł. ${W.past30.ci[0]} mm (norma ${W.past30.ci[1]}), Ghana ${W.past30.gh[0]} mm (norma ${W.past30.gh[1]})` : '–', NO, 'Rynek reaguje na prognozy pogody szybciej niż w ciągu tygodnia.'],
    ['Dolar amerykański (DXY)', D ? `${new Intl.NumberFormat('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(D.last)}; ${pct1(D.ch4)} w 4 tyg.` : '–', NO, ''],
    ['Funt (GBP/USD) – rynek londyński', f.gbp ? `${new Intl.NumberFormat('pl-PL', { minimumFractionDigits: 4 }).format(f.gbp.last)}; ${pct1(f.gbp.ch4)} w 4 tyg.` : '–', NO, 'Notowań kakao w Londynie nie ma w darmowych źródłach – sprawdzono tylko kurs funta.'],
    ['Sezonowość i styczniowy przegląd indeksów', m === 11 || m === 0 ? 'Zbliża się / trwa okres przeglądu indeksów surowcowych (I połowa stycznia).' : 'Okres przeglądu indeksów: I połowa stycznia.', NO, 'W latach 2013–2026 tygodnie 1–21 stycznia: średnio −0,7% wobec +0,1% w pozostałych (różnica nieistotna statystycznie).'],
    ['Wskaźniki techniczne (14, m.in. średnie, RSI, momentum)', 'zob. sygnały techniczne', NO, ''],
    ['Dostawy do portów, zapasy ICE, prognozy zbiorów, przemiał, polityka krajów uprawy', '–', NA, 'Brak darmowych danych historycznych do testu.']];
  $('ftab').innerHTML = '<thead><tr><th>Czynnik</th><th>Odczyt</th><th>Status</th><th>Uwagi</th></tr></thead><tbody>' + rows.map(r => `<tr><td>${esc(r[0])}</td><td>${esc(r[1])}</td><td><span class="tag ${r[2] === IN ? 'buy' : ''}" style="${r[2] === IN ? '' : 'background:var(--line);color:var(--ink)'}">${esc(r[2])}</span></td><td>${esc(r[3])}</td></tr>`).join('') + '</tbody>';
  $('fnote').textContent = f.cftcDate ? `Dane CFTC z raportu ${dPL(f.cftcDate)}; ONI publikowany co miesiąc przez NOAA z opóźnieniem ok. 1–2 miesięcy.` : '';
}
const svg3 = $('c3'), tip3 = $('t3'); let g3 = null;
function drawCot() {
  const W = svg3.clientWidth, H = svg3.clientHeight; if (!W || !FUND || !FUND.cot) return;
  const h = FUND.cot.hist, pl = 40, pr = 8, pt = 8, pb = 22;
  const lo = Math.min(...h.map(e => e[1]), 0) - 2, hi = Math.max(...h.map(e => e[1]), 0) + 2, d0 = h[0][0], d1 = h[h.length - 1][0];
  const X = w => pl + (w - d0) / (d1 - d0) * (W - pl - pr), Y = v => pt + (hi - v) / (hi - lo) * (H - pt - pb);
  let g = '';
  for (const v of [-20, -10, 0, 10, 20, 30, 40]) if (v >= lo && v <= hi) g += `<line x1="${pl}" x2="${W - pr}" y1="${Y(v)}" y2="${Y(v)}" stroke="${v ? 'var(--line)' : 'var(--mute)'}"/><text x="${pl - 6}" y="${Y(v) + 4}" text-anchor="end" font-size="12" fill="var(--mute)">${v}%</text>`;
  let yr = new Date(wkD(d0) * M.DAY).getUTCFullYear() + 1;
  while (Date.UTC(yr, 0, 1) / M.DAY <= wkD(d1)) { const x = X((Date.UTC(yr, 0, 1) / M.DAY + 3) / 7); g += `<text x="${x}" y="${H - 6}" text-anchor="middle" font-size="12" fill="var(--mute)">${yr}</text>`; yr++; }
  g += `<path d="M${h.map(e => X(e[0]).toFixed(1) + ' ' + Y(e[1]).toFixed(1)).join('L')}" fill="none" stroke="var(--s1)" stroke-width="2"/><g id="hov3"></g>`;
  svg3.innerHTML = g; g3 = { X, Y, h, pt, H, pb };
}
svg3.addEventListener('pointermove', ev => { if (!g3) return; const b = svg3.getBoundingClientRect(), x = ev.clientX - b.left;
  let e = g3.h[0], bd = Infinity; for (const k of g3.h) { const dd = Math.abs(g3.X(k[0]) - x); if (dd < bd) { bd = dd; e = k; } }
  const px = g3.X(e[0]), py = g3.Y(e[1]);
  svg3.querySelector('#hov3').innerHTML = `<line x1="${px}" x2="${px}" y1="${g3.pt}" y2="${g3.H - g3.pb}" stroke="var(--mute)"/><circle cx="${px}" cy="${py}" r="4" fill="var(--s1)" stroke="var(--bg)" stroke-width="2"/>`;
  tip3.innerHTML = `<div>raport z ${fmtD(wkD(e[0]) + 1)}</div><b>${pf.format(e[1])}%</b> netto`; tip3.style.display = 'block';
  const tw = tip3.offsetWidth; tip3.style.left = (px + 12 + tw > b.width ? px - tw - 12 : px + 12) + 'px'; tip3.style.top = '4px'; });
svg3.addEventListener('pointerleave', () => { tip3.style.display = 'none'; const h = svg3.querySelector('#hov3'); if (h) h.innerHTML = ''; });
const svg4 = $('c4'), tip4 = $('t4'); let g4 = null;
function drawWx() {
  const W = svg4.clientWidth, H = svg4.clientHeight; if (!W || !FUND || !FUND.wx) return;
  const dd = FUND.wx.daily.map(([d, a, n]) => ({ d: Math.round(Date.parse(d + 'T00:00:00Z') / M.DAY), s: d, a: +a, n: +n }));
  const today = Math.round(Date.parse(FUND.wx.today + 'T00:00:00Z') / M.DAY), pl = 34, pr = 8, pt = 8, pb = 22;
  const hi = Math.max(...dd.map(e => Math.max(e.a, e.n))) * 1.1, bw = (W - pl - pr) / dd.length;
  const X = i => pl + i * bw, Y = v => pt + (hi - v) / hi * (H - pt - pb);
  let g = '';
  for (const v of [0, 5, 10, 15]) if (v <= hi) g += `<line x1="${pl}" x2="${W - pr}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--line)"/><text x="${pl - 6}" y="${Y(v) + 4}" text-anchor="end" font-size="12" fill="var(--mute)">${v}</text>`;
  dd.forEach((e, i) => { const fut = e.d >= today; g += `<rect x="${(X(i) + 1).toFixed(1)}" y="${Y(e.a).toFixed(1)}" width="${Math.max(1, bw - 2).toFixed(1)}" height="${(Y(0) - Y(e.a)).toFixed(1)}" rx="1.5" fill="var(--s2)" opacity="${fut ? 0.45 : 1}"/>`; });
  g += `<path d="M${dd.map((e, i) => (X(i) + bw / 2).toFixed(1) + ' ' + Y(e.n).toFixed(1)).join('L')}" fill="none" stroke="var(--ink)" stroke-width="1.5"/>`;
  const ti = dd.findIndex(e => e.d === today);
  g += `<line x1="${X(ti)}" x2="${X(ti)}" y1="${pt}" y2="${H - pb}" stroke="var(--mute)" stroke-dasharray="3 3"/><text x="${X(ti) + 4}" y="${pt + 10}" font-size="12" fill="var(--mute)">prognoza</text>`;
  [0, ti, dd.length - 1].forEach((i, k) => g += `<text x="${X(i) + (k === 2 ? bw : 0)}" y="${H - 6}" text-anchor="${k === 0 ? 'start' : k === 2 ? 'end' : 'middle'}" font-size="12" fill="var(--mute)">${fmtD(dd[i].d, false)}</text>`);
  g += '<g id="hov4"></g>'; svg4.innerHTML = g; g4 = { X, Y, dd, bw, pt, H, pb, today };
}
svg4.addEventListener('pointermove', ev => { if (!g4) return; const b = svg4.getBoundingClientRect(), x = ev.clientX - b.left;
  const i = Math.max(0, Math.min(g4.dd.length - 1, Math.floor((x - g4.X(0)) / g4.bw))), e = g4.dd[i], px = g4.X(i) + g4.bw / 2;
  svg4.querySelector('#hov4').innerHTML = `<line x1="${px}" x2="${px}" y1="${g4.pt}" y2="${g4.H - g4.pb}" stroke="var(--mute)"/>`;
  tip4.innerHTML = `<div>${fmtD(e.d)}${e.d >= g4.today ? ' · prognoza' : ''}</div><b>${String(e.a).replace('.', ',')} mm</b> opady<br>${String(e.n).replace('.', ',')} mm norma`; tip4.style.display = 'block';
  const tw = tip4.offsetWidth; tip4.style.left = (px + 12 + tw > b.width ? px - tw - 12 : px + 12) + 'px'; tip4.style.top = '4px'; });
svg4.addEventListener('pointerleave', () => { tip4.style.display = 'none'; const h = svg4.querySelector('#hov4'); if (h) h.innerHTML = ''; });
const ro2 = new ResizeObserver(() => { drawCot(); drawWx(); }); ro2.observe(svg3); ro2.observe(svg4);

document.querySelectorAll('[data-r]').forEach(x => x.setAttribute('aria-pressed', +x.dataset.r === range));
document.querySelectorAll('[data-r]').forEach(bn => bn.addEventListener('click', () => {
  range = +bn.dataset.r; try { localStorage.setItem('kakao-range', range); } catch (e) {} document.querySelectorAll('[data-r]').forEach(x => x.setAttribute('aria-pressed', x === bn)); draw(); drawRsi();
}));

// ---------- dane ----------
const fmtT = isoS => { const d = new Date(isoS); return d.toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Warsaw' }); };
async function loadData(force) {
  document.body.classList.add('loading'); $('upd').textContent = 'Wczytywanie danych…';
  try {
    pickInst();
    const r = await fetch(INST.file + (force ? '?t=' + Date.now() : ''), { cache: force ? 'reload' : 'no-cache' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const J = await r.json();
    rows = J.price.rows.map(([d, c]) => ({ d, c }));
    FUND = { asof: fmtT(J.updated).slice(0, 10), cot: J.cot, dxy: J.dxy, wx: J.wx, fresh: J.fresh || {}, journal: J.journal || [], factors: J.factors || {} };
    note = 'notowania do ' + fmtT(J.price.asOf) + (J.price.roll ? ' · kontrakt ' + J.price.roll.name : '');
    render();
    renderLive(force, J.price.asOf); renderNews(force);
    const stale = Object.entries(FUND.fresh).filter(([, v]) => !v).map(([k]) => ({ price: 'notowania', cot: 'CFTC', dxy: 'dolar', wx: 'pogoda' }[k]));
    $('upd').textContent = 'Aktualizacja: ' + fmtT(J.updated) + (stale.length ? ' · z poprzedniej aktualizacji: ' + stale.join(', ') : '') + (navigator.onLine === false ? ' · tryb offline' : '');
  } catch (e) {
    $('upd').textContent = 'Nie udało się wczytać danych (' + e.message + '). Sprawdź połączenie i spróbuj ponownie.';
  } finally { document.body.classList.remove('loading'); }
}
// kurs bieżący (co ok. 30–60 min z data/live.json) – modele i sygnały liczone są z cen zamknięcia
const hmW = t => new Date(t * 1000).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Warsaw' });
const dmW = t => new Date(t * 1000).toLocaleDateString('pl-PL', { day: '2-digit', month: '2-digit', timeZone: 'Europe/Warsaw' });
function intraSvg(it) { // wykres dnia: przebieg ostatniej sesji co 15 min
  const P = it.intra, vals = P.map(e => e[1]).concat(it.prev != null ? [it.prev] : []), lo = Math.min(...vals), hi = Math.max(...vals), sp = hi - lo || 1;
  const t0 = P[0][0], t1 = P[P.length - 1][0], X = t => t1 > t0 ? (t - t0) / (t1 - t0) * 300 : 150, Y = v => 4 + (hi - v) / sp * 62;
  const last = P[P.length - 1][1], ch = it.prev ? (last / it.prev - 1) * 100 : null, col = ch == null || ch >= 0 ? '#69db7c' : '#ff8787';
  let g = `<svg viewBox="0 0 300 70" preserveAspectRatio="none" role="img" aria-label="Przebieg ostatniej sesji">`;
  if (it.prev != null) g += `<line x1="0" x2="300" y1="${Y(it.prev).toFixed(1)}" y2="${Y(it.prev).toFixed(1)}" stroke="#f6ece4" stroke-opacity=".35" stroke-dasharray="4 4" vector-effect="non-scaling-stroke"/>`;
  g += `<polyline points="${P.map(e => X(e[0]).toFixed(1) + ',' + Y(e[1]).toFixed(1)).join(' ')}" fill="none" stroke="${col}" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>`;
  return `<div class="intra"><small>Sesja ${esc(dmW(t1))}${ch != null ? ` · ${esc(pf.format(ch))}% od poprzedniego zamknięcia (linia przerywana)` : ''} · min ${nf.format(Math.min(...P.map(e => e[1])))}, maks ${nf.format(Math.max(...P.map(e => e[1])))}</small>${g}<div class="ilab"><span>${esc(hmW(t0))}</span><span>czas warszawski, co 15 min</span><span>${esc(hmW(t1))}</span></div></div>`;
}
let LIVE = null;
async function renderLive(force, asOf) {
  const el = $('live'); if (!el) return;
  try {
    const L = await fetch('data/live.json' + (force ? '?t=' + Date.now() : ''), { cache: force ? 'reload' : 'no-cache' }).then(r => (r.ok ? r.json() : null));
    LIVE = L; renderTerm();
    const it = L && L.items && L.items[INST.id];
    if (!it) { el.hidden = true; return; }
    let h = '';
    if (it.time * 1000 > Date.parse(asOf)) {
      const ch = it.prev ? (it.price / it.prev - 1) * 100 : null;
      h += `<b>Kurs bieżący: ${nf.format(it.price)} ${esc(INST.unit)}</b>${ch != null ? ` <span class="${ch >= 0 ? 'up' : 'dn'}">${esc(pf.format(ch))}% od poprzedniego zamknięcia</span>` : ''}<br><small>Notowanie z ${esc(fmtT(new Date(it.time * 1000).toISOString()))}. Prognoza i sygnały liczone są z cen zamknięcia, raz dziennie po sesji.</small>`;
    }
    if (it.intra && it.intra.length >= 3) h += intraSvg(it);
    if (!h) { el.hidden = true; return; }
    el.innerHTML = h; el.hidden = false;
  } catch { el.hidden = true; }
}
// krzywa terminowa kakao (z data/live.json)
const MPL = ['sty', 'lut', 'mar', 'kwi', 'maj', 'cze', 'lip', 'sie', 'wrz', 'paź', 'lis', 'gru'], mLab = c => MPL['FGHJKMNQUVXZ'.indexOf(c[0])] + ' ' + c.slice(1);
const svg6 = $('c6'), tip6 = $('t6'); let g6 = null;
function renderTerm() {
  if (!svg6 || INST.id !== 'kakao') return;
  const C = LIVE && LIVE.curve && LIVE.curve.kakao;
  if (!C) { $('tsk').textContent = 'Brak danych o kolejnych kontraktach – pojawią się po najbliższej szybkiej aktualizacji.'; svg6.innerHTML = ''; $('tsn').textContent = ''; return; }
  const st = { backwardation: 'Backwardation – dalsze kontrakty tańsze', contango: 'Contango – dalsze kontrakty droższe', 'płaska': 'Krzywa płaska' }[C.state] || C.state;
  const H = C.hist || [], prevH = H.length > 1 ? H[H.length - 2] : null;
  $('tsk').innerHTML = `<div class="tsk"><span>${esc(st)}</span></div><div class="tsk"><span>${esc(mLab(C.next))} wobec ${esc(mLab(C.front))}: <b>${esc(pct1(C.spread))}</b></span><span>w skali roku: <b>${esc(pct1(C.ann))}</b></span><span>${esc(mLab(C.farM))} wobec ${esc(mLab(C.front))}: <b>${esc(pct1(C.far))}</b></span></div>`
    + (prevH ? `<p class="note" style="margin:0 0 6px">Poprzedni odczyt (${esc(dPL(prevH[0]))}): ${esc(pf.format(prevH[1]))}% między ${esc(mLab(prevH[3]))} a ${esc(mLab(prevH[2]))}.</p>` : '');
  $('tsn').textContent = `Ceny ostatnich notowań kolejnych kontraktów ICE (${fmtT(new Date(C.time * 1000).toISOString())}); puste kółka – kontrakty o małym obrocie (poniżej 1000 w 5 sesjach), pomijane we wskaźniku. Backwardation zwykle towarzyszy napiętej bieżącej podaży, contango – podaży wystarczającej. Wskaźnik pokazywany jako kontekst: historia kontraktów jest za krótka, by sprawdzić go w modelu.`;
  drawTerm();
}
function drawTerm() {
  const C = LIVE && LIVE.curve && LIVE.curve.kakao, W = svg6.clientWidth, Hh = svg6.clientHeight; if (!C || !W) return;
  const P = C.pts, pl = 52, pr = 14, pt = 12, pb = 24, lo = Math.min(...P.map(e => e.price)), hi = Math.max(...P.map(e => e.price)), pad = (hi - lo) * 0.15 || hi * 0.01;
  const X = i => pl + (P.length > 1 ? i / (P.length - 1) : 0.5) * (W - pl - pr), Y = v => pt + (hi + pad - v) / (hi - lo + 2 * pad) * (Hh - pt - pb);
  let g = '';
  for (let k = 0; k <= 2; k++) { const v = lo - pad + (hi - lo + 2 * pad) * k / 2; g += `<line x1="${pl}" x2="${W - pr}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--line)"/><text x="${pl - 6}" y="${Y(v) + 4}" text-anchor="end" font-size="12" fill="var(--mute)">${nf.format(v)}</text>`; }
  const liq = P.map((e, i) => [e, i]).filter(([e]) => e.vol >= 1000);
  g += `<path d="M${liq.map(([e, i]) => X(i).toFixed(1) + ' ' + Y(e.price).toFixed(1)).join('L')}" fill="none" stroke="var(--s1)" stroke-width="2"/>`;
  P.forEach((e, i) => { const ok = e.vol >= 1000; g += `<circle cx="${X(i)}" cy="${Y(e.price)}" r="4.5" fill="${ok ? 'var(--s1)' : 'var(--bg)'}" stroke="var(--s1)" stroke-width="2"/>`;
    if (W >= 360 || i % 2 === 0) g += `<text x="${X(i)}" y="${Hh - 6}" text-anchor="middle" font-size="12" fill="var(--mute)">${mLab(e.m)}</text>`; });
  g += '<g id="hov6"></g>'; svg6.innerHTML = g; g6 = { X, Y, P };
}
if (svg6) {
  svg6.addEventListener('pointermove', ev => { if (!g6) return; const b = svg6.getBoundingClientRect(), x = ev.clientX - b.left;
    let i = 0, bd = Infinity; g6.P.forEach((e, k) => { const dd = Math.abs(g6.X(k) - x); if (dd < bd) { bd = dd; i = k; } });
    const e = g6.P[i], px = g6.X(i), py = g6.Y(e.price);
    svg6.querySelector('#hov6').innerHTML = `<circle cx="${px}" cy="${py}" r="7" fill="none" stroke="var(--mute)"/>`;
    tip6.innerHTML = `<div>kontrakt ${esc(mLab(e.m))}</div><b>${nf.format(e.price)}</b> USD/t<br>obrót 5 sesji: ${nf.format(e.vol)}`; tip6.style.display = 'block';
    const tw = tip6.offsetWidth; tip6.style.left = (px + 12 + tw > b.width ? px - tw - 12 : px + 12) + 'px'; tip6.style.top = '4px'; });
  svg6.addEventListener('pointerleave', () => { tip6.style.display = 'none'; const h = svg6.querySelector('#hov6'); if (h) h.innerHTML = ''; });
  new ResizeObserver(() => drawTerm()).observe(svg6);
}
// wiadomości o rynku kakao (data/news.json, co ok. 2 godziny)
async function renderNews(force) {
  const el = $('news'); if (!el || INST.id !== 'kakao') return;
  try {
    const N = await fetch('data/news.json' + (force ? '?t=' + Date.now() : ''), { cache: force ? 'reload' : 'no-cache' }).then(r => (r.ok ? r.json() : null));
    if (!N || !N.items || !N.items.length) { el.innerHTML = '<li>Brak wiadomości – pojawią się po najbliższej szybkiej aktualizacji.</li>'; $('newsn').textContent = ''; return; }
    const ago = s => { const h = (Date.now() - Date.parse(s)) / 36e5; return h < 1 ? 'przed chwilą' : h < 24 ? Math.round(h) + ' godz. temu' : fmtT(s).slice(0, 10); };
    const li = n => `<li><a href="${esc(n.link)}" target="_blank" rel="noopener noreferrer">${esc(n.t)}</a><small>${esc(n.src || '')} · ${esc(ago(n.at))}${(n.tags || []).map(t => `<span class="tg">${esc(t)}</span>`).join('')}</small></li>`;
    el.innerHTML = N.items.slice(0, 10).map(li).join('') + (N.items.length > 10 ? `<li><details><summary>Starsze (${N.items.length - 10})</summary><ul class="news">${N.items.slice(10).map(li).join('')}</ul></details></li>` : '');
    $('newsn').textContent = `Nagłówki w oryginale (j. angielski) z ostatnich 14 dni, wyszukiwane w Google News; lista odświeżana co ok. 2 godziny, ostatnio ${fmtT(N.updated)}. Treść artykułów należy do ich wydawców.`;
  } catch { el.innerHTML = '<li>Nie udało się wczytać wiadomości.</li>'; }
}
$('refresh').addEventListener('click', async () => {
  const b = $('refresh'); b.disabled = true; b.textContent = 'Sprawdzam…';
  await loadData(true);
  b.disabled = false; b.textContent = 'Odśwież';
  $('upd').textContent += ' · sprawdzono ' + new Date().toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });
});
window.addEventListener('hashchange', () => { window.scrollTo(0, 0); loadData(false); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && rows) loadData(false); });
loadData(false);

}
