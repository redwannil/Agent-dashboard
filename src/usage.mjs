// Remaining subscription usage, one pool per plan. Several agents can draw on
// the same pool (Duet and Claude Code share one Claude plan, for example).
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { exec } from './members.mjs';
import { EventEmitter } from 'node:events';

export const POOLS = ['claude', 'chatgpt', 'gemini', 'muse'];
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export class Usage extends EventEmitter {
  constructor({ file = null, now = Date.now } = {}) {
    super();
    this.file = file;
    this.now = now;
    this.pools = {};
    if (file && fs.existsSync(file)) {
      try { this.pools = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { console.error(`用量檔無法讀取，重新開始：${e.message}`); }
    }
  }

  /** windows: [{ name?, minutes, used (0-100), resetsAt (ms) }] */
  set(pool, windows, source) {
    if (!POOLS.includes(pool)) throw new TypeError('unknown pool');
    if (!Array.isArray(windows)) throw new TypeError('windows must be a list');
    const old = this.pools[pool]?.windows || [];
    const next = [];
    for (const w of windows.slice(0, 6)) {
      const used = num(w?.used);
      if (used === null) continue;
      const cur = { name: w.name ? String(w.name).slice(0, 40) : null, minutes: num(w.minutes), used: Math.max(0, Math.min(100, used)), resetsAt: num(w.resetsAt) };
      if (source === 'statusline') {
        // Every open session reports the numbers it saw last, so an idle one
        // can be behind. Usage only grows within a window: keep the newest.
        const prev = old.find((o) => o.minutes === cur.minutes);
        if (prev?.resetsAt && cur.resetsAt) {
          if (cur.resetsAt < prev.resetsAt - 60_000) { next.push(prev); continue; }
          if (Math.abs(cur.resetsAt - prev.resetsAt) <= 60_000) cur.used = Math.max(cur.used, prev.used);
        }
      }
      next.push(cur);
    }
    if (!next.length) return;
    this.pools[pool] = { windows: next, updatedAt: this.now(), source, error: null };
    this.save();
  }

  fail(pool, error) {
    if (this.pools[pool]?.error === error) return;
    this.pools[pool] = { windows: [], ...this.pools[pool], error };
    this.save();
  }

  save() {
    if (this.file) {
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.pools), { mode: 0o600 });
      fs.renameSync(`${this.file}.tmp`, this.file);
    }
    this.emit('change');
  }
}

/** Claude Code status line JSON -> windows. Absent for API-key users. */
export function claudeWindows(rateLimits) {
  return [['five_hour', 300], ['seven_day', 10_080]].flatMap(([key, minutes]) => {
    const w = rateLimits?.[key];
    return num(w?.used_percentage) === null ? [] : [{ minutes, used: w.used_percentage, resetsAt: num(w.resets_at) && w.resets_at * 1000 }];
  });
}

/** Codex app-server `account/rateLimits/read` result -> windows. */
export function codexWindows(result) {
  const main = result?.rateLimits;
  const extra = Object.entries(result?.rateLimitsByLimitId || {})
    .filter(([id]) => main && id !== (main.limitId ?? 'codex')).map(([, s]) => s);
  return [main, ...extra].flatMap((s, i) => [s?.primary, s?.secondary].filter(Boolean).map((w) => ({
    name: i ? s.limitName || s.limitId : null, minutes: w.windowDurationMins, used: w.usedPercent, resetsAt: num(w.resetsAt) && w.resetsAt * 1000,
  })));
}

/** Asks the user's own, already signed-in Codex CLI. No credential is read here. */
export function readCodexLimits({ command = 'codex', args = ['app-server'], timeout = 20_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'ignore'], shell: process.platform === 'win32' });
    let buf = '';
    const finish = (fn, v) => { clearTimeout(timer); child.kill(); fn(v); };
    const timer = setTimeout(() => finish(reject, new Error('Codex 沒有回應')), timeout);
    const send = (m) => child.stdin.write(`${JSON.stringify(m)}\n`);
    child.stdin.on('error', () => {});
    child.on('error', (e) => finish(reject, new Error(e.code === 'ENOENT' ? '這台電腦找不到 codex 指令' : e.message)));
    child.on('exit', () => finish(reject, new Error('Codex 提早結束，讀不到用量')));
    child.stdout.on('data', (d) => {
      buf += d;
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const line of lines) {
        let m;
        try { m = JSON.parse(line); } catch { continue; }
        if (m.id === 1) { send({ method: 'initialized' }); send({ id: 2, method: 'account/rateLimits/read' }); }
        if (m.id === 2) {
          if (m.error) finish(reject, new Error(/auth/i.test(m.error.message) ? 'Codex 還沒用 ChatGPT 帳號登入' : `Codex 讀不到用量：${m.error.message}`));
          else finish(resolve, codexWindows(m.result));
        }
      }
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'agent-dashboard', title: null, version: '0.1.0' } } });
  });
}

/** `agy -p /usage --output-format json` -> windows, Gemini's own models only. */
export function antigravityWindows(result) {
  return (result?.command?.data?.groups || []).flatMap((g) => g.buckets || []).flatMap((b) => {
    const minutes = { 'gemini-5h': 300, 'gemini-weekly': 10_080 }[b.id];
    return minutes && num(b.remaining_fraction) !== null
      ? [{ minutes, used: 100 - b.remaining_fraction * 100, resetsAt: Date.parse(b.reset_time) || null }] : [];
  }).sort((x, y) => x.minutes - y.minutes);
}

export async function readAntigravityLimits(command = 'agy') {
  const agy = (args) => exec(command, args, { timeout: 60_000, reap: true });
  let r;
  try {
    // Asking for usage while signed out would start a login, so check first.
    if ((await agy(['login', '--status'])).code !== 0) throw new Error('agy 還沒登入 Google 帳號');
    r = await agy(['-p', '/usage', '--output-format', 'json']);
  } catch (e) { throw new Error(/找不到/.test(e.message) ? '這台電腦找不到 agy 指令（Antigravity CLI）' : e.message); }
  let w = [];
  try { w = antigravityWindows(JSON.parse(r.out)); } catch { /* an older version */ }
  if (!w.length) throw new Error('讀不到用量。請把 agy 更新到最新版');
  return w;
}

export function startAntigravityUsage(usage, ms = 15 * 60_000) {
  const tick = () => readAntigravityLimits().then((w) => usage.set('gemini', w, 'antigravity'), (e) => usage.fail('gemini', e.message.slice(0, 200)));
  tick();
  return setInterval(tick, ms);
}

export function startCodexUsage(usage, ms = 5 * 60_000) {
  const tick = async () => {
    try {
      const w = await readCodexLimits();
      if (w.length) usage.set('chatgpt', w, 'codex'); else usage.fail('chatgpt', '這個帳號沒有回傳用量');
    } catch (e) { usage.fail('chatgpt', String(e.message).slice(0, 200)); }
  };
  tick();
  return setInterval(tick, ms);
}
