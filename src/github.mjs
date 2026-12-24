// Follows agents that work in the cloud through what they push to GitHub. That
// stays there while this computer is off, and needs no public address here.
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';

const BRANCHES = { claude: 'claude-code', codex: 'codex' }; // branch prefix -> platform
const DAY = 24 * 3600_000;
const MAX_REPOS = 15;
const FAILED = ['failure', 'timed_out', 'startup_failure', 'action_required'];
const recent = (iso, days, now) => now - Date.parse(iso) < days * DAY;
const first = (s) => String(s || '').split('\n')[0];

/** Uses the user's own, already signed-in `gh`. No credential is read here. */
export function ghApi(path) {
  return new Promise((resolve, reject) => {
    execFile('gh', ['api', path], { timeout: 30_000, maxBuffer: 20_000_000, windowsHide: true }, (e, out, err) => {
      if (!e) { try { return resolve(JSON.parse(out)); } catch { return reject(new Error('GitHub 的回應看不懂')); } }
      if (e.code === 'ENOENT') return reject(new Error('這台電腦找不到 gh 指令（GitHub CLI）'));
      if (/gh auth login|HTTP 401/.test(err)) return reject(new Error('gh 還沒登入，請執行 gh auth login'));
      reject(Object.assign(new Error(first(err.trim()).slice(0, 200) || 'gh 執行失敗'), { limited: /rate limit/i.test(err) }));
    });
  });
}

export class GitHub {
  constructor({ store, api = ghApi, repos = [], now = Date.now }) {
    Object.assign(this, { store, api, repos, now });
    this.state = { ok: null, error: null, repos: 0 };
    this.mergeable = new Map(); // GitHub answers "unknown" while it works it out
    this.busy = false;
  }

  async poll() {
    if (this.busy) return;
    this.busy = true;
    try {
      const repos = this.repos.length ? this.repos
        : (await this.api('user/repos?sort=pushed&per_page=50'))
          .filter((r) => !r.archived && recent(r.pushed_at, 14, this.now())).map((r) => r.full_name).slice(0, MAX_REPOS);
      const seen = new Set();
      const failures = [];
      for (const repo of repos) {
        try { for (const item of await this.read(repo)) { seen.add(this.store.report(item).id); } }
        catch (e) { failures.push(`${repo}：${e.message}`); if (e.limited) break; }
      }
      // Merged, closed or deleted: nothing left to look at. Only when every
      // repository answered, so that a network fault does not clear the list.
      if (!failures.length) for (const a of this.store.list()) if (a.source === 'github' && !seen.has(a.id)) this.store.remove(a.id);
      this.state = { ok: !failures.length, error: failures[0] || null, repos: repos.length };
    } catch (e) {
      this.state = { ok: false, error: e.message, repos: 0 };
    } finally { this.busy = false; }
  }

  async read(repo) {
    const [pulls, ...refs] = await Promise.all([
      this.api(`repos/${repo}/pulls?state=all&sort=updated&direction=desc&per_page=100`),
      ...Object.keys(BRANCHES).map((p) => this.api(`repos/${repo}/git/matching-refs/heads/${p}`)),
    ]);
    // The hub's own branches already show up as its missions.
    const platformOf = (branch) => !branch.startsWith('claude/hub-') && BRANCHES[/^([^/]+)\/./.exec(branch)?.[1]];
    // A fork can use any branch name, so only the repository's own count.
    const own = pulls.filter((p) => p.head.repo?.full_name?.toLowerCase() === repo.toLowerCase() && platformOf(p.head.ref));
    const items = [];
    const add = (branch, rest) => items.push({
      platform: platformOf(branch), source: 'github', name: repo.split('/')[1], activity: null,
      key: `gh-${crypto.createHash('sha256').update(`${repo.toLowerCase()}\n${branch}`).digest('hex').slice(0, 16)}`, ...rest });

    const open = own.filter((p) => p.state === 'open' && recent(p.updated_at, 14, this.now()));
    for (const p of open) add(p.head.ref, { task: p.title, url: p.html_url, ...await this.judge(repo, p) });

    const base = pulls[0]?.base.repo.default_branch;
    for (const ref of refs.flat()) {
      const branch = ref.ref.replace(/^refs\/heads\//, '');
      const { sha } = ref.object;
      if (!platformOf(branch) || own.some((p) => p.head.ref === branch && (p.state === 'open' || p.head.sha === sha))) continue;
      const main = base || (this.bases ??= {})[repo] || (this.bases[repo] = (await this.api(`repos/${repo}`)).default_branch);
      const diff = await this.api(`repos/${repo}/compare/${encodeURIComponent(main)}...${sha}`);
      const at = diff.commits.at(-1)?.commit.committer.date;
      if (!diff.ahead_by || !recent(at, 7, this.now())) continue;
      const busy = this.now() - Date.parse(at) < 10 * 60_000;
      add(branch, {
        status: busy ? 'working' : 'done', task: first(diff.commits.at(-1).commit.message),
        message: busy ? '剛推了新的 commit' : `分支上有 ${diff.ahead_by} 個 commit，還沒開 PR（${sha.slice(0, 7)}）`,
        url: `https://github.com/${repo}/compare/${branch.split('/').map(encodeURIComponent).join('/')}?expand=1`,
      });
    }
    return items;
  }

  async judge(repo, p) {
    const id = `${repo}#${p.number}`;
    const { sha } = p.head;
    const [full, checks] = await Promise.all([
      this.api(`repos/${repo}/pulls/${p.number}`),
      this.api(`repos/${repo}/commits/${sha}/check-runs?per_page=100`).catch(() => null), // may need more access
    ]);
    if (typeof full.mergeable === 'boolean') this.mergeable.set(id, full.mergeable);
    const runs = checks?.check_runs || [];
    const bad = runs.filter((r) => FAILED.includes(r.conclusion)).map((r) => r.name);
    const label = `PR #${p.number}（${sha.slice(0, 7)}）`; // a new commit makes it a new thing to look at
    if (bad.length) return { status: 'error', message: `${label} 的自動檢查沒過：${bad.slice(0, 3).join('、')}` };
    if (this.mergeable.get(id) === false) return { status: 'error', message: `${label} 和 ${p.base.ref} 有衝突` };
    if (runs.some((r) => r.status !== 'completed')) return { status: 'working', message: `${label} 的自動檢查還在跑` };
    return { status: 'done', message: `${label}${p.draft ? ' 是草稿' : ''}${runs.length ? '，自動檢查都過了' : ''}` };
  }
}

export function startGitHub(github, ms = 5 * 60_000) {
  github.poll();
  return setInterval(() => github.poll(), ms);
}
