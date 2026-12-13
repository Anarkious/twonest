{
  const APP_VERSION = '51';

  /* ================= Small helpers ================= */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const uid = () => Array.from(crypto.getRandomValues(new Uint8Array(9)), (b) => b.toString(36).padStart(2, '0')).join('');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const buzz = (p = 10) => { try { navigator.vibrate && navigator.vibrate(p); } catch (e) {} };

  let toastTimer = 0;
  function toast(msg, ms = 2600) {
    const t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, ms);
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
  let S = { me: null, members: [], kids: [], items: [], log: [], photos: {}, hearts: [] };
  const me = () => TN.userId();
  // Ids of people who moved to a new browser are swapped for their current id, everywhere.
  const ID_KEYS = new Set(['parent', 'by', 'claimedBy', 'boughtBy', 'from', 'to', 'addedBy', 'createdBy', 'who']);
  function remapIds(v, mv) {
    if (Array.isArray(v)) return v.map((x) => remapIds(x, mv));
    if (!v || typeof v !== 'object') return v;
    const o = {};
    for (const k in v) o[k] = ID_KEYS.has(k) && typeof v[k] === 'string' && mv[v[k]] ? mv[v[k]] : remapIds(v[k], mv);
    return o;
  }
  function derive() {
    const mv = (TN.moves && TN.moves()) || {};
    const all = Object.keys(mv).length ? TN.list().map((r) => remapIds(r, mv)) : TN.list();
    const members = all.filter((r) => r.kind === 'member');
    const kids = all.filter((r) => r.kind === 'kid').sort((a, b) => (a.created || 0) - (b.created || 0)).map(normKid);
    const photos = {};
    for (const p of all) if (p.kind === 'photo' && p.kidId) photos[p.kidId] = p.data;
    const items = all.filter((r) => r.kind === 'item').map((it) => ({
      ...it,
      status: it.boughtAt ? 'bought' : it.claimedBy === me() ? 'mine' : it.claimedBy ? 'theirs' : 'open'
    }));
    const log = all.filter((r) => r.kind === 'event').sort((a, b) => b.at - a.at);
    const hearts = all.filter((r) => r.kind === 'heart');
    S = { me: members.find((m) => m.id === me()) || null, members, kids, items, log, photos, hearts };
  }
  // Older kid records had only clothes and shoes; newer ones carry a whole profile.
  function normKid(k) {
    const arr = (v) => (Array.isArray(v) ? v : []);
    let sizes = arr(k.sizes);
    if (!Array.isArray(k.sizes)) {
      if (k.clothes) sizes.push({ id: 'sz-clothes', label: 'Clothes', value: k.clothes, at: k.created || 0, by: null });
      if (k.shoes) sizes.push({ id: 'sz-shoes', label: 'Shoes', value: k.shoes, at: k.created || 0, by: null });
    }
    return { ...k, parent: typeof k.parent === 'string' && k.parent ? k.parent : 'both', sizes, heights: arr(k.heights).filter((h) => typeof h.in === 'number'), loves: arr(k.loves).filter((l) => typeof l === 'string'),
      notes: arr(k.notes), dates: arr(k.dates).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d.date || '')) };
  }
  const sizeVal = (k, label) => ((k.sizes || []).find((z) => z.label === label) || {}).value || '';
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
    await TN.put({ id: me(), kind: 'member', name, label, ...(S.me && S.me.home ? { home: homeStyle(S.me.home) } : {}) });
  }
  async function saveKids(list) {
    const keep = new Set(list.map((k) => k.id));
    for (const d of list) {
      const ex = S.kids.find((x) => x.id === d.id);
      const rec = ex ? JSON.parse(JSON.stringify(kidRecord(ex))) : kidRecord(normKid({ id: d.id, name: d.name, created: d.created || Date.now() }));
      rec.name = d.name;
      if (d.parent) rec.parent = d.parent;
      for (const [label, val] of [['Clothes', d.clothes], ['Shoes', d.shoes]]) {
        const z = rec.sizes.find((x) => x.label === label);
        if (val && z && z.value !== val) Object.assign(z, { value: val, at: Date.now(), by: me() });
        else if (val && !z) rec.sizes.push({ id: 'sz' + uid(), label, value: val, at: Date.now(), by: me() });
        else if (!val && z) rec.sizes = rec.sizes.filter((x) => x !== z);
      }
      await TN.put(rec);
    }
    for (const k of S.kids) if (!keep.has(k.id)) {
      await TN.remove(k.id);
      if (S.photos[k.id]) await TN.remove('ph-' + k.id);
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
  const TABS = ['home', 'list', 'soon', 'settings'];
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
    $('#world').hidden = !(v === 'unlock' || v === 'home');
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
    if (yayOpen) { hideYay(); return; }
    if (sheetOpen) { hideSheet(); return; }
    let v = (e.state && e.state.v) || startView();
    if (v === 'kid') { if (e.state.kid && kidById(e.state.kid)) kidId = e.state.kid; else v = 'home'; }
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
  const blankKid = () => ({ id: 'kd' + uid(), name: '', parent: 'both', clothes: '', shoes: '', created: Date.now() });
  // Whose child? Only once the family exists and we know who "you" are.
  function whoseOptions() {
    if (!TN.isUnlocked() || !me()) return null;
    const others = S.members.filter((m) => m.id !== me());
    return [['both', 'Ours'], [me(), 'Just mine']].concat(others.map((m) => [m.id, `Just ${m.name}'s`]));
  }
  function drawKids() {
    const whose = whoseOptions();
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
        ${whose ? `<fieldset class="kidwho"><legend>Whose child?</legend><div class="chips">${whose.map(([v, lab]) =>
          `<label class="chip"><input type="radio" name="kp${i}" data-i="${i}" data-k="parent" value="${esc(v)}" ${(k.parent || 'both') === v ? 'checked' : ''}><span>${esc(lab)}</span></label>`).join('')}</div></fieldset>` : ''}
      </div>`).join('');
  }
  const kidInput = (e) => {
    const el = e.target;
    if (el.dataset.k && (el.type !== 'radio' || el.checked)) kidDraft[+el.dataset.i][el.dataset.k] = el.value;
  };
  $('#kid-list').addEventListener('input', kidInput);
  $('#kid-list').addEventListener('change', kidInput);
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
    const b = $('#unl-go'), v = $('#v-unlock');
    b.disabled = true;
    v.classList.add('waiting');
    $('#unl-status').textContent = '';
    try {
      const online = await TN.unlock();
      hiddenAt = 0;
      derive();
      v.classList.remove('waiting');
      if (!S.me && online) { joiningProfile = true; stepDepth = 0; history.replaceState({ v: 'home' }, ''); go('me'); }
      else await comingHome();
      if (TN.wasRemoved()) toast('This copy of TwoNest was taken out of the family. Open the TwoNest you use now, or join again with a new code.', 9000);
      else if (!online) toast("Offline: showing what's saved on this phone. Changes sync next time you unlock online.");
    } catch (e) {
      v.classList.remove('waiting');
      $('#unl-status').textContent = errText(e);
    } finally { b.disabled = false; }
  });
  // The unlock moment: the heart padlock pops open, both homes light up, the path draws between them.
  // About a second; a tap skips it.
  // The lock screen: your family's world. fam=null draws the plain night (nothing about the family
  // shows before the fingerprint). With the family, each parent gets a home in their color, and each
  // kid a window in the home where they are. Until there's a schedule: a kid of one parent is at that
  // home; a shared kid shows at both. Windows of a home without kids go grey at sunrise.
  /* ================= The family's world: lock screen and the top of the family page ================= */
  // Night while locked; the unlock turns it to day, or to dusk in the evening / dark mode.
  // A brick house per parent, door in their color. The round window up top is lit, with smoke from the
  // chimney, at the home where the kids are. A tree with a swing set between the homes, picket fences,
  // and one wind that moves the tree, flowers, grass and swings together.
  //
  // Drawn as canvas pictures ("sprites"), not live SVG: Samsung Internet's dark mode repaints SVG and
  // page colors (blue sky -> flat navy, white clouds -> grey) and a page can't opt out, but it leaves
  // canvas alone. iPhone never repaints. So the colors come out exactly as drawn on both.
  // Each piece is drawn once into its own small canvas; everything that moves (clouds, tree, flowers,
  // grass, swings, smoke, sunrise) is moved by CSS on those canvases, which the phone does cheaply.
  /* ================= Each parent's home: their own style ================= */
  // Kept in that parent's own member record (encrypted, synced), so both phones draw it the same way.
  // Only values from these lists are ever drawn: the other phone's record never reaches the drawing raw.
  const HOME_WALLS = [['brick', 'Brick', '#B4604B'], ['siding', 'Siding', '#E8DCC8'], ['stone', 'Stone', '#B9B2A7'], ['painted', 'Painted', '#9FB7C9']];
  const HOME_ROOFS = [['Slate', '#5F6676'], ['Charcoal', '#3E3A44'], ['Clay', '#B5654A'], ['Forest', '#4F7A5A'], ['Plum', '#6E5585']];
  const HOME_SHUTTERS = [['None', ''], ['Slate', '#5F6676'], ['White', '#FFFFFF'], ['Sage', '#8DB59A'], ['Navy', '#34507A']];
  const HOME_FLOWERS = [['Mixed', 'mixed'], ['Pink', '#F7A8C4'], ['Sunny', '#FFD36B'], ['Lilac', '#C8B6FF'], ['Red', '#E0464E'], ['White', '#FFFFFF']];
  const HOME_FENCES = [['picket', 'White picket'], ['hedge', 'Hedge'], ['rail', 'Wood rail'], ['none', 'No fence']];
  const HOME_EXTRAS = [['dog', 'Dog'], ['cat', 'Cat'], ['porch', 'Porch light'], ['wreath', 'Wreath'], ['bench', 'Bench'], ['flag', 'Flag']];
  const HOME_SEASONS = [['auto', 'Follow the calendar'], ['spring', 'Spring'], ['fall', 'Fall'], ['winter', 'Winter'], ['holidays', 'Holidays'], ['none', 'None']];
  const HOME_DEFAULT = { walls: 'brick', roof: '#5F6676', shutters: '#5F6676', flowers: 'mixed', fence: 'picket', mailbox: false,
    dog: false, cat: false, porch: false, wreath: false, bench: false, flag: false, season: 'auto' };
  function homeStyle(raw) {
    const r = raw && typeof raw === 'object' ? raw : {}, s = { ...HOME_DEFAULT };
    const pick = (k, list, at) => { if (list.some((o) => o[at] === r[k])) s[k] = r[k]; };
    pick('walls', HOME_WALLS, 0); pick('roof', HOME_ROOFS, 1); pick('shutters', HOME_SHUTTERS, 1);
    pick('flowers', HOME_FLOWERS, 1); pick('fence', HOME_FENCES, 0); pick('season', HOME_SEASONS, 0);
    for (const k of ['mailbox', ...HOME_EXTRAS.map((e) => e[0])]) s[k] = r[k] === true;
    return s;
  }
  // "Follow the calendar": December is the holidays, then winter, spring, a plain summer, fall.
  function homeSeason(s) {
    if (s !== 'auto') return s;
    const m = new Date().getMonth() + 1;
    return m === 12 ? 'holidays' : m <= 2 ? 'winter' : m <= 5 ? 'spring' : m <= 8 ? 'none' : 'fall';
  }
  const HOME_COLS = ['#F7A8C4', '#FFE08A', '#C8B6FF'];
  const homeFlower = (st, k) => (st.flowers === 'mixed' ? HOME_COLS[k % 3] : st.flowers);
  // One home and its yard, drawn in world units. X: the house's left edge; lft: the door is on the left.
  // Returns the layers so the world can put the tree, swings and the kids' flowers between them.
  function homeArt(h, X, lft, i) {
    const st = homeStyle(h.home), season = homeSeason(st.season), snowy = season === 'winter' || season === 'holidays';
    const R = st.roof, wall = (HOME_WALLS.find((w) => w[0] === st.walls) || HOME_WALLS[0])[2];
    const dc = lft ? 19 : 65, wx = lft ? 46 : 22;
    const tex = (x0, x1, y0, y1) => {
      const d = [];
      if (st.walls === 'brick') {
        let y = y0, row = 0;
        while (y < y1 - 0.1) {
          d.push(`M${x0} ${y.toFixed(1)}H${x1}`);
          for (let x = x0 + (row % 2 ? 4 : 0) + 8; x < x1; x += 8) d.push(`M${x} ${y.toFixed(1)}V${Math.min(y + 4.2, y1).toFixed(1)}`);
          y += 4.2; row++;
        }
        return `<path d="${d.join('')}" stroke="#D99A84" stroke-width=".6" opacity=".75"/>`;
      }
      if (st.walls === 'siding') {
        for (let y = y0 + 3; y < y1; y += 4) d.push(`M${x0} ${y}H${x1}`);
        return `<path d="${d.join('')}" stroke="#000" stroke-opacity=".13" stroke-width=".7"/>`;
      }
      if (st.walls === 'stone') {
        const ws = [8, 10, 9, 11, 8, 10, 9];
        let y = y0 + 1, row = 0, n = 0;
        while (y < y1 - 3) {
          let x = x0 + (row % 2 ? 5 : 0);
          while (x < x1 - 2) { const w = ws[n++ % ws.length]; d.push(`<rect x="${(x + 0.6).toFixed(1)}" y="${(y + 0.6).toFixed(1)}" width="${(Math.min(w, x1 - x) - 1.2).toFixed(1)}" height="5.3" rx="2"/>`); x += w; }
          y += 6.5; row++;
        }
        return `<g fill="none" stroke="#7E776E" stroke-width=".6" opacity=".8">${d.join('')}</g>`;
      }
      return '';
    };
    const mx = (x) => (lft ? x : 84 - x);          // mirror for the right-hand house (its door is on the right)
    let house = `<g transform="translate(${X} 296) scale(1.5)">
        <rect x="64" y="8" width="8" height="20" rx="1.5" fill="#9A5644"/><rect x="62.5" y="7" width="11" height="3" rx="1" fill="#7C4335"/>
        <rect x="6" y="56" width="72" height="48" rx="1" fill="${wall}"/>${tex(6, 78, 56, 99)}
        <rect x="6" y="99" width="72" height="5" fill="#8C7A72"/>
        <path d="M-2 59L3 56L7 32L16 20L68 20L77 32L81 56L86 59Z" fill="${R}"/>
        <path d="M7 32H77" stroke="#fff" stroke-width="1.4" opacity=".55"/>
        <path d="M-2 59L3 56H81L86 59" fill="none" stroke="#fff" stroke-width="1.6" opacity=".8"/>
        ${snowy ? '<path d="M16 20L68 20L77 32L74 34Q60 30 50 33Q38 29 26 33Q16 30 9 34L7 32Z" fill="#FFFFFF"/><path d="M3 56L81 56L82 58Q60 55 42 58Q22 55 2 58Z" fill="#FFFFFF"/>' : ''}
        <rect x="33" y="31" width="18" height="21" rx="1" fill="${wall}"/>${tex(33, 51, 33, 52)}
        <path d="M30.5 32.5L42 23L53.5 32.5Z" fill="${R}" stroke="#fff" stroke-width="1.3" stroke-linejoin="round"/>
        ${snowy ? '<path d="M33 30.4L42 23L51 30.4L48 30Q42 27.6 36 30Z" fill="#FFFFFF"/>' : ''}
        <circle cx="42" cy="40" r="6.5" fill="#3A3152" stroke="#fff" stroke-width="2"/>
        ${st.shutters ? `<rect x="${wx - 4}" y="66" width="3.5" height="17" rx=".8" fill="${st.shutters}"/><rect x="${wx + 16.5}" y="66" width="3.5" height="17" rx=".8" fill="${st.shutters}"/>` : ''}
        <rect x="${wx}" y="66" width="16" height="17" rx="1.2" fill="#DCEBF5" stroke="#fff" stroke-width="1.8"/><path d="M${wx + 8} 66V83M${wx} 74.5H${wx + 16}" stroke="#fff" stroke-width="1.2"/>
        <rect x="${wx - 1.5}" y="83" width="19" height="2.2" rx=".6" fill="#fff"/>
        <path d="M${dc - 11} 68L${dc} 61.5L${dc + 11} 68Z" fill="${R}" stroke="#fff" stroke-width="1.3" stroke-linejoin="round"/>
        <path d="M${dc - 9} 68V103M${dc + 9} 68V103" stroke="#fff" stroke-width="1.6"/>
        <rect x="${dc - 6}" y="71" width="12" height="32" rx="1.5" fill="${h.color}" stroke="#fff" stroke-width="1"/>
        <rect x="${dc - 4}" y="74" width="8" height="7" rx="1" fill="#fff" opacity=".25"/>
        <circle cx="${lft ? dc + 3.5 : dc - 3.5}" cy="88" r="1.1" fill="#fff"/>
        <rect x="${dc - 11}" y="102.5" width="22" height="3" rx="1" fill="#E2D8C8"/>`;
    if (st.cat) { const c = wx + (lft ? 11 : 5), f = lft ? 1 : -1;
      house += `<g fill="#5A4E63"><ellipse cx="${c}" cy="81" rx="3.6" ry="2.4"/><circle cx="${c + 3 * f}" cy="78.6" r="1.9"/><path d="M${c + 1.8 * f} 77.2L${c + 2.2 * f} 75.8L${c + 3 * f} 77M${c + 3.6 * f} 77L${c + 4.4 * f} 75.8L${c + 4.6 * f} 77.4"/></g><path d="M${c - 3.4 * f} 81Q${c - 5.4 * f} 79 ${c - 4.6 * f} 76.6" stroke="#5A4E63" stroke-width="1" fill="none" stroke-linecap="round"/>`; }
    if (st.wreath || season === 'holidays') house += `<circle cx="${dc}" cy="80" r="3.6" fill="none" stroke="#3F8F4E" stroke-width="2.2"/><path d="M${dc - 1.4} 83.2L${dc} 82L${dc + 1.4} 83.2L${dc + 0.6} 85L${dc} 83.6L${dc - 0.6} 85Z" fill="#E0464E"/>`;
    if (st.porch || season === 'holidays') { const px = lft ? dc + 13 : dc - 13;
      house += `<circle cx="${px}" cy="76" r="7" fill="url(#gGlow)"/><rect x="${px - 1.4}" y="73.6" width="2.8" height="4" rx=".8" fill="#FFE49A" stroke="#5F6676" stroke-width=".6"/>`; }
    if (st.flag) house += `<path d="M${mx(74)} 62L${mx(82)} 56" stroke="#8C7A72" stroke-width=".9"/><path d="M${mx(82)} 56L${mx(88)} 59L${mx(84.4)} 62.6L${mx(78.6)} 60Z" fill="${h.color}"/>`;
    if (season === 'fall') house += `<ellipse cx="${dc - 14}" cy="101" rx="4.2" ry="3.3" fill="#F08A2B"/><path d="M${dc - 14} 97.8V101" stroke="#C9661A" stroke-width=".6"/><rect x="${dc - 14.6}" y="96.4" width="1.2" height="2" rx=".5" fill="#5E8A3A"/><ellipse cx="${dc + 14}" cy="102" rx="3" ry="2.4" fill="#F7A23B"/><rect x="${dc + 13.5}" y="99" width="1" height="1.6" rx=".5" fill="#5E8A3A"/>`;
    if (season === 'holidays') house += `<path d="M0 57.5Q21 60 42 57.5T84 57.5" stroke="#3A3152" stroke-width=".4" fill="none"/>` +
      Array.from({ length: 18 }, (_, k) => `<circle cx="${k * 5}" cy="${57.5 + (k % 2 ? 1.4 : 0)}" r="1.5" fill="${['#FF5F7E', '#FFD36B', '#5FD0FF', '#7EE08A'][k % 4]}"/>`).join('');
    house += '</g>';
    // the lawn
    const x0 = X - 10, lawnFill = snowy ? '#EEF4F8' : season === 'fall' ? '#C9D79A' : '#A4D996', stripe = snowy ? '#FFFFFF' : season === 'fall' ? '#D8E2AE' : '#B9E4AC';
    let lawn = `<clipPath id="lawn${i}"><rect x="${x0}" y="446" width="146" height="50" rx="14"/></clipPath>
        <rect x="${x0}" y="446" width="146" height="50" rx="14" fill="${lawnFill}"/><g clip-path="url(#lawn${i})">${Array.from({ length: 7 }, (_, k) => `<rect x="${x0 + k * 24}" y="440" width="12" height="60" fill="${stripe}" opacity=".55"/>`).join('')}</g>`;
    if (season === 'fall') lawn += [[14, 470, 20, '#E8833A'], [44, 488, -30, '#C9432F'], [96, 476, 40, '#F2A93B'], [126, 486, -15, '#C9432F'], [70, 492, 60, '#E8833A']]
      .map(([dx, y, r, c]) => `<ellipse cx="${x0 + dx}" cy="${y}" rx="3" ry="1.5" transform="rotate(${r} ${x0 + dx} ${y})" fill="${c}"/>`).join('');
    // the front: path stones, bushes, fence, mailbox, the dog and bench
    const gate = X + (lft ? 28.5 : 97.5), bushes = lft ? [X + 54, X + 70, X + 86, X + 102] : [X + 24, X + 40, X + 56, X + 72];
    let front = [461, 470, 479].map((y) => `<ellipse cx="${gate}" cy="${y}" rx="5.5" ry="2.3" fill="#EDE6D8"/>`).join('');
    front += bushes.map((bx) => `<circle cx="${bx}" cy="451" r="8" fill="#58A86E"/><circle cx="${bx - 2.5}" cy="448" r="3.5" fill="#73BE86"/>` +
      (snowy ? `<path d="M${bx - 7} 447Q${bx} 440 ${bx + 7} 447Q${bx} 444.5 ${bx - 7} 447Z" fill="#FFFFFF"/>` : '') +
      (season === 'spring' ? `<circle cx="${bx - 4}" cy="453" r="1.3" fill="#FF9EC7"/><circle cx="${bx + 5}" cy="451" r="1.3" fill="#FFFFFF"/><circle cx="${bx}" cy="456" r="1.2" fill="#FF9EC7"/>` : '')).join('');
    const a = gate - 9 - x0, b = x0 + 146 - gate - 8;
    if (st.fence === 'picket') {
      const pk = [];
      for (let x = x0 + 2; x <= x0 + 141; x += 7) if (!(x >= gate - 9 && x <= gate + 6)) pk.push(`<path d="M${x} 498V485l1.7 -3l1.7 3V498Z"/>`);
      front += `<g fill="#fff"><rect x="${x0}" y="487" width="${a}" height="2" rx="1"/><rect x="${x0}" y="493" width="${a}" height="2" rx="1"/><rect x="${gate + 8}" y="487" width="${b}" height="2" rx="1"/><rect x="${gate + 8}" y="493" width="${b}" height="2" rx="1"/>${pk.join('')}</g>`;
    } else if (st.fence === 'hedge') {
      front += `<g fill="#4E9A62"><rect x="${x0}" y="485" width="${a}" height="12" rx="6"/><rect x="${gate + 8}" y="485" width="${b}" height="12" rx="6"/></g>` +
        (snowy ? `<g fill="#FFFFFF"><rect x="${x0 + 2}" y="484" width="${a - 4}" height="3" rx="1.5"/><rect x="${gate + 10}" y="484" width="${b - 4}" height="3" rx="1.5"/></g>` : '');
    } else if (st.fence === 'rail') {
      const posts = [];
      for (const [s0, w] of [[x0, a], [gate + 8, b]]) for (let k = 0; k <= 3; k++) posts.push(`<rect x="${(s0 + 1 + (w - 4) * k / 3).toFixed(1)}" y="483" width="2.6" height="15" rx=".8"/>`);
      front += `<g fill="#9B6B47"><rect x="${x0}" y="487" width="${a}" height="2.2" rx="1"/><rect x="${x0}" y="493" width="${a}" height="2.2" rx="1"/><rect x="${gate + 8}" y="487" width="${b}" height="2.2" rx="1"/><rect x="${gate + 8}" y="493" width="${b}" height="2.2" rx="1"/>${posts.join('')}</g>`;
    }
    if (st.mailbox) { const m = gate + (lft ? 13 : -13);
      front += `<rect x="${m - 0.8}" y="488" width="1.6" height="13" fill="#8C6A4F"/><path d="M${m - 5} 484h10v5h-10z" fill="#5F6676"/><path d="M${m - 5} 484a5 3.4 0 0 1 10 0" fill="#5F6676"/><rect x="${m + (lft ? 4 : -5)}" y="481" width="1.2" height="4.4" fill="#E0464E"/>`; }
    if (st.bench) { const c = lft ? X + 6 : X + 120;
      front += `<g transform="translate(${c} 481) scale(.42)"><rect x="-22" y="-10" width="44" height="5" rx="2" fill="#9B6B47"/><rect x="-22" y="-20" width="44" height="4" rx="2" fill="#9B6B47"/><rect x="-18" y="-5" width="3" height="10" fill="#7A5236"/><rect x="15" y="-5" width="3" height="10" fill="#7A5236"/></g>`; }
    if (st.dog) { const c = lft ? X + 116 : X + 10, f = lft ? -1 : 1;
      front += `<g transform="translate(${c} 481) scale(${0.5 * f} .5)"><path d="M-11 -10q-6 -6 -4 -12" stroke="#B07A4A" stroke-width="2.6" fill="none" stroke-linecap="round"/><ellipse cx="0" cy="-7" rx="12" ry="7" fill="#C48A55"/><circle cx="14" cy="-15" r="6.5" fill="#C48A55"/><ellipse cx="11" cy="-19" rx="2.4" ry="4" fill="#8F5E36"/><circle cx="19" cy="-14" r="1.4" fill="#2B2238"/><circle cx="16" cy="-16.5" r=".9" fill="#2B2238"/><rect x="-8" y="-3" width="3" height="7" rx="1.4" fill="#B07A4A"/><rect x="4" y="-3" width="3" height="7" rx="1.4" fill="#B07A4A"/></g>`; }
    return { house, lawn, front, st, gate, bushes };
  }
  const TEST_DOM = /jsdom/i.test(navigator.userAgent);
  function worldParts(fam, o = {}) {
    const E = o.E || 0, eve = !!o.eve;
    const dl = (d) => `${(d - E).toFixed(2)}s`;
    const homes = fam ? fam.homes : [{ color: TURQ, lit: false }, { color: PURPLE, lit: false }];
    const n = Math.max(1, homes.length);
    const xs = n === 1 ? [132] : n === 2 ? [14, 250] : homes.map((_, i) => 14 + i * (236 / (n - 1)));
    const left = (i) => i === 0 || n === 1;
    const W = (x) => Math.max(0, x) / 390 * 0.6;                  // the gust crosses left to right
    const R = '#5F6676';
    const parts = [];
    // a piece: box [x, y, w, h] in world units; svg drawn in world coordinates; cls/style on the canvas;
    // outer: classes for a wrapper (e.g. the fade-in), mid: a second wrapper (e.g. the drift)
    const add = (p) => { parts.push(p); return p; };
    const defs = `
      <linearGradient id="gN" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0F0C22"/><stop offset="1" stop-color="#2E2658"/></linearGradient>
      <linearGradient id="gD" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7E78C9"/><stop offset=".55" stop-color="#F6A99A"/><stop offset="1" stop-color="#FFD9A8"/></linearGradient>
      <linearGradient id="gY" x1="0" y1="0" x2="0" y2="1">${eve
        ? '<stop offset="0" stop-color="#0B0828"/><stop offset=".3" stop-color="#1C1258"/><stop offset=".37" stop-color="#43208F"/><stop offset=".43" stop-color="#8A27A3"/><stop offset=".49" stop-color="#D2348F"/><stop offset=".54" stop-color="#FF4F6E"/><stop offset=".59" stop-color="#FF8A3D"/><stop offset=".63" stop-color="#FFC63F"/><stop offset="1" stop-color="#FFD877"/>'
        : '<stop offset="0" stop-color="#5FB8E6"/><stop offset=".45" stop-color="#8FD3EE"/><stop offset=".64" stop-color="#E6F6FB"/><stop offset="1" stop-color="#E6F6FB"/>'}</linearGradient>
      <radialGradient id="gSun" cx="300" cy="408" r="330" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#FFE08A" stop-opacity=".95"/><stop offset=".25" stop-color="#FF9A4A" stop-opacity=".7"/><stop offset=".55" stop-color="#FF4F7A" stop-opacity=".35"/><stop offset="1" stop-color="#FF4F7A" stop-opacity="0"/></radialGradient>
      <linearGradient id="gCool" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#3B2A9E" stop-opacity=".55"/><stop offset=".55" stop-color="#3B2A9E" stop-opacity="0"/></linearGradient>
      <linearGradient id="gDusk" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1E1638" stop-opacity="0"/><stop offset=".2" stop-color="#1E1638" stop-opacity=".85"/><stop offset="1" stop-color="#1E1638"/></linearGradient>
      <radialGradient id="gGlow"><stop offset="0" stop-color="#FFE7A3" stop-opacity=".95"/><stop offset="1" stop-color="#FFE7A3" stop-opacity="0"/></radialGradient>`;
    // --- sky: three layers that cross-fade at sunrise (gradients: drawn small, they stay smooth)
    const SKY = [-200, -420, 790, 880];
    const skyRect = (fill) => `<rect x="-400" y="-400" width="1190" height="1244" fill="${fill}"/>`;
    add({ box: SKY, res: 0.3, cls: 'sky-night', svg: skyRect('url(#gN)') });
    add({ box: SKY, res: 0.3, cls: 'sky-dawn', svg: skyRect('url(#gD)') });
    // Dusk the way illustrators paint it: the vertical band of color, a hot glow spreading from the
    // sinking sun, and the side away from the sun cooler and bluer.
    add({ box: SKY, res: 0.3, cls: 'sky-day', svg: skyRect('url(#gY)') + (eve ? `<rect x="-400" y="-400" width="1190" height="1244" fill="url(#gSun)"/><rect x="-200" y="-420" width="600" height="880" fill="url(#gCool)"/>` : '') });
    const sunY = eve ? 408 : 120, sunX = 300, cy = eve ? 240 : sunY;
    add({ box: [sunX - 135, sunY - 135, 270, 270], cls: 'sun', svg: eve
      ? `<circle cx="${sunX}" cy="${sunY}" r="130" fill="#FFB347" opacity=".25"/><circle cx="${sunX}" cy="${sunY}" r="78" fill="#FF7A3D" opacity=".35"/><circle cx="${sunX}" cy="${sunY}" r="38" fill="#FF5A36"/>`
      : `<circle cx="${sunX}" cy="${sunY}" r="56" fill="#FFE7A3" opacity=".45"/><circle cx="${sunX}" cy="${sunY}" r="34" fill="#FFD166"/>` });
    if (eve) {
      add({ box: [0, 0, 390, 170], group: true, cls: 'duskstars', kids: [[30, 40, 1.3], [92, 90, 1], [150, 26, 1.4], [214, 70, 1.1], [270, 30, 1.2], [350, 80, 1.3], [60, 150, 1], [180, 130, 0.9]]
        .map(([x, y, r]) => ({ box: [x - 3, y - 3, 6, 6], svg: `<circle cx="${x}" cy="${y}" r="${r}" fill="#FFF6D6"/>` })) });
      // painted streaks of color across the dusk sky, drifting one way
      for (const [x, y, rx, ry, c, dur, d] of [[120, 300, 160, 7, '#FF7EB6', 70, -10], [270, 250, 180, 8, '#FFB15C', 84, -40], [70, 205, 130, 5, '#B48CFF', 76, -22], [310, 160, 120, 5, '#FF5F7E', 90, -60],
        [190, 335, 210, 9, '#FFD36B', 66, -30], [340, 215, 110, 6, '#FF7EB6', 80, -5], [40, 120, 110, 4, '#7FA2FF', 94, -48], [230, 95, 140, 4, '#D58CFF', 88, -70]])
        add({ box: [x - rx - 4, y - ry * 2 - 4, rx * 2 + 8, ry * 3.2 + 8], outer: 'cloud', mid: 'near', midStyle: `animation-duration:${dur}s;animation-delay:${dl(d)}`,
          svg: `<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="${c}" opacity=".62"/><ellipse cx="${x + rx * 0.25}" cy="${y - ry * 0.6}" rx="${rx * 0.55}" ry="${ry * 0.55}" fill="${c}" opacity=".5"/>` });
    }
    const cloudFill = eve ? '#F59AC8' : '#FFFFFF', cloudUnder = eve ? '#FFB062' : '#DCE8F2';   // dusk clouds: pink, lit gold from below
    const cloud = (x, y, k, mid, dur, d) => add({ box: [x - 36 * k, y - 26 * k, 72 * k, 46 * k], outer: 'cloud', mid, midStyle: `animation-duration:${dur}s;animation-delay:${dl(d)}`,
      cls: 'billow', style: `animation-delay:${dl(0)}`,
      svg: `<g fill="${cloudFill}"><ellipse cx="${x}" cy="${y + 14 * k}" rx="${30 * k}" ry="${4 * k}" fill="${cloudUnder}"/>` +
        [[0, 0, 22], [-20, 6, 15], [20, 5, 16], [-8, -10, 15], [10, -9, 13]].map(([dx, dy, r]) => `<circle cx="${x + dx * k}" cy="${y + dy * k}" r="${r * k}"/>`).join('') +
        `<rect x="${x - 34 * k}" y="${y + 2 * k}" width="${68 * k}" height="${14 * k}" rx="${7 * k}"/></g>` });
    for (const [x, y, k, dur, d] of [[262, cy + 26, 1, 70, -10], [344, cy - 22, 0.8, 84, -50], [330, cy + 50, 0.62, 64, -30]]) cloud(x, y, k, 'near', dur, d);
    for (const [y, k, dur, d] of [[eve ? 200 : 132, 0.7, 58, -8], [eve ? 150 : 196, 0.55, 74, -40], [eve ? 110 : 100, 0.45, 90, -66], [eve ? 280 : 236, 0.5, 66, -24]]) cloud(236, y, k, 'stray', dur, d);
    // --- the ground: hills, trunk, lawns, houses, yards, swing set frame, path: one still picture
    const arts = homes.map((h, i) => homeArt(h, xs[i], left(i), i));
    const gateOf = (i) => arts[i].gate, bushesOf = (i) => arts[i].bushes;
    const tx = n === 1 ? 134 : 0, px = n === 1 ? -140 : 0;
    const gates = xs.map((_, i) => gateOf(i));
    const path = n === 2 ? `<path d="M${gates[0]} 504C26 590 70 680 150 672C230 664 170 590 240 586C310 582 372 600 ${gates[1]} 504" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" stroke-dasharray="2 9" opacity=".9"/>`
      : `<path d="M${gates[0]} 504C150 560 60 640 160 680C260 720 330 640 380 700" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" stroke-dasharray="2 9" opacity=".9"/>`;
    const hills = `<path d="M-400 404L0 404C80 372 150 380 200 396C260 414 320 384 390 392L790 392L790 1000L-400 1000Z" fill="#CDEBC8"/>
      <path d="M-400 440L0 440C90 420 190 432 260 446C320 456 360 440 390 444L790 444L790 1000L-400 1000Z" fill="#B7DFB0"/>`;
    add({ box: [-200, 370, 790, 630], res: 0.3, svg: hills });
    add({ box: [-10, 290, 410, 710], cls: 'ground', svg: `
      <path d="M-400 404L0 404C80 372 150 380 200 396C260 414 320 384 390 392L790 392L790 1000L-400 1000Z" fill="#CDEBC8"/>
      <path d="M-400 440L0 440C90 420 190 432 260 446C320 456 360 440 390 444L790 444L790 1000L-400 1000Z" fill="#B7DFB0"/>
      <path transform="translate(${tx} 0)" d="M190 458L193 418L199 418L202 458Z" fill="#8C6A4F"/>
      ${arts.map((t) => t.lawn).join('')}
      ${arts.map((t) => t.house).join('')}
      ${arts.map((t) => t.front).join('')}
      <g transform="translate(${px} 0)"><ellipse cx="196" cy="511" rx="34" ry="6" fill="#CDB98E" opacity=".8"/>
      <g stroke="#9B6B47" stroke-width="3.4" stroke-linecap="round" fill="none"><path d="M164 469L156 510M164 469L172 510M228 469L220 510M228 469L236 510"/><path d="M162 469H230" stroke-width="4"/></g></g>
      ${path}` });
    // --- the tree's crown sways; its two small tufts follow a beat behind
    const G = '#4FA968', L = '#6BC17F', D = '#3F9459';
    const blob = (ps, hl) => ps.map(([x, y, r]) => `<circle cx="${x}" cy="${(y + r * 0.16).toFixed(1)}" r="${r}" fill="${D}"/>`).join('') +
      ps.map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${G}"/>`).join('') + hl.map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${L}"/>`).join('');
    const CB = [134 + tx, 312, 124, 130];
    add({ box: CB, group: true, cls: 'crown', origin: [196 + tx, 440], style: `animation-delay:${dl(0.3)}`, kids: [
      { box: CB, svg: `<g transform="translate(${tx} 0)" stroke="#8C6A4F" stroke-linecap="round" fill="none"><path d="M196 432Q184 412 168 402" stroke-width="4.2"/><path d="M197 414Q214 398 230 384" stroke-width="3.8"/><path d="M196 420Q196 396 198 372" stroke-width="5.5"/></g>` },
      { box: [140 + tx, 382, 50, 36], cls: 'tuft', origin: [192 + tx, 426], style: `animation-delay:${dl(0.55)}`, svg: `<g transform="translate(${tx} 0)">${blob([[166, 398, 13], [156, 402, 9], [176, 402, 9]], [[162, 394, 5]])}</g>` },
      { box: [212 + tx, 365, 42, 32], cls: 'tuft', origin: [198 + tx, 412], style: `animation-delay:${dl(0.62)}`, svg: `<g transform="translate(${tx} 0)">${blob([[232, 380, 12], [242, 384, 8], [223, 385, 8]], [[229, 376, 4.5]])}</g>` },
      { box: CB, svg: `<g transform="translate(${tx} 0)">${blob([[198, 350, 30], [176, 360, 19], [220, 358, 20], [186, 332, 18], [210, 334, 17]], [[186, 340, 11], [207, 331, 6]])}</g>` }] });
    // --- swings
    for (const [c, ox, seat] of [['sa', 184, TURQ], ['sb', 208, PURPLE]]) {
      const x = ox + px;
      add({ box: [x - 8, 468, 16, 34], cls: `swing ${c}`, origin: [x, 469], style: `animation-delay:${dl(0)},${dl(8.4)}`,
        svg: `<path d="M${x - 4} 470V498M${x + 4} 470V498" stroke="#5E6B7A" stroke-width="1.2"/><rect x="${x - 6.5}" y="497" width="13" height="3.2" rx="1.4" fill="${seat}"/>` });
    }
    // --- flowers pop open at sunrise, then bend in the wind
    homes.forEach((h, i) => {
      const st = arts[i].st;
      bushesOf(i).forEach((bx, k) => add({ box: [bx - 5.5, 444.5, 11, 11], cls: 'flower', style: `transition-delay:${(2.2 + k * 0.15).toFixed(2)}s`,
        svg: `<circle cx="${bx + 3}" cy="447" r="2.2" fill="${homeFlower(st, k)}"/><circle cx="${bx - 3}" cy="453" r="2" fill="${homeFlower(st, k + 1)}"/>` }));
      const x0 = xs[i] - 10, gate = gateOf(i);
      for (let k = 0; k < 6; k++) {
        const fx = x0 + 12 + k * 22 + (k >= 2 ? 8 : 0);
        if (Math.abs(fx - gate) < 10) continue;
        add({ box: [fx - 6, 465, 12, 20], outer: 'flower', outerStyle: `transition-delay:${(2.4 + k * 0.12).toFixed(2)}s`, cls: 'stem', style: `animation-delay:${dl(W(fx))}`,
          svg: `<path d="M${fx} 484q1.5 -6 0 -12" stroke="#5E9F5A" stroke-width="1.8" fill="none"/><path d="M${fx} 479q4 -1 5 -4" stroke="#5E9F5A" stroke-width="1.5" fill="none"/><circle cx="${fx}" cy="470" r="4.6" fill="${homeFlower(st, k)}"/><circle cx="${fx}" cy="470" r="1.7" fill="#FFF6CF"/>` });
      }
    });
    [[40, 600, '#F7A8C4'], [120, 640, '#FFE08A'], [250, 610, '#C8B6FF'], [350, 650, '#F7A8C4'], [90, 720, '#C8B6FF'], [300, 740, '#FFE08A']].forEach(([x, y, c], k) =>
      add({ box: [x - 7, y - 11, 14, 24], outer: 'flower', outerStyle: `transition-delay:${(2.3 + k * 0.15).toFixed(2)}s`, cls: 'stem', style: `animation-delay:${dl(W(x))}`,
        svg: `<path d="M${x} ${y + 12}q2 -8 0 -16" stroke="#5E9F5A" stroke-width="2" fill="none"/><circle cx="${x}" cy="${y - 4}" r="6" fill="${c}"/><circle cx="${x}" cy="${y - 4}" r="2" fill="#FFF6CF"/>` }));
    // --- grass
    for (const [x, y] of [[150, 520], [238, 536], [96, 560], [300, 566], [30, 540], [370, 548], [196, 600], [130, 640], [270, 660], [60, 700], [340, 720]])
      add({ box: [x - 7, y - 10, 14, 11], cls: 'blade', style: `animation-delay:${dl(W(x))}`,
        svg: `<path d="M${x} ${y}q1 -5 -1 -9M${x + 3} ${y}q0 -4 2 -7M${x - 3} ${y}q-1 -3 -3 -5" fill="none" stroke="#7DBF72" stroke-width="1.5" stroke-linecap="round"/>` });
    // --- smoke from the chimney where the kids are
    homes.forEach((h, i) => {
      if (!h.lit) return;
      const cx = xs[i] + 102;
      add({ box: [cx - 12, 292, 24, 24], group: true, cls: 'smoke', kids: [0, 0.8, 1.6, 2.4, 3.2, 4].map((d) => (
        { box: [cx - 6.5, 297.5, 13, 13], cls: 'puff', style: `animation-delay:${dl(2.6 + d)}`, svg: `<circle cx="${cx}" cy="304" r="5" fill="#8E8A95" stroke="#77737F" stroke-width="1"/>` })) });
    });
    // --- evening shadow over the ground at dusk
    if (eve) add({ box: [-200, 250, 790, 750], res: 0.3, cls: 'dusk', svg: `<rect x="-400" y="250" width="1190" height="750" fill="url(#gDusk)"/>` });
    // --- the lights: the round window glows where the kids are; grey where they aren't
    homes.forEach((h, i) => {
      const X = xs[i];
      if (!h.lit) { add({ box: [X + 52, 345, 22, 22], cls: 'lamp', svg: `<circle cx="${X + 63}" cy="356" r="9.75" fill="#C9C4D3" stroke="#fff" stroke-width="3"/>` }); return; }
      add({ box: [X + 37, 330, 52, 52], cls: 'lamp lit', svg: `<circle cx="${X + 63}" cy="356" r="25" fill="url(#gGlow)"/><circle cx="${X + 63}" cy="356" r="9.75" fill="#FFE49A" stroke="#fff" stroke-width="3"/>` });
      if (eve) {
        const wx = X + (left(i) ? 46 : 22) * 1.5;
        add({ box: [wx - 19, 377, 62, 62], cls: 'lamp', svg: `<circle cx="${wx + 12}" cy="408" r="30" fill="url(#gGlow)"/><rect x="${wx}" y="395" width="24" height="25.5" rx="1.8" fill="#FFE49A" stroke="#fff" stroke-width="2.7"/><path d="M${wx + 12} 395V420.5M${wx} 407.75H${wx + 24}" stroke="#fff" stroke-width="1.8"/>` });
      }
    });
    // --- night: a shade over everything, stars and the moon
    add({ box: [-200, -420, 790, 1420], res: 0.15, cls: 'shade', svg: `<rect x="-400" y="-400" width="1190" height="1600" fill="#140F2B"/>` });
    add({ box: [0, 0, 390, 250], group: true, cls: 'stars', kids: [[40, 60, 1.6], [96, 34, 1.2], [150, 80, 1.8], [212, 40, 1.3], [262, 96, 1.5], [330, 54, 1.9], [356, 140, 1.2], [70, 150, 1.4], [190, 150, 1.1], [120, 196, 1.3], [300, 190, 1.5], [24, 230, 1.1]]
      .map(([x, y, r]) => ({ box: [x - 3, y - 3, 6, 6], svg: `<circle cx="${x}" cy="${y}" r="${r}" fill="#FFF6D6"/>` })) });
    add({ box: [290, 64, 56, 56], cls: 'moon', svg: `<circle cx="318" cy="92" r="24" fill="#FFF3CF"/><circle cx="329" cy="84" r="22" fill="#0F0C22"/>` });
    return { defs, parts, homes };
  }
  // Draw the pieces into canvases inside a "stage" that maps world units to the screen the same way
  // the old full-screen drawing did (fill the screen, homes toward the bottom).
  let worldBuild = 0;
  async function buildWorld(fam, o = {}) {
    const el = worldEl(), token = ++worldBuild;
    const k = stageFit(el).s1 * Math.min(3, window.devicePixelRatio || 1);
    const { defs, parts, homes } = worldParts(fam, o);
    const stage = document.createElement('div');
    stage.className = 'stage';
    const jobs = [];
    const place = (node, box, rel) => {
      node.style.left = (box[0] - rel[0]) + 'px'; node.style.top = (box[1] - rel[1]) + 'px';
      node.style.width = box[2] + 'px'; node.style.height = box[3] + 'px';
    };
    const make = (p, rel) => {
      let node;
      if (p.group) {
        node = document.createElement('div');
        for (const c of p.kids) node.appendChild(make(c, p.box));
      } else {
        node = document.createElement('canvas');
        if (!TEST_DOM) jobs.push(paint(node, p, defs, k));
      }
      node.className = 'sp' + (p.cls ? ' ' + p.cls : '');
      if (p.style) node.style.cssText = p.style;
      if (p.origin) node.style.transformOrigin = `${p.origin[0] - p.box[0]}px ${p.origin[1] - p.box[1]}px`;
      let top = node, box = p.box;
      for (const [cls, st] of [[p.mid, p.midStyle], [p.outer, p.outerStyle]]) {
        if (!cls) continue;
        const wrap = document.createElement('div');
        wrap.className = 'sp ' + cls;
        if (st) wrap.style.cssText = st;
        place(top, box, box);
        wrap.appendChild(top);
        top = wrap;
      }
      place(top, box, rel);
      return top;
    };
    for (const p of parts) stage.appendChild(make(p, [0, 0]));
    homes.forEach((h) => { const m = document.createElement('i'); m.className = 'lw-home'; m.dataset.lit = h.lit ? '1' : '0'; stage.appendChild(m); });
    await Promise.all(jobs);
    if (token !== worldBuild) return false;
    el.replaceChildren(stage);
    layoutStage();
    return true;
  }
  // full screen, homes toward the bottom: the same framing worldFrame() starts from
  function stageFit(el) {
    const cw = el.offsetWidth || innerWidth, ch = el.offsetHeight || innerHeight;
    const s1 = Math.max(cw / 390, ch / 844);
    return { s1, x: (cw - 390 * s1) / 2, y: ch - 844 * s1 };
  }
  function layoutStage() {
    const el = worldEl(), st = el && el.querySelector('.stage');
    if (!st) return;
    const f = stageFit(el);
    st.style.transform = `translate(${f.x.toFixed(2)}px, ${f.y.toFixed(2)}px) scale(${f.s1.toFixed(4)})`;
  }
  function paint(canvas, p, defs, k) {
    const [x, y, w, h] = p.box, r = (p.res || 1) * k;
    const pw = Math.max(1, Math.ceil(w * r)), ph = Math.max(1, Math.ceil(h * r));
    canvas.width = pw; canvas.height = ph;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${pw}" height="${ph}" viewBox="${x} ${y} ${w} ${h}" preserveAspectRatio="none"><defs>${defs}</defs>${p.svg}</svg>`;
    return new Promise((ok) => {
      const img = new Image();
      img.onload = () => { try { canvas.getContext('2d').drawImage(img, 0, 0, pw, ph); } catch (e) { /* leave it blank */ } ok(); };
      img.onerror = () => ok();
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    });
  }
  // Where the kids are. Until there's a schedule, a kid with one parent in the family is at that home;
  // shared kids are at both homes. The order matches the family page: you first.
  function familyWorld() {
    const others = S.members.filter((m) => m.id !== me());
    const members = [S.me, ...others].filter(Boolean);
    if (!members.length) return null;
    const ids = members.map((m) => m.id);
    return {
      homes: members.map((m) => ({ id: m.id, color: memberColor(m), home: m.home ? homeStyle(m.home) : null,
        lit: S.kids.some((k) => (ids.includes(k.parent) ? k.parent === m.id : true)) }))
    };
  }
  const darkMode = () => !!(window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches);
  const calmMotion = () => !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  // ONE world sits behind both the lock screen and the family page (#world). Unlocking never swaps it:
  // the sun comes up, then the same world glides up into the top of the family page while the cards
  // rise on the same curve. Nothing restarts, nothing is replaced, so there's nothing to jolt.
  const HW_VB = [0, 290, 390, 350];   // the family page frames this part of the world (homes, yards, kids)
  const GLIDE = 1150;                  // ms; the world, the card sheet and the tab bar all share it
  let worldMode = '', worldKey = '', gliding = false, homeReady = false, glideSeq = 0;
  const worldEl = () => $('#world');
  function setWorldNight() {
    const w = worldEl();
    glideSeq++; gliding = false;      // a lock in the middle of a glide cancels the rest of it
    $('#home').classList.remove('prep', 'go'); $('#tabs').classList.remove('prep', 'go');
    w.classList.remove('awake', 'settled', 'gliding');
    w.style.transform = ''; w.style.opacity = '';
    worldMode = 'night'; worldKey = '';
    buildWorld(null);
  }
  // Arriving at the family page any other way (after setup, a reload): day already, no sunrise.
  function setWorldDay() {
    const w = worldEl(), fam = familyWorld(), eve = darkMode();
    const key = JSON.stringify([fam, eve]);
    if (worldMode === 'day' && key === worldKey) return;
    worldMode = 'day'; worldKey = key;
    buildWorld(fam, { E: 30, eve }).then((ok) => { if (ok && worldMode === 'day') w.classList.add('awake', 'settled'); });
  }
  // world point -> pixel in a box (the family page's framing): homes at the bottom, sky above
  function hwMap(w, h) {
    const s = Math.min(w / HW_VB[2], h / HW_VB[3]);
    // spare height: a little more sky (enough to sit behind the title), the rest shows more of the
    // yard, path and meadow below, so a full-screen family chart isn't mostly sky
    const spare = Math.max(0, h - HW_VB[3] * s), sky = Math.min(spare, 150);
    const ox = (w - HW_VB[2] * s) / 2 - HW_VB[0] * s, oy = sky - HW_VB[1] * s;
    return { s, at: (x, y) => [ox + x * s, oy + y * s] };
  }
  // The transform that moves the lock screen's framing (full screen, homes centre stage) to the family
  // page's framing. Usually almost the same scale, so it reads as one calm glide upward.
  function worldFrame(boxH) {
    // its layout size (offsetWidth/Height ignore the transform; measuring the moved world would compound)
    const el = worldEl(), cw = el.offsetWidth, ch = el.offsetHeight;
    if (!cw || !ch) return '';
    const s1 = Math.max(cw / 390, ch / 844);
    const o1x = (cw - 390 * s1) / 2, o1y = ch - 844 * s1;
    const m = hwMap(cw, boxH), [o2x, o2y] = m.at(0, 0), A = m.s / s1;
    return `translate(${(o2x - A * o1x).toFixed(2)}px, ${(o2y - A * o1y).toFixed(2)}px) scale(${A.toFixed(4)})`;
  }
  function comingHome() {
    const v = $('#v-unlock'), w = worldEl(), home = $('#home'), tabs = $('#tabs');
    const calm = calmMotion(), eve = darkMode(), fam = familyWorld();
    w.classList.remove('settled', 'awake', 'gliding');
    w.style.transform = ''; w.style.opacity = '';
    worldMode = 'day'; worldKey = JSON.stringify([fam, eve]);
    v.classList.add('opened');
    buzz([12, 60, 10]);
    let over = false;
    // paint the daytime world first (a moment), then the sun comes up on it
    return buildWorld(fam, { eve }).then(() => new Promise((done) => {
      void w.offsetWidth;
      w.classList.add('awake');
      // build the family page while the sun is still coming up (it's hidden, so this costs no layout)
      setTimeout(() => { if (!over) { drawHome(); homeReady = true; } }, 2400);
      const finish = () => {
        if (over) return; over = true;
        v.removeEventListener('pointerdown', finish);
        stepDepth = 0;
        history.replaceState({ v: 'home' }, '');
        gliding = true;
        home.classList.add('prep'); tabs.classList.add('prep');
        render('home', null);
        v.classList.remove('opened');
        fitHome();                                    // lays out once; the world stays put while gliding
        placeSplitbar();
        const tiles = $('#home .ktiles');
        if (tiles) home.style.setProperty('--rise', Math.max(0, innerHeight - tiles.getBoundingClientRect().top + 30).toFixed(0) + 'px');
        const target = worldFrame(worldBoxH), seq = ++glideSeq;
        done();                                       // the family page is open; the rest is motion
        const end = () => {
          if (seq !== glideSeq) return;
          gliding = false;
          home.classList.remove('prep', 'go'); tabs.classList.remove('prep', 'go');
          w.classList.remove('gliding'); w.classList.add('settled');
          fitHome(); placeSplitbar(); checkHearts();
        };
        if (calm) { w.style.transform = target; end(); return; }
        // two frames: the browser paints the start state first, then everything moves together
        requestAnimationFrame(() => requestAnimationFrame(() => {
          if (seq !== glideSeq) return;
          w.classList.add('gliding'); home.classList.add('go'); tabs.classList.add('go');
          w.style.transform = target;
          home.classList.remove('prep'); tabs.classList.remove('prep');
          setTimeout(end, GLIDE + 450);
        }));
      };
      v.addEventListener('pointerdown', finish);
      setTimeout(finish, calm ? 600 : 4000);
    }));
  }



  // Lock again after 5 minutes in the background.
  let hiddenAt = 0;
  let updateWaiting = false;  // a new version arrived while unlocked: apply it at the next lock
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return; }
    const away = hiddenAt ? Date.now() - hiddenAt : 0;
    hiddenAt = 0;  // never reuse an old timestamp: a stale one locked people right after they unlocked
    if (TN.isUnlocked() && away > 5 * 60 * 1000) {
      await TN.lock();  // finish locking before the lock screen asks for a fresh sign-in challenge
      if (updateWaiting) { location.reload(); return; }  // the app is locked anyway: a good moment to update
      newVisit();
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
  // Soft, quiet colors: each child's color shows on their circle and as a light tint on their page.
  const KID_COLORS = ['#5B8FDB', '#E07A9A', '#6FAE5C', '#B07FE8', '#4FA9D6', '#D46FB5', '#E39A57', '#7C83E0'];
  const KID_COLOR_NAMES = ['Blue', 'Pink', 'Green', 'Lilac', 'Sky', 'Orchid', 'Apricot', 'Periwinkle'];
  const OLD_KID_COLOR_SETS = [['#C23B22', '#0E7C80', '#6D3BBF', '#2563B8', '#2F7D32', '#B8326E', '#B85500', '#3F3FA8'],
    ['#5B7DB1', '#B76E86', '#6E9A6B', '#8A72B8', '#6670B0', '#6C8796', '#9C6E9E', '#5F8D6E']];
  // Each parent keeps one color on both phones: turquoise for Papa/Dad, purple for Mama/Mom.
  const TURQ = '#1CB5AE', PURPLE = '#9A63E6';
  const MEMBER_COLORS = [TURQ, PURPLE, '#5B8FDB', '#E07A9A'];
  const FAV_COLORS = [['Red', '#E03131'], ['Orange', '#F76707'], ['Yellow', '#FAB005'], ['Green', '#2F9E44'], ['Blue', '#1C7ED6'],
    ['Purple', '#7048E8'], ['Pink', '#E64980'], ['Black', '#212529'], ['Brown', '#8A5A3C'], ['Gray', '#868E96']];
  const okHex = (c) => (/^#[0-9a-fA-F]{6}$/.test(c || '') ? c : null);
  const okPhoto = (d) => (/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(d || '') ? d : null);
  const kidColor = (k) => {
    const c = okHex(k.color);
    let old = -1;
    for (const set of OLD_KID_COLOR_SETS) if (c && old < 0) old = set.indexOf(c.toUpperCase());
    if (old >= 0) return KID_COLORS[old];
    return c || KID_COLORS[Math.max(0, S.kids.findIndex((x) => x.id === k.id)) % KID_COLORS.length];
  };
  const tint = (hex, amt) => {
    const n = parseInt(hex.slice(1), 16), mixc = (v) => Math.round(v + (255 - v) * amt);
    return '#' + [n >> 16, (n >> 8) & 255, n & 255].map((v) => mixc(v).toString(16).padStart(2, '0')).join('');
  };
  const shade = (hex, amt) => {
    const n = parseInt(hex.slice(1), 16), mixc = (v) => Math.round(v * (1 - amt));
    return '#' + [n >> 16, (n >> 8) & 255, n & 255].map((v) => mixc(v).toString(16).padStart(2, '0')).join('');
  };
  const memberColor = (m) => {
    if (!m) return TURQ;
    if (okHex(m.color)) return m.color;
    if (/^(mama|mom|mommy|mum|mummy|mother|ma)$/i.test(m.label || '')) return PURPLE;
    if (/^(papa|dad|daddy|father|pa|pop)$/i.test(m.label || '')) return TURQ;
    const ids = S.members.map((x) => x.id).sort();
    return MEMBER_COLORS[Math.max(0, ids.indexOf(m.id)) % MEMBER_COLORS.length];
  };
  const kidById = (id) => S.kids.find((x) => x.id === id);
  const kidName = (id) => { const k = kidById(id); return k ? k.name : 'Everyone'; };
  const statusText = (it) => ({
    open: 'Still open', mine: "You're getting this", bought: 'Got it', theirs: `${labelOf(it.claimedBy)}'s getting this`
  }[it.status]);
  const byDue = (a, b) => (a.by || '9999').localeCompare(b.by || '9999') || b.created - a.created;
  const itemSub = (it, withKid) => [withKid ? kidName(it.kidId) : '', it.note, it.by ? 'by ' + niceDate(it.by) : '']
    .filter(Boolean).join(' · ');
  const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const dayNum = (s) => { const [y, m, d] = s.split('-').map(Number); return Math.round(new Date(y, m - 1, d).getTime() / 86400000); };
  const ageOf = (k) => {
    if (!k.birthday) return null;
    const [y, m, d] = k.birthday.split('-').map(Number), now = new Date();
    let a = now.getFullYear() - y;
    if (now.getMonth() + 1 < m || (now.getMonth() + 1 === m && now.getDate() < d)) a--;
    return a >= 0 && a < 30 ? a : null;
  };
  const nextBirthday = (k) => {
    if (!k.birthday) return null;
    const [, m, d] = k.birthday.split('-').map(Number), now = new Date();
    let y = now.getFullYear();
    const pad = (v) => String(v).padStart(2, '0');
    let s = `${y}-${pad(m)}-${pad(d)}`;
    if (dayNum(s) < dayNum(todayStr())) s = `${y + 1}-${pad(m)}-${pad(d)}`;
    return { date: s, days: dayNum(s) - dayNum(todayStr()), turns: (ageOf(k) ?? 0) + 1 };
  };
  const agoLong = (t) => {
    if (!t) return '';
    const days = Math.floor((Date.now() - t) / 86400000);
    if (days < 1) return 'today';
    if (days < 2) return 'yesterday';
    if (days < 14) return days + ' days ago';
    if (days < 60) return Math.floor(days / 7) + ' weeks ago';
    if (days < 365) return Math.floor(days / 30) + ' months ago';
    return 'over a year ago';
  };
  const STALE = 120 * 86400000;
  const fmtIn = (v) => {
    const w = Math.floor(v), f = Math.round((v - w) * 4) / 4;
    const frac = { 0: '', 0.25: '¼', 0.5: '½', 0.75: '¾', 1: '' }[f];
    return (f === 1 ? w + 1 : w) + (frac ?? '') + ' in';
  };
  const monthShort = (t) => new Date(t).toLocaleDateString(undefined, { month: 'short' });
  const whoShort = (id) => (id === me() ? 'You' : labelOf(id));
  const kidAvatar = (k, cls) => {
    const ph = okPhoto(S.photos[k.id]);
    return ph ? `<span class="${cls}" style="background:${kidColor(k)}"><img src="${ph}" alt=""></span>`
      : `<span class="${cls}" style="background:${kidColor(k)}">${esc(k.name.charAt(0).toUpperCase())}</span>`;
  };
  const GIFT = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10h16v10H4zM2 7h20v3H2zM12 7v13M12 7c-2-4-6-4-5-1M12 7c2-4 6-4 5-1"/></svg>';
  const ICON = {
    add: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
    mine: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 11V7a5 5 0 0 1 10 0v4"/><rect x="4" y="11" width="16" height="10" rx="2"/></svg>',
    bought: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12l5 5 9-10"/></svg>',
    open: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/></svg>',
    removed: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    height: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 21V3M8 5h4M8 9h3M8 13h4M8 17h3M17 18V6M14 9l3-3 3 3"/></svg>',
    size: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4l4 2 4-2 4 4-3 3v9H7v-9L4 8z"/></svg>',
    profile: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.5-7 10-7 10z"/></svg>'
  };
  const eventText = (ev) => {
    const who = labelOf(ev.actor), you = ev.actor === me();
    const forKid = ev.kidId && S.kids.length > 1 ? ` for ${kidName(ev.kidId)}` : '';
    return {
      add: `${who} added ${ev.title}${forKid}`,
      mine: `${who} ${you ? 'are' : 'is'} getting ${ev.title}${forKid}`,
      bought: `${who} bought ${ev.title}${forKid}`,
      open: `${ev.title} is open again`,
      removed: `${who} removed ${ev.title}`,
      height: `${kidName(ev.kidId)} grew! ${who} added a mark: ${ev.title}`,
      size: `${who} updated ${kidName(ev.kidId)}'s ${ev.title}`,
      profile: `${who} added to ${kidName(ev.kidId)}'s page: ${ev.title}`
    }[ev.verb] || ev.title;
  };
  function showList(kidId) {
    filter = kidId || 'all';
    if (current === 'list') drawList(); else selectTab('list');
  }

  /* ================= Kid records ================= */
  const kidRecord = (k) => {
    const o = {};
    for (const f of ['id', 'name', 'parent', 'color', 'birthday', 'school', 'favColor', 'favColorName', 'style', 'bedtime', 'created']) if (k[f] != null) o[f] = k[f];
    for (const f of ['sizes', 'heights', 'loves', 'notes', 'dates']) o[f] = k[f] || [];
    o.kind = 'kid';
    return o;
  };
  async function saveKid(k) { await TN.put(kidRecord(k)); }
  async function updateKid(id, fn) {
    const k = kidById(id);
    if (!k) return;
    const copy = JSON.parse(JSON.stringify(kidRecord(k)));
    fn(copy);
    await saveKid(copy);
  }

  /* ================= A heart between the two of you ================= */
  // Tap your co-parent's circle: a heart lands on their corner. It waits for them, appears
  // when they next open TwoNest, stays for that visit, and flies off and pops on the visit after.
  // One heart at a time per person. It's an encrypted record like everything else.
  let visit = uid();                 // a new "visit" each time the app is unlocked
  const newVisit = () => { visit = uid(); arrived.clear(); split = 0.5; };
  const arrived = new Set();         // hearts whose arrival has played this visit
  let heartBusy = false;
  const HEART_PATH = 'M12 21s-8-5.2-8-11a4.5 4.5 0 0 1 8-2.8A4.5 4.5 0 0 1 20 10c0 5.8-8 11-8 11z';
  const heartSvg = (c) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${HEART_PATH}" fill="${c}"/></svg>`;
  const memberById = (id) => S.members.find((m) => m.id === id);
  const heartFor = (to) => S.hearts.find((h) => h.to === to);
  const heartColor = (h) => memberColor(memberById(h.from));
  function heartBadgeFor() {
    const h = heartFor(me());
    if (!h || !h.seenAt || h.seenVisit !== visit) return '';
    return `<span class="hbadge" role="img" aria-label="A heart from ${esc((memberById(h.from) || {}).name || 'your co-parent')}">${heartSvg(heartColor(h))}</span>`;
  }
  let fxLayer = null;
  function fx(html, ms) {
    if (!fxLayer) { fxLayer = document.createElement('div'); fxLayer.className = 'fx'; document.body.appendChild(fxLayer); }
    const wrap = document.createElement('div');
    wrap.innerHTML = html;
    fxLayer.appendChild(wrap);
    setTimeout(() => wrap.remove(), ms);
    return wrap;
  }
  function bits(n, dist, delay, colors) {
    return Array.from({ length: n }, (_, i) => {
      const a = (i / n) * Math.PI * 2 + 0.3, d = dist * (0.7 + ((i * 37) % 10) / 22), sz = 12 + (i % 3) * 5;
      return `<svg class="fx-bit" viewBox="0 0 24 24" style="width:${sz}px;height:${sz}px;--dx:${Math.round(Math.cos(a) * d)}px;--dy:${Math.round(Math.sin(a) * d)}px;--r:${(i % 2 ? 1 : -1) * (20 + i * 9)}deg;animation-delay:${(delay + (i % 3) * 0.04).toFixed(2)}s"><path d="${HEART_PATH}" fill="${colors[i % colors.length]}"/></svg>`;
    }).join('');
  }
  const circleGeo = (memberId) => {
    const pav = $(`#home .pnode[data-member="${memberId}"] .pav`);
    if (!pav) return null;
    const r = pav.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2, rad = r.width / 2;
    return { pav, cx, cy, kx: cx + rad * 0.72, ky: cy - rad * 0.72, left: cx < innerWidth / 2 };
  };

  async function sendHeart(toId) {
    const to = memberById(toId);
    const g = circleGeo(toId);
    if (!to || !g || heartBusy) return;
    const mine = memberColor(S.me), theirs = memberColor(to);
    const waiting = heartFor(toId);
    g.pav.classList.remove('ht-squish'); void g.pav.offsetWidth; g.pav.classList.add('ht-squish');
    if (waiting) {
      // One heart at a time: it stays theirs until it has flown away.
      fx(`<div class="fx-at" style="left:${g.cx}px;top:${g.cy}px">${bits(6, 40, 0, [mine, theirs])}</div>`, 1200);
      buzz(10);
      toast(waiting.seenAt ? `${to.name} has your heart right now` : `Your heart is still on its way to ${to.name}`);
      return;
    }
    heartBusy = true;
    buzz([12, 50, 18]);
    const colors = [mine, theirs, '#3FD0C6', '#C9AEF6', '#E07A9A'];
    fx(`<div class="fx-at" style="left:${g.cx}px;top:${g.cy}px">${bits(12, 70, 0.05, colors)}</div>
        <div class="fx-at" style="left:${g.kx}px;top:${g.ky}px"><span class="hbadge ht-land" style="--fx:${Math.round(g.cx - g.kx)}px;--fy:${Math.round(g.cy - g.ky)}px">${heartSvg(mine)}</span></div>`, 4200);
    setTimeout(() => {
      const b = fxLayer && fxLayer.querySelector('.ht-land');
      if (b) b.classList.add('ht-out');
    }, 3600);
    try {
      await TN.put({ id: 'hrt-' + toId, kind: 'heart', from: me(), to: toId, sentAt: Date.now(), seenAt: null, seenVisit: null });
      setTimeout(() => toast(`Heart sent. ${to.name} will see it next time they open TwoNest.`), 1000);
    } catch (e) { toast(errText(e)); }
    setTimeout(() => { heartBusy = false; }, 1200);
  }

  // Runs whenever the family screen is drawn: play a heart's arrival or its goodbye.
  function checkHearts() {
    if (current !== 'home' || document.visibilityState !== 'visible' || !TN.isUnlocked() || split === 0) return;
    const h = heartFor(me());
    if (!h) return;
    const g = circleGeo(me());
    if (!g) return;
    const c = heartColor(h), from = memberById(h.from);
    const key = h.id + ':' + h.sentAt;
    if (!h.seenAt) {
      if (arrived.has(key)) return;
      arrived.add(key);
      buzz([10, 60, 10, 60, 20]);
      fx(`<div class="fx-at" style="left:${g.kx}px;top:${g.ky}px;--hc:${c}"><span class="fx-ring"></span>${bits(8, 46, 0.7, [c, memberColor(S.me), '#C9AEF6', '#3FD0C6'])}<span class="hbadge ht-drop">${heartSvg(c)}</span></div>
          <div class="fx-tag" style="left:${g.kx}px;top:${g.ky - 40}px">from ${esc((from && from.name) || 'your co-parent')}</div>`, 4300);
      setTimeout(() => {
        TN.put({ ...strip(h), seenAt: Date.now(), seenVisit: visit }).catch(() => {});
      }, 1250);
      return;
    }
    if (h.seenVisit !== visit && !arrived.has('bye:' + key)) {
      // A later visit: the heart takes off and pops.
      arrived.add('bye:' + key);
      const dir = g.left ? 1 : -1;
      const ex = g.kx + dir * 120, ey = g.ky - 84;
      fx(`<div class="fx-at" style="left:${g.kx}px;top:${g.ky}px;--dir:${dir}"><span class="hbadge ht-fly">${heartSvg(c)}</span></div>
          <div class="fx-at" style="left:${ex}px;top:${ey}px">${bits(14, 60, 1.68, [c, memberColor(S.me), '#C9AEF6', '#3FD0C6', '#E07A9A'])}</div>`, 3000);
      setTimeout(() => buzz(15), 1680);
      TN.remove(h.id).catch(() => {});
    }
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') setTimeout(checkHearts, 400); });

  /* ================= Family (landing) ================= */
  // Four tiles about the kids, in a 2x2 grid: birthdays, sizes, growing, wishes.
  function kidTiles() {
    const kids = S.kids;
    const full = split === 0, MAX = full ? 4 : 3;
    const rowsHtml = (rows, empty) => {
      if (!rows.length) return `<span class="tempty">${esc(empty)}</span>`;
      const shown = rows.slice(0, MAX).map((r) => `<span class="trow"><i style="background:${r.c}"></i><b>${esc(r.name)}</b><em class="${r.flag ? 'flag' : ''}">${esc(r.val)}</em></span>`).join('');
      return shown + (rows.length > MAX ? `<span class="tmore">and ${rows.length - MAX} more</span>` : '');
    };
    const tile = (cls, attrs, icon, title, rows, empty) =>
      `<button type="button" class="ktile ${cls}" ${attrs}><span class="thead">${icon}<span>${esc(title)}</span></span>${rowsHtml(rows, empty)}</button>`;
    // no kids yet: the same cards, quiet (kids are added in Settings, Edit family)
    if (!kids.length) {
      const blank = (cls, icon, title) => tile(cls, '', icon, title, [], 'Nothing yet');
      const CAL0 = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/></svg>';
      return blank('lav', CAL0, 'Birthdays') + blank('tq', ICON.size, 'Sizes') + blank('tq', ICON.height, 'Growing') + blank('lav', GIFT, 'Wishes')
        + (full ? blank('tq', ICON.profile, 'Loves') + blank('lav', ICON.size, 'Good to know') + blank('lav', CAL0, 'Coming up') + blank('tq', ICON.profile, 'Favorite colors') : '');
    }
    // Birthdays: soonest first
    const bdays = kids.map((k) => ({ k, nb: nextBirthday(k) })).filter((x) => x.nb).sort((a, b) => a.nb.days - b.nb.days)
      .map(({ k, nb }) => ({ c: kidColor(k), name: k.name, val: nb.days === 0 ? 'today!' : nb.days === 1 ? 'tomorrow' : `${nb.days} days` }));
    // Sizes: shoes if saved, otherwise their first size
    let sizeKid = kids[0];
    const sizes = [];
    for (const k of kids) {
      const z = k.sizes.find((x) => /shoe/i.test(x.label)) || k.sizes[0];
      if (!z) continue;
      const stale = Date.now() - (z.at || 0) > STALE;
      if (stale && sizeKid === kids[0]) sizeKid = k;
      sizes.push({ c: kidColor(k), name: k.name, val: stale ? `${z.value} · check?` : `${/shoe/i.test(z.label) ? 'shoe ' : ''}${z.value}`, flag: stale });
    }
    if (!sizes.length) sizeKid = kids[0];
    // Growing: latest height mark
    const grow = [];
    let growKid = kids[0];
    for (const k of kids) {
      const marks = [...k.heights].sort((a, b) => a.at - b.at);
      if (!marks.length) continue;
      if (!grow.length) growKid = k;
      grow.push({ c: kidColor(k), name: k.name, val: fmtIn(marks[marks.length - 1].in) });
    }
    // Wishes still open
    const wishes = kids.map((k) => ({ k, n: S.items.filter((it) => it.kidId === k.id && it.status === 'open').length }))
      .filter((x) => x.n).map(({ k, n }) => ({ c: kidColor(k), name: k.name, val: `${n} open` }));
    const CAL = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/></svg>';
    return tile('lav', 'data-goto-soon', CAL, 'Birthdays', bdays, 'Add birthdays on each kid\'s page')
      + tile('tq', `data-kid-tab="${esc(sizeKid.id)}|sizes"`, ICON.size, 'Sizes', sizes, 'Add sizes so gifts fit')
      + tile('tq', `data-kid-tab="${esc(growKid.id)}|height"`, ICON.height, 'Growing', grow, 'Add a height mark')
      + tile('lav', 'data-goto="list"', GIFT, 'Wishes', wishes, 'Nothing open right now')
      + (full ? moreTiles(tile) : '');
  }
  // Tiles full screen: four more, for a 2x4 grid
  function moreTiles(tile) {
    const kids = S.kids, today = todayStr();
    const first = (pred) => (kids.find(pred) || kids[0]).id;
    const loves = kids.filter((k) => k.loves.length).map((k) => ({ c: kidColor(k), name: k.name, val: k.loves[0] + (k.loves.length > 1 ? ` +${k.loves.length - 1}` : '') }));
    const know = [];
    for (const k of kids) {
      const n = k.notes.find((x) => x.type === 'allergy') || k.notes[0];
      if (n) know.push({ c: kidColor(k), name: k.name, val: (n.type === 'allergy' ? 'allergy: ' : '') + n.text, flag: n.type === 'allergy' });
    }
    const dates = [];
    for (const k of kids) for (const d of k.dates) {
      const n = dayNum(d.date) - dayNum(today);
      if (n >= 0) dates.push({ n, c: kidColor(k), name: k.name, val: `${d.text} · ${n === 0 ? 'today' : n === 1 ? 'tomorrow' : n + ' days'}` });
    }
    dates.sort((a, b) => a.n - b.n);
    const colors = kids.filter((k) => okHex(k.favColor) || k.favColorName).map((k) => ({ c: okHex(k.favColor) || kidColor(k), name: k.name, val: k.favColorName || 'favorite' }));
    const CAL = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/></svg>';
    const NOTE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 8v5M12 16h.01M10.3 3.9L2.5 18a2 2 0 0 0 1.7 3h15.6a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/></svg>';
    const PAL = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a9 9 0 1 0 0 18c1.1 0 1.6-.8 1.6-1.6 0-.9-.7-1.4-.7-2.2 0-.9.7-1.6 1.6-1.6H17a4 4 0 0 0 4-4c0-4.7-4-8.6-9-8.6z"/><circle cx="7.5" cy="11" r="1"/><circle cx="10" cy="7" r="1"/><circle cx="15" cy="7.5" r="1"/></svg>';
    return tile('tq', `data-kid-tab="${esc(first((k) => k.loves.length))}|loves"`, ICON.profile, 'Loves', loves, 'What are they into?')
      + tile('lav', `data-kid-tab="${esc(first((k) => k.notes.length))}|notes"`, NOTE, 'Good to know', know, 'Allergies, things to skip')
      + tile('lav', 'data-goto-soon', CAL, 'Coming up', dates, 'School events, visits')
      + tile('tq', `data-kid-tab="${esc(first((k) => k.favColor))}|loves"`, PAL, 'Favorite colors', colors, 'Add their favorite colors');
  }
  function drawHome() {
    const others = S.members.filter((m) => m.id !== me());
    const members = [S.me, ...others].filter(Boolean);
    const pill = !TN.isOnline() ? '<span class="syncpill off">Offline</span>'
      : others.length ? '<span class="syncpill">Both homes in sync</span>' : '<span class="syncpill solo">Just you so far</span>';
    const date = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
    $('#home').innerHTML = `
      <header class="fhead"><div><span class="fdate">${esc(date)}</span><h1>Our family</h1></div>${pill}</header>
      ${treeHtml(false)}
      <section class="ktiles${split === 0 ? ' full' : ''}" aria-label="About the kids">${kidTiles()}</section>`;
    applySplit(split, false);
    requestAnimationFrame(() => { fitHome(); placeSplitbar(); drawTreeLines('#home'); checkHearts(); });
  }

  /* ---------- The grip on the left: chart full / half and half / tiles full ---------- */
  // 0 = tiles fill the screen, 0.5 = half and half, 1 = the family chart fills the screen.
  // Stiff on purpose: it ignores taps and small brushes, but a quick flick goes end to end.
  const SPLITS = [0, 0.5, 1];
  const SPLIT_TEXT = ['Kid tiles full screen', 'Half and half', 'Family chart full screen'];
  let split = 0.5;   // every time TwoNest opens, it starts half and half
  function applySplit(f, animate) {
    const home = $('#home');
    home.classList.toggle('snapping', !!animate);
    home.style.setProperty('--tg', f.toFixed(3));
    home.style.setProperty('--kg', (1 - f).toFixed(3));
    home.style.setProperty('--to', Math.min(1, f * 5).toFixed(3));
    home.style.setProperty('--ko', Math.min(1, (1 - f) * 5).toFixed(3));
    home.classList.toggle('tree-gone', f < 0.02);
    home.classList.toggle('tiles-gone', f > 0.98);
    const bar = $('#splitbar');
    bar.style.setProperty('--f', f.toFixed(3));
    const i = SPLITS.indexOf(f);
    if (i >= 0) { bar.setAttribute('aria-valuenow', String(i)); bar.setAttribute('aria-valuetext', SPLIT_TEXT[i]); }
  }
  function placeSplitbar() {
    const tree = $('#home .tree'), tiles = $('#home .ktiles'), bar = $('#splitbar');
    if (!tree || !tiles) { bar.hidden = true; return; }
    bar.hidden = false;
    const host = $('#v-home').getBoundingClientRect();
    const top = tree.getBoundingClientRect().top, bottom = Math.max(tree.getBoundingClientRect().bottom, tiles.getBoundingClientRect().bottom);
    if (!bottom) return;
    // The grip travels only the middle half: from a quarter of the way down to three quarters.
    const h = Math.max(150, (bottom - top) / 2);
    bar.style.top = (top - host.top + (bottom - top - h) / 2) + 'px';
    bar.style.height = h + 'px';
  }
  function followLayout(ms) {
    const end = performance.now() + ms;
    const step = () => { fitHome(); drawTreeLines('#home'); if (performance.now() < end) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  }
  function snapTo(f) {
    const was = split;
    split = f;
    applySplit(f, true);
    followLayout(420);
    setTimeout(() => {
      $('#home').classList.remove('snapping');
      if ((was === 0) !== (f === 0)) drawHome();   // more rows per tile when the tiles fill the screen
      else { fitHome(); drawTreeLines('#home'); checkHearts(); }
    }, 400);
    if (f !== was) buzz(14);
  }
  // How it feels, the way Apple Maps / Google Maps style sheets do it: fixed stops (detents),
  // rubber-band resistance between them, and a spring snap with a buzz once you pull past a
  // breaking point. Let go before that and it springs back. The middle is home: like Google Maps'
  // half-open sheet, one gesture from either end always stops there, however long or fast.
  // To go on to the other end, lift your finger and pull again from the middle.
  (() => {
    const bar = $('#splitbar');
    const SLOP = 10;              // ignore the first few pixels: a tap or a brush does nothing
    const BREAK = 84;             // finger travel past the slop needed to break free to the next stop
    const band = (x, d) => (1 - 1 / ((x * 0.55) / d + 1)) * d;   // iOS rubber-band curve
    let drag = null;
    const stepFrom = (f, dir) => { const i = SPLITS.indexOf(f) + dir; return i >= 0 && i < SPLITS.length ? SPLITS[i] : null; };
    bar.addEventListener('pointerdown', (e) => {
      drag = { y0: e.clientY, on: false, last: [[e.timeStamp, e.clientY]], track: bar.getBoundingClientRect().height - 64 };
      try { bar.setPointerCapture(e.pointerId); } catch (x) {}
    });
    bar.addEventListener('pointermove', (e) => {
      if (!drag) return;
      drag.last.push([e.timeStamp, e.clientY]);
      if (drag.last.length > 5) drag.last.shift();
      let dy = e.clientY - drag.y0;
      if (!drag.on) { if (Math.abs(dy) < SLOP) return; drag.on = true; drag.y0 += Math.sign(dy) * SLOP; dy = e.clientY - drag.y0; bar.classList.add('dragging'); }
      const dir = Math.sign(dy), next = stepFrom(split, dir);
      if (drag.home) {
        // Landed on the middle during this gesture: it holds, with only a little give either way
        applySplit(split + dir * band(Math.abs(dy), 300) / Math.max(200, drag.track) * 0.12, false);
      } else if (next === null) {
        // At an end: a little give, then it stops
        applySplit(split + dir * band(Math.abs(dy), 300) / Math.max(200, drag.track) * 0.15, false);
      } else if (Math.abs(dy) >= BREAK) {
        // Broke free: spring into the next stop, and start over from there
        drag.y0 = e.clientY;
        snapTo(next);
        if (next === 0.5) { drag.home = true; buzz([12, 60, 12]); }   // home: a double tap you can feel
        return;
      } else {
        // Heavy pull toward the next stop: moves less the farther you go
        const pull = band(Math.abs(dy), BREAK * 1.6) / (BREAK * 1.6);   // 0..~0.4
        applySplit(split + (next - split) * pull * 0.5, false);
      }
      fitHome(); drawTreeLines('#home');
    });
    const end = () => {
      if (!drag) return;
      const d = drag; drag = null;
      bar.classList.remove('dragging');
      if (!d.on) return;
      const [t1, y1] = d.last[0], [t2, y2] = d.last[d.last.length - 1];
      const v = t2 > t1 ? (y2 - y1) / (t2 - t1) : 0;          // px per ms
      const thrown = (v * 0.998) / (1 - 0.998);                // where a flick would coast to (Apple's projection)
      const next = !d.home && Math.abs(thrown) > 520 ? stepFrom(split, Math.sign(thrown)) : null;
      snapTo(next === null ? split : next);                     // otherwise spring back
    };
    bar.addEventListener('pointerup', end);
    bar.addEventListener('pointercancel', end);
    bar.addEventListener('keydown', (e) => {
      const i = SPLITS.indexOf(split);
      if (e.key === 'ArrowUp' && i > 0) { e.preventDefault(); snapTo(SPLITS[i - 1]); }
      if (e.key === 'ArrowDown' && i < 2) { e.preventDefault(); snapTo(SPLITS[i + 1]); }
    });
  })();
  // The family chart. edit=true is the Edit family tree screen: everyone is tappable to edit.
  function treeHtml(edit) {
    const others = S.members.filter((m) => m.id !== me());
    const members = [S.me, ...others].filter(Boolean);
    const node = (m) => {
      const mine = m.id === me();
      const tag = mine && !edit ? 'div' : 'button';
      const attrs = edit ? ` type="button" data-edit-member="${esc(m.id)}" aria-label="${mine ? 'Edit your details' : esc(m.name)}"`
        : mine ? '' : ` type="button" data-heart="${esc(m.id)}" aria-label="Send ${esc(m.name)} a heart"`;
      return `<${tag} class="pnode${mine && !edit ? '' : ' tap'}" data-member="${esc(m.id)}"${attrs}><span class="pavwrap"><span class="pav" style="background:${memberColor(m)}">${esc((m.name || '?').charAt(0).toUpperCase())}</span>${mine && !edit ? heartBadgeFor() : ''}</span>
      <b>${esc(m.label)}'s home</b><small>${esc(m.name)}${mine ? ' · you' : ''}</small></${tag}>`;
    };
    const kidNode = (k) => {
      const a = ageOf(k), love = k.loves[0];
      const solo = k.parent !== 'both' && members.some((m) => m.id === k.parent);
      return `<button type="button" class="knode" ${edit ? 'data-edit-kid' : 'data-kid'}="${esc(k.id)}" data-parent="${esc(solo ? k.parent : 'both')}">${kidAvatar(k, 'kav')}
        <b>${esc(k.name)}${a != null ? ', ' + a : ''}</b><small>${edit ? esc(whoseText(k)) : love ? 'into ' + esc(love) : 'tap to fill in'}</small></button>`;
    };
    const other = others[0];
    const adds = edit ? `<div class="treeadd">
        <button type="button" class="addbud" data-add-kid="${esc(me())}">+ Yours</button>
        <button type="button" class="addbud" data-add-kid="both">+ Together</button>
        ${other ? `<button type="button" class="addbud" data-add-kid="${esc(other.id)}">+ ${esc(other.name)}'s</button>` : ''}
      </div>` : '';
    return `<section class="tree${edit ? ' editing' : ' world'}" aria-label="Family">
        <svg class="tree-lines" aria-hidden="true"></svg>
        <div class="gen parents">${members.map(node).join('')}${others.length ? '' : `<button type="button" class="pnode bud" data-invite><span class="pav">+</span><b>Invite</b><small>your co-parent</small></button>`}</div>
        <span class="tree-heart" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 21s-8-5.2-8-11a4.5 4.5 0 0 1 8-2.8A4.5 4.5 0 0 1 20 10c0 5.8-8 11-8 11z"/></svg></span>
        <div class="gen kidsrow ${S.kids.length > 3 ? 'many' : ''}">${kidOrder(members).map(kidNode).join('') || (edit ? '<p class="quiet">Add your kids with the buttons below.</p>' : '')}</div>
      </section>${adds}`;
  }
  const whoseText = (k) => {
    if (k.parent === 'both' || !k.parent) return 'Ours';
    if (k.parent === me()) return 'Yours';
    const m = memberById(k.parent);
    return m ? `${m.name}'s` : 'Ours';
  };
  // Your own other kids sit on your side, shared kids in the middle, your co-parent's on their side.
  function kidOrder(members) {
    const pos = (k) => {
      const i = members.findIndex((m) => m.id === k.parent);
      if (k.parent === 'both' || i < 0) return 1;
      return i === 0 ? 0 : 2;
    };
    return S.kids.map((k, i) => [k, i]).sort((a, b) => pos(a[0]) - pos(b[0]) || a[1] - b[1]).map((x) => x[0]);
  }
  // Half the screen for the family chart, half for up to four cards: shrink the circles on
  // short screens, and drop cards from the end if they don't fit.
  let worldBoxH = 0;
  function fitHome() {
    const tree = $('#home .tree');
    if (!tree) return;
    const r = tree.getBoundingClientRect();
    tree.classList.toggle('compact', r.height < 330);
    if (!tree.classList.contains('world') || current !== 'home') return;
    if (!gliding) setWorldDay();
    // the world shows from the top of the screen, behind the title, down to where the cards begin
    const host = $('#v-home').getBoundingClientRect();
    worldBoxH = Math.max(0, r.bottom - host.top + 18);
    const w = worldEl();
    if (!gliding) { w.style.transform = worldFrame(worldBoxH); w.style.opacity = $('#home').style.getPropertyValue('--to') || '1'; }
    placeWorldNodes(tree, r, { left: host.left, top: host.top, width: host.width, height: worldBoxH });
  }
  // The houses are the parents: each label sits under its home's fence, and the house above it is the
  // button (send a heart). A kid with one parent stands in front of that home; shared kids by the swings.
  function placeWorldNodes(tree, r, box) {
    const fam = familyWorld();
    if (!fam || !r.width || !box.height) return;
    const mm = hwMap(box.width, box.height), dx = box.left - r.left, dy = box.top - r.top;
    const m = { s: mm.s, at: (x, y) => { const [a, b] = mm.at(x, y); return [a + dx, b + dy]; } };
    const n = fam.homes.length;
    const xs = n === 1 ? [132] : n === 2 ? [14, 250] : fam.homes.map((_, i) => 14 + i * (236 / (n - 1)));
    const put = (el, x, y) => { const [a, b] = m.at(x, y); el.style.left = a.toFixed(1) + 'px'; el.style.top = b.toFixed(1) + 'px'; };
    for (const el of $$('.parents .pnode', tree)) {
      if (el.classList.contains('bud')) { put(el, 330, 470); continue; }
      const i = fam.homes.findIndex((h) => h.id === el.dataset.member);
      if (i < 0) continue;
      put(el, xs[i] + 63, 452);
      el.style.setProperty('--hw', (130 * m.s).toFixed(0) + 'px');
      el.style.setProperty('--hh', (130 * m.s).toFixed(0) + 'px');
    }
    const groups = new Map();
    for (const el of $$('.kidsrow .knode', tree)) {
      const i = fam.homes.findIndex((h) => h.id === el.dataset.parent);
      const key = i < 0 ? 'mid' : i;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(el);
    }
    const gap = Math.min(84, r.width / 4.6);
    for (const [key, els] of groups) {
      const [cx, cy] = key === 'mid' ? [n === 1 ? 300 : 196, 520] : [xs[key] + 63, 508];
      const [a, b] = m.at(cx, cy);
      els.forEach((el, j) => { el.style.left = (a + (j - (els.length - 1) / 2) * gap).toFixed(1) + 'px'; el.style.top = b.toFixed(1) + 'px'; });
    }
  }
  function drawTreeLines(root) {
    const tree = $((root || '#home') + ' .tree');
    if (!tree || tree.offsetParent === null) return;
    if (tree.classList.contains('world')) return;
    const box = tree.getBoundingClientRect();
    if (!box.width) return;
    const pts = (sel) => $$(sel, tree).map((el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2 - box.left, top: r.top - box.top, bottom: r.bottom - box.top }; });
    const ps = pts('.parents .pnode:not(.bud) .pav'), heart = $('.tree-heart', tree).getBoundingClientRect();
    const hx = heart.left + heart.width / 2 - box.left, hy = heart.top + heart.height / 2 - box.top;
    const d = [];
    const pLabelBottom = Math.max(...$$('.parents .pnode', tree).map((el) => el.getBoundingClientRect().bottom - box.top)) + 4;
    for (const p of ps) d.push(`M${p.x} ${pLabelBottom} C${p.x} ${hy} ${hx} ${pLabelBottom} ${hx} ${hy}`);
    const solo = [];
    for (const kn of $$('.kidsrow .knode', tree)) {
      const r = $('.kav', kn).getBoundingClientRect(), kx = r.left + r.width / 2 - box.left, ktop = r.top - box.top;
      const par = kn.dataset.parent;
      const pn = par !== 'both' && $$('.parents .pnode', tree).find((el) => el.dataset.member === par);
      if (pn) {
        const pr = $('.pav', pn).getBoundingClientRect(), px = pr.left + pr.width / 2 - box.left, mid = (pLabelBottom + ktop) / 2;
        solo.push(`M${px} ${pLabelBottom} C${px} ${mid} ${kx} ${mid} ${kx} ${ktop}`);
      } else d.push(`M${hx} ${hy} C${hx} ${ktop} ${kx} ${hy} ${kx} ${ktop}`);
    }
    const svg = $('.tree-lines', tree);
    svg.setAttribute('viewBox', `0 0 ${box.width} ${box.height}`);
    svg.innerHTML = `<path d="${d.join(' ')}"/>` + (solo.length ? `<path class="solo" d="${solo.join(' ')}"/>` : '');
  }
  addEventListener('resize', () => { layoutStage(); if (current === 'home') { fitHome(); placeSplitbar(); drawTreeLines('#home'); } if (current === 'tree') drawTreeLines('#treeedit'); });


  /* ================= Your home: style your own house ================= */
  let hsDraft = null, hsTab = 'house', hsToken = 0;
  function openHomeStyle() {
    hsDraft = homeStyle(S.me && S.me.home); hsTab = 'house';
    history.pushState({ v: 'homestyle' }, '');
    render('homestyle', 'fwd');
  }
  function drawHomeStyle() {
    if (!hsDraft) hsDraft = homeStyle(S.me && S.me.home);
    const other = S.members.find((m) => m.id !== me());
    $('#hs-sub').textContent = other ? `${other.name} sees it too, and you see theirs.` : 'Your co-parent will see it too.';
    const TABS = [['house', 'House'], ['yard', 'Yard'], ['extras', 'Extras'], ['season', 'Seasons']];
    $('#hs-tabs').innerHTML = TABS.map(([k, l]) => `<button type="button" role="tab" data-hs-tab="${k}" aria-selected="${hsTab === k}">${l}</button>`).join('');
    const d = hsDraft;
    const chip = (label, on, attr, color) => `<button type="button" class="hs-chip" ${attr} aria-pressed="${on}">${color !== undefined ? `<i style="${color ? `background:${color}` : 'background:transparent;border-style:dashed'}"></i>` : ''}${esc(label)}</button>`;
    const set = (k, v) => `data-hs-set="${k}" data-hs-val="${esc(v)}"`;
    const group = (title, chips) => `<div class="hs-group"><b>${esc(title)}</b><div>${chips.join('')}</div></div>`;
    const G = {
      house: [group('Walls', HOME_WALLS.map(([k, l, c]) => chip(l, d.walls === k, set('walls', k), c))),
        group('Roof', HOME_ROOFS.map(([l, c]) => chip(l, d.roof === c, set('roof', c), c))),
        group('Shutters', HOME_SHUTTERS.map(([l, c]) => chip(l, d.shutters === c, set('shutters', c), c)))],
      yard: [group('Flowers', HOME_FLOWERS.map(([l, c]) => chip(l, d.flowers === c, set('flowers', c), c === 'mixed' ? 'conic-gradient(#F7A8C4 0 33%,#FFE08A 0 66%,#C8B6FF 0)' : c))),
        group('Fence', HOME_FENCES.map(([k, l]) => chip(l, d.fence === k, set('fence', k)))),
        group('By the gate', [chip('Mailbox', d.mailbox, 'data-hs-flip="mailbox"')])],
      extras: [group('Pets', HOME_EXTRAS.slice(0, 2).map(([k, l]) => chip(l, d[k], `data-hs-flip="${k}"`))),
        group('Touches', HOME_EXTRAS.slice(2).map(([k, l]) => chip(l, d[k], `data-hs-flip="${k}"`)))],
      season: [group('Decorations', HOME_SEASONS.map(([k, l]) => chip(l, d.season === k, set('season', k))))]
    };
    $('#hs-opts').innerHTML = G[hsTab].join('');
    paintHomePreview();
  }
  // The preview: your house alone, drawn into a canvas the same way the world draws it.
  function paintHomePreview() {
    const cv = $('#hs-canvas');
    if (!cv || TEST_DOM) return;
    const token = ++hsToken, X = 120;
    const h = { color: S.me ? memberColor(S.me) : TURQ, home: hsDraft };
    const art = homeArt(h, X, true, 0), st = art.st, season = homeSeason(st.season);
    const snowy = season === 'winter' || season === 'holidays';
    const sky = snowy ? ['#A9C8E2', '#E9F1F8'] : season === 'fall' ? ['#F2C79A', '#FBE7CF'] : ['#8FD3EE', '#E6F6FB'];
    const gr = snowy ? ['#F4F8FC', '#E6EEF6'] : season === 'fall' ? ['#DCE3AE', '#C9D79A'] : ['#CDEBC8', '#B7DFB0'];
    const defs = `<linearGradient id="hsSky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${sky[0]}"/><stop offset="1" stop-color="${sky[1]}"/></linearGradient>
      <radialGradient id="gGlow"><stop offset="0" stop-color="#FFE7A3" stop-opacity=".95"/><stop offset="1" stop-color="#FFE7A3" stop-opacity="0"/></radialGradient>`;
    let flowers = art.bushes.map((bx, k) => `<circle cx="${bx + 3}" cy="447" r="2.2" fill="${homeFlower(st, k)}"/><circle cx="${bx - 3}" cy="453" r="2" fill="${homeFlower(st, k + 1)}"/>`).join('');
    for (let k = 0; k < 6; k++) {
      const fx = X - 10 + 12 + k * 22 + (k >= 2 ? 8 : 0);
      if (Math.abs(fx - art.gate) < 10) continue;
      flowers += `<path d="M${fx} 484q1.5 -6 0 -12" stroke="#5E9F5A" stroke-width="1.8" fill="none"/><circle cx="${fx}" cy="470" r="4.6" fill="${homeFlower(st, k)}"/><circle cx="${fx}" cy="470" r="1.7" fill="#FFF6CF"/>`;
    }
    const svg = `<rect x="-400" y="0" width="1200" height="1000" fill="url(#hsSky)"/>${snowy ? '' : `<circle cx="${X + 176}" cy="326" r="14" fill="#FFD166"/>`}
      <path d="M-400 404L0 404C80 372 150 380 200 396C260 414 320 384 390 392L790 392L790 1000L-400 1000Z" fill="${gr[0]}"/>
      <path d="M-400 440L0 440C90 420 190 432 260 446C320 456 360 440 390 444L790 444L790 1000L-400 1000Z" fill="${gr[1]}"/>
      ${art.lawn}${art.house}${art.front}${flowers}
      <circle cx="${X + 63}" cy="356" r="25" fill="url(#gGlow)"/><circle cx="${X + 63}" cy="356" r="9.75" fill="#FFE49A" stroke="#fff" stroke-width="3"/>`;
    const box = [X - 64, 300, 270, 214];
    const w = cv.clientWidth || 340, k = (w / box[2]) * Math.min(3, window.devicePixelRatio || 1);
    const next = document.createElement('canvas');
    paint(next, { box, svg }, defs, k).then(() => {
      if (token !== hsToken) return;
      cv.width = next.width; cv.height = next.height;
      cv.getContext('2d').drawImage(next, 0, 0);
    });
  }
  $('#tree-home').addEventListener('click', () => openHomeStyle());
  $('#hs-tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-hs-tab]');
    if (b) { hsTab = b.dataset.hsTab; drawHomeStyle(); }
  });
  $('#hs-opts').addEventListener('click', (e) => {
    const s = e.target.closest('[data-hs-set]'), f = e.target.closest('[data-hs-flip]');
    if (s) hsDraft = homeStyle({ ...hsDraft, [s.dataset.hsSet]: s.dataset.hsVal });
    else if (f) hsDraft = homeStyle({ ...hsDraft, [f.dataset.hsFlip]: !hsDraft[f.dataset.hsFlip] });
    else return;
    buzz(8);
    const sc = $('#v-homestyle .scroller'), top = sc.scrollTop;
    drawHomeStyle();
    sc.scrollTop = top;
  });
  $('#hs-save').addEventListener('click', async () => {
    if (!S.me) { toast("Couldn't save right now. Try again in a moment."); return; }
    const { _at, ...rec } = S.me;
    await TN.put({ ...rec, id: me(), kind: 'member', home: homeStyle(hsDraft) });
    hsDraft = null;
    toast('Your home is saved');
    history.back();
  });

  /* ================= Edit family tree ================= */
  function openTreeEdit() {
    history.pushState({ v: 'tree' }, '');
    render('tree', 'fwd');
  }
  function drawTreeEdit() {
    $('#treeedit').innerHTML = treeHtml(true);
    requestAnimationFrame(() => drawTreeLines('#treeedit'));
  }
  function openMemberForm(id) {
    const m = memberById(id);
    if (!m) return;
    if (id !== me()) {
      openForm({ title: m.name, fields: [], save: 'OK', onSubmit: () => 'Only ' + m.name + ' can change their own details, from their phone.' });
      $('#form-body').innerHTML = `<p class="lead">${esc(m.name)} is ${esc(m.label)} here. Only ${esc(m.name)} can change their own name, from their phone.</p>`;
      return;
    }
    const custom = LABELS.includes(m.label) ? '' : m.label;
    openForm({
      title: 'You',
      fields: [
        { id: 'name', label: 'Your first name', type: 'text', value: m.name, max: 30 },
        { id: 'label', label: 'What the kids call you', type: 'chips', value: custom ? 'other' : m.label, options: LABELS.map((l) => [l, l]).concat([['other', 'Something else']]) },
        { id: 'other', label: 'Something else', type: 'text', value: custom, max: 20, placeholder: 'e.g. Daddy, Ma' }
      ],
      onSubmit: async (v) => {
        const label = v.label === 'other' ? v.other : v.label;
        if (!v.name) { toast('Add your first name'); return false; }
        if (!label) { toast('Pick what the kids call you'); return false; }
        await saveMe(v.name, label);
      }
    });
  }
  const whoseOpts = () => {
    const other = S.members.find((m) => m.id !== me());
    return [['both', 'Ours'], [me(), 'Just mine']].concat(other ? [[other.id, `Just ${other.name}'s`]] : []);
  };
  function openKidEditForm(id) {
    const k = kidById(id);
    if (!k) return;
    openForm({
      title: k.name,
      fields: [
        { id: 'name', label: 'Name', type: 'text', value: k.name, max: 30 },
        { id: 'birthday', label: 'Birthday', type: 'date', value: k.birthday || '' },
        { id: 'parent', label: 'Whose child?', type: 'chips', value: k.parent || 'both', options: whoseOpts() },
        { id: 'color', label: 'Their color', type: 'swatches', value: kidColor(k), options: KID_COLORS.map((h, i) => [h, KID_COLOR_NAMES[i], h]) }
      ],
      onSubmit: async (v) => {
        if (!v.name) { toast('Add their name'); return false; }
        if (v.birthday && v.birthday > todayStr()) { toast("That birthday hasn't happened yet"); return false; }
        await updateKid(id, (c) => { c.name = v.name; c.birthday = v.birthday || null; c.parent = v.parent || 'both'; c.color = okHex(v.color) || c.color; });
      },
      deleteLabel: `Remove ${k.name} from the family`,
      onDelete: async () => {
        if (!confirm(`Remove ${k.name}? Their page, sizes and notes go too. Their wishes stay on the list.`)) return;
        await TN.remove(k.id);
        if (S.photos[k.id]) await TN.remove('ph-' + k.id);
        for (const it of S.items) if (it.kidId === k.id) await TN.put({ ...strip(it), kidId: null });
      }
    });
  }
  function openAddKidForm(parent) {
    const other = S.members.find((m) => m.id !== me());
    const who = parent === 'both' ? 'together' : parent === me() ? 'of yours' : `of ${other ? other.name + "'s" : 'theirs'}`;
    openForm({
      title: `Add a child ${who}`,
      fields: [
        { id: 'name', label: 'Name', type: 'text', value: '', max: 30 },
        { id: 'birthday', label: 'Birthday (optional)', type: 'date', value: '' }
      ],
      save: 'Add',
      onSubmit: async (v) => {
        if (!v.name) { toast('Add their name'); return false; }
        if (v.birthday && v.birthday > todayStr()) { toast("That birthday hasn't happened yet"); return false; }
        await saveKid(normKid({ id: 'kd' + uid(), name: v.name, parent, birthday: v.birthday || null, created: Date.now() }));
        return `${v.name} added`;
      }
    });
  }
  $('#treeedit').addEventListener('click', (e) => {
    const t = e.target;
    let el;
    if ((el = t.closest('[data-edit-member]'))) return openMemberForm(el.dataset.editMember);
    if ((el = t.closest('[data-edit-kid]'))) return openKidEditForm(el.dataset.editKid);
    if ((el = t.closest('[data-add-kid]'))) return openAddKidForm(el.dataset.addKid);
    if (t.closest('[data-invite]')) go('invite');
  });
  $('#home').addEventListener('click', async (e) => {
    const t = e.target;
    const ok = t.closest('[data-size-ok]');
    if (ok) {
      const [kid, sz] = ok.dataset.sizeOk.split('|');
      await updateKid(kid, (k) => { const z = k.sizes.find((x) => x.id === sz); if (z) { z.at = Date.now(); z.by = me(); } });
      toast('Thanks! Marked as current');
      return;
    }
    const ed = t.closest('[data-size-edit]');
    if (ed) { const [kid, sz] = ed.dataset.sizeEdit.split('|'); openSizeForm(kid, sz); return; }
    if (t.closest('[data-goto]')) { showList(); return; }
    if (t.closest('[data-goto-soon]')) { selectTab('soon'); return; }
    const kt = t.closest('[data-kid-tab]');
    if (kt) { const [kid, tab] = kt.dataset.kidTab.split('|'); openKid(kid, tab); return; }
    if (t.closest('[data-invite]')) { go('invite'); return; }
    const ht = t.closest('[data-heart]');
    if (ht) { sendHeart(ht.dataset.heart); return; }
    const kid = t.closest('[data-kid]');
    if (kid) openKid(kid.dataset.kid);
  });

  /* ================= One child ================= */
  let kidId = null, ktab = 'sizes';
  function openKid(id, tab) {
    kidId = id;
    ktab = tab || 'sizes';
    history.pushState({ v: 'kid', kid: id }, '');
    render('kid', 'fwd');
  }
  function drawKid() {
    const k = kidById(kidId);
    if (!k) { history.back(); return; }
    const c = kidColor(k);
    const v = $('#v-kid');
    v.style.setProperty('--kid', c);
    const dark = matchMedia('(prefers-color-scheme: dark)').matches;
    v.style.setProperty('--kid-soft', dark ? shade(c, 0.72) : tint(c, 0.88));
    v.style.setProperty('--kid-mid', dark ? shade(c, 0.2) : tint(c, 0.55));
    v.style.setProperty('--kid-deep', dark ? tint(c, 0.45) : shade(c, 0.25));
    const ph = okPhoto(S.photos[k.id]);
    $('#k-photo').innerHTML = ph ? `<img src="${ph}" alt="">` : `<span>Add photo</span>`;
    $('#k-name').textContent = k.name;
    const a = ageOf(k), nb = nextBirthday(k);
    $('#k-age').textContent = [a != null ? String(a) : '', nb ? (nb.days === 0 ? 'birthday today!' : `turns ${nb.turns} in ${plural(nb.days, 'day', 'days')}`) : 'add a birthday'].filter(Boolean).join(' · ');
    $('#k-school').textContent = k.school || '';
    $$('#k-tabs [data-ktab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.ktab === ktab)));
    if (ktab === 'height') ktab = 'sizes';
    $('#k-body').classList.toggle('bodymode', ktab === 'sizes' || ktab === 'loves');
    const body = { sizes: kidSizes, loves: kidLoves, notes: kidNotes, wishes: kidWishes }[ktab](k);
    $('#k-body').innerHTML = body;
  }
  // Sizes: the child's body, with each size by the part it fits, and a door-frame ruler for height.
  const BODY_PARTS = [
    { id: 'hat', noun: 'hat', label: 'Hat', save: 'Hat', names: ['hat', 'cap'], choices: ['XS', 'S', 'M', 'L', '48 cm', '50 cm', '52 cm', '54 cm'], x: 182, y: 4, line: 'M158 40 L182 26' },
    { id: 'shirt', noun: 'shirt', label: 'Shirt', save: 'Shirts', names: ['shirt', 'shirts', 'top', 'tops', 'clothes', 'clothing'], choices: ['4T', '5T', '6', '7', '8', '10', 'S', 'M'], x: 6, y: 108, line: 'M100 140 L86 134' },
    { id: 'jacket', noun: 'jacket', label: 'Jacket', save: 'Jacket', names: ['jacket', 'coat'], choices: ['4T', '5T', '6', '7', '8', '10', 'S', 'M'], x: 190, y: 140, line: 'M164 162 L190 162' },
    { id: 'gloves', noun: 'glove', label: 'Gloves', save: 'Gloves', names: ['gloves', 'mittens'], choices: ['XS', 'S', 'M', 'L', '2-4', '4-6', '6-8', '8-10'], x: 6, y: 272, line: 'M58 242 L44 272' },
    { id: 'pants', noun: 'pant', label: 'Pants', save: 'Pants', names: ['pants', 'jeans', 'bottoms'], choices: ['4T', '5T', '5', '5 slim', '6', '7', '8', '10'], x: 190, y: 296, line: 'M158 320 L190 320' },
    { id: 'shoes', noun: 'shoe', label: 'Shoes', save: 'Shoes', names: ['shoes', 'shoe'], choices: ['10', '11', '12', '13', '1', '2', '3', '4'], x: 74, y: 466, line: '' }
  ];
  const partSize = (k, part) => k.sizes.find((z) => part.names.includes((z.label || '').toLowerCase()));
  function kidSizes(k) {
    const c = kidColor(k), dark = matchMedia('(prefers-color-scheme: dark)').matches;
    const skin = dark ? shade(c, 0.1) : tint(c, 0.6), top = dark ? shade(c, 0.25) : tint(c, 0.25), legs = dark ? shade(c, 0.45) : shade(c, 0.2);
    // Door frame: scale it so the figure is exactly as tall as the latest mark
    const marks = [...k.heights].sort((a, b) => a.at - b.at), last = marks[marks.length - 1], prev = marks.length > 1 ? marks[marks.length - 2] : null;
    const FLOOR = 452, HEAD = 26, PPI = (FLOOR - HEAD) / (last ? last.in : 44);
    const yOf = (inch) => FLOOR - inch * PPI;
    let ticks = '', labels = '';
    for (let n = 1; yOf(n) > 22; n++) {
      ticks += `<line x1="302" x2="${n % 12 === 0 ? 330 : n % 2 === 0 ? 316 : 310}" y1="${yOf(n).toFixed(1)}" y2="${yOf(n).toFixed(1)}"/>`;
      if (n % 12 === 0) labels += `<text x="318" y="${(yOf(n) + 4).toFixed(1)}">${n / 12} ft</text>`;
    }
    const markLines = last ? `${prev ? `<line class="mprev" x1="294" x2="352" y1="${yOf(prev.in).toFixed(1)}" y2="${yOf(prev.in).toFixed(1)}"/>` : ''}
      <line class="mreach" x1="170" x2="352" y1="${HEAD}" y2="${HEAD}"/><line class="mlast" x1="294" x2="352" y1="${HEAD}" y2="${HEAD}"/>` : '';
    const diff = last && prev ? Math.round((last.in - prev.in) * 4) / 4 : 0;
    const sub = !last ? 'Tap to add a height mark' : diff > 0 ? `up ${fmtIn(diff).replace(' in', '')} since ${monthShort(prev.at)}` : agoLong(last.at);
    const pill = (p) => {
      const z = partSize(k, p), empty = !z || !z.value, stale = z && Date.now() - (z.at || 0) > STALE;
      const lab = p.label + (stale && !empty ? ' · check?' : ''), val = empty ? '+ add' : z.value;
      const w = Math.max(76, Math.max(lab.length * 6.6, val.length * 10.5) + 22);
      return `<g class="bpill ${empty ? 'empty' : stale ? 'stale' : ''}" data-part="${p.id}" role="button" tabindex="0" aria-label="${esc(p.label)} size: ${esc(empty ? 'not set' : z.value)}">
        <rect x="${p.x}" y="${p.y}" width="${w.toFixed(0)}" height="44" rx="14"/>
        <text class="bl" x="${p.x + 11}" y="${p.y + 16}">${esc(lab)}</text><text class="bv" x="${p.x + 11}" y="${p.y + 36}">${esc(val)}</text></g>`;
    };
    const known = new Set(BODY_PARTS.map((p) => partSize(k, p)).filter(Boolean).map((z) => z.id));
    const extras = k.sizes.filter((z) => !known.has(z.id));
    return `<div class="bodywrap"><svg class="bodysvg" viewBox="0 0 390 516" preserveAspectRatio="xMidYMid meet" style="--kc:${c}">
      <rect class="floor" x="20" y="452" width="350" height="4" rx="2"/>
      <g class="links">${BODY_PARTS.map((p) => p.line ? `<path d="${p.line}"/>` : '').join('')}</g>
      <g class="fig">
        <g data-part="hat"><circle cx="128" cy="62" r="36" fill="${skin}"/><path d="M92 54 a36 32 0 0 1 72 0 z" fill="${c}"/></g>
        <circle cx="116" cy="66" r="3.5" class="face"/><circle cx="140" cy="66" r="3.5" class="face"/><path d="M118 80 q10 8 20 0" class="smile"/>
        <g data-part="gloves"><circle cx="64" cy="226" r="14" fill="${skin}"/><circle cx="192" cy="226" r="14" fill="${skin}"/></g>
        <g data-part="pants" fill="${legs}"><rect x="98" y="206" width="28" height="226" rx="14"/><rect x="130" y="206" width="28" height="226" rx="14"/><rect x="98" y="206" width="60" height="40" rx="12"/></g>
        <g data-part="jacket"><path d="M96 124 L66 210 M160 124 L190 210" stroke="${top}" stroke-width="22" stroke-linecap="round"/></g>
        <g data-part="shirt"><rect x="92" y="104" width="72" height="118" rx="30" fill="${top}"/></g>
        <g data-part="shoes" class="shoes"><ellipse cx="106" cy="440" rx="24" ry="12"/><ellipse cx="152" cy="440" rx="24" ry="12"/></g>
      </g>
      <g class="ruler" data-height-add role="button" tabindex="0" aria-label="Height: ${esc(last ? fmtIn(last.in) : 'not set')}. Add a mark">
        <rect class="frame" x="292" y="20" width="44" height="434" rx="8"/><rect class="post" x="292" y="20" width="10" height="434" rx="4"/>
        <g class="ticks">${ticks}</g><g class="tlabels">${labels}</g>${markLines}
        <text class="hbig" x="378" y="490" text-anchor="end">${esc(last ? fmtIn(last.in) : '+ height')}</text>
        <text class="hsub" x="378" y="508" text-anchor="end">${esc(sub)}</text>
      </g>
      ${BODY_PARTS.map(pill).join('')}
    </svg></div>
    <div class="bodyextra">${extras.map((z) => `<button type="button" class="echip" data-size="${esc(z.id)}">${esc(z.label)} <b>${esc(z.value || '?')}</b></button>`).join('')}<button type="button" class="echip add" data-size-add>+ More sizes</button></div>`;
  }
  function openPartForm(kid, partId) {
    const k = kidById(kid), p = BODY_PARTS.find((x) => x.id === partId), z = partSize(k, p);
    const cur = z ? z.value : '';
    const ago = z && z.at ? `Set by ${z.by ? (z.by === me() ? 'you' : labelOf(z.by)) : 'you'} · ${agoLong(z.at)}` : 'Not set yet';
    openForm({
      title: `${k.name}'s ${p.noun} size`,
      fields: [
        { id: 'pick', label: ago, type: 'chips', value: p.choices.includes(cur) ? cur : '', options: p.choices.map((v) => [v, v]) },
        { id: 'other', label: 'Or type it', type: 'text', value: p.choices.includes(cur) ? '' : cur, max: 16, placeholder: 'e.g. 13½' }
      ],
      onSubmit: async (v) => {
        const val = v.other || v.pick;
        if (!val) { toast('Pick or type a size'); return false; }
        await updateKid(kid, (c) => {
          const ex = z && c.sizes.find((x) => x.id === z.id);
          if (ex) Object.assign(ex, { value: val, at: Date.now(), by: me() });
          else c.sizes.push({ id: 'sz' + uid(), label: p.save, value: val, at: Date.now(), by: me() });
        });
        await logEvent('size', `${p.noun} size to ${val}`, kid);
      },
      onDelete: z ? () => updateKid(kid, (c) => { c.sizes = c.sizes.filter((x) => x.id !== z.id); }) : null
    });
  }
  // Little pictures for things a kid loves and for wishes, picked by keyword
  const PICS = [
    [/dino|t-?rex/i, 'M10 40c0-10 8-16 18-16 6 0 9-6 9-11 0-4 3-6 6-6s6 3 5 7c-1 3-4 4-6 4 0 8-4 14-4 22h-5l-1-6h-8l-1 6h-5l-1-6c-3 0-7 1-7 6z', '', '#7DB26A', ''],
    [/lego|block|brick|build/i, 'M8 24h40v22H8z', 'M12 16h8v8h-8zM24 16h8v8h-8zM36 16h8v8h-8z', '#E07A9A', '#C9607F'],
    [/soccer|ball|sport|football|basket/i, 'M28 8a20 20 0 1 0 .1 0z', 'M28 18l8 6-3 9h-10l-3-9z', '#FFFFFF', '#2B2238'],
    [/space|rocket|planet|star/i, 'M28 6c8 6 11 16 9 28h-18c-2-12 1-22 9-28z', 'M19 34l-6 10 9-4zM37 34l6 10-9-4zM24 36h8l-4 12z', '#5B8FDB', '#9A63E6'],
    [/truck|car|train|bus|vehicle/i, 'M6 22h28v18H6zM34 28h10l6 8v4H34z', 'M14 44a4 4 0 1 0 .1 0zM40 44a4 4 0 1 0 .1 0z', '#5B8FDB', '#2B2238'],
    [/draw|art|paint|color|crayon|craft/i, 'M10 44l26-26 6 6-26 26H10z', 'M36 18l4-4 6 6-4 4z', '#9A63E6', '#E07A9A'],
    [/music|sing|song|piano|guitar|danc/i, 'M22 10l20-4v28a6 6 0 1 1-4-5.6V14l-12 2v22a6 6 0 1 1-4-5.6z', '', '#12A39C', ''],
    [/book|read|story/i, 'M8 12h18v32H8zM30 12h18v32H30z', 'M26 12h4v32h-4z', '#5B8FDB', '#3F6BAA'],
    [/shoe|cleat|boot|sneaker/i, 'M6 32h20l4-14h8l2 14 10 4v8H6z', 'M6 40h44v4H6z', '#E07A9A', '#2B2238'],
    [/coat|jacket|shirt|hoodie|dress|pajama|clothes/i, 'M18 8l10 5 10-5 12 10-8 8v22H14V26l-8-8z', '', '#B07FE8', ''],
    [/cat|dog|horse|pony|animal|bunny|puppy|kitten/i, 'M16 30a12 10 0 1 0 24 0a12 10 0 1 0-24 0z', 'M14 18a5 5 0 1 0 .1 0zM24 12a5 5 0 1 0 .1 0zM34 12a5 5 0 1 0 .1 0zM43 18a5 5 0 1 0 .1 0z', '#B07FE8', '#B07FE8'],
    [/./, 'M28 6l6 14 15 1-12 9 4 15-13-8-13 8 4-15-12-9 15-1z', '', '#F2B84B', '']
  ];
  const picFor = (text) => PICS.find((p) => p[0].test(text || '')) || PICS[PICS.length - 1];
  const picSvg = (text, x, y, s) => { const p = picFor(text); return `<g transform="translate(${x} ${y}) scale(${s})"><path d="${p[1]}" fill="${p[3]}" stroke="rgb(0 0 0/.08)" stroke-width="1"/>${p[2] ? `<path d="${p[2]}" fill="${p[4]}"/>` : ''}</g>`; };
  const wrapText = (t, n) => { const w = String(t || '').split(/\s+/), out = ['']; for (const x of w) { if ((out[out.length - 1] + ' ' + x).trim().length > n && out[out.length - 1]) out.push(x); else out[out.length - 1] = (out[out.length - 1] + ' ' + x).trim(); } return out.slice(0, 4); };

  // Loves: the child's room. Wall = favorite color, shelves = what they love, closet = style, bed = bedtime.
  function kidLoves(k) {
    const fav = okHex(k.favColor);
    const SLOTS = [[172, 34], [228, 34], [284, 34], [172, 144], [228, 144], [284, 144]];
    const shown = k.loves.slice(0, 6);
    const items = shown.map((l, i) => `<g class="rthing" data-love="${i}" role="button" tabindex="0" aria-label="${esc(l)}">
        <rect x="${SLOTS[i][0] - 2}" y="${SLOTS[i][1] - 4}" width="60" height="78" fill="transparent"/>${picSvg(l, SLOTS[i][0], SLOTS[i][1], 1)}
        <rect class="rtag" x="${SLOTS[i][0] - 2}" y="${SLOTS[i][1] + 58}" width="60" height="16" rx="8"/><text class="rlabel" x="${SLOTS[i][0] + 28}" y="${SLOTS[i][1] + 70}" text-anchor="middle">${esc(l.length > 10 ? l.slice(0, 9) + '…' : l)}</text></g>`).join('');
    const addSlot = shown.length < 6 ? `<g class="rthing" data-love-add role="button" tabindex="0" aria-label="Add something ${esc(k.name)} loves"><rect class="radd" x="${SLOTS[shown.length][0] + 2}" y="${SLOTS[shown.length][1] + 2}" width="52" height="52" rx="14"/><text class="raddp" x="${SLOTS[shown.length][0] + 28}" y="${SLOTS[shown.length][1] + 38}" text-anchor="middle">+</text></g>` : '';
    const styleLines = wrapText(k.style || 'Tap to add their style', 14), bedLines = wrapText(k.bedtime || 'Tap: what helps them sleep', 22);
    return `<div class="roomwrap"><svg class="roomsvg" viewBox="0 0 362 500" preserveAspectRatio="xMidYMid meet">
      <g data-fav role="button" tabindex="0" aria-label="Favorite color: ${esc(k.favColorName || 'not set')}">
        <rect class="rbase" x="0" y="0" width="362" height="380" rx="22"/><rect x="0" y="0" width="362" height="380" rx="22" fill="${fav || '#C2B6F5'}" opacity="${fav ? 0.35 : 0.18}"/>
        <rect class="furn" x="22" y="34" width="104" height="96" rx="10"/><rect class="glass" x="30" y="42" width="40" height="80" rx="4"/><rect class="glass" x="78" y="42" width="40" height="80" rx="4"/><circle cx="100" cy="62" r="9" fill="#FFF3C4"/>
        <rect class="rtag" x="22" y="140" width="${Math.max(120, (k.favColorName || 'Favorite color?').length * 7 + 34)}" height="24" rx="12"/><circle cx="36" cy="152" r="6" fill="${fav || 'none'}" stroke="${fav ? 'none' : 'currentColor'}" stroke-dasharray="2 2"/>
        <text class="rlabel" x="48" y="156">${esc(k.favColorName || 'Favorite color?')}</text>
      </g>
      <rect class="rfloor" x="0" y="380" width="362" height="120" rx="22"/><rect class="rfloor" x="0" y="380" width="362" height="30"/><rect class="furn" x="0" y="376" width="362" height="8"/>
      <ellipse cx="200" cy="452" rx="130" ry="30" fill="${fav || '#C2B6F5'}" opacity=".35"/>
      <rect class="furn" x="160" y="96" width="186" height="8" rx="3"/><rect class="furn" x="160" y="206" width="186" height="8" rx="3"/>
      <g data-style role="button" tabindex="0" aria-label="Style: ${esc(k.style || 'not set')}">
        <rect class="furn" x="22" y="196" width="112" height="184" rx="8"/><rect class="door" x="30" y="204" width="46" height="168" rx="4"/><rect class="door" x="80" y="204" width="46" height="168" rx="4"/>
        <g transform="rotate(-3 78 250)"><rect class="paper" x="32" y="218" width="94" height="${30 + styleLines.length * 14}" /><text class="rsmall" x="40" y="232">STYLE</text>
        ${styleLines.map((l, i) => `<text class="rnote" x="40" y="${248 + i * 14}">${esc(l)}</text>`).join('')}</g>
      </g>
      <g data-bed role="button" tabindex="0" aria-label="Bedtime: ${esc(k.bedtime || 'not set')}">
        <rect class="furn" x="150" y="292" width="200" height="70" rx="16"/><rect x="150" y="300" width="200" height="40" rx="14" fill="${kidColor(k)}" opacity=".45"/>
        <rect class="furn pillow" x="160" y="282" width="56" height="26" rx="12"/><rect class="furn" x="150" y="358" width="10" height="22"/><rect class="furn" x="340" y="358" width="10" height="22"/>
        <g transform="rotate(2 300 250)"><rect class="paper" x="222" y="${266 - bedLines.length * 14}" width="124" height="${24 + bedLines.length * 14}"/><text class="rsmall" x="230" y="${280 - bedLines.length * 14}">BEDTIME</text>
        ${bedLines.map((l, i) => `<text class="rnote" x="230" y="${294 - bedLines.length * 14 + i * 14}">${esc(l)}</text>`).join('')}</g>
      </g>
      ${items}${addSlot}
    </svg></div>
    ${k.loves.length > 6 ? `<div class="bodyextra">${k.loves.slice(6).map((l, i) => `<button type="button" class="echip" data-love="${i + 6}">${esc(l)}</button>`).join('')}</div>` : ''}`;
  }

  // Notes: a board of sticky notes. The longer one stays up, the more it lifts.
  const NOTE_TYPES = [['allergy', 'Allergy'], ['skip', 'Skip'], ['has', 'Has'], ['note', 'Good to know']];
  const NOTE_TAG = { allergy: 'ALLERGY', skip: 'SKIP', has: 'ALREADY HAS', note: 'GOOD TO KNOW' };
  const noteLift = (n) => { const d = n.at ? (Date.now() - n.at) / 86400000 : 120; return d < 30 ? 0 : d < 90 ? 1 : d < 200 ? 2 : 3; };
  let pressedNote = null;
  function kidNotes(k) {
    const today = todayStr();
    const next = [...k.dates].filter((d) => d.date >= today).sort((a, b) => a.date.localeCompare(b.date))[0];
    const order = [...k.notes].sort((a, b) => (a.type === 'allergy' ? -1 : 0) - (b.type === 'allergy' ? -1 : 0));
    const rot = [-2, 2.5, 3, -3.5, -1, 2, -2.5, 1.5];
    const notes = order.map((n, i) => {
      const L = noteLift(n);
      return `<button type="button" class="snote ${esc(n.type || 'note')} l${L}${pressedNote === n.id ? ' nt-press' : ''}" data-note="${esc(n.id)}" style="--r:${(rot[i % rot.length] * (1 + L * 0.35)).toFixed(1)}deg">
        <small class="stag">${esc(NOTE_TAG[n.type] || 'GOOD TO KNOW')}</small><span class="stext">${esc(n.text)}</span>
        <small class="sage">${n.by ? `Put up by ${esc(whoShort(n.by) === 'You' ? 'you' : whoShort(n.by))} · ` : ''}${esc(agoLong(n.at) || 'a while ago')}</small>
        ${L >= 2 ? '<small class="sask">still true?</small>' : ''}<span class="curl"></span></button>`;
    }).join('');
    const soon = next ? `<button type="button" class="snote soon l0" data-date="${esc(next.id)}" style="--r:-1deg"><small class="stag">COMING UP</small><span class="stext">${esc(next.text)}</span><small class="sage">${esc(niceDate(next.date))}</small></button>` : '';
    return `<div class="board"><div class="boardgrid">${notes}${soon}
      <button type="button" class="stick" data-note-add>+ Stick a note</button></div></div>
      <p class="khint center">The longer a note stays up, the more it lifts. Tap one to press it flat.</p>`;
  }
  function openNoteSheet(kid, noteId) {
    const k = kidById(kid), n = k && k.notes.find((x) => x.id === noteId);
    if (!n) return;
    openForm({
      title: (NOTE_TYPES.find((t) => t[0] === n.type) || NOTE_TYPES[3])[1],
      fields: [], save: 'Still true, press it flat',
      onSubmit: async () => {
        pressedNote = n.id;
        await updateKid(kid, (c) => { const x = c.notes.find((y) => y.id === n.id); if (x) { x.at = Date.now(); x.by = me(); } });
        setTimeout(() => { pressedNote = null; }, 800);
        return 'Pressed flat';
      }
    });
    $('#form-body').innerHTML = `<p class="lead">${esc(n.text)}</p><p class="quiet">Put up ${esc(agoLong(n.at) || 'a while ago')}${n.by ? ' by ' + esc(whoShort(n.by) === 'You' ? 'you' : whoShort(n.by)) : ''}.</p>
      <div class="pair notebtns"><button type="button" class="secondary" data-nedit>Edit</button><button type="button" class="secondary danger" data-ndown>Take it down</button></div>`;
    $('#form-body [data-nedit]').addEventListener('click', () => closeSheet(() => openNoteForm(kid, noteId)));
    $('#form-body [data-ndown]').addEventListener('click', () => closeSheet(async () => {
      const el = $(`#k-body [data-note="${noteId}"]`);
      if (el) { el.classList.add('nt-fall'); await new Promise((r) => setTimeout(r, 650)); }
      await updateKid(kid, (c) => { c.notes = c.notes.filter((x) => x.id !== noteId); });
      toast('Taken down');
    }));
  }

  // Wishes: a pile of presents. Open ones sit in open boxes; claimed ones are wrapped in the
  // color of whoever is getting it (turquoise for you, purple for Promise); bought ones get a bow.
  let wrappedNow = null;
  function giftSvg(it) {
    if (it.status === 'open') {
      return `<svg viewBox="0 0 96 92" aria-hidden="true"><rect class="gopen" x="14" y="40" width="68" height="48" rx="6"/><rect class="gopen" x="6" y="22" width="56" height="14" rx="4" transform="rotate(-16 34 29)"/>${picSvg(it.title, 32, 46, 0.6)}</svg>`;
    }
    const who = it.status === 'bought' ? (it.claimedBy || it.boughtBy) : it.claimedBy;
    const paper = memberColor(memberById(who) || S.me), lid = shade(paper, 0.12);
    const bow = it.status === 'bought' ? `<g class="gbow"><ellipse cx="38" cy="20" rx="11" ry="7" fill="#FFFFFF"/><ellipse cx="58" cy="20" rx="11" ry="7" fill="#FFFFFF"/><circle cx="48" cy="22" r="5" fill="${lid}"/></g><circle cx="84" cy="80" r="11" fill="#FFFFFF"/><path d="M79 80l4 4 7-8" stroke="#12A39C" stroke-width="3" fill="none" stroke-linecap="round" stroke-linejoin="round"/>` : '';
    return `<svg viewBox="0 0 96 92" aria-hidden="true"><rect x="12" y="38" width="72" height="50" rx="6" fill="${paper}"/><rect x="8" y="26" width="80" height="16" rx="5" fill="${lid}"/><rect x="43" y="26" width="10" height="62" fill="#FFFFFF"/><path d="M20 50h56M20 66h56" stroke="rgb(255 255 255/.25)" stroke-width="4"/>${bow}</svg>`;
  }
  function kidWishes(k) {
    const list = S.items.filter((it) => it.kidId === k.id).sort((a, b) => (a.status === 'bought') - (b.status === 'bought') || byDue(a, b));
    const other = S.members.find((m) => m.id !== me());
    const key = `<div class="gkey"><span><i style="background:${memberColor(S.me)}"></i>You're getting it</span>${other ? `<span><i style="background:${memberColor(other)}"></i>${esc(other.name)} is</span>` : ''}<span><i class="dash"></i>Open</span></div>`;
    const gifts = list.map((it) => {
      const sub = it.status === 'open' ? (it.note || (it.by ? 'by ' + niceDate(it.by) : 'tap to take it')) : it.status === 'bought' ? (it.boughtBy === me() ? 'You bought it' : `${labelOf(it.boughtBy || it.claimedBy)} bought it`) : it.status === 'mine' ? "You're getting it" : `${(memberById(it.claimedBy) || {}).name || labelOf(it.claimedBy)} is getting it`;
      const bits = wrappedNow === it.id ? Array.from({ length: 10 }, (_, i) => { const a = (i / 10) * Math.PI * 2, d = 44 + (i % 3) * 10; return `<i class="gbit" style="background:${[memberColor(S.me), '#C2B6F5', '#3FD0C6', '#E07A9A', '#9A63E6'][i % 5]};--dx:${Math.round(Math.cos(a) * d)}px;--dy:${Math.round(Math.sin(a) * d)}px"></i>`; }).join('') : '';
      return `<button type="button" class="gift ${it.status}" data-gift="${esc(it.id)}"><span class="gbox${wrappedNow === it.id ? ' gf-wrap' : ''}">${giftSvg(it)}${bits}</span>
        <b>${esc(it.title)}</b><small>${esc(sub)}</small></button>`;
    }).join('');
    return `${key}<div class="gifts">${gifts || `<p class="khint center">Nothing on ${esc(k.name)}'s list yet.</p>`}</div>
      <button type="button" class="primary kidbtn" data-wish-add>Add a wish for ${esc(k.name)}</button>`;
  }
  async function wrapGift(id) {
    wrappedNow = id;
    buzz([10, 40, 14]);
    await changeStatus(id, 'mine');
    setTimeout(() => { wrappedNow = null; }, 1000);
    toast('Wrapped in your color. ' + ((S.members.find((m) => m.id !== me()) || {}).name || 'Your co-parent') + ' can see it.');
  }
  function openBedForm(kid) {
    const k = kidById(kid);
    openForm({
      title: 'Bedtime',
      fields: [{ id: 'bed', label: 'What helps them sleep, at either home', type: 'textarea', value: k.bedtime || '', max: 160, placeholder: 'Bun-bun, a story first, door open a crack' }],
      onSubmit: async (v) => { await updateKid(kid, (c) => { c.bedtime = v.bed; }); }
    });
  }
  function wishRow(it, withKid) {
    const k = kidById(it.kidId);
    const c = k ? kidColor(k) : '#5B2A9E';
    const sub = itemSub(it, withKid);
    const right = it.status === 'open' ? `<span class="getit" data-claim="${esc(it.id)}">I'll get it</span>`
      : `<span class="pill ${it.status}">${esc(statusText(it))}</span>`;
    return `<div class="wrow ${it.status}" data-id="${esc(it.id)}" role="button" tabindex="0" style="--c:${c};--cs:${tint(c, 0.86)}">
      <span class="wicon">${GIFT}</span><span class="txt"><b>${esc(it.title)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</span>${right}</div>`;
  }
  $$('#k-tabs [data-ktab]').forEach((b) => b.addEventListener('click', () => { ktab = b.dataset.ktab; drawKid(); }));
  $('#k-body').addEventListener('click', async (e) => {
    const t = e.target, k = kidById(kidId);
    if (!k) return;
    let el;
    if ((el = t.closest('[data-part]'))) return openPartForm(k.id, el.dataset.part);
    if ((el = t.closest('[data-size]'))) return openSizeForm(k.id, el.dataset.size);
    if (t.closest('[data-size-add]')) return openSizeForm(k.id, null);
    if ((el = t.closest('[data-height]'))) return openHeightForm(k.id, el.dataset.height);
    if (t.closest('[data-height-add]')) return openHeightForm(k.id, null);
    if (t.closest('[data-fav]')) return openFavForm(k.id);
    if ((el = t.closest('[data-love]'))) return openLoveForm(k.id, +el.dataset.love);
    if (t.closest('[data-love-add]')) return openLoveForm(k.id, null);
    if (t.closest('[data-style]')) return openStyleForm(k.id);
    if ((el = t.closest('[data-note]'))) return openNoteSheet(k.id, el.dataset.note);
    if (t.closest('[data-bed]')) return openBedForm(k.id);
    if ((el = t.closest('[data-gift]'))) { const it = S.items.find((x) => x.id === el.dataset.gift); if (it && it.status === 'open') return wrapGift(it.id); return openItem(el.dataset.gift); }
    if (t.closest('[data-note-add]')) return openNoteForm(k.id, null);
    if ((el = t.closest('[data-date]'))) return openDateForm(k.id, el.dataset.date);
    if (t.closest('[data-wish-add]')) return openAdd(k.id);
    if ((el = t.closest('[data-claim]'))) { e.stopPropagation(); return claim(el.dataset.claim); }
    if ((el = t.closest('.wrow'))) return openItem(el.dataset.id);
  });
  $('#k-editbtn').addEventListener('click', () => openKidForm(kidId));
  $('#k-photo').addEventListener('click', () => pickPhoto(kidId));

  /* ================= Forms in the bottom sheet ================= */
  let formSubmit = null, formDelete = null;
  // fields: {id, label, type: text|number|date|textarea|chips|swatches, value, options, placeholder, max}
  function openForm({ title, fields, save = 'Save', onSubmit, onDelete, deleteLabel = 'Remove' }) {
    $('#form-title').textContent = title;
    $('#form-body').innerHTML = fields.map((f) => {
      const id = 'ff-' + f.id;
      if (f.type === 'chips' || f.type === 'swatches') {
        return `<fieldset class="ffield"><legend>${esc(f.label)}</legend><div class="chips">${f.options.map(([val, lab, hex]) =>
          `<label class="chip ${f.type === 'swatches' ? 'swatch' : ''}"><input type="radio" name="${id}" value="${esc(val)}" ${String(val) === String(f.value ?? '') ? 'checked' : ''}><span>${hex ? `<i style="background:${okHex(hex) || '#ccc'}"></i>` : ''}${esc(lab)}</span></label>`).join('')}</div></fieldset>`;
      }
      if (f.type === 'textarea') return `<label class="field">${esc(f.label)}<textarea id="${id}" maxlength="${f.max || 200}" rows="3" placeholder="${esc(f.placeholder || '')}">${esc(f.value || '')}</textarea></label>`;
      return `<label class="field">${esc(f.label)}<input id="${id}" type="${f.type === 'number' ? 'text' : f.type}" ${f.type === 'number' ? 'inputmode="decimal"' : ''} maxlength="${f.max || 40}" value="${esc(f.value ?? '')}" placeholder="${esc(f.placeholder || '')}" autocomplete="off"></label>`;
    }).join('');
    $('#form-save').textContent = save;
    formSubmit = () => {
      const vals = {};
      for (const f of fields) {
        if (f.type === 'chips' || f.type === 'swatches') { const c = $(`#form-body input[name="ff-${f.id}"]:checked`); vals[f.id] = c ? c.value : ''; }
        else vals[f.id] = $('#ff-' + f.id).value.trim();
      }
      return onSubmit(vals);
    };
    formDelete = onDelete || null;
    $('#form-delete').hidden = !onDelete;
    $('#form-delete').textContent = deleteLabel;
    openSheet('form');
    const first = $('#form-body input:not([type=radio]), #form-body textarea');
    if (first) setTimeout(() => first.focus(), 320);
  }
  $('#f-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!formSubmit) return;
    const res = await formSubmit();
    if (res === false) return;
    closeSheet(() => toast(typeof res === 'string' ? res : 'Saved'));
  });
  $('#form-delete').addEventListener('click', async () => {
    if (!formDelete) return;
    await formDelete();
    closeSheet(() => toast('Removed'));
  });

  const SIZE_PRESETS = ['Shirts', 'Pants', 'Shoes', 'Pajamas', 'Jacket', 'Underwear', 'Socks', 'Hat', 'Gloves', 'Dress'];
  function openSizeForm(kid, sizeId) {
    const k = kidById(kid), z = sizeId && k.sizes.find((x) => x.id === sizeId);
    const used = new Set(k.sizes.map((x) => x.label));
    openForm({
      title: z ? `${k.name}'s ${z.label.toLowerCase()} size` : `Add a size for ${k.name}`,
      fields: [
        ...(z ? [] : [{ id: 'preset', label: 'What kind?', type: 'chips', options: SIZE_PRESETS.filter((p) => !used.has(p)).map((p) => [p, p]).concat([['other', 'Something else']]) },
          { id: 'label', label: 'Name it (if something else)', type: 'text', max: 20, placeholder: 'Swimsuit' }]),
        { id: 'value', label: 'Size', type: 'text', value: z ? z.value : '', max: 16, placeholder: 'e.g. 5T, 13, M' }
      ],
      onSubmit: async (v) => {
        if (!v.value) { toast('Type the size'); return false; }
        const label = z ? z.label : (v.preset && v.preset !== 'other' ? v.preset : v.label);
        if (!label) { toast('Pick what kind of size'); return false; }
        await updateKid(kid, (c) => {
          const ex = c.sizes.find((x) => x.id === (z && z.id));
          if (ex) Object.assign(ex, { value: v.value, at: Date.now(), by: me() });
          else c.sizes.push({ id: 'sz' + uid(), label, value: v.value, at: Date.now(), by: me() });
        });
        await logEvent('size', `${label.toLowerCase()} size to ${v.value}`, kid);
      },
      onDelete: z ? () => updateKid(kid, (c) => { c.sizes = c.sizes.filter((x) => x.id !== z.id); }) : null
    });
  }
  function openHeightForm(kid, markId) {
    const k = kidById(kid), m = markId && k.heights.find((x) => x.id === markId);
    openForm({
      title: m ? `Height mark from ${monthShort(m.at)}` : `Add a height mark for ${k.name}`,
      fields: (() => {
        const lastIn = !m && k.heights.length ? [...k.heights].sort((x, y) => x.at - y.at).pop().in : null;
        const f = [];
        if (lastIn) f.push({ id: 'pick', label: `Last mark: ${fmtIn(lastIn)}`, type: 'chips', value: '', options: Array.from({ length: 8 }, (_, i) => lastIn - 0.5 + i * 0.5).map((x) => [String(x), fmtIn(x).replace(' in', '')]) });
        f.push({ id: 'in', label: lastIn ? 'Or type it, in inches' : 'Height in inches', type: 'number', value: m ? m.in : '', max: 6, placeholder: 'e.g. 43.5' });
        return f;
      })(),
      onSubmit: async (v) => {
        const n = parseFloat(((v.in || v.pick || '') + '').replace(',', '.'));
        if (!(n > 10 && n < 90)) { toast('Type the height in inches, like 43.5'); return false; }
        await updateKid(kid, (c) => {
          const ex = m && c.heights.find((x) => x.id === m.id);
          if (ex) ex.in = n; else c.heights.push({ id: 'ht' + uid(), in: n, at: Date.now(), by: me() });
        });
        if (!m) await logEvent('height', fmtIn(n), kid);
      },
      onDelete: m ? () => updateKid(kid, (c) => { c.heights = c.heights.filter((x) => x.id !== m.id); }) : null
    });
  }
  function openFavForm(kid) {
    const k = kidById(kid);
    openForm({
      title: `${k.name}'s favorite color`,
      fields: [
        { id: 'hex', label: 'Pick it', type: 'swatches', value: k.favColor || '', options: FAV_COLORS.map(([n, h]) => [h, n, h]) },
        { id: 'name', label: 'In their words (optional)', type: 'text', value: k.favColorName || '', max: 30, placeholder: 'Green, any green' }
      ],
      onSubmit: async (v) => {
        const pick = FAV_COLORS.find((f) => f[1] === v.hex);
        await updateKid(kid, (c) => { c.favColor = v.hex || null; c.favColorName = v.name || (pick ? pick[0] : ''); });
      }
    });
  }
  function openLoveForm(kid, i) {
    const k = kidById(kid), cur = i != null ? k.loves[i] : null;
    openForm({
      title: cur ? 'Change or remove' : `What is ${k.name} into?`,
      fields: (cur ? [] : [{ id: 'pick', label: 'It goes on their shelf', type: 'chips', value: '', options: ['Dinosaurs', 'Legos', 'Soccer', 'Space', 'Trucks', 'Drawing', 'Music', 'Animals', 'Books'].filter((x) => !k.loves.includes(x)).map((x) => [x, x]) }])
        .concat([{ id: 'love', label: cur ? 'Something they love' : 'Or type it', type: 'text', value: cur || '', max: 40, placeholder: 'Mac and cheese, horses' }]),
      onSubmit: async (v) => {
        v.love = v.love || v.pick || '';
        if (!v.love) { toast('Pick or type something they love'); return false; }
        await updateKid(kid, (c) => { if (cur != null) c.loves[i] = v.love; else c.loves.push(v.love); });
        if (cur == null) await logEvent('profile', v.love, kid);
      },
      onDelete: cur != null ? () => updateKid(kid, (c) => { c.loves.splice(i, 1); }) : null
    });
  }
  function openStyleForm(kid) {
    const k = kidById(kid);
    openForm({
      title: `${k.name}'s style`,
      fields: [{ id: 'style', label: 'What they like to wear, and refuse to wear', type: 'textarea', value: k.style || '', max: 200, placeholder: 'Soft and comfy, no buttons, loves loud shirts' }],
      onSubmit: async (v) => { await updateKid(kid, (c) => { c.style = v.style; }); }
    });
  }
  function openNoteForm(kid, noteId) {
    const k = kidById(kid), n = noteId && k.notes.find((x) => x.id === noteId);
    openForm({
      title: n ? 'Note' : `Add a note about ${k.name}`,
      fields: [
        { id: 'type', label: 'Kind', type: 'chips', value: n ? n.type : 'note', options: NOTE_TYPES },
        { id: 'text', label: 'Note', type: 'text', value: n ? n.text : '', max: 80, placeholder: 'Peanuts. EpiPen is in his backpack.' }
      ],
      onSubmit: async (v) => {
        if (!v.text) { toast('Type the note'); return false; }
        await updateKid(kid, (c) => {
          const ex = n && c.notes.find((x) => x.id === n.id);
          if (ex) Object.assign(ex, { type: v.type || 'note', text: v.text });
          else c.notes.push({ id: 'nt' + uid(), type: v.type || 'note', text: v.text, at: Date.now(), by: me() });
        });
      },
      onDelete: n ? () => updateKid(kid, (c) => { c.notes = c.notes.filter((x) => x.id !== n.id); }) : null
    });
  }
  function openDateForm(kid, dateId) {
    const k = kid && kidById(kid), d = dateId && k && k.dates.find((x) => x.id === dateId);
    const kids = S.kids;
    openForm({
      title: d ? 'Date' : 'Add a date',
      fields: [
        { id: 'text', label: "What's happening?", type: 'text', value: d ? d.text : '', max: 60, placeholder: 'School picture day' },
        { id: 'date', label: 'When', type: 'date', value: d ? d.date : '' },
        ...(kids.length > 1 && !d ? [{ id: 'kid', label: 'Who is it for?', type: 'chips', value: kid || '', options: kids.map((x) => [x.id, x.name]) }] : [])
      ],
      onSubmit: async (v) => {
        if (!v.text) { toast("Say what's happening"); return false; }
        if (!v.date) { toast('Pick the date'); return false; }
        const target = d ? kid : (kids.length > 1 ? v.kid : kids[0] && kids[0].id);
        if (!target) { toast('Pick who it is for'); return false; }
        await updateKid(target, (c) => {
          const ex = d && c.dates.find((x) => x.id === d.id);
          if (ex) Object.assign(ex, { text: v.text, date: v.date });
          else c.dates.push({ id: 'dt' + uid(), text: v.text, date: v.date, by: me() });
        });
      },
      onDelete: d ? () => updateKid(kid, (c) => { c.dates = c.dates.filter((x) => x.id !== d.id); }) : null
    });
  }
  function openKidForm(kid) {
    const k = kidById(kid);
    openForm({
      title: `Edit ${k.name}`,
      fields: [
        { id: 'name', label: 'Name', type: 'text', value: k.name, max: 30 },
        { id: 'birthday', label: 'Birthday', type: 'date', value: k.birthday || '' },
        { id: 'school', label: 'School or class (optional)', type: 'text', value: k.school || '', max: 40, placeholder: 'Kindergarten, Room 4' },
        { id: 'color', label: 'Their color in TwoNest', type: 'swatches', value: kidColor(k), options: KID_COLORS.map((h, i) => [h, KID_COLOR_NAMES[i], h]) }
      ],
      onSubmit: async (v) => {
        if (!v.name) { toast('Add their name'); return false; }
        if (v.birthday && v.birthday > todayStr()) { toast("That birthday hasn't happened yet"); return false; }
        await updateKid(kid, (c) => { c.name = v.name; c.birthday = v.birthday || null; c.school = v.school; c.color = okHex(v.color) || c.color; });
      }
    });
  }

  // Photos: shrunk on the phone, encrypted like everything else, stored apart from the profile.
  function pickPhoto(kid) {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.addEventListener('change', async () => {
      const file = input.files && input.files[0];
      if (!file) return;
      try {
        const data = await shrinkPhoto(file);
        await TN.put({ id: 'ph-' + kid, kind: 'photo', kidId: kid, data });
        toast('Photo saved');
      } catch (e) { toast("Couldn't use that photo. Try another one."); }
    });
    input.click();
  }
  function shrinkPhoto(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const side = 320, s = Math.min(img.width, img.height);
        const cv = document.createElement('canvas');
        cv.width = cv.height = side;
        cv.getContext('2d').drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, side, side);
        URL.revokeObjectURL(url);
        let q = 0.82, out = cv.toDataURL('image/jpeg', q);
        while (out.length > 90000 && q > 0.4) { q -= 0.12; out = cv.toDataURL('image/jpeg', q); }
        resolve(out);
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('bad image')); };
      img.src = url;
    });
  }

  /* ================= Wishes ================= */
  function drawList() {
    if (filter !== 'all' && !S.kids.some((k) => k.id === filter)) filter = 'all';
    const opts = [{ id: 'all', name: 'All' }].concat(S.kids.map((k) => ({ id: k.id, name: k.name })));
    $('#l-filter').hidden = S.kids.length < 2;
    $('#l-filter').innerHTML = opts.map((o) => `
      <label class="chip"><input type="radio" name="lf" value="${esc(o.id)}" ${o.id === filter ? 'checked' : ''}><span>${esc(o.name)}</span></label>`).join('');
    const shown = S.items.filter((it) => filter === 'all' || it.kidId === filter || !it.kidId).sort(byDue);
    const active = shown.filter((it) => it.status !== 'bought');
    const done = shown.filter((it) => it.status === 'bought');
    if (!shown.length) {
      $('#l-items').innerHTML = `
        <div class="empty">
          <span class="emptyicon">${GIFT}</span>
          <b>No wishes yet</b>
          <span>Tap + to add the first thing your child wants or needs.</span>
        </div>`;
      return;
    }
    const withKid = S.kids.length > 1;
    $('#l-items').innerHTML =
      (active.length ? active.map((it) => wishRow(it, withKid)).join('') : '<p class="section-label">Everything here is covered.</p>') +
      (done.length ? '<p class="section-label">Got it</p>' + done.map((it) => wishRow(it, withKid)).join('') : '');
  }
  $('#l-filter').addEventListener('change', (e) => { filter = e.target.value; drawList(); });
  $('#l-items').addEventListener('click', (e) => {
    const c = e.target.closest('[data-claim]');
    if (c) { claim(c.dataset.claim); return; }
    const b = e.target.closest('.wrow'); if (b) openItem(b.dataset.id);
  });
  document.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.classList && (e.target.classList.contains('wrow') || (e.target.matches && e.target.matches('svg [data-part], svg [data-height-add], svg [data-love], svg [data-love-add], svg [data-fav], svg [data-style], svg [data-bed]')))) {
      e.preventDefault(); e.target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    }
  });

  /* ================= Coming up ================= */
  function drawSoon() {
    const today = todayStr(), list = [];
    for (const k of S.kids) {
      const nb = nextBirthday(k);
      if (nb) list.push({ date: nb.date, days: nb.days, text: `${k.name} turns ${nb.turns}`, kid: k, type: 'bday' });
      for (const d of k.dates) if (d.date >= today) list.push({ date: d.date, days: dayNum(d.date) - dayNum(today), text: d.text, kid: k, type: 'date', id: d.id });
    }
    for (const it of S.items) if (it.by && it.by >= today && it.status !== 'bought') list.push({ date: it.by, days: dayNum(it.by) - dayNum(today), text: `${it.title} needed`, kid: kidById(it.kidId), type: 'item', id: it.id });
    list.sort((a, b) => a.date.localeCompare(b.date));
    if (!list.length) {
      $('#soon').innerHTML = `<div class="empty"><span class="emptyicon"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/></svg></span><b>Nothing coming up yet</b><span>Add birthdays on each kid's page, or tap "+ Add a date" for school events and visits.</span></div>`;
      return;
    }
    const attrs = (x) => x.type === 'item' ? `data-item="${esc(x.id)}"` : x.type === 'date' ? `data-date="${esc(x.id)}" data-kid="${esc(x.kid.id)}"` : `data-kid="${esc(x.kid.id)}"`;
    const big = list[0];
    const when = (x) => x.days === 0 ? 'Today' : x.days === 1 ? 'Tomorrow' : `${x.days} days`;
    $('#soon').innerHTML = `
      <button type="button" class="soonbig" ${attrs(big)}><b>${esc(when(big))}</b><span>${big.days > 1 ? 'until ' : ''}${esc(big.text)}</span><small>${esc(niceDate(big.date))}</small></button>
      ${list.slice(1).map((x) => {
        const [, m, d] = x.date.split('-').map(Number);
        const mon = new Date(2000, m - 1, 1).toLocaleDateString(undefined, { month: 'short' });
        return `<button type="button" class="srow" ${attrs(x)} style="--c:${x.kid ? kidColor(x.kid) : '#5B2A9E'}"><span class="sday"><small>${esc(mon)}</small><b>${d}</b></span><span class="txt"><b>${esc(x.text)}</b><small>${esc(x.kid ? x.kid.name + ' · ' : '')}in ${esc(plural(x.days, 'day', 'days'))}</small></span></button>`;
      }).join('')}`;
  }
  $('#soon').addEventListener('click', (e) => {
    const el = e.target.closest('button');
    if (!el) return;
    if (el.dataset.item) return openItem(el.dataset.item);
    if (el.dataset.date) return openDateForm(el.dataset.kid, el.dataset.date);
    if (el.dataset.kid) return openKid(el.dataset.kid);
  });
  $('#soon-add').addEventListener('click', () => openDateForm(null, null));

  /* ================= Settings tab ================= */
  $('#set-edit').addEventListener('click', () => openTreeEdit());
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

  /* ================= Adding and changing wishes ================= */
  const redraw = () => { if (enter[current] && (isTab(current) || current === 'kid' || current === 'tree')) enter[current](); };

  function openAdd(forKid) {
    $('#f-add').reset();
    const kids = S.kids;
    $('#add-kids-wrap').hidden = kids.length < 2;
    const pre = forKid || (current === 'list' && filter !== 'all' ? filter : (current === 'kid' ? kidId : (kids.length === 1 ? kids[0].id : '')));
    $('#add-kids').innerHTML = kids.map((k) => `
      <label class="chip"><input type="radio" name="ak" value="${esc(k.id)}" ${k.id === pre ? 'checked' : ''}><span>${esc(k.name)}</span></label>`).join('') +
      (kids.length > 1 ? `<label class="chip"><input type="radio" name="ak" value=""><span>Everyone</span></label>` : '');
    $('#add-title').textContent = pre && kidById(pre) ? `Add a wish for ${kidById(pre).name}` : 'Add a wish';
    openSheet('add');
    setTimeout(() => $('#add-title-in').focus(), 320);
  }
  $('#f-add').addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = $('#add-title-in').value.trim();
    if (!title) { toast('Say what it is'); $('#add-title-in').focus(); return; }
    let kid = S.kids.length === 1 ? S.kids[0].id : null;
    if (S.kids.length > 1) {
      const picked = $('#add-kids input:checked');
      if (!picked) { toast('Pick who it is for'); return; }
      kid = picked.value || null;
    }
    await TN.put({
      id: 'it' + uid(), kind: 'item', title, kidId: kid,
      note: $('#add-note').value.trim(), by: $('#add-date').value || '',
      created: Date.now(), addedBy: me(), claimedBy: null, boughtAt: null, boughtBy: null
    });
    await logEvent('add', title, kid);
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
  async function claim(id) {
    const before = S.items.find((x) => x.id === id);
    if (!before) return;
    await changeStatus(id, 'mine');
    celebrate(id, 'mine', before.status);
  }

  // The "You've got it!" moment
  let yayOpen = false, yayUndo = null;
  function celebrate(id, to, prevStatus) {
    const it = S.items.find((x) => x.id === id);
    if (!it) return;
    const others = S.members.filter((m) => m.id !== me()).map((m) => m.label);
    const who = others.length ? others.join(' and ') : 'Your co-parent';
    const forKid = it.kidId ? ` for ${kidName(it.kidId)}` : '';
    $('#yay-title').textContent = to === 'bought' ? 'Bought it!' : "You've got it!";
    $('#yay-text').textContent = to === 'bought'
      ? `${it.title}${forKid} is marked as bought. ${who} can see it now.`
      : `${it.title}${forKid} is yours. ${who} can see it now, so nobody buys it twice.`;
    $('#yay-item').innerHTML = wishRow(it, true);
    yayUndo = async () => {
      const back = prevStatus === 'mine' ? 'mine' : 'open';
      await changeStatus(id, back);
    };
    yayOpen = true;
    $('#yay').hidden = false;
    $('#yay').classList.remove('go'); void $('#yay').offsetWidth; $('#yay').classList.add('go');
    history.pushState({ v: current, kid: kidId, yay: 1 }, '');
    $('#yay-done').focus({ preventScroll: true });
    try { navigator.vibrate && navigator.vibrate([12, 40, 12]); } catch (e) {}
  }
  function hideYay() { yayOpen = false; $('#yay').hidden = true; }
  $('#yay-done').addEventListener('click', () => { if (yayOpen) history.back(); });
  $('#yay-undo').addEventListener('click', async () => {
    if (yayUndo) await yayUndo();
    yayUndo = null;
    if (yayOpen) history.back();
    toast('Undone');
  });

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
    const msg = b.dataset.msg, to = b.dataset.to, prev = (S.items.find((x) => x.id === itemId) || {}).status, id = itemId;
    await changeStatus(id, to);
    closeSheet(() => { if (to === 'mine' || to === 'bought') celebrate(id, to, prev); else toast(msg); });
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
      kidDraft = src && src.length ? src.map((k) => ({ id: k.id, name: k.name, parent: k.parent || 'both', created: k.created, clothes: k.sizes ? sizeVal(k, 'Clothes') : k.clothes || '', shoes: k.sizes ? sizeVal(k, 'Shoes') : k.shoes || '' })) : [blankKid()];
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
      if (worldMode !== 'night') setWorldNight();
      $('#unl-status').textContent = '';
      TN.prepareUnlock();
    },
    home() { if (homeReady) homeReady = false; else drawHome(); },
    list() { drawList(); },
    soon() { drawSoon(); },
    tree() { drawTreeEdit(); },
    homestyle() { drawHomeStyle(); },
    kid() { drawKid(); },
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
    const restart = () => { if (reloaded) return; reloaded = true; location.reload(); };
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloaded) return;
      // Never restart while unlocked or mid-unlock: it would throw you back to the lock screen.
      if (TN.isUnlocked() || $('#unl-go').disabled) { updateWaiting = true; return; }
      restart();
    });
    addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') reg.update().catch(() => {});
        });
      }).catch(() => {});
    });
  }
}
