export type Fetch = (url: string, init: RequestInit) => Promise<Response>;
export type Sleep = (ms: number) => Promise<void>;

const MAX_ATTEMPTS = 3;
const TIMEOUT_MS = 30_000;
const MAX_RETRY_AFTER_SECONDS = 60;

/**
 * 連線錯誤與 5xx 間隔 1、2 秒重試，429 照 retryAfter 回傳的秒數等待後重試。
 * 重試用完時，連線錯誤回傳 undefined，其他情況回傳最後一次的回應。
 */
export async function fetchWithRetry(
  fetch: Fetch,
  sleep: Sleep,
  url: string,
  init: RequestInit,
  retryAfter: (response: Response) => Promise<number | undefined>,
): Promise<Response | undefined> {
  for (let attempt = 1; ; attempt++) {
    const last = attempt === MAX_ATTEMPTS;
    let response: Response | undefined;
    try {
      response = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      response = undefined;
    }
    if (last || (response && response.status < 500 && response.status !== 429)) {
      return response;
    }
    let seconds = 2 ** (attempt - 1);
    if (response?.status === 429) {
      const wait = await retryAfter(response.clone());
      if (wait === undefined || wait > MAX_RETRY_AFTER_SECONDS) {
        return response;
      }
      seconds = wait;
    }
    await sleep(seconds * 1000);
  }
}
