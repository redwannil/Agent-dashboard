#!/usr/bin/env node
// Called by Claude Code / Codex hooks. It must never slow down or break the
// agent, so it prints nothing, gives up fast and always exits 0.
import path from 'node:path';
import { DATA_DIR, loadConfig, loadTokens } from '../src/config.mjs';
import { fromAntigravity, slimHook } from '../src/hooks.mjs';

// Sessions started by a mission are shown as that mission, not one by one.
if (process.env.AGENT_DASHBOARD_MISSION) process.exit(0);

try {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  let event = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (process.argv[2] === 'gemini') {
    console.log('{}'); // Antigravity expects JSON; empty means "no opinion"
    event = fromAntigravity(event);
  }
  if (!event.hook_event_name || event.cwd?.startsWith(path.join(DATA_DIR, 'missions'))) process.exit(0);
  const body = slimHook(event);
  await fetch(`http://127.0.0.1:${loadConfig().port}/hook?platform=${encodeURIComponent(process.argv[2])}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${loadTokens().report}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(1000),
  });
} catch { /* the dashboard is not running */ }
process.exit(0);
