{
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (v, d = 1) => v == null || !isFinite(v) ? '–' : new Intl.NumberFormat('pl-PL', { minimumFractionDigits: d, maximumFractionDigits: d, signDisplay: 'exceptZero' }).format(v * 100) + '%';
const num = v => new Intl.NumberFormat('pl-PL', { maximumSignificantDigits: 6 }).format(v);
const dPL = s => s ? s.split('-').reverse().join('.') : '';
const cls = v => v > 0 ? 'pos' : v < 0 ? 'neg' : '';
let J = null, gSet = 'all', gTbl = 'akcje', sortK = 'w1', sortDir = -1;

function sigItem(s) {
  const t = s.pos > 0 ? 'p' : s.pos < 0 ? 'm' : 'n', ck = s.check;
  const test = ck ? `Test: lata dobierania ${pct(ck.sel)} rocznie, sprawdzenie ${pct(ck.hold)} rocznie (trzymanie ${pct(ck.holdBH)}).`
    : `Test ${esc((s.stats.from || '').slice(0, 4))}–${esc((s.stats.to || '').slice(0, 4))}: ${pct(s.stats.ann)} rocznie (trzymanie ${pct(s.stats.annBH)}), trafność ${pct(s.stats.hit, 0).replace('+', '')}.`;
  return `<li class="item"><h3><span class="tag ${t}">${esc(s.label)}</span><a href="${esc(s.link)}" style="color:inherit">${esc(s.name)}</a></h3><span class="r">od ${esc(dPL(s.from))}</span><p>${esc(s.why)} ${test}</p></li>`;
}
function render() {
  $('title').textContent = 'Okazje na ' + dPL(J.asOf);
  const active = J.signals.filter(s => s.pos !== 0);
  const tested = J.signals.filter(s => s.tier === 'sprawdzony');
  $('tested').innerHTML = tested.filter(s => s.pos !== 0).map(sigItem).join('') ||
    `<li class="empty">Dziś brak aktywnego sygnału KUP/SPRZEDAJ. ${tested.map(s => esc(s.name) + ': ' + esc(s.label) + ' – ' + esc(s.why)).join(' ')}</li>`;
  const ex = J.signals.filter(s => s.tier !== 'sprawdzony' && s.pos !== 0);
  $('exper').innerHTML = ex.map(sigItem).join('') || '<li class="empty">Brak aktywnych sygnałów KUP/SPRZEDAJ.</li>';
  const nUp = J.setups.filter(s => s.dir > 0).length;
  $('sbox').innerHTML = `${active.length ? `<b>Aktywne sygnały modeli: ${active.length}</b> · ` : ''}<b>Ustawienia techniczne: ${J.setups.length}</b> (wzrostowe ${nUp}, spadkowe ${J.setups.length - nUp}) w ostatnich 3 sesjach.<br><small>Lista sytuacji wartych uwagi, nie rekomendacja inwestycyjna – decyzję podejmujesz samodzielnie.</small>`;
  renderSetups(); renderTable();
  const T = J.stockTrend;
  $('tests').innerHTML = `Dla 29 spółek z GPW najlepiej wypadła reguła „${esc(T.rule)}” (trzymaj spółkę, gdy kurs jest powyżej średniej, w przeciwnym razie gotówka). W latach 2018–2023 ograniczała straty – największy spadek portfela ${pct(T.sel.dd, 0)} wobec ${pct(T.sel.bhDd, 0)} przy zwykłym trzymaniu – przy podobnym zysku (${pct(T.sel.ann)} wobec ${pct(T.sel.bh)} rocznie). W latach 2024–2026 dała jednak mniej niż trzymanie (${pct(T.hold.ann)} wobec ${pct(T.hold.bh)} rocznie). To narzędzie ograniczania ryzyka, a nie sposób na wyższy zysk – dlatego w tabeli jest pokazana jako kolumna „Trend”, a nie jako okazja.`;
}
function verdict(h) {
  if (!h) return '';
  const c = h.verdict === 'historycznie korzystne' ? 'good' : h.verdict === 'historycznie wbrew kierunkowi' ? 'bad' : '';
  return `<span class="v ${c}">${esc(h.verdict)}</span>`;
}
function renderSetups() {
  const L = J.setups.filter(s => gSet === 'all' || (gSet === 'up' ? s.dir > 0 : s.group === gSet));
  $('setups').innerHTML = L.map(s => {
    const h = s.hist, hs = h ? `Historycznie (${h.n} przypadków): po 20 sesjach średnio ${pct(h.mean)}, wzrost w ${pct(h.up, 0).replace('+', '')} przypadków; na tle przeciętnych 20 sesji ${pct(h.excess)}.` : '';
    return `<li class="item"><h3><span class="tag ${s.dir > 0 ? 'p' : 'm'}">${s.dir > 0 ? '▲' : '▼'}</span>${esc(s.name)} <small class="note">· ${s.group === 'akcje' ? 'spółka GPW' : 'surowiec'}</small></h3><span class="r">${esc(num(s.price))} ${esc(s.unit)}<br><small class="note">${esc(dPL(s.day))}</small></span>
      <p><b style="color:var(--ink)">${esc(s.label)}</b> – ${esc(s.desc)} ${verdict(h)}<br>${hs}</p></li>`;
  }).join('') || '<li class="empty">Brak ustawień w tej grupie w ostatnich 3 sesjach.</li>';
}
const COLS = [['name', 'Instrument'], ['price', 'Kurs'], ['d1', '1 dzień'], ['w1', 'Tydzień'], ['m1', 'Miesiąc'], ['y1', 'Rok'], ['rsi', 'RSI'], ['trend26', 'Trend']];
function renderTable() {
  const L = J.universe.filter(u => u.group === gTbl).sort((a, b) => {
    const x = a[sortK], y = b[sortK]; if (typeof x === 'string') return x.localeCompare(y, 'pl') * sortDir; return ((x ?? -1e9) - (y ?? -1e9)) * sortDir; });
  $('tbl').innerHTML = '<thead><tr>' + COLS.map(([k, l]) => `<th data-k="${k}" aria-sort="${k === sortK ? (sortDir > 0 ? 'ascending' : 'descending') : 'none'}">${l}${k === sortK ? (sortDir > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('') + '</tr></thead><tbody>' +
    L.map(u => `<tr><td>${esc(u.name)}${u.setups.length ? ' <span class="tag n" title="ustawienia techniczne">' + u.setups.length + '</span>' : ''}${u.contract ? `<br><small class="note">${esc(u.contract)}</small>` : ''}</td><td>${esc(num(u.price))}</td>` +
      ['d1', 'w1', 'm1', 'y1'].map(k => `<td class="${cls(u[k])}">${pct(u[k])}</td>`).join('') +
      `<td>${u.rsi.toFixed(0)}</td><td class="${u.trend26 ? 'pos' : 'neg'}">${u.trend26 ? '▲' : '▼'}</td></tr>`).join('') + '</tbody>';
}
$('tbl').addEventListener('click', e => { const th = e.target.closest('th'); if (!th) return; const k = th.dataset.k; if (k === sortK) sortDir = -sortDir; else { sortK = k; sortDir = k === 'name' ? 1 : -1; } renderTable(); });
document.querySelectorAll('[data-g]').forEach(b => b.addEventListener('click', () => { gSet = b.dataset.g; document.querySelectorAll('[data-g]').forEach(x => x.setAttribute('aria-pressed', x === b)); renderSetups(); }));
document.querySelectorAll('[data-t]').forEach(b => b.addEventListener('click', () => { gTbl = b.dataset.t; document.querySelectorAll('[data-t]').forEach(x => x.setAttribute('aria-pressed', x === b)); renderTable(); }));

async function load(force) {
  document.body.classList.add('loading'); $('upd').textContent = 'Wczytywanie danych…';
  try {
    const r = await fetch('data/okazje.json' + (force ? '?t=' + Date.now() : ''), { cache: force ? 'reload' : 'no-cache' });
    if (!r.ok) throw new Error(r.status === 404 ? 'dane pojawią się po pierwszej aktualizacji' : 'HTTP ' + r.status);
    J = await r.json(); render();
    $('upd').textContent = 'Aktualizacja: ' + new Date(J.updated).toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Warsaw' }) + (J.errors?.length ? ' · bez danych: ' + J.errors.map(e => String(e).split(':')[0]).join(', ') : '');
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
