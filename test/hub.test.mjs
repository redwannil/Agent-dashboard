import test from 'node:test';
import assert from 'node:assert/strict';
import { cloudWindows } from '../src/usage.mjs';
import { Engine } from '../hub/engine.mjs';
import { DEFAULT_MEMBERS } from '../src/plan.mjs';

const PLAN = (...kinds) => JSON.stringify({ steps: kinds.map((kind, i) => ({ id: String(i + 1), kind, title: `T${i + 1}`, after: [] })) });
const OK = JSON.stringify({ summary: '好', issues: [] });
const BAD = JSON.stringify({ summary: '不好', issues: [{ must_fix: true, text: '修這個' }] });

function world(has = { pc: ['claude-code', 'codex'] }) {
  const w = { t: Date.parse('2026-12-24T00:00:00Z'), n: 0, resting: new Set(), online: new Set(Object.keys(has)), sent: [], told: [], cloud: new Set(), has };
  w.engine = new Engine({
    now: () => w.t, id: () => `job${++w.n}-xxxx`,
    members: () => DEFAULT_MEMBERS.map((m) => {
      const devices = Object.keys(has).filter((d) => w.online.has(d) && has[d].includes(m.id));
      return { ...m, devices, resting: w.resting.has(m.id), available: m.type === 'cloud' ? w.cloud.has(m.id) : devices.length > 0 };
    }),
    device: (id) => (has[id] ? { name: id, online: w.online.has(id) } : undefined),
    left: () => 80, send: (d, msg) => w.sent.push({ d, ...msg }), save: () => {}, tell: (m, status, message) => w.told.push([status, message]),
  });
  w.jobs = () => w.sent.splice(0).filter((x) => x.type === 'job');
  // Through JSON, as after a restart: nothing may depend on what is in memory.
  w.answer = (j, r) => { w.engine.missions = JSON.parse(JSON.stringify(w.engine.missions)); return w.engine.finishJob(j.job, typeof r === 'string' ? { text: r } : r, j.d); };
  return w;
}

test('hub: plan, work side by side, review by another vendor, fix, finish', () => {
  const w = world();
  const { id } = w.engine.create({ goal: 'G', device: 'pc', folder: 'app' });
  let [j] = w.jobs();
  assert.deepEqual([j.member, j.write, j.folder], ['claude-code', false, 'app']);
  w.answer(j, `好的\n${PLAN('research', 'code')}`);
  const two = w.jobs();
  assert.equal(two.length, 2);
  const code = two.find((x) => x.write);
  assert.equal(code.folder, 'app');
  w.answer(two.find((x) => !x.write), '資料');
  assert.equal(w.jobs().length, 0, 'waits for its sibling');
  w.answer(code, { text: '改好了', changes: 'DIFF', branch: `mission/${id}`, path: '/x' });
  [j] = w.jobs();
  assert.match(j.prompt, /DIFF/);
  assert.notEqual(j.member, code.member);
  w.answer(j, BAD);
  [j] = w.jobs();
  assert.ok(j.write);
  assert.match(j.prompt, /修這個/);
  w.answer(j, { text: '修好了', changes: 'DIFF2' });
  [j] = w.jobs();
  w.answer(j, OK);
  const m = w.engine.get(id);
  assert.deepEqual([m.status, m.result, m.commitPending], ['done', '修好了', true]);
  assert.equal(w.sent.at(-1).type, 'commit');
  w.engine.committed(id, 'pc', null);
  assert.equal(m.commitPending, false);
});

test('hub: file work waits for its own computer, other work moves on', () => {
  const w = world({ pc: ['claude-code'], mac: ['codex'] });
  w.online.delete('pc');
  const { id } = w.engine.create({ goal: 'G', device: 'pc', folder: 'app', split: false });
  assert.equal(w.jobs().length, 0);
  assert.match(w.told.at(-1)[1], /等 pc 開機/);
  w.online.add('pc');
  w.engine.deviceBack('pc', []);
  let [j] = w.jobs();
  assert.equal(j.d, 'pc');
  // The computer restarts and has forgotten the job: it is sent again.
  w.engine.deviceBack('pc', []);
  const [again] = w.jobs();
  assert.notEqual(again.job, j.job);
  assert.equal(w.answer(j, 'late'), false, 'the old answer is ignored');
  w.answer(again, { text: 'done', changes: 'D', branch: 'b' });
  [j] = w.jobs();
  assert.equal(j.d, 'mac');
  // The reviewer's computer goes away; ten minutes later the other one takes it.
  w.online.delete('mac');
  w.engine.deviceGone('mac');
  w.t += 11 * 60_000;
  assert.ok(w.engine.nextDeadline() <= w.t);
  w.engine.tick();
  [j] = w.jobs();
  assert.equal(j.d, 'pc');
  w.answer(j, OK);
  assert.equal(w.engine.get(id).status, 'done');
});

test('hub: another agent takes over once, then it fails; stop and revise', () => {
  const w = world();
  const { id } = w.engine.create({ goal: 'G', split: false });
  let [j] = w.jobs();
  w.answer(j, { error: 'boom' });
  const [k] = w.jobs();
  assert.notEqual(k.member, j.member);
  w.answer(k, { error: 'bang' });
  assert.equal(w.engine.get(id).status, 'failed');
  assert.match(w.told.at(-1)[1], /bang/);
  w.engine.revise(id, '再試');
  [j] = w.jobs();
  assert.match(j.prompt, /再試/);
  assert.equal(w.engine.stop(id), true);
  assert.equal(w.sent.at(-1).type, 'cancel');
  assert.equal(w.answer(j, 'x'), false);
});

test('hub: with every computer off, a cloud agent that asks for work gets it', () => {
  const w = world({ pc: ['claude-code'] });
  w.online.clear();
  const { id } = w.engine.create({ goal: 'G', split: false });
  assert.equal(w.engine.running.length, 0);
  w.cloud.add('duet');
  const job = w.engine.claim('duet');
  assert.match(job.instructions, /G/);
  assert.equal(w.engine.claim('duet'), null);
  assert.throws(() => w.engine.submit({ platform: 'dot', job_id: job.job_id, result: 'x' }));
  w.engine.submit({ platform: 'duet', job_id: job.job_id, result: '成果' });
  assert.equal(w.engine.get(id).steps.at(-1).kind, 'review');
  w.online.add('pc');
  w.engine.deviceBack('pc', []);
  w.answer(w.jobs()[0], OK);
  assert.equal(w.engine.get(id).status, 'done');
});

test('hub: repository work goes to the cloud agents only, and waits for the difference', () => {
  const w = world({ pc: ['claude-code', 'codex'] });
  const local = w.engine.members;
  const cloud = { id: 'claude-cloud', name: 'C', type: 'cloud', wake: 'claude', pool: 'claude', canEdit: true, available: true, devices: [], skills: { code: 3, review: 2 } };
  w.engine.members = () => [...local(), cloud];
  const m = w.engine.create({ goal: 'G', repo: 'a/b', split: false });
  assert.equal(w.jobs().length, 0);
  assert.equal(m.steps[0].member, 'claude-cloud');
  assert.equal(w.engine.claim('claude-cloud'), null, 'not before it was called');
  m.ghBranch = 'claude/hub-x';
  w.engine.woken(m, m.steps[0]);
  const job = w.engine.claim('claude-cloud');
  assert.match(job.instructions, /a\/b 的分支 claude\/hub-x/);
  w.engine.submit({ platform: 'claude-cloud', job_id: job.job_id, result: '改好了' });
  assert.equal(m.steps[0].status, 'running');
  w.engine.finishJob(m.steps[0].job.id, { text: m.steps[0].job.answer, changes: 'DIFF' });
  const [review] = w.jobs();
  assert.equal(review.member, 'codex', 'another vendor reviews, on a computer');
  assert.match(review.prompt, /DIFF/);
  w.answer(review, OK);
  assert.equal(w.engine.missions[0].status, 'done');
  // Work in a folder never goes to the cloud agent.
  w.online.clear();
  const f = w.engine.create({ goal: 'G', device: 'pc', folder: 'app', split: false });
  assert.equal(f.steps[0].status, 'todo');
});

test('usage from a cloud session: both limits, and nothing it should not believe', () => {
  const now = Date.parse('2026-12-24T09:45:00Z');
  const at = (min) => now / 1000 + min * 60;
  assert.deepEqual(cloudWindows({ five_hour: { utilization: 0.25, resetsAt: at(60) }, seven_day: { utilization: 0.5, resetsAt: at(5000) } }, now),
    [{ minutes: 300, used: 25, resetsAt: now + 3_600_000 }, { minutes: 10_080, used: 50, resetsAt: now + 300_000_000 }]);
  assert.equal(cloudWindows(JSON.stringify({ unifiedWindows: { five_hour: { utilization: 0.25, resetsAt: at(60) } } }), now)[0].used, 25);
  for (const bad of [null, 'x', 'null', {}, { five_hour: { utilization: '1', resetsAt: at(60) } }, { five_hour: { utilization: 0.2 } }, { five_hour: { utilization: 0.2, resetsAt: at(-1) } }, { five_hour: { utilization: 0.2, resetsAt: at(9999) } }]) assert.deepEqual(cloudWindows(bad, now), []);
});

test('hub: a resting agent gets nothing new, finishes what it has, and work waits for it', () => {
  const w = world({ pc: ['claude-code', 'codex'] });
  w.resting.add('claude-code');
  w.engine.create({ goal: 'A', device: 'pc', folder: 'app', split: false });
  const [a] = w.jobs();
  assert.equal(a.member, 'codex', 'someone else takes it');
  w.resting.add('codex');
  w.answer(a, { text: '好了', changes: 'D' });
  assert.equal(w.jobs().length, 0);
  assert.match(w.told.at(-1)[1], /休息完/);
  w.resting.delete('claude-code');
  w.engine.advanceAll();
  assert.equal(w.jobs()[0].member, 'claude-code');
});
