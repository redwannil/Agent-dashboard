// Made-up agents, shown only by `npm run demo` and labelled as such on the page.
import { Team, buildMembers } from './members.mjs';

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
  play({ platform: 'gemini', key: 'g1', name: 'travel-site', source: 'hook' }, [
    [160, 'working', { task: '整理首頁圖片的替代文字' }], [18, 'working', { activity: 'view_file：index.html' }], [2, 'working', { activity: 'replace_file_content：index.html' }]]);
  play({ platform: 'codex', key: 'gh-demo', name: 'travel-site', source: 'github' }, [
    [55, 'working', { task: '訂房頁加上日期檢查', message: 'PR #12（4f1c2ab）的自動檢查還在跑' }], [48, 'done', { message: 'PR #12（4f1c2ab），自動檢查都過了' }]]);
  store.now = real;
  const H = 3600_000;
  usage.set('claude', [{ minutes: 300, used: 64, resetsAt: end + 2.2 * H }, { minutes: 10_080, used: 71, resetsAt: end + 74 * H }], 'demo');
  usage.set('gemini', [{ minutes: 300, used: 35, resetsAt: end + 3 * H }, { minutes: 10_080, used: 46, resetsAt: end + 96 * H }], 'demo');
  usage.set('chatgpt', [{ minutes: 300, used: 12, resetsAt: end + 1.5 * H }, { minutes: 10_080, used: 28, resetsAt: end + 50 * H }], 'demo');
}

/** Stand-in agents, so the demo can play a whole mission without calling anyone. */
export function demoTeam() {
  let reviews = 0;
  const wait = (ms, signal) => new Promise((ok, no) => {
    const t = setTimeout(ok, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); no(new Error('已停止')); }, { once: true });
  });
  const team = new Team(buildMembers().map((m) => ({ ...m, available: true })));
  team.check = async () => {};
  team.run = async (m, { prompt, signal }) => {
    await wait(Number(process.env.DEMO_STEP_MS) || 5000 + Math.random() * 3000, signal);
    if (prompt.includes('"steps"')) {
      return JSON.stringify({ steps: [
        { id: '1', kind: 'research', title: '查三個競品', after: [] }, { id: '2', kind: 'errand', title: '整理客戶來信', after: [] },
        { id: '3', kind: 'code', title: '做出比較頁面', after: ['1', '2'] }] });
    }
    if (prompt.includes('"issues"')) {
      return JSON.stringify(reviews++ % 2 ? { summary: '（示範）三個競品的價格都附了來源，頁面在手機上也正常。', issues: [] }
        : { summary: '（示範）第二個競品的價格沒有來源。', issues: [{ must_fix: true, text: '補上第二個競品的價格來源' }] });
    }
    return `（示範）${m.name} 的成果`;
  };
  return team;
}
