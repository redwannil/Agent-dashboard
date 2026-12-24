import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { ROOT, DATA_DIR, loadConfig, loadTokens } from './config.mjs';
import { Store } from './store.mjs';
import { hookToReport } from './hooks.mjs';
import { handleMcp, externalReport } from './mcp.mjs';
import { startProbes } from './probes.mjs';
import { Usage } from './usage.mjs';
import { startCodexUsage, startAntigravityUsage } from './usage-read.mjs';
import { Team, buildMembers } from './members.mjs';
import { Missions } from './missions.mjs';
import { GitHub, startGitHub } from './github.mjs';
import { startHubLink } from './hublink.mjs';
import { seedDemo, demoTeam } from './demo.mjs';

const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/office.js': ['office.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
};
const MAX_BODY = 64 * 1024;

const same = (a, b) => {
  const h = (s) => crypto.createHash('sha256').update(String(s ?? '')).digest();
  return crypto.timingSafeEqual(h(a), h(b));
};

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY) throw Object.assign(new Error('body too large'), { code: 413 });
    chunks.push(c);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw Object.assign(new Error('invalid JSON'), { code: 400 }); }
}

export function createServer({ store, usage = new Usage(), missions = null, github = null, tokens, config, demo = false }) {
  const clients = new Set();
  const snapshot = () => JSON.stringify({
    now: Date.now(), demo, expected: config.expected, staleMinutes: config.staleMinutes,
    wipLimit: config.wipLimit, focusMinutes: config.focusMinutes, usage: usage.pools, agents: store.list(),
    missions: missions?.view() ?? [], members: (missions?.team.members ?? []).map((m) => ({
      id: m.id, name: m.name, type: m.type, pool: m.pool, available: Boolean(m.available), skills: m.skills, resting: missions.resting.includes(m.id), xp: missions.xp[m.id] || 0 })),
  });
  let pending = null;
  const push = () => {
    pending ??= setTimeout(() => {
      pending = null;
      const data = `data: ${snapshot()}\n\n`;
      for (const c of clients) c.write(data);
    }, 200);
  };
  store.on('change', push);
  usage.on('change', push);
  missions?.on('change', push);
  const beat = setInterval(() => { for (const c of clients) c.write(': ping\n\n'); }, 25_000);

  const server = http.createServer(async (req, res) => {
    const send = (code, body, headers = {}) => {
      const json = typeof body === 'object' && body !== null;
      res.writeHead(code, { 'content-type': json ? 'application/json' : 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...headers });
      res.end(json ? JSON.stringify(body) : body);
    };
    try {
      const url = new URL(req.url, 'http://localhost');
      let p = url.pathname;
      const bearer = /^Bearer (.+)$/i.exec(req.headers.authorization || '')?.[1];
      const cookie = /(?:^|;\s*)agent_dashboard=([^;]+)/.exec(req.headers.cookie || '')?.[1];
      const isAdmin = same(cookie, tokens.admin) || same(bearer, tokens.admin);
      // Some connector screens cannot send a header, so the token may sit in the path.
      const inPath = /^\/(mcp|report|task|result)\/([\w-]+)$/.exec(p);
      if (inPath) p = `/${inPath[1]}`;
      const canReport = isAdmin || same(bearer, tokens.report) || (inPath && same(inPath[2], tokens.report));

      res.setHeader('x-content-type-options', 'nosniff');
      res.setHeader('referrer-policy', 'no-referrer');
      res.setHeader('content-security-policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");

      if (['/mcp', '/report', '/hook', '/usage', '/task', '/result'].includes(p)) {
        if (!canReport) return send(401, { error: 'token required' });
        if (req.method !== 'POST') return send(405, { error: 'use POST' }, { allow: 'POST' });
        const body = await readJson(req);
        if (p === '/mcp') {
          const out = handleMcp(body, store, missions?.team);
          return out ? send(200, out) : send(202, '');
        }
        if (p === '/usage') {
          usage.set(body?.pool, body?.windows, 'statusline');
          return send(200, { ok: true });
        }
        if (p === '/task' && missions) return send(200, { task: missions.team.claim(body?.platform) });
        if (p === '/result' && missions) { missions.team.submit(body || {}); return send(200, { ok: true }); }
        if (p === '/task' || p === '/result') return send(404, { error: 'not found' });
        let report;
        if (p === '/hook') {
          const platform = url.searchParams.get('platform');
          if (!['claude-code', 'codex', 'gemini'].includes(platform)) return send(400, { error: 'unknown platform' });
          report = hookToReport(platform, body, store.get(`${platform}:${String(body?.session_id).toLowerCase()}`));
          if (!report) return send(200, { ok: true, ignored: true });
        } else report = externalReport(body);
        return send(200, { ok: true, id: store.report(report).id });
      }

      if (p === '/' && req.method === 'GET' && url.searchParams.has('token')) {
        if (!same(url.searchParams.get('token'), tokens.admin)) return send(401, '這個網址的 token 不正確。');
        res.writeHead(302, { location: '/', 'cache-control': 'no-store',
          'set-cookie': `agent_dashboard=${tokens.admin}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000` });
        return res.end();
      }
      if (STATIC[p] && req.method === 'GET') {
        if (p === '/' && !isAdmin) return send(401, '請用終端機印出的網址開啟儀表板（網址裡有登入用的 token）。');
        const [file, type] = STATIC[p];
        return send(200, fs.readFileSync(path.join(ROOT, 'public', file), 'utf8'), { 'content-type': type });
      }
      if (!p.startsWith('/api/')) return send(404, { error: 'not found' });
      if (!isAdmin) return send(401, { error: 'token required' });
      // Cookies are shared by every port on localhost, and missions start
      // programs, so another local page must not be able to post here.
      if (req.method !== 'GET' && !same(bearer, tokens.admin)) {
        let from = null;
        try { from = new URL(req.headers.origin).host; } catch { /* missing or "null" */ }
        if (from !== req.headers.host) return send(403, { error: 'wrong origin' });
      }

      if (p === '/api/stream' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
        res.write(`data: ${snapshot()}\n\n`);
        clients.add(res);
        req.on('close', () => clients.delete(res));
        return;
      }
      if (p === '/api/setup' && req.method === 'GET') {
        return send(200, { publicUrl: config.publicUrl.replace(/\/+$/, ''), port: config.port, reportToken: tokens.report, github: github?.state ?? null });
      }
      if (p === '/api/usage' && req.method === 'POST') {
        const body = await readJson(req);
        usage.set(body?.pool, body?.windows, 'manual');
        return send(200, { ok: true });
      }
      if (p === '/api/missions' && req.method === 'POST' && missions) {
        return send(200, { id: (await missions.create((await readJson(req)) || {})).id });
      }
      const ms = /^\/api\/missions\/([\w-]+)(?:\/(stop|revise))?$/.exec(p);
      if (ms && missions) {
        const m = missions.get(ms[1]);
        if (!m) return send(404, { error: 'not found' });
        if (!ms[2] && req.method === 'GET') return send(200, m);
        if (ms[2] === 'stop' && req.method === 'POST') return send(200, { ok: missions.stop(m.id) });
        if (ms[2] === 'revise' && req.method === 'POST') return send(200, { ok: missions.revise(m.id, (await readJson(req))?.note) });
      }
      const rest = /^\/api\/members\/([\w-]+)\/rest$/.exec(p);
      if (rest && req.method === 'POST' && missions) {
        if (!missions.team.members.some((m) => m.id === rest[1])) return send(404, { error: 'not found' });
        missions.rest(rest[1], (await readJson(req))?.on === true);
        return send(200, { ok: true });
      }
      const act = /^\/api\/agents\/([^/]+)\/(ack|snooze)$/.exec(p);
      if (act && req.method === 'POST') {
        const id = decodeURIComponent(act[1]);
        const a = store.get(id);
        if (act[2] === 'ack' && a?.open && missions) {
          if (a.platform === 'mission') missions.accept(id.slice('mission:'.length));
          else if (a.open.kind === 'done') missions.award(a.platform, 5);
        }
        const found = act[2] === 'ack' ? store.ack(id) : store.snooze(id, (await readJson(req))?.minutes);
        return found ? send(200, { ok: true }) : send(404, { error: 'not found' });
      }
      if (p.startsWith('/api/agents/') && req.method === 'DELETE') {
        return store.remove(decodeURIComponent(p.slice('/api/agents/'.length))) ? send(200, { ok: true }) : send(404, { error: 'not found' });
      }
      return send(404, { error: 'not found' });
    } catch (e) {
      const code = Number.isInteger(e.code) ? e.code : e instanceof TypeError ? 400 : e instanceof URIError ? 400 : e instanceof RangeError ? 429 : 500;
      if (code === 500) console.error(e);
      if (!res.headersSent) send(code, { error: code === 500 ? 'internal error' : e.message });
      else res.end();
    }
  });
  server.on('close', () => { clearInterval(beat); clearTimeout(pending); });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const demo = process.argv.includes('--demo');
  const config = loadConfig();
  const tokens = loadTokens();
  const store = new Store({ file: demo ? null : path.join(DATA_DIR, 'state.json') });
  const usage = new Usage({ file: demo ? null : path.join(DATA_DIR, 'usage.json') });
  if (demo) seedDemo(store, usage);
  const work = path.join(DATA_DIR, 'missions');
  const team = demo ? demoTeam() : new Team(buildMembers(config));
  const missions = new Missions({ team, store, usage, dir: work, file: demo ? null : path.join(DATA_DIR, 'missions.json') });
  const github = demo || config.github.enabled === false ? null : new GitHub({ store, repos: config.github.repos || [] });
  const server = createServer({ store, usage, missions, github, tokens, config, demo });
  server.on('error', (e) => {
    console.error(e.code === 'EADDRINUSE' ? `連接埠 ${config.port} 已被占用。儀表板可能已經在跑，或在 config.json 換一個 port。` : e);
    process.exit(1);
  });
  server.listen(config.port, config.host, () => {
    if (!demo) {
      startProbes(config.probes, store);
      if (github) startGitHub(github);
      const link = startHubLink({ team, store, usage });
      const check = () => team.check().then(() => { missions.emit('change'); link.hello(); });
      check();
      setInterval(check, 5 * 60_000);
      if (config.expected.some((e) => ['codex', 'dot'].includes(e))) startCodexUsage(usage);
      if (config.expected.includes('gemini')) startAntigravityUsage(usage);
    }
    store.prune();
    setInterval(() => store.prune(), 3600_000);
    console.log(`\n${demo ? '【示範資料】' : ''}Agent 儀表板已啟動，用這個網址開啟：\n\n  http://localhost:${config.port}/?token=${tokens.admin}\n`);
  });
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => {
    // Give stopped agents a moment to go away, and their state one to be saved.
    missions.stopAll();
    setTimeout(() => { store.flush(); process.exit(0); }, missions.controllers.size ? 1500 : 0);
  });
}
