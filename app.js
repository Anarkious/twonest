{
  /* ================= Saved data (this phone only, for now) ================= */
  const KEY = 'twonest:v1';
  const fresh = () => ({ me: null, kids: [], code: null, items: [], setupDone: false });
  let S = fresh();
  try { S = Object.assign(fresh(), JSON.parse(localStorage.getItem(KEY)) || {}); } catch (e) {}
  const save = () => {
    try { localStorage.setItem(KEY, JSON.stringify(S)); }
    catch (e) { toast("Couldn't save on this phone"); }
  };

  /* ================= Small helpers ================= */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');

  // Short tap buzz on Android. iPhones ignore this; Safari has no vibration for web apps.
  const buzz = () => { try { navigator.vibrate && navigator.vibrate(10); } catch (e) {} };

  let toastTimer = 0;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 2200);
  }

  // "2026-12-20" -> "Sat, Dec 20", read as a local date (not UTC).
  const niceDate = (s) => {
    if (!s) return '';
    const [y, m, d] = s.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  };

  // Invite code: 6 characters, no look-alikes (no 0/O, 1/I/L).
  const ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const makeCode = () => {
    const a = new Uint8Array(6);
    crypto.getRandomValues(a);
    return Array.from(a, (n) => ALPHA[n % ALPHA.length]).join('');
  };
  const showCode = (c) => c.slice(0, 3) + '-' + c.slice(3);

  /* ================= Screens and the back button ================= */
  // Every screen change adds a browser history step, so Android's back gesture
  // and the on-screen back arrow both go back one screen.
  let current = null;
  let depth = 0;          // screens pushed since the start screen
  let finishing = false;  // unwinding setup screens on the way to the list
  let sheetOpen = false;
  let afterClose = null;
  let lastFocus = null;

  const startView = () => (S.setupDone ? 'list' : 'welcome');

  function render(v, dir) {
    const next = $('#v-' + v);
    $$('.view').forEach((el) => { el.hidden = el !== next; });
    next.classList.remove('in-fwd', 'in-back');
    if (dir) { void next.offsetWidth; next.classList.add(dir === 'back' ? 'in-back' : 'in-fwd'); }
    current = v;
    if (enter[v]) enter[v]();
  }
  function go(v) {
    history.pushState({ v }, '');
    depth++;
    render(v, 'fwd');
  }
  function finishSetup() {
    S.setupDone = true;
    save();
    if (depth > 0) { finishing = true; history.go(-depth); }
    else { history.replaceState({ v: 'list' }, ''); render('list', 'fwd'); }
  }

  addEventListener('popstate', (e) => {
    if (sheetOpen) { hideSheet(); return; }
    if (finishing) {
      finishing = false;
      depth = 0;
      history.replaceState({ v: 'list' }, '');
      render('list', 'fwd');
      return;
    }
    depth = Math.max(0, depth - 1);
    render((e.state && e.state.v) || startView(), 'back');
  });

  $$('.back').forEach((b) => b.addEventListener('click', () => history.back()));

  /* ================= Bottom sheets ================= */
  function openSheet(name) {
    $$('#sheet .panel').forEach((p) => { p.hidden = p.dataset.sheet !== name; });
    if (!sheetOpen) {
      sheetOpen = true;
      lastFocus = document.activeElement;
      $('#sheet').hidden = false;
      history.pushState({ v: current, sheet: 1 }, '');
    }
    const panel = $(`#sheet [data-sheet="${name}"]`);
    const first = panel.querySelector('input:not([type=radio]), button');
    if (first && name !== 'add') first.focus({ preventScroll: true });
  }
  // Closing goes through history so the back gesture and the buttons behave the same.
  function closeSheet(then) {
    afterClose = then || null;
    if (sheetOpen) history.back();
    else if (afterClose) { const f = afterClose; afterClose = null; f(); }
  }
  function hideSheet() {
    sheetOpen = false;
    $('#sheet').hidden = true;
    if (document.activeElement) document.activeElement.blur();
    if (lastFocus && document.contains(lastFocus)) lastFocus.focus({ preventScroll: true });
    const f = afterClose;
    afterClose = null;
    if (f) f();
  }
  $('#sheet').addEventListener('click', (e) => { if (e.target.closest('[data-close]')) closeSheet(); });
  $('#sheet').addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });

  function info(title, text) {
    $('#info-title').textContent = title;
    $('#info-text').textContent = text;
    openSheet('info');
  }

  /* ================= Welcome ================= */
  // Replaying = swapping in a fresh copy, which restarts every CSS and SVG animation.
  function replay() {
    const old = $('#stage');
    const copy = old.cloneNode(true);
    old.replaceWith(copy);
    bindWelcome();
    const svg = $('.scene');
    if (reduce.matches && svg && svg.setCurrentTime) { svg.pauseAnimations(); svg.setCurrentTime(4); }
  }
  function bindWelcome() {
    $('#start').addEventListener('click', () => go('me'));
    $('#invite').addEventListener('click', () => go('join'));
  }
  $('#replay').addEventListener('click', replay);

  /* ================= Step 1: About you ================= */
  const LABELS = ['Mom', 'Dad', 'Mama', 'Papa'];
  function syncOther() {
    const picked = $('#f-me input[name=label]:checked');
    $('#me-other-wrap').hidden = !(picked && picked.value === 'other');
  }
  $('#f-me').addEventListener('change', syncOther);
  $('#f-me').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = $('#me-name').value.trim();
    const picked = $('#f-me input[name=label]:checked');
    let label = picked ? picked.value : '';
    if (label === 'other') label = $('#me-other').value.trim();
    if (!name) { toast('Add your first name'); $('#me-name').focus(); return; }
    if (!label) { toast('Pick what your child calls you'); return; }
    S.me = { name, label };
    save();
    go('kids');
  });

  /* ================= Step 2: Children ================= */
  let kidDraft = [];
  const blankKid = () => ({ id: uid(), name: '', clothes: '', shoes: '' });
  function drawKids() {
    $('#kid-list').innerHTML = kidDraft.map((k, i) => `
      <div class="kid">
        <div class="kidhead"><b>Child ${i + 1}</b>${kidDraft.length > 1
          ? `<button type="button" class="link danger" data-remove="${i}" aria-label="Remove child ${i + 1}">Remove</button>` : ''}</div>
        <label class="field">Name
          <input data-i="${i}" data-k="name" value="${esc(k.name)}" maxlength="30" autocomplete="off" enterkeyhint="next">
        </label>
        <div class="row">
          <label class="field">Clothing size
            <input data-i="${i}" data-k="clothes" value="${esc(k.clothes)}" maxlength="12" autocomplete="off" placeholder="e.g. 7">
          </label>
          <label class="field">Shoe size
            <input data-i="${i}" data-k="shoes" value="${esc(k.shoes)}" maxlength="12" autocomplete="off" placeholder="e.g. 13">
          </label>
        </div>
      </div>`).join('');
  }
  $('#kid-list').addEventListener('input', (e) => {
    const el = e.target;
    if (el.dataset.k) kidDraft[+el.dataset.i][el.dataset.k] = el.value;
  });
  $('#kid-list').addEventListener('click', (e) => {
    const b = e.target.closest('[data-remove]');
    if (!b) return;
    kidDraft.splice(+b.dataset.remove, 1);
    drawKids();
  });
  $('#kid-add').addEventListener('click', () => {
    kidDraft.push(blankKid());
    drawKids();
    const inputs = $$('#kid-list input[data-k=name]');
    inputs[inputs.length - 1].focus();
  });
  $('#f-kids').addEventListener('submit', (e) => {
    e.preventDefault();
    const kids = kidDraft
      .map((k) => ({ ...k, name: k.name.trim(), clothes: k.clothes.trim(), shoes: k.shoes.trim() }))
      .filter((k) => k.name);
    if (!kids.length) { toast("Add at least one child's name"); return; }
    S.kids = kids;
    // Items for a child who was removed move to "Everyone".
    S.items.forEach((it) => { if (it.kidId && !kids.some((k) => k.id === it.kidId)) it.kidId = null; });
    save();
    go('invite');
  });

  /* ================= Step 3: Invite ================= */
  const inviteText = () =>
    `Join our family wish list on TwoNest. Invite code: ${showCode(S.code)}\n${location.origin}${location.pathname}`;
  $('#inv-copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(showCode(S.code)); toast('Code copied'); }
    catch (e) { toast("Couldn't copy. Hold your finger on the code to copy it."); }
  });
  $('#inv-share').addEventListener('click', async () => {
    if (navigator.share) {
      try { await navigator.share({ title: 'TwoNest invite', text: inviteText() }); } catch (e) {}
      return;
    }
    try { await navigator.clipboard.writeText(inviteText()); toast('Invite message copied'); }
    catch (e) { toast("Couldn't share. Copy the code instead."); }
  });
  $('#inv-done').addEventListener('click', finishSetup);

  /* ================= Join ================= */
  $('#join-code').addEventListener('input', (e) => {
    const raw = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    e.target.value = raw.length > 3 ? raw.slice(0, 3) + '-' + raw.slice(3) : raw;
  });
  $('#f-join').addEventListener('submit', (e) => {
    e.preventDefault();
    const code = $('#join-code').value.replace(/-/g, '');
    if (code.length !== 6) { toast('The code has 6 characters'); return; }
    info('Joining comes next',
      "Joining your co-parent's list needs shared syncing between phones, which is the next step we build. Until then, you can set up your own list on this phone.");
  });
  $('#join-own').addEventListener('click', () => go('me'));

  /* ================= The list ================= */
  let filter = 'all';
  const kidName = (id) => { const k = S.kids.find((x) => x.id === id); return k ? k.name : 'Everyone'; };
  const STATUS = { open: 'Still open', mine: "You're getting this", bought: 'Bought' };

  function drawList() {
    if (filter !== 'all' && !S.kids.some((k) => k.id === filter)) filter = 'all';
    $('#l-hello').textContent = S.me ? `Hi, ${S.me.name}` : '';

    const opts = [{ id: 'all', name: 'All' }].concat(S.kids.map((k) => ({ id: k.id, name: k.name })));
    $('#l-filter').hidden = S.kids.length < 2;
    $('#l-filter').innerHTML = opts.map((o) => `
      <label class="chip"><input type="radio" name="lf" value="${esc(o.id)}" ${o.id === filter ? 'checked' : ''}><span>${esc(o.name)}</span></label>`).join('');

    const shown = S.items
      .filter((it) => filter === 'all' || it.kidId === filter || !it.kidId)
      .sort((a, b) => (a.by || '9999').localeCompare(b.by || '9999') || b.created - a.created);
    const active = shown.filter((it) => it.status !== 'bought');
    const done = shown.filter((it) => it.status === 'bought');

    const card = (it) => {
      const sub = [S.kids.length > 1 || !it.kidId ? kidName(it.kidId) : '', it.note, it.by ? 'Needed by ' + niceDate(it.by) : '']
        .filter(Boolean).join(' · ');
      return `<button type="button" class="item ${it.status}" data-id="${esc(it.id)}">
        <span class="txt"><b>${esc(it.title)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</span>
        <span class="pill ${it.status}">${STATUS[it.status]}</span>
      </button>`;
    };

    if (!S.items.length) {
      $('#l-items').innerHTML = `
        <div class="empty">
          <svg viewBox="0 0 96 96" aria-hidden="true"><circle cx="48" cy="48" r="46" fill="var(--soft)"/><rect x="26" y="40" width="44" height="32" rx="5" fill="var(--gift)" stroke="var(--brand)" stroke-width="3"/><rect x="22" y="32" width="52" height="11" rx="3" fill="var(--gift)" stroke="var(--brand)" stroke-width="3"/><path d="M48 32v40" stroke="var(--brand)" stroke-width="3"/><path d="M48 32c-4-10-16-10-14-2s14 2 14 2c0 0 12 6 14-2s-10-8-14 2" fill="none" stroke="var(--brand)" stroke-width="3" stroke-linejoin="round"/></svg>
          <b>Nothing on the list yet</b>
          <span>Tap + to add the first thing your child wants or needs.</span>
        </div>`;
      return;
    }
    $('#l-items').innerHTML =
      (active.length ? active.map(card).join('') : '<p class="section-label">Everything here is bought.</p>') +
      (done.length ? '<p class="section-label">Bought</p>' + done.map(card).join('') : '');
  }

  $('#l-filter').addEventListener('change', (e) => { filter = e.target.value; drawList(); });
  $('#l-items').addEventListener('click', (e) => {
    const b = e.target.closest('.item');
    if (b) openItem(b.dataset.id);
  });
  $('#l-settings').addEventListener('click', () => openSheet('settings'));

  /* Add an item */
  $('#l-add').addEventListener('click', () => {
    $('#f-add').reset();
    const kids = S.kids;
    $('#add-kids-wrap').hidden = kids.length < 2;
    const pre = filter !== 'all' ? filter : (kids.length === 1 ? kids[0].id : '');
    $('#add-kids').innerHTML = kids.map((k) => `
      <label class="chip"><input type="radio" name="ak" value="${esc(k.id)}" ${k.id === pre ? 'checked' : ''}><span>${esc(k.name)}</span></label>`).join('') +
      (kids.length > 1 ? `<label class="chip"><input type="radio" name="ak" value=""><span>Everyone</span></label>` : '');
    openSheet('add');
    setTimeout(() => $('#add-title-in').focus(), 320);
  });
  $('#f-add').addEventListener('submit', (e) => {
    e.preventDefault();
    const title = $('#add-title-in').value.trim();
    if (!title) { toast('Say what it is'); $('#add-title-in').focus(); return; }
    let kidId = S.kids.length === 1 ? S.kids[0].id : null;
    if (S.kids.length > 1) {
      const picked = $('#add-kids input:checked');
      if (!picked) { toast('Pick who it is for'); return; }
      kidId = picked.value || null;
    }
    S.items.push({
      id: uid(), title, kidId,
      note: $('#add-note').value.trim(),
      by: $('#add-date').value || '',
      status: 'open', created: Date.now()
    });
    save();
    closeSheet(() => { drawList(); toast('Added'); });
  });

  /* One item's actions */
  let itemId = null;
  function setStatus(status, msg) {
    const it = S.items.find((x) => x.id === itemId);
    if (!it) return;
    it.status = status;
    save();
    closeSheet(() => { drawList(); if (msg) toast(msg); });
  }
  function openItem(id) {
    const it = S.items.find((x) => x.id === id);
    if (!it) return;
    itemId = id;
    $('#item-title').textContent = it.title;
    $('#item-sub').textContent = [kidName(it.kidId), it.note, it.by ? 'Needed by ' + niceDate(it.by) : '', STATUS[it.status]]
      .filter(Boolean).join(' · ');
    const acts = {
      open: [['primary', "I'll get this", 'mine', "You're getting this"]],
      mine: [['primary', 'Mark as bought', 'bought', 'Marked as bought'], ['secondary', 'Not getting it after all', 'open', 'Back to open']],
      bought: [['secondary', 'Move back to the list', 'open', 'Back on the list']]
    }[it.status];
    $('#item-actions').innerHTML = acts.map(([cls, label, to, msg]) =>
      `<button type="button" class="${cls}" data-to="${to}" data-msg="${esc(msg)}">${esc(label)}</button>`).join('');
    openSheet('item');
  }
  $('#item-actions').addEventListener('click', (e) => {
    const b = e.target.closest('[data-to]');
    if (b) setStatus(b.dataset.to, b.dataset.msg);
  });
  $('#item-remove').addEventListener('click', () => {
    S.items = S.items.filter((x) => x.id !== itemId);
    save();
    closeSheet(() => { drawList(); toast('Removed'); });
  });

  /* Settings */
  $('#set-edit').addEventListener('click', () => closeSheet(() => go('me')));
  $('#set-invite').addEventListener('click', () => closeSheet(() => go('invite')));
  $('#set-erase').addEventListener('click', () => openSheet('erase'));
  $('#erase-yes').addEventListener('click', () => {
    try { localStorage.removeItem(KEY); } catch (e) {}
    S = fresh();
    filter = 'all';
    closeSheet(() => {
      depth = 0;
      history.replaceState({ v: 'welcome' }, '');
      render('welcome', 'fwd');
      toast('Erased from this phone');
    });
  });

  /* ================= What each screen does when it opens ================= */
  const enter = {
    welcome() { replay(); },
    me() {
      $('#me-name').value = S.me ? S.me.name : '';
      const lab = S.me ? S.me.label : '';
      const val = !lab ? '' : (LABELS.includes(lab) ? lab : 'other');
      $$('#f-me input[name=label]').forEach((r) => { r.checked = r.value === val; });
      $('#me-other').value = val === 'other' ? lab : '';
      syncOther();
    },
    kids() {
      kidDraft = S.kids.length ? S.kids.map((k) => ({ ...k })) : [blankKid()];
      drawKids();
    },
    invite() {
      if (!S.code) { S.code = makeCode(); save(); }
      $('#inv-code').textContent = showCode(S.code);
      $('#inv-done').textContent = S.setupDone ? 'Back to our list' : 'Go to our list';
    },
    join() { $('#join-code').value = ''; },
    list() { drawList(); }
  };

  /* ================= Whole-app behaviour ================= */
  // Only the form and list areas may scroll (and only when they overflow).
  // Everywhere else one-finger dragging is blocked, so the page never moves.
  document.addEventListener('touchmove', (e) => {
    if (e.touches.length === 1 && !e.target.closest('.scroller')) e.preventDefault();
  }, { passive: false });

  document.addEventListener('click', (e) => { if (e.target.closest('button, .chip')) buzz(); });

  const first = startView();
  history.replaceState({ v: first }, '');
  bindWelcome();
  render(first, null);

  // Offline support. Service workers only run on https:// or on localhost.
  if ('serviceWorker' in navigator) {
    addEventListener('load', () => { navigator.serviceWorker.register('sw.js').catch(() => {}); });
  }
}
