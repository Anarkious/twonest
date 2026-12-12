{
  /* ================= Saved data (this phone only, for now) ================= */
  const APP_VERSION = '6';
  const KEY = 'twonest:v1';
  const fresh = () => ({ me: null, kids: [], code: null, items: [], log: [], setupDone: false });
  let S = fresh();
  try { S = Object.assign(fresh(), JSON.parse(localStorage.getItem(KEY)) || {}); } catch (e) {}
  if (!Array.isArray(S.log)) S.log = [];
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
  // Time since an event: "Just now", "5m", "3h", "Yesterday", "Dec 4".
  const ago = (t) => {
    const mins = Math.floor((Date.now() - t) / 60000);
    if (mins < 1) return 'Just now';
    if (mins < 60) return mins + 'm';
    const then = new Date(t), now = new Date();
    const days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) -
      new Date(then.getFullYear(), then.getMonth(), then.getDate())) / 86400000);
    if (days === 0) return Math.floor(mins / 60) + 'h';
    if (days === 1) return 'Yesterday';
    return then.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  };
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);

  // Invite code: 6 characters, no look-alikes (no 0/O, 1/I/L).
  const ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const makeCode = () => {
    const a = new Uint8Array(6);
    crypto.getRandomValues(a);
    return Array.from(a, (n) => ALPHA[n % ALPHA.length]).join('');
  };
  const showCode = (c) => c.slice(0, 3) + '-' + c.slice(3);

  /* ================= Activity ("Lately") ================= */
  function logEvent(kind, text) {
    S.log.unshift({ kind, text, at: Date.now() });
    S.log = S.log.slice(0, 30);
  }

  /* ================= Screens, tabs and the back button ================= */
  // Setup screens (About you, Children, Invite, Join) slide in and each adds a
  // history step, so the back arrow and Android's back gesture go back one screen.
  // Tabs switch instantly. From any tab, back returns to Home; from Home it leaves the app.
  const TABS = ['home', 'list', 'kidstab', 'settings'];
  const isTab = (v) => TABS.includes(v);
  let current = null;
  let stepDepth = 0;      // setup screens pushed on top of a tab or the welcome screen
  let finishing = false;  // unwinding setup screens after Done
  let sheetOpen = false;
  let afterClose = null;
  let lastFocus = null;

  const startView = () => (S.setupDone ? 'home' : 'welcome');

  function render(v, dir) {
    const next = $('#v-' + v);
    $$('.view').forEach((el) => { el.hidden = el !== next; });
    next.classList.remove('in-fwd', 'in-back');
    if (dir) { void next.offsetWidth; next.classList.add(dir === 'back' ? 'in-back' : 'in-fwd'); }
    current = v;
    $('#tabs').hidden = !isTab(v);
    $$('.tabbtn').forEach((b) => {
      if (b.dataset.tab === v) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    if (enter[v]) enter[v]();
  }
  function go(v) {
    history.pushState({ v }, '');
    stepDepth++;
    render(v, 'fwd');
  }
  function selectTab(t) {
    if (t === current) { const sc = $('#v-' + t + ' .scroller'); if (sc) sc.scrollTo({ top: 0, behavior: 'smooth' }); return; }
    if (t === 'home') { history.back(); return; }            // tabs sit one step above Home
    if (current === 'home') history.pushState({ v: t }, '');
    else history.replaceState({ v: t }, '');
    render(t, null);
  }
  function finishSetup() {
    S.setupDone = true;
    save();
    if (stepDepth > 0) { finishing = true; history.go(-stepDepth); }
    else { history.replaceState({ v: 'home' }, ''); render('home', 'fwd'); }
  }

  addEventListener('popstate', (e) => {
    if (sheetOpen) { hideSheet(); return; }
    const v = (e.state && e.state.v) || startView();
    if (finishing) {
      finishing = false;
      stepDepth = 0;
      if (isTab(v)) { render(v, 'back'); return; }
      history.replaceState({ v: 'home' }, '');
      render('home', 'fwd');
      return;
    }
    if (!isTab(current)) stepDepth = Math.max(0, stepDepth - 1);
    render(v, isTab(v) && isTab(current) ? null : 'back');
  });

  $$('.back').forEach((b) => b.addEventListener('click', () => history.back()));
  $$('.tabbtn').forEach((b) => b.addEventListener('click', () => selectTab(b.dataset.tab)));
  $('#t-add').addEventListener('click', () => openAdd());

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
    if (S.setupDone) { finishSetup(); toast('Saved'); }   // editing: go back where you came from
    else go('invite');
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

  /* ================= Shared bits for the tabs ================= */
  let filter = 'all';
  const kidName = (id) => { const k = S.kids.find((x) => x.id === id); return k ? k.name : 'Everyone'; };
  const STATUS = { open: 'Still open', mine: "You're getting this", bought: 'Bought' };
  const openFor = (kidId) => S.items.filter((it) => it.status !== 'bought' && (it.kidId === kidId || !it.kidId)).length;
  const byDue = (a, b) => (a.by || '9999').localeCompare(b.by || '9999') || b.created - a.created;
  const itemSub = (it, withKid) => [withKid ? kidName(it.kidId) : '', it.note, it.by ? 'Needed by ' + niceDate(it.by) : '']
    .filter(Boolean).join(' · ');
  const sizes = (k) => [k.clothes ? 'Clothes ' + k.clothes : '', k.shoes ? 'Shoes ' + k.shoes : ''].filter(Boolean).join(' · ') || 'No sizes yet';
  const kidCard = (k) => {
    const n = openFor(k.id);
    return `<button type="button" class="kidcard" data-kid="${esc(k.id)}">
      <span class="kidname"><span class="avatar" aria-hidden="true">${esc(k.name.charAt(0).toUpperCase())}</span>${esc(k.name)}</span>
      <small>${esc(sizes(k))}</small>
      <span class="count">${n ? plural(n, 'open item', 'open items') : 'All covered'}</span>
    </button>`;
  };
  const ICON = {
    add: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
    mine: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 11V7a5 5 0 0 1 10 0v4"/><rect x="4" y="11" width="16" height="10" rx="2"/></svg>',
    bought: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12l5 5 9-10"/></svg>',
    open: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/></svg>',
    removed: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>'
  };
  // Open the List tab, optionally showing one child.
  function showList(kidId) {
    filter = kidId || 'all';
    if (current === 'list') drawList(); else selectTab('list');
  }

  /* ================= Home (dashboard) ================= */
  function drawHome() {
    const me = S.me || { name: '' };
    const open = S.items.filter((it) => it.status === 'open').sort(byDue);
    const mine = S.items.filter((it) => it.status === 'mine').length;
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    const boughtMonth = S.items.filter((it) => it.status === 'bought' && (it.boughtAt || 0) >= monthStart).length;
    const many = S.kids.length > 1;

    let hero;
    if (open.length) {
      const top = open[0];
      hero = `<section class="hero">
        <div class="hero-top"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>Needs someone · ${plural(open.length, 'item', 'items')}</div>
        <div class="hero-row">
          <span class="txt"><b>${esc(top.title)}</b>${itemSub(top, true) ? `<small>${esc(itemSub(top, true))}</small>` : ''}</span>
          <button type="button" class="hero-btn" data-claim="${esc(top.id)}">I'll get it</button>
        </div>
        ${open.length > 1 ? `<button type="button" class="hero-link" data-goto="list">See all ${open.length}</button>` : ''}
      </section>`;
    } else if (S.items.length) {
      hero = `<section class="hero">
        <div class="hero-top">${ICON.bought}All covered</div>
        <span class="txt"><b>Nothing needs someone right now</b><small>Everything on the list is being handled.</small></span>
      </section>`;
    } else {
      hero = `<section class="hero">
        <span class="txt"><b>Your list is empty</b><small>Add the first thing your child wants or needs.</small></span>
        <button type="button" class="hero-btn" data-add style="align-self:flex-start">Add the first item</button>
      </section>`;
    }

    const lately = S.log.slice(0, 3);
    $('#home').innerHTML = `
      <header class="hhead">
        <div class="ltitle"><h2>Hi, ${esc(me.name)}</h2><p>Here's what's happening in both homes.</p></div>
        <span class="avatar" aria-hidden="true">${esc(me.name.charAt(0).toUpperCase())}</span>
      </header>
      ${hero}
      <section class="tiles" aria-label="Summary">
        <div class="tile mine"><b>${mine}</b><small>You're getting</small></div>
        <div class="tile"><b>${open.length}</b><small>Still open</small></div>
        <div class="tile"><b>${boughtMonth}</b><small>Bought this month</small></div>
      </section>
      <section class="block">
        <h3>${many ? 'Kids' : 'Your child'}</h3>
        <div class="kidgrid">${S.kids.map(kidCard).join('')}</div>
      </section>
      <section class="block">
        <h3>Lately</h3>
        ${lately.length
          ? lately.map((ev) => `<div class="event">${ICON[ev.kind] || ICON.add}<span>${esc(ev.text)}</span><time>${esc(ago(ev.at))}</time></div>`).join('')
          : '<p class="quiet">Things you add, claim and buy show up here.</p>'}
      </section>`;
  }
  $('#home').addEventListener('click', (e) => {
    const t = e.target;
    const claim = t.closest('[data-claim]');
    if (claim) { changeStatus(claim.dataset.claim, 'mine'); drawHome(); toast("You're getting this"); return; }
    if (t.closest('[data-goto]')) { showList(); return; }
    if (t.closest('[data-add]')) { openAdd(); return; }
    const kid = t.closest('[data-kid]');
    if (kid) showList(kid.dataset.kid);
  });

  /* ================= List ================= */
  function drawList() {
    if (filter !== 'all' && !S.kids.some((k) => k.id === filter)) filter = 'all';
    const opts = [{ id: 'all', name: 'All' }].concat(S.kids.map((k) => ({ id: k.id, name: k.name })));
    $('#l-filter').hidden = S.kids.length < 2;
    $('#l-filter').innerHTML = opts.map((o) => `
      <label class="chip"><input type="radio" name="lf" value="${esc(o.id)}" ${o.id === filter ? 'checked' : ''}><span>${esc(o.name)}</span></label>`).join('');

    const shown = S.items.filter((it) => filter === 'all' || it.kidId === filter || !it.kidId).sort(byDue);
    const active = shown.filter((it) => it.status !== 'bought');
    const done = shown.filter((it) => it.status === 'bought');
    const card = (it) => {
      const sub = itemSub(it, S.kids.length > 1 || !it.kidId);
      return `<button type="button" class="item ${it.status}" data-id="${esc(it.id)}">
        <span class="txt"><b>${esc(it.title)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</span>
        <span class="pill ${it.status}">${STATUS[it.status]}</span>
      </button>`;
    };

    if (!shown.length) {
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

  /* ================= Kids tab ================= */
  function drawKidsTab() { $('#k-cards').innerHTML = S.kids.map(kidCard).join(''); }
  $('#k-cards').addEventListener('click', (e) => { const k = e.target.closest('[data-kid]'); if (k) showList(k.dataset.kid); });
  $('#k-edit').addEventListener('click', () => go('kids'));

  /* ================= Settings tab ================= */
  $('#set-edit').addEventListener('click', () => go('me'));
  $('#set-invite').addEventListener('click', () => go('invite'));
  $('#set-erase').addEventListener('click', () => openSheet('erase'));
  $('#erase-yes').addEventListener('click', () => {
    try { localStorage.removeItem(KEY); } catch (e) {}
    S = fresh();
    filter = 'all';
    closeSheet(() => {
      stepDepth = 0;
      history.replaceState({ v: 'welcome' }, '');
      render('welcome', 'fwd');
      toast('Erased from this phone');
    });
  });

  /* ================= Adding and changing items ================= */
  const redraw = () => { if (enter[current]) enter[current](); };

  function openAdd() {
    $('#f-add').reset();
    const kids = S.kids;
    $('#add-kids-wrap').hidden = kids.length < 2;
    const pre = current === 'list' && filter !== 'all' ? filter : (kids.length === 1 ? kids[0].id : '');
    $('#add-kids').innerHTML = kids.map((k) => `
      <label class="chip"><input type="radio" name="ak" value="${esc(k.id)}" ${k.id === pre ? 'checked' : ''}><span>${esc(k.name)}</span></label>`).join('') +
      (kids.length > 1 ? `<label class="chip"><input type="radio" name="ak" value=""><span>Everyone</span></label>` : '');
    openSheet('add');
    setTimeout(() => $('#add-title-in').focus(), 320);
  }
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
    logEvent('add', `You added ${title}` + (S.kids.length > 1 ? ` for ${kidName(kidId)}` : ''));
    save();
    closeSheet(() => { redraw(); toast('Added'); });
  });

  function changeStatus(id, status) {
    const it = S.items.find((x) => x.id === id);
    if (!it) return;
    it.status = status;
    if (status === 'bought') it.boughtAt = Date.now();
    logEvent(status, {
      mine: `You're getting ${it.title}`,
      bought: `You bought ${it.title}`,
      open: `${it.title} is open again`
    }[status]);
    save();
  }

  let itemId = null;
  function openItem(id) {
    const it = S.items.find((x) => x.id === id);
    if (!it) return;
    itemId = id;
    $('#item-title').textContent = it.title;
    $('#item-sub').textContent = [itemSub(it, true), STATUS[it.status]].filter(Boolean).join(' · ');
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
    if (!b) return;
    changeStatus(itemId, b.dataset.to);
    const msg = b.dataset.msg;
    closeSheet(() => { redraw(); toast(msg); });
  });
  $('#item-remove').addEventListener('click', () => {
    const it = S.items.find((x) => x.id === itemId);
    S.items = S.items.filter((x) => x.id !== itemId);
    if (it) logEvent('removed', `You removed ${it.title}`);
    save();
    closeSheet(() => { redraw(); toast('Removed'); });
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
      $('#v-me .steps').hidden = S.setupDone;
    },
    kids() {
      kidDraft = S.kids.length ? S.kids.map((k) => ({ ...k })) : [blankKid()];
      drawKids();
      $('#v-kids .steps').hidden = S.setupDone;
      $('#v-kids .foot .primary').textContent = S.setupDone ? 'Save' : 'Continue';
    },
    invite() {
      if (!S.code) { S.code = makeCode(); save(); }
      $('#inv-code').textContent = showCode(S.code);
      $('#v-invite .steps').hidden = S.setupDone;
      $('#inv-done').textContent = S.setupDone ? 'Done' : 'Go to Home';
    },
    join() { $('#join-code').value = ''; },
    home() { drawHome(); },
    list() { drawList(); },
    kidstab() { drawKidsTab(); },
    settings() {
      const me = S.me || { name: '', label: '' };
      $('#s-avatar').textContent = me.name.charAt(0).toUpperCase();
      $('#s-name').textContent = me.name;
      $('#s-label').textContent = me.label ? `Your child calls you ${me.label}` : '';
      $('#s-version').textContent = 'TwoNest version ' + APP_VERSION;
    }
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
  // When a new version arrives, reload once so it shows right away.
  if ('serviceWorker' in navigator) {
    const hadController = !!navigator.serviceWorker.controller;
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloaded) return;
      reloaded = true;
      location.reload();
    });
    addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
        // Also check for an update whenever the app comes back to the front.
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') reg.update().catch(() => {});
        });
      }).catch(() => {});
    });
  }
}
