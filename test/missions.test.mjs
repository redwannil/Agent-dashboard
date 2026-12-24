import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Team, buildMembers, choose, exec } from '../src/members.mjs';
import { Missions } from '../src/missions.mjs';
import { parseJson, readPlan, readReview } from '../src/plan.mjs';
import { Store } from '../src/store.mjs';
import { Usage } from '../src/usage.mjs';
import { handleMcp } from '../src/mcp.mjs';

const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ad-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const until = async (f) => { for (let i = 0; i < 400; i++) { if (f()) return; await new Promise((r) => setTimeout(r, 10)); } throw new Error('timed out'); };
const OK = '{"summary":"好","issues":[]}';
const BAD = '{"summary":"不行","issues":[{"must_fix":true,"text":"少了 b"}]}';

function setup(t, answer, ids = ['claude-code', 'codex']) {
  const team = new Team(buildMembers().map((m) => ({ ...m, available: ids.includes(m.id) })));
  team.check = async () => {};
  const calls = [];
  const run = team.run.bind(team);
  team.run = (m, job) => {
    if (m.type === 'cloud') return run(m, job);
    const role = job.prompt.includes('"steps"') ? 'plan' : job.prompt.includes('"issues"') ? 'review' : job.prompt.includes('review_notes') ? 'fix' : 'work';
    calls.push([role, m.id]);
    return Promise.resolve().then(() => answer(role, m, job));
  };
  const store = new Store();
  const usage = new Usage();
  const dir = tmp(t);
  const missions = new Missions({ team, store, usage, dir: path.join(dir, 'w'), file: path.join(dir, 'm.json') });
  return { missions, store, team, usage, calls, dir };
}

function repo(dir) {
  const d = path.join(dir, 'repo');
  fs.mkdirSync(path.join(d, 'pkg'), { recursive: true });
  fs.writeFileSync(path.join(d, 'pkg', 'a.txt'), 'a\n');
  const g = (...a) => execFileSync('git', a, { cwd: d, encoding: 'utf8' });
  g('init', '-q'); g('config', 'user.name', 't'); g('config', 'user.email', 't@example.com'); g('config', 'commit.gpgsign', 'false');
  g('add', '-A'); g('commit', '-qm', 'x');
  return { d, g };
}

test('dispatch weighs skill, remaining usage, load and vendor', () => {
  const all = buildMembers().map((m) => ({ ...m, available: true }));
  const who = (kind, o) => choose(kind, all, o)?.member.id;
  assert.equal(who('code', { left: (p) => ({ claude: 90, chatgpt: 20 })[p] }), 'claude-code');
  assert.equal(who('code', { left: (p) => ({ claude: 20, chatgpt: 90 })[p] }), 'codex');
  assert.equal(who('code', { left: () => 50, load: (id) => (id === 'claude-code' ? 1 : 0) }), 'codex');
  assert.equal(who('code', { left: () => 3 }), undefined);
  assert.equal(who('review', { left: () => 50, notPools: ['claude'] }), 'codex');
  assert.equal(choose('errand', all.filter((m) => m.type !== 'cloud')), null);
});

test('plans and reviews are read defensively', () => {
  assert.deepEqual(parseJson('好的：\n```json\n{"a":{"b":1}}\n``` 以上'), { a: { b: 1 } });
  assert.equal(parseJson('{ nope }'), null);
  const plan = readPlan('{"steps":[{"id":"1","kind":"code","title":"A","after":["2"]},{"id":"2","kind":"write","title":"B","after":["1"]},{"kind":"hack","title":"C"}]}');
  assert.deepEqual(plan.map((s) => [s.id, s.deps]), [['s1', []], ['s2', ['s1']]]);
  assert.equal(readPlan('no'), null);
  assert.equal(readReview('{"issues":[{"text":"小事"}]}').approved, true);
});

test('a mission splits, runs, gets fixed after review and lands on its own branch', async (t) => {
  let reviews = 0;
  const { missions, store, calls, dir } = setup(t, (role, m, job) => {
    if (role === 'plan') return '{"steps":[{"id":"1","kind":"research","title":"查"},{"id":"2","kind":"code","title":"寫","after":["1"]}]}';
    if (role === 'review') { assert.match(job.prompt, /\+b/); return reviews++ ? OK : BAD; }
    if (job.write) fs.appendFileSync(path.join(job.cwd, 'a.txt'), 'b\n');
    return `${role} 成果`;
  });
  const { d, g } = repo(dir);
  const m = await missions.create({ goal: '加上 b', dir: path.join(d, 'pkg') });
  await until(() => m.status !== 'running');
  assert.equal(m.status, 'done', m.error);
  assert.deepEqual(calls.map((c) => c[0]), ['plan', 'work', 'work', 'review', 'fix', 'review']);
  assert.notEqual(calls[3][1], calls[2][1], 'reviewed by another vendor');
  assert.equal(g('status', '--porcelain'), '');
  assert.equal(fs.readFileSync(path.join(d, 'pkg', 'a.txt'), 'utf8'), 'a\n');
  assert.equal(g('show', `${m.branch}:pkg/a.txt`), 'a\nb\nb\n');
  assert.equal(store.get(`mission:${m.id}`).open.kind, 'done');
  assert.equal(store.list().length, 1);

  assert.deepEqual(missions.xp, {});
  missions.accept(m.id); missions.accept(m.id);
  assert.equal(Object.values(missions.xp).reduce((a, b) => a + b), 45);

  await until(() => !missions.controllers.size);
  missions.revise(m.id, '再加一行');
  await until(() => m.status !== 'running' && !missions.controllers.size);
  assert.equal(m.status, 'done', m.error);
  assert.equal(g('show', `${m.branch}:pkg/a.txt`), 'a\nb\nb\nb\n');
});

test('unresolved after two reviews: the user decides', async (t) => {
  const { missions, store, calls } = setup(t, (role) => (role === 'review' ? BAD : '稿子'));
  const m = await missions.create({ goal: '寫一段話', split: false });
  await until(() => m.status !== 'running');
  assert.equal(m.status, 'undecided');
  assert.equal(calls.filter((c) => c[0] === 'review').length, 2);
  assert.equal(store.get(`mission:${m.id}`).open.kind, 'waiting');
});

test('a failing member is replaced once; two failures end the mission', async (t) => {
  let broken = ['claude-code'];
  const { missions, store } = setup(t, (role, m) => { if (broken.includes(m.id)) throw new Error('用量用完'); return role === 'review' ? OK : '稿子'; });
  missions.usage.set('chatgpt', [{ minutes: 300, used: 0 }], 'x');
  const m = await missions.create({ goal: 'x', split: false });
  await until(() => m.status !== 'running' && !missions.controllers.size);
  assert.equal(m.status, 'done', m.error);
  broken = ['claude-code', 'codex'];
  const m2 = await missions.create({ goal: 'x', split: false });
  await until(() => m2.status !== 'running');
  assert.equal(m2.status, 'failed');
  assert.match(store.get(`mission:${m2.id}`).message, /用量用完/);
});

test('a cloud agent collects its step over MCP and hands it in', async (t) => {
  const { missions, store, team } = setup(t, (role) => (role === 'plan' ? '{"steps":[{"id":"1","kind":"errand","title":"看信"}]}' : OK));
  const call = (name, args) => handleMcp({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, store, team).result;
  assert.match(call('get_next_task', { platform: 'duet' }).content[0].text, /No work/);
  const m = await missions.create({ goal: '整理信' });
  await until(() => team.jobs.size);
  assert.match(call('get_next_task', { platform: 'muse' }).content[0].text, /No work/);
  const job = JSON.parse(call('get_next_task', { platform: 'duet' }).content[0].text);
  assert.match(job.instructions, /看信/);
  assert.equal(call('submit_result', { platform: 'dot', job_id: job.job_id, result: 'x' }).isError, true);
  assert.ok(!call('submit_result', { platform: 'duet', job_id: job.job_id, result: '三封' }).isError);
  await until(() => m.status !== 'running');
  assert.equal(m.result, '三封');
});

test('stopping kills the running program and its children', async (t) => {
  const { missions, store, dir } = setup(t, (role, m, job) => exec('sh', ['-c', `sleep 3; touch ${dir}/late & wait`], job).then(() => 'x'));
  const m = await missions.create({ goal: 'x', split: false });
  await until(() => m.steps[0]?.status === 'running');
  missions.stop(m.id);
  await until(() => m.status === 'stopped');
  assert.equal(store.get(`mission:${m.id}`).open, null);
  await new Promise((r) => setTimeout(r, 3300));
  assert.ok(!fs.existsSync(path.join(dir, 'late')));
});

test('bad folders are refused before anything starts', async (t) => {
  const { missions, dir } = setup(t, () => 'x');
  await assert.rejects(missions.create({ goal: 'x', dir: 'relative' }), /完整路徑/);
  await assert.rejects(missions.create({ goal: 'x', dir: '/no/such' }), /找不到/);
  await assert.rejects(missions.create({ goal: 'x', dir }), /git/);
  await assert.rejects(missions.create({ goal: ' ' }), TypeError);
  assert.equal(missions.list.length, 0);
});

test('Gemini runs through agy; read-only work gets an empty workspace', async (t) => {
  const dir = tmp(t);
  const bin = path.join(dir, 'agy');
  fs.writeFileSync(bin, `#!/usr/bin/env node
let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const c=JSON.parse(s).message.content;
console.log(JSON.stringify({event:'init',init:{}}));
console.log(JSON.stringify({event:'result',result:c.includes('FAIL')?{status:'ERROR',response:'',error:'quota reached'}:{status:'SUCCESS',response:process.cwd()+'|'+process.argv.slice(2).join(' ')+'|'+c}}))})`, { mode: 0o755 });
  const team = new Team([{ id: 'gemini', type: 'antigravity', command: bin }]);
  const go = (job) => team.run(team.members[0], { cwd: dir, prompt: 'hi', ...job });
  const [cwd, args] = (await go({ write: true })).split('|');
  assert.equal(cwd, fs.realpathSync(dir));
  assert.match(args, /--mode accept-edits/);
  const [ro, roArgs, text] = (await go({ write: false })).split('|');
  assert.notEqual(ro, fs.realpathSync(dir));
  assert.ok(!fs.existsSync(ro));
  assert.match(roArgs, /--mode auto/);
  assert.ok(text.includes(dir));
  await assert.rejects(go({ prompt: 'FAIL' }), /quota reached/);
});
