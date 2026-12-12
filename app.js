{
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');

  // Short tap buzz on Android. iPhones ignore this; Safari has no vibration support for web apps.
  const buzz = () => { try { navigator.vibrate && navigator.vibrate(10); } catch (e) {} };

  // With reduced motion on, jump the SVG timeline to its end so the final picture shows at once.
  const settle = () => {
    const svg = document.querySelector('.scene');
    if (reduce.matches && svg && svg.setCurrentTime) { svg.pauseAnimations(); svg.setCurrentTime(4); }
  };

  // Replaying = swapping the screen for a fresh copy, which restarts every CSS and SVG animation.
  const replay = () => {
    buzz();
    const old = document.getElementById('stage');
    const fresh = old.cloneNode(true);
    old.replaceWith(fresh);
    bind();
    settle();
  };

  const sheet = document.getElementById('sheet');
  const sheetText = document.getElementById('sheet-text');
  let lastFocus = null;

  const openSheet = (text) => {
    buzz();
    lastFocus = document.activeElement;
    sheetText.textContent = text;
    sheet.hidden = false;
    sheet.querySelector('.panel .primary').focus();
  };
  const closeSheet = () => {
    sheet.hidden = true;
    if (lastFocus) lastFocus.focus();
  };

  function bind() {
    document.getElementById('start').addEventListener('click', () =>
      openSheet('Setting up your family list is the next screen we build.'));
    document.getElementById('invite').addEventListener('click', () =>
      openSheet('Joining with an invite from your co-parent is the next screen we build.'));
  }

  document.getElementById('replay').addEventListener('click', replay);
  sheet.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) closeSheet(); });
  sheet.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });

  // Nothing on this screen scrolls: block one-finger dragging so the browser can't
  // pull-to-refresh, slide its address bar, or rubber-band. Two-finger pinch zoom stays allowed.
  document.addEventListener('touchmove', (e) => {
    if (e.touches.length === 1) e.preventDefault();
  }, { passive: false });

  bind();
  settle();

  // Offline support. Service workers only run on https:// or on localhost.
  if ('serviceWorker' in navigator) {
    addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    });
  }
}
