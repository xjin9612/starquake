<p align="center">
  <img src="assets/icon.svg" width="128" height="128" alt="starquake">
</p>

<h1 align="center">starquake</h1>

<p align="center"><a href="README.md">English</a> | 繁體中文</p>

<p align="center">
  <a href="https://github.com/xjin9612/starquake/actions/workflows/ci.yml"><img src="https://github.com/xjin9612/starquake/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT"></a>
</p>

starquake 彙整你名下所有 repo 的 issue 與 PR 動態，每天兩次發到 Telegram，在 Cloudflare Workers 上執行。它和 [starstrata](https://github.com/xjin9612/starstrata)、[starcore](https://github.com/xjin9612/starcore)、[starfault](https://github.com/xjin9612/starfault) 屬於同一個家族，共用 Telegram bot。

```
Issue 與 PR 彙整　12/23 08:00

owner/repo-a
• issue 開啟：#12 匯出 CSV 時亂碼（alice）
• PR 新留言 2 則、review 核准：#15 支援自訂欄位（bob）

owner/repo-b
• dependabot：新開 5 個 PR，2 個未處理

未處理（4）
• repo-a issue：#12 匯出 CSV 時亂碼（alice，不到 1 天）
• repo-a PR：#15 支援自訂欄位（bob，5 天）
• repo-b：dependabot 2 個 PR
```

- **涵蓋所有 repo**：公開與私有都包含，不必維護 repo 清單。
- **只列別人的動作**：不列你自己的操作、bot 的留言、push、標籤與指派。
- **每天提醒未處理的**：當天第一次彙整列出別人開的、還沒關閉的 issue 與 PR，直到關閉或合併，新的在前。真人開的最多列 20 個，其餘只寫數量；不含封存的 repo。
- **bot 的 PR 併成一行**：每個 repo 一行，附上未處理的數量。
- **沒有對外網址**：Worker 只依排程執行，外人呼叫不到。
- **失敗會補發**：執行失敗時發失敗通知，下一次執行從同一個起點補上。GitHub 搜尋最多回傳 1,000 筆：一段期間內更新的 issue 或 PR 超過時，訊息會註明不完整，其餘的不補發。
- **執行時零相依套件**。

## 開始前須知

- **費用**：Cloudflare Workers 與 KV 的免費方案就夠用（[Workers 限制](https://developers.cloudflare.com/workers/platform/limits/)、[KV 限制](https://developers.cloudflare.com/kv/platform/limits/)）。
- **語言與時區**：訊息是繁體中文，時間是台灣時間（UTC+8）。
- **Telegram 群組要設為私人**：訊息會出現私有 repo 的 issue 與 PR 標題。
- **沒有新動態就不發**：有兩個例外。當天第一次執行時還有未處理的項目，會發送；每週一的第一次執行一定會發，用來確認排程仍在運作。

## 部署自己的版本

需要 Node.js 26 以上、Cloudflare 帳號與 Telegram bot。Cloudflare 帳號存有你的 token，請開啟兩步驟驗證。

1. fork 並 clone 這個 repo，執行 `npm ci`。
2. 編輯 `wrangler.jsonc`：
   - `GITHUB_LOGIN` 改成你的 GitHub 帳號，`dev/wrangler.jsonc` 也要改。
   - 要改發送時間時調整 `crons`，時間是 UTC；多加一個小時就多發一次。
3. 建立 [fine-grained personal access token](https://github.com/settings/personal-access-tokens/new)：
   - Repository access 選 **All repositories**。
   - Permissions 只加 **Issues** 與 **Pull requests**，都選 **Read-only**。
4. 登入並存入 secrets。每個指令都會另外詢問內容，值不會留在 shell 的歷史紀錄：

   ```sh
   npx wrangler login
   npx wrangler secret put GITHUB_TOKEN
   npx wrangler secret put TELEGRAM_BOT_TOKEN
   npx wrangler secret put TELEGRAM_CHAT_ID
   npx wrangler secret put TELEGRAM_THREAD_ID   # 選填：群組裡某個主題的 ID
   ```

5. 在 Cloudflare 後台開啟一次 [Workers 和 Pages](https://dash.cloudflare.com/?to=/:account/workers-and-pages)。這會建立帳號的 `workers.dev` 子網域，Cloudflare 要先有它才接受排程。starquake 本身仍然沒有網址。
6. 執行 `npm run deploy`。第一次部署會建立 KV namespace，之後的部署沿用同一個。

第一次彙整涵蓋前 24 小時。想立刻看到內容但不發送時，執行 `npm run preview -- <你的帳號>`，它使用 [GitHub CLI](https://cli.github.com) 的登入身分。

GitHub token 剩 14 天以內到期時，每則彙整都會附上提醒。

## 開發

見 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)。

## 授權

[MIT](LICENSE)
