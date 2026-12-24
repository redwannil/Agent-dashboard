#!/usr/bin/env node
// Pairs this computer with the hub and chooses which folders it may work in.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readHub, writeHub, HUB_FILE } from '../src/hublink.mjs';

const [cmd, ...args] = process.argv.slice(2);
const stop = (text) => { console.error(text); process.exit(1); };

function addFolders(hub, dirs) {
  for (const d of dirs) {
    const full = path.resolve(d);
    if (!fs.existsSync(path.join(full, '.git'))) stop(`${full} 不是 git 專案的最上層資料夾`);
    if (Object.values(hub.folders).includes(full)) continue;
    let name = path.basename(full);
    for (let n = 2; Object.hasOwn(hub.folders, name); n++) name = `${path.basename(full)}-${n}`;
    hub.folders[name] = full;
  }
}
const show = (hub) => {
  const list = Object.entries(hub.folders);
  console.log(list.length ? `開放給中控台的資料夾：\n${list.map(([n, p]) => `  ${n}  ${p}`).join('\n')}` : '還沒有開放資料夾，所以只接不用改檔案的工作。');
};

if (cmd === 'pair') {
  const [address, code, ...dirs] = args;
  let url;
  try { url = new URL(address); } catch { stop('用法：npm run hub -- pair <網址> <配對碼> [專案資料夾…]'); }
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname)) stop('網址要是 https');
  const hub = { url: url.origin, folders: {} };
  addFolders(hub, dirs);
  const res = await fetch(new URL('/pair', url), { method: 'POST', body: JSON.stringify({ code, name: os.hostname() }) }).catch((e) => stop(`連不上中控台：${e.cause?.message || e.message}`));
  const out = await res.json().catch(() => ({}));
  if (!res.ok) stop(out.error || `中控台回應 HTTP ${res.status}`);
  writeHub({ ...hub, token: out.token });
  console.log(`配對完成，這台電腦叫「${out.name}」。`);
  show(hub);
  console.log('儀表板開著就會連上中控台；還沒開的話，執行 npm start。');
} else if (['add', 'remove', 'status', 'unpair'].includes(cmd)) {
  const hub = readHub() || stop('這台電腦還沒配對');
  if (cmd === 'unpair') { fs.rmSync(HUB_FILE); console.log('已中斷。也請在中控台把這台電腦移除。'); process.exit(0); }
  if (cmd === 'add') addFolders(hub, args);
  if (cmd === 'remove') for (const n of args) if (!delete hub.folders[n] || !n) stop('請填資料夾的名稱');
  if (cmd !== 'status') writeHub(hub);
  show(hub);
} else stop('用法：npm run hub -- pair|add|remove|status|unpair');
