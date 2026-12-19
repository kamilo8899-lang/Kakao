// Pulpit: wszystkie instrumenty na jednym ekranie (dane z plików data/*.json, bez własnych obliczeń modeli).
{
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const DAY = 864e5;
const COM = [
  { id: 'kakao', name: 'Kakao', file: 'data/data.json', dec: 0, unit: 'USD/t', tier: 'sprawdzony' },
  { id: 'kawa', name: 'Kawa arabika', file: 'data/kawa.json', dec: 2, unit: 'USc/lb', tier: 'eksperymentalny' },
  { id: 'cukier', name: 'Cukier nr 11', file: 'data/cukier.json', dec: 2, unit: 'USc/lb', tier: 'eksperymentalny' },
  { id: 'ropa', name: 'Ropa WTI', file: 'data/ropa.json', dec: 2, unit: 'USD/bbl', tier: 'eksperymentalny' },
  { id: 'gaz', name: 'Gaz ziemny', file: 'data/gaz.json', dec: 3, unit: 'USD/MMBtu', tier: 'eksperymentalny' }];
const nfd = d => new Intl.NumberFormat('pl-PL', { minimumFractionDigits: d, maximumFractionDigits: d });
const pf = new Intl.NumberFormat('pl-PL', { minimumFractionDigits: 1, maximumFractionDigits: 1, signDisplay: 'exceptZero' });
const pct = v => v == null || !isFinite(v) ? '–' : pf.format(v * 100) + '%';
const cl = v => v > 0 ? 'pos' : v < 0 ? 'neg' : '';
const tagc = l => l === 'KUP' ? 'p' : l === 'SPRZEDAJ' ? 'm' : 'n';
const dPL = s => s ? s.slice(0, 10).split('-').reverse().join('.') : '';
const hm = t => new Date(t).toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Warsaw' });
const get = (f, force) => fetch(f + (force ? '?t=' + Date.now() : ''), { cache: force ? 'reload' : 'no-cache' }).then(r => (r.ok ? r.json() : null)).catch(() => null);

// mini-wykres ostatnich ok. 22 sesji (1 miesiąc); kolor wg zmiany w tym okresie
function spark(rows, extra) {
  const v = (rows || []).slice(-22).map(r => r[1]); if (extra != null) v.push(extra);
  if (v.length < 3) return '<span class="sp"></span>';
  const W = 64, H = 26, mn = Math.min(...v), mx = Math.max(...v), rg = mx - mn || 1;
  const pts = v.map((y, i) => (i / (v.length - 1) * W).toFixed(1) + ',' + (H - 2 - (y - mn) / rg * (H - 4)).toFixed(1)).join(' ');
  const up = v.at(-1) >= v[0];
  return `<svg class="sp" viewBox="0 0 ${W} ${H}" aria-label="Ostatni miesiąc: ${esc(pct(v.at(-1) / v[0] - 1))}"><polyline points="${pts}" fill="none" stroke="${up ? 'var(--upc)' : 'var(--dnc)'}" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
}
function comRow(I, J, live) {
  if (!J?.price?.rows?.length) return `<li><a class="rw" href="./#${I.id}"><span class="n">${esc(I.name)}</span><span class="p">–</span><span class="s">brak danych</span><span></span></a></li>`;
  const R = J.price.rows, it = live?.items?.[I.id], useLive = it && it.time * 1000 > Date.parse(J.price.asOf);
  const price = useLive ? it.price : R.at(-1)[1], prev = useLive ? it.prev : R.at(-2)?.[1];
  const when = useLive ? 'kurs bieżący ' + hm(it.time * 1000) : 'zamknięcie ' + dPL(new Date(R.at(-1)[0] * DAY).toISOString());
  const S = J.cot?.signal, on = S && S.enabled !== false && S.current;
  let sig = '<span class="note">sygnały wyłączone</span>';
  if (on) {
    const c = S.current, n = S.next;
    sig = `<span class="tag ${tagc(c.label)}">${esc(c.label)}</span>` + (n && n.label !== c.label ? `→ <span class="tag ${tagc(n.label)}">${esc(n.label)}</span>` : '')
      + `<span class="v${I.tier === 'sprawdzony' ? ' good' : ''}">${esc(I.tier)}</span>`;
  }
  const ch = prev ? price / prev - 1 : null;
  return `<li><a class="rw" href="./#${I.id}"><span class="n">${esc(I.name)} <small class="note">${esc(I.unit)}</small></span>${spark(R, useLive ? price : null)}<span class="p">${esc(nfd(I.dec).format(price))}</span>
    <span class="s">${sig}<br>${esc(when)}${J.price.roll ? ' · ' + esc(J.price.roll.name) : ''}</span><span class="c ${cl(ch)}">${esc(pct(ch))}</span></a></li>`;
}
function antRow(A) {
  if (!A?.last) return '<li class="empty">Brak danych.</li>';
  const n2 = nfd(2);
  return `<li><a class="rw" href="ant.html"><span class="n">Anthropic <small class="note">USD · Nasdaq</small></span>${spark(A.daily, A.last.price)}<span class="p">${esc(n2.format(A.last.price))}</span>
    <span class="s">${esc(A.last.session)} · ${esc(hm(A.last.time * 1000))}<br>od zamknięcia ${esc(dPL(new Date(A.ref.day * DAY).toISOString()))} (${esc(n2.format(A.ref.price))})</span><span class="c ${cl(A.change)}">${esc(pct(A.change))}</span></a></li>`;
}
function okz(O) {
  if (!O) return '<p class="empty">Brak danych.</p>';
  const act = (O.signals || []).filter(s => s.pos), last = O.asOf, recent = (O.setups || []).filter(s => s.day === last);
  const sig = act.length ? act.map(s => `<li><a class="rw" href="okazje.html"><span class="n">${esc(s.name)}</span><span class="p"><span class="tag ${tagc(s.label)}">${esc(s.label)}</span></span><span class="s">sygnał ${esc(s.tier)} od ${esc(dPL(s.from))}</span><span></span></a></li>`).join('')
    : '<li class="empty">Brak aktywnych sygnałów KUP/SPRZEDAJ.</li>';
  const g = recent.filter(s => s.group === 'akcje').length, c = recent.length - g;
  const top = recent.slice(0, 4).map(s => `<li><a class="rw" href="okazje.html"><span class="n">${esc(s.name)}</span><span class="p">${s.dir > 0 ? '▲' : '▼'}</span><span class="s">${esc(s.label)}</span><span></span></a></li>`).join('');
  return `<ul class="rows">${sig}</ul><p style="margin:14px 0 4px;font-weight:600">Ustawienia techniczne z ${esc(dPL(last))}: ${recent.length ? `${g} na spółkach GPW, ${c} na surowcach` : 'brak'}</p>`
    + (top ? `<ul class="rows">${top}</ul>` : '') + '<p class="note" style="margin:6px 0 0">Ustawienia techniczne nie mają potwierdzonej skuteczności.</p>';
}
function gpw(O) {
  const U = (O?.universe || []).filter(u => u.group === 'akcje' && u.d1 != null);
  if (!U.length) { $('gpw').innerHTML = '<p class="empty">Brak danych.</p>'; return; }
  const day = U.map(u => u.day).sort().at(-1), V = U.filter(u => u.day === day).sort((a, b) => b.d1 - a.d1);
  const li = u => `<li><span>${esc(u.name)}</span><span class="${cl(u.d1)}">${esc(pct(u.d1))}</span></li>`;
  $('gpw').innerHTML = `<div><h3>Najmocniej w górę</h3><ul>${V.slice(0, 3).map(li).join('')}</ul></div><div><h3>Najmocniej w dół</h3><ul>${V.slice(-3).reverse().map(li).join('')}</ul></div>`;
  $('gpwn').textContent = `Sesja ${dPL(day)}, 29 dużych spółek. Pełna tabela w zakładce Okazje.`;
}
function journal(list) {
  const rows = list.map(([I, J]) => {
    const E = (J?.journal || []), done = E.filter(e => e.exit != null && e.pos), hits = done.filter(e => e.hit).length;
    const cum = E.filter(e => e.exit != null).reduce((a, e) => a * (1 + (e.ret || 0)), 1) - 1;
    const txt = !E.length ? 'start od najbliższego piątku' : done.length ? `${done.length} poz., trafne ${hits}` : `od ${dPL(E[0].from)}, na razie bez rozliczonych pozycji`;
    return `<li><a class="rw" href="./#${I.id}"><span class="n">${esc(I.name)}</span><span class="p ${done.length ? cl(cum) : ''}">${done.length ? esc(pct(cum)) : '–'}</span><span class="s">${esc(txt)}</span><span></span></a></li>`;
  });
  $('jr').innerHTML = rows.join('');
}

// ---------- ostrzeżenia o problemach (dane, aktualizacje w GitHubie) ----------
const REPO = 'kamilo8899-lang/Kakao';
const short = e => String(e).replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim().slice(0, 160);
async function ghRuns() {
  try {
    const r = await fetch(`https://api.github.com/repos/${REPO}/actions/runs?per_page=20`, { cache: 'no-store' });
    if (!r.ok) return [];
    const last = {};
    for (const x of (await r.json()).workflow_runs || []) if (x.status === 'completed' && !last[x.name] && !/pages/i.test(x.name)) last[x.name] = x;
    return Object.values(last).filter(x => x.conclusion === 'failure');
  } catch { return []; }
}
async function warnings(C, O, live) {
  const W = [], now = Date.now();
  // ten sam błąd przy kilku surowcach (np. chwilowa awaria CFTC) – jedna pozycja z listą nazw
  const byMsg = new Map(); COM.forEach((I, k) => (C[k]?.errors || []).forEach(e => { const m = short(e); byMsg.set(m, [...(byMsg.get(m) || []), I.name]); }));
  byMsg.forEach((names, m) => W.push(`${names.join(', ')}: ${m}`));
  (O?.errors || []).filter(e => !/brak aktualnych notowań/.test(e)).forEach(e => W.push(`Okazje – ${short(e)}`)); // instrumenty bez notowań widać w zakładce Okazje
  const newest = Math.max(0, ...C.map(c => Date.parse(c?.updated || 0) || 0));
  if (newest && now - newest > 72 * 3600e3) W.push(`Notowania surowców nie były aktualizowane od ${hm(newest)}.`);
  const d = new Date(now), h = +d.toLocaleString('en-GB', { hour: 'numeric', hour12: false, timeZone: 'Europe/Warsaw' }), wd = d.getUTCDay();
  if (live?.updated && wd >= 1 && wd <= 5 && h >= 10 && h <= 22 && now - Date.parse(live.updated) > 4 * 3600e3) W.push(`Kursy bieżące nie odświeżają się od ${hm(live.updated)}.`);
  for (const x of await ghRuns()) W.push(`<a href="${esc(x.html_url)}">${esc(x.name)}</a> z ${esc(hm(x.created_at))} zakończyła się błędem – jeśli dotyczy powiadomień, sprawdź sekret PUSH_SUBSCRIPTION.`);
  return W;
}
function renderWarn(W) {
  $('warn').hidden = !W.length;
  $('warnl').innerHTML = W.map(w => `<li>${w.startsWith('<a ') ? w : esc(w)}</li>`).join('');
}

// ---------- lista obserwowanych (instrumenty ze skanera okazji) ----------
const WL_KEY = 'watchlist';
const wlGet = () => { try { const v = JSON.parse(localStorage.getItem(WL_KEY)); return Array.isArray(v) ? v : []; } catch { return []; } };
const wlSet = v => { try { localStorage.setItem(WL_KEY, JSON.stringify(v)); } catch {} };
const pnf = v => new Intl.NumberFormat('pl-PL', { maximumFractionDigits: v >= 1000 ? 0 : v >= 10 ? 2 : 3, minimumFractionDigits: v >= 1000 ? 0 : 2 }).format(v);
function renderWatch(O, list = true) {
  const U = O?.universe || [], sel = wlGet(), by = Object.fromEntries(U.map(u => [u.id, u]));
  const rows = sel.map(id => by[id]).filter(Boolean);
  $('wl').innerHTML = rows.length ? rows.map(u => `<li><a class="rw" href="okazje.html"><span class="n">${esc(u.name)} <small class="note">${esc(u.unit)}</small></span>${spark((u.sp || []).map((v, i) => [i, v]))}<span class="p">${esc(pnf(u.price))}</span>
    <span class="s">tydzień ${esc(pct(u.w1))} · miesiąc ${esc(pct(u.m1))} · RSI ${esc(String(u.rsi).replace('.', ','))}${u.trend26 ? ' · trend ▲' : ' · trend ▼'}<br>zamknięcie ${esc(dPL(u.day))}</span><span class="c ${cl(u.d1)}">${esc(pct(u.d1))}</span></a></li>`).join('')
    : '<li class="empty">Nie obserwujesz jeszcze żadnych instrumentów. Rozwiń „Edytuj listę”, żeby dodać spółki GPW lub surowce.</li>';
  if (!list || !$('wle').open) return;
  const grp = (g, lab) => `<h3>${lab}</h3><div class="wlg">${U.filter(u => u.group === g).sort((a, b) => a.name.localeCompare(b.name, 'pl')).map(u => `<label><input type="checkbox" value="${esc(u.id)}"${sel.includes(u.id) ? ' checked' : ''}> ${esc(u.name)}</label>`).join('')}</div>`;
  $('wlc').innerHTML = grp('akcje', 'Spółki GPW') + grp('surowce', 'Surowce');
  $('wlc').querySelectorAll('input').forEach(cb => cb.addEventListener('change', () => {
    const cur = wlGet().filter(x => x !== cb.value); if (cb.checked) cur.push(cb.value); wlSet(cur); renderWatch(O, false);
  }));
}
let lastO = null;
$('wle').addEventListener('toggle', () => renderWatch(lastO));

async function load(force) {
  document.body.classList.add('loading');
  const [live, A, O, W, ...C] = await Promise.all([get('data/live.json', force), get('data/ant.json', force), get('data/okazje.json', force), get('data/podsumowanie.json', force), ...COM.map(I => get(I.file, force))]);
  $('wk').hidden = !W?.lines?.length;
  if (W?.lines?.length) { $('wkd').textContent = 'Z ' + hm(W.created); $('wkl').innerHTML = W.lines.map(l => `<li>${esc(l)}</li>`).join(''); }
  $('com').innerHTML = COM.map((I, k) => comRow(I, C[k], live)).join('');
  $('ant').innerHTML = antRow(A);
  $('okz').innerHTML = okz(O);
  gpw(O);
  lastO = O; renderWatch(O);
  journal(COM.map((I, k) => [I, C[k]]));
  warnings(C, O, live).then(renderWarn);
  const ups = [live?.updated, A?.updated, O?.updated, ...C.map(c => c?.updated)].filter(Boolean).sort();
  const miss = COM.filter((_, k) => !C[k]).length + (A ? 0 : 1) + (O ? 0 : 1);
  $('upd').textContent = (ups.length ? 'Najnowsze dane: ' + hm(ups.at(-1)) : 'Nie udało się wczytać danych.') + (miss && ups.length ? ` · brak ${miss} plików` : '') + (navigator.onLine === false ? ' · tryb offline' : '');
  document.body.classList.remove('loading');
}
$('refresh').addEventListener('click', async () => {
  const b = $('refresh'); b.disabled = true; b.textContent = 'Sprawdzam…';
  await load(true);
  b.disabled = false; b.textContent = 'Odśwież';
  $('upd').textContent += ' · sprawdzono ' + new Date().toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });
});
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') load(false); });
load(false);
}
