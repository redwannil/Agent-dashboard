// Asks the vendors' own command line tools, on this computer, what is left.
import { spawn } from 'node:child_process';
import { exec } from './members.mjs';
import { codexWindows, antigravityWindows } from './usage.mjs';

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
