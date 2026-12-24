// Where a mission's files live: a git worktree on a branch of its own, so the
// user's checkout is never touched. Used by missions here and by the hub's jobs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { exec } from './members.mjs';

const git = async (cwd, ...args) => {
  const input = typeof args.at(-1) === 'object' ? args.pop().input : '';
  const r = await exec('git', args, { cwd, input, timeout: 120_000 });
  if (r.code !== 0) throw new Error(r.err.trim().slice(-300) || `git ${args[0]} 失敗`);
  return r.out;
};

/** Returns { path, root } and, for an existing project, { source, base, branch }. */
export async function openWorkspace(parent, id, dir = '') {
  const w = { path: path.join(parent, id) };
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  if (!dir) {
    fs.mkdirSync(w.path);
    await git(w.path, 'init', '-q');
    return { ...w, root: w.path };
  }
  const src = path.resolve(dir.replace(/^~(?=$|[\\/])/, os.homedir()));
  if (!path.isAbsolute(dir) && !dir.startsWith('~')) throw new TypeError('資料夾請填完整路徑');
  if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) throw new TypeError('找不到這個資料夾');
  try {
    w.base = (await git(src, 'rev-parse', '--verify', 'HEAD')).trim();
  } catch { throw new TypeError('這個資料夾要是至少有一次 commit 的 git 專案'); }
  const prefix = (await git(src, 'rev-parse', '--show-prefix')).trim();
  w.source = src;
  w.branch = `mission/${id}`;
  await git(src, 'worktree', 'add', '-q', '-b', w.branch, w.path, w.base);
  return { ...w, root: w.path, path: path.join(w.path, prefix) };
}

export async function workspaceDiff(w) {
  await git(w.root, 'add', '-A');
  const out = await git(w.root, 'diff', '--cached', '--no-color', '--no-ext-diff', ...(w.base ? [w.base] : []));
  return out.length > 80_000 ? `${out.slice(0, 80_000)}\n（後面太長省略，請直接看檔案）` : out;
}

/** Commits on the mission's branch. Returns what went wrong, or null.
 *  The message goes in on stdin: on Windows, arguments pass through a shell. */
export async function commitWorkspace(w, goal) {
  if (!w.branch || (await exec('git', ['diff', '--cached', '--quiet', 'HEAD'], { cwd: w.root })).code === 0) return null;
  try { await git(w.root, 'commit', '-q', '-F', '-', { input: `協作任務：${goal.split('\n')[0].slice(0, 60)}` }); return null; }
  catch (e) { return `檔案已改好，但 commit 沒成功：${e.message}`; }
}
