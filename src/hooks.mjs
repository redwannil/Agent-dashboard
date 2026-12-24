// Translates Claude Code / Codex hook payloads into status reports.
// Both tools use the same event names and field names for everything used here.
import path from 'node:path';

const base = (p) => p ? path.basename(String(p).replaceAll('\\', '/')) : '';

// Tool arguments can hold secrets, so the hook script sends this summary only.
export function describeTool(name, input = {}) {
  if (!name) return null;
  const detail = input?.description || base(input?.file_path) || '';
  return detail ? `${name}：${detail}` : name;
}

/** Runs in the hook script: drop everything the dashboard does not use. */
export function slimHook(p) {
  return {
    hook_event_name: p.hook_event_name,
    session_id: p.session_id,
    agent_id: p.agent_id,
    folder: base(p.cwd),
    prompt: p.prompt?.slice(0, 400),
    tool_name: p.tool_name,
    tool: describeTool(p.tool_name, p.tool_input),
    notification_type: p.notification_type,
    message: p.message?.slice(0, 400),
    last_assistant_message: p.last_assistant_message?.slice(0, 400),
    error: typeof p.error === 'string' ? p.error.slice(0, 200) : undefined,
  };
}

/** Antigravity's own payload, rewritten to the shape Claude Code and Codex use. */
export function fromAntigravity(p) {
  const root = p.rootConversationId || p.conversationId;
  const child = root !== p.conversationId;
  const args = p.toolCall?.args || {};
  let event = p.hookEventName;
  // A subagent's own turns must not replace the user's prompt or end the turn.
  if (child && !['PreToolUse', 'PostToolUse'].includes(event)) event = null;
  else if (event === 'PreInvocation') event = 'UserPromptSubmit';
  else if (event === 'Stop') {
    if (p.fullyIdle === false) event = null;
    else if (p.terminationReason === 'ERROR') event = 'StopFailure';
    else if (p.terminationReason === 'USER_CANCELED') event = 'Interrupt';
  }
  return {
    hook_event_name: event,
    session_id: root,
    agent_id: child ? p.conversationId : undefined,
    cwd: p.cwd || p.workspacePaths?.[0],
    prompt: p.lastUserInput,
    tool_name: p.toolCall?.name === 'ask_question' ? 'AskUserQuestion' : p.toolCall?.name,
    tool_input: { description: args.toolSummary, file_path: args.Path },
    error: p.error || undefined,
  };
}

/** Returns a report for Store.report, or null when the event changes nothing. */
export function hookToReport(platform, p, current) {
  if (!p?.session_id || !p.hook_event_name) return null;
  const r = (status, extra) => ({
    platform, key: p.session_id, name: p.folder || undefined, source: 'hook', status, ...extra,
  });
  switch (p.hook_event_name) {
    case 'SessionStart':
      // Also fires on compaction, in the middle of a turn.
      if (current && current.status !== 'offline') return r(undefined);
      return r('idle', { activity: null, message: null });
    case 'UserPromptSubmit':
      return r('working', { task: p.prompt, activity: null, message: null });
    case 'PreToolUse':
    case 'PostToolUse':
    case 'PostToolUseFailure':
      // A background subagent may still be busy after the main turn ended.
      if (p.agent_id && current?.status === 'done') return r(undefined);
      if (p.hook_event_name === 'PreToolUse' && p.tool_name === 'AskUserQuestion') {
        return r('waiting', { activity: null, message: '有問題要問你' });
      }
      return r('working', { activity: p.tool, message: null });
    case 'PermissionRequest':
      return r('waiting', { activity: p.tool, message: `等你核准：${p.tool || '工具使用'}` });
    case 'Notification':
      if (['permission_prompt', 'elicitation_dialog', 'elicitation_url_dialog', 'agent_needs_input'].includes(p.notification_type)) {
        // PermissionRequest arrives first and says which tool; keep its text.
        return r('waiting', current?.status === 'waiting' ? {} : { message: p.message });
      }
      return null;
    case 'Stop':
      return r('done', { activity: null, message: p.last_assistant_message ?? null });
    case 'StopFailure':
      return r('error', { activity: null, message: p.last_assistant_message || p.error || '這一輪因 API 錯誤中斷' });
    case 'Interrupt':
      return r('idle', { activity: null, message: '已被你中斷' });
    case 'SessionEnd':
      // `claude -p` can exit before its StopFailure hook gets through.
      return r('offline', { activity: null,
        message: ['working', 'waiting'].includes(current?.status) ? '結束時工作還沒完成' : undefined });
    default:
      return null;
  }
}
