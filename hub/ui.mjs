// agent-hub: the page. Only the owner gets in, through Cloudflare Access. With
// Access or OWNER_EMAIL missing, nobody does.
import { signedIn } from './access.mjs';

export { Hub } from './hub.mjs';

const HEADERS = {
  'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};
const PAGES = ['/', '/app.js', '/office.js', '/style.css', '/icon.svg'];
const no = (status, text) => new Response(text, { status, headers: { ...HEADERS, 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });

export default {
  async fetch(req, env) {
    const owner = env.OWNER_EMAIL?.trim().toLowerCase();
    const email = await signedIn(req, env);
    if (!owner || !email) return no(403, '這個中控台還沒開啟登入保護（Cloudflare Access），所以先鎖住。');
    if (email !== owner) return no(403, '這個帳號不能使用這個中控台。');

    const url = new URL(req.url);
    if (url.pathname.startsWith('/api/')) {
      // Another site must not be able to act with the owner's cookie.
      const upgrade = req.headers.get('upgrade') === 'websocket';
      if ((req.method !== 'GET' || upgrade) && req.headers.get('origin') !== url.origin) return no(403, 'wrong origin');
      const inner = new Request(req);
      inner.headers.set('x-side', 'ui');
      inner.headers.set('x-link-url', env.LINK_URL || url.origin.replace(/^https:\/\/([^.]+)\./, 'https://$1-link.'));
      return env.HUB.getByName('hub').fetch(inner);
    }
    if (req.method !== 'GET' || !PAGES.includes(url.pathname)) return no(404, 'not found');
    const page = await env.ASSETS.fetch(new Request(new URL(url.pathname, url)));
    const res = new Response(url.pathname === '/' ? (await page.text()).replace('<html ', '<html data-hub ') : page.body, page);
    for (const [k, v] of Object.entries(HEADERS)) res.headers.set(k, v);
    if (url.pathname === '/') res.headers.delete('etag');
    res.headers.set('cache-control', 'no-cache');
    return res;
  },
};
