// Remaining subscription usage, one pool per plan. Several agents can draw on
// the same pool (Duet and Claude Code share one Claude plan, for example).
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';

export const POOLS = ['claude', 'chatgpt', 'gemini', 'muse'];
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export class Usage extends EventEmitter {
  constructor({ file = null, now = Date.now } = {}) {
    super();
    this.file = file;
    this.now = now;
    this.pools = {};
    if (file && fs.existsSync(file)) {
      try { this.pools = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { console.error(`用量檔無法讀取，重新開始：${e.message}`); }
    }
  }

  /** windows: [{ name?, minutes, used (0-100), resetsAt (ms) }] */
  set(pool, windows, source) {
    if (!POOLS.includes(pool)) throw new TypeError('unknown pool');
    if (!Array.isArray(windows)) throw new TypeError('windows must be a list');
    const old = this.pools[pool]?.windows || [];
    const next = [];
    for (const w of windows.slice(0, 6)) {
      const used = num(w?.used);
      if (used === null) continue;
      const cur = { name: w.name ? String(w.name).slice(0, 40) : null, minutes: num(w.minutes), used: Math.max(0, Math.min(100, used)), resetsAt: num(w.resetsAt) };
      if (source === 'statusline' || source === 'cloud') {
        // Every open session reports the numbers it saw last, so an idle one
        // can be behind. Usage only grows within a window: keep the newest.
        const prev = old.find((o) => o.minutes === cur.minutes);
        if (prev?.resetsAt && cur.resetsAt) {
          if (cur.resetsAt < prev.resetsAt - 60_000) { next.push(prev); continue; }
          if (Math.abs(cur.resetsAt - prev.resetsAt) <= 60_000) cur.used = Math.max(cur.used, prev.used);
        }
      }
      next.push(cur);
    }
    if (!next.length) return;
    this.pools[pool] = { windows: next, updatedAt: this.now(), source, error: null };
    this.save();
  }

  fail(pool, error) {
    if (this.pools[pool]?.error === error) return;
    this.pools[pool] = { windows: [], ...this.pools[pool], error };
    this.save();
  }

  save() {
    if (this.file) {
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.pools), { mode: 0o600 });
      fs.renameSync(`${this.file}.tmp`, this.file);
    }
    this.emit('change');
  }
}

/** Claude Code status line JSON -> windows. Absent for API-key users. */
export function claudeWindows(rateLimits) {
  return [['five_hour', 300], ['seven_day', 10_080]].flatMap(([key, minutes]) => {
    const w = rateLimits?.[key];
    return num(w?.used_percentage) === null ? [] : [{ minutes, used: w.used_percentage, resetsAt: num(w.resets_at) && w.resets_at * 1000 }];
  });
}

/** What a cloud session of Claude Code sees of the plan (`unifiedWindows`), handed in by an agent: check everything. */
export function cloudWindows(unified, now = Date.now()) {
  if (typeof unified === 'string') { try { unified = JSON.parse(unified); } catch { return []; } } // some agents send it as text
  unified = unified?.unifiedWindows ?? unified;
  return [['five_hour', 300], ['seven_day', 10_080]].flatMap(([key, minutes]) => {
    const w = unified?.[key];
    const resetsAt = num(w?.resetsAt) && w.resetsAt * 1000;
    return num(w?.utilization) === null || w.utilization < 0 || !(resetsAt > now && resetsAt <= now + (minutes + 5) * 60_000) ? [] : [{ minutes, used: w.utilization * 100, resetsAt }];
  });
}

/** Codex app-server `account/rateLimits/read` result -> windows. */
export function codexWindows(result) {
  const main = result?.rateLimits;
  const extra = Object.entries(result?.rateLimitsByLimitId || {})
    .filter(([id]) => main && id !== (main.limitId ?? 'codex')).map(([, s]) => s);
  return [main, ...extra].flatMap((s, i) => [s?.primary, s?.secondary].filter(Boolean).map((w) => ({
    name: i ? s.limitName || s.limitId : null, minutes: w.windowDurationMins, used: w.usedPercent, resetsAt: num(w.resetsAt) && w.resetsAt * 1000,
  })));
}

/** `agy -p /usage --output-format json` -> windows, Gemini's own models only. */
export function antigravityWindows(result) {
  return (result?.command?.data?.groups || []).flatMap((g) => g.buckets || []).flatMap((b) => {
    const minutes = { 'gemini-5h': 300, 'gemini-weekly': 10_080 }[b.id];
    return minutes && num(b.remaining_fraction) !== null
      ? [{ minutes, used: 100 - b.remaining_fraction * 100, resetsAt: Date.parse(b.reset_time) || null }] : [];
  }).sort((x, y) => x.minutes - y.minutes);
}
