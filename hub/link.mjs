// agent-hub-link: the only part open to the internet without a login. Computers
// and cloud agents come in here, each with a token; the hub checks it.
const PATHS = /^\/(?:pair|link|(?:mcp|report|task|result)(?:\/[\w-]{32})?)$/;

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    // Turned away here, so that random visitors never wake the hub.
    const token = /^Bearer [\w.-]{32,60}$/i.test(req.headers.get('authorization') || '');
    if (!PATHS.test(url.pathname)) return new Response('not found', { status: 404 });
    if (url.pathname !== '/pair' && !token && !/\/[\w-]{32}$/.test(url.pathname)) return Response.json({ error: 'token required' }, { status: 401 });
    // A token in the address moves to a header, so the hub's logs never hold it.
    // This Worker's own request logs are off for the same reason.
    const [, path, inPath] = /^(\/[a-z]+)(?:\/([\w-]{32}))?$/.exec(url.pathname);
    const inner = new Request(new URL(path, url), req);
    if (inPath) inner.headers.set('authorization', `Bearer ${inPath}`);
    inner.headers.set('x-side', 'link');
    return env.HUB.getByName('hub').fetch(inner);
  },
};
