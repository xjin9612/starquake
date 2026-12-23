/** 訊息會發到 Telegram 並寫進 log，detail 不可含 token、標題或 repo 名稱。 */
export class StepError extends Error {
  constructor(
    readonly step: string,
    readonly detail: string,
  ) {
    super(`${step}（${detail}）`);
    this.name = 'StepError';
  }
}
