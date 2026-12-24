// The hub's one Durable Object: keeps everything, talks to the browser, the
// computers and the cloud agents, and sleeps in between.
import { DurableObject } from 'cloudflare:workers';
import { Store } from '../src/store.mjs';
import { Usage, cloudWindows } from '../src/usage.mjs';
import { DEFAULT_MEMBERS } from '../src/plan.mjs';
import { handleMcp, externalReport } from '../src/mcp.mjs';
import { Engine } from './engine.mjs';
import { Cloud } from './cloud.mjs';

const DAY = 24 * 3600_000;
const PAIR_MS = 10 * 60_000;
const OFFLINE_MS = 3 * 60_000; // a short break in the connection is not worth showing
const MAX_BODY = 256 * 1024;
// Costs the session two calls, so it is asked for only when the numbers are old.
const ASK_USAGE = '\n\n---\n交件時順便回報剩餘用量。拿不到就略過，不要另外花時間，也不要寫進 result：如果有 get_session 和 list_events 這兩個工具，先不帶參數呼叫 get_session 取得這個 session 的 id，再呼叫 list_events（kinds 填 ["rate_limit_event"]，limit 填 100），把最新一筆裡的 unifiedWindows 原樣放進 submit_result 的 usage。';
const CLOUD = DEFAULT_MEMBERS.filter((m) => m.type === 'cloud').map((m) => m.id);

const b64 = (bytes) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
const secret = (n = 24) => b64(crypto.getRandomValues(new Uint8Array(n)));
const sha = async (s) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(s ?? ''))));
const same = async (a, b) => crypto.subtle.timingSafeEqual(await sha(a), await sha(b));
const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : undefined);
const json = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
class Refused extends Error { constructor(status, message) { super(message); this.status = status; } }

async function readJson(req) {
  const text = await req.text();
  if (text.length > MAX_BODY) throw new Refused(413, 'body too large');
  try { return JSON.parse(text || '{}'); } catch { throw new Refused(400, 'invalid JSON'); }
}

export class Hub extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID');
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    const rows = this.sql.exec('SELECT k, v FROM kv').toArray().map(({ k, v }) => [k, JSON.parse(v)]);
    const of = (prefix) => rows.filter(([k]) => k.startsWith(prefix)).map(([, v]) => v);
    this.meta = { xp: {}, polls: {}, reportToken: null, pair: null, ...rows.find(([k]) => k === 'meta')?.[1] };
    if (!this.meta.reportToken) { this.meta.reportToken = secret(); this.put('meta', this.meta); }
    this.devices = new Map(of('d:').map((d) => [d.id, d]));
    this.store = new Store();
    for (const a of of('a:')) this.store.agents.set(a.id, a);
    this.usage = new Usage();
    this.usage.pools = rows.find(([k]) => k === 'usage')?.[1] || {};
    this.usage.on('change', () => { this.put('usage', this.usage.pools); this.changed(); });
    this.cloud = new Cloud(this, rows.find(([k]) => k === 'cloud')?.[1]);
    this.engine = new Engine({
      missions: of('m:').sort((a, b) => b.createdAt - a.createdAt),
      members: () => this.members(),
      device: (id) => { const d = this.devices.get(id); return d && { name: d.name, online: this.online(id) }; },
      left: (pool) => {
        const live = (this.usage.pools[pool]?.windows || []).filter((w) => !w.resetsAt || w.resetsAt > Date.now());
        return live.length ? Math.min(...live.map((w) => 100 - w.used)) : null;
      },
      isOpen: (id) => Boolean(this.store.get(`mission:${id}`)?.open),
      send: (id, msg) => this.sendTo(id, msg),
      tell: (m, status, message) => {
        this.report({ platform: 'mission', key: m.id, name: '協作任務', source: 'mission', status, task: m.goal,
          activity: status === 'working' ? message : null, message: status === 'working' ? null : message });
        this.engine.save(m);
      },
      save: (m) => { this.put(`m:${m.id}`, m); this.changed(); },
      drop: (id) => this.del(`m:${id}`),
      award: (member, points) => { this.meta.xp[member] = (this.meta.xp[member] || 0) + points; this.put('meta', this.meta); },
    });
  }

  // --- storage and live view ------------------------------------------------
  put(k, v) { this.sql.exec('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v', k, JSON.stringify(v)); }
  del(k) { this.sql.exec('DELETE FROM kv WHERE k = ?', k); }

  report(input, extra) {
    const a = this.store.report(input);
    if (extra) Object.assign(a, extra);
    this.put(`a:${a.id}`, a);
    this.changed();
    return a;
  }

  forget(id) {
    if (!this.store.remove(id)) return false;
    this.del(`a:${id}`);
    this.changed();
    return true;
  }

  /** Several changes in a row become one update for the browser. */
  changed() {
    this.timer ??= setTimeout(() => {
      this.timer = null;
      const ui = this.ctx.getWebSockets('ui');
      if (!ui.length) return;
      const text = this.snapshot();
      for (const ws of ui) { try { ws.send(text); } catch { /* closing */ } }
    }, 200);
  }

  snapshot() {
    return JSON.stringify({ now: Date.now(), hub: true, expected: [], staleMinutes: { default: 20, duet: 60, dot: 60, muse: 60, mission: 1e6 }, wipLimit: 4, focusMinutes: 25,
      usage: this.usage.pools, agents: this.store.list(), missions: this.engine.view(),
      members: this.members().map((m) => ({ id: m.id, name: m.name, type: m.type, pool: m.pool, available: m.available, skills: m.skills, resting: m.resting, xp: this.meta.xp[m.id] || 0 })),
      cloud: this.cloud.view(), devices: [...this.devices.values()].map((d) => ({ id: d.id, name: d.name, online: this.online(d.id), lastSeen: d.lastSeen, folders: d.folders, members: d.members.filter((m) => m.available).map((m) => m.name) })) });
  }

  async schedule() {
    const gone = [...this.devices.values()].filter((d) => d.goneAt && !d.shownOffline).map((d) => d.goneAt + OFFLINE_MS);
    if (this.cloud.fresh()) this.ctx.waitUntil(this.cloud.work().then(() => this.schedule()));
    const at = Math.min(this.engine.nextDeadline() ?? Infinity, this.cloud.nextAt(), ...gone, this.store.agents.size || this.engine.active.length ? Date.now() + DAY / 2 : Infinity);
    if (at === Infinity) return;
    const cur = await this.ctx.storage.getAlarm();
    // A far-off clean-up must not be pushed back forever, nor written each time.
    if (cur === null || at < cur - 1000) await this.ctx.storage.setAlarm(Math.max(at, Date.now() + 1000));
  }

  async alarm() {
    const now = Date.now();
    for (const d of this.devices.values()) {
      if (!d.goneAt || d.shownOffline || d.goneAt + OFFLINE_MS > now || this.online(d.id)) continue;
      d.shownOffline = true;
      this.put(`d:${d.id}`, d);
      for (const a of this.store.list()) {
        if (a.device === d.name && a.id.includes(`:${d.id}.`) && ['working', 'waiting', 'idle'].includes(a.status)) this.report({ platform: a.platform, key: a.id.slice(a.platform.length + 1), status: 'offline', activity: null, message: `${d.name} 離線了` });
      }
    }
    this.engine.tick();
    await this.cloud.work();
    await this.cloud.follow();
    const before = [...this.store.agents.keys()];
    this.store.prune();
    for (const id of before) if (!this.store.agents.has(id)) this.del(`a:${id}`);
    this.changed();
    await this.schedule();
  }

  // --- the team ---------------------------------------------------------------
  online(id) { return this.ctx.getWebSockets(`d:${id}`).some((ws) => ws.readyState === WebSocket.OPEN && ws.deserializeAttachment()?.ready); }

  members() {
    const out = new Map(DEFAULT_MEMBERS.map((m) => [m.id, { ...m, devices: [] }]));
    for (const d of this.devices.values()) {
      const on = this.online(d.id);
      for (const m of d.members) {
        if (!out.has(m.id)) out.set(m.id, { ...m, devices: [] });
        if (on && m.available) out.get(m.id).devices.push(d.id);
      }
    }
    for (const m of this.cloud.members()) out.set(m.id, m);
    return [...out.values()].map((m) => ({ ...m, resting: Boolean(this.meta.resting?.includes(m.id)), available: m.wake ? true : m.type === 'cloud' ? Date.now() - (this.meta.polls[m.id] || 0) < DAY : m.devices.length > 0 }));
  }

  team = {
    claim: (platform) => {
      if (platform === 'claude-cloud') {
        const job = this.engine.claim(platform);
        if (job && !(this.usage.pools.claude?.updatedAt > Date.now() - 10 * 60_000)) job.instructions += ASK_USAGE;
        return job;
      }
      if (!CLOUD.includes(platform)) throw new TypeError(`unknown platform: use ${CLOUD.join(', ')}`);
      this.meta.polls[platform] = Date.now();
      this.put('meta', this.meta);
      return this.engine.claim(platform);
    },
    submit: (r) => this.engine.submit(r || {}),
  };

  // --- requests. `x-side` is always set by our own two Workers. ----------------
  async fetch(req) {
    const url = new URL(req.url);
    try {
      const res = await (req.headers.get('x-side') === 'ui' ? this.ui(req, url) : this.link(req, url));
      await this.schedule();
      return res;
    } catch (e) {
      if (e instanceof Refused) return json({ error: e.message }, e.status);
      if (e instanceof TypeError || e instanceof RangeError) return json({ error: e.message }, 400);
      console.error(JSON.stringify({ message: 'request failed', path: url.pathname.split('/').slice(0, 3).join('/'), error: String(e?.stack || e) }));
      return json({ error: 'internal error' }, 500);
    }
  }

  socket(tag, attachment) {
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [tag]);
    server.serializeAttachment(attachment);
    return { server, res: new Response(null, { status: 101, webSocket: client }) };
  }

  async ui(req, url) {
    const p = url.pathname;
    const post = req.method === 'POST';
    if (p === '/api/live' && req.headers.get('upgrade') === 'websocket') {
      const { server, res } = this.socket('ui', { ui: true });
      server.send(this.snapshot());
      return res;
    }
    if (p === '/api/setup' && req.method === 'GET') return json({ publicUrl: req.headers.get('x-link-url'), reportToken: this.meta.reportToken, github: null });
    if (p === '/api/cloud' && post) { await this.cloud.set(await readJson(req)); return json({ ok: true }); }
    if (p === '/api/pair' && post) {
      const abc = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';
      const code = [...crypto.getRandomValues(new Uint8Array(10))].map((n) => abc[n % abc.length]).join('');
      this.meta.pair = { hash: b64(await sha(code)), until: Date.now() + PAIR_MS, tries: 0 };
      this.put('meta', this.meta);
      return json({ code, minutes: PAIR_MS / 60_000, url: req.headers.get('x-link-url') });
    }
    if (p === '/api/usage' && post) {
      const body = await readJson(req);
      this.usage.set(body.pool, body.windows, 'manual');
      return json({ ok: true });
    }
    if (p === '/api/missions' && post) {
      const body = await readJson(req);
      let where = {};
      if (String(body.folder).startsWith('gh:')) {
        const repo = body.folder.slice(3);
        if (!this.cloud.repos.includes(repo)) throw new TypeError('這個專案沒有開放給雲端 agent');
        where = { repo };
      } else if (body.folder) {
        const [id, ...rest] = String(body.folder).split('/');
        const folder = rest.join('/');
        if (!this.devices.get(id)?.folders.includes(folder)) throw new TypeError('找不到這個資料夾');
        where = { device: id, folder };
      }
      return json({ id: this.engine.create({ goal: body.goal, criteria: body.criteria, split: body.split, ...where }).id });
    }
    const ms = /^\/api\/missions\/([\w-]+)(?:\/(stop|revise))?$/.exec(p);
    if (ms) {
      const m = this.engine.get(ms[1]);
      if (!m) throw new Refused(404, 'not found');
      if (!ms[2] && req.method === 'GET') return json({ ...m, deviceName: this.devices.get(m.device)?.name });
      if (ms[2] === 'stop' && post) return json({ ok: this.engine.stop(m.id) });
      if (ms[2] === 'revise' && post) return json({ ok: this.engine.revise(m.id, (await readJson(req)).note) });
    }
    // Resting only stops new work: settings stay, and what is in hand is finished.
    const rest = /^\/api\/members\/([\w-]+)\/rest$/.exec(p);
    if (rest && post) {
      if (!this.members().some((m) => m.id === rest[1])) throw new Refused(404, 'not found');
      const others = (this.meta.resting || []).filter((id) => id !== rest[1]);
      this.meta.resting = (await readJson(req)).on === true ? [...others, rest[1]] : others;
      this.put('meta', this.meta);
      this.engine.advanceAll();
      this.changed();
      return json({ ok: true });
    }
    const act = /^\/api\/agents\/([^/]+)(?:\/(ack|snooze))?$/.exec(p);
    if (act) {
      const id = decodeURIComponent(act[1]);
      const a = this.store.get(id);
      if (!a) throw new Refused(404, 'not found');
      if (!act[2] && req.method === 'DELETE') return json({ ok: this.forget(id) });
      if (act[2] && post) {
        if (act[2] === 'ack' && a.open) {
          if (a.platform === 'mission') this.engine.accept(id.slice('mission:'.length));
          else if (a.open.kind === 'done') this.engine.award(a.platform, 5);
        }
        if (act[2] === 'ack') this.store.ack(id); else this.store.snooze(id, (await readJson(req)).minutes);
        this.put(`a:${id}`, a);
        this.changed();
        return json({ ok: true });
      }
    }
    const dev = /^\/api\/devices\/([\w-]+)$/.exec(p);
    if (dev && req.method === 'DELETE') {
      if (!this.devices.delete(dev[1])) throw new Refused(404, 'not found');
      this.del(`d:${dev[1]}`);
      for (const ws of this.ctx.getWebSockets(`d:${dev[1]}`)) ws.close(4001, 'removed');
      for (const a of this.store.list()) if (a.id.includes(`:${dev[1]}.`)) this.forget(a.id);
      this.changed();
      return json({ ok: true });
    }
    throw new Refused(404, 'not found');
  }

  async link(req, url) {
    const bearer = /^Bearer (.+)$/i.exec(req.headers.get('authorization') || '')?.[1];
    if (url.pathname === '/pair' && req.method === 'POST') return this.pair(await readJson(req));
    if (url.pathname === '/link' && req.headers.get('upgrade') === 'websocket') {
      const [id, token] = String(bearer).split('.');
      const d = this.devices.get(id);
      if (!d || !(await same(b64(await sha(token)), d.hash))) throw new Refused(401, 'token required');
      for (const old of this.ctx.getWebSockets(`d:${id}`)) old.close(4000, 'replaced');
      return this.socket(`d:${id}`, { device: id }).res;
    }
    // Some connector screens cannot send a header, so the token may sit in the path.
    const m = /^\/(mcp|report|task|result)(?:\/([\w-]+))?$/.exec(url.pathname);
    if (!m) throw new Refused(404, 'not found');
    if (!(await same(m[2] || bearer, this.meta.reportToken))) throw new Refused(401, 'token required');
    if (req.method !== 'POST') return new Response('use POST', { status: 405, headers: { allow: 'POST' } });
    const body = await readJson(req);
    if (m[1] === 'mcp') {
      const out = handleMcp(body, { report: (r) => this.outside(r) }, this.team);
      if (body?.method === 'tools/call') this.takeUsage(body.params?.arguments?.usage);
      return out ? json(out) : new Response(null, { status: 202 });
    }
    this.takeUsage(body?.usage);
    if (m[1] === 'task') return json({ task: this.team.claim(body.platform) });
    if (m[1] === 'result') { this.team.submit(body); return json({ ok: true }); }
    return json({ ok: true, id: this.outside(externalReport(body)).id });
  }

  /** A cloud session of Claude Code knows what is left of the plan. */
  takeUsage(u) {
    const w = u && cloudWindows(u);
    if (!w?.length) return;
    this.usage.set('claude', w, 'cloud');
    this.engine.advanceAll();
  }

  /** Reports from outside may not pose as a mission. */
  outside(r) {
    if (String(r.platform).trim().toLowerCase() === 'mission') throw new TypeError('platform is reserved');
    return this.report(r);
  }

  async pair({ code, name }) {
    const p = this.meta.pair;
    const ok = p && p.until > Date.now() && await same(b64(await sha(String(code).trim().toUpperCase())), p.hash);
    if (!ok) {
      if (p && ++p.tries >= 10) this.meta.pair = null;
      if (p) this.put('meta', this.meta);
      throw new Refused(403, '配對碼不對，或已經過期。請在中控台重新產生');
    }
    if (this.meta.pair !== p) throw new Refused(403, '配對碼已經用過'); // two at once
    this.meta.pair = null;
    const token = secret();
    const d = { id: crypto.randomUUID().slice(0, 8), name: str(name, 40)?.trim() || '電腦', hash: b64(await sha(token)), folders: [], members: [], lastSeen: Date.now(), goneAt: null };
    this.devices.set(d.id, d);
    this.put('meta', this.meta);
    this.put(`d:${d.id}`, d);
    this.changed();
    return json({ token: `${d.id}.${token}`, name: d.name });
  }

  // --- computers ----------------------------------------------------------------
  sendTo(id, msg) {
    for (const ws of this.ctx.getWebSockets(`d:${id}`)) { try { ws.send(JSON.stringify(msg)); } catch { /* it will ask again when it is back */ } }
  }

  async webSocketMessage(ws, text) {
    const { device } = ws.deserializeAttachment() || {};
    const d = this.devices.get(device);
    if (!d || typeof text !== 'string') return;
    let msg;
    try { msg = JSON.parse(text); } catch { return; }
    try {
      // It counts as online once it has said which jobs it still has.
      if (msg?.type === 'hello' && msg.jobs) ws.serializeAttachment({ device, ready: true });
      this.fromDevice(d, msg);
    } catch (e) { console.error(JSON.stringify({ message: 'device message failed', type: msg?.type, error: String(e?.stack || e) })); }
    await this.schedule();
  }

  fromDevice(d, msg) {
    const list = (v, n) => (Array.isArray(v) ? v.slice(0, n) : []);
    if (msg.type === 'hello') {
      Object.assign(d, { lastSeen: Date.now(), goneAt: null, shownOffline: false,
        folders: list(msg.folders, 50).map((f) => String(f).slice(0, 80)),
        members: list(msg.members, 30).filter((m) => m?.id && m.type !== 'cloud').map((m) => ({ id: String(m.id).slice(0, 40), name: String(m.name).slice(0, 40), type: String(m.type), pool: m.pool ?? null, skills: m.skills || {}, canEdit: m.canEdit === true, available: m.available === true })) });
      this.put(`d:${d.id}`, d);
      this.changed();
      if (msg.jobs) this.engine.deviceBack(d.id, list(msg.jobs, 50)); else this.engine.advanceAll();
    } else if (msg.type === 'agents') {
      for (const a of list(msg.changed, 200)) this.mirror(d, a);
      for (const { platform, key } of list(msg.removed, 200)) this.forget(this.idOf(d, platform, key));
    } else if (msg.type === 'usage') {
      for (const [pool, u] of Object.entries(msg.pools || {})) {
        const mine = this.usage.pools[pool];
        if (u.windows?.length && (!mine?.updatedAt || u.updatedAt > mine.updatedAt)) {
          this.usage.set(pool, u.windows, u.source);
          this.usage.pools[pool].updatedAt = Math.min(Date.now(), u.updatedAt);
          this.put('usage', this.usage.pools);
        } else if (u.error && !mine?.windows.length) this.usage.fail(pool, String(u.error).slice(0, 200));
      }
      this.engine.advanceAll();
    } else if (msg.type === 'result') {
      this.engine.finishJob(msg.job, { text: str(msg.text, 60_000), error: str(msg.error, 400) || null, changes: str(msg.changes, 81_000), path: str(msg.path, 500), branch: str(msg.branch, 80) }, d.id);
      this.sendTo(d.id, { type: 'got', job: msg.job });
    } else if (msg.type === 'committed') this.engine.committed(msg.mission, d.id, str(msg.error, 400));
  }

  /** The GitHub follower's view of the store: it may only clear what it added. */
  github = {
    report: (r) => this.report(r, { hub: true }),
    list: () => this.store.list().filter((a) => a.hub),
    remove: (id) => this.forget(id),
  };

  keyOf(d, a) { return a.source === 'github' ? a.key : `${d.id}.${a.key || 'main'}`; }
  idOf(d, platform, key) {
    const one = `${platform}:${d.id}.${key || 'main'}`.toLowerCase();
    return this.store.get(one) ? one : `${platform}:${key}`.toLowerCase();
  }

  /** The hub keeps its own list of what the user has dealt with. */
  mirror(d, a) {
    if (!a || a.platform === 'mission') return;
    const key = this.keyOf(d, a);
    const isNew = !this.store.get(`${a.platform}:${key}`.toLowerCase());
    const r = this.report({ platform: a.platform, key, name: a.name, status: a.status, task: a.task, activity: a.activity, message: a.message, progress: a.progress, url: a.url,
      source: ['hook', 'github', 'probe', 'report'].includes(a.source) ? a.source : 'report' }, a.source === 'github' ? {} : { device: d.name });
    if (isNew && !a.open && r.open) { this.store.ack(r.id); this.put(`a:${r.id}`, r); }
  }

  async webSocketClose(ws) { await this.gone(ws); }
  async webSocketError(ws) { await this.gone(ws); }
  async gone(ws) {
    const { device } = ws.deserializeAttachment() || {};
    const d = this.devices.get(device);
    if (!d || this.ctx.getWebSockets(`d:${device}`).some((x) => x !== ws && x.readyState === WebSocket.OPEN)) return;
    Object.assign(d, { goneAt: Date.now(), lastSeen: Date.now() });
    this.put(`d:${d.id}`, d);
    this.engine.deviceGone(d.id);
    this.changed();
    await this.schedule();
  }
}
