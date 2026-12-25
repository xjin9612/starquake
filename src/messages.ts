import type { Line, RepoDigest } from './digest';
import type { ActivityType } from './github';

export interface Notes {
  /** 更新過的項目超過搜尋的上限：起點照常前進，沒查到的不會補發。 */
  missed: boolean;
  /** 搜尋結果不完整，包含只有開啟中的 PR 超過上限時。 */
  truncated: boolean;
  /** GitHub token 剩下的天數；不需要提醒時是 undefined。 */
  tokenDaysLeft: number | undefined;
}

const LABELS: Record<ActivityType, string> = {
  opened: '開啟',
  reopened: '重開',
  ready: '轉為 ready',
  merged: '合併',
  closed: '關閉',
  comment: '新留言',
  approved: 'review 核准',
  changesRequested: 'review 要求修改',
  reviewed: 'review 留言',
  dismissed: 'review 已撤銷',
};

const MAX_ACTORS = 3;

const TIME = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Taipei',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** Telegram HTML。沒有動態時內文是「沒有新動態」。 */
export function renderDigest(digests: RepoDigest[], now: number, notes: Notes): string {
  const blocks = [`<b>Issue 與 PR 彙整</b>　${formatTime(now)}`];
  for (const { repo, url, lines, bots } of digests) {
    blocks.push(
      [
        `<b>${link(url, repo)}</b>`,
        ...lines.map(renderLine),
        ...bots.map(
          ({ login, opened, open }) =>
            `• ${escapeHtml(login)}：新開 ${opened} 個 PR，${open} 個未處理`,
        ),
      ].join('\n'),
    );
  }
  if (digests.length === 0) {
    blocks.push('沒有新動態');
  }
  if (notes.truncated) {
    const note = notes.missed ? '，沒列出的不會補發' : '';
    blocks.push(`⚠️ 筆數超過 GitHub 搜尋的上限，這次的內容不完整${note}`);
  }
  if (notes.tokenDaysLeft !== undefined) {
    blocks.push(`⚠️ GitHub token 剩 ${notes.tokenDaysLeft} 天到期，請更換`);
  }
  return blocks.join('\n\n');
}

export function renderFailure(reason: string): string {
  return `⚠️ starquake 執行失敗：${escapeHtml(reason)}`;
}

function renderLine({ item, counts, actors }: Line): string {
  const kind = item.kind === 'issue' ? 'issue' : 'PR';
  const actions = [...counts]
    .map(([type, count]) => (type === 'comment' ? `${LABELS[type]} ${count} 則` : LABELS[type]))
    .join('、');
  // 帳號前不加 @：Telegram 會把 @name 連到同名的 Telegram 使用者。
  const names = actors.slice(0, MAX_ACTORS).join('、');
  const who = actors.length > MAX_ACTORS ? `${names} 等 ${actors.length} 人` : names;
  // 標題放在連結裡，Telegram 才不會把標題中的網址另外變成連結。
  return `• ${kind} ${actions}：${link(item.url, `#${item.number} ${item.title}`)}（${escapeHtml(who)}）`;
}

function formatTime(ms: number): string {
  const parts = Object.fromEntries(TIME.formatToParts(ms).map(({ type, value }) => [type, value]));
  return `${parts.month}/${parts.day} ${parts.hour}:${parts.minute}`;
}

function link(url: string, text: string): string {
  return `<a href="${escapeHtml(url)}">${escapeHtml(text)}</a>`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}
