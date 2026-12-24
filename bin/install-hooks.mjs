#!/usr/bin/env node
// Adds (or, with --remove, takes out) the dashboard's hooks in the user-level
// Claude Code and Codex settings. Other hooks and settings are left alone.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, DATA_DIR } from '../src/config.mjs';

const SCRIPT = path.join(ROOT, 'bin', 'report.mjs').replaceAll('\\', '/');
const STATUSLINE = path.join(ROOT, 'bin', 'statusline.mjs').replaceAll('\\', '/');
const ORIGINAL = path.join(DATA_DIR, 'statusline-original.json');
const COMMON = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PermissionRequest', 'Stop', 'Interrupt', 'SessionEnd'];
const EVENTS = {
  'claude-code': [...COMMON, 'PostToolUseFailure', 'Notification', 'StopFailure'],
  codex: COMMON,
};

const ours = (h) => typeof h.command === 'string' && h.command.includes(SCRIPT);

export function withoutHooks(settings) {
  const hooks = {};
  for (const [event, groups] of Object.entries(settings.hooks || {})) {
    const kept = groups
      .map((g) => (g.hooks?.some(ours) ? { ...g, hooks: g.hooks.filter((h) => !ours(h)) } : g))
      .filter((g) => !g.hooks || g.hooks.length);
    if (kept.length) hooks[event] = kept;
  }
  const { hooks: _, ...rest } = settings;
  return Object.keys(hooks).length ? { ...rest, hooks } : rest;
}

export function withHooks(settings, platform) {
  const out = withoutHooks(settings);
  const hooks = { ...out.hooks };
  for (const e of EVENTS[platform]) {
    hooks[e] = [...(hooks[e] || []), { hooks: [{ type: 'command', command: `node "${SCRIPT}" ${platform}`, timeout: 5 }] }];
  }
  return { ...out, hooks };
}

/** Antigravity groups handlers under a name, so ours is one removable entry. */
export function withAntigravityHooks(settings) {
  const handler = { type: 'command', command: `node "${SCRIPT}" gemini`, timeout: 5 };
  return { ...settings, 'agent-dashboard': {
    SessionStart: [handler], PreInvocation: [handler], Stop: [handler],
    PreToolUse: [{ matcher: '*', hooks: [handler] }], PostToolUse: [{ matcher: '*', hooks: [handler] }],
  } };
}

export function withoutAntigravityHooks({ 'agent-dashboard': _, ...rest }) { return rest; }

const lineIsOurs = (s) => Boolean(s.statusLine?.command?.includes(STATUSLINE));

/** Usage only reaches the outside through the status line, so ours wraps the user's. */
export function withStatusLine(settings) {
  if (lineIsOurs(settings)) return settings;
  return { ...settings, statusLine: { ...settings.statusLine, type: 'command', command: `node "${STATUSLINE}"` } };
}

export function withoutStatusLine(settings, original) {
  if (!lineIsOurs(settings)) return settings;
  const { statusLine: _, ...rest } = settings;
  return original ? { ...rest, statusLine: original } : rest;
}

function main() {
  const remove = process.argv.includes('--remove');
  const targets = [
    ['claude-code', process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'settings.json'],
    ['codex', process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'hooks.json'],
    ['gemini', path.join(os.homedir(), '.gemini', 'config'), 'hooks.json'],
  ];
  const gemini = path.join(os.homedir(), '.gemini');
  if (['antigravity-cli', 'antigravity'].some((d) => fs.existsSync(path.join(gemini, d)))) fs.mkdirSync(path.join(gemini, 'config'), { recursive: true });
  for (const [platform, dir, name] of targets) {
    if (!fs.existsSync(dir)) { console.log(`略過 ${platform}：找不到 ${dir}`); continue; }
    const file = path.join(dir, name);
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    if (text === null && remove) continue;
    let settings;
    try { settings = JSON.parse(text?.trim() || '{}'); }
    catch (e) { console.error(`略過 ${platform}：${file} 不是有效的 JSON，沒有更動（${e.message}）`); process.exitCode = 1; continue; }
    let result = platform === 'gemini' ? (remove ? withoutAntigravityHooks(settings) : withAntigravityHooks(settings))
      : remove ? withoutHooks(settings) : withHooks(settings, platform);
    if (platform === 'claude-code') {
      if (remove) {
        const original = fs.existsSync(ORIGINAL) ? JSON.parse(fs.readFileSync(ORIGINAL, 'utf8')) : null;
        result = withoutStatusLine(result, original);
      } else {
        if (!lineIsOurs(settings)) {
          fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
          fs.writeFileSync(ORIGINAL, JSON.stringify(settings.statusLine ?? null));
        }
        result = withStatusLine(result);
      }
    }
    const next = JSON.stringify(result, null, 2) + '\n';
    if (next === text) { console.log(`${platform}：已是最新`); continue; }
    if (text !== null) fs.copyFileSync(file, `${file}.bak-${Date.now()}`);
    fs.writeFileSync(file, next);
    console.log(`${platform}：${remove ? '已移除' : '已安裝'} hooks → ${file}`);
  }
  if (!remove) console.log('\n已經開著的 session 要重開才會出現。Codex 請再執行 /hooks，檢查並信任這些 hooks。');
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) main();
