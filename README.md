<p align="center">
  <img src="assets/icon.svg" width="128" height="128" alt="starquake">
</p>

<h1 align="center">starquake</h1>

<p align="center">English | <a href="README.zh-TW.md">繁體中文</a></p>

<p align="center">
  <a href="https://github.com/xjin9612/starquake/actions/workflows/ci.yml"><img src="https://github.com/xjin9612/starquake/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT"></a>
</p>

starquake collects issue and pull request activity across all repositories you own and sends it to Telegram as one digest, twice a day. It runs on Cloudflare Workers. It belongs to the same family as [starstrata](https://github.com/xjin9612/starstrata), [starcore](https://github.com/xjin9612/starcore) and [starfault](https://github.com/xjin9612/starfault), and shares their Telegram bot.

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

- **All your repositories**: public and private, without a repository list to maintain.
- **Only what others did**: your own actions, bot comments, pushes, labels and assignments are left out.
- **Daily reminder of what is still open**: the first digest of each day lists the issues and pull requests that others opened and that are not closed yet, until you close or merge them, newest first. At most 20 opened by people are listed and the rest are counted; archived repositories are left out.
- **Bot pull requests in one line**: per repository, with the number still open.
- **No public endpoint**: the Worker only runs on a schedule. It has no URL to call.
- **Failed runs are caught up**: when a run fails, you get a failure message and the next run covers the same period again. GitHub search returns at most 1,000 results: when more issues or more pull requests than that change in one period, the message says it is incomplete and the rest is not sent later.
- **No runtime dependencies**.

## Before you start

- **Cost**: the free plans of Cloudflare Workers and KV are enough ([Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [KV limits](https://developers.cloudflare.com/kv/platform/limits/)).
- **Language and time zone**: messages are in Traditional Chinese and times are in Taiwan time (UTC+8).
- **Use a private Telegram group**: titles of issues and pull requests in private repositories appear in the messages.
- **No news, no message**, with two exceptions: the first run of a day is sent when something is still open, and the first run of each Monday is always sent so you know the schedule still works.

## Deploy your own

You need Node.js 26 or later, a Cloudflare account and a Telegram bot. Turn on two-factor authentication for the Cloudflare account, because it stores your tokens.

1. Fork and clone this repository, then run `npm ci`.
2. Edit `wrangler.jsonc`:
   - Set `GITHUB_LOGIN` to your GitHub account, also in `dev/wrangler.jsonc`.
   - Adjust `crons` if you want other times. They are in UTC; add an hour to the list for one more digest per day.
3. Create a [fine-grained personal access token](https://github.com/settings/personal-access-tokens/new):
   - Repository access: **All repositories**.
   - Permissions: **Issues** and **Pull requests**, both **Read-only**.
4. Log in and store the secrets. Each command asks for the value, so it does not end up in your shell history:

   ```sh
   npx wrangler login
   npx wrangler secret put GITHUB_TOKEN
   npx wrangler secret put TELEGRAM_BOT_TOKEN
   npx wrangler secret put TELEGRAM_CHAT_ID
   npx wrangler secret put TELEGRAM_THREAD_ID   # optional: ID of a topic in the group
   ```

5. Open [Workers & Pages](https://dash.cloudflare.com/?to=/:account/workers-and-pages) in the Cloudflare dashboard once. This creates the `workers.dev` subdomain of your account, which Cloudflare requires before it accepts a schedule. starquake itself still gets no URL.
6. Run `npm run deploy`. The first deployment creates the KV namespace; later ones reuse it.

The first digest covers the previous 24 hours. To see a digest right away without sending it, run `npm run preview -- <your account>`. It uses the login of the [GitHub CLI](https://cli.github.com).

When the GitHub token expires in 14 days or less, each digest includes a reminder.

## Development

See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) (Traditional Chinese).

## License

[MIT](LICENSE)
