// Checks the pass that Cloudflare Access puts on every request it lets through.
// Without a valid one the answer is no, so a missing or broken Access setup
// closes the page instead of opening it.
const bytes = (s) => Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
const parse = (s) => JSON.parse(new TextDecoder().decode(bytes(s)));
let cache = { url: null, at: 0, keys: [] }; // Access's public keys, the same for everyone

async function keyFor(team, kid) {
  const url = `${team}/cdn-cgi/access/certs`;
  const find = () => cache.url === url && cache.keys.find((k) => k.kid === kid);
  const age = Date.now() - cache.at;
  // Keys rotate: ask again for an unknown one, but at most once a minute.
  if (cache.url !== url || age > 3600_000 || (!find() && age > 60_000)) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`certs: HTTP ${res.status}`);
    cache = { url, at: Date.now(), keys: (await res.json()).keys };
  }
  return find();
}

/** Returns the signed-in email in lower case, or null. */
export async function signedIn(req, { TEAM_DOMAIN: team, POLICY_AUD: aud }) {
  const token = req.headers.get('cf-access-jwt-assertion');
  if (!team || !aud || !token) return null;
  try {
    const [head, body, sig] = token.split('.');
    const { alg, kid } = parse(head);
    const jwk = alg === 'RS256' && await keyFor(team, kid);
    if (!jwk) return null;
    const rsa = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
    const key = await crypto.subtle.importKey('jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e }, rsa, false, ['verify']);
    if (!(await crypto.subtle.verify(rsa, key, bytes(sig), new TextEncoder().encode(`${head}.${body}`)))) return null;
    const c = parse(body);
    const now = Date.now() / 1000;
    if (c.iss !== team || ![c.aud].flat().includes(aud) || !(c.exp > now) || c.nbf > now + 60) return null;
    return typeof c.email === 'string' ? c.email.toLowerCase() : null;
  } catch (e) {
    console.error(JSON.stringify({ message: 'access check failed', error: String(e) }));
    return null;
  }
}
