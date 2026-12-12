// TwoNest: makes a brand-new account for a phone, with no login info.
// The account gets a random hidden id and a long random password that is used once, right here,
// to start a session, and then thrown away. The phone immediately attaches its fingerprint
// passkey; after that the passkey is the only way in.
import { createClient } from 'npm:@supabase/supabase-js@2.120.0';

const ORIGIN = 'https://anarkious.github.io';
const cors = {
  'Access-Control-Allow-Origin': ORIGIN,
  'Access-Control-Allow-Headers': 'apikey, authorization, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Vary': 'Origin',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

const url = Deno.env.get('SUPABASE_URL')!;
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;
const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

const randomB64 = (n: number) => {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  return btoa(String.fromCharCode(...a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const sha256 = async (t: string) => {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t));
  return Array.from(new Uint8Array(h), (b) => b.toString(16).padStart(2, '0')).join('');
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method' }, 405);

  // At most 20 new accounts per hour from one internet address.
  const ip = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'unknown';
  const ipHash = await sha256('twonest:' + ip);
  const since = new Date(Date.now() - 3600_000).toISOString();
  const { count } = await admin.from('signup_log').select('*', { count: 'exact', head: true })
    .eq('ip_hash', ipHash).gt('at', since);
  if ((count ?? 0) >= 20) return json({ error: 'Too many new accounts from here. Try again in an hour.' }, 429);
  await admin.from('signup_log').insert({ ip_hash: ipHash });

  const email = `${crypto.randomUUID()}@twonest.invalid`;
  const password = randomB64(48);
  const { error: ce } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (ce) return json({ error: 'Could not create the account.' }, 500);

  const pub = createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await pub.auth.signInWithPassword({ email, password });
  if (error || !data.session) return json({ error: 'Could not start the session.' }, 500);

  return json({ access_token: data.session.access_token, refresh_token: data.session.refresh_token });
});
