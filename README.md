# Agent 儀表板

在一個畫面看到所有 AI agent 的狀態：誰在等你、誰在忙、誰做完了、誰出錯了，每個 agent 過去 12 小時在做什麼，還有各家訂閱的剩餘用量。也可以丟一個目標進去，讓不同家的 agent 自動分工、互相審查，最後只交給你驗收一次。

在你自己的電腦上執行，資料只存在本機的 `data/`。需要 Node.js 20 以上，沒有其他依賴套件。

## 開始使用

先用示範資料看看長相：

```bash
npm run demo
```

正式使用：

```bash
npm start
```

用終端機印出的網址開啟（網址裡有登入用的 token，登入一次後瀏覽器會記住）。

## 派任務給整個團隊

按「派任務」，寫下要完成什麼、怎樣算完成。要改程式的話，填 git 專案的完整路徑。

1. **拆解**：由一個 agent 把目標拆成最多 5 步，互不相干的同時做。小事可以取消勾選，直接做。
2. **派工**：每一步依專長、剩餘用量和手上件數挑人，畫面會寫出理由。用量剩 5% 以下的不派。失敗會換一個 agent 再試一次。
3. **審查**：優先交給不同家的 agent 審。有必須修的問題就退回修改，最多審兩次，仍有爭議就交給你決定。
4. **驗收**：整個任務只會在你的清單上出現一件。可以收下，或寫意見退回。

改程式的任務會從最後一次 commit 開始，在 `data/missions/` 的獨立 git worktree 和 `mission/…` 分支上做。你還沒 commit 的修改不會包含在內，也不會被動到。不會自動合併或 push。worktree 裡沒有 `node_modules` 之類沒進 git 的檔案。用完可以用 `git worktree remove <路徑>` 清掉。

權限：

- Claude Code 可以改檔案，需要核准的指令一律拒絕。要讓它能跑測試，請在專案的 `.claude/settings.json` 允許那個指令。
- Codex 寫程式時用 `workspace-write` 沙箱，審查時用 `read-only`。
- Gemini 寫程式時用 `accept-edits`；其他工作在空的暫存資料夾裡執行，專案檔案只能讀。
- 用量算在你自己的訂閱上。拆解、審查和修改都會用到，所以比單一 agent 做同一件事花得多。

### 團隊成員

Claude Code、Codex、Gemini 裝好並登入就會加入。Google AI Pro／Ultra 訂閱要用 Antigravity CLI（`agy`），舊的 Gemini CLI 已經不支援個人訂閱。Ollama 有模型就會加入，只接簡單的寫作和審查。Duet、Dot、Muse 沒辦法由儀表板叫醒，要照「接上 agent」的指示讓它們定時來領工作，24 小時內來過的才會派給它。

專長分數（0 到 3）是預設的估計，可以在 `config.json` 調整，也可以加入任何從標準輸入讀提示、把答案印出來的指令：

```json
"members": [
  { "id": "codex", "skills": { "write": 2 } },
  { "id": "my-cli", "name": "我的 agent", "command": "my-agent", "args": ["--print"], "skills": { "research": 2, "write": 2 } }
]
```

自訂指令要能回應 `--version`，或用 `checkArgs` 指定別的檢查參數。

### 辦公室

每個 agent 是一個像素角色，動作就是真實狀態。體力是剩餘用量，包裹是工作交接。經驗值只在你驗收後才增加，忙碌本身不加分。想看細節就切到「清單」。

## 怎麼用最省力

- **一次只看一件。** 最上面的卡片是現在該處理的那件：先是卡住等你的，再來是出錯的、太久沒消息的、等你驗收的。按「處理好了」或「驗收完了」就換下一件，不想現在做就延後。
- **做完不等於結束。** agent 完成的工作會留著，直到你驗收，關掉 session 也不會消失。
- **控制手上的件數。** 進行中、等你處理和延後的加起來超過 `wipLimit`（預設 4）時，畫面會提醒你先收尾。還有空位時，會告訴你哪一家的額度最充裕。
- **少被打斷。** 桌面通知只在 agent 等你或出錯時出現。按「專注」會連這些都先收著，時間到再一次告訴你。

## 剩餘用量

| 訂閱 | 來源 |
|---|---|
| Claude（Claude Code、Duet、claude.ai 共用） | Claude Code 的 status line。你用 Claude Code 時才會更新。中控台另外會請雲端的 Claude Code 交件時回報 |
| ChatGPT（Codex 和 Dot 交辦的工作） | 每 5 分鐘詢問本機已登入的 Codex CLI |
| Gemini | 每 15 分鐘執行一次 `agy -p /usage`，只算 Gemini 自家模型的額度 |
| Muse | 手動填寫，照 Muse App 裡的用量表 |

辦公室裡每個 agent 的體力分成 5 小時和每週兩條。中控台讀不到的訂閱，可以在「清單」按「自己填用量」。

點辦公室裡的 agent 可以讓它休息：不接新工作，手上的會做完，設定不會移除，隨時可以叫回來。

儀表板不會讀取你的登入憑證。「照目前速度」是用這個週期到目前為止的平均速度直線推估，只供參考。

## 接上你的 agent

| Agent | 怎麼接 | 看得到什麼 |
|---|---|---|
| Claude Code、Codex | `npm run hooks:install` | 每個 session 的任務、正在用的工具、等你核准、完成、出錯 |
| Gemini（Antigravity CLI） | `npm run hooks:install` | 同上，但看不出「等你核准」，只看得出它問你問題 |
| 雲端的 Claude Code、Codex | 安裝 GitHub CLI 並執行 `gh auth login` | 推到 GitHub 的分支和 PR、自動檢查沒過、有衝突 |
| Ollama、LM Studio | 自動偵測預設連接埠 | 服務有沒有開、Ollama 載入了哪些模型。看不出是否正在回答 |
| Claude Duet、ChatGPT Dot、Muse | 自訂 MCP connector 或 HTTP 回報 | agent 自己回報的內容 |
| 其他任何程式 | HTTP 回報 | 你送什麼就顯示什麼 |

### Claude Code、Codex、Gemini

`npm run hooks:install` 會在 `~/.claude/settings.json`、`~/.codex/hooks.json` 和 `~/.gemini/config/hooks.json` 加上 hooks，保留你原有的設定，並先備份。它也會接管 Claude Code 的 status line 來取得用量：你原本有設定的話照常顯示，沒有的話會顯示剩餘用量。之後新開的 session 會自動出現。Codex 還要執行 `/hooks` 信任它們。

移除用 `npm run hooks:remove`。搬動這個資料夾之前先移除，搬完再重新安裝。

你的提示詞前 200 字和 agent 的最後回覆會存在本機的 `data/`。工具的指令內容不會送出，只送工具名稱、說明文字和檔名。

### 雲端的 Claude Code、Codex

它們的成果會推到 GitHub，所以儀表板每 5 分鐘用你已登入的 `gh` 去看一次。電腦關機也不會漏，開機後會補上，也不需要公開網址。

- 只看 `claude/` 和 `codex/` 開頭、在專案本身的分支。最近 14 天有更新的 PR，和最近 7 天推上去、還沒開 PR 的分支會列出來。
- 預設看你最近 14 天有推送的專案，最多 15 個。要自己指定，在 `config.json` 寫 `"github": { "repos": ["帳號/專案"] }`；不想用就寫 `"github": { "enabled": false }`。
- 看不到 agent 正在做什麼、是否停下來問你，也看不到還沒推到 GitHub 的工作。Codex 雲端的成果要先在它的畫面建立 PR 或推送分支，才會出現。
- PR 合併、關閉後會自動從清單消失。儀表板只讀取，不會更動 GitHub 上的東西。

### 雲端 agent（Duet、Dot、Muse）

這些 agent 在雲端執行，儀表板沒辦法主動去讀它們的狀態，要由它們自己回報：

1. 用通道把儀表板開成公開的 HTTPS 網址，例如 `cloudflared tunnel --url http://localhost:4700`。
2. 把 `config.example.json` 複製成 `config.json`，在 `publicUrl` 填入那個網址，然後重新啟動。
3. 在儀表板按「接上 agent」，照畫面把 connector 網址和指示交給 agent。

要注意：

- 回報靠 agent 遵守指示，它可能會漏報。太久沒回報時，畫面會標示「沒消息」。
- 各家的方案不一定允許自訂 connector 執行寫入動作。加不了時改用 HTTP 回報。
- 回報用的 token 可以送狀態、領取派給雲端 agent 的工作和交件，不能看儀表板，也不能派任務。外洩時刪掉 `data/tokens.json` 並重新啟動，兩個 token 都會換新。

### 其他程式

```bash
curl -X POST http://localhost:4700/report -H "Authorization: Bearer <report token>" -H "Content-Type: application/json" -d '{"platform":"my-bot","status":"working","task":"整理資料","progress":40}'
```

report token 在 `data/tokens.json`。`status` 可用 `working`、`waiting`、`error`、`done`、`idle`、`offline`。選填欄位有 `name`、`task_id`、`activity`、`message`、`progress`、`url`。

## 雲端中控台（電腦關機也能用）

`hub/` 是同一個儀表板的雲端版，放在你自己的 Cloudflare 帳號，免費方案就能跑。任務、排隊和派工都存在那裡；電腦連上來領工作，關機時就排隊等。

- 要改檔案的步驟，會等那台電腦開機。其他步驟會改派給還在線上的電腦，或來領工作的 Duet、Dot、Muse。
- 設定好雲端派工後，電腦全關也能改 GitHub 上的專案，成果放在一個 PR。

### 加入一台電腦

需要 Node.js 22 以上。在中控台按「接上 agent」→「加入一台電腦」，複製指令到那台電腦的這個專案資料夾執行，再讓 `npm start` 開著：

```bash
npm run hub -- pair <連線網址> <配對碼> "C:\你的\專案資料夾"
```

之後可以用 `npm run hub -- add <資料夾>`、`remove <名稱>`、`status`、`unpair` 調整。

### 派工給雲端的 Claude Code 和 Codex

在中控台按「接上 agent」，先設定「GitHub 專案」，再設定「雲端的 Claude Code」。派任務時，專案選「GitHub，雲端做」。

- **GitHub**：用 fine-grained token，只開放你選的專案，權限給 Contents 和 Pull requests 的讀寫。每個任務開一個 `claude/hub-…` 分支和一個 PR，不會自動合併。
- **Claude Code**：用[雲端排程任務](https://code.claude.com/docs/en/routines)的 API 觸發叫醒，再透過 connector 領工作和交件。這個 API 還在預覽階段，每個任務每小時最多 30 次，用的是你的訂閱用量。按「停止」只會停掉中控台這邊，已經開始的 session 要到 claude.ai 關。
- **Codex（試用）**：在 PR 留言 `@codex`，再讀它的回覆。需要先在 Codex 建好該專案的 cloud environment。沒回應、回報錯誤，或沒把修改推上分支時，會換別人接手一次。
- 公開專案的 PR 和留言所有人都看得到，任務內容不要寫私人資料。
- 中控台每 10 分鐘也會看這些專案的 `claude/` 和 `codex/` 分支，電腦關著也會更新。

### 安全

- `agent-hub` 是畫面，只有你的帳號通過 Cloudflare Access 登入才進得去，程式自己也會再驗一次。設定不完整時一律拒絕。
- `agent-hub-link` 給電腦和雲端 agent 連線，每次都要 token。電腦的 token 各自獨立，在中控台按「移除」就失效。
- 電腦只往外連，不用開連接埠。中控台只能送工作內容給那台電腦上的 agent，不能送指令或路徑；能用的專案只有你配對時列出的資料夾，修改都在獨立的分支上。
- 有開放資料夾的電腦，會照中控台派的內容執行 agent。能登入你 Cloudflare 帳號的人就能派工作，所以請開啟兩步驟驗證。
- GitHub 和 Claude 的 token 存在你自己的 Durable Object，頁面上不會再顯示。
- 本機 session 的任務摘要、狀態和用量會送到中控台，程式碼只有在任務審查時會送出差異。

### 部署到自己的帳號

1. 開啟 [Zero Trust](https://one.dash.cloudflare.com/)，選 Free。
2. 在 Access 新增 self-hosted application，網域填 `agent-hub.<你的子網域>.workers.dev`，只允許你的 email。要用網域，不要用 Worker 頁面上的一鍵保護，因為那種不支援 WebSocket。
3. 部署，並填入三個值：`TEAM_DOMAIN`（`https://<團隊名稱>.cloudflareaccess.com`）、`POLICY_AUD`（application 的 AUD）、`OWNER_EMAIL`。

```bash
npx wrangler deploy -c hub/wrangler.jsonc
npx wrangler deploy -c hub/link.wrangler.jsonc
npx wrangler secret put TEAM_DOMAIN -c hub/wrangler.jsonc
npx wrangler secret put POLICY_AUD -c hub/wrangler.jsonc
npx wrangler secret put OWNER_EMAIL -c hub/wrangler.jsonc
```

## 設定

把 `config.example.json` 複製成 `config.json` 再修改：

- `expected`：還沒回報也要列出的平台
- `staleMinutes`：進行中但多久沒回報要標示「沒消息」
- `wipLimit`：手上最多幾件
- `focusMinutes`：專注時段的長度
- `members`：團隊成員和專長
- `github`：要不要追蹤雲端成果，以及要看哪些專案
- `probes`：要偵測的地端服務，`type` 是 `ollama` 或 `http`

超過 24 小時沒有回報的 agent 會自動從清單移除。

## 測試

```bash
npm test
```
