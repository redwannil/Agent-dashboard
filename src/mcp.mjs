// Minimal stateless MCP server (Streamable HTTP, JSON responses) with one tool.
import { STATUSES } from './store.mjs';

const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

export const TOOL = {
  name: 'report_status',
  title: '回報 agent 狀態',
  description: 'Report what you are doing to the user\'s agent dashboard. Call it when you start a task, '
    + 'when you move to a new step, when you need the user (status "waiting"), and when you finish or fail.',
  inputSchema: {
    type: 'object',
    properties: {
      platform: { type: 'string', description: 'Which agent you are: "duet", "dot", "muse", or another short name.' },
      status: { type: 'string', enum: STATUSES, description: 'waiting = blocked on the user.' },
      task: { type: 'string', description: 'The task, in one short line.' },
      task_id: { type: 'string', description: 'A stable id per task, only if you run several tasks at once.' },
      message: { type: 'string', description: 'What you need from the user, or the result.' },
      progress: { type: 'number', minimum: 0, maximum: 100, description: 'Percent complete, only if you know it.' },
      url: { type: 'string', description: 'Link where the user can open this task.' },
    },
    required: ['platform', 'status', 'task'],
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};

const WORK_TOOLS = [{
  name: 'get_next_task',
  title: '領取工作',
  description: 'Ask the user\'s agent team for the next piece of work assigned to you. Returns instructions and a job_id, or says there is none.',
  inputSchema: { type: 'object', properties: { platform: { type: 'string', enum: ['duet', 'dot', 'muse', 'claude-cloud'], description: 'Which agent you are.' } }, required: ['platform'] },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
}, {
  name: 'submit_result',
  title: '交出成果',
  description: 'Hand in the finished work for a job from get_next_task. Another agent continues from this text alone, so include everything.',
  inputSchema: {
    type: 'object',
    properties: {
      platform: { type: 'string', enum: ['duet', 'dot', 'muse', 'claude-cloud'] },
      job_id: { type: 'string' },
      result: { type: 'string', description: 'The complete result, or why it could not be done.' },
      failed: { type: 'boolean', description: 'true if you could not do it.' },
      usage: { type: 'object', description: 'Remaining plan usage. Only if the instructions ask for it.' },
    },
    required: ['platform', 'job_id', 'result'],
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
}];

/** Normalises a report from a cloud agent (MCP tool call or HTTP POST). */
export function externalReport(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new TypeError('expected a JSON object');
  return {
    platform: b.platform, key: b.task_id, name: b.name, status: b.status, task: b.task, activity: b.activity,
    // A new status without a message must not show the previous one's message.
    message: b.message ?? (b.status ? null : undefined),
    progress: b.progress ?? (b.status && b.status !== 'working' ? null : undefined),
    url: b.url, source: 'report',
  };
}

/** Returns the JSON-RPC response, or null for a notification. */
export function handleMcp(msg, store, team) {
  const ok = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
  const err = (code, message) => ({ jsonrpc: '2.0', id: msg?.id ?? null, error: { code, message } });
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return err(-32600, 'Invalid Request');
  if (msg.id === undefined) return null;
  switch (msg.method) {
    case 'initialize': {
      const want = msg.params?.protocolVersion;
      return ok({
        protocolVersion: VERSIONS.includes(want) ? want : VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'agent-dashboard', version: '0.1.0' },
      });
    }
    case 'ping': return ok({});
    case 'tools/list': return ok({ tools: team ? [TOOL, ...WORK_TOOLS] : [TOOL] });
    case 'tools/call': {
      const { name, arguments: input = {} } = msg.params || {};
      const known = name === TOOL.name || (team && WORK_TOOLS.some((t) => t.name === name));
      if (!known) return err(-32602, 'Unknown tool');
      try {
        if (name === 'get_next_task') {
          const job = team.claim(input.platform);
          return ok({ content: [{ type: 'text', text: job ? JSON.stringify(job) : 'No work for you right now.' }] });
        }
        if (name === 'submit_result') {
          team.submit(input);
          return ok({ content: [{ type: 'text', text: 'Received. Thank you.' }] });
        }
        const a = store.report(externalReport(msg.params.arguments));
        return ok({ content: [{ type: 'text', text: `Recorded: ${a.id} is ${a.status}.` }] });
      } catch (e) {
        return ok({ isError: true, content: [{ type: 'text', text: e.message }] });
      }
    }
    default: return err(-32601, 'Method not found');
  }
}
