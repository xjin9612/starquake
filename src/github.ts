import { StepError } from './errors';
import { type Fetch, fetchWithRetry, type Sleep } from './retry';

export interface Actor {
  login: string;
  isBot: boolean;
}

export type ActivityType =
  | 'opened'
  | 'reopened'
  | 'ready'
  | 'merged'
  | 'closed'
  | 'comment'
  | 'approved'
  | 'changesRequested'
  | 'reviewed'
  | 'dismissed';

export interface Activity {
  type: ActivityType;
  at: number;
  actor: Actor;
}

export type Kind = 'issue' | 'pr';

export interface Item {
  kind: Kind;
  repo: string;
  repoUrl: string;
  number: number;
  title: string;
  url: string;
  author: Actor;
  /** 依時間排序，第一個是 opened；早於查詢起點的事件不一定在內。 */
  activities: Activity[];
}

/** 別人開的、還沒關閉的 issue 或 PR。 */
export interface OpenItem {
  kind: Kind;
  repo: string;
  repoUrl: string;
  number: number;
  title: string;
  url: string;
  author: Actor;
  createdAt: number;
}

export interface SearchResult<T> {
  items: T[];
  /** 搜尋結果超過 GitHub 的上限，items 不完整。 */
  truncated: boolean;
}

interface RawActor {
  __typename: string;
  login: string;
}

interface RawEvent {
  __typename: string;
  createdAt?: string;
  submittedAt?: string | null;
  state?: string;
  author?: RawActor | null;
  actor?: RawActor | null;
}

interface PageInfo {
  hasNextPage: boolean;
  endCursor: string | null;
}

interface RawTimeline {
  pageInfo: PageInfo;
  nodes: (RawEvent | null)[];
}

interface RawItem {
  __typename: 'Issue' | 'PullRequest';
  id: string;
  number: number;
  title: string;
  url: string;
  state: string;
  createdAt: string;
  author: RawActor | null;
  repository: { nameWithOwner: string; url: string };
  timelineItems: RawTimeline;
}

interface RawOpenItem {
  id: string;
  number: number;
  title: string;
  url: string;
  createdAt: string;
  author: RawActor | null;
  repository: { nameWithOwner: string; url: string };
}

interface SearchPage<T> {
  search: { issueCount: number; pageInfo: PageInfo; nodes: (T | null)[] };
}

const API_URL = 'https://api.github.com/graphql';
const STEP = '查詢 GitHub';

// GitHub 的搜尋最多回傳前 1000 筆。
// https://docs.github.com/en/graphql/reference/search
const SEARCH_LIMIT = 1000;

// GraphQL 拒絕不屬於該型別的 fragment，所以 issue 與 PR 分開寫。
const ISSUE_EVENTS = ['ClosedEvent', 'ReopenedEvent'];
const PULL_EVENTS = [...ISSUE_EVENTS, 'MergedEvent', 'ReadyForReviewEvent'];

const timelineFields = (events: string[], review = '') => `
  pageInfo { hasNextPage endCursor }
  nodes {
    __typename
    ... on IssueComment { createdAt author { __typename login } }
    ${review}
    ${events.map((type) => `... on ${type} { createdAt actor { __typename login } }`).join('\n    ')}
  }`;

const ISSUE_TIMELINE = {
  types: '[ISSUE_COMMENT, CLOSED_EVENT, REOPENED_EVENT]',
  fields: timelineFields(ISSUE_EVENTS),
};

const PULL_TIMELINE = {
  types:
    '[ISSUE_COMMENT, PULL_REQUEST_REVIEW, CLOSED_EVENT, REOPENED_EVENT, MERGED_EVENT, READY_FOR_REVIEW_EVENT]',
  fields: timelineFields(
    PULL_EVENTS,
    '... on PullRequestReview { submittedAt state author { __typename login } }',
  ),
};

const itemFields = ({ types, fields }: typeof ISSUE_TIMELINE) => `
  id number title url state createdAt
  author { __typename login }
  repository { nameWithOwner url }
  timelineItems(since: $since, first: 50, itemTypes: ${types}) {${fields}}`;

const UPDATED_QUERY = `
query Updated($q: String!, $since: DateTime!, $after: String) {
  search(query: $q, type: ISSUE, first: 100, after: $after) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes {
      __typename
      ... on Issue {${itemFields(ISSUE_TIMELINE)}}
      ... on PullRequest {${itemFields(PULL_TIMELINE)}}
    }
  }
}`;

const TIMELINE_QUERY = `
query Timeline($id: ID!, $since: DateTime!, $after: String) {
  node(id: $id) {
    ... on Issue {
      timelineItems(since: $since, first: 100, after: $after, itemTypes: ${ISSUE_TIMELINE.types}) {${ISSUE_TIMELINE.fields}}
    }
    ... on PullRequest {
      timelineItems(since: $since, first: 100, after: $after, itemTypes: ${PULL_TIMELINE.types}) {${PULL_TIMELINE.fields}}
    }
  }
}`;

const OPEN_FIELDS =
  'id number title url createdAt author { __typename login } repository { nameWithOwner url }';

const OPEN_QUERY = `
query Open($q: String!, $after: String) {
  search(query: $q, type: ISSUE, first: 100, after: $after) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes {
      ... on Issue { ${OPEN_FIELDS} }
      ... on PullRequest { ${OPEN_FIELDS} }
    }
  }
}`;

export class GitHubClient {
  /** token 的到期時間；token 沒有期限或還沒發出請求時是 undefined。 */
  tokenExpiresAt: number | undefined;

  constructor(
    private readonly token: string,
    private readonly fetch: Fetch,
    private readonly sleep: Sleep,
  ) {}

  /** login 名下所有 repo 在 since 之後更新過的 issue 與 PR。 */
  async updatedItems(login: string, since: number): Promise<SearchResult<Item>> {
    const sinceText = isoSeconds(since);
    const raws: RawItem[] = [];
    let truncated = false;
    // 用 fine-grained token 搜尋時，沒有 is:issue 或 is:pr 會得到 0 筆而不報錯，所以分兩次查。
    // 搜尋的游標是位移：依更新時間排序時，分頁期間有項目更新會讓後面的往前移，跳過一筆。
    // 建立時間不變；由新到舊，分頁期間新增的項目只會讓後面的重複出現。
    for (const kind of ['issue', 'pr']) {
      const result = await this.search<RawItem>(UPDATED_QUERY, {
        q: `user:${login} is:${kind} updated:>=${sinceText} sort:created-desc`,
        since: sinceText,
      });
      raws.push(...result.items);
      truncated ||= result.truncated;
    }
    const items: Item[] = [];
    for (const raw of raws) {
      items.push(parseItem(raw, await this.timeline(raw, sinceText)));
    }
    return { items, truncated };
  }

  /** login 名下的 repo 裡，別人開的、還沒關閉的項目，由新到舊。封存的 repo 無法處理，不列。 */
  async openItems(login: string, kind: Kind): Promise<SearchResult<OpenItem>> {
    const { items, truncated } = await this.search<RawOpenItem>(OPEN_QUERY, {
      q: `user:${login} is:${kind} is:open archived:false -author:${login} sort:created-desc`,
    });
    return {
      items: items.map((raw) => ({
        kind,
        repo: raw.repository.nameWithOwner,
        repoUrl: raw.repository.url,
        number: raw.number,
        title: raw.title,
        url: raw.url,
        author: parseActor(raw.author),
        createdAt: Date.parse(raw.createdAt),
      })),
      truncated,
    };
  }

  private async search<T extends { id: string }>(
    query: string,
    variables: Record<string, string>,
  ): Promise<SearchResult<T>> {
    // 分頁期間結果多出項目時，同一筆會出現在兩頁，所以依 id 去重。
    const found = new Map<string, T>();
    let after: string | null = null;
    let truncated = false;
    do {
      const { search }: SearchPage<T> = await this.query<SearchPage<T>>(query, {
        ...variables,
        after,
      });
      for (const node of search.nodes) {
        if (node?.id) {
          found.set(node.id, node);
        }
      }
      truncated = search.issueCount > SEARCH_LIMIT;
      after = nextCursor(search.pageInfo);
    } while (after);
    return { items: [...found.values()], truncated };
  }

  private async timeline(raw: RawItem, since: string): Promise<RawEvent[]> {
    const events = [...raw.timelineItems.nodes];
    let after = nextCursor(raw.timelineItems.pageInfo);
    while (after) {
      const { node } = await this.query<{ node: { timelineItems: RawTimeline } | null }>(
        TIMELINE_QUERY,
        { id: raw.id, since, after },
      );
      if (!node) {
        break;
      }
      events.push(...node.timelineItems.nodes);
      after = nextCursor(node.timelineItems.pageInfo);
    }
    return events.filter((event) => event !== null);
  }

  private async query<T>(query: string, variables: Record<string, string | null>): Promise<T> {
    const response = await fetchWithRetry(
      this.fetch,
      this.sleep,
      API_URL,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.token}`,
          'Content-Type': 'application/json',
          'User-Agent': 'starquake',
        },
        body: JSON.stringify({ query, variables }),
      },
      async (r) => parseSeconds(r.headers.get('retry-after')),
    );
    if (!response) {
      throw new StepError(STEP, '連線失敗');
    }
    this.tokenExpiresAt = parseExpiration(
      response.headers.get('github-authentication-token-expiration'),
    );
    if (!response.ok) {
      throw new StepError(STEP, `HTTP ${response.status}`);
    }
    let body: { data?: T | null; errors?: { type?: string }[] };
    try {
      body = await response.json();
    } catch {
      throw new StepError(STEP, '回應不是 JSON');
    }
    // 部分 repo 查詢失敗時 GitHub 仍回應 200 並附上其餘資料；當成失敗，才不會漏掉那些 repo。
    if (body.errors?.length) {
      throw new StepError(STEP, `GraphQL ${body.errors[0]?.type ?? '錯誤'}`);
    }
    if (!body.data) {
      throw new StepError(STEP, '回應沒有資料');
    }
    return body.data;
  }
}

function nextCursor(page: PageInfo): string | null {
  return page.hasNextPage ? page.endCursor : null;
}

function isoSeconds(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');
}

function parseSeconds(value: string | null): number | undefined {
  return value && /^\d+$/.test(value) ? Number(value) : undefined;
}

/** 格式是 `2027-01-02 03:04:05 UTC` 或 `2027-01-02 03:04:05 +0800`。 */
export function parseExpiration(value: string | null): number | undefined {
  const match = value?.match(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) (?:UTC|([+-]\d\d):?(\d\d))$/);
  if (!match) {
    return undefined;
  }
  const [, date, time, hours, minutes] = match;
  return Date.parse(`${date}T${time}${hours ? `${hours}:${minutes}` : 'Z'}`);
}

/** 帳號已刪除時 GitHub 回傳 null，網頁上顯示為 ghost。 */
function parseActor(raw: RawActor | null | undefined): Actor {
  return raw
    ? { login: raw.login, isBot: raw.__typename === 'Bot' }
    : { login: 'ghost', isBot: false };
}

const REVIEW_TYPES: Record<string, ActivityType> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changesRequested',
  COMMENTED: 'reviewed',
  DISMISSED: 'dismissed',
};

const EVENT_TYPES: Record<string, ActivityType> = {
  IssueComment: 'comment',
  ClosedEvent: 'closed',
  ReopenedEvent: 'reopened',
  MergedEvent: 'merged',
  ReadyForReviewEvent: 'ready',
};

function parseEvent(raw: RawEvent): Activity | undefined {
  const review = raw.__typename === 'PullRequestReview';
  const type = review ? REVIEW_TYPES[raw.state ?? ''] : EVENT_TYPES[raw.__typename];
  const at = Date.parse((review ? raw.submittedAt : raw.createdAt) ?? '');
  if (!type || Number.isNaN(at)) {
    return undefined;
  }
  return { type, at, actor: parseActor(raw.actor ?? raw.author) };
}

function parseItem(raw: RawItem, events: RawEvent[]): Item {
  const activities = events
    .map(parseEvent)
    .filter((activity) => activity !== undefined)
    .sort((a, b) => a.at - b.at);
  // 合併 PR 時 GitHub 同時記一個 ClosedEvent；合併後不能再關閉，所以最後一個就是它。
  if (raw.state === 'MERGED') {
    const index = activities.findLastIndex((activity) => activity.type === 'closed');
    if (index >= 0) {
      activities.splice(index, 1);
    }
  }
  const author = parseActor(raw.author);
  return {
    kind: raw.__typename === 'Issue' ? 'issue' : 'pr',
    repo: raw.repository.nameWithOwner,
    repoUrl: raw.repository.url,
    number: raw.number,
    title: raw.title,
    url: raw.url,
    author,
    activities: [{ type: 'opened', at: Date.parse(raw.createdAt), actor: author }, ...activities],
  };
}
