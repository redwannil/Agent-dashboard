// Made-up agents, shown only by `npm run demo` and labelled as such on the page.
export function seedDemo(store, usage) {
  const real = store.now;
  const end = Date.now();
  const play = (who, steps) => {
    for (const [minAgo, status, rest = {}] of steps) {
      store.now = () => end - minAgo * 60_000;
      store.report({ ...who, status, activity: null, message: null, ...rest });
    }
  };
  play({ platform: 'claude-code', key: 'a1', name: 'shop-api', source: 'hook' }, [
    [410, 'working', { task: '幫結帳流程補上整合測試' }], [350, 'done'], [190, 'working', { task: '把付款服務升級到新版 SDK' }],
    [120, 'waiting'], [95, 'working'], [4, 'waiting', { activity: 'Bash：Run database migration', message: '等你核准：Bash：Run database migration' }]]);
  play({ platform: 'claude-code', key: 'b2', name: 'agent-dashboard', source: 'hook' }, [
    [75, 'idle'], [52, 'working', { task: '修正手機版的時間軸排版', activity: 'Edit：style.css' }], [0.3, 'working', { activity: 'Edit：style.css' }]]);
  play({ platform: 'codex', key: 'c3', name: 'data-pipeline', source: 'hook' }, [
    [300, 'working', { task: '把夜間匯入改成分批處理' }], [210, 'error'], [180, 'working'], [38, 'done', { message: '分批匯入完成，12 個測試全部通過。' }]]);
  play({ platform: 'duet' }, [
    [640, 'working', { task: '整理今日簡報' }], [610, 'done'], [130, 'working', { task: '整理第四季客戶回饋並做成報告', progress: 60 }], [6, 'working', { progress: 60, message: '已讀完 48 封信，正在分類' }]]);
  play({ platform: 'dot' }, [
    [500, 'working', { task: '比較三家機房的報價' }], [430, 'waiting'], [260, 'working'], [95, 'working', { message: '等第三家回信' }]]);
  play({ platform: 'muse' }, [
    [240, 'working', { task: '訂一月去東京的機票' }], [22, 'error', { message: '航空公司網站登入失敗，需要重新連結帳號' }]]);
  play({ platform: 'local', key: 'ollama', name: 'Ollama', source: 'probe' }, [[700, 'idle'], [0.1, 'idle', { message: '已載入 qwen3:14b' }]]);
  play({ platform: 'local', key: 'lmstudio', name: 'LM Studio', source: 'probe' }, [[600, 'idle'], [330, 'offline'], [0.1, 'offline', { message: '連不上服務' }]]);
  store.now = real;
  const H = 3600_000;
  usage.set('claude', [{ minutes: 300, used: 64, resetsAt: end + 2.2 * H }, { minutes: 10_080, used: 71, resetsAt: end + 74 * H }], 'demo');
  usage.set('chatgpt', [{ minutes: 300, used: 12, resetsAt: end + 1.5 * H }, { minutes: 10_080, used: 28, resetsAt: end + 50 * H }], 'demo');
}
