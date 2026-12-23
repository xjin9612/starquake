import { type Env, githubLogin, threadId } from './config';
import { buildDigest, type Window } from './digest';
import { StepError } from './errors';
import { GitHubClient } from './github';
import { renderDigest, renderFailure } from './messages';
import type { Fetch, Sleep } from './retry';
import { TelegramClient } from './telegram';

export const STATE_KEY = 'last-end';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

// 留給 GitHub 更新搜尋索引的時間；這段期間的事件由下一次彙整。
const INDEX_DELAY = 5 * MINUTE;

const TOKEN_REMINDER_DAYS = 14;

// 台灣沒有日光節約時間，固定是 UTC+8。
const TAIPEI_OFFSET = 8 * 60 * MINUTE;

export interface Deps {
  now: number;
  fetch: Fetch;
  sleep: Sleep;
}

/** 失敗時先發失敗通知再丟出，Cloudflare 才會把這次執行標為失敗。 */
export async function run(env: Env, deps: Deps): Promise<void> {
  try {
    await sendDigest(env, deps);
  } catch (error) {
    const reason = error instanceof StepError ? error.message : '未預期的錯誤';
    console.error(`執行失敗：${reason}`);
    await notifyFailure(env, deps, reason);
    throw error;
  }
}

async function sendDigest(env: Env, { now, fetch, sleep }: Deps): Promise<void> {
  const login = githubLogin(env);
  const telegram = new TelegramClient(
    env.TELEGRAM_BOT_TOKEN,
    env.TELEGRAM_CHAT_ID,
    threadId(env),
    fetch,
    sleep,
  );
  const window = { start: await readStart(env, now), end: now - INDEX_DELAY };
  if (window.start >= window.end) {
    console.log('距離上次彙整不到 5 分鐘，略過');
    return;
  }

  const github = new GitHubClient(env.GITHUB_TOKEN, fetch, sleep);
  const updated = await github.updatedItems(login, window.start);
  const open = await github.openPulls(login);
  const digests = buildDigest(updated.items, open.items, window, login);

  if (digests.length > 0 || updated.truncated || isFirstRunOfMonday(window)) {
    await telegram.send(
      renderDigest(digests, now, {
        truncated: updated.truncated || open.truncated,
        tokenDaysLeft: daysLeft(github.tokenExpiresAt, now),
      }),
    );
    console.log(`已發送，${digests.length} 個 repo 有新動態`);
  } else {
    console.log('沒有新動態，不發送');
  }
  await writeStart(env, window.end);
}

async function notifyFailure(env: Env, { fetch, sleep }: Deps, reason: string): Promise<void> {
  try {
    await new TelegramClient(
      env.TELEGRAM_BOT_TOKEN,
      env.TELEGRAM_CHAT_ID,
      threadId(env),
      fetch,
      sleep,
    ).send(renderFailure(reason));
  } catch {
    console.error('失敗通知也發送失敗');
  }
}

async function readStart(env: Env, now: number): Promise<number> {
  let value: string | null;
  try {
    value = await env.STATE.get(STATE_KEY);
  } catch {
    throw new StepError('讀取 KV', '連線失敗');
  }
  if (value === null) {
    return now - DAY;
  }
  const start = Date.parse(value);
  if (Number.isNaN(start)) {
    throw new StepError('讀取 KV', `${STATE_KEY} 不是有效的時間`);
  }
  return start;
}

async function writeStart(env: Env, end: number): Promise<void> {
  try {
    await env.STATE.put(STATE_KEY, new Date(end).toISOString());
  } catch {
    throw new StepError('寫入 KV', '下次會重發這次的內容');
  }
}

/** 台灣時間的星期一，而且上次彙整在星期一之前。 */
function isFirstRunOfMonday({ start, end }: Window): boolean {
  const day = Math.floor((end + TAIPEI_OFFSET) / DAY);
  // 1970-01-01 是星期四，所以第 4 天是星期一。
  return day % 7 === 4 && Math.floor((start + TAIPEI_OFFSET) / DAY) < day;
}

function daysLeft(expiresAt: number | undefined, now: number): number | undefined {
  if (expiresAt === undefined) {
    return undefined;
  }
  const days = Math.max(0, Math.floor((expiresAt - now) / DAY));
  return days <= TOKEN_REMINDER_DAYS ? days : undefined;
}
