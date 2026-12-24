# Agent 儀表板

在一個畫面看到所有 AI agent 的狀態：誰在等你、誰在忙、誰做完了、誰出錯了，每個 agent 過去 12 小時在做什麼，還有各家訂閱的剩餘用量。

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

## 怎麼用最省力

- **一次只看一件。** 最上面的卡片是現在該處理的那件：先是卡住等你的，再來是出錯的、太久沒消息的、等你驗收的。按「處理好了」或「驗收完了」就換下一件，不想現在做就延後。
- **做完不等於結束。** agent 完成的工作會留著，直到你驗收，關掉 session 也不會消失。
- **控制手上的件數。** 進行中、等你處理和延後的加起來超過 `wipLimit`（預設 4）時，畫面會提醒你先收尾。還有空位時，會告訴你哪一家的額度最充裕。
- **少被打斷。** 桌面通知只在 agent 等你或出錯時出現。按「專注」會連這些都先收著，時間到再一次告訴你。

## 剩餘用量

| 訂閱 | 來源 |
|---|---|
| Claude（Claude Code、Duet、claude.ai 共用） | Claude Code 的 status line。你用 Claude Code 時才會更新 |
| ChatGPT（Codex 和 Dot 交辦的工作） | 每 5 分鐘詢問本機已登入的 Codex CLI |
| Muse | 手動填寫，照 Muse App 裡的用量表 |

儀表板不會讀取你的登入憑證。「照目前速度」是用這個週期到目前為止的平均速度直線推估，只供參考。

## 接上你的 agent

| Agent | 怎麼接 | 看得到什麼 |
|---|---|---|
| Claude Code、Codex | `npm run hooks:install` | 每個 session 的任務、正在用的工具、等你核准、完成、出錯 |
| Ollama、LM Studio | 自動偵測預設連接埠 | 服務有沒有開、Ollama 載入了哪些模型。看不出是否正在回答 |
| Claude Duet、ChatGPT Dot、Muse | 自訂 MCP connector 或 HTTP 回報 | agent 自己回報的內容 |
| 其他任何程式 | HTTP 回報 | 你送什麼就顯示什麼 |

### Claude Code、Codex

`npm run hooks:install` 會在 `~/.claude/settings.json` 和 `~/.codex/hooks.json` 加上 hooks，保留你原有的設定，並先備份。它也會接管 Claude Code 的 status line 來取得用量：你原本有設定的話照常顯示，沒有的話會顯示剩餘用量。之後新開的 session 會自動出現。Codex 還要執行 `/hooks` 信任它們。

移除用 `npm run hooks:remove`。搬動這個資料夾之前先移除，搬完再重新安裝。

你的提示詞前 200 字和 agent 的最後回覆會存在本機的 `data/`。工具的指令內容不會送出，只送工具名稱、說明文字和檔名。

### 雲端 agent（Duet、Dot、Muse）

這些 agent 在雲端執行，儀表板沒辦法主動去讀它們的狀態，要由它們自己回報：

1. 用通道把儀表板開成公開的 HTTPS 網址，例如 `cloudflared tunnel --url http://localhost:4700`。
2. 把 `config.example.json` 複製成 `config.json`，在 `publicUrl` 填入那個網址，然後重新啟動。
3. 在儀表板按「接上 agent」，照畫面把 connector 網址和指示交給 agent。

要注意：

- 回報靠 agent 遵守指示，它可能會漏報。太久沒回報時，畫面會標示「沒消息」。
- 各家的方案不一定允許自訂 connector 執行寫入動作。加不了時改用 HTTP 回報。
- 回報用的 token 只能送狀態，不能看儀表板。外洩時刪掉 `data/tokens.json` 並重新啟動，兩個 token 都會換新。

### 其他程式

```bash
curl -X POST http://localhost:4700/report -H "Authorization: Bearer <report token>" -H "Content-Type: application/json" -d '{"platform":"my-bot","status":"working","task":"整理資料","progress":40}'
```

report token 在 `data/tokens.json`。`status` 可用 `working`、`waiting`、`error`、`done`、`idle`、`offline`。選填欄位有 `name`、`task_id`、`activity`、`message`、`progress`、`url`。

## 設定

把 `config.example.json` 複製成 `config.json` 再修改：

- `expected`：還沒回報也要列出的平台
- `staleMinutes`：進行中但多久沒回報要標示「沒消息」
- `wipLimit`：手上最多幾件
- `focusMinutes`：專注時段的長度
- `probes`：要偵測的地端服務，`type` 是 `ollama` 或 `http`

超過 24 小時沒有回報的 agent 會自動從清單移除。

## 測試

```bash
npm test
```
