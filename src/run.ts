import { type Env, githubLogin, threadId } from './config';
import { buildDigest, buildPending, type Window } from './digest';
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
  // 在檢查設定之前讀取：第一次執行因設定錯誤而失敗時，也要記下起點。
  const start = await readStart(env, now, sleep);
  const login = githubLogin(env);
  const telegram = new TelegramClient(
    env.TELEGRAM_BOT_TOKEN,
    env.TELEGRAM_CHAT_ID,
    threadId(env),
    fetch,
    sleep,
  );
  const window = { start, end: now - INDEX_DELAY };
  if (window.start >= window.end) {
    console.log('距離上次彙整不到 5 分鐘，略過');
    return;
  }

  const github = new GitHubClient(env.GITHUB_TOKEN, fetch, sleep);
  const updated = await github.updatedItems(login, window.start);
  const pulls = await github.openItems(login, 'pr');
  const digests = buildDigest(updated.items, pulls.items, window, login);
  // 未處理的項目每天只列一次。
  const first = isFirstRunOfDay(window);
  const issues = first ? await github.openItems(login, 'issue') : { items: [], truncated: false };
  const pending = buildPending(first ? [...issues.items, ...pulls.items] : []);
  const waiting = pending.items.length + pending.bots.length > 0;

  if (digests.length > 0 || updated.truncated || waiting || (first && isMonday(window.end))) {
    await telegram.send(
      renderDigest(digests, pending, now, {
        missed: updated.truncated,
        truncated: updated.truncated || pulls.truncated || issues.truncated,
        tokenDaysLeft: daysLeft(github.tokenExpiresAt, now),
      }),
    );
    console.log(`已發送，${digests.length} 個 repo 有新動態${waiting ? '，附上未處理的項目' : ''}`);
  } else {
    console.log('沒有新動態，不發送');
  }
  await writeStart(env, window.end, '下次會重發這次的內容');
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

async function readStart(env: Env, now: number, sleep: Sleep): Promise<number> {
  let value: string | null;
  try {
    value = await env.STATE.get(STATE_KEY);
  } catch {
    throw new StepError('讀取 KV', '連線失敗');
  }
  if (value === null) {
    // 先寫入起點，這次失敗時下一次才會從同一個起點補發。
    const start = now - DAY;
    await writeStart(env, start, '無法記下起點');
    // KV 的同一個 key 每秒只能寫一次，彙整結束時還要再寫。
    // https://developers.cloudflare.com/kv/platform/limits/
    await sleep(1000);
    return start;
  }
  const start = Date.parse(value);
  if (Number.isNaN(start)) {
    throw new StepError('讀取 KV', `${STATE_KEY} 不是有效的時間`);
  }
  return start;
}

async function writeStart(env: Env, at: number, failure: string): Promise<void> {
  try {
    await env.STATE.put(STATE_KEY, new Date(at).toISOString());
  } catch {
    throw new StepError('寫入 KV', failure);
  }
}

/** 台灣時間的日期，從 1970-01-01 起算的天數。 */
function taipeiDay(at: number): number {
  return Math.floor((at + TAIPEI_OFFSET) / DAY);
}

/** 上次彙整在今天之前。早上那次失敗時，由當天的下一次補上。 */
function isFirstRunOfDay({ start, end }: Window): boolean {
  return taipeiDay(start) < taipeiDay(end);
}

function isMonday(at: number): boolean {
  // 1970-01-01 是星期四，所以第 4 天是星期一。
  return taipeiDay(at) % 7 === 4;
}

function daysLeft(expiresAt: number | undefined, now: number): number | undefined {
  if (expiresAt === undefined) {
    return undefined;
  }
  const days = Math.max(0, Math.floor((expiresAt - now) / DAY));
  return days <= TOKEN_REMINDER_DAYS ? days : undefined;
}
