{
  const APP_VERSION = '11';

  /* ================= Small helpers ================= */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const uid = () => Array.from(crypto.getRandomValues(new Uint8Array(9)), (b) => b.toString(36).padStart(2, '0')).join('');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const buzz = () => { try { navigator.vibrate && navigator.vibrate(10); } catch (e) {} };

  let toastTimer = 0;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
  }
  const niceDate = (s) => {
    if (!s) return '';
    const [y, m, d] = s.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  };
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
  const errText = (e) => (e instanceof TN.TNError ? e.message : 'Something went wrong. Check your connection and try again.');

  /* ================= Family data (encrypted and synced by sync.js) ================= */
  // S is rebuilt from the decrypted records whenever anything changes, on either phone.
  let S = { me: null, members: [], kids: [], items: [], log: [] };
  const me = () => TN.userId();
  function derive() {
    const all = TN.list();
    const members = all.filter((r) => r.kind === 'member');
    const kids = all.filter((r) => r.kind === 'kid').sort((a, b) => (a.created || 0) - (b.created || 0));
    const items = all.filter((r) => r.kind === 'item').map((it) => ({
      ...it,
      status: it.boughtAt ? 'bought' : it.claimedBy === me() ? 'mine' : it.claimedBy ? 'theirs' : 'open'
    }));
    const log = all.filter((r) => r.kind === 'event').sort((a, b) => b.at - a.at);
    S = { me: members.find((m) => m.id === me()) || null, members, kids, items, log };
  }
  const labelOf = (userId) => {
    if (userId === me()) return 'You';
    const m = S.members.find((x) => x.id === userId);
    return m ? m.label : 'Your co-parent';
  };

  // The old version kept everything on the phone. It's moved into the family once sharing is on.
  const LEGACY_KEY = 'twonest:v1';
  let legacy = null;
  try { legacy = JSON.parse(localStorage.getItem(LEGACY_KEY)); } catch (e) {}
  if (legacy && !legacy.setupDone) legacy = null;

  // Setup answers wait here until the fingerprint step creates the family.
  const draft = { me: legacy ? legacy.me : null, kids: legacy ? legacy.kids || [] : [] };

  async function saveMe(name, label) {
    await TN.put({ id: me(), kind: 'member', name, label });
  }
  async function saveKids(list) {
    const keep = new Set(list.map((k) => k.id));
    for (const k of list) await TN.put({ id: k.id, kind: 'kid', name: k.name, clothes: k.clothes, shoes: k.shoes, created: k.created || Date.now() });
    for (const k of S.kids) if (!keep.has(k.id)) {
      await TN.remove(k.id);
      for (const it of S.items) if (it.kidId === k.id) await TN.put({ ...strip(it), kidId: null });
    }
  }
  const strip = (it) => { const o = { ...it }; delete o.status; delete o._at; return o; };
  async function logEvent(verb, title, kidId) {
    await TN.put({ id: 'ev' + uid(), kind: 'event', verb, title, kidId: kidId || null, actor: me(), at: Date.now() });
    const extra = S.log.slice(29);
    for (const ev of extra) await TN.remove(ev.id);
  }
  // Moves the old phone-only data into the new family.
  async function moveLegacy() {
    if (!legacy) return;
    for (const it of legacy.items || []) {
      await TN.put({
        id: 'it' + uid(), kind: 'item', title: it.title, kidId: it.kidId || null, note: it.note || '', by: it.by || '',
        created: it.created || Date.now(), addedBy: me(),
        claimedBy: it.status === 'mine' || it.status === 'bought' ? me() : null,
        boughtAt: it.status === 'bought' ? (it.boughtAt || Date.now()) : null,
        boughtBy: it.status === 'bought' ? me() : null
      });
    }
    try { localStorage.removeItem(LEGACY_KEY); } catch (e) {}
    legacy = null;
  }

  /* ================= Screens, tabs and the back button ================= */
  const TABS = ['home', 'list', 'kidstab', 'settings'];
  const isTab = (v) => TABS.includes(v);
  let current = null;
  let stepDepth = 0;
  let finishing = false;
  let sheetOpen = false;
  let afterClose = null;
  let lastFocus = null;

  // Opened from an invite link? Read it, then wipe it from the address bar and history.
  let pendingInvite = TN.parseInvite(location.hash);
  if (pendingInvite) history.replaceState(null, '', location.pathname);

  // Chat apps' built-in browsers (Messenger, Facebook, Instagram, Snapchat, TikTok, LINE) can't use passkeys.
  const inAppBrowser = /FBAN|FBAV|FB_IAB|FBIOS|Instagram|Snapchat|musical_ly|BytedanceWebview|TikTok|\bLine\//i.test(navigator.userAgent);
  const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const inviteLinkAgain = () => pendingInvite ? `${location.origin}${location.pathname}#join=${pendingInvite.code}.${pendingInvite.key}` : location.href;

  let secureMode = 'new';   // 'new' | 'join' | 'recover'
  let pendingRecovery = null;

  const startView = () => {
    if (TN.isSetUp()) return 'unlock';
    if (pendingInvite) { secureMode = 'join'; return 'secure'; }
    if (legacy) { secureMode = 'new'; return 'secure'; }
    return 'welcome';
  };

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
    if (t === 'home') { history.back(); return; }
    if (current === 'home') history.pushState({ v: t }, '');
    else history.replaceState({ v: t }, '');
    render(t, null);
  }
  function finishSetup() {
    if (stepDepth > 0) { finishing = true; history.go(-stepDepth); }
    else { history.replaceState({ v: 'home' }, ''); render('home', 'fwd'); }
  }
  function goHomeFresh() {
    stepDepth = 0;
    history.replaceState({ v: 'home' }, '');
    render('home', 'fwd');
  }

  addEventListener('popstate', (e) => {
    if (sheetOpen) { hideSheet(); return; }
    let v = (e.state && e.state.v) || startView();
    if (finishing) {
      finishing = false;
      stepDepth = 0;
      if (isTab(v)) { render(v, 'back'); return; }
      history.replaceState({ v: 'home' }, '');
      render('home', 'fwd');
      return;
    }
    // Never step back into setup or the lock screen once you're in.
    if (TN.isUnlocked() && ['welcome', 'unlock', 'secure', 'join'].includes(v)) v = 'home';
    if (!TN.isUnlocked() && TN.isSetUp() && v !== 'unlock') v = 'unlock';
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

  /* ================= Welcome ================= */
  function replay() {
    const old = $('#stage');
    const copy = old.cloneNode(true);
    old.replaceWith(copy);
    bindWelcome();
    const svg = $('.scene');
    if (reduce.matches && svg && svg.setCurrentTime) { svg.pauseAnimations(); svg.setCurrentTime(4); }
  }
  function bindWelcome() {
    $('#start').addEventListener('click', () => { secureMode = 'new'; go('me'); });
    $('#invite').addEventListener('click', () => go('join'));
  }
  $('#replay').addEventListener('click', replay);

  /* ================= About you ================= */
  const LABELS = ['Mom', 'Dad', 'Mama', 'Papa'];
  function syncOther() {
    const picked = $('#f-me input[name=label]:checked');
    $('#me-other-wrap').hidden = !(picked && picked.value === 'other');
  }
  $('#f-me').addEventListener('change', syncOther);
  $('#f-me').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('#me-name').value.trim();
    const picked = $('#f-me input[name=label]:checked');
    let label = picked ? picked.value : '';
    if (label === 'other') label = $('#me-other').value.trim();
    if (!name) { toast('Add your first name'); $('#me-name').focus(); return; }
    if (!label) { toast('Pick what your child calls you'); return; }
    if (!TN.isUnlocked()) { draft.me = { name, label }; go('kids'); return; }
    await saveMe(name, label);
    if (joiningProfile) { joiningProfile = false; goHomeFresh(); toast("You're in"); return; }
    go('kids');
  });
  let joiningProfile = false;   // just joined a family: About you is the last step

  /* ================= Children ================= */
  let kidDraft = [];
  const blankKid = () => ({ id: 'kd' + uid(), name: '', clothes: '', shoes: '', created: Date.now() });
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
  $('#f-kids').addEventListener('submit', async (e) => {
    e.preventDefault();
    const kids = kidDraft
      .map((k) => ({ ...k, name: k.name.trim(), clothes: (k.clothes || '').trim(), shoes: (k.shoes || '').trim() }))
      .filter((k) => k.name);
    if (!kids.length) { toast("Add at least one child's name"); return; }
    if (!TN.isUnlocked()) { draft.kids = kids; secureMode = 'new'; go('secure'); return; }
    await saveKids(kids);
    finishSetup();
    toast('Saved');
  });

  /* ================= Lock it with your fingerprint ================= */
  let secStage = 'idle';    // idle | preparing | ready | touch | busy | done
  const SEC_COPY = {
    new: ['Lock it with your fingerprint', "No email, no password. Only your fingerprint opens TwoNest, and your family's list is scrambled on this phone before it's ever uploaded."],
    upgrade: ['Turn on sharing', "TwoNest can now share your list with your co-parent. First, lock it with your fingerprint. No email, no password, and everything is scrambled on this phone before it's uploaded."],
    join: ["You're invited", "Your co-parent invited you to your family's list on TwoNest. Lock it with your fingerprint to join. No email, no password."],
    recover: ['Restore your family', 'Lock TwoNest with your fingerprint on this phone, then your recovery key brings your family\'s list back.']
  };
  function secStatus(text, warn) { const n = $('#sec-status'); n.textContent = text; n.classList.toggle('warn', !!warn); }
  async function secPrepare() {
    secStage = 'preparing';
    $('#sec-go').disabled = true;
    $('#sec-go').textContent = 'Use my fingerprint';
    secStatus('Getting ready…');
    try {
      await TN.prepareNew();
      secStage = 'ready';
      $('#sec-go').disabled = false;
      secStatus('Ready. Tap the button, then touch your fingerprint sensor.');
    } catch (e) {
      secStage = 'idle';
      $('#sec-go').disabled = false;
      $('#sec-go').textContent = 'Try again';
      secStatus(errText(e), true);
    }
  }
  async function secFinish() {
    secStage = 'busy';
    $('#sec-go').disabled = true;
    try {
      if (secureMode === 'join') {
        secStatus('Joining your family…');
        await TN.joinFamily(pendingInvite);
        pendingInvite = null;
      } else if (secureMode === 'recover') {
        secStatus('Restoring your family…');
        await TN.recover(pendingRecovery);
        pendingRecovery = null;
      } else {
        secStatus('Creating your family…');
        await TN.startFamily();
        derive();
        if (draft.me) await saveMe(draft.me.name, draft.me.label);
        await saveKids(draft.kids || []);
        await moveLegacy();
      }
      secStage = 'done';
      derive();
      if (secureMode === 'new') { go('invite'); return; }
      if (!S.me) { joiningProfile = true; go('me'); return; }
      goHomeFresh();
      toast("You're in");
    } catch (e) {
      secStage = 'busy-failed';
      $('#sec-go').disabled = false;
      $('#sec-go').textContent = 'Try again';
      secStatus(errText(e), true);
    }
  }
  $('#sec-go').addEventListener('click', async () => {
    if (secStage === 'inapp') {
      try { await navigator.clipboard.writeText(inviteLinkAgain()); toast('Link copied'); }
      catch (e) { window.prompt('Copy this link:', inviteLinkAgain()); }
      return;
    }
    if (secStage === 'idle') { secPrepare(); return; }
    if (secStage === 'busy-failed') { secFinish(); return; }
    if (secStage === 'ready') {
      // Straight from the tap to the fingerprint prompt (iPhones require this).
      secStage = 'busy';
      $('#sec-go').disabled = true;
      try {
        const needTouch = await TN.registerPasskey();
        if (needTouch) {
          secStage = 'touch';
          $('#sec-go').disabled = false;
          $('#sec-go').textContent = 'Touch once more';
          secStatus('Fingerprint saved. Tap once more and touch the sensor again to lock your family key to it.');
          return;
        }
      } catch (e) {
        secStage = 'ready';
        $('#sec-go').disabled = false;
        secStatus(errText(e), true);
        return;
      }
      secFinish();
      return;
    }
    if (secStage === 'touch') {
      secStage = 'busy';
      $('#sec-go').disabled = true;
      // Phones that refuse this still work: the family key is kept in app storage (Settings says so).
      try { await TN.touchForKey(); } catch (e) {}
      secFinish();
    }
  });

  /* ================= Invite ================= */
  let invite = null;
  async function loadInvite(fresh) {
    invite = null;
    $('#inv-code').textContent = '…';
    $('#inv-share').disabled = true;
    $('#inv-copy').disabled = true;
    try {
      invite = await TN.makeInvite(fresh);
      $('#inv-code').textContent = invite.code.slice(0, 3) + '-' + invite.code.slice(3);
      const until = new Date(invite.expires).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
      $('#inv-note').textContent = `This code stays the same until it's used. It works once, until ${until}. Give it only to your co-parent: whoever enters it joins your family.`;
      $('#inv-share').disabled = false;
      $('#inv-copy').disabled = false;
    } catch (e) {
      $('#inv-code').textContent = '—';
      toast(errText(e));
    }
  }
  const nice = (c) => c.slice(0, 3) + '-' + c.slice(3);
  const inviteText = () => `Join our family list on TwoNest. Open ${location.origin}${location.pathname} in Safari or Chrome, tap "I have an invite from my co-parent" and enter this code: ${nice(invite.code)}\n(It works once, for 48 hours.)`;
  $('#inv-copy').addEventListener('click', async () => {
    if (!invite) return;
    try { await navigator.clipboard.writeText(nice(invite.code)); toast('Code copied'); }
    catch (e) { toast("Couldn't copy. Use Share instead."); }
  });
  $('#inv-share').addEventListener('click', async () => {
    if (!invite) return;
    if (navigator.share) { try { await navigator.share({ title: 'TwoNest invite', text: inviteText() }); } catch (e) {} return; }
    try { await navigator.clipboard.writeText(inviteText()); toast('Invite message copied'); }
    catch (e) { toast("Couldn't share."); }
  });
  $('#inv-done').addEventListener('click', finishSetup);

  /* ================= Join (paste a link or recovery key) ================= */
  $('#f-join').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = $('#join-code').value.trim();
    const inv = TN.parseInvite(text);
    if (inv) { pendingInvite = inv; secureMode = 'join'; go('secure'); return; }
    const code = TN.parseCode(text);
    if (code) { pendingInvite = code; secureMode = 'join'; go('secure'); return; }
    const rec = TN.parseRecovery(text);
    if (rec) { pendingRecovery = rec; secureMode = 'recover'; go('secure'); return; }
    if (!text) { toast('Type the code your co-parent gave you'); return; }
    toast("That code doesn't look right. It's 6 letters and numbers, like 8K7-R6N.");
  });
  $('#join-own').addEventListener('click', () => { secureMode = 'new'; go('me'); });

  /* ================= Lock screen ================= */
  $('#unl-go').addEventListener('click', async () => {
    const b = $('#unl-go');
    b.disabled = true;
    $('#unl-status').textContent = 'Touch your fingerprint sensor…';
    try {
      const online = await TN.unlock();
      derive();
      if (!S.me && online) { joiningProfile = true; stepDepth = 0; history.replaceState({ v: 'home' }, ''); go('me'); }
      else goHomeFresh();
      if (!online) toast("Offline: showing what's saved on this phone. Changes sync next time you unlock online.");
    } catch (e) {
      $('#unl-status').textContent = errText(e);
    } finally { b.disabled = false; }
  });

  // Lock again after 5 minutes in the background.
  let hiddenAt = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return; }
    if (TN.isUnlocked() && hiddenAt && Date.now() - hiddenAt > 5 * 60 * 1000) {
      TN.lock();
      if (sheetOpen) { sheetOpen = false; $('#sheet').hidden = true; }
      stepDepth = 0;
      history.replaceState({ v: 'unlock' }, '');
      render('unlock', null);
    } else if (TN.isUnlocked()) {
      TN.retry();
    }
  });

  /* ================= Shared bits for the tabs ================= */
  let filter = 'all';
  const kidName = (id) => { const k = S.kids.find((x) => x.id === id); return k ? k.name : 'Everyone'; };
  const statusText = (it) => ({
    open: 'Still open', mine: "You're getting this", bought: 'Bought', theirs: `${labelOf(it.claimedBy)}'s getting this`
  }[it.status]);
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
  const eventText = (ev) => {
    const who = labelOf(ev.actor), you = ev.actor === me();
    const forKid = ev.kidId && S.kids.length > 1 ? ` for ${kidName(ev.kidId)}` : '';
    return {
      add: `${who} added ${ev.title}${forKid}`,
      mine: `${who} ${you ? 'are' : 'is'} getting ${ev.title}`,
      bought: `${who} bought ${ev.title}`,
      open: `${ev.title} is open again`,
      removed: `${who} removed ${ev.title}`
    }[ev.verb] || ev.title;
  };
  function showList(kidId) {
    filter = kidId || 'all';
    if (current === 'list') drawList(); else selectTab('list');
  }

  /* ================= Home (dashboard) ================= */
  function drawHome() {
    const my = S.me || { name: '' };
    const open = S.items.filter((it) => it.status === 'open').sort(byDue);
    const mine = S.items.filter((it) => it.status === 'mine').length;
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    const boughtMonth = S.items.filter((it) => it.status === 'bought' && (it.boughtAt || 0) >= monthStart).length;
    const many = S.kids.length > 1;
    const others = S.members.filter((m) => m.id !== me());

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
    const sub = !TN.isOnline() ? "Offline · showing what's saved on this phone."
      : others.length ? `Shared with ${others.map((o) => esc(o.label)).join(', ')}.` : "Here's what's happening in both homes.";

    const lately = S.log.slice(0, 3);
    $('#home').innerHTML = `
      <header class="hhead">
        <div class="ltitle"><h2>Hi, ${esc(my.name)}</h2><p>${sub}</p></div>
        <span class="avatar" aria-hidden="true">${esc(my.name.charAt(0).toUpperCase())}</span>
      </header>
      ${!others.length && TN.isOnline() ? `<button type="button" class="secondary" data-invite>Invite your co-parent</button>` : ''}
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
          ? lately.map((ev) => `<div class="event">${ICON[ev.verb] || ICON.add}<span>${esc(eventText(ev))}</span><time>${esc(ago(ev.at))}</time></div>`).join('')
          : '<p class="quiet">Things either of you add, claim and buy show up here.</p>'}
      </section>`;
  }
  $('#home').addEventListener('click', async (e) => {
    const t = e.target;
    const claim = t.closest('[data-claim]');
    if (claim) { await changeStatus(claim.dataset.claim, 'mine'); toast("You're getting this"); return; }
    if (t.closest('[data-goto]')) { showList(); return; }
    if (t.closest('[data-add]')) { openAdd(); return; }
    if (t.closest('[data-invite]')) { go('invite'); return; }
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
      return `<button type="button" class="item ${it.status === 'theirs' ? 'mine' : it.status}" data-id="${esc(it.id)}">
        <span class="txt"><b>${esc(it.title)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</span>
        <span class="pill ${it.status === 'theirs' ? 'mine' : it.status}">${esc(statusText(it))}</span>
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
  $('#l-items').addEventListener('click', (e) => { const b = e.target.closest('.item'); if (b) openItem(b.dataset.id); });

  /* ================= Kids tab ================= */
  function drawKidsTab() { $('#k-cards').innerHTML = S.kids.map(kidCard).join(''); }
  $('#k-cards').addEventListener('click', (e) => { const k = e.target.closest('[data-kid]'); if (k) showList(k.dataset.kid); });
  $('#k-edit').addEventListener('click', () => go('kids'));

  /* ================= Settings tab ================= */
  $('#set-edit').addEventListener('click', () => go('me'));
  $('#set-invite').addEventListener('click', () => go('invite'));
  $('#set-recovery').addEventListener('click', () => {
    $('#rec-key').hidden = true; $('#rec-copy').hidden = true; $('#rec-make').hidden = false;
    openSheet('recovery');
  });
  let recKey = '';
  $('#rec-make').addEventListener('click', async () => {
    try {
      recKey = await TN.makeRecoveryKey();
      $('#rec-key').textContent = recKey;
      $('#rec-key').hidden = false; $('#rec-copy').hidden = false; $('#rec-make').hidden = true;
    } catch (e) { toast(errText(e)); }
  });
  $('#rec-copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(recKey); toast('Recovery key copied. Save it somewhere safe.'); }
    catch (e) { toast('Hold your finger on the key to copy it.'); }
  });
  $('#set-erase').addEventListener('click', () => openSheet('erase'));
  $('#erase-yes').addEventListener('click', async () => {
    try { await TN.leaveAndForget(); }
    catch (e) { toast(errText(e)); return; }
    filter = 'all';
    closeSheet(() => {
      stepDepth = 0;
      history.replaceState({ v: 'welcome' }, '');
      render('welcome', 'fwd');
      toast('TwoNest was removed from this phone');
    });
  });

  /* ================= Adding and changing items ================= */
  const redraw = () => { if (enter[current] && isTab(current)) enter[current](); };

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
  $('#f-add').addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = $('#add-title-in').value.trim();
    if (!title) { toast('Say what it is'); $('#add-title-in').focus(); return; }
    let kidId = S.kids.length === 1 ? S.kids[0].id : null;
    if (S.kids.length > 1) {
      const picked = $('#add-kids input:checked');
      if (!picked) { toast('Pick who it is for'); return; }
      kidId = picked.value || null;
    }
    await TN.put({
      id: 'it' + uid(), kind: 'item', title, kidId,
      note: $('#add-note').value.trim(), by: $('#add-date').value || '',
      created: Date.now(), addedBy: me(), claimedBy: null, boughtAt: null, boughtBy: null
    });
    await logEvent('add', title, kidId);
    closeSheet(() => toast('Added'));
  });

  async function changeStatus(id, to) {
    const it = S.items.find((x) => x.id === id);
    if (!it) return;
    const next = strip(it);
    if (to === 'mine') { next.claimedBy = me(); next.boughtAt = null; next.boughtBy = null; }
    if (to === 'bought') { next.claimedBy = next.claimedBy || me(); next.boughtAt = Date.now(); next.boughtBy = me(); }
    if (to === 'open') { next.claimedBy = null; next.boughtAt = null; next.boughtBy = null; }
    await TN.put(next);
    await logEvent(to, it.title, it.kidId);
  }

  let itemId = null;
  function openItem(id) {
    const it = S.items.find((x) => x.id === id);
    if (!it) return;
    itemId = id;
    $('#item-title').textContent = it.title;
    const added = it.addedBy ? `Added by ${labelOf(it.addedBy) === 'You' ? 'you' : labelOf(it.addedBy)}` : '';
    $('#item-sub').textContent = [itemSub(it, true), statusText(it), added].filter(Boolean).join(' · ');
    const acts = {
      open: [['primary', "I'll get this", 'mine', "You're getting this"]],
      mine: [['primary', 'Mark as bought', 'bought', 'Marked as bought'], ['secondary', 'Not getting it after all', 'open', 'Back to open']],
      theirs: [['primary', 'Mark as bought', 'bought', 'Marked as bought']],
      bought: [['secondary', 'Move back to the list', 'open', 'Back on the list']]
    }[it.status];
    $('#item-actions').innerHTML = acts.map(([cls, label, to, msg]) =>
      `<button type="button" class="${cls}" data-to="${to}" data-msg="${esc(msg)}">${esc(label)}</button>`).join('');
    openSheet('item');
  }
  $('#item-actions').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-to]');
    if (!b) return;
    const msg = b.dataset.msg;
    await changeStatus(itemId, b.dataset.to);
    closeSheet(() => toast(msg));
  });
  $('#item-remove').addEventListener('click', async () => {
    const it = S.items.find((x) => x.id === itemId);
    await TN.remove(itemId);
    if (it) await logEvent('removed', it.title, it.kidId);
    closeSheet(() => toast('Removed'));
  });

  /* ================= What each screen does when it opens ================= */
  const enter = {
    welcome() { replay(); },
    me() {
      const m = TN.isUnlocked() ? S.me : draft.me;
      $('#me-name').value = m ? m.name : '';
      const lab = m ? m.label : '';
      const val = !lab ? '' : (LABELS.includes(lab) ? lab : 'other');
      $$('#f-me input[name=label]').forEach((r) => { r.checked = r.value === val; });
      $('#me-other').value = val === 'other' ? lab : '';
      syncOther();
      $('#v-me .steps').hidden = TN.isUnlocked();
      $('#v-me .foot .primary').textContent = joiningProfile ? 'Done' : 'Continue';
    },
    kids() {
      const src = TN.isUnlocked() ? S.kids : draft.kids;
      kidDraft = src && src.length ? src.map((k) => ({ ...k })) : [blankKid()];
      drawKids();
      $('#v-kids .steps').hidden = TN.isUnlocked();
      $('#v-kids .foot .primary').textContent = TN.isUnlocked() ? 'Save' : 'Continue';
    },
    secure() {
      const copy = SEC_COPY[secureMode === 'new' && legacy && stepDepth === 0 ? 'upgrade' : secureMode];
      $('#sec-title').textContent = copy[0];
      $('#sec-lead').textContent = copy[1];
      $('#v-secure .steps').hidden = secureMode !== 'new' || stepDepth === 0;
      $('#v-secure .back').hidden = stepDepth === 0;
      if (inAppBrowser) {
        secStage = 'inapp';
        $('#sec-title').textContent = 'Open this in ' + (isIOS ? 'Safari' : 'Chrome');
        $('#sec-lead').textContent = "You opened TwoNest inside a chat app's built-in browser, and those can't use your fingerprint.";
        secStatus(isIOS
          ? '1. Tap Copy link below.  2. Open TwoNest from your home screen (or open Safari).  3. Tap "I have an invite from my co-parent", paste, and tap Continue.'
          : '1. Tap Copy link below.  2. Open Chrome, paste it in the address bar, and go.', true);
        $('#sec-go').disabled = false;
        $('#sec-go').textContent = 'Copy link';
        return;
      }
      if (secStage !== 'busy' && secStage !== 'touch') secPrepare();
      if (secureMode === 'join' && isIOS && !standalone) {
        // On iPhone the home-screen app keeps its own storage, separate from Safari.
        $('#sec-lead').textContent += ' Tip: if TwoNest is on your home screen, copy this link and paste it there instead (I have an invite), so the app is the one that joins.';
      }
    },
    invite() {
      $('#v-invite .steps').hidden = stepDepth < 3 || secStage !== 'done';
      $('#inv-done').textContent = TN.isUnlocked() && stepDepth <= 1 ? 'Done' : 'Go to Home';
      loadInvite();
    },
    join() { $('#join-code').value = ''; },
    unlock() {
      $('#unl-status').textContent = 'Touch Unlock, then your fingerprint.';
      TN.prepareUnlock();
    },
    home() { drawHome(); },
    list() { drawList(); },
    kidstab() { drawKidsTab(); },
    settings() {
      const my = S.me || { name: '', label: '' };
      $('#s-avatar').textContent = my.name.charAt(0).toUpperCase();
      $('#s-name').textContent = my.name;
      $('#s-label').textContent = my.label ? `Your child calls you ${my.label}` : '';
      const others = S.members.filter((m) => m.id !== me());
      $('#s-status').textContent = [
        others.length ? `Shared with ${others.map((o) => o.label).join(', ')}.` : 'Not shared yet. Invite your co-parent to share this list.',
        TN.isOnline() ? 'Synced.' : "Offline: changes are saved on this phone and sync next time you unlock online.",
        TN.hasPrf() ? "Your family's key is locked to your fingerprint on this phone."
          : "This phone can't lock the family key to your fingerprint, so it's kept in TwoNest's storage on this phone. Your fingerprint is still needed to sync."
      ].join(' ');
      $('#s-version').textContent = 'TwoNest version ' + APP_VERSION;
    }
  };

  // Either phone changed something: rebuild and redraw.
  TN.onChange(() => { derive(); redraw(); });

  /* ================= Whole-app behaviour ================= */
  document.addEventListener('touchmove', (e) => {
    if (e.touches.length === 1 && !e.target.closest('.scroller')) e.preventDefault();
  }, { passive: false });
  document.addEventListener('click', (e) => { if (e.target.closest('button, .chip')) buzz(); });

  const first = startView();
  history.replaceState({ v: first }, '');
  bindWelcome();
  render(first, null);

  // When a new version arrives, reload once so it shows right away.
  if ('serviceWorker' in navigator) {
    const hadController = !!navigator.serviceWorker.controller;
    let reloaded = false;
    let updateWaiting = false;
    const restart = () => { if (reloaded) return; reloaded = true; location.reload(); };
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloaded) return;
      if (TN.isUnlocked() && current !== 'unlock') { updateWaiting = true; toast('Update ready: it applies next time you open TwoNest'); return; }
      restart();
    });
    // Phones keep apps running in the background, so apply a waiting update when the app comes back.
    document.addEventListener('visibilitychange', () => { if (updateWaiting && document.visibilityState === 'visible') restart(); });
    addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') reg.update().catch(() => {});
        });
      }).catch(() => {});
    });
  }
}
