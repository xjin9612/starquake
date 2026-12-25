import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/config';
import { parseExpiration } from '../src/github';
import { run, STATE_KEY } from '../src/run';
import { MAX_MESSAGE_LENGTH, splitMessage } from '../src/telegram';
import {
  comment,
  type GitHubRequest,
  harness,
  item,
  NOW,
  START,
  searchPage,
  timeline,
  user,
  visible,
  world,
} from './support';

const T = '2026-12-23T03:00:00Z';
const END = '2026-12-23T13:55:00.000Z';
const opened = (number: number, fields = {}) => item('Issue', number, { createdAt: T, ...fields });

const logs: string[] = [];
beforeEach(() => {
  logs.length = 0;
  for (const method of ['log', 'error'] as const) {
    vi.spyOn(console, method).mockImplementation((...args) => {
      logs.push(args.join(' '));
    });
  }
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('時間範圍', () => {
  it('從上次的結束時間查起，成功後寫入這次的結束時間', async () => {
    const w = world({ updated: [searchPage([opened(1)])] });
    const h = harness(w);
    await run(h.env, h.deps);
    const since = '2026-12-22T23:55:00Z';
    expect(h.requests.slice(0, 2).map(({ body }) => body.variables)).toMatchObject([
      { q: `user:octo-owner is:issue updated:>=${since} sort:created-desc`, since },
      { q: `user:octo-owner is:pr updated:>=${since} sort:created-desc`, since },
    ]);
    expect(w.kv.get(STATE_KEY)).toBe(END);
  });

  it('第一次執行往前查 24 小時', async () => {
    const h = harness(world({ kv: new Map() }));
    await run(h.env, h.deps);
    expect(h.requests[0]?.body.variables.since).toBe('2026-12-22T14:00:00Z');
  });

  it.each([
    ['查詢失敗', { github: () => new Response('', { status: 401 }) }, {}, 'HTTP 401'],
    ['設定無效', {}, { GITHUB_LOGIN: '' }, 'GITHUB_LOGIN'],
  ])('第一次執行因%s而失敗時，下一次從同一個起點查起', async (_name, fields, env, reason) => {
    const w = world({ kv: new Map(), ...fields });
    const first = harness(w, env);
    await expect(run(first.env, first.deps)).rejects.toThrow(reason);

    delete w.github;
    w.now = NOW + 10 * 3600_000;
    const second = harness(w);
    await run(second.env, second.deps);
    expect(second.requests[0]?.body.variables.since).toBe('2026-12-22T14:00:00Z');
  });

  it('第一次執行的兩次 KV 寫入之間隔 1 秒', async () => {
    const h = harness(world({ kv: new Map() }));
    await run(h.env, h.deps);
    expect(h.calls).toEqual(['put', 'sleep 1000', 'put']);
  });

  it('距離上次不到 5 分鐘時不查詢，也不倒退時間', async () => {
    const w = world({ kv: new Map([[STATE_KEY, '2026-12-23T13:56:00.000Z']]) });
    const h = harness(w);
    await run(h.env, h.deps);
    expect(h.requests).toEqual([]);
    expect(w.kv.get(STATE_KEY)).toBe('2026-12-23T13:56:00.000Z');
  });

  it('KV 的值無效時失敗，不猜起點', async () => {
    const w = world({ kv: new Map([[STATE_KEY, 'broken']]) });
    const h = harness(w);
    await expect(run(h.env, h.deps)).rejects.toThrow('讀取 KV');
    expect(w.kv.get(STATE_KEY)).toBe('broken');
  });
});

describe('KV 失敗', () => {
  const down = async () => {
    throw new Error('kv down');
  };
  const broken = (env: Env, state: Partial<KVNamespace>): Env => ({
    ...env,
    STATE: { ...env.STATE, ...state } as KVNamespace,
  });

  it('發送之後寫不進去時，起點不變並說明會重發', async () => {
    const w = world({ updated: [searchPage([opened(1)])] });
    const h = harness(w);
    await expect(run(broken(h.env, { put: down }), h.deps)).rejects.toThrow('寫入 KV');
    expect(h.messages[1]?.text).toBe('⚠️ starquake 執行失敗：寫入 KV（下次會重發這次的內容）');
    expect(w.kv.get(STATE_KEY)).toBe(START);
  });

  it('讀不到時不當成第一次執行，也不查詢', async () => {
    const w = world();
    const h = harness(w);
    const get = down as unknown as KVNamespace['get'];
    await expect(run(broken(h.env, { get }), h.deps)).rejects.toThrow('讀取 KV（連線失敗）');
    expect([h.requests, h.calls, w.kv.get(STATE_KEY)]).toEqual([[], [], START]);
  });

  it('第一次執行寫不進起點時不查詢', async () => {
    const h = harness(world({ kv: new Map() }));
    await expect(run(broken(h.env, { put: down }), h.deps)).rejects.toThrow('無法記下起點');
    expect(h.requests).toEqual([]);
  });
});

describe('沒有新動態', () => {
  it('不發送，但時間照常前進', async () => {
    const w = world();
    const h = harness(w);
    await run(h.env, h.deps);
    expect(h.messages).toEqual([]);
    expect(w.kv.get(STATE_KEY)).toBe(END);
  });

  // 2026-12-28 是星期一；台灣時間 08:00 是 UTC 00:00。
  it.each([
    ['星期一第一次', '2026-12-28T00:00:00Z', '2026-12-27T13:55:00Z', 1],
    ['星期一第二次', '2026-12-28T14:00:00Z', '2026-12-27T23:55:00Z', 0],
    ['星期一第一次失敗後的第二次', '2026-12-28T14:00:00Z', '2026-12-27T13:55:00Z', 1],
    ['星期日', '2026-12-27T14:00:00Z', '2026-12-26T23:55:00Z', 0],
    ['星期二第一次', '2026-12-29T00:00:00Z', '2026-12-28T13:55:00Z', 0],
  ])('%s', async (_name, now, start, count) => {
    const h = harness(world({ now: Date.parse(now), kv: new Map([[STATE_KEY, start]]) }));
    await run(h.env, h.deps);
    expect(h.messages).toHaveLength(count);
    if (count) {
      expect(visible(h.messages[0]?.text ?? '')).toContain('沒有新動態');
    }
  });
});

describe('分頁', () => {
  it('讀完每一頁，重複出現的項目只列一次', async () => {
    const h = harness(
      world({ updated: [searchPage([opened(1), opened(2)], 'c1'), searchPage([opened(2), null])] }),
    );
    await run(h.env, h.deps);
    expect(h.requests[1]?.body.variables.after).toBe('c1');
    expect(h.messages[0]?.text.match(/• issue/g)).toHaveLength(2);
  });

  it('單一項目的事件超過一頁時讀完', async () => {
    const h = harness(
      world({
        updated: [
          searchPage([
            item('Issue', 1, { timelineItems: timeline([comment(T, user('a'))], 'c1') }),
          ]),
        ],
        timelines: [{ node: { timelineItems: timeline([comment(T, user('b')), null]) } }],
      }),
    );
    await run(h.env, h.deps);
    expect(h.requests[2]?.body.variables).toEqual({
      id: 'octo-owner/alpha#1',
      since: '2026-12-22T23:55:00Z',
      after: 'c1',
    });
    expect(h.messages[0]?.text).toContain('新留言 2 則');
  });

  it('分頁期間有項目更新時，其他項目不會漏掉', async () => {
    // 游標是位移，每一頁都從當下的結果取，和 GitHub 相同。
    const rows = Array.from({ length: 150 }, (_, i) => ({
      created: i,
      updated: i,
      node: opened(i + 1),
    }));
    const github = ({ query, variables: { q, after } }: GitHubRequest) => {
      if (!query.includes('query Updated') || !q?.includes(' is:issue ')) {
        return Response.json({ data: searchPage([]) });
      }
      const [, key, order] = / sort:(created|updated)-(asc|desc)$/.exec(q) ?? [];
      const by = key as 'created' | 'updated';
      const sorted = rows.toSorted((a, b) => (order === 'asc' ? a[by] - b[by] : b[by] - a[by]));
      const from = Number(after ?? 0);
      const nodes = sorted.slice(from, from + 100).map(({ node }) => node);
      for (const row of rows.slice(40, 60)) {
        row.updated = 1000;
      }
      return Response.json({ data: searchPage(nodes, from === 0 ? '100' : null) });
    };
    const h = harness(world({ github }));
    await run(h.env, h.deps);
    const listed = h.messages.flatMap(({ text }) => visible(text).match(/#\d+/g) ?? []);
    expect(new Set(listed).size).toBe(150);
  });

  const overLimit = (nodes: Record<string, unknown>[]) => {
    const page = searchPage(nodes);
    (page.search as { issueCount: number }).issueCount = 1001;
    return page;
  };

  it('更新過的項目超過搜尋上限時，註明沒列出的不會補發', async () => {
    const w = world({ updated: [overLimit([])] });
    const h = harness(w);
    await run(h.env, h.deps);
    expect(visible(h.messages[0]?.text ?? '')).toContain('沒有新動態');
    expect(h.messages[0]?.text).toContain('這次的內容不完整，沒列出的不會補發');
    expect(w.kv.get(STATE_KEY)).toBe(END);
  });

  it('只有開啟中的 PR 超過搜尋上限時，只註明不完整', async () => {
    const h = harness(world({ updated: [searchPage([opened(1)])], open: [overLimit([])] }));
    await run(h.env, h.deps);
    expect(h.messages[0]?.text).toMatch(/這次的內容不完整$/);
  });
});

describe('GraphQL 查詢', () => {
  it('issue 的 timeline 不含 PR 專用的型別，GitHub 會拒絕整個查詢', async () => {
    const page = timeline([], 'c1');
    const h = harness(
      world({
        updated: [searchPage([item('Issue', 1, { timelineItems: page })])],
        timelines: [{ node: { timelineItems: timeline([]) } }],
      }),
    );
    await run(h.env, h.deps);
    const [updated, , more] = h.requests.map(({ body }) => body.query);
    for (const query of [updated, more]) {
      const [issue, pull] =
        (query ?? '').split('... on Issue {')[1]?.split('... on PullRequest {') ?? [];
      expect(issue).toContain('... on ClosedEvent');
      expect(issue).not.toMatch(/PullRequestReview|MergedEvent|ReadyForReviewEvent/);
      expect(issue).not.toMatch(/PULL_REQUEST_REVIEW|MERGED_EVENT|READY_FOR_REVIEW_EVENT/);
      expect(pull).toMatch(/PullRequestReview[\s\S]*MergedEvent[\s\S]*ReadyForReviewEvent/);
    }
  });
});

describe('Telegram', () => {
  it('發到設定的主題，關閉連結預覽', async () => {
    const h = harness(world({ updated: [searchPage([opened(1)])] }));
    await run(h.env, h.deps);
    expect(h.messages[0]?.payload).toMatchObject({
      chat_id: '-100',
      message_thread_id: 42,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
    });
  });

  it('沒設定主題時不帶 message_thread_id', async () => {
    const h = harness(world({ updated: [searchPage([opened(1)])] }), { TELEGRAM_THREAD_ID: ' ' });
    await run(h.env, h.deps);
    expect(h.messages[0]?.payload).not.toHaveProperty('message_thread_id');
  });

  it('長訊息分段，每段不超過上限，內容不缺行', async () => {
    const title = '<&">'.repeat(64);
    const items = Array.from({ length: 30 }, (_, i) => opened(i + 1, { title }));
    const h = harness(world({ updated: [searchPage(items)] }));
    await run(h.env, h.deps);
    expect(h.messages.length).toBeGreaterThan(1);
    for (const { text } of h.messages) {
      expect(text.length).toBeLessThanOrEqual(MAX_MESSAGE_LENGTH);
      expect(text.match(/<a /g)?.length).toBe(text.match(/<\/a>/g)?.length);
    }
    expect(
      h.messages
        .map(({ text }) => text)
        .join('\n')
        .match(/• issue/g),
    ).toHaveLength(30);
  });

  it('splitMessage 在行與行之間切開', () => {
    expect(splitMessage('aaa\nbbb\nccc', 7)).toEqual(['aaa\nbbb', 'ccc']);
  });

  it('429 照 retry_after 等待後重試', async () => {
    let calls = 0;
    const h = harness(
      world({
        updated: [searchPage([opened(1)])],
        telegram: () =>
          ++calls === 1
            ? Response.json({ parameters: { retry_after: 7 } }, { status: 429 })
            : Response.json({ ok: true }),
      }),
    );
    await run(h.env, h.deps);
    expect(h.sleeps).toEqual([7000]);
    expect(h.messages).toHaveLength(1);
  });
});

describe('失敗', () => {
  it('發送失敗時不更新時間，下一次補發同一段期間', async () => {
    const w = world({
      updated: [searchPage([opened(1)])],
      telegram: () => new Response('', { status: 400 }),
    });
    const first = harness(w);
    await expect(run(first.env, first.deps)).rejects.toThrow('HTTP 400');
    expect(w.kv.get(STATE_KEY)).toBe(START);

    w.telegram = () => Response.json({ ok: true });
    w.now = NOW + 10 * 3600_000;
    const second = harness(w);
    await run(second.env, second.deps);
    expect(second.requests[0]?.body.variables.since).toBe('2026-12-22T23:55:00Z');
    expect(second.messages[0]?.text).toContain('#1 ');
  });

  it.each([
    ['token 失效', () => new Response('', { status: 401 }), '查詢 GitHub（HTTP 401）'],
    [
      '部分 repo 查詢失敗',
      () =>
        Response.json({
          data: searchPage([opened(1)]),
          errors: [{ type: 'FORBIDDEN', message: 'octo-owner/private-repo' }],
        }),
      '查詢 GitHub（GraphQL FORBIDDEN）',
    ],
    ['回應不是 JSON', () => new Response('<html>'), '查詢 GitHub（回應不是 JSON）'],
    ['連線失敗', () => Promise.reject(new Error('gh-secret')), '查詢 GitHub（連線失敗）'],
  ])('%s：發失敗通知，不更新時間', async (_name, github, reason) => {
    const w = world({ github });
    const h = harness(w);
    await expect(run(h.env, h.deps)).rejects.toThrow(reason);
    expect(h.messages.map(({ text }) => text)).toEqual([`⚠️ starquake 執行失敗：${reason}`]);
    expect(w.kv.get(STATE_KEY)).toBe(START);
  });

  it('5xx 重試兩次後才放棄', async () => {
    const h = harness(world({ github: () => new Response('', { status: 502 }) }));
    await expect(run(h.env, h.deps)).rejects.toThrow('HTTP 502');
    expect(h.requests).toHaveLength(3);
    expect(h.sleeps).toEqual([1000, 2000]);
  });

  it.each([
    [{ GITHUB_LOGIN: 'a b' }, 'GITHUB_LOGIN'],
    [{ GITHUB_LOGIN: '' }, 'GITHUB_LOGIN'],
    [{ TELEGRAM_THREAD_ID: '4x' }, 'TELEGRAM_THREAD_ID'],
  ])('設定無效時不查詢：%o', async (env, name) => {
    const h = harness(world(), env);
    await expect(run(h.env, h.deps)).rejects.toThrow(name);
    expect(h.requests).toEqual([]);
  });

  const limited = (status: number, seconds: string) =>
    new Response('', { status, headers: { 'retry-after': seconds } });

  it('GitHub 429 照 retry-after 等待後重試', async () => {
    let calls = 0;
    const github = () =>
      ++calls === 1 ? limited(429, '60') : Response.json({ data: searchPage([]) });
    const h = harness(world({ github }));
    await run(h.env, h.deps);
    expect(h.sleeps).toEqual([60_000]);
  });

  it.each([
    [429, '61'],
    [403, '30'],
  ])('HTTP %i、retry-after %s 秒時不等待，直接失敗', async (status, seconds) => {
    const w = world({ github: () => limited(status, seconds) });
    const h = harness(w);
    await expect(run(h.env, h.deps)).rejects.toThrow(`HTTP ${status}`);
    expect([h.sleeps, h.requests.length, w.kv.get(STATE_KEY)]).toEqual([[], 1, START]);
  });

  it('每個請求都有逾時', async () => {
    const h = harness(world({ updated: [searchPage([opened(1)])] }));
    const signals: unknown[] = [];
    const fetch = (url: string, init: RequestInit) => {
      signals.push(init.signal);
      return h.deps.fetch(url, init);
    };
    await run(h.env, { ...h.deps, fetch });
    expect(signals).toHaveLength(4);
    expect(signals.every((signal) => signal instanceof AbortSignal)).toBe(true);
  });

  it('失敗原因裡的 HTML 符號跳脫', async () => {
    const github = () => Response.json({ errors: [{ type: '<b>' }] });
    const h = harness(world({ github }));
    await expect(run(h.env, h.deps)).rejects.toThrow('GraphQL <b>');
    expect(h.messages[0]?.text).toContain('GraphQL &lt;b&gt;');
  });

  it('未預期的錯誤不把原始訊息寫進通知與 log', async () => {
    const h = harness(world({ github: () => Response.json({ data: { search: null } }) }));
    await expect(run(h.env, h.deps)).rejects.toThrow(TypeError);
    expect(h.messages.map(({ text }) => text)).toEqual(['⚠️ starquake 執行失敗：未預期的錯誤']);
    expect(logs).toEqual(['執行失敗：未預期的錯誤']);
  });

  it('log 不含 token、標題與 repo 名稱', async () => {
    const h = harness(world({ updated: [searchPage([opened(1)])] }));
    await run(h.env, h.deps);
    const failing = harness(
      world({
        updated: [searchPage([opened(1)])],
        telegram: () => Promise.reject(new Error('https://api.telegram.org/bottg-secret')),
      }),
    );
    await expect(run(failing.env, failing.deps)).rejects.toThrow('連線失敗');
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.join('\n')).not.toMatch(/secret|標題|alpha/);
  });
});

describe('GitHub token 到期提醒', () => {
  const remind = async (expiresAt: string) => {
    const h = harness(
      world({
        updated: [searchPage([opened(1)])],
        githubHeaders: { 'github-authentication-token-expiration': expiresAt },
      }),
    );
    await run(h.env, h.deps);
    return h.messages[0]?.text ?? '';
  };

  it('剩 14 天以內時提醒', async () => {
    expect(await remind('2027-01-06 14:00:00 UTC')).toContain('剩 14 天到期');
  });

  it('還有 15 天時不提醒', async () => {
    expect(await remind('2027-01-07 14:00:00 UTC')).not.toContain('到期');
  });

  it.each([
    ['2027-01-02 03:04:05 UTC', '2027-01-02T03:04:05.000Z'],
    ['2027-01-02 03:04:05 +0800', '2027-01-01T19:04:05.000Z'],
    ['2027-01-02 03:04:05 -0700', '2027-01-02T10:04:05.000Z'],
  ])('解析 %s', (text, expected) => {
    expect(new Date(parseExpiration(text) ?? 0).toISOString()).toBe(expected);
  });

  it.each([null, '', 'never'])('沒有期限或格式不明：%o', (text) => {
    expect(parseExpiration(text)).toBeUndefined();
  });
});
