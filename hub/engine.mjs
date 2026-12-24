// Missions for the hub. Same idea as src/missions.mjs, but nothing here waits:
// the hub can be put to sleep at any time, so every step is saved and the next
// one starts when an answer, a returning computer or a deadline wakes it up.
import { choose, planPrompt, stepPrompt, reviewPrompt, fixPrompt, readPlan, readReview } from '../src/plan.mjs';

const MIN = 60_000;
const MAX_ACTIVE = 5;
const KEEP = 30;
const TIME = { claim: 30 * MIN, cloud: 6 * 60 * MIN, device: 90 * MIN, gone: 10 * MIN, wake: 15 * MIN, woken: 2 * 60 * MIN };
const WORK = ['code', 'write', 'research', 'errand'];

export class Engine {
  /**
   * members(): the team, each with `devices` (ids of computers online that have it)
   * device(id): { name, online } or undefined
   * send(deviceId, message), tell(mission, status, message), save(mission), drop(id)
   */
  constructor({ missions = [], members, device, left, isOpen = () => false, send, tell, save, drop = () => {}, award = () => {}, now = Date.now, id = () => crypto.randomUUID() }) {
    Object.assign(this, { missions, members, device, left, isOpen, send, tell, save, drop, award, now, id });
  }

  get(id) { return this.missions.find((m) => m.id === id); }
  get active() { return this.missions.filter((m) => m.status === 'running'); }
  get running() { return this.active.flatMap((m) => m.steps.filter((s) => s.status === 'running').map((s) => ({ m, s }))); }
  load(member) { return this.running.filter(({ s }) => s.member === member).length; }

  create({ goal, criteria = '', split = true, device = null, folder = null, repo = null }) {
    if (typeof goal !== 'string' || !goal.trim()) throw new TypeError('請寫下要完成的事');
    this.room();
    const m = {
      id: `${new Date(this.now()).toISOString().slice(0, 10).replaceAll('-', '')}-${this.id().slice(0, 6)}`,
      goal: goal.trim().slice(0, 8000), criteria: String(criteria || '').trim().slice(0, 4000), split: split !== false,
      createdAt: this.now(), status: 'running', steps: [], round: 0, reviews: 0, issues: [], result: '', summary: '', changes: '',
      device, folder, repo, source: folder || repo };
    m.steps.push(m.split ? { id: 'plan', kind: 'plan', title: '拆解任務', deps: [], status: 'todo' }
      : { id: 's1', kind: folder || repo ? 'code' : 'write', title: '完成任務', detail: m.goal, deps: [], status: 'todo' });
    this.missions.unshift(m);
    for (const old of this.missions.slice(KEEP)) {
      if (old.status === 'running' || this.isOpen(old.id)) continue;
      this.missions.splice(this.missions.indexOf(old), 1);
      this.drop(old.id);
    }
    this.advance(m);
    return m;
  }

  room() { if (this.active.length >= MAX_ACTIVE) throw new TypeError(`已經有 ${MAX_ACTIVE} 個任務在跑，等一個結束再派`); }

  /** Starts whatever can start now. Safe to call at any time. */
  advance(m) {
    if (m.status !== 'running') return;
    for (const s of m.steps.filter((x) => x.status === 'todo')) {
      const ready = s.deps.every((d) => m.steps.find((x) => x.id === d)?.status === 'done');
      // Steps that edit files share one folder, so they take turns.
      if (!ready || (s.kind === 'code' && m.steps.some((x) => x.kind === 'code' && x.status === 'running'))) continue;
      this.dispatch(m, s);
      if (m.status !== 'running') return;
    }
    if (!m.steps.some((s) => ['todo', 'running'].includes(s.status))) return this.next(m);
    this.save(m);
  }

  advanceAll() { for (const m of this.active) this.advance(m); }

  dispatch(m, s) {
    const tried = s.tried || [];
    const tied = s.kind === 'code' && m.device; // the files are on that computer
    const can = (x) => {
      if (x.resting) return false;
      if (tied) return Boolean(x.devices?.includes(m.device));
      if (x.wake === 'codex' && !m.repo) return false; // it works through a pull request
      if (s.kind === 'code' && Boolean(m.repo) !== Boolean(x.wake)) return false;
      return x.available;
    };
    const team = this.members().map((x) => ({ ...x, available: can(x) }));
    const maker = s.kind === 'review' && m.steps.filter((x) => WORK.includes(x.kind) && x.status === 'done').at(-1);
    const notPools = maker ? [team.find((x) => x.id === maker.member)?.pool].filter(Boolean) : [];
    const got = choose(s.kind, team, { left: this.left, load: (id) => this.load(id), exclude: tried, notPools });
    if (!got) {
      if (tried.length) return this.fail(m, `「${s.title}」失敗：${s.error}`);
      const d = tied && this.device(m.device);
      return this.tell(m, 'working', tied && !d?.online ? `「${s.title}」等 ${d?.name || '那台電腦'} 開機` : `「${s.title}」等能做的 agent 上線、休息完，或用量重置`);
    }
    const { member, reason } = got;
    let device = null;
    if (member.type !== 'cloud') {
      const busy = (id) => this.running.filter((r) => r.s.job.device === id).length;
      device = tied || [...member.devices].sort((a, b) => (b === m.device) - (a === m.device) || busy(a) - busy(b))[0];
    }
    const where = device && this.device(device)?.name;
    Object.assign(s, { member: member.id, reason: where ? `${reason}，在 ${where}` : reason, status: 'running', startedAt: this.now(), endedAt: null,
      job: { id: this.id(), device, claimed: false, wake: member.wake || null, deadline: this.now() + (device ? TIME.device : member.wake ? TIME.wake : TIME.claim) } });
    if (s.kind === 'code' && device) m.device = device;
    this.tell(m, 'working', `${member.name}：${s.title}`);
    if (device) {
      this.send(device, { type: 'job', job: s.job.id, mission: m.id, member: member.id, write: s.kind === 'code',
        folder: device === m.device ? m.folder : null, prompt: this.prompt(m, s) });
    }
  }

  prompt(m, s) {
    if (s.kind === 'plan') return planPrompt(m);
    if (s.kind === 'review') return reviewPrompt(m, m.changes);
    return s.notes ? fixPrompt(m, s.kind, s.notes) : stepPrompt(m, s);
  }

  /** An answer came in. Returns false when nobody is waiting for it any more. */
  finishJob(job, { text = '', error = null, changes, path, branch } = {}, device = null) {
    const hit = this.running.find(({ s }) => s.job.id === job && s.job.device === device);
    if (!hit) return false;
    const { m, s } = hit;
    let value = null;
    if (!error) {
      value = s.kind === 'plan' ? readPlan(text) : s.kind === 'review' ? readReview(text) : text.trim() && text;
      if (!value) error = '回答的格式不對';
    }
    if (error) { this.retry(m, s, String(error).slice(0, 300)); return true; }
    Object.assign(s, { status: 'done', endedAt: this.now(), error: null, output: '' });
    if (s.kind === 'plan') for (const x of value) m.steps.push({ ...x, deps: x.deps.length ? x.deps : ['plan'], status: 'todo' });
    else if (s.kind === 'review') { m.summary = value.summary; m.issues = value.issues; } else s.output = value.slice(0, 40_000);
    if (s.kind === 'code') Object.assign(m, { changes: String(changes || '').slice(0, 81_000), path: path || m.path, branch: branch || m.branch || null });
    this.advance(m);
    return true;
  }

  retry(m, s, error) {
    const name = this.members().find((x) => x.id === s.member)?.name || s.member;
    s.error = `${name}：${error}`;
    s.tried = [...(s.tried || []), s.member];
    s.status = 'todo';
    if (s.tried.length >= 2) return this.fail(m, `「${s.title}」失敗：${s.error}`);
    this.advance(m);
  }

  /** Everything handed out is back: review, fix, review again, then the user. */
  next(m) {
    const last = m.steps.at(-1);
    const add = (step) => { m.steps.push({ ...step, deps: [last.id], status: 'todo' }); this.advance(m); };
    if (last.kind !== 'review') {
      m.result = last.output;
      m.reviews++;
      m.round++;
      return add({ id: `r${m.round}`, kind: 'review', title: `審查第 ${m.round} 次` });
    }
    const must = m.issues.filter((i) => i.must);
    if (!must.length) return this.finish(m, true);
    if (m.reviews >= 2) return this.finish(m, false);
    const maker = m.steps.filter((s) => WORK.includes(s.kind) && s.status === 'done').at(-1);
    add({ id: `f${m.round}`, kind: maker.kind, title: '依意見修改', notes: must.map((x) => `- ${x.text}`).join('\n') });
  }

  finish(m, approved) {
    m.status = approved ? 'done' : 'undecided';
    m.commitPending = Boolean(m.branch);
    for (const s of m.steps) s.output = ''; // m.result keeps what matters
    if (m.branch) this.send(m.device, { type: 'commit', mission: m.id, goal: m.goal });
    this.tell(m, approved ? 'done' : 'waiting', approved ? m.summary || '完成，審查沒有發現問題'
      : `審了兩次仍有 ${m.issues.filter((i) => i.must).length} 個問題，要你決定：${m.summary}`);
    this.save(m);
  }

  fail(m, message, status = 'error') {
    m.status = status === 'idle' ? 'stopped' : 'failed';
    m.error = message;
    for (const s of m.steps) {
      if (s.status === 'running' && s.job.device) this.send(s.job.device, { type: 'cancel', job: s.job.id });
      if (['running', 'todo'].includes(s.status)) s.status = 'failed';
    }
    this.tell(m, status, message);
    this.save(m);
  }

  stop(id) {
    const m = this.get(id);
    if (m?.status !== 'running') return false;
    this.fail(m, '你停止了這個任務', 'idle');
    return true;
  }

  /** The user sends it back with a comment. */
  revise(id, note) {
    const m = this.get(id);
    if (!m) return false;
    if (typeof note !== 'string' || !note.trim()) throw new TypeError('請寫下要改什麼');
    if (m.status === 'running') throw new TypeError('這個任務還在進行');
    this.room();
    const kind = m.steps.filter((s) => WORK.includes(s.kind) && s.status === 'done').at(-1)?.kind || (m.source ? 'code' : 'write');
    const old = m.issues.filter((i) => i.must).map((i) => `- ${i.text}`).join('\n');
    m.round++;
    Object.assign(m, { status: 'running', error: null, reviews: 0, accepted: false });
    m.steps.push({ id: `f${m.round}`, kind, title: '依意見修改', deps: [], status: 'todo',
      notes: `使用者的意見（最優先）：\n${note.trim().slice(0, 4000)}\n${old ? `先前審查還沒解決的：\n${old}` : ''}` });
    this.advance(m);
    return true;
  }

  /** Experience comes from accepted work only, so being busy earns nothing. */
  accept(id) {
    const m = this.get(id);
    if (!m || m.accepted || !['done', 'undecided'].includes(m.status)) return;
    m.accepted = true;
    for (const s of m.steps) if (s.status === 'done') this.award(s.member, ['review', 'plan'].includes(s.kind) ? 5 : 10);
    this.save(m);
  }

  // --- computers and cloud agents ------------------------------------------
  /** A computer is back and says which jobs it still knows. */
  deviceBack(id, known) {
    const mine = this.running.filter(({ s }) => s.job.device === id);
    for (const job of known) if (!mine.some(({ s }) => s.job.id === job)) this.send(id, { type: 'cancel', job });
    for (const { m, s } of mine) {
      if (s.status !== 'running') continue; // its mission failed a moment ago
      if (known.includes(s.job.id)) { s.job.deadline = s.startedAt + TIME.device; this.save(m); continue; }
      s.lost = (s.lost || 0) + 1;
      if (s.lost >= 3) this.retry(m, s, '電腦端的程式一直中斷');
      else { s.status = 'todo'; this.advance(m); }
    }
    for (const m of this.missions) if (m.commitPending && m.device === id) this.send(id, { type: 'commit', mission: m.id, goal: m.goal });
    this.advanceAll();
  }

  /** Work that does not need that computer's files may move elsewhere soon. */
  deviceGone(id) {
    for (const { m, s } of this.running) {
      if (s.job.device !== id || s.kind === 'code') continue;
      s.job.deadline = Math.min(s.job.deadline, this.now() + TIME.gone);
      this.save(m);
    }
  }

  committed(id, device, error) {
    const m = this.get(id);
    if (!m?.commitPending || m.device !== device) return;
    m.commitPending = false;
    m.commit = error ? String(error).slice(0, 400) : null;
    this.save(m);
  }

  claim(platform) {
    this.advanceAll(); // asking for work is what makes a cloud agent available
    const hit = this.running.find(({ s }) => s.member === platform && !s.job.device && !s.job.claimed && (!s.job.wake || s.job.woken));
    if (!hit) return null;
    Object.assign(hit.s.job, { claimed: true, deadline: this.now() + (hit.s.job.wake ? TIME.woken : TIME.cloud) });
    this.save(hit.m);
    return { job_id: hit.s.job.id, instructions: this.prompt(hit.m, hit.s) };
  }

  submit({ platform, job_id: job, result, failed }) {
    const hit = this.running.find(({ s }) => s.job.id === job && s.member === platform && !s.job.device && s.job.claimed);
    if (!hit) throw new TypeError('no such job for this platform');
    if (typeof result !== 'string' || !result.trim()) throw new TypeError('result is required');
    // Files changed on GitHub: the hub fetches the difference before going on.
    if (!failed && hit.m.repo && hit.s.kind === 'code') { hit.s.job.answer = result.slice(0, 40_000); this.save(hit.m); return; }
    this.finishJob(job, failed ? { error: result } : { text: result });
  }

  /** Someone who has to be called for each job has been called. */
  woken(m, s) { Object.assign(s.job, { woken: true, deadline: this.now() + (s.job.wake === 'codex' ? TIME.woken : TIME.wake) }); this.save(m); }

  nextDeadline() {
    const at = this.running.map(({ s }) => s.job.deadline);
    return at.length ? Math.min(...at) : null;
  }

  tick() {
    for (const { m, s } of this.running) {
      if (s.status !== 'running' || s.job.deadline > this.now()) continue;
      if (!s.job.device) { this.retry(m, s, s.job.claimed ? '領走工作後太久沒有交件' : s.job.wake ? '叫了但沒有回應，請檢查雲端設定' : '30 分鐘內沒有來領工作'); continue; }
      if (this.device(s.job.device)?.online) { this.send(s.job.device, { type: 'cancel', job: s.job.id }); this.retry(m, s, '做太久，已中止'); continue; }
      if (s.kind === 'code') { s.job.deadline = this.now() + TIME.device; this.save(m); continue; } // only that computer can go on
      s.status = 'todo';
      this.advance(m);
    }
    this.advanceAll(); // a plan's usage may have reset
  }

  /** For the live view: long texts are left out and fetched on demand. */
  view() {
    return this.missions.slice(0, 20).map(({ result, changes, ...m }) => ({ ...m, goal: m.goal.slice(0, 300),
      steps: m.steps.map(({ output, detail, notes, job, ...s }) => s) }));
  }
}
