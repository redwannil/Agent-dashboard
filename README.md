# Agent 儀表板

在一個畫面看到所有 AI agent 的狀態：誰在等你、誰在忙、誰做完了、誰出錯了，以及每個 agent 過去 12 小時在做什麼。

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

## 接上你的 agent

| Agent | 怎麼接 | 看得到什麼 |
|---|---|---|
| Claude Code、Codex | `npm run hooks:install` | 每個 session 的任務、正在用的工具、等你核准、完成、出錯 |
| Ollama、LM Studio | 自動偵測預設連接埠 | 服務有沒有開、Ollama 載入了哪些模型。看不出是否正在回答 |
| Claude Duet、ChatGPT Dot、Muse | 自訂 MCP connector 或 HTTP 回報 | agent 自己回報的內容 |
| 其他任何程式 | HTTP 回報 | 你送什麼就顯示什麼 |

### Claude Code、Codex

`npm run hooks:install` 會在 `~/.claude/settings.json` 和 `~/.codex/hooks.json` 加上 hooks，保留你原有的設定，並先備份。之後新開的 session 會自動出現。Codex 還要執行 `/hooks` 信任它們。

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
- `probes`：要偵測的地端服務，`type` 是 `ollama` 或 `http`

超過 24 小時沒有回報的 agent 會自動從清單移除。

## 測試

```bash
npm test
```
