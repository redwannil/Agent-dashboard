import { drawOffice, drawMissions, flyParcels } from '/office.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};
const HUB = 'hub' in document.documentElement.dataset; // hosted, not on this computer
const setText = (n, t) => { if (n.textContent !== t) n.textContent = t; };

const STATUS = {
  waiting: ['等你處理', '!'], error: ['出錯', '✕'], working: ['進行中', '▸'],
  done: ['已完成', '✓'], idle: ['待命', '–'], offline: ['離線', '○'], unknown: ['尚未接上', '?'],
};
const PLATFORM = {
  'claude-code': 'Claude Code', codex: 'Codex', gemini: 'Gemini', duet: 'Claude Duet', dot: 'ChatGPT Dot', muse: 'Muse', local: '地端服務', mission: '協作任務', 'claude-cloud': '雲端 Claude Code', 'codex-cloud': '雲端 Codex',
};
const GROUPS = [
  ['turn', '輪到你'], ['working', '進行中'], ['later', '稍後再看'], ['rest', '不用管'],
];
const PLATFORM_POOL = { 'claude-code': 'claude', duet: 'claude', codex: 'chatgpt', dot: 'chatgpt', gemini: 'gemini', muse: 'muse' };
const POOL = {
  claude: ['Claude', 'Claude Code、Duet、claude.ai 共用'],
  chatgpt: ['ChatGPT', 'Codex 和 Dot 交辦的工作共用'],
  gemini: ['Gemini', 'Antigravity CLI 的 Gemini 模型'],
  muse: ['Muse', 'Meta 沒有讀取管道，照 App 裡的用量表填寫'],
};
const WINDOW = 12 * 3600_000;
const platformName = (p) => PLATFORM[p] || p;

let state = null;
let skew = 0; // server clock minus browser clock
let filter = 'all';
let connected = false;
const open = new Set(JSON.parse(sessionStorage.getItem('fold') || '[]'));
const rows = new Map();
const now = () => Date.now() + skew;

function ago(ms) {
  const m = Math.floor(ms / 60_000);
  if (m < 1) return '不到 1 分';
  if (m < 60) return `${m} 分`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h} 小時 ${m % 60} 分` : `${h} 小時`;
  return `${Math.floor(h / 24)} 天`;
}
const clock = (t) => new Date(t - skew).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false });
const stamp = (t) => {
  const d = new Date(t - skew);
  return d.toDateString() === new Date().toDateString() ? clock(t) : `${d.getMonth() + 1}/${d.getDate()} ${clock(t)}`;
};

function agents() {
  const list = [...state.agents];
  for (const p of state.expected) {
    if (!list.some((a) => a.platform === p)) list.push({ id: `?${p}`, platform: p, status: 'unknown', history: [], events: [] });
  }
  return list;
}

const isStale = (a) => a.status === 'working'
  && now() - a.lastSeen > (state.staleMinutes[a.platform] ?? state.staleMinutes.default) * 60_000;

const snoozed = (a) => a.snoozeUntil > now();
/** What the user has to do about this agent, or null. */
function need(a) {
  if (a.open) return a.open.kind;
  return isStale(a) ? 'stale' : null;
}
const NEED_ORDER = ['waiting', 'error', 'stale', 'done'];
const needSince = (a) => a.open?.t ?? a.lastSeen;
function groupOf(a) {
  if (need(a)) return snoozed(a) ? 'later' : 'turn';
  return ['working', 'waiting'].includes(a.status) ? 'working' : 'rest';
}
// Blocked agents first, because one answer sets them going again; then oldest first.
const byNeed = (x, y) => NEED_ORDER.indexOf(need(x)) - NEED_ORDER.indexOf(need(y)) || needSince(x) - needSince(y) || x.id.localeCompare(y.id);

async function act(a, verb, body = {}) {
  const res = await fetch(`/api/agents/${encodeURIComponent(a.id)}/${verb}`, { method: 'POST', body: JSON.stringify(body) }).catch(() => null);
  return Boolean(res?.ok);
}
function actButtons(a, main) {
  const kind = need(a);
  const make = (label, verb, body, cls = '') => {
    const b = el('button', cls, label);
    b.type = 'button';
    b.addEventListener('click', async () => {
      b.disabled = true;
      if (!(await act(a, verb, body))) { b.disabled = false; b.textContent = '沒有成功，再試一次'; }
    });
    return b;
  };
  const out = [];
  if (a.source === 'mission' && a.status !== 'working') {
    const b = el('button', '', '看成果');
    b.type = 'button';
    b.addEventListener('click', () => openMission(a.id.slice('mission:'.length)));
    out.push(b);
  }
  if (kind && kind !== 'stale') out.push(make(kind === 'done' ? '驗收完了' : a.source === 'mission' && kind === 'waiting' ? '就這樣收下' : '處理好了', 'ack', {}, main ? 'primary' : ''));
  if (kind) out.push(make('30 分鐘後再說', 'snooze', { minutes: 30 }), make('明天再說', 'snooze', { minutes: minutesToMorning() }));
  return out;
}
function minutesToMorning() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return Math.round((d - Date.now()) / 60_000);
}

function makeRow(id) {
  const item = el('div', 'item');
  const row = el('button', 'row');
  row.type = 'button';
  const who = el('span', 'who');
  const icon = el('span', 'icon');
  icon.setAttribute('role', 'img');
  const names = el('span');
  const name = el('span', 'name');
  const platform = el('span', 'platform');
  names.append(name, platform);
  who.append(icon, names);
  const what = el('span', 'what');
  const task = el('span', 'task');
  const sub = el('span', 'sub');
  what.append(task, sub);
  const strip = el('span', 'strip');
  const when = el('span', 'when');
  const dur = el('span');
  const note = el('small');
  when.append(dur, note);
  row.append(who, what, strip, when);
  const detail = el('div', 'detail');
  item.append(row, detail);
  row.addEventListener('click', () => {
    if (id.startsWith('?')) return openSetup();
    open.has(id) ? open.delete(id) : open.add(id);
    render();
  });
  return { item, row, icon, name, platform, task, sub, strip, dur, note, detail, sig: '' };
}

function drawStrip(r, a) {
  const end = now();
  const start = end - WINDOW;
  const segs = a.history.map((h, i) => ({ s: h.status, from: Math.max(h.t, start), to: a.history[i + 1]?.t ?? end })).filter((x) => x.to > start);
  while (r.strip.children.length > segs.length) r.strip.lastChild.remove();
  segs.forEach((g, i) => {
    const n = r.strip.children[i] || r.strip.appendChild(el('i'));
    n.dataset.s = g.s;
    // Anchored on the right: a segment too short to draw grows into the past, not past "now".
    n.style.right = `${((end - g.to) / WINDOW) * 100}%`;
    n.style.width = `${((g.to - g.from) / WINDOW) * 100}%`;
    n.dataset.tip = `${STATUS[g.s][0]}　${clock(g.from)}–${i === segs.length - 1 ? '現在' : clock(g.to)}（${ago(g.to - g.from)}）`;
  });
}

function drawDetail(r, a) {
  const show = open.has(a.id);
  r.detail.hidden = !show;
  if (!a.id.startsWith('?')) r.row.setAttribute('aria-expanded', String(show));
  if (!show) { r.sig = ''; return; }
  const sig = JSON.stringify([a.events, a.task, a.message, a.url, need(a)]);
  if (sig === r.sig) return;
  r.sig = sig;
  const parts = [];
  if (a.task) parts.push(el('p', 'full', a.task));
  if (a.message && a.message !== a.task) parts.push(el('p', 'full', a.message));
  const ol = el('ol');
  for (const e of a.events.slice(-12).reverse()) {
    const li = el('li');
    li.append(el('span', '', stamp(e.t)), el('span', '', STATUS[e.status][0]), el('span', '', e.text));
    ol.append(li);
  }
  parts.push(ol);
  const links = el('div', 'links');
  if (a.url) {
    const link = el('a', '', '開啟這個任務');
    link.href = a.url; link.target = '_blank'; link.rel = 'noopener noreferrer';
    links.append(link);
  }
  links.append(...actButtons(a, false));
  if (!['probe', 'github'].includes(a.source) && !(a.source === 'mission' && a.status === 'working')) {
    const del = el('button', '', '從清單移除');
    del.type = 'button';
    del.addEventListener('click', async () => {
      const res = await fetch(`/api/agents/${encodeURIComponent(a.id)}`, { method: 'DELETE' }).catch(() => null);
      if (!res?.ok) del.textContent = '移除失敗，再試一次';
    });
    links.append(del);
  }
  if (links.children.length) parts.push(links);
  r.detail.replaceChildren(...parts);
}

function drawRow(a) {
  if (!rows.has(a.id)) rows.set(a.id, makeRow(a.id));
  const r = rows.get(a.id);
  const [label, glyph] = STATUS[a.status];
  r.icon.dataset.s = a.status;
  setText(r.icon, glyph);
  r.icon.setAttribute('aria-label', label);
  const pname = platformName(a.platform);
  setText(r.name, a.name || pname);
  setText(r.platform, a.name && a.name !== pname ? pname : label);
  const unknown = a.status === 'unknown';
  const lines = unknown ? ['還沒收到任何回報', '點這裡看怎麼接上']
    : [a.task, a.status === 'waiting' || a.status === 'error' ? a.message : a.activity || a.message].filter(Boolean);
  if (Number.isFinite(a.progress)) lines[1] = `${a.progress}%${lines[1] ? `　${lines[1]}` : ''}`;
  setText(r.task, lines[0] || '沒有任務說明');
  setText(r.sub, lines[1] || '');
  setText(r.dur, unknown ? '' : ago(now() - a.since));
  setText(r.note, unknown ? '' : snoozed(a) ? `${stamp(a.snoozeUntil)} 再提醒`
    : a.status === 'waiting' && !a.open ? '等它繼續' : a.status === 'offline' && a.open?.kind === 'done' ? '待驗收'
    : isStale(a) ? `${ago(now() - a.lastSeen)}沒消息` : '');
  drawStrip(r, a);
  drawDetail(r, a);
  return r.item;
}

function drawHeadline(list) {
  const groups = Object.groupBy(list, groupOf);
  const n = (k) => groups[k]?.length || 0;
  const turn = n('turn');
  const work = n('working');
  setText($('headline'), focusing() ? '專注中' : turn ? `${turn} 件事輪到你` : work ? '現在沒有事要你處理' : '目前沒有 agent 在工作');
  document.title = turn && !focusing() ? `(${turn}) Agent 儀表板` : 'Agent 儀表板';
  const inHand = turn + work + n('later');
  const limit = state.wipLimit;
  let text = '';
  if (inHand > limit) text = `手上有 ${inHand} 件，超過你設的上限 ${limit} 件。先收尾，再派新工作。`;
  else if (inHand === limit) text = `手上 ${inHand} 件，剛好到上限。收掉一件再派新的。`;
  else {
    const pool = roomiest();
    text = `手上 ${inHand} 件，還可以再派 ${limit - inHand} 件。${pool ? `額度最充裕的是 ${POOL[pool][0]}。` : ''}`;
  }
  setText($('capacity'), focusing() ? '' : text);
}

// --- one thing at a time -------------------------------------------------
let nowSig = '';
function drawNow(list) {
  const a = list.filter((x) => groupOf(x) === 'turn').sort(byNeed)[0];
  const box = $('now');
  box.hidden = !a || focusing();
  if (box.hidden) { nowSig = ''; return; }
  const kind = need(a);
  const since = ago(now() - needSince(a));
  const sig = JSON.stringify([a.id, kind, a.task, a.message, a.url, since]);
  if (sig === nowSig) return;
  const hadFocus = box.contains(document.activeElement);
  nowSig = sig;
  const s = kind === 'stale' ? 'working' : kind;
  const line = el('div', 'state');
  const icon = el('span', 'icon', kind === 'stale' ? '?' : STATUS[s][1]);
  icon.dataset.s = kind === 'stale' ? 'unknown' : s;
  icon.setAttribute('aria-hidden', 'true');
  const pname = platformName(a.platform);
  const who = a.name && a.name !== pname ? `${a.name}（${pname}）` : pname;
  const what = { waiting: `在等你，等了 ${since}`, error: `出錯了，${since}前`, stale: `已經 ${since}沒消息，可能卡住了`, done: `做完了，等你驗收 ${since}` }[kind];
  line.append(icon, el('span', '', `${who}${what}`));
  const acts = el('div', 'acts');
  if (a.url) {
    const link = el('a', '', '開啟這個任務');
    link.href = a.url; link.target = '_blank'; link.rel = 'noopener noreferrer';
    acts.append(link);
  }
  acts.append(...actButtons(a, true));
  const parts = [line, el('h2', '', a.task || '沒有任務說明')];
  if (a.message) parts.push(el('p', 'msg', a.message));
  if (a.source === 'hook') parts.push(el('p', 'where', `到 ${a.name} 資料夾的 ${pname} session 處理`));
  box.replaceChildren(...parts, acts);
  if (hadFocus) box.querySelector('button, a')?.focus();
}

// --- focus time ----------------------------------------------------------
let focusEnd = Number(localStorage.getItem('focusEnd')) || 0;
const focusing = () => focusEnd > Date.now();
function setFocus(end) {
  focusEnd = end;
  localStorage.setItem('focusEnd', String(end));
  render();
}
$('focus').addEventListener('click', () => setFocus(focusing() ? 0 : Date.now() + state.focusMinutes * 60_000));
function drawFocus(list) {
  if (focusEnd && !focusing()) {
    focusEnd = 0;
    localStorage.setItem('focusEnd', '0');
    const n = list.filter((a) => groupOf(a) === 'turn').length;
    if (notifyOn) new Notification('專注時間結束', { body: n ? `有 ${n} 件事輪到你` : '沒有事要你處理', tag: 'focus' });
  }
  const on = focusing();
  $('focus').setAttribute('aria-pressed', String(on));
  setText($('focus'), on ? '結束專注' : `專注 ${state.focusMinutes} 分鐘`);
  $('views').hidden = on;
  $('office-view').hidden = on || view !== 'office';
  for (const id of ['usage', 'board']) $(id).hidden = on || view !== 'list';
  $('focus-panel').hidden = !on;
  if (!on) return;
  const n = list.filter((a) => groupOf(a) === 'turn').length;
  setText($('focus-left'), `還有 ${Math.ceil((focusEnd - Date.now()) / 60_000)} 分鐘`);
  setText($('focus-count'), n ? `累積了 ${n} 件，結束後再一起看。` : '目前沒有累積的事。');
}

// --- remaining usage -----------------------------------------------------
const windowName = (w) => [w.name, w.minutes === 10_080 ? '每週' : w.minutes >= 1440 ? `${Math.round(w.minutes / 1440)} 天` : w.minutes ? `${Math.round(w.minutes / 60)} 小時` : '目前額度'].filter(Boolean).join(' ');
const visiblePools = () => Object.keys(POOL).filter((p) => state.expected.some((e) => PLATFORM_POOL[e] === p) || state.usage[p]?.windows.length || (HUB && state.members.some((m) => m.pool === p && m.available)));
const live = (w) => !w.resetsAt || w.resetsAt > now();

/** Straight-line forecast from the average pace since the window opened. */
function forecast(w, at) {
  if (!w.resetsAt || !w.minutes || w.used >= 100) return null;
  const start = w.resetsAt - w.minutes * 60_000;
  const elapsed = at - start;
  if (w.used < 1 || elapsed < w.minutes * 60_000 * 0.05) return null;
  const total = w.used / (elapsed / (w.minutes * 60_000));
  return total > 100 ? { runsOut: start + (elapsed * 100) / w.used } : { left: Math.round(100 - total) };
}
/** The plan with the most to spare for the time left, by its longest window. */
function roomiest() {
  const scored = visiblePools().flatMap((p) => {
    const u = state.usage[p];
    if (!u?.windows.length || !u.windows.every((w) => live(w) && w.used < 95)) return [];
    const w = [...u.windows].sort((x, y) => (y.minutes || 0) - (x.minutes || 0))[0];
    if (!w.resetsAt || !w.minutes) return [];
    return [[p, 100 - w.used - ((w.resetsAt - now()) / (w.minutes * 60_000)) * 100]];
  }).sort((x, y) => y[1] - x[1]);
  return scored.length > 1 ? scored[0][0] : null;
}

let usageSig = '';
function drawUsage() {
  const sig = JSON.stringify([state.usage, visiblePools(), Math.floor(now() / 60_000)]);
  if (sig === usageSig) return;
  const hadFocus = $('usage').contains(document.activeElement);
  usageSig = sig;
  $('usage').replaceChildren(...visiblePools().map((p) => {
    const u = state.usage[p];
    const box = el('div', 'pool');
    box.append(el('h2', '', `${POOL[p][0]} 剩餘用量`), el('p', 'shared', POOL[p][1]));
    for (const w of u?.windows || []) {
      const row = el('div', 'win');
      const line = el('div', 'line');
      const left = Math.round(100 - w.used);
      line.append(el('span', '', windowName(w)), el('b', '', live(w) ? `剩 ${left}%` : '已重置'));
      row.append(line);
      if (live(w)) {
        const meter = el('div', `meter${left <= 5 ? ' out' : left <= 20 ? ' low' : ''}`);
        meter.append(el('i'));
        meter.firstChild.style.width = `${left}%`;
        const f = forecast(w, u.updatedAt);
        const hint = left <= 0 ? '用完了' : f?.runsOut ? `照目前速度，${stamp(f.runsOut)} 左右用完` : f ? `照目前速度，重置時還會剩 ${f.left}%` : '';
        row.append(meter, el('p', 'fine', [w.resetsAt && `${stamp(w.resetsAt)} 重置`, hint].filter(Boolean).join('。')));
      } else row.append(el('p', 'fine', '等下一次使用後更新'));
      box.append(row);
    }
    const notes = [];
    if (u?.error) notes.push(u.error);
    else if (!u?.windows.length && p === 'claude') notes.push(HUB ? '雲端的 Claude Code 下次交件時會一起回報' : '執行 npm run hooks:install，再用一次 Claude Code 就會出現');
    if (u?.updatedAt && now() - u.updatedAt > 10 * 60_000) notes.push(`${ago(now() - u.updatedAt)}前的數字`);
    if (notes.length) box.append(el('p', 'fine', notes.join('。')));
    if (p === 'muse') box.append(fillButton(p, u?.windows.length ? '更新數字' : '填寫用量'));
    return box;
  }), ...(HUB ? [fillButton('chatgpt', '自己填用量')] : []));
  if (hadFocus) $('usage').querySelector('button')?.focus();
}
function fillButton(pool, text) {
  const b = el('button', 'fill', text);
  b.type = 'button';
  b.addEventListener('click', () => { $('m-error').textContent = ''; $('m-pool').value = pool; $('manual').showModal(); });
  return b;
}
$('m-pool').replaceChildren(...Object.entries(POOL).map(([id, [name]]) => new Option(name, id)));
$('close-manual').addEventListener('click', () => $('manual').close());
$('m-save').addEventListener('click', async () => {
  const windows = [];
  for (const [key, minutes] of [['5h', 300], ['week', 10_080]]) {
    if (!$(`m-${key}`).value && !$(`m-${key}`).validity.badInput) continue;
    const left = $(`m-${key}`).valueAsNumber;
    if (!(left >= 0 && left <= 100)) { $('m-error').textContent = '請填 0 到 100 之間的數字。'; return; }
    const at = $(`m-${key}-reset`).value;
    const resetsAt = at ? new Date(at).getTime() + skew : null;
    if (resetsAt && resetsAt < now()) { $('m-error').textContent = '重置時間要在未來。'; return; }
    windows.push({ minutes, used: 100 - left, resetsAt });
  }
  if (!windows.length) { $('m-error').textContent = '至少填一個剩餘用量。'; return; }
  const r = await post('/api/usage', { pool: $('m-pool').value, windows });
  if (!r.ok) { $('m-error').textContent = '沒有存成功，請再試一次。'; return; }
  $('manual').close();
  for (const x of $('manual').querySelectorAll('input')) x.value = '';
});

function drawFilters(list) {
  const present = [...new Set(list.map((a) => a.platform))];
  if (filter !== 'all' && !present.includes(filter)) filter = 'all';
  const want = ['all', ...present];
  const box = $('filters');
  if ([...box.children].map((b) => b.dataset.p).join() !== want.join()) {
    box.replaceChildren(...want.map((p) => {
      const b = el('button', '', p === 'all' ? '全部' : platformName(p));
      b.type = 'button';
      b.dataset.p = p;
      b.addEventListener('click', () => { filter = p; render(); });
      return b;
    }));
  }
  for (const b of box.children) b.setAttribute('aria-pressed', String(b.dataset.p === filter));
}

const groupNodes = new Map();
function render() {
  if (!state) return;
  const all = agents();
  drawHeadline(all);
  drawFocus(all);
  drawNow(all);
  drawUsage();
  drawTeam(all);
  drawMember();
  drawFilters(all);
  const list = all.filter((a) => filter === 'all' || a.platform === filter);
  const root = $('groups');
  let at = 0;
  for (const [key, title] of GROUPS) {
    let mine = list.filter((a) => groupOf(a) === key)
      .sort(key === 'turn' ? byNeed : (x, y) => (y.since || 0) - (x.since || 0) || x.id.localeCompare(y.id));
    // The first one is already shown in full above.
    if (key === 'turn' && filter === 'all') mine = mine.slice(1);
    let g = groupNodes.get(key);
    if (!g) {
      const section = el('section', `group ${key}`);
      const h = el('h2');
      // What needs no attention stays folded until asked for.
      const label = key === 'rest' ? h.appendChild(el('button', 'fold')) : h;
      const name = label.appendChild(document.createTextNode(title));
      const count = label.appendChild(el('span'));
      const box = el('div', 'list');
      section.append(h, box);
      if (key === 'rest') {
        label.type = 'button';
        label.addEventListener('click', () => {
          open.has('#rest') ? open.delete('#rest') : open.add('#rest');
          sessionStorage.setItem('fold', JSON.stringify(open.has('#rest') ? ['#rest'] : []));
          render();
        });
      }
      groupNodes.set(key, g = { section, count, box, label, name });
    }
    if (!mine.length) { g.section.remove(); g.box.replaceChildren(); continue; }
    if (key === 'turn') setText(g.name, filter === 'all' ? '接下來輪到你' : title);
    const folded = key === 'rest' && !open.has('#rest');
    if (key === 'rest') g.label.setAttribute('aria-expanded', String(!folded));
    g.box.hidden = folded;
    setText(g.count, key === 'rest' ? `${mine.length} 個，${folded ? '展開' : '收起'}` : String(mine.length));
    // Move only what is out of place, so focus and clicks survive updates.
    mine.forEach((a, i) => {
      const node = drawRow(a);
      if (g.box.children[i] !== node) g.box.insertBefore(node, g.box.children[i] || null);
    });
    while (g.box.children.length > mine.length) g.box.lastChild.remove();
    if (root.children[at] !== g.section) root.insertBefore(g.section, root.children[at] || null);
    at++;
  }
  const ids = new Set(all.map((a) => a.id));
  for (const id of rows.keys()) if (!ids.has(id)) { rows.delete(id); open.delete(id); }
  const banner = $('banner');
  const text = !connected ? '和儀表板服務斷線了，畫面停在最後一次更新。正在重新連線…' + (HUB ? '一直連不上的話，請重新整理頁面，可能要重新登入。' : '') : state.demo ? '這是示範資料，不是你真正的 agent。' : '';
  setText(banner, text);
  banner.hidden = !text;
}

// --- notifications -------------------------------------------------------
let notifyOn = localStorage.getItem('notify') === '1' && 'Notification' in window && Notification.permission === 'granted';
const drawNotify = () => {
  $('notify').setAttribute('aria-pressed', String(notifyOn));
  $('notify').textContent = notifyOn ? '通知已開啟' : '通知我';
};
if (!('Notification' in window)) $('notify').hidden = true;
$('notify').title = '只在 agent 等你或出錯時通知。完成的會排進清單，不打斷你';
$('notify').addEventListener('click', async () => {
  if (!notifyOn && (await Notification.requestPermission()) !== 'granted') {
    $('notify').textContent = '瀏覽器封鎖了通知';
    return;
  }
  notifyOn = !notifyOn;
  localStorage.setItem('notify', notifyOn ? '1' : '0');
  drawNotify();
});
drawNotify();

function notifyChanges(before, after) {
  if (!notifyOn || !before || focusing()) return;
  const old = new Map(before.agents.map((a) => [a.id, a]));
  for (const a of after.agents) {
    const prev = old.get(a.id);
    if (!['waiting', 'error'].includes(a.open?.kind) || prev?.open?.t === a.open.t) continue;
    const n = new Notification(`${a.name || platformName(a.platform)}：${STATUS[a.status][0]}`, { body: a.message || a.task || '', tag: a.id });
    n.onclick = () => { window.focus(); n.close(); };
  }
}

// --- office view and missions --------------------------------------------
let view = localStorage.getItem('view') === 'list' ? 'list' : 'office';
function setView(v) {
  view = v;
  localStorage.setItem('view', v);
  render();
}
for (const b of $('views').children) b.addEventListener('click', () => setView(b.dataset.v));

/** The bars under a desk. A window that has been reset since is full again. */
function stamina(pool) {
  const ws = (state.usage[pool]?.windows || []).filter((w) => !w.name).sort((x, y) => (x.minutes || 0) - (y.minutes || 0));
  if (!ws.length) return [300, 10_080].map((minutes) => ({ name: windowName({ minutes }), left: null, tip: '還沒收到數字' }));
  return ws.map((w) => ({ name: windowName(w), left: live(w) ? 100 - w.used : 100, tip: live(w) && w.resetsAt ? `${stamp(w.resetsAt)} 重置` : '' }));
}
const SETUP_AT = (id) => ({ 'claude-cloud': 'claude', 'codex-cloud': 'codex', duet: 'others', dot: 'others', muse: 'others', ollama: HUB ? 'pc' : 'probes' })[id] || (HUB ? 'pc' : 'local');
// One agent: how much is left, and whether it takes new work.
let memberId = null;
function drawMember() {
  const m = state.members.find((x) => x.id === memberId);
  if (!m || !$('member').open) return;
  setText($('mb-title'), m.name);
  setText($('mb-note'), m.resting ? '休息中，不會接新工作。設定都還在，隨時可以叫它回來。' : '休息時不會接新工作，手上的會做完，設定都會留著。');
  setText($('mb-left'), m.pool ? stamina(m.pool).map((w) => `${w.name}${w.left === null ? '未知' : `剩 ${Math.round(w.left)}%${w.tip ? `（${w.tip}）` : ''}`}`).join('，') : '不耗訂閱用量');
  setText($('mb-rest'), m.resting ? '叫它回來工作' : '讓它休息');
}
function openMember(id) {
  memberId = id;
  $('mb-error').textContent = '';
  $('member').showModal();
  drawMember();
}
$('mb-rest').addEventListener('click', async () => {
  const m = state.members.find((x) => x.id === memberId);
  $('mb-rest').disabled = true;
  const r = await post(`/api/members/${memberId}/rest`, { on: !m.resting });
  $('mb-rest').disabled = false;
  if (!r.ok) { $('mb-error').textContent = r.error; return; }
  $('member').close();
});
$('mb-work').addEventListener('click', () => {
  $('member').close();
  filter = memberId === 'ollama' ? 'local' : memberId;
  setView('list');
});
$('mb-setup').addEventListener('click', () => { $('member').close(); openSetup(SETUP_AT(memberId)); });

function drawTeam(all) {
  for (const b of $('views').children) b.setAttribute('aria-pressed', String(b.dataset.v === view));
  if (view !== 'office' || focusing()) return;
  drawOffice($('office'), state, {
    el, setText, need, isSnoozed: snoozed, stamina, turn: all.filter((a) => groupOf(a) === 'turn').length,
    openNow: () => { if (!$('now').hidden) $('now').scrollIntoView({ block: 'center' }); },
    openMember: (id, mood) => {
      if (mood === 'absent') return openSetup(SETUP_AT(id));
      openMember(id);
    },
  });
  drawMissions($('missions'), state, {
    el, openMission, waiting: missionOpen,
    stop: async (id, b) => { b.disabled = true; if (!(await post(`/api/missions/${id}/stop`)).ok) { b.disabled = false; b.textContent = '沒有停成功，再試一次'; } },
    close: async (id, b) => { b.disabled = true; if (!(await post(missionRow(id))).ok) { b.disabled = false; b.textContent = '沒有成功，再試一次'; } },
    pastOpen: () => open.has('#past'),
    togglePast: () => { open.has('#past') ? open.delete('#past') : open.add('#past'); render(); },
  });
}

const missionRow = (id) => `/api/agents/${encodeURIComponent(`mission:${id}`)}/ack`;
const missionOpen = (id) => Boolean(state.agents.find((a) => a.id === `mission:${id}`)?.open);

async function post(url, body = {}) {
  const res = await fetch(url, { method: 'POST', body: JSON.stringify(body) }).catch(() => null);
  if (!res) return { error: '連不上儀表板服務' };
  const out = await res.json().catch(() => ({}));
  return res.ok ? { ok: true, ...out } : { error: out.error || `HTTP ${res.status}` };
}
for (const b of document.querySelectorAll('[data-close]')) b.addEventListener('click', () => b.closest('dialog').close());

$('open-mission').addEventListener('click', () => {
  $('nm-error').textContent = '';
  $('nm-dirs').replaceChildren(...[...new Set(state.missions.map((m) => m.source).filter(Boolean))].map((d) => { const o = el('option'); o.value = d; return o; }));
  if (HUB) {
    const picked = $('nm-folder').value;
    $('nm-folder').replaceChildren(new Option('不用專案', ''), ...state.devices.flatMap((d) => d.folders.map((f) => new Option(`${f}（${d.name}${d.online ? '' : '，離線中，開機後才會做'}）`, `${d.id}/${f}`))), ...state.cloud.repos.map((r) => new Option(`${r.name}（GitHub，雲端做${r.private ? '' : '；公開專案，任務內容會公開'}）`, `gh:${r.name}`)));
    $('nm-folder').value = picked;
    if ($('nm-folder').selectedIndex < 0) $('nm-folder').value = '';
  }
  $('new-mission').showModal();
});
$('nm-go').addEventListener('click', async () => {
  $('nm-go').disabled = true;
  const r = await post('/api/missions', { goal: $('nm-goal').value, criteria: $('nm-criteria').value, dir: $('nm-dir').value, folder: $('nm-folder').value, split: $('nm-split').checked });
  $('nm-go').disabled = false;
  if (!r.ok) { $('nm-error').textContent = r.error; return; }
  $('nm-goal').value = $('nm-criteria').value = '';
  $('new-mission').close();
  setView('office');
});

let shown = null;
let shownMission = null;
async function openMission(id) {
  const res = await fetch(`/api/missions/${id}`).catch(() => null);
  const m = res?.ok ? await res.json() : null;
  shown = id;
  shownMission = m;
  $('rv-error').textContent = $('rv-note').value = '';
  $('revise').hidden = !m;
  $('rv-ok').hidden = !m || !missionOpen(id) || !['done', 'undecided'].includes(m.status);
  const broken = Boolean(m) && ['failed', 'stopped'].includes(m.status);
  // With nothing finished there is nothing to send back, only to start over.
  const empty = broken && !m.steps.some((x) => x.status === 'done');
  $('rv-again').hidden = !empty;
  $('rv-close').hidden = !broken || !missionOpen(id);
  $('rv-go').hidden = $('rv-note').closest('label').hidden = empty;
  const parts = [];
  if (!m) parts.push(el('p', '', '讀不到這個任務，可能已經被移除。'));
  else {
    parts.push(el('p', 'full', m.goal));
    if (m.error) parts.push(el('p', '', m.error));
    if (m.summary) parts.push(el('h3', '', '審查結論'), el('p', '', m.summary));
    if (m.issues.length) {
      const ul = el('ul');
      for (const i of m.issues) ul.append(el('li', '', `${i.must ? '要修：' : '建議：'}${i.text}`));
      parts.push(ul);
    }
    if (m.result) parts.push(el('h3', '', '成果'), el('pre', '', m.result));
    const sessions = m.steps.filter((x) => x.url);
    if (sessions.length) {
      const ul = el('ul');
      for (const x of sessions) {
        const link = el('a', '', x.title);
        Object.assign(link, { href: x.url, target: '_blank', rel: 'noopener' });
        ul.appendChild(el('li')).append(link);
      }
      parts.push(el('h3', '', '雲端的工作過程'), ul);
    }
    if (m.pr) {
      const link = el('a', '', `${m.repo} 的 PR #${m.pr.number}`);
      Object.assign(link, { href: m.pr.url, target: '_blank', rel: 'noopener' });
      const p = el('p', '', '成果在 ');
      p.append(link, '，看過沒問題再合併。');
      parts.push(el('h3', '', '檔案'), p);
    } else if (m.path) parts.push(el('h3', '', '檔案'), el('p', '', m.deviceName ? `在 ${m.deviceName}：${m.path}` : m.path));
    if (m.commit) parts.push(el('p', '', m.commit));
    else if (m.commitPending) parts.push(el('p', '', '等那台電腦上線，就會把修改存成 commit。'));
    else if (m.branch) parts.push(el('p', '', '看過沒問題，就在原本的專案裡執行：'), el('pre', '', `git merge ${m.branch}`));
  }
  $('result-body').replaceChildren(...parts);
  $('result').showModal();
}
$('rv-ok').addEventListener('click', async () => {
  const r = await post(missionRow(shown));
  if (!r.ok) { $('rv-error').textContent = r.error; return; }
  $('result').close();
});
$('rv-close').addEventListener('click', () => $('rv-ok').click());
$('rv-again').addEventListener('click', async () => {
  const m = shownMission;
  $('rv-again').disabled = true;
  const r = await post('/api/missions', { goal: m.goal, criteria: m.criteria, split: m.split, dir: m.source || '',
    folder: m.repo ? `gh:${m.repo}` : m.device ? `${m.device}/${m.folder}` : '' });
  $('rv-again').disabled = false;
  if (!r.ok) { $('rv-error').textContent = r.error; return; }
  if (missionOpen(m.id)) await post(missionRow(m.id));
  $('result').close();
});
$('rv-go').addEventListener('click', async () => {
  const r = await post(`/api/missions/${shown}/revise`, { note: $('rv-note').value });
  if (!r.ok) { $('rv-error').textContent = r.error; return; }
  $('result').close();
});

// --- live data -----------------------------------------------------------
function onData(text) {
  const next = JSON.parse(text);
  skew = next.now - Date.now();
  connected = true;
  notifyChanges(state, next);
  const before = state;
  state = next;
  render();
  if (HUB) drawDevices();
  const heard = ['duet', 'dot', 'muse'].filter((x) => state.agents.some((a) => a.platform === x)).map(platformName);
  chip('others', heard.length ? `${heard.join('、')} 回報過` : '還沒回報過', heard.length ? 'yes' : 'no');
  if (view === 'office' && !focusing()) flyParcels(before, next);
}
function onLost() {
  connected = false;
  if (state) render(); else $('headline').textContent = '連不上儀表板服務';
}
function openLive(wait = 1000) {
  const ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/api/live`);
  let beat;
  let heard = Date.now();
  ws.onopen = () => { beat = setInterval(() => { if (Date.now() - heard > 75_000) ws.close(); else ws.send('ping'); }, 30_000); };
  ws.onmessage = (e) => { heard = Date.now(); wait = 1000; if (e.data !== 'pong') onData(e.data); };
  ws.onclose = () => { clearInterval(beat); onLost(); setTimeout(() => openLive(Math.min(wait * 2, 60_000)), wait); };
}
if (HUB) openLive();
else {
  const stream = new EventSource('/api/stream');
  stream.onmessage = (e) => onData(e.data);
  stream.onerror = onLost;
}
setInterval(render, 10_000);

// --- legend and tooltip --------------------------------------------------
for (const s of ['working', 'waiting', 'error', 'done', 'idle', 'offline']) {
  const li = el('li');
  const sw = el('span', 'swatch');
  sw.dataset.s = s;
  li.append(sw, STATUS[s][0]);
  $('legend').append(li);
}
document.addEventListener('pointermove', (e) => {
  const tip = $('tip');
  const text = e.target.dataset?.tip;
  tip.hidden = !text;
  if (!text) return;
  tip.textContent = text;
  tip.style.left = `${Math.max(8, Math.min(e.clientX + 12, innerWidth - tip.offsetWidth - 8))}px`;
  tip.style.top = `${e.clientY > 60 ? e.clientY - 40 : e.clientY + 20}px`;
});

// --- setup dialog --------------------------------------------------------
const chip = (id, text, ok) => { setText($(`c-${id}`), text); $(`c-${id}`).dataset.ok = ok; };
let devicesSig = '';
function drawDevices() {
  const sig = JSON.stringify([state.devices, state.cloud, Math.floor(now() / 60_000)]);
  if (sig === devicesSig) return;
  devicesSig = sig;
  const c = state.cloud;
  chip('github', c.error ? '讀取失敗' : c.github ? `${c.repos.length} 個專案` : '還沒設定', c.error ? 'bad' : c.github ? 'yes' : 'no');
  $('c-github').title = c.error || '';
  chip('claude', c.claude ? '已設定' : '還沒設定', c.claude ? 'yes' : 'no');
  chip('codex', c.codex ? '已開啟' : '沒開啟', c.codex ? 'yes' : 'no');
  const on = state.devices.filter((d) => d.online);
  chip('pc', !state.devices.length ? '還沒加入' : !on.length ? `${state.devices.length} 台，都離線` : on.some((d) => d.members.length) ? `${on.length} 台已連線` : '已連線，但找不到 agent', !state.devices.length || !on.length ? 'no' : on.some((d) => d.members.length) ? 'yes' : 'bad');
  setText(document.querySelector('[data-cloud=codex]'), c.codex ? '關閉' : '開啟');
  if (!$('c-repos').value && document.activeElement !== $('c-repos')) $('c-repos').value = c.repos.map((r) => r.name).join(', ');
  $('devices').replaceChildren(...state.devices.map((d) => {
    const li = el('li');
    const text = el('span', '', `${d.name}：${d.online ? '已連線' : `離線，${ago(now() - d.lastSeen)}前還在`}`);
    text.append(el('small', '', `agent：${d.members.join('、') || '沒有找到'}。資料夾：${d.folders.join('、') || '沒有開放'}`));
    const b = el('button', '', '移除');
    b.type = 'button';
    b.addEventListener('click', async () => {
      // A second click confirms: its running work stops.
      if (!b.dataset.sure) { b.dataset.sure = '1'; b.textContent = '確定移除？'; return; }
      b.disabled = true;
      const res = await fetch(`/api/devices/${d.id}`, { method: 'DELETE' }).catch(() => null);
      if (!res?.ok) { b.disabled = false; b.textContent = '沒有成功，再試一次'; }
    });
    li.append(text, b);
    return li;
  }));
}
const cloudCall = async (b, body) => {
  const note = b.closest('.fields').querySelector('[role=alert]');
  b.disabled = true;
  const r = await post('/api/cloud', body);
  b.disabled = false;
  note.textContent = r.ok ? '已儲存。' : r.error;
  if (r.ok) $('c-gh-token').value = $('c-token').value = '';
};
for (const b of document.querySelectorAll('[data-cloud]')) {
  b.addEventListener('click', () => cloudCall(b, {
    github: () => ({ part: 'github', repos: $('c-repos').value, token: $('c-gh-token').value }),
    claude: () => ({ part: 'claude', url: $('c-url').value, token: $('c-token').value }),
    codex: () => ({ part: 'codex', on: !state.cloud.codex }),
  }[b.dataset.cloud]()));
}
for (const b of document.querySelectorAll('[data-cloud-off]')) {
  b.addEventListener('click', () => {
    if (!b.dataset.sure) { b.dataset.sure = '1'; b.textContent = '確定移除？'; setTimeout(() => { delete b.dataset.sure; b.textContent = '移除'; }, 4000); return; }
    if (b.dataset.cloudOff === 'github') $('c-repos').value = '';
    cloudCall(b, { part: 'off', what: b.dataset.cloudOff });
  });
}
$('pair').addEventListener('click', async () => {
  $('pair').disabled = true;
  const r = await post('/api/pair');
  $('pair').disabled = false;
  $('pair-error').textContent = r.ok ? '' : r.error;
  $('pair-out').hidden = !r.ok;
  if (!r.ok) return;
  $('s-pair').textContent = `npm run hub -- pair ${r.url} ${r.code} "C:\\你的\\專案資料夾"`;
  $('pair-note').textContent = `配對碼 ${r.minutes} 分鐘內有效，只能用一次。`;
});
async function openSetup(at) {
  for (const d of document.querySelectorAll('.conn')) d.open = d.id === `at-${at}`;
  $('setup').showModal();
  const res = await fetch('/api/setup').catch(() => null);
  if (!res?.ok) { $('public-note').textContent = '讀不到設定，請確認儀表板服務還在執行。'; return; }
  const s = await res.json();
  const g = s.github;
  $('github-note').textContent = !g ? '目前沒有開啟。' : g.ok === null ? '正在連線…'
    : g.error ? `目前讀不到：${g.error}` : `已連上，正在看 ${g.repos} 個專案。`;
  const url = s.publicUrl || 'https://<你的公開網址>';
  $('public-note').textContent = s.publicUrl
    ? `它們在雲端執行，會透過 ${s.publicUrl} 回報到這裡。`
    : `它們在雲端執行，連不到你電腦上的 localhost。先用通道（例如 cloudflared）把連接埠 ${s.port} 開成 HTTPS 網址，再填進 config.json 的 publicUrl 並重新啟動。`;
  if (!HUB) chip('gh', g?.ok ? `${g.repos} 個專案` : g?.error ? '讀取失敗' : g ? '連線中' : '沒有開啟', g?.ok ? 'yes' : g?.error ? 'bad' : 'no');
  for (const x of document.querySelectorAll('[data-mcp]')) x.textContent = `${url}/mcp/${s.reportToken}`;
  const rule = '開始任務、換到下一步、需要我決定或核准、完成、失敗時';
  const fields = 'platform 填你是誰（duet、dot 或 muse）；status 用 working、waiting（等我）、done 或 error；task 用一句話寫任務；message 寫你需要我做什麼，或結果是什麼。同時做多件事時，每件事給一個固定的 task_id。不要放密碼或個人敏感資料。';
  const care = '寄送、付款、訂購、刪除之前，一定先問我。';
  $('s-mcp-prompt').textContent = `從現在起，${rule}，都呼叫 report_status 工具更新我的 agent 儀表板。${fields}\n\n另外每 30 分鐘呼叫一次 get_next_task 看有沒有工作。有的話照 instructions 做完，再用 submit_result 交出完整成果。${care}`;
  $('s-http-prompt').textContent = `從現在起，${rule}，都用 HTTP POST 更新我的 agent 儀表板。${fields}\n\ncurl -X POST '${url}/report/${s.reportToken}' -H 'content-type: application/json' -d '{"platform":"dot","status":"working","task":"整理報價單"}'\n\n另外每 30 分鐘用下面第一個指令領工作。有的話照 instructions 做完，再用第二個指令交出完整成果，platform 一樣填你自己。${care}\n\ncurl -X POST '${url}/task/${s.reportToken}' -H 'content-type: application/json' -d '{"platform":"dot"}'\ncurl -X POST '${url}/result/${s.reportToken}' -H 'content-type: application/json' -d '{"platform":"dot","job_id":"<job_id>","result":"<完整成果>"}'`;
}
$('open-setup').addEventListener('click', () => openSetup());
$('close-setup').addEventListener('click', () => $('setup').close());
$('setup').addEventListener('click', async (e) => {
  const id = e.target.dataset?.copy;
  if (!id) return;
  let done = true;
  try { await navigator.clipboard.writeText($(id).textContent); }
  catch { getSelection().selectAllChildren($(id)); done = false; }
  e.target.textContent = done ? '已複製' : '已選取';
  setTimeout(() => { e.target.textContent = '複製'; }, 1500);
});
