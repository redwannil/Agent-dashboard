import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';

export const STATUSES = ['waiting', 'error', 'working', 'done', 'idle', 'offline'];
export const HISTORY_MS = 12 * 3600_000;
const PRUNE_MS = 24 * 3600_000;
const PRUNE_OPEN_MS = 7 * 24 * 3600_000;
const MAX_EVENTS = 40;
const MAX_AGENTS = 500;

const clip = (v, n) => {
  if (v === undefined) return undefined;
  if (v === null) return null;
  const s = String(v).replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
};
const slug = (v) => String(v ?? '').trim().toLowerCase().replace(/[^\p{L}\p{N}._-]+/gu, '-').slice(0, 80);
const safeUrl = (v) => {
  if (!v) return v;
  try {
    const u = new URL(v);
    return ['http:', 'https:'].includes(u.protocol) ? u.href : undefined;
  } catch { return undefined; }
};

export class Store extends EventEmitter {
  constructor({ file = null, now = Date.now } = {}) {
    super();
    this.file = file;
    this.now = now;
    this.agents = new Map();
    this.timer = null;
    if (file && fs.existsSync(file)) {
      try {
        for (const a of JSON.parse(fs.readFileSync(file, 'utf8'))) this.agents.set(a.id, a);
      } catch (e) {
        // Keep the unreadable file for inspection instead of overwriting it.
        fs.renameSync(file, `${file}.broken-${now()}`);
        console.error(`狀態檔無法讀取，已改名保留：${e.message}`);
      }
    }
  }

  /** Apply one status report. Fields left undefined keep their earlier value. */
  report(input) {
    const platform = slug(input.platform);
    if (!platform) throw new TypeError('platform is required');
    if (input.status !== undefined && !STATUSES.includes(input.status)) {
      throw new TypeError(`status must be one of: ${STATUSES.join(', ')}`);
    }
    const key = slug(input.key);
    const id = key ? `${platform}:${key}` : platform;
    const t = this.now();
    let a = this.agents.get(id);
    if (!a) {
      if (this.agents.size >= MAX_AGENTS) this.prune();
      if (this.agents.size >= MAX_AGENTS) throw new RangeError('too many agents');
      a = { id, platform, name: null, status: null, since: t, task: null, activity: null,
        message: null, progress: null, url: null, source: input.source || 'report', history: [], events: [] };
      this.agents.set(id, a);
    }
    const before = { status: a.status, task: a.task, message: a.message };
    const status = input.status ?? a.status ?? 'idle';
    const set = (k, v) => { if (v !== undefined) a[k] = v; };
    set('name', clip(input.name, 80));
    set('task', clip(input.task, 200));
    set('activity', clip(input.activity, 160));
    set('message', clip(input.message, 400));
    set('url', safeUrl(input.url));
    if (input.progress === null) a.progress = null;
    else if (Number.isFinite(input.progress)) a.progress = Math.max(0, Math.min(100, Math.round(input.progress)));
    if (status !== a.status) {
      a.status = status;
      a.since = t;
      a.history.push({ t, status });
    }
    a.lastSeen = t;
    const cutoff = t - HISTORY_MS;
    while (a.history.length > 1 && a.history[1].t <= cutoff) a.history.shift();
    if (a.history.length > 500) a.history.splice(0, a.history.length - 500);
    if (before.status !== a.status || before.task !== a.task || before.message !== a.message) {
      this.updateOpen(a, t);
      a.events.push({ t, status, text: (before.message !== a.message && a.message) || a.task || '' });
      if (a.events.length > MAX_EVENTS) a.events.shift();
    }
    this.changed();
    return a;
  }

  // `open` is the thing the user still has to look at. It outlives the status:
  // a result nobody has read yet stays open after its session is closed.
  updateOpen(a, t) {
    const kind = a.open?.kind;
    if (['waiting', 'error', 'done'].includes(a.status)) {
      a.open = { kind: a.status, t };
      a.snoozeUntil = null;
    } else if (a.status === 'working' || (a.status === 'idle' && kind !== 'done') || (a.status === 'offline' && kind === 'waiting')) {
      a.open = null;
      a.snoozeUntil = null;
    }
  }

  ack(id) {
    const a = this.agents.get(id);
    if (!a) return false;
    a.open = null;
    a.snoozeUntil = null;
    this.changed();
    return true;
  }

  snooze(id, minutes) {
    if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 7 * 1440) throw new TypeError('minutes is out of range');
    const a = this.agents.get(id);
    if (!a) return false;
    a.snoozeUntil = this.now() + minutes * 60_000;
    this.changed();
    return true;
  }

  get(id) { return this.agents.get(id); }

  remove(id) {
    const ok = this.agents.delete(id);
    if (ok) this.changed();
    return ok;
  }

  prune() {
    let n = 0;
    for (const a of this.agents.values()) {
      const cutoff = this.now() - (a.open ? PRUNE_OPEN_MS : PRUNE_MS);
      if (a.source !== 'probe' && a.lastSeen < cutoff) { this.agents.delete(a.id); n++; }
    }
    if (n) this.changed();
  }

  list() { return [...this.agents.values()]; }

  changed() {
    this.emit('change');
    if (this.file && !this.timer) {
      this.timer = setTimeout(() => this.flush(), 1000);
      this.timer.unref();
    }
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.list()), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
}
