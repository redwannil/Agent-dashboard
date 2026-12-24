// A mission: one goal, split into steps, handed out across the team, checked
// by someone from another vendor, and returned to the user as a single item.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { choose, planPrompt, stepPrompt, reviewPrompt, fixPrompt, readPlan, readReview } from './plan.mjs';
import { openWorkspace, workspaceDiff, commitWorkspace } from './workspace.mjs';

const MAX_ACTIVE = 2;
const KEEP = 60;

export class Missions extends EventEmitter {
  constructor({ team, store, usage, dir, file = null, now = Date.now }) {
    super();
    Object.assign(this, { team, store, usage, dir, file, now });
    this.list = [];
    this.xp = {};
    this.resting = [];
    this.controllers = new Map();
    if (file && fs.existsSync(file)) {
      try { ({ list: this.list, xp: this.xp, resting: this.resting = [] } = JSON.parse(fs.readFileSync(file, 'utf8'))); } catch (e) { console.error(`任務檔無法讀取，重新開始：${e.message}`); }
      for (const m of this.list.filter((x) => x.status === 'running')) this.fail(m, '儀表板關閉時任務還在進行。可以按「退回修改」接著做');
    }
  }

  save() {
    if (this.file) {
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(`${this.file}.tmp`, JSON.stringify({ list: this.list, xp: this.xp, resting: this.resting }), { mode: 0o600 });
      fs.renameSync(`${this.file}.tmp`, this.file);
    }
    this.emit('change');
  }

  get(id) { return this.list.find((m) => m.id === id); }

  left(pool) {
    const live = (this.usage?.pools[pool]?.windows || []).filter((w) => !w.resetsAt || w.resetsAt > this.now());
    return live.length ? Math.min(...live.map((w) => 100 - w.used)) : null;
  }

  /** Resting only stops new work; what is in hand is finished. */
  rest(id, on) {
    this.resting = [...this.resting.filter((x) => x !== id), ...(on ? [id] : [])];
    this.save();
  }

  load(id) { return this.list.flatMap((m) => (m.status === 'running' ? m.steps : [])).filter((s) => s.member === id && s.status === 'running').length; }

  pick(kind, extra) { return choose(kind, this.team.members.filter((m) => !this.resting.includes(m.id)), { left: (p) => this.left(p), load: (id) => this.load(id), ...extra }); }

  async create({ goal, criteria = '', dir = '', split = true }) {
    if (typeof goal !== 'string' || !goal.trim()) throw new TypeError('請寫下要完成的事');
    if (this.controllers.size >= MAX_ACTIVE) throw new TypeError(`已經有 ${MAX_ACTIVE} 個任務在跑，等一個結束再派`);
    const d = new Date(this.now());
    const id = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${crypto.randomBytes(3).toString('hex')}`;
    const m = { id, goal: goal.trim().slice(0, 8000), criteria: String(criteria || '').trim().slice(0, 4000), split: split !== false,
      createdAt: this.now(), status: 'running', steps: [], round: 0, issues: [], result: '', summary: '' };
    Object.assign(m, await openWorkspace(this.dir, id, String(dir || '').trim()));
    this.list.unshift(m);
    // Never drop a mission that is still running or waiting to be reviewed.
    this.list = this.list.filter((x, i) => i < KEEP || x.status === 'running' || this.store.get(`mission:${x.id}`)?.open);
    this.start(m, () => this.whole(m));
    return m;
  }

  start(m, work) {
    const c = new AbortController();
    this.controllers.set(m.id, c);
    m.status = 'running';
    m.error = null;
    this.tell(m, 'working', '準備派工');
    // Keeps a long step from looking like it went silent.
    const beat = setInterval(() => this.store.report({ platform: 'mission', key: m.id }), 5 * 60_000);
    work().catch((e) => {
      if (c.signal.aborted && !c.failed) this.fail(m, '你停止了這個任務', 'idle'); else this.fail(m, e.message);
    }).finally(() => { clearInterval(beat); this.controllers.delete(m.id); this.emit('change'); });
  }

  tell(m, status, message) {
    this.store.report({ platform: 'mission', key: m.id, name: '協作任務', source: 'mission', status, task: m.goal,
      activity: status === 'working' ? message : null, message: status === 'working' ? null : message });
    this.save();
  }

  fail(m, message, status = 'error') {
    m.status = status === 'idle' ? 'stopped' : 'failed';
    m.error = message;
    for (const s of m.steps) if (s.status === 'running') s.status = 'failed';
    this.tell(m, status, message);
  }

  stop(id) {
    const c = this.controllers.get(id);
    c?.abort();
    return Boolean(c);
  }

  stopAll() { for (const c of this.controllers.values()) c.abort(); }

  /** Hands one step to the best available member; on failure tries one other. */
  async doStep(m, step, job, options = {}) {
    if (!m.steps.includes(step)) m.steps.push(step);
    const tried = [];
    for (;;) {
      const signal = this.controllers.get(m.id).signal;
      signal.throwIfAborted();
      const got = this.pick(step.kind, { ...options, exclude: tried })
        || (tried.length ? null : (await this.team.check(), this.pick(step.kind, options)));
      if (!got) {
        step.status = 'failed';
        throw new Error(tried.length ? `「${step.title}」失敗：${step.error}` : `沒有 agent 能做「${step.title}」。可能都還沒接上、在休息，或用量快用完了`);
      }
      Object.assign(step, { member: got.member.id, reason: got.reason, status: 'running', startedAt: this.now(), endedAt: null });
      this.tell(m, 'working', `${got.member.name}：${step.title}`);
      try {
        const text = await this.team.run(got.member, { ...job, cwd: m.path, signal });
        const value = job.read ? job.read(text) : text;
        if (!value) throw new Error('回答的格式不對');
        Object.assign(step, { status: 'done', endedAt: this.now(), error: null, output: job.read ? '' : text.slice(0, 60_000) });
        this.save();
        return value;
      } catch (e) {
        signal.throwIfAborted();
        step.error = `${got.member.name}：${e.message}`;
        tried.push(got.member.id);
        if (tried.length >= 2) { step.status = 'failed'; throw new Error(`「${step.title}」失敗：${step.error}`); }
        this.save();
      }
    }
  }

  async whole(m) {
    let plan = null;
    if (m.split) {
      plan = await this.doStep(m, { id: 'plan', kind: 'plan', title: '拆解任務', deps: [] }, {
        read: readPlan,
        prompt: planPrompt(m),
      });
    }
    plan ||= [{ id: 's1', kind: m.source ? 'code' : 'write', title: '完成任務', detail: m.goal, deps: [] }];
    for (const s of plan) m.steps.push({ ...s, deps: s.deps.length || !m.split ? s.deps : ['plan'], status: 'todo' });
    await this.work(m);
    await this.check(m);
  }

  async work(m) {
    const running = new Map();
    const work = m.steps.filter((s) => s.status === 'todo');
    try {
      while (work.some((s) => s.status !== 'done')) {
        for (const s of work) {
          const ready = s.status === 'todo' && s.deps.every((d) => m.steps.find((x) => x.id === d)?.status === 'done');
          // Steps that edit files share one folder, so they take turns.
          if (!ready || (s.kind === 'code' && [...running.keys()].some((r) => r.kind === 'code'))) continue;
          s.status = 'running';
          running.set(s, this.doStep(m, s, { write: s.kind === 'code', prompt: stepPrompt(m, s) }).then(() => running.delete(s)));
        }
        await Promise.race(running.values());
      }
    } catch (e) {
      // One step gave up: stop its siblings before reporting.
      const c = this.controllers.get(m.id);
      if (!c.signal.aborted) { c.failed = true; c.abort(); }
      await Promise.allSettled(running.values());
      throw e;
    }
    m.result = work.at(-1).output;
  }

  /** Review, fix, review again. Two reviews at most, then the user decides. */
  async check(m) {
    let maker = m.steps.filter((s) => ['code', 'write', 'research', 'errand'].includes(s.kind) && s.status === 'done').at(-1);
    for (let i = 0; i < 2; i++) {
      m.round++;
      const n = m.round;
      const pools = [this.team.members.find((x) => x.id === maker.member)?.pool].filter(Boolean);
      const review = { id: `r${n}`, kind: 'review', title: `審查第 ${n} 次`, deps: [maker.id] };
      const changes = await workspaceDiff(m);
      const verdict = await this.doStep(m, review, {
        read: readReview,
        prompt: reviewPrompt(m, changes),
      }, { notPools: pools });
      Object.assign(m, { summary: verdict.summary, issues: verdict.issues });
      if (verdict.approved) return this.finish(m, true);
      if (i === 0) maker = await this.fix(m, maker, review, verdict.issues.filter((x) => x.must).map((x) => `- ${x.text}`).join('\n'));
    }
    return this.finish(m, false);
  }

  async fix(m, maker, after, notes) {
    const step = { id: `f${m.round}`, kind: maker.kind, title: '依意見修改', deps: [after?.id ?? m.steps.at(-1).id] };
    m.result = await this.doStep(m, step, {
      write: maker.kind === 'code',
      prompt: fixPrompt(m, maker.kind, notes),
    });
    return step;
  }

  async finish(m, approved) {
    const open = m.issues.filter((i) => i.must).length;
    m.commit = await commitWorkspace(m, m.goal);
    m.status = approved ? 'done' : 'undecided';
    this.tell(m, approved ? 'done' : 'waiting', approved ? m.summary || '完成，審查沒有發現問題' : `審了兩次仍有 ${open} 個問題，要你決定：${m.summary}`);
  }

  /** The user sends it back with a comment. */
  revise(id, note) {
    const m = this.get(id);
    if (!m) return false;
    if (typeof note !== 'string' || !note.trim()) throw new TypeError('請寫下要改什麼');
    if (this.controllers.has(id)) throw new TypeError('這個任務還在進行');
    if (this.controllers.size >= MAX_ACTIVE) throw new TypeError(`已經有 ${MAX_ACTIVE} 個任務在跑，等一個結束再派`);
    if (!fs.existsSync(m.path)) throw new TypeError('這個任務的工作資料夾已經不在了');
    this.start(m, async () => {
      const made = m.steps.filter((s) => s.kind !== 'plan' && s.kind !== 'review' && s.status === 'done').at(-1);
      const maker = made || { kind: m.source ? 'code' : 'write' };
      m.round++;
      const old = m.issues.filter((i) => i.must).map((i) => `- ${i.text}`).join('\n');
      await this.fix(m, maker, null, `使用者的意見（最優先）：\n${note.trim().slice(0, 4000)}\n${old ? `先前審查還沒解決的：\n${old}` : ''}`);
      await this.check(m);
    });
    return true;
  }

  /** Experience comes from accepted work only, so being busy earns nothing. */
  accept(id) {
    const m = this.get(id);
    if (!m || m.accepted || !['done', 'undecided'].includes(m.status)) return;
    m.accepted = true;
    for (const s of m.steps) if (s.status === 'done') this.award(s.member, s.kind === 'review' || s.kind === 'plan' ? 5 : 10, false);
    this.save();
  }

  award(member, points, save = true) {
    this.xp[member] = (this.xp[member] || 0) + points;
    if (save) this.save();
  }

  /** For the live view: long texts are left out and fetched on demand. */
  view() {
    return this.list.slice(0, 20).map(({ result, path: _p, root: _r, ...m }) => ({ ...m, goal: m.goal.slice(0, 300),
      steps: m.steps.map(({ output, detail, ...s }) => s) }));
  }
}
