import { StepError } from './errors';

export interface Env {
  STATE: KVNamespace;
  GITHUB_LOGIN: string;
  GITHUB_TOKEN: string;
  TELEGRAM_BOT_TOKEN: string;
  TELEGRAM_CHAT_ID: string;
  TELEGRAM_THREAD_ID?: string;
}

const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;

export function githubLogin(env: Env): string {
  const login = env.GITHUB_LOGIN?.trim() ?? '';
  if (!LOGIN.test(login)) {
    throw new StepError('讀取設定', 'GITHUB_LOGIN 不是有效的帳號');
  }
  return login;
}

/** 沒設定時回傳 undefined，訊息發到群組的 General。 */
export function threadId(env: Env): number | undefined {
  const value = env.TELEGRAM_THREAD_ID?.trim();
  if (!value) {
    return undefined;
  }
  if (!/^[1-9]\d*$/.test(value)) {
    throw new StepError('讀取設定', 'TELEGRAM_THREAD_ID 不是正整數');
  }
  return Number(value);
}
