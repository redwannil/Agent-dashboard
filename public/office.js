// The office: one pixel character per team member. Everything shown here is
// real state. Stamina is remaining usage, experience is work you accepted.
const NS = 'http://www.w3.org/2000/svg';
const BODY = [
  '..BBBBBBBB..', '.BBBBBBBBBB.', '.BFFFFFFFFB.', '.BFFEFFEFFB.', '.BFFFFFFFFB.', '.BBBBBBBBBB.',
  '...DDDDDD...', '..BBBBBBBB..', '.BBBBHHBBBB.', '.BB.BBBB.BB.', '....DD.DD...',
];
// Three rows on top of the head tell the characters apart without colour.
const LOOKS = {
  'claude-code': ['#f47230', ['..H......H..', '..H......H..', '..D......D..']],
  codex: ['#00a888', ['............', '...HHHHHH...', '.HHHHHHHHHHH']],
  'claude-cloud': ['#f47230', ['............', '....HHHHH...', '..HHHHHHHHH.']],
  'codex-cloud': ['#00a888', ['............', '....HHHHH...', '..HHHHHHHHH.']],
  gemini: ['#3f8f3a', ['.....HH.....', '...HHHHHH...', '.....HH.....']],
  duet: ['#8a74ea', ['............', '..HH....HH..', '..HH....HH..']],
  dot: ['#338ced', ['.....HH.....', '.....HH.....', '.....DD.....']],
  muse: ['#e8689a', ['......H.....', '...HHHHHHH..', '..HHHHHHHHH.']],
  ollama: ['#9a9a94', ['..B......B..', '..B......B..', '..BB....BB..']],
  me: ['#d28e05', ['............', '..HHHHHHHH..', '..HHHHHHHH..']],
};
const OTHER = ['#d28e05', ['............', '.....H......', '....HHH.....']];

export function sprite(id) {
  const [color, top] = LOOKS[id] || OTHER;
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 12 14');
  svg.setAttribute('class', 'sprite');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('shape-rendering', 'crispEdges');
  svg.style.setProperty('--b', color);
  const paths = {};
  [...top, ...BODY].forEach((row, y) => [...row].forEach((c, x) => { if (c !== '.') paths[c] = `${paths[c] || ''}M${x} ${y}h1v1h-1z`; }));
  for (const c of 'BDHFE') {
    if (!paths[c]) continue;
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', paths[c]);
    p.setAttribute('class', `px-${c}`);
    svg.append(p);
  }
  return svg;
}

const level = (xp) => Math.floor(Math.sqrt(xp / 20)) + 1;
const MOOD = { waiting: '在等你', error: '出錯了', working: '工作中', done: '等你驗收', idle: '待命', offline: '離線', resting: '休息中', absent: '還沒接上' };
const desks = new Map();

export function moodOf(m, state, { need, isSnoozed }) {
  const rows = state.agents.filter((a) => a.platform === m.id || a.id === `local:${m.id}`);
  const steps = state.missions.flatMap((x) => (x.status === 'running' ? x.steps : [])).filter((s) => s.member === m.id && s.status === 'running');
  const open = (k) => rows.find((a) => a.open?.kind === k && !isSnoozed(a));
  const urgent = open('waiting') || open('error');
  if (urgent) return { mood: urgent.open.kind, text: urgent.message || urgent.task, count: rows.length };
  const busy = rows.filter((a) => a.status === 'working' && need(a) !== 'stale');
  const n = busy.length + steps.length;
  if (n) return { mood: 'working', text: steps[0]?.title || busy[0].task, count: n };
  const done = open('done');
  if (done) return { mood: 'done', text: done.task, count: 1 };
  if (m.resting) return { mood: 'resting', text: 'Zzz', count: 0 };
  if (m.available || rows.some((a) => a.status !== 'offline')) return { mood: 'idle', text: '', count: 0 };
  return { mood: rows.length ? 'offline' : 'absent', text: '', count: 0 };
}

function makeDesk(el, id, name, onClick) {
  const root = el('button', 'desk');
  root.type = 'button';
  const bubble = el('span', 'bubble');
  const scene = el('span', 'scene');
  const screen = el('span', 'screen');
  screen.append(el('i'), el('i'), el('i'));
  const table = el('span', 'table');
  const box = el('span', 'parcel');
  scene.append(sprite(id), table, screen, box);
  const plate = el('span', 'plate');
  const title = el('span', 'nm', name);
  const lv = el('span', 'lv');
  plate.append(title, lv);
  const mood = el('span', 'mood');
  const hp = el('span', 'stamina');
  root.append(bubble, scene, plate, mood, hp);
  root.addEventListener('click', onClick);
  return { root, bubble, lv, mood, hp };
}

export function drawOffice(box, state, h) {
  const { el, setText } = h;
  const place = (id, name, onClick) => {
    if (!desks.has(id)) { desks.set(id, makeDesk(el, id, name, onClick)); box.append(desks.get(id).root); }
    return desks.get(id);
  };
  const me = place('me', '你', h.openNow);
  const turn = h.turn;
  me.root.dataset.mood = turn ? 'done' : 'idle';
  setText(me.bubble, turn ? `${turn} 件等你` : '');
  setText(me.mood, turn ? '先處理最上面那件' : '沒有事要處理');
  setText(me.lv, '');
  me.hp.hidden = true;
  for (const m of state.members) {
    const d = place(m.id, m.name, () => h.openMember(m.id, d.root.dataset.mood));
    const s = moodOf(m, state, h);
    d.root.dataset.mood = s.mood;
    setText(d.bubble, s.text && s.mood !== 'idle' ? (s.text.length > 34 ? `${s.text.slice(0, 33)}…` : s.text) : '');
    setText(d.mood, MOOD[s.mood] + (s.mood === 'working' && s.count > 1 ? `（${s.count} 件）` : '') + (m.resting && s.mood !== 'resting' ? '，做完就休息' : ''));
    setText(d.lv, `Lv ${level(m.xp)}`);
    d.lv.title = `${m.xp} 經驗值，驗收過的成果才會增加`;
    // One bar per limit of the plan: usually five hours and a week.
    const bars = m.pool ? h.stamina(m.pool) : [];
    const sig = JSON.stringify([m.pool, bars]);
    if (d.hp.dataset.sig === sig) continue;
    d.hp.dataset.sig = sig;
    d.hp.replaceChildren(...(m.pool ? bars.map(({ name, left, tip }) => {
      const row = el('span', 'hp-row');
      const bar = el('span', `hp${left === null ? ' none' : left <= 5 ? ' out' : left <= 20 ? ' low' : ''}`);
      bar.append(el('i'));
      bar.firstChild.style.width = `${left ?? 0}%`;
      row.append(el('span', '', name), bar, el('span', '', left === null ? '未知' : `${Math.round(left)}%`));
      row.title = tip;
      return row;
    }) : [el('span', '', '不耗訂閱用量')]));
  }
}

/** Work changing hands is shown as a parcel flying between the two desks. */
export function flyParcels(before, after) {
  if (!before || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const old = new Map(before.missions.map((m) => [m.id, m]));
  for (const m of after.missions) {
    const was = new Map((old.get(m.id)?.steps || []).map((s) => [s.id, s]));
    for (const s of m.steps) {
      const prev = was.get(s.id);
      if (s.status !== 'running' || (prev?.status === 'running' && prev.member === s.member)) continue;
      const from = s.deps.map((d) => m.steps.find((x) => x.id === d)?.member).filter(Boolean);
      for (const f of from.length ? new Set(from) : ['me']) fly(f, s.member);
    }
    if (old.get(m.id)?.status === 'running' && ['done', 'undecided'].includes(m.status)) fly(m.steps.at(-1)?.member, 'me');
  }
}
function fly(from, to) {
  const a = desks.get(from)?.root.querySelector('.scene').getBoundingClientRect();
  const b = desks.get(to)?.root.querySelector('.scene').getBoundingClientRect();
  if (!a?.width || !b?.width || from === to) return;
  const p = document.createElement('span');
  p.className = 'parcel flying';
  document.body.append(p);
  const at = (r) => [r.left + r.width / 2 - 11, r.top + r.height / 2 - 9];
  const [x1, y1] = at(a);
  const [x2, y2] = at(b);
  p.animate([
    { transform: `translate(${x1}px,${y1}px)` },
    { transform: `translate(${(x1 + x2) / 2}px,${Math.min(y1, y2) - 70}px) rotate(180deg)` },
    { transform: `translate(${x2}px,${y2}px) rotate(360deg)` },
  ], { duration: 1100, easing: 'ease-in-out' }).finished.finally(() => p.remove());
}

const STEP = { todo: '等前一步', running: '進行中', done: '完成', failed: '失敗' };
const MISSION = { running: '進行中', done: '完成', undecided: '要你決定', failed: '失敗', stopped: '已停止' };

export function drawMissions(box, state, h) {
  const { el } = h;
  // The board holds what runs or needs a decision; the rest is one folded list.
  const live = (m) => m.status === 'running' || h.waiting(m.id);
  const list = state.missions.filter(live);
  const past = state.missions.filter((m) => !live(m));
  const sig = JSON.stringify([list, past.map((m) => [m.id, m.status]), h.pastOpen(), state.members.map((m) => m.name)]);
  if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  const hadFocus = box.contains(document.activeElement);
  const nameOf = (id) => state.members.find((m) => m.id === id)?.name || '';
  box.replaceChildren(...list.map((m) => {
    const card = el('article', 'mission');
    const head = el('div', 'mission-head');
    const button = (text, act) => {
      const b = el('button', '', text);
      b.type = 'button';
      b.addEventListener('click', () => act(m.id, b));
      return b;
    };
    head.append(el('h3', '', m.goal.split('\n')[0]), el('span', 'tag', MISSION[m.status]),
      ...(m.status === 'running' ? [button('停止', h.stop)] : m.status === 'failed' ? [button('看詳情', h.openMission), button('收起', h.close)] : [button('看成果', h.openMission)]));
    // Column = longest path from the start, so parallel steps stack up.
    const depth = new Map();
    for (const s of m.steps) depth.set(s.id, Math.max(-1, ...s.deps.map((d) => depth.get(d) ?? -1)) + 1);
    const flow = el('ol', 'flow');
    for (let c = 0; c <= Math.max(-1, ...depth.values()); c++) {
      const col = el('li');
      for (const s of m.steps.filter((x) => depth.get(x.id) === c)) {
        const node = el('div', 'step');
        node.dataset.st = s.status;
        const body = el('div');
        body.append(el('b', '', s.title), el('span', '', [nameOf(s.member), STEP[s.status]].filter(Boolean).join('　')));
        if (s.reason) body.append(el('small', '', s.reason));
        if (s.member) node.append(sprite(s.member));
        node.append(body);
        col.append(node);
      }
      flow.append(col);
    }
    card.append(head, flow);
    if (m.error) card.append(el('p', 'fine', m.error));
    return card;
  }));
  if (past.length) {
    const box2 = el('section');
    const fold = el('button', 'fold', '過去的任務');
    fold.type = 'button';
    fold.setAttribute('aria-expanded', String(h.pastOpen()));
    fold.append(el('span', '', `${past.length} 個，${h.pastOpen() ? '收起' : '展開'}`));
    fold.addEventListener('click', h.togglePast);
    box2.append(fold);
    if (h.pastOpen()) {
      const ul = box2.appendChild(el('ul', 'past'));
      for (const m of past) {
        const b = el('button', '', '看詳情');
        b.type = 'button';
        b.addEventListener('click', () => h.openMission(m.id));
        const li = ul.appendChild(el('li'));
        li.append(el('span', '', m.goal.split('\n')[0]), el('span', 'tag', `${m.accepted && m.status === 'done' ? '已驗收' : MISSION[m.status]}　${new Date(m.createdAt).toLocaleDateString('zh-TW', { month: 'numeric', day: 'numeric' })}`), b);
      }
    }
    box.append(box2);
  }
  // Bring the latest activity into view when the flow is wider than the page.
  for (const f of box.querySelectorAll('.flow')) {
    const active = [...f.querySelectorAll('.step[data-st="running"]')].at(-1)?.parentElement ?? f.lastElementChild;
    if (active) f.scrollLeft = active.offsetLeft - f.offsetLeft - f.clientWidth + active.offsetWidth + 40;
  }
  if (hadFocus) (box.querySelector('.fold[aria-expanded=true]') || box.querySelector('button'))?.focus();
}
