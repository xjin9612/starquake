import type { Activity, ActivityType, Item, OpenPull } from './github';

/** 含 start，不含 end。 */
export interface Window {
  start: number;
  end: number;
}

export interface Line {
  item: Item;
  /** 依第一次發生的順序。 */
  counts: Map<ActivityType, number>;
  actors: string[];
}

export interface BotLine {
  login: string;
  opened: number;
  open: number;
}

export interface RepoDigest {
  repo: string;
  url: string;
  lines: Line[];
  bots: BotLine[];
}

const REMARKS: ReadonlySet<ActivityType> = new Set([
  'comment',
  'approved',
  'changesRequested',
  'reviewed',
  'dismissed',
]);

export function buildDigest(
  items: Item[],
  openPulls: OpenPull[],
  window: Window,
  login: string,
): RepoDigest[] {
  const repos = new Map<string, RepoDigest>();
  const repoOf = (item: Item): RepoDigest => {
    const existing = repos.get(item.repo);
    if (existing) {
      return existing;
    }
    const created: RepoDigest = { repo: item.repo, url: item.repoUrl, lines: [], bots: [] };
    repos.set(item.repo, created);
    return created;
  };

  for (const item of items) {
    const recent = item.activities.filter(({ at }) => at >= window.start && at < window.end);
    const botPull = item.kind === 'pr' && item.author.isBot;
    if (botPull && recent.some(({ type }) => type === 'opened')) {
      countOpened(repoOf(item), item.author.login);
    }
    const shown = recent.filter((activity) => isShown(activity, botPull, login));
    if (shown.length > 0) {
      repoOf(item).lines.push(toLine(item, shown));
    }
  }

  for (const pull of openPulls) {
    const bot = repos
      .get(pull.repo)
      ?.bots.find(({ login: name }) => pull.author.isBot && name === pull.author.login);
    if (bot) {
      bot.open++;
    }
  }

  const digests = [...repos.values()].sort((a, b) => a.repo.localeCompare(b.repo));
  for (const digest of digests) {
    digest.lines.sort((a, b) => a.item.number - b.item.number);
  }
  return digests;
}

function isShown({ type, actor }: Activity, botPull: boolean, login: string): boolean {
  if (actor.isBot) {
    return !botPull && !REMARKS.has(type);
  }
  return actor.login.toLowerCase() !== login.toLowerCase();
}

function countOpened(digest: RepoDigest, login: string): void {
  const bot = digest.bots.find((line) => line.login === login);
  if (bot) {
    bot.opened++;
  } else {
    digest.bots.push({ login, opened: 1, open: 0 });
  }
}

function toLine(item: Item, activities: Activity[]): Line {
  const counts = new Map<ActivityType, number>();
  for (const { type } of activities) {
    counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  return { item, counts, actors: [...new Set(activities.map(({ actor }) => actor.login))] };
}
