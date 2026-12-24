import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Store, HISTORY_MS } from '../src/store.mjs';
import { hookToReport, slimHook } from '../src/hooks.mjs';
import { runProbe } from '../src/probes.mjs';
import { createServer } from '../src/server.mjs';
import { Usage, claudeWindows, codexWindows, readCodexLimits } from '../src/usage.mjs';
import { withHooks, withoutHooks, withStatusLine, withoutStatusLine } from '../bin/install-hooks.mjs';

const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${s.address().port}`)));

test('a Claude Code turn moves through the expected statuses', () => {
  const store = new Store();
  const fire = (hook_event_name, extra = {}) => {
    const r = hookToReport('claude-code', slimHook({ session_id: 'S1', cwd: '/home/me/shop', hook_event_name, ...extra }), store.get('claude-code:s1'));
    if (r) store.report(r);
    return store.get('claude-code:s1');
  };
  assert.equal(fire('SessionStart').status, 'idle');
  assert.equal(fire('UserPromptSubmit', { prompt: '修 bug' }).status, 'working');
  assert.equal(fire('SessionStart', { source: 'compact' }).status, 'working');
  const w = fire('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'export KEY=secret', description: 'Deploy' } });
  assert.equal(w.status, 'waiting');
  assert.match(w.message, /Bash：Deploy/);
  assert.match(fire('Notification', { notification_type: 'permission_prompt', message: 'generic' }).message, /Deploy/);
  assert.equal(fire('PostToolUse', { tool_name: 'Bash' }).status, 'working');
  assert.equal(fire('Stop', { last_assistant_message: '好了' }).status, 'done');
  assert.equal(fire('PostToolUse', { tool_name: 'Bash', agent_id: 'sub' }).status, 'done');
  assert.equal(fire('Notification', { notification_type: 'idle_prompt' }).status, 'done');
  assert.equal(fire('StopFailure', { error: 'rate_limit' }).message, 'rate_limit');
  const end = fire('SessionEnd');
  assert.equal(end.status, 'offline');
  assert.equal(end.name, 'shop');
  assert.equal(end.task, '修 bug');
  fire('UserPromptSubmit', { prompt: '再修' });
  assert.equal(fire('SessionEnd').message, '結束時工作還沒完成');
  assert.ok(!JSON.stringify(store.list()).includes('secret'));
});

test('history keeps the status that was current at the window start', () => {
  let t = 0;
  const store = new Store({ now: () => t });
  for (const s of ['working', 'done', 'working']) { store.report({ platform: 'x', status: s }); t += HISTORY_MS / 2 + 1; }
  store.report({ platform: 'x', status: 'idle' });
  assert.deepEqual(store.get('x').history.map((h) => h.status), ['done', 'working', 'idle']);
});

test('unsafe links and unknown statuses are refused', () => {
  const store = new Store();
  assert.equal(store.report({ platform: 'x', status: 'idle', url: 'javascript:alert(1)' }).url, null);
  assert.throws(() => store.report({ platform: 'x', status: 'busy' }), /status must be/);
});

test('installing hooks is repeatable, reversible and keeps other hooks', () => {
  const mine = { model: 'x', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }] } };
  const once = withHooks(mine, 'claude-code');
  assert.deepEqual(withHooks(once, 'claude-code'), once);
  assert.equal(once.hooks.Stop.length, 2);
  assert.deepEqual(withoutHooks(once), mine);
});

test('probes tell up from down and do not hide self-reported work', async () => {
  const s = http.createServer((q, r) => r.end(JSON.stringify({ models: [{ name: 'qwen3:14b' }] })));
  const url = await listen(s);
  const store = new Store();
  const probe = { id: 'o', name: 'O', type: 'ollama', url };
  await runProbe(probe, store);
  assert.match(store.get('local:o').message, /qwen3:14b/);
  s.closeAllConnections(); await new Promise((r) => s.close(r));
  await runProbe(probe, store);
  assert.equal(store.get('local:o').status, 'offline');
});

test('server: tokens, reports, MCP', async (t) => {
  const store = new Store();
  const server = createServer({ store, tokens: { admin: 'adm', report: 'rep' }, config: { expected: [], staleMinutes: {}, publicUrl: '', port: 1 } });
  const base = await listen(server);
  t.after(() => { server.closeAllConnections(); server.close(); });
  const post = (p, body, token) => fetch(base + p, { method: 'POST', body: JSON.stringify(body), headers: token ? { authorization: `Bearer ${token}` } : {} });
  const good = { platform: 'duet', status: 'waiting', task: '寄信', message: '要寄嗎' };

  assert.equal((await post('/report', good)).status, 401);
  assert.equal((await post('/report/nope', good)).status, 401);
  assert.equal((await post('/report/rep', good)).status, 200);
  assert.equal(store.get('duet').status, 'waiting');
  assert.equal((await post('/report', { ...good, status: 'zzz' }, 'rep')).status, 400);
  assert.equal((await post('/report', null, 'rep')).status, 400);
  assert.equal((await post('/report', { ...good, message: 'x'.repeat(70_000) }, 'rep')).status, 413);

  // The report token cannot read the dashboard or change it.
  for (const p of ['/', '/api/stream', '/api/setup', '/?token=rep']) {
    assert.equal((await fetch(base + p, { redirect: 'manual', headers: { authorization: 'Bearer rep' } })).status, 401, p);
  }
  assert.equal((await fetch(`${base}/api/agents/duet`, { method: 'DELETE', headers: { authorization: 'Bearer rep' } })).status, 401);

  const login = await fetch(`${base}/?token=adm`, { redirect: 'manual' });
  assert.equal(login.status, 302);
  assert.equal((await fetch(base, { headers: { cookie: login.headers.get('set-cookie').split(';')[0] } })).status, 200);

  const rpc = async (method, params, id = 1) => post('/mcp/rep', { jsonrpc: '2.0', id: id ?? undefined, method, params });
  const init = await (await rpc('initialize', { protocolVersion: '2025-06-18' })).json();
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.equal((await rpc('notifications/initialized', {}, null)).status, 202);
  assert.equal((await (await rpc('tools/list')).json()).result.tools[0].name, 'report_status');
  await rpc('tools/call', { name: 'report_status', arguments: { platform: 'dot', status: 'done', task: 'a', task_id: 't1' } });
  assert.equal(store.get('dot:t1').status, 'done');
  assert.equal((await (await rpc('tools/call', { name: 'report_status', arguments: {} })).json()).result.isError, true);
});

test('results stay open until acknowledged; new work clears them', () => {
  const store = new Store();
  const say = (status, message) => store.report({ platform: 'x', status, message, task: 't' }).open?.kind ?? null;
  assert.equal(say('done', 'ok'), 'done');
  assert.equal(say('offline'), 'done');
  assert.equal(say('idle'), 'done');
  store.ack('x');
  assert.equal(store.get('x').open, null);
  assert.equal(say('waiting', 'a?'), 'waiting');
  store.snooze('x', 30);
  assert.equal(say('waiting', 'a?'), 'waiting');
  assert.ok(store.get('x').snoozeUntil);
  say('waiting', 'b?');
  assert.equal(store.get('x').snoozeUntil, null);
  assert.equal(say('working'), null);
  say('waiting', 'c?');
  assert.equal(say('offline'), null);
  assert.throws(() => store.snooze('x', -1), TypeError);
});

test('usage: an idle session cannot roll the numbers back', () => {
  const u = new Usage();
  const at = 1_800_000_000;
  const line = (used, resets_at) => u.set('claude', claudeWindows({ five_hour: { used_percentage: used, resets_at } }), 'statusline');
  line(40, at); line(30, at);
  assert.equal(u.pools.claude.windows[0].used, 40);
  line(5, at + 18_000); line(90, at);
  assert.equal(u.pools.claude.windows[0].used, 5);
  assert.deepEqual(claudeWindows(undefined), []);
});

test('usage: reads Codex limits over the app-server protocol', async () => {
  const snap = { limitId: 'codex', primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 100 }, secondary: null };
  const reply = (body) => ['-e', `require('readline').createInterface({input:process.stdin}).on('line',l=>{const m=JSON.parse(l);
    if(m.id===1)console.log('{"id":1,"result":{}}');if(m.id===2)console.log(JSON.stringify({id:2,...${JSON.stringify(body)}}))})`];
  assert.deepEqual(await readCodexLimits({ command: process.execPath, args: reply({ result: { rateLimits: snap, rateLimitsByLimitId: { codex: snap } } }) }),
    [{ name: null, minutes: 300, used: 12, resetsAt: 100_000 }]);
  await assert.rejects(readCodexLimits({ command: process.execPath, args: reply({ error: { message: 'authentication required' } }) }), /登入/);
  await assert.rejects(readCodexLimits({ command: 'no-such-codex' }), /找不到/);
  assert.deepEqual(codexWindows({}), []);
});

test('the status line wrapper restores the original', () => {
  const mine = { statusLine: { type: 'command', command: 'my-line', padding: 2 } };
  const on = withStatusLine(mine);
  assert.equal(on.statusLine.padding, 2);
  assert.deepEqual(withStatusLine(on), on);
  assert.deepEqual(withoutStatusLine(on, mine.statusLine), mine);
  assert.deepEqual(withoutStatusLine(withStatusLine({}), null), {});
});
