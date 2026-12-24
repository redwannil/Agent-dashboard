#!/usr/bin/env node
// Claude Code status line. Forwards the plan's usage to the dashboard, then
// shows the user's own status line if there was one, or a short usage line.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DATA_DIR, loadConfig, loadTokens } from '../src/config.mjs';
import { claudeWindows } from '../src/usage.mjs';

const chunks = [];
for await (const c of process.stdin) chunks.push(c);
const input = Buffer.concat(chunks);
let windows = [];
try { windows = claudeWindows(JSON.parse(input.toString('utf8')).rate_limits); } catch { /* not JSON */ }

const report = async () => {
  if (!windows.length) return;
  try {
    await fetch(`http://127.0.0.1:${loadConfig().port}/usage`, {
      method: 'POST', headers: { authorization: `Bearer ${loadTokens().report}` },
      body: JSON.stringify({ pool: 'claude', windows }), signal: AbortSignal.timeout(500),
    });
  } catch { /* the dashboard is not running */ }
};

const show = async () => {
  let own = null;
  try { own = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'statusline-original.json'), 'utf8')); } catch { /* none */ }
  if (!own?.command) {
    console.log(windows.map((w) => `${w.minutes === 300 ? '5 小時' : '本週'}剩 ${Math.round(100 - w.used)}%`).join(' · '));
    return;
  }
  await new Promise((done) => {
    const child = spawn(own.command, { shell: true, stdio: ['pipe', 'inherit', 'inherit'] });
    child.on('error', done);
    child.on('exit', done);
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
};
await Promise.all([show(), report()]);
