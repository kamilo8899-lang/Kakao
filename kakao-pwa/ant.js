{
const $ = id => document.getElementById(id), DAY = 864e5;
const n2 = new Intl.NumberFormat('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pct = v => new Intl.NumberFormat('pl-PL', { minimumFractionDigits: 1, maximumFractionDigits: 1, signDisplay: 'exceptZero' }).format(v * 100) + '%';
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const tPL = (t, tz) => new Date(t * 1000).toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: tz });
const dPL = d => new Date(d * DAY).toISOString().slice(0, 10).split('-').reverse().join('.');
const cls = v => v > 0 ? 'up' : v < 0 ? 'dn' : '';
let J = null;

function render() {
  const L = J.last, ch = J.change, first = J.daily[0], hi = Math.max(...J.daily.map(r => r[1]), L.price), lo = Math.min(...J.daily.map(r => r[1]), L.price);
  $('title').textContent = `Anthropic po ${n2.format(L.price)} USD – ${pct(ch)} od zamknięcia ${dPL(J.ref.day)}`;
  $('meta').textContent = `${J.name} · ${J.exchange} (ANT) · ${J.currency}`;
  $('sbox').innerHTML = `<b>${esc(L.session === 'sesja' ? 'Trwa sesja' : L.session === 'przed sesją' ? 'Notowania przed sesją' : 'Notowania po sesji')}</b> · ostatnia cena z ${esc(tPL(L.time, 'America/New_York'))} czasu NY (${esc(tPL(L.time, 'Europe/Warsaw'))} w Polsce).<br><small>Ceny przed i po sesji są mniej płynne i mogą mocno odbiegać od kursu z sesji.</small>`;
  const k = [
    ['Ostatnia cena', n2.format(L.price) + ' USD', `<span class="${cls(ch)}">${esc(pct(ch))}</span> od ${esc(dPL(J.ref.day))}`],
    ['Ostatnie zamknięcie sesji', n2.format(J.ref.price) + ' USD', esc(dPL(J.ref.day))],
    ['Zakres ostatniej sesji', `${n2.format(J.regular.low)}–${n2.format(J.regular.high)}`, 'USD'],
    ['Od debiutu', `<span class="${cls(L.price / first[1] - 1)}">${esc(pct(L.price / first[1] - 1))}</span>`, `pierwsze zamknięcie ${n2.format(first[1])} USD (${esc(dPL(first[0]))})`],
    ['Najniżej / najwyżej', `${n2.format(lo)}–${n2.format(hi)}`, 'USD, zamknięcia od debiutu']];
  $('kpis').innerHTML = k.map(x => `<div class="kpi"><span class="lab">${esc(x[0])}</span><b>${x[1]}</b><span>${x[2]}</span></div>`).join('');
  const s = J.sd, z = 1.2816;
  $('rng').innerHTML = s ? [[1, 'Następna sesja'], [5, 'Tydzień (5 sesji)'], [21, 'Miesiąc (21 sesji)']].map(([h, lab]) =>
    `<tr><td>${lab}</td><td>${n2.format(L.price * Math.exp(-z * s * Math.sqrt(h)))}–${n2.format(L.price * Math.exp(z * s * Math.sqrt(h)))} USD</td></tr>`).join('') : '<tr><td>Za mało danych</td><td>–</td></tr>';
  $('rngn').textContent = s ? `Przedział, w którym kurs mieściłby się w ok. 80% przypadków przy dotychczasowej zmienności (${pct(s).replace('+', '')} dziennie, ${J.daily.length - 1} sesji od debiutu). To miara ryzyka, nie prognoza kierunku – przy tak krótkiej historii bardzo niepewna.` : '';
  $('alr').textContent = J.alert && J.alert.level ? `Dziś wysłano powiadomienie o przekroczeniu ${pct(J.alert.level)}.` : 'Dziś nie było powiadomień.';
  draw1(); draw2();
}

function line(svg, tip, pts, opt) {
  const W = svg.clientWidth, H = svg.clientHeight; if (!W || !pts.length) return;
  const pl = 46, pr = 10, pt = 10, pb = 24, lo0 = Math.min(...pts.map(p => p.v)), hi0 = Math.max(...pts.map(p => p.v)), pad = (hi0 - lo0) * 0.08 || 1, lo = lo0 - pad, hi = hi0 + pad;
  const X = i => pl + i / Math.max(1, pts.length - 1) * (W - pl - pr), Y = v => pt + (hi - v) / (hi - lo) * (H - pt - pb);
  const st = [1, 2, 5, 10, 20, 50].find(s => (hi - lo) / s <= 6) || 100; let g = '';
  (opt.shade || []).forEach(([a, b]) => g += `<rect x="${X(a) - 2}" y="${pt}" width="${Math.max(2, X(b) - X(a) + 4)}" height="${H - pt - pb}" fill="var(--shade)"/>`);
  for (let v = Math.ceil(lo / st) * st; v <= hi; v += st) g += `<line x1="${pl}" x2="${W - pr}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--line)"/><text x="${pl - 6}" y="${Y(v) + 4}" text-anchor="end" font-size="12" fill="var(--mute)">${v}</text>`;
  (opt.ticks || []).forEach(([i, lab]) => g += `<text x="${X(i)}" y="${H - 6}" text-anchor="${i === 0 ? 'start' : i === pts.length - 1 ? 'end' : 'middle'}" font-size="12" fill="var(--mute)">${esc(lab)}</text>`);
  if (opt.ref) g += `<line x1="${pl}" x2="${W - pr}" y1="${Y(opt.ref)}" y2="${Y(opt.ref)}" stroke="var(--acc)" stroke-dasharray="4 3"/>`;
  g += `<path d="M${pts.map((p, i) => X(i).toFixed(1) + ' ' + Y(p.v).toFixed(1)).join('L')}" fill="none" stroke="var(--s1)" stroke-width="2" stroke-linejoin="round"/><g class="hv"></g>`;
  svg.innerHTML = g;
  svg.onpointermove = ev => { const b = svg.getBoundingClientRect(), i = Math.max(0, Math.min(pts.length - 1, Math.round((ev.clientX - b.left - pl) / (W - pl - pr) * (pts.length - 1)))), p = pts[i], x = X(i), y = Y(p.v);
    svg.querySelector('.hv').innerHTML = `<line x1="${x}" x2="${x}" y1="${pt}" y2="${H - pb}" stroke="var(--mute)"/><circle cx="${x}" cy="${y}" r="4" fill="var(--s1)" stroke="var(--bg)" stroke-width="2"/>`;
    tip.innerHTML = `<div>${esc(p.lab)}</div><b>${n2.format(p.v)} USD</b>`; tip.style.display = 'block'; const tw = tip.offsetWidth; tip.style.left = (x + 12 + tw > b.width ? x - tw - 12 : x + 12) + 'px'; tip.style.top = '4px'; };
  svg.onpointerleave = () => { tip.style.display = 'none'; svg.querySelector('.hv').innerHTML = ''; };
}
function draw1() {
  if (!J) return; const g = J.gmtoffset, etMin = t => ((((t + g) % 86400) + 86400) % 86400) / 60;
  const pts = J.intra.map(([t, v]) => ({ v, t, lab: tPL(t, 'America/New_York') + ' NY' + ((etMin(t) < 570 || etMin(t) >= 960) ? ' · poza sesją' : '') }));
  const shade = [], ticks = []; let s = null, lastDay = null;
  pts.forEach((p, i) => { const ext = etMin(p.t) < 570 || etMin(p.t) >= 960; if (ext && s === null) s = i; if (!ext && s !== null) { shade.push([s, i - 1]); s = null; }
    const d = Math.floor((p.t + g) / 86400); if (d !== lastDay && etMin(p.t) >= 570 && etMin(p.t) < 630) { ticks.push([i, new Date(d * DAY).toISOString().slice(5, 10).split('-').reverse().join('.')]); lastDay = d; } });
  if (s !== null) shade.push([s, pts.length - 1]);
  line($('c1'), $('t1'), pts, { shade, ticks, ref: J.ref.price });
}
function draw2() {
  if (!J) return; const pts = J.daily.map(([d, v]) => ({ v, lab: dPL(d) })), n = pts.length;
  line($('c2'), $('t2'), pts, { ticks: [[0, pts[0].lab.slice(0, 5)], [n - 1, pts[n - 1].lab.slice(0, 5)]] });
}
new ResizeObserver(() => { draw1(); draw2(); }).observe($('c1'));
new ResizeObserver(() => draw2()).observe($('c2'));

async function load(force) {
  document.body.classList.add('loading'); $('upd').textContent = 'Wczytywanie danych…';
  try {
    const r = await fetch('data/ant.json' + (force ? '?t=' + Date.now() : ''), { cache: force ? 'reload' : 'no-cache' });
    if (!r.ok) throw new Error(r.status === 404 ? 'dane pojawią się po pierwszej aktualizacji' : 'HTTP ' + r.status);
    J = await r.json(); render();
    $('upd').textContent = 'Aktualizacja: ' + new Date(J.updated).toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Warsaw' }) + ' · sprawdzane co ok. 30–60 min';
  } catch (e) { $('upd').textContent = 'Nie udało się wczytać danych (' + e.message + ').'; }
  finally { document.body.classList.remove('loading'); }
}
$('refresh').addEventListener('click', async () => {
  const b = $('refresh'); b.disabled = true; b.textContent = 'Sprawdzam…';
  await load(true);
  b.disabled = false; b.textContent = 'Odśwież';
  $('upd').textContent += ' · sprawdzono ' + new Date().toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });
});
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && J) load(false); });
load(false);
}
