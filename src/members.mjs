// The team: who can do what, and how to hand each one a piece of work.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { DATA_DIR } from './config.mjs';

export { DEFAULT_MEMBERS, buildMembers, choose } from './plan.mjs';

function kill(child) {
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F']);
  else try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already gone */ }
}

/** Runs a command with the prompt on stdin and resolves with { code, out, err }. */
export function exec(command, args, { cwd, input = '', signal, timeout = 60 * 60_000, reap = false } = {}) {
  return new Promise((resolve, reject) => {
    const win = process.platform === 'win32';
    const env = { ...process.env, AGENT_DASHBOARD_MISSION: '1' }; // our own hooks stay quiet
    delete env.CLAUDECODE;
    const child = spawn(command, win ? args.map((a) => (/[\s"]/.test(a) ? `"${a}"` : a)) : args,
      { cwd, env, shell: win, detached: !win, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    let why = null;
    const stop = (reason) => { why ??= reason; kill(child); };
    const onAbort = () => stop('已停止');
    const timer = setTimeout(() => stop('做太久，已中止'), timeout);
    if (signal?.aborted) onAbort();
    signal?.addEventListener('abort', onAbort, { once: true });
    const end = () => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); };
    child.stdout.setEncoding('utf8').on('data', (d) => { out = (out + d).slice(-4_000_000); });
    child.stderr.setEncoding('utf8').on('data', (d) => { err = (err + d).slice(-20_000); });
    child.stdin.on('error', () => {});
    child.on('error', (e) => { end(); reject(new Error(e.code === 'ENOENT' ? `找不到 ${command} 指令` : e.message)); });
    // Some tools exit and leave helpers behind in their process group.
    if (reap) child.on('exit', () => kill(child));
    child.on('close', (code) => { end(); why ? reject(new Error(why)) : resolve({ code, out, err }); });
    child.stdin.end(input);
  });
}

const lastLine = (s) => s.trim().split('\n').at(-1)?.slice(0, 300) || '';

const RUN = {
  // Editing is limited to the mission's own folder. Commands that would need a
  // prompt are refused, because nobody is there to answer.
  async claude(m, { prompt, cwd, write, signal }) {
    const args = ['-p', '--output-format', 'json', ...(write
      ? ['--permission-mode', 'acceptEdits']
      : ['--permission-mode', 'dontAsk', '--allowedTools', 'WebSearch', '--disallowedTools', 'Edit,Write,NotebookEdit'])];
    const r = await exec(m.command || 'claude', args, { cwd, input: prompt, signal });
    let result;
    try { result = [JSON.parse(r.out)].flat().find((x) => x.type === 'result'); } catch { /* handled below */ }
    if (!result || result.is_error || typeof result.result !== 'string') throw new Error(result?.result || lastLine(r.err) || `Claude Code 結束代碼 ${r.code}`);
    return result.result;
  },
  async codex(m, { prompt, cwd, write, signal }) {
    const file = path.join(os.tmpdir(), `agent-dashboard-${crypto.randomUUID()}.txt`);
    try {
      const r = await exec(m.command || 'codex', ['exec', '--skip-git-repo-check', '--sandbox', write ? 'workspace-write' : 'read-only', '-o', file, '-'], { cwd, input: prompt, signal });
      const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
      if (r.code !== 0 || !text.trim()) throw new Error(lastLine(r.err) || `Codex 結束代碼 ${r.code}`);
      return text;
    } finally { fs.rmSync(file, { force: true }); }
  },
  // agy has no read-only switch, but unattended runs are refused any write
  // outside their workspace. So read-only work gets an empty workspace.
  async antigravity(m, { prompt, cwd, write, signal }) {
    const scratch = write ? null : path.join(DATA_DIR, 'missions', `tmp-${crypto.randomUUID()}`);
    if (scratch) fs.mkdirSync(scratch, { recursive: true });
    const content = write ? prompt : `${prompt}\n專案檔案在 ${cwd}，只能讀取，不能修改。`;
    try {
      const r = await exec(m.command || 'agy', ['--input-format', 'stream-json', '--output-format', 'stream-json', '--disable-slash-commands', '--mode', write ? 'accept-edits' : 'auto'],
        { cwd: scratch || cwd, input: `${JSON.stringify({ event: 'user', message: { content } })}\n`, signal, reap: true });
      const result = r.out.split('\n').flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }).findLast((e) => e.event === 'result')?.result;
      if (result?.status !== 'SUCCESS' || !result.response?.trim()) throw new Error(result?.error || lastLine(r.err) || `agy 結束代碼 ${r.code}`);
      return result.response;
    } finally { if (scratch) fs.rmSync(scratch, { recursive: true, force: true }); }
  },
  async command(m, { prompt, cwd, signal }) {
    const r = await exec(m.command, m.args || [], { cwd, input: prompt, signal });
    if (r.code !== 0 || !r.out.trim()) throw new Error(lastLine(r.err) || `${m.name} 結束代碼 ${r.code}`);
    return r.out;
  },
  async ollama(m, { prompt, signal }) {
    const res = await fetch(new URL('/api/chat', m.url), {
      method: 'POST', signal: AbortSignal.any([signal, AbortSignal.timeout(30 * 60_000)].filter(Boolean)),
      body: JSON.stringify({ model: m.model, stream: false, messages: [{ role: 'user', content: prompt }] }),
    });
    if (!res.ok) throw new Error(`Ollama 回應 HTTP ${res.status}`);
    return (await res.json()).message?.content || '';
  },
};

export class Team {
  constructor(members, { run = RUN, now = Date.now } = {}) {
    this.members = members;
    this.runners = run;
    this.now = now;
    this.jobs = new Map(); // work waiting for a cloud agent to collect it
  }

  /** Finds out who is really here. Cloud agents count while they keep asking for work. */
  async check() {
    await Promise.all(this.members.map(async (m) => {
      if (m.type === 'cloud') { m.available = this.now() - (m.lastPoll || 0) < 24 * 3600_000; return; }
      try {
        if (m.type === 'ollama') {
          const res = await fetch(new URL('/api/tags', m.url), { signal: AbortSignal.timeout(3000) });
          const names = ((await res.json()).models || []).map((x) => x.name);
          m.model = names.includes(m.wantModel) ? m.wantModel : m.wantModel ? null : names[0];
          m.available = Boolean(m.model);
        } else {
          const cmd = m.command || ({ claude: 'claude', codex: 'codex', antigravity: 'agy' }[m.type]);
          m.available = (await exec(cmd, m.checkArgs || ['--version'], { timeout: 15_000 })).code === 0;
        }
      } catch { m.available = false; }
    }));
  }

  run(m, job) { return m.type === 'cloud' ? this.enqueue(m, job) : this.runners[m.type](m, job); }

  enqueue(m, { prompt, signal }) {
    return new Promise((resolve, reject) => {
      const id = crypto.randomUUID().slice(0, 8);
      const done = (fn, v) => { clearTimeout(job.timer); this.jobs.delete(id); signal?.removeEventListener('abort', stop); fn(v); };
      const stop = () => done(reject, new Error('已停止'));
      const job = { id, member: m.id, prompt, claimed: false, finish: (e, text) => (e ? done(reject, new Error(e)) : done(resolve, text)) };
      job.timer = setTimeout(() => job.finish(`${m.name} 30 分鐘內沒有來領工作`), 30 * 60_000);
      signal?.addEventListener('abort', stop, { once: true });
      this.jobs.set(id, job);
    });
  }

  /** A cloud agent asks for work. */
  claim(platform) {
    const m = this.members.find((x) => x.id === platform && x.type === 'cloud');
    if (!m) throw new TypeError('unknown platform: use duet, dot or muse');
    m.lastPoll = this.now();
    m.available = true;
    const job = [...this.jobs.values()].find((j) => j.member === platform && !j.claimed);
    if (!job) return null;
    job.claimed = true;
    clearTimeout(job.timer);
    job.timer = setTimeout(() => job.finish(`${m.name} 領走工作後 6 小時沒有交件`), 6 * 3600_000);
    return { job_id: job.id, instructions: job.prompt };
  }

  submit({ platform, job_id: id, result, failed }) {
    const job = this.jobs.get(String(id));
    if (!job || job.member !== platform || !job.claimed) throw new TypeError('no such job for this platform');
    if (typeof result !== 'string' || !result.trim()) throw new TypeError('result is required');
    job.finish(failed ? result.slice(0, 300) : null, result.slice(0, 60_000));
  }
}
