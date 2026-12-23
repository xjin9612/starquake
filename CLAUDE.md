# starquake

彙整 GitHub 帳號名下所有 repo 的 issue 與 PR 動態，每天兩次發到 Telegram。執行在 Cloudflare Workers。

動手前先讀 `docs/DEVELOPMENT.md`，提交前跑完「開發環境」的四項檢查。改了 GraphQL 查詢時另外執行 `npm run preview`。

- 這是公開 repo：程式、測試、文件、commit 訊息不寫私有 repo 的名稱。`npm run preview` 的輸出含私有 repo 的內容，不貼進任何檔案。
- Worker 不可以有對外網址，規則見 `docs/DEVELOPMENT.md` 的「安全」。
- 不加執行時的相依套件。
- 使用者文件是 `README.md`（英文）與 `README.zh-TW.md`（繁體中文），改一份時同步另一份。
- `docs/` 底下只寫繁體中文。
