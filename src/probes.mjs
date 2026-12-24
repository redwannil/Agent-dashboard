// Asks local services whether they are up. Being up is "idle", never "working":
// neither probe can tell whether a request is running.
async function check(p) {
  const url = p.type === 'ollama' ? new URL('/api/ps', p.url) : p.url;
  const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
  if (p.type !== 'ollama') {
    // 401/404 still prove that something is listening; 5xx is a fault.
    return res.status >= 500 ? { status: 'error', message: `服務回應 HTTP ${res.status}` } : { status: 'idle', message: '服務運作中' };
  }
  if (!res.ok) return { status: 'error', message: `Ollama 回應 HTTP ${res.status}` };
  const names = ((await res.json()).models || []).map((m) => m.name);
  return { status: 'idle', message: names.length ? `已載入 ${names.join('、')}` : '服務運作中，沒有載入模型' };
}

export async function runProbe(p, store) {
  let r;
  try { r = await check(p); } catch { r = { status: 'offline', message: '連不上服務' }; }
  const id = { platform: 'local', key: p.id };
  const cur = store.get(`local:${p.id}`);
  // The same agent may also report its own work: a healthy probe must not hide that.
  if (r.status === 'idle' && cur?.source === 'report' && cur.status !== 'offline') return;
  store.report({ ...id, name: p.name, source: 'probe', ...r });
}

export function startProbes(probes, store, ms = 15_000) {
  const tick = () => Promise.allSettled(probes.map((p) => runProbe(p, store)));
  tick();
  return setInterval(tick, ms);
}
