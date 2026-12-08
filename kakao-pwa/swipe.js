// Przechodzenie między zakładkami gestem: przesunięcie w lewo – następna, w prawo – poprzednia.
// Gest nie działa na wykresach i elementach przewijanych w bok (np. tabela w zakładce Okazje).
{
  const TABS = ['pulpit.html', './#kakao', './#kawa', './#cukier', './#ropa', './#gaz', 'ant.html', 'okazje.html'];
  const current = () => {
    const p = location.pathname;
    if (p.endsWith('/pulpit.html')) return 0;
    if (p.endsWith('/ant.html')) return 6;
    if (p.endsWith('/okazje.html')) return 7;
    const i = TABS.indexOf('./' + (location.hash || '#kakao'));
    return i < 0 ? 1 : i;
  };
  const go = i => {
    if (i < 0 || i >= TABS.length) return false;
    const t = TABS[i], onIndex = !/\/(ant|okazje|pulpit)\.html$/.test(location.pathname);
    if (onIndex && t.startsWith('./#')) location.hash = t.slice(2); else location.href = t;
    return true;
  };
  // czy element (lub jego przodek) sam przewija się w poziomie albo jest wykresem
  const blocked = el => {
    for (; el && el !== document.body; el = el.parentElement) {
      if (el.tagName === 'svg' || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
      const s = getComputedStyle(el);
      if ((s.overflowX === 'auto' || s.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 2) return true;
    }
    return false;
  };
  const main = () => document.querySelector('main') || document.body;
  let st = null;
  addEventListener('touchstart', e => {
    if (e.touches.length !== 1) { st = null; return; }
    const t = e.touches[0];
    st = (t.clientX < 24 || t.clientX > innerWidth - 24 || blocked(e.target)) ? null : { x: t.clientX, y: t.clientY, time: Date.now(), dir: 0 };
  }, { passive: true });
  addEventListener('touchmove', e => {
    if (!st) return;
    const t = e.touches[0], dx = t.clientX - st.x, dy = t.clientY - st.y;
    if (!st.dir) { if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) { st = null; return; } if (Math.abs(dx) > 12) st.dir = 1; }
    if (st.dir === 1) { const m = main(); m.style.transition = 'none'; m.style.transform = `translateX(${dx * 0.35}px)`; m.style.opacity = String(1 - Math.min(Math.abs(dx) / 600, 0.4)); }
  }, { passive: true });
  const reset = () => { const m = main(); m.style.transition = 'transform .2s ease, opacity .2s ease'; m.style.transform = ''; m.style.opacity = ''; };
  addEventListener('touchend', e => {
    if (!st) return;
    const t = e.changedTouches[0], dx = t.clientX - st.x, dy = t.clientY - st.y, fast = Date.now() - st.time < 700;
    const ok = st.dir === 1 && Math.abs(dx) > 70 && Math.abs(dx) > 2 * Math.abs(dy) && fast;
    st = null; reset();
    if (ok) { go(current() + (dx < 0 ? 1 : -1)); }
  }, { passive: true });
  addEventListener('touchcancel', () => { st = null; reset(); }, { passive: true });
}
