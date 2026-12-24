import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.mjs';
import { GitHub } from '../src/github.mjs';

const NOW = Date.parse('2026-12-24T12:00:00Z');
const ago = (h) => new Date(NOW - h * 3600_000).toISOString();
const pull = (number, ref, sha, over = {}) => ({ number, title: `T${number}`, state: 'open', draft: false, updated_at: ago(2), html_url: `https://github.com/me/app/pull/${number}`,
  head: { ref, sha, repo: { full_name: 'me/app' } }, base: { ref: 'main', repo: { default_branch: 'main' } }, ...over });

function world() {
  const w = { pulls: [], refs: [], merge: {}, checks: {}, ahead: {}, down: false };
  const api = async (p) => {
    if (w.down) throw new Error('offline');
    if (p.startsWith('user/repos')) return [{ full_name: 'me/app', pushed_at: ago(1) }, { full_name: 'me/old', pushed_at: ago(24 * 90) }];
    assert.match(p, /^repos\/me\/app/);
    let m;
    if (p.includes('/pulls?')) return w.pulls;
    if ((m = /\/pulls\/(\d+)$/.exec(p))) return { mergeable: w.merge[m[1]] ?? null };
    if ((m = /matching-refs\/heads\/(\w+)$/.exec(p))) return w.refs.filter(([b]) => b.startsWith(m[1])).map(([b, sha]) => ({ ref: `refs/heads/${b}`, object: { sha } }));
    if ((m = /commits\/(\w+)\/check-runs/.exec(p))) return { check_runs: w.checks[m[1]] || [] };
    if ((m = /compare\/main\.\.\.(\w+)$/.exec(p))) { const [n, h] = w.ahead[m[1]]; return { ahead_by: n, commits: n ? [{ commit: { message: 'Fix it\n\nbody', committer: { date: ago(h) } } }] : [] }; }
    throw new Error(`unexpected ${p}`);
  };
  const store = new Store();
  const github = new GitHub({ store, api, now: () => NOW });
  const by = (platform) => store.list().filter((a) => a.platform === platform);
  return Object.assign(w, { store, github, by });
}

test('GitHub: pull requests from cloud agents become things to look at', async () => {
  const w = world();
  w.pulls = [pull(1, 'claude/a', 'aaa'), pull(2, 'codex/b', 'bbb'), pull(3, 'feature/x', 'ccc'),
    pull(4, 'claude/evil', 'ddd', { head: { ref: 'claude/evil', sha: 'ddd', repo: { full_name: 'stranger/app' } } })];
  w.checks.bbb = [{ name: 'test', status: 'completed', conclusion: 'failure' }];
  await w.github.poll();
  assert.deepEqual(w.github.state, { ok: true, error: null, repos: 1 });
  assert.equal(w.store.list().length, 2);
  const [a] = w.by('claude-code');
  assert.deepEqual([a.status, a.task, a.name, a.open.kind], ['done', 'T1', 'app', 'done']);
  assert.equal(w.by('codex')[0].status, 'error');

  w.store.ack(a.id);
  await w.github.poll();
  assert.equal(a.open, null, 'the same version is not raised twice');
  w.pulls[0].head.sha = 'eee';
  await w.github.poll();
  assert.equal(a.open.kind, 'done', 'a new commit is');

  w.merge[1] = false;
  await w.github.poll();
  assert.match(a.message, /衝突/);
  w.merge[1] = null;
  await w.github.poll();
  assert.equal(a.status, 'error', 'unknown keeps the last answer');

  w.down = true;
  await w.github.poll();
  assert.equal(w.store.list().length, 2, 'a network fault clears nothing');
  assert.equal(w.github.state.error, 'offline');
  w.down = false;
  w.pulls[0].state = 'closed';
  await w.github.poll();
  assert.equal(w.by('claude-code').length, 0);
});

test('GitHub: branches without a pull request', async () => {
  const w = world();
  w.pulls = [pull(9, 'claude/merged', 'm1', { state: 'closed' })];
  w.refs = [['claude/merged', 'm1'], ['claude/new', 'n1'], ['codex/busy', 'b1'], ['claude/old', 'o1'], ['claude/empty', 'e1'], ['claude-notes', 'x1']];
  w.ahead = { n1: [3, 5], b1: [1, 0.05], o1: [2, 24 * 30], e1: [0, 0] };
  await w.github.poll();
  assert.equal(w.github.state.error, null);
  assert.equal(w.by('claude-code').length, 1);
  const [a] = w.by('claude-code');
  assert.deepEqual([a.status, a.task], ['done', 'Fix it']);
  assert.match(a.message, /3 個 commit/);
  assert.match(a.url, /compare\/claude\/new/);
  assert.equal(w.by('codex')[0].status, 'working');
});
