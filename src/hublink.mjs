// Connects this computer to the hub: one outgoing connection, so nothing has to
// be opened on the router. The hub can only hand over text for one of the
// agents here, in one of the folders listed in data/hub.json. It never sends a
// command, a path or a setting.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.mjs';
import { openWorkspace, workspaceDiff, commitWorkspace } from './workspace.mjs';

export const HUB_FILE = path.join(DATA_DIR, 'hub.json');
export const readHub = (file = HUB_FILE) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
export function writeHub(hub, file = HUB_FILE) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(hub, null, 2), { mode: 0o600 });
}

const PING_MS = 60_000; // answered without waking the hub
const SEND_MS = 3000;
const ALIVE_MS = 5 * 60_000;
const SAFE_ID = /^[\w-]{1,60}$/;

export class HubLink {
  constructor({ team, store, usage, hub, dir = path.join(DATA_DIR, 'hub-missions'), log = console.log, retryMs = 2000 }) {
    Object.assign(this, { team, store, usage, hub, dir, log, retryMs });
    this.workFile = path.join(dir, 'work.json');
    try { this.work = JSON.parse(fs.readFileSync(this.workFile, 'utf8')); } catch { this.work = {}; }
    this.jobs = new Map(); // running here
    this.outbox = new Map(); // finished, not yet confirmed by the hub
    this.locks = new Map();
    this.sent = new Map(); // what the hub already knows about each agent
    this.tries = 0;
    this.onChange = () => { this.timer ??= setTimeout(() => { this.timer = null; this.sync(); }, SEND_MS); };
    store.on('change', this.onChange);
    usage.on('change', this.onChange);
  }

  connect() {
    if (this.closed) return;
    const ws = this.ws = new WebSocket(`${this.hub.url.replace(/^http/, 'ws')}/link`, { headers: { authorization: `Bearer ${this.hub.token}` } });
    let pong = Date.now();
    ws.onopen = () => {
      this.tries = 0;
      this.log(`已連上中控台 ${this.hub.url}`);
      this.sent.clear();
      this.sentUsage = null;
      this.hello(true);
      for (const r of this.outbox.values()) this.send(r);
      this.sync();
    };
    ws.onmessage = ({ data }) => {
      pong = Date.now();
      if (data !== 'pong') this.receive(JSON.parse(data)).catch((e) => this.log(`中控台的工作出錯：${e.message}`));
    };
    ws.onerror = () => {};
    ws.onclose = ({ code }) => {
      clearInterval(this.ping);
      if (this.closed || ws !== this.ws) return;
      if (code === 4001) { this.log('這台電腦已經從中控台移除'); return; }
      if (code === 4000) { this.log('同一個配對在別的地方連線了，這裡先停止。每台電腦請各自配對'); return; }
      if (this.tries === 0) this.log('和中控台斷線了，會自動重連');
      this.again = setTimeout(() => this.connect(), Math.min(5 * 60_000, this.retryMs * 2 ** this.tries++) * (0.75 + Math.random() / 2));
    };
    this.ping = setInterval(() => {
      // After sleep the socket can look open while it is long dead.
      if (Date.now() - pong > PING_MS * 2.5) { ws.close(); return; }
      if (ws.readyState === 1) ws.send('ping');
    }, PING_MS);
  }

  close() {
    this.closed = true;
    clearInterval(this.ping);
    clearTimeout(this.again);
    clearTimeout(this.timer);
    this.store.off('change', this.onChange);
    this.usage.off('change', this.onChange);
    for (const c of this.jobs.values()) c.abort();
    this.ws?.close();
  }

  send(msg) {
    if (this.ws?.readyState !== 1) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  /** Who and what is here. Names of folders only: the paths stay on this computer. */
  hello(first = false) {
    const text = JSON.stringify({ type: 'hello', folders: Object.keys(this.hub.folders || {}),
      members: this.team.members.filter((m) => m.type !== 'cloud').map((m) => ({ id: m.id, name: m.name, type: m.type, pool: m.pool, skills: m.skills, canEdit: m.canEdit, available: Boolean(m.available) })) });
    if (this.ws?.readyState !== 1 || (!first && text === this.said)) return;
    this.said = text;
    this.ws.send(first ? JSON.stringify({ ...JSON.parse(text), jobs: [...this.jobs.keys(), ...this.outbox.keys()] }) : text);
  }

  /** Sends what changed since last time. */
  sync() {
    if (this.ws?.readyState !== 1) return;
    const changed = [];
    const now = new Map();
    for (const a of this.store.list()) {
      if (a.platform === 'mission') continue;
      const { id, history, events, lastSeen, since, snoozeUntil, open, ...rest } = a;
      const row = { ...rest, key: id.slice(a.platform.length + 1), open: Boolean(open) };
      const sig = JSON.stringify(row);
      const old = this.sent.get(id);
      // A sign of life now and then, so long work does not look stuck.
      if (old?.sig !== sig || (a.status === 'working' && lastSeen - old.lastSeen > ALIVE_MS)) { changed.push(row); now.set(id, { sig, lastSeen, row }); } else now.set(id, old);
    }
    const removed = [...this.sent].filter(([id]) => !now.has(id)).map(([, { row }]) => ({ platform: row.platform, key: row.key }));
    this.sent = now;
    if (changed.length || removed.length) this.send({ type: 'agents', changed, removed });
    const pools = JSON.stringify(this.usage.pools);
    const shape = pools.replace(/"updatedAt":\d+/g, '');
    if (shape !== this.sentUsage && this.send({ type: 'usage', pools: JSON.parse(pools) })) this.sentUsage = shape;
  }

  async receive(msg) {
    if (msg.type === 'job') return this.run(msg);
    if (msg.type === 'got') this.outbox.delete(msg.job);
    if (msg.type === 'cancel') { this.outbox.delete(msg.job); this.jobs.get(msg.job)?.abort(); }
    if (msg.type === 'commit') {
      const w = this.own(msg.mission);
      const error = w ? await this.alone(msg.mission, () => commitWorkspace(w, String(msg.goal))).catch((e) => e.message) : '找不到這個任務的資料夾';
      this.send({ type: 'committed', mission: msg.mission, error });
    }
  }

  own(id) { return Object.hasOwn(this.work, id) ? this.work[id] : null; }

  /** One at a time per mission, for anything that touches its folder. */
  alone(id, fn) {
    const p = (this.locks.get(id) || Promise.resolve()).then(fn, fn);
    const tail = p.catch(() => {}).then(() => { if (this.locks.get(id) === tail) this.locks.delete(id); });
    this.locks.set(id, tail);
    return p;
  }

  async workspace(id, folder) {
    const old = this.own(id);
    if (old && fs.existsSync(old.path)) return old;
    let dir = '';
    if (folder) {
      if (!Object.hasOwn(this.hub.folders || {}, folder)) throw new Error(`這台電腦沒有開放「${folder}」這個資料夾`);
      dir = this.hub.folders[folder];
    }
    const w = await openWorkspace(this.dir, id, dir);
    this.work[id] = w;
    fs.writeFileSync(this.workFile, JSON.stringify(this.work), { mode: 0o600 });
    return w;
  }

  async run({ job, mission, member: id, write, folder, prompt }) {
    if (this.jobs.has(job) || this.outbox.has(job)) return;
    const c = new AbortController();
    this.jobs.set(job, c);
    const reply = { type: 'result', job };
    try {
      if (!SAFE_ID.test(mission)) throw new Error('任務編號不對');
      const member = this.team.members.find((m) => m.id === id && m.type !== 'cloud');
      if (!member) throw new Error('這台電腦沒有這個 agent');
      if (typeof prompt !== 'string') throw new Error('沒有工作內容');
      const w = await this.alone(mission, () => this.workspace(mission, folder));
      const work = async () => {
        c.signal.throwIfAborted();
        reply.text = (await this.team.run(member, { prompt, cwd: w.path, write: write === true, signal: c.signal })).slice(0, 60_000);
        if (write === true) Object.assign(reply, { changes: await workspaceDiff(w), path: w.path, branch: w.branch });
      };
      await (write === true ? this.alone(mission, work) : work());
    } catch (e) { reply.error = e.message; }
    this.jobs.delete(job);
    if (c.signal.aborted) return;
    this.outbox.set(job, reply);
    this.send(reply);
  }
}

/** Follows data/hub.json, so pairing or adding a folder needs no restart. */
export function startHubLink(parts, file = HUB_FILE) {
  let link = null;
  const load = () => {
    const hub = readHub(file);
    if (link && hub && hub.url === link.hub.url && hub.token === link.hub.token) { link.hub = hub; link.hello(); return; }
    link?.close();
    link = null;
    if (!hub) return;
    if (typeof WebSocket === 'undefined') { console.error('連中控台需要 Node.js 22 以上，請先更新 Node.js'); return; }
    link = new HubLink({ ...parts, hub });
    link.connect();
  };
  load();
  fs.watchFile(file, { interval: 3000, persistent: false }, load);
  return { hello: () => link?.hello(), get link() { return link; }, close: () => { fs.unwatchFile(file, load); link?.close(); } };
}
