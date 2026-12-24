// Calls the agents that work in the cloud, so they start without any computer.
// Claude Code: a scheduled task's own address wakes a session, which collects
// its work here like the other cloud agents. Codex has no such address: it is
// mentioned on the mission's pull request and answers there.
import { GitHub } from '../src/github.mjs';

const MIN = 60_000;
const FOLLOW_MS = 10 * MIN;
const FIRE = /^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/trig_[\w-]+\/fire$/;
const REPO = /^[\w.-]+\/[\w.-]+$/;
const CODEX_BOT = /^chatgpt-codex-connector(\[bot\])?$/;
const MEMBERS = {
  claude: { id: 'claude-cloud', name: '雲端 Claude Code', type: 'cloud', wake: 'claude', pool: 'claude', canEdit: true, devices: [], skills: { plan: 2, code: 3, research: 2, write: 2, review: 2 } },
  codex: { id: 'codex-cloud', name: '雲端 Codex', type: 'cloud', wake: 'codex', pool: 'chatgpt', canEdit: true, devices: [], skills: { code: 2, review: 3 } },
};
class Later extends Error {} // worth another try in a minute

export class Cloud {
  constructor(hub, saved) {
    this.hub = hub;
    this.conf = { repos: [], githubToken: null, claude: null, codex: false, followAt: 0, ...saved };
  }

  get repos() { return this.conf.repos.map((r) => r.name); }
  get engine() { return this.hub.engine; }
  save() { this.hub.put('cloud', this.conf); this.hub.changed(); }
  /** What the page may know: that a secret is set, never the secret. */
  view() { const { repos, githubToken, claude, codex, error } = this.conf; return { repos, github: Boolean(githubToken), claude: Boolean(claude), codex, error: error || null }; }
  members() { return [this.conf.claude && MEMBERS.claude, this.conf.codex && this.conf.githubToken && MEMBERS.codex].filter(Boolean); }

  async set(b) {
    if (b.part === 'github') {
      const token = String(b.token || '').trim() || this.conf.githubToken;
      if (!token) throw new TypeError('請填 GitHub token');
      const names = [...new Set(String(b.repos || '').split(/[\s,]+/).filter(Boolean).map((r) => r.replace(/^https:\/\/github\.com\//, '').replace(/(\.git)?\/?$/, '')))];
      if (!names.length || names.length > 5) throw new TypeError('請填 1 到 5 個專案');
      const repos = await Promise.all(names.map(async (name) => {
        if (!REPO.test(name)) throw new TypeError(`「${name}」要寫成 帳號/專案`);
        let r;
        try { r = await this.gh(`repos/${name}`, { token }); } catch (e) { throw new TypeError(`讀不到 ${name}：${e.message}`); }
        if (!r.permissions?.push) throw new TypeError(`你的 GitHub 帳號不能寫入 ${name}`);
        // `permissions` is about the account. Only a write shows what the token may do.
        const lacks = [];
        for (const [what, path, body] of [
          ['Contents', 'git/blobs', { content: 'agent-hub' }], // kept by no commit, so it is never seen
          ['Pull requests', 'pulls', { title: 'agent-hub', head: 'claude/hub-check', base: r.default_branch }], // that branch does not exist: refused with 422
        ]) {
          try { await this.gh(`repos/${name}/${path}`, { method: 'POST', body, token }); } catch (e) {
            if ([403, 404].includes(e.status)) lacks.push(what);
            else if (e.status !== 422) throw new TypeError(`檢查 ${name} 的權限時出錯：${e.message}`);
          }
        }
        if (lacks.length) throw new TypeError(`token 對 ${name} 少了寫入權限。請到 GitHub 把這個 token 的 ${lacks.join(' 和 ')} 改成 Read and write，再按一次儲存`);
        return { name: r.full_name, private: r.private };
      }));
      Object.assign(this.conf, { githubToken: token, repos, followAt: 0, error: null });
    } else if (b.part === 'claude') {
      const url = String(b.url || '').trim();
      const token = String(b.token || '').trim();
      if (!FIRE.test(url)) throw new TypeError('網址要是 https://api.anthropic.com/v1/claude_code/routines/trig_…/fire');
      if (!/^[\w-]{20,300}$/.test(token)) throw new TypeError('token 的格式不對');
      this.conf.claude = { url, token };
    } else if (b.part === 'codex') {
      if (b.on && !this.conf.githubToken) throw new TypeError('請先設定 GitHub');
      this.conf.codex = b.on === true;
    } else if (b.part === 'off') Object.assign(this.conf, b.what === 'claude' ? { claude: null } : { githubToken: null, repos: [], codex: false, error: null });
    else throw new TypeError('unknown part');
    this.save();
    this.engine.advanceAll();
  }

  // --- GitHub -----------------------------------------------------------------
  async gh(path, { method = 'GET', body, token = this.conf.githubToken, diff = false } = {}) {
    let res;
    try {
      res = await fetch(`${this.hub.env.GITHUB_API || 'https://api.github.com'}/${path}`, { method, body: body && JSON.stringify(body), signal: AbortSignal.timeout(20_000),
        headers: { 'user-agent': 'agent-hub', accept: diff ? 'application/vnd.github.diff' : 'application/vnd.github+json', ...(token ? { authorization: `Bearer ${token}` } : {}) } });
    } catch { throw new Later('連不上 GitHub'); }
    if (res.ok) return diff ? res.text() : res.json();
    const message = (await res.json().catch(() => ({}))).message || '';
    if (res.status >= 500 || res.status === 429 || /rate limit/i.test(message)) throw new Later(`GitHub 暫時不接受請求（${res.status}）`);
    throw Object.assign(new Error(res.status === 401 ? 'GitHub token 失效了，請重新設定' : /not accessible by personal access token/.test(message) ? 'GitHub token 的權限不夠，Contents 和 Pull requests 都要 Read and write' : `GitHub：${message || res.status}`), { status: res.status });
  }

  /** One branch and one pull request per mission. Safe to run again halfway. */
  async prepare(m) {
    const repo = await this.gh(`repos/${m.repo}`);
    const branch = `claude/hub-${m.id}`;
    const exists = (e) => { if (e.status !== 422) throw e; };
    if (!m.ghBase) {
      const base = (await this.gh(`repos/${m.repo}/git/ref/heads/${repo.default_branch}`)).object.sha;
      const { tree } = await this.gh(`repos/${m.repo}/git/commits/${base}`);
      // A pull request needs at least one commit, so it starts with an empty one.
      const { sha } = await this.gh(`repos/${m.repo}/git/commits`, { method: 'POST', body: { message: `開始中控台任務 ${m.id}`, tree: tree.sha, parents: [base] } });
      await this.gh(`repos/${m.repo}/git/refs`, { method: 'POST', body: { ref: `refs/heads/${branch}`, sha } }).catch(exists);
      m.ghBase = base;
      m.ghBranch = branch;
      this.engine.save(m);
    }
    const title = m.goal.split('\n')[0].slice(0, 80);
    let pr = await this.gh(`repos/${m.repo}/pulls`, { method: 'POST', body: { title: `進行中：${title}`, head: branch, base: repo.default_branch, body: '中控台的協作任務。成果審查完，標題的「進行中」會拿掉，之後由你決定要不要合併。' } }).catch(exists);
    pr ||= (await this.gh(`repos/${m.repo}/pulls?state=all&head=${encodeURIComponent(`${m.repo.split('/')[0]}:${branch}`)}`))[0];
    if (!pr) throw new Error('開不了 PR');
    m.pr = { number: pr.number, url: pr.html_url, title };
    this.engine.save(m);
  }

  async head(m) { return (await this.gh(`repos/${m.repo}/git/ref/heads/${m.ghBranch}`)).object.sha; }

  // --- jobs ---------------------------------------------------------------------
  get jobs() { return this.engine.running.filter(({ s }) => s.job.wake); }
  waiting({ s: { job } }) { return !job.woken || Boolean(job.answer) || job.wake === 'codex'; }
  /** Something here has not been tried yet. */
  fresh() {
    return !this.busy && (this.jobs.some(({ s: { job } }) => (!job.woken || job.answer) && !(job.again > Date.now())) || this.engine.missions.some((m) => this.unnamed(m)));
  }
  unnamed(m) { return m.pr && !m.pr.named && ['done', 'undecided'].includes(m.status); }

  nextAt() {
    const at = this.jobs.filter((j) => this.waiting(j)).map(({ s }) => s.job.again || Date.now() + MIN);
    return Math.min(...at, this.conf.repos.length ? Math.max(this.conf.followAt, Date.now() + 1000) : Infinity);
  }

  async work() {
    if (this.busy) return;
    this.busy = true;
    try {
      for (const { m, s } of this.jobs) {
        const { job } = s;
        if (job.again > Date.now() || !this.waiting({ s })) continue;
        try { await this.step(m, s, job); }
        catch (e) {
          job.tries = (job.tries || 0) + 1;
          if (e instanceof Later && job.tries < 10) { job.again = Date.now() + MIN * Math.min(10, job.tries); this.engine.save(m); }
          else this.engine.finishJob(job.id, { error: e.message });
        }
      }
      for (const m of this.engine.missions.filter((x) => this.unnamed(x))) {
        m.pr.named = true;
        this.engine.save(m);
        await this.gh(`repos/${m.repo}/pulls/${m.pr.number}`, { method: 'PATCH', body: { title: m.pr.title } }).catch(() => {});
      }
    } finally { this.busy = false; }
  }

  async step(m, s, job) {
    const here = () => s.status === 'running' && s.job === job; // it may have been stopped meanwhile
    if (!job.woken) {
      if (m.repo && (s.kind === 'code' || job.wake === 'codex')) {
        if (!m.pr) await this.prepare(m);
        job.head = await this.head(m);
      }
      if (!here()) return;
      if (job.wake === 'claude') await this.fire(m, s, job);
      else {
        // Codex sees the pull request itself, so the difference is not repeated.
        const text = this.engine.prompt({ ...m, changes: '' }, s).replace(/@(?=\w)/g, '@\u200b');
        const c = await this.gh(`repos/${m.repo}/issues/${m.pr.number}/comments`, { method: 'POST', body: { body: `@codex 請完成下面的工作，並在這個 PR 留言回覆成果。\n\n${text.slice(0, 60_000)}` } });
        job.comment = c.id;
        job.again = Date.now() + MIN;
      }
      if (here()) this.engine.woken(m, s);
      return;
    }
    if (job.wake === 'codex' && !job.answer) {
      job.again = Date.now() + MIN;
      const list = await this.gh(`repos/${m.repo}/issues/${m.pr.number}/comments?per_page=100&since=${encodeURIComponent(new Date(s.startedAt - MIN).toISOString())}`);
      const reply = list.find((c) => c.id > job.comment && c.user.type === 'Bot' && CODEX_BOT.test(c.user.login));
      if (!reply) return;
      if (/create an environment|connect (your|to) github|create a codex account|usage limit/i.test(reply.body)) throw new Error(`Codex 沒有開始做：${reply.body.replace(/\s+/g, ' ').slice(0, 200)}`);
      if (s.kind !== 'code') { this.engine.finishJob(job.id, { text: reply.body }); return; }
      job.answer = reply.body.slice(0, 40_000);
    }
    if (!job.answer) return;
    const sha = await this.head(m);
    // A fix may rightly change nothing; a first piece of work may not.
    if (sha === job.head && !s.notes) throw new Error('有回覆，但沒有把修改推到分支上');
    const changes = await this.gh(`repos/${m.repo}/compare/${m.ghBase}...${sha}`, { diff: true });
    this.engine.finishJob(job.id, { text: job.answer, changes: changes.length > 80_000 ? `${changes.slice(0, 80_000)}\n（後面太長省略，請直接看 PR）` : changes });
  }

  async fire(m, s, job) {
    const { url, token } = this.conf.claude || {};
    if (!url) throw new Error('雲端 Claude Code 的設定已經移除');
    // Collecting is allowed from now on: the session may be quicker than the answer.
    this.engine.woken(m, s);
    let res;
    try {
      res = await fetch(this.hub.env.FIRE_URL || url, { method: 'POST', signal: AbortSignal.timeout(30_000), body: JSON.stringify({ text: '中控台有一件新工作，請用 get_next_task 領取。' }),
        headers: { authorization: `Bearer ${token}`, 'anthropic-version': '2023-06-01', 'anthropic-beta': 'experimental-cc-routine-2026-04-01', 'content-type': 'application/json' } });
    } catch { return; } // it may have started: the deadline sorts it out, a second call could start two
    const out = await res.json().catch(() => ({}));
    if (res.ok) { if (/^https:\/\/claude\.ai\//.test(out.claude_code_session_url)) { s.url = out.claude_code_session_url; this.engine.save(m); } return; }
    job.woken = false;
    if (res.status === 429 || res.status >= 500) throw new Later(`Claude 暫時不接受（${res.status}）`);
    throw new Error(res.status === 401 || res.status === 403 ? '觸發用的 token 不對或已失效' : `叫不動：${out.error?.message || res.status}`);
  }

  // --- what cloud agents do on their own ------------------------------------------
  async follow() {
    if (!this.conf.repos.length || Date.now() < this.conf.followAt) return;
    this.conf.followAt = Date.now() + FOLLOW_MS;
    this.follower ??= new GitHub({ store: this.hub.github, api: (path) => this.gh(path) });
    this.follower.repos = this.repos;
    await this.follower.poll();
    this.conf.error = this.follower.state.error;
    this.save();
  }
}
