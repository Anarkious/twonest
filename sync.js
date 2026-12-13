/* TwoNest sync: fingerprint sign-in, end-to-end encryption and live syncing.
 *
 * - Each phone has an account with no login info. Its fingerprint passkey is the only way in.
 * - The family's data is encrypted on the phone with the family key before it is uploaded.
 *   The server only ever sees scrambled text.
 * - On this phone the family key is itself locked with a secret that only the passkey can
 *   produce after a fingerprint (the WebAuthn "PRF" feature). Phones without PRF keep the key
 *   in app storage instead; the app says so in Settings.
 * - Nothing that unlocks the account is stored: every open needs the fingerprint.
 */
window.TN = (() => {
  const SB_URL = 'https://sgxxlaxwudiwxwxzatcl.supabase.co';
  const SB_KEY = 'sb_publishable_75Cn2GNBAR-MrlMGIyIeEQ_1-bVyfrx';     // public app key, safe to ship (data is protected by the locks)
  const DEVICE = 'twonest:device';
  const CACHE = 'twonest:cache2';
  const enc = new TextEncoder(), dec = new TextDecoder();
  const PRF_SALT = enc.encode('twonest.prf.v1.family-key-wrap.0');

  /* ---------- small helpers ---------- */
  const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const unb64u = (s) => { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); };
  const rand = (n) => crypto.getRandomValues(new Uint8Array(n));
  const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford base32: no I, L, O or U
  const toB32 = (bytes) => { let bits = 0, v = 0, out = ''; for (const b of bytes) { v = (v << 8) | b; bits += 8; while (bits >= 5) { out += B32[(v >>> (bits - 5)) & 31]; bits -= 5; } } if (bits) out += B32[(v << (5 - bits)) & 31]; return out; };
  const fromB32 = (s) => { let bits = 0, v = 0; const out = []; for (const ch of s) { const i = B32.indexOf(ch); if (i < 0) throw new Error('bad'); v = (v << 5) | i; bits += 5; if (bits >= 8) { out.push((v >>> (bits - 8)) & 255); bits -= 8; } } return Uint8Array.from(out); };
  const uuidBytes = (u) => Uint8Array.from(u.replace(/-/g, '').match(/../g), (h) => parseInt(h, 16));
  const bytesUuid = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('').replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, '$1-$2-$3-$4-$5');
  const load = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } };
  const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };
  class TNError extends Error {}
  const why = (e) => (e && e.name && e.name !== 'Error' ? ` (${e.name})` : '');

  /* ---------- state ---------- */
  let device = load(DEVICE);          // { userId, credId, familyId, prf, wrapped:{iv,data} | rawKey }
  let sb = null;                      // Supabase client for this unlocked session
  let familyKey = null;               // AES-GCM CryptoKey, only in memory while unlocked
  let familyRaw = null;               // raw bytes of the family key, only in memory
  let channel = null;
  let online = false;
  const rows = new Map();             // id -> { id, obj, updated_at, deleted, iv, data }
  let outbox = new Set();
  const listeners = new Set();
  const emit = () => listeners.forEach((f) => { try { f(); } catch (e) {} });

  const client = () => window.supabase.createClient(SB_URL, SB_KEY, {
    auth: { persistSession: false, autoRefreshToken: true, detectSessionInUrl: false }
  });

  /* ---------- passkey (fingerprint) ---------- */
  const supported = () => !!(window.PublicKeyCredential && navigator.credentials && window.isSecureContext);

  function creationOptions(json) {
    const o = { ...json, challenge: unb64u(json.challenge), user: { ...json.user, id: unb64u(json.user.id) } };
    o.excludeCredentials = (json.excludeCredentials || []).map((c) => ({ ...c, id: unb64u(c.id) }));
    o.user.name = 'TwoNest';                 // how the passkey is labelled in the phone's password list
    o.user.displayName = 'TwoNest family list';
    o.authenticatorSelection = { ...(json.authenticatorSelection || {}), residentKey: 'required', requireResidentKey: true, userVerification: 'required' };
    // The fingerprint-key (PRF) request is left out here on purpose: some iPhone setups refuse
    // a new passkey when it is included. It is asked for on the next touch instead.
    delete o.extensions;
    return o;
  }
  function requestOptions(json) {
    const o = json ? { ...json, challenge: unb64u(json.challenge) } : { challenge: rand(32), rpId: location.hostname, timeout: 60000 };
    o.userVerification = 'required';
    o.allowCredentials = device && device.credId ? [{ type: 'public-key', id: unb64u(device.credId) }] : [];
    if (!(device && device.prf === false)) o.extensions = { prf: { eval: { first: PRF_SALT } } };
    return o;
  }
  // The PRF secret must never leave the phone, so extension results are NOT sent to the server.
  const sendCreate = (c) => ({
    id: c.id, rawId: c.id, type: 'public-key', clientExtensionResults: {},
    authenticatorAttachment: c.authenticatorAttachment || undefined,
    response: {
      clientDataJSON: b64u(c.response.clientDataJSON), attestationObject: b64u(c.response.attestationObject),
      transports: c.response.getTransports ? c.response.getTransports() : undefined
    }
  });
  const sendGet = (c) => ({
    id: c.id, rawId: c.id, type: 'public-key', clientExtensionResults: {},
    authenticatorAttachment: c.authenticatorAttachment || undefined,
    response: {
      clientDataJSON: b64u(c.response.clientDataJSON), authenticatorData: b64u(c.response.authenticatorData),
      signature: b64u(c.response.signature), userHandle: c.response.userHandle ? b64u(c.response.userHandle) : undefined
    }
  });
  const prfOf = (c) => {
    const r = c.getClientExtensionResults && c.getClientExtensionResults();
    const first = r && r.prf && r.prf.results && r.prf.results.first;
    return first ? new Uint8Array(first) : null;
  };
  async function wrapKeyFrom(prf) {
    const base = await crypto.subtle.importKey('raw', prf, 'HKDF', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: enc.encode('twonest'), info: enc.encode('family-key-wrap') },
      base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }

  /* ---------- family key ---------- */
  async function useFamilyKey(raw) {
    familyRaw = raw;
    familyKey = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  }
  async function saveDevice(prf) {
    if (prf) {
      const w = await wrapKeyFrom(prf), iv = rand(12);
      device.wrapped = { iv: b64u(iv), data: b64u(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, w, familyRaw)) };
      device.prf = true;
      delete device.rawKey;
    } else {
      device.rawKey = b64u(familyRaw);
      device.prf = false;
      delete device.wrapped;
    }
    store(DEVICE, device);
  }
  async function openFamilyKey(prf) {
    if (device.wrapped) {
      if (!prf) throw new TNError("This phone didn't return its fingerprint key. Try again.");
      const w = await wrapKeyFrom(prf);
      const raw = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64u(device.wrapped.iv) }, w, unb64u(device.wrapped.data)));
      await useFamilyKey(raw);
    } else if (device.rawKey) {
      await useFamilyKey(unb64u(device.rawKey));
      if (prf) await saveDevice(prf);   // upgrade to the fingerprint-locked form when possible
    } else {
      throw new TNError('No family key on this phone.');
    }
  }

  /* ---------- records (encrypted on the phone) ---------- */
  async function seal(obj) {
    const iv = rand(12);
    return { iv: b64u(iv), data: b64u(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, familyKey, enc.encode(JSON.stringify(obj)))) };
  }
  async function unseal(iv, data) {
    return JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64u(iv) }, familyKey, unb64u(data))));
  }
  function saveCache() {
    store(CACHE, {
      familyId: device && device.familyId,
      outbox: [...outbox],
      rows: [...rows.values()].map(({ id, iv, data, updated_at, deleted }) => ({ id, iv, data, updated_at, deleted }))
    });
  }
  async function mergeRow(r) {
    if (outbox.has(r.id)) return false;               // our newer local change wins until it's sent
    const have = rows.get(r.id);
    if (have && have.updated_at && r.updated_at && have.updated_at > r.updated_at) return false;
    let obj = null;
    try { obj = await unseal(r.iv, r.data); } catch (e) { return false; }   // not ours / damaged: ignore
    rows.set(r.id, { id: r.id, iv: r.iv, data: r.data, updated_at: r.updated_at, deleted: !!r.deleted, obj });
    return true;
  }
  async function loadCache() {
    const c = load(CACHE);
    rows.clear();
    outbox = new Set();
    if (!c || c.familyId !== device.familyId) return;
    outbox = new Set(c.outbox || []);
    for (const r of c.rows || []) {
      try { rows.set(r.id, { ...r, obj: await unseal(r.iv, r.data) }); } catch (e) {}
    }
  }
  // The server sign-in lasts an hour. Phones pause timers in the background, so renew it
  // before talking to the server instead of trusting the automatic timer.
  async function freshSession() {
    if (!sb) return;
    try {
      const { data } = await sb.auth.getSession();
      const s = data && data.session;
      if (s && s.expires_at && s.expires_at * 1000 - Date.now() < 120000) await sb.auth.refreshSession();
    } catch (e) {}
  }
  async function pull() {
    await freshSession();
    const { data, error } = await sb.from('records').select('id,iv,data,deleted,updated_at').eq('family_id', device.familyId);
    if (error) throw error;
    let changed = false;
    for (const r of data) changed = (await mergeRow(r)) || changed;
    // Something erased on the server (not just marked removed) is erased on this phone too. Only rows
    // that were synced before count; a change still waiting to be sent stays.
    const there = new Set(data.map((r) => r.id));
    for (const [id, r] of rows) if (r.updated_at && !outbox.has(id) && !there.has(id)) { rows.delete(id); changed = true; }
    // When someone moves to a new browser, their old account id points to the new one.
    try {
      const mv = await sb.from('member_moves').select('old_id,new_id').eq('family_id', device.familyId);
      if (!mv.error && Array.isArray(mv.data)) {
        const next = {}; for (const m of mv.data) next[m.old_id] = m.new_id;
        if (JSON.stringify(next) !== JSON.stringify(moves)) { moves = next; store(MOVES, moves); changed = true; }
      }
    } catch (e) {}
    if (changed) { saveCache(); emit(); }
  }
  async function flush() {
    if (!online || !sb) return;
    await freshSession();
    for (const id of [...outbox]) {
      const r = rows.get(id);
      if (!r) { outbox.delete(id); continue; }
      const { data, error } = await sb.from('records')
        .upsert({ family_id: device.familyId, id, iv: r.iv, data: r.data, deleted: r.deleted })
        .select('updated_at').single();
      if (error) return;   // try again later
      r.updated_at = data.updated_at;
      outbox.delete(id);
    }
    saveCache();
  }
  function subscribe() {
    if (channel) sb.removeChannel(channel);
    channel = sb.channel('family-' + device.familyId)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'records', filter: 'family_id=eq.' + device.familyId },
        async (p) => { if (p.new && (await mergeRow(p.new))) { saveCache(); emit(); } })
      .subscribe();
  }

  /* ---------- account ---------- */
  // New phone, step 1 (no tap needed): account with no login info + passkey challenge.
  let pending = null;   // { reg, user }
  let pendingPrf = null;
  async function prepareNew() {
    if (!supported()) throw new TNError("This browser can't use a fingerprint lock. Open TwoNest in Chrome (Android) or Safari (iPhone).");
    const res = await fetch(SB_URL + '/functions/v1/new-account', { method: 'POST', headers: { apikey: SB_KEY, 'Content-Type': 'application/json' }, body: '{}' });
    const tok = await res.json().catch(() => ({}));
    if (!res.ok) throw new TNError(tok.error || 'Could not reach TwoNest. Check your connection.');
    sb = client();
    const { data: s, error: se } = await sb.auth.setSession(tok);
    if (se) throw new TNError('Could not start your account.');
    const { data: reg, error: re } = await sb.auth.passkey.startRegistration();
    if (re) throw new TNError('Could not start the fingerprint setup.');
    pending = { reg, user: s.user };
  }
  // New phone, step 2 (call straight from a tap): create the passkey with the fingerprint.
  // Returns true when one more touch is needed to get the fingerprint key (touchForKey).
  async function registerPasskey() {
    if (!pending) throw new TNError('Not ready yet.');
    let cred;
    try { cred = await navigator.credentials.create({ publicKey: creationOptions(pending.reg.options) }); }
    catch (e) { throw new TNError("Fingerprint setup didn't finish" + why(e) + '. Tap to try again.'); }
    const { error: ve } = await sb.auth.passkey.verifyRegistration({ challengeId: pending.reg.challenge_id, credential: sendCreate(cred) });
    if (ve) throw new TNError('The fingerprint lock could not be saved.');
    device = { userId: pending.user.id, credId: cred.id, familyId: null };
    pending = null;
    online = true;
    pendingPrf = prfOf(cred);
    return !pendingPrf && !prfTried;
  }
  // Most phones only hand out the fingerprint key on sign-in, so ask once more (from a tap).
  let prfTried = false;
  async function touchForKey() {
    prfTried = true;
    try { const again = await navigator.credentials.get({ publicKey: requestOptions(null) }); pendingPrf = prfOf(again); }
    catch (e) { throw new TNError("That touch didn't finish" + why(e) + '.'); }
    return !!pendingPrf;
  }

  async function startFamily(prf = pendingPrf) {
    const { data: fid, error } = await sb.rpc('create_family');
    if (error || !fid) throw new TNError('Could not create your family.');
    device.familyId = fid;
    await useFamilyKey(rand(32));
    await saveDevice(prf);
    rows.clear(); outbox = new Set(); saveCache();
    subscribe();
  }

  // Invite code -> key that locks the server's short-lived copy of the family key.
  // Deliberately slow (PBKDF2, 600,000 rounds) so each guess is expensive.
  const CODE_ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  async function codeKey(code) {
    const base = await crypto.subtle.importKey('raw', enc.encode(code), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode('twonest.invite-code.v1'), iterations: 600000 },
      base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  function parseCode(text) {
    const c = String(text).toUpperCase().replace(/[^A-Z0-9]/g, '');
    return c.length === 6 && [...c].every((ch) => CODE_ALPHA.includes(ch)) ? { code: c, key: null } : null;
  }
  function parseInvite(text) {
    const m = String(text).match(/#join=([A-Za-z0-9]{6})\.([A-Za-z0-9_-]{43})/);
    return m ? { code: m[1].toUpperCase(), key: m[2] } : null;
  }
  async function joinFamily(invite, prf = pendingPrf) {
    let fid, raw;
    if (invite.key) {
      const { data, error } = await sb.rpc('join_family', { p_code: invite.code });
      if (error) throw new TNError(/too many/.test(error.message) ? 'Too many wrong tries. Wait an hour and try again.' : 'Could not join.');
      if (!data) throw new TNError('This invite is used, expired or wrong. Ask for a new one.');
      fid = data; raw = unb64u(invite.key);
    } else {
      const { data, error } = await sb.rpc('join_with_code', { p_code: invite.code });
      if (error) throw new TNError(/too many/.test(error.message) ? 'Too many wrong tries. Wait an hour and try again.' : 'Could not join. Check your connection.');
      if (!data || !data.family) throw new TNError("That code didn't work. Check it for typos. If it's right, ask your co-parent to open TwoNest, check Settings shows version 11 or newer, and read you the code on their Invite screen.");
      try {
        const [iv, ct] = data.wrapped.split('.');
        raw = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64u(iv) }, await codeKey(invite.code), unb64u(ct)));
      } catch (e) {
        await sb.rpc('leave_family');
        throw new TNError('That code could not unlock the family. Ask for a new code.');
      }
      fid = data.family;
    }
    device.familyId = fid;
    await useFamilyKey(raw);
    await saveDevice(prf);
    rows.clear(); outbox = new Set();
    await pull();
    saveCache();
    subscribe();
  }

  function parseRecovery(text) {
    const s = String(text).toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1').replace(/[^A-Z0-9]/g, '');
    if (!s.startsWith('TN1')) return null;
    try {
      const b = fromB32(s.slice(3));
      if (b.length < 68) return null;
      return { familyId: bytesUuid(b.slice(0, 16)), secret: b64u(b.slice(16, 36)), key: b.slice(36, 68) };
    } catch (e) { return null; }
  }
  async function recover(rec, prf = pendingPrf) {
    const { data: fid, error } = await sb.rpc('recover_family', { p_family: rec.familyId, p_secret: rec.secret });
    if (error) throw new TNError(/too many/.test(error.message) ? 'Too many wrong tries. Wait an hour and try again.' : 'Could not restore.');
    if (!fid) throw new TNError("That recovery key doesn't match a family.");
    device.familyId = fid;
    await useFamilyKey(rec.key);
    await saveDevice(prf);
    rows.clear(); outbox = new Set();
    await pull();
    saveCache();
    subscribe();
  }

  // Every open, step 1 (when the lock screen shows): fetch a sign-in challenge.
  let unlockOpt = null, unlockAt = 0, preparing = null;
  function prepareUnlock() {
    sb = client();
    unlockOpt = null;
    const mine = sb;
    preparing = (async () => {
      try {
        const { data, error } = await mine.auth.passkey.startAuthentication();
        if (!error && sb === mine) { unlockOpt = data; unlockAt = Date.now(); }
      } catch (e) {}
    })();
    return preparing;
  }
  // Every open, step 2 (straight from the Unlock tap): fingerprint -> session and family key.
  let removed = false;
  const MOVES = 'tn-moves';
  let moves = load(MOVES) || {};
  async function unlock() {
    removed = false;
    if (!device || !device.familyId) throw new TNError('This phone is not set up.');
    if (!sb) sb = client();
    // Tapped before the sign-in challenge arrived: wait for it briefly (up to 4 seconds).
    if (!unlockOpt && preparing) await Promise.race([preparing, new Promise((r) => setTimeout(r, 4000))]);
    const opt = unlockOpt && Date.now() - unlockAt < 4 * 60 * 1000 ? unlockOpt : null;  // challenges last 5 minutes
    unlockOpt = null;
    let cred;
    try { cred = await navigator.credentials.get({ publicKey: requestOptions(opt && opt.options) }); }
    catch (e) { prepareUnlock(); throw new TNError("Unlock didn't finish" + why(e) + '. Tap to try again.'); }
    await openFamilyKey(prfOf(cred));
    await loadCache();
    online = false;
    if (opt) {
      const { data, error } = await sb.auth.passkey.verifyAuthentication({ challengeId: opt.challenge_id, credential: sendGet(cred) });
      if (!error && data && data.user && data.user.id === device.userId) online = true;
    }
    if (online) {
      // Signed in, but is this phone still in the family? (A copy that was removed must say so, not "offline".)
      try {
        const { data: mem, error: me } = await sb.from('members').select('user_id').eq('user_id', device.userId).eq('family_id', device.familyId);
        if (!me && mem && mem.length === 0) { removed = true; online = false; }
      } catch (e) {}
    }
    emit();
    if (online) {
      try { await pull(); await flush(); subscribe(); } catch (e) { online = false; }
    }
    return online;
  }

  async function lock() {
    try { if (channel && sb) await sb.removeChannel(channel); } catch (e) {}
    channel = null;
    try { if (sb) await sb.auth.signOut({ scope: 'local' }); } catch (e) {}
    sb = null; familyKey = null; familyRaw = null; online = false;
    rows.clear();
  }

  /* ---------- writing ---------- */
  async function put(obj) {
    if (!familyKey) throw new TNError('Locked');
    const sealed = await seal(obj);
    rows.set(obj.id, { id: obj.id, ...sealed, updated_at: null, deleted: false, obj });
    outbox.add(obj.id);
    saveCache();
    emit();
    flush();
  }
  async function remove(id) {
    const r = rows.get(id);
    if (!r) return;
    const sealed = await seal({ id, kind: r.obj.kind, removed: true });
    rows.set(id, { id, ...sealed, updated_at: null, deleted: true, obj: { id, kind: r.obj.kind, removed: true } });
    outbox.add(id);
    saveCache();
    emit();
    flush();
  }

  /* ---------- invites and recovery ---------- */
  const INVITE = 'twonest:invite';
  async function makeInvite(fresh) {
    const keep = load(INVITE);
    if (!fresh && keep && keep.familyId === device.familyId && keep.v === 2 && Date.parse(keep.expires) - Date.now() > 60 * 60 * 1000
        && (await sb.rpc('invite_open', { p_code: keep.code })).data === true) {
      return { code: keep.code, expires: keep.expires, link: `${location.origin}${location.pathname}#join=${keep.code}.${b64u(familyRaw)}` };
    }
    if (!online || !sb) throw new TNError("You're offline. Connect to the internet, then lock and unlock TwoNest.");
    let code = '';
    while (code.length < 6) { const n = rand(1)[0]; if (n < 248) code += CODE_ALPHA[n % 31]; }   // no bias
    const iv = rand(12);
    const wrapped = b64u(iv) + '.' + b64u(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await codeKey(code), familyRaw));
    const { data: expires, error } = await sb.rpc('create_invite', { p_code: code, p_wrapped: wrapped });
    if (error) throw new TNError('Could not make an invite. Check your connection.');
    const link = `${location.origin}${location.pathname}#join=${code}.${b64u(familyRaw)}`;
    store(INVITE, { v: 2, familyId: device.familyId, code, expires });
    return { code, link, expires };
  }
  async function makeRecoveryKey() {
    if (!online || !sb) throw new TNError("You're offline. Connect to the internet, then lock and unlock TwoNest.");
    const secret = rand(20);
    const { error } = await sb.rpc('set_recovery', { p_secret: b64u(secret) });
    if (error) throw new TNError('Could not save the recovery key. Check your connection.');
    const all = new Uint8Array(68);
    all.set(uuidBytes(device.familyId), 0); all.set(secret, 16); all.set(familyRaw, 36);
    return 'TN1-' + toB32(all).match(/.{1,4}/g).join('-');
  }

  async function leaveAndForget() {
    if (sb && online) { const { error } = await sb.rpc('leave_family'); if (error) throw new TNError('Could not leave. Check your connection.'); }
    await lock();
    try { localStorage.removeItem(DEVICE); localStorage.removeItem(CACHE); localStorage.removeItem(INVITE); } catch (e) {}
    device = null;
  }

  return {
    TNError,
    supported,
    isSetUp: () => !!(device && device.familyId),
    isUnlocked: () => !!familyKey,
    isOnline: () => online,
    hasPrf: () => !!(device && device.prf),
    userId: () => device && device.userId,
    prepareNew, registerPasskey, touchForKey, startFamily, joinFamily, recover, prepareUnlock, unlock, lock, wasRemoved: () => removed, moves: () => moves,
    parseInvite, parseRecovery, parseCode,
    put, remove, makeInvite, makeRecoveryKey, leaveAndForget,
    list: () => [...rows.values()].filter((r) => !r.deleted).map((r) => ({ ...r.obj, _at: r.updated_at })),
    onChange: (f) => { listeners.add(f); return () => listeners.delete(f); },
    retry: async () => { if (sb && familyKey && online) { try { await pull(); await flush(); subscribe(); } catch (e) {} } }
  };
})();
