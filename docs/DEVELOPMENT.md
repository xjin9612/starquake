# 開發說明

使用方式與部署見 [README](../README.zh-TW.md)。

## 開發環境

需要 Node.js 26 以上。相依套件依 `package-lock.json` 安裝：

```sh
npm ci
```

提交前四項檢查都要通過，與 CI 相同：

```sh
npm run lint
npm run typecheck
npm test
npm run build
```

`npm run format` 自動修正格式。

改了 `src/github.ts` 的查詢時，另外用真實的 GitHub 跑一次。測試的假 GitHub 不驗證 GraphQL 語法，查詢寫錯時測試仍會通過。`preview` 用 `gh` 的登入身分查詢，結果印在終端機，不發到 Telegram。`gh` 的 token 和正式環境的 fine-grained token 行為不同：後者的搜尋條件沒有 `is:issue` 或 `is:pr` 時得到 0 筆，也不報錯。

```sh
npm run preview -- <GitHub 帳號> 2026-12-01T00:00:00Z
```

要連同 Telegram 一起測試時，用 `scripts/dev.sh`。它把程式暫時跑在 Cloudflare 上，使用正式 Worker 已存的 secret，需要先部署過並執行 `npx wrangler login`：

```sh
scripts/dev.sh
```

看到 `Ready` 後開啟 `http://localhost:8799/`，按按鈕就彙整過去 1 天或 7 天，並真的發到 Telegram；沒有新動態時不發，還有未處理的項目時與台灣時間的星期一除外。它不讀寫正式的 KV，不影響下一次彙整。進入點是 `dev/index.ts`，只有它有網頁；不可以用 `dev/wrangler.jsonc` 部署。改了 `wrangler.jsonc` 的 `GITHUB_LOGIN` 時，`dev/wrangler.jsonc` 要一起改。

## 相依套件

- 只有開發工具，沒有執行時的相依套件。新增執行時的相依套件前先確認真的需要：它的程式碼接觸得到 token。
- `.npmrc` 限制只裝發布滿 14 天的版本，並且不執行安裝腳本。
- Dependabot 每週檢查 npm 套件與 GitHub Actions 的更新。

## 架構

```mermaid
flowchart LR
  index[index.ts<br>scheduled] --> run[run.ts]
  run --> github[github.ts] --> api[GitHub GraphQL]
  run --> digest[digest.ts]
  run --> messages[messages.ts]
  run --> telegram[telegram.ts] --> bot[Telegram Bot API]
  run <--> kv[(KV)]
```

| 模組       | 責任                                         |
| ---------- | -------------------------------------------- |
| `index`    | Worker 進入點，只有 `scheduled` handler      |
| `run`      | 執行流程：時間範圍、發送條件、KV、失敗通知   |
| `github`   | GraphQL 查詢、分頁，把回應轉成 `Item`        |
| `digest`   | 篩選要通知的事件，依 repo 分組               |
| `messages` | 產生 Telegram HTML                           |
| `telegram` | 分段與發送                                   |
| `retry`    | 兩個 API 共用的逾時與重試                    |
| `config`   | 環境變數的型別與驗證                         |
| `errors`   | `StepError`：可以公開在 log 與失敗通知的錯誤 |

## 執行流程

1. 從 KV 的 `last-end` 讀取起點；沒有紀錄時取 24 小時前，並先寫入 KV。
2. 結束時間取現在減 5 分鐘，留時間給 GitHub 更新搜尋索引。時間範圍含起點、不含結束時間。
3. 分別查詢起點之後更新過的 issue、PR，以及別人開的、目前還沒關閉的 PR；當天第一次彙整時也查還沒關閉的 issue。久未更新的項目不在前一個查詢的結果裡，所以另外查。
4. 篩選事件、產生訊息並發送。
5. 把結束時間寫入 KV。

- 前四步任一步失敗時不更新 KV 的起點，下一次執行從同一個起點補發。
- 訊息分段發送時中途失敗，或寫入 KV 失敗時，已送出的內容下次會重發。
- GitHub 的搜尋最多回傳 1,000 筆。issue 或 PR 在一段期間內更新超過這個數量時，只查得到建立時間最晚的 1,000 筆；訊息註明不完整，起點照常前進，其餘的不補發。不改成分段查完：免費方案的 Worker [每次執行最多 50 個請求](https://developers.cloudflare.com/workers/platform/limits/)，超過時每次都會失敗。
- 搜尋的分頁游標是位移（base64 的 `cursor:<筆數>`，實測）。所以依建立時間排序：分頁期間有項目更新時，順序不變。
- GitHub 回應部分資料並附上錯誤時，整次視為失敗，才不會漏掉查詢失敗的 repo。

## 通知規則

| 動作的人                            | 開啟、重開、關閉、轉為 ready、合併 | 留言、review |
| ----------------------------------- | ---------------------------------- | ------------ |
| 自己（`GITHUB_LOGIN`）              | 不列                               | 不列         |
| 其他人                              | 列出                               | 列出         |
| bot，在自己開的 PR 或其他 bot 的 PR | 新開的 PR 併成一行，其他不列       | 不列         |
| bot，在 issue 或真人的 PR           | 列出                               | 不列         |

- 同一個 issue 或 PR 的多個事件併成一行。
- 合併 PR 時 GitHub 同時記一個 `ClosedEvent`，只列合併。
- 新動態只通知一次。當天（台灣時間）第一次彙整另外列出「未處理」：別人開的、還沒關閉的 issue 與 PR。
  - 真人開的由新到舊，一個一行，最多 20 個，其餘只寫數量：沒列出的是已經提醒過很多次的。
  - bot 開的依 repo、帳號與種類併成一行，排在後面，全部列出。
  - 自己開的不列，別人在上面留言也一樣。封存的 repo 要解除封存才能關閉項目，也不列。
  - 早上那次失敗時，由當天的下一次列出。

## 安全

- 不加 `fetch` handler、`routes`，也不開啟 `workers_dev` 與 `preview_urls`：Worker 沒有對外網址。
- log 與失敗通知只寫步驟與狀態碼，不寫 token、標題與 repo 名稱。對外丟出的錯誤一律用 `StepError`。
- 外部文字都經過 `messages.ts` 的 `escapeHtml`。
- 測試與文件只用虛構的 repo 與帳號。

## 圖示

- `assets/icon.svg`：夜空、藍色四層地層，地層起伏是地震儀的波形，上方的星發出震波。
- `assets/social-preview.svg`：1280×640，GitHub 的社群分享圖。
- `assets/favicon.ico`：`icon.svg` 的 16、32、48px 版本，給 `dev/` 的測試頁使用。
- 改了 SVG 時重新輸出同名的 PNG 與 `favicon.ico`。社群分享圖要在 repo 的 Settings → General → Social preview 手動上傳。
