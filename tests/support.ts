import type { Env } from '../src/config';
import { STATE_KEY } from '../src/run';

/** 台灣時間 2026-12-23（三）22:00。 */
export const NOW = Date.parse('2026-12-23T14:00:00Z');
export const START = '2026-12-22T23:55:00.000Z';
export const LOGIN = 'octo-owner';

type Json = Record<string, unknown>;

export const user = (login: string) => ({ __typename: 'User', login });
export const bot = (login: string) => ({ __typename: 'Bot', login });

export function comment(at: string, author: Json | null): Json {
  return { __typename: 'IssueComment', createdAt: at, author };
}

export function review(at: string | null, state: string, author: Json): Json {
  return { __typename: 'PullRequestReview', submittedAt: at, state, author };
}

export function event(type: string, at: string, actor: Json | null): Json {
  return { __typename: type, createdAt: at, actor };
}

export function timeline(nodes: (Json | null)[], endCursor: string | null = null): Json {
  return { pageInfo: { hasNextPage: endCursor !== null, endCursor }, nodes };
}

export function item(kind: 'Issue' | 'PullRequest', number: number, fields: Json = {}): Json {
  const repo = (fields.repo as string | undefined) ?? 'octo-owner/alpha';
  const path = kind === 'Issue' ? 'issues' : 'pull';
  return {
    __typename: kind,
    id: `${repo}#${number}`,
    number,
    title: `標題 ${number}`,
    url: `https://github.com/${repo}/${path}/${number}`,
    state: 'OPEN',
    createdAt: '2026-12-01T00:00:00Z',
    author: user('alice'),
    repository: { nameWithOwner: repo, url: `https://github.com/${repo}` },
    timelineItems: timeline([]),
    ...fields,
  };
}

export function searchPage(nodes: (Json | null)[], endCursor: string | null = null): Json {
  return {
    search: {
      issueCount: nodes.length,
      pageInfo: { hasNextPage: endCursor !== null, endCursor },
      nodes,
    },
  };
}

export interface GitHubRequest {
  query: string;
  variables: Record<string, string | null>;
}

export interface World {
  /** Updated 查詢的各頁，由前一頁的 endCursor 接到下一頁。 */
  updated: Json[];
  /** 還沒關閉的 PR。 */
  open: Json[];
  openIssues: Json[];
  timelines: Json[];
  githubHeaders: Record<string, string>;
  /** 回傳 Response 時取代 GitHub 的預設回應。 */
  github?: (request: GitHubRequest) => Response | Promise<Response>;
  telegram: (text: string) => Response | Promise<Response>;
  kv: Map<string, string>;
  now: number;
}

export function world(fields: Partial<World> = {}): World {
  return {
    updated: [searchPage([])],
    open: [searchPage([])],
    openIssues: [searchPage([])],
    timelines: [],
    githubHeaders: {},
    telegram: () => Response.json({ ok: true }),
    kv: new Map([[STATE_KEY, START]]),
    now: NOW,
    ...fields,
  };
}

interface SearchPage {
  search: { pageInfo: { endCursor: string | null }; nodes: (Json | null)[] };
}

/** 和 GitHub 對 fine-grained token 的行為相同：沒有 is:issue 或 is:pr 時回傳 0 筆，不報錯。 */
function updatedPage(pages: Json[], { q, after }: GitHubRequest['variables']): Json {
  const kind = { issue: 'Issue', pr: 'PullRequest' }[/ is:(issue|pr) /.exec(q ?? '')?.[1] ?? ''];
  if (!kind) {
    return searchPage([]);
  }
  const all = pages as unknown as SearchPage[];
  const index = after ? all.findIndex(({ search }) => search.pageInfo.endCursor === after) + 1 : 0;
  const { search } = all[index] ?? { search: {} };
  const nodes = (search as SearchPage['search']).nodes.filter(
    (node) => node === null || node.__typename === kind,
  );
  return { search: { ...search, nodes } };
}

/** 同 updatedPage：沒有 is:issue 或 is:pr 時回傳 0 筆。 */
function openPage(
  pages: { issues: Json[]; pulls: Json[] },
  { q }: GitHubRequest['variables'],
  next: (pages: Json[]) => Json,
): Json {
  const kind = / is:(issue|pr) /.exec(q ?? '')?.[1];
  return kind === 'pr' ? next(pages.pulls) : kind === 'issue' ? next(pages.issues) : searchPage([]);
}

/** 以假的 GitHub、Telegram 與 KV 組成執行環境，並記下所有請求。 */
export function harness(w: World, env: Partial<Env> = {}) {
  const messages: { text: string; payload: Json; url: string }[] = [];
  const requests: { body: GitHubRequest; headers: Record<string, string> }[] = [];
  const sleeps: number[] = [];
  // 等待與 KV 寫入的先後。
  const calls: string[] = [];
  const next = (pages: Json[]): Json => {
    const page = pages.length > 1 ? pages.shift() : pages[0];
    return page ?? {};
  };

  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const body = JSON.parse(init.body as string);
    if (url.startsWith('https://api.telegram.org/')) {
      const response = await w.telegram(body.text);
      if (response.ok) {
        messages.push({ text: body.text, payload: body, url });
      }
      return response;
    }
    if (url !== 'https://api.github.com/graphql') {
      throw new Error(`未預期的網址：${url}`);
    }
    requests.push({ body, headers: init.headers as Record<string, string> });
    if (w.github) {
      return w.github(body);
    }
    const name = /query (\w+)/.exec(body.query)?.[1];
    const data =
      name === 'Updated'
        ? updatedPage(w.updated, body.variables)
        : name === 'Open'
          ? openPage({ issues: w.openIssues, pulls: w.open }, body.variables, next)
          : next(w.timelines);
    return Response.json({ data }, { headers: w.githubHeaders });
  };

  const state = {
    get: async (key: string) => w.kv.get(key) ?? null,
    put: async (key: string, value: string) => {
      calls.push('put');
      w.kv.set(key, value);
    },
  } as unknown as KVNamespace;

  return {
    env: {
      STATE: state,
      GITHUB_LOGIN: LOGIN,
      GITHUB_TOKEN: 'gh-secret',
      TELEGRAM_BOT_TOKEN: 'tg-secret',
      TELEGRAM_CHAT_ID: '-100',
      TELEGRAM_THREAD_ID: '42',
      ...env,
    } satisfies Env,
    deps: {
      now: w.now,
      fetch,
      sleep: async (ms: number) => {
        calls.push(`sleep ${ms}`);
        sleeps.push(ms);
      },
    },
    messages,
    requests,
    sleeps,
    calls,
  };
}

/** 去掉 HTML 標籤，只比對看得到的文字。 */
export const visible = (html: string) => html.replace(/<[^>]+>/g, '');
