import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = process.env.AGENT_DASHBOARD_DATA || path.join(ROOT, 'data');

export function loadConfig() {
  const read = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));
  const defaults = read('config.example.json');
  const own = fs.existsSync(path.join(ROOT, 'config.json')) ? read('config.json') : {};
  const config = { ...defaults, ...own };
  if (process.env.PORT) config.port = Number(process.env.PORT);
  return config;
}

// admin: opens the dashboard. report: can only send status, so it is the one
// handed to cloud agents.
export function loadTokens() {
  const file = path.join(DATA_DIR, 'tokens.json');
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const make = () => crypto.randomBytes(24).toString('base64url');
  const tokens = { admin: make(), report: make() };
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(tokens, null, 2), { mode: 0o600 });
  return tokens;
}
