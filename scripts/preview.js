// 用 gh 的登入身分查詢真實的 GitHub，把彙整印在終端機，不發到 Telegram，也不讀寫 KV。
// 用法：npm run preview -- <GitHub 帳號> [起點，ISO 8601，預設 24 小時前]
import { execFileSync } from 'node:child_process';
import worker from '../dist/index.js';

const [login, start] = process.argv.slice(2);
if (!login) {
  console.error('用法：npm run preview -- <GitHub 帳號> [起點]');
  process.exit(2);
}

const plainText = (html) =>
  html
    .replace(/<[^>]+>/g, '')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&amp;', '&');

globalThis.fetch = async (url, init) => {
  if (url === 'https://api.github.com/graphql') {
    const input = init.body;
    return new Response(execFileSync('gh', ['api', 'graphql', '--input', '-'], { input }));
  }
  console.log(`\n${plainText(JSON.parse(init.body).text)}\n`);
  return Response.json({ ok: true });
};

await worker.scheduled(undefined, {
  STATE: {
    get: async () => start ?? null,
    put: async () => {},
  },
  GITHUB_LOGIN: login,
});
