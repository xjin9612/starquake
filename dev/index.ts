import favicon from '../assets/favicon.ico';
import type { Env } from '../src/config';
import { run } from '../src/run';

const DAY = 24 * 60 * 60 * 1000;

const PAGE = `<!doctype html>
<html lang="zh-Hant">
<meta charset="utf-8">
<title>starquake 手動測試</title>
<h1>starquake 手動測試</h1>
<p>查詢真實的 GitHub，並發到 Telegram。不讀寫正式的 KV。</p>
<form method="post" action="/run">
  <button name="days" value="1">彙整過去 1 天</button>
  <button name="days" value="7">彙整過去 7 天</button>
</form>`;

/** 起點固定是 days 天前，不寫入結束時間，下一次正式彙整不受影響。 */
function fixedState(now: number, days: number): KVNamespace {
  return {
    get: async () => new Date(now - days * DAY).toISOString(),
    put: async () => {},
  } as unknown as KVNamespace;
}

async function runOnce(request: Request, env: Env): Promise<Response> {
  const days = Number((await request.formData()).get('days'));
  if (!(days >= 1 && days <= 30)) {
    return new Response('days 要在 1 到 30 之間', { status: 400 });
  }
  const now = Date.now();
  try {
    await run(
      { ...env, STATE: fixedState(now, days) },
      {
        now,
        fetch: (url, init) => fetch(url, init),
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      },
    );
  } catch (error) {
    return new Response(`執行失敗：${error instanceof Error ? error.message : error}`, {
      status: 500,
    });
  }
  return new Response('執行完成。有沒有發送請看終端機。');
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (request.method === 'POST' && pathname === '/run') {
      return runOnce(request, env);
    }
    if (pathname === '/favicon.ico') {
      return new Response(favicon, { headers: { 'Content-Type': 'image/x-icon' } });
    }
    if (pathname === '/') {
      return new Response(PAGE, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    }
    return new Response(null, { status: 404 });
  },
} satisfies ExportedHandler<Env>;
