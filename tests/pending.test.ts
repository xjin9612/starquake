import { describe, expect, it, vi } from 'vitest';
import { run, STATE_KEY } from '../src/run';
import { bot, harness, item, searchPage, user, visible, type World, world } from './support';

/** 台灣時間 2026-12-23（三）08:00，上次彙整是前一天晚上。 */
const MORNING = {
  now: Date.parse('2026-12-23T00:00:00Z'),
  start: '2026-12-22T13:55:00.000Z',
};
const EVENING = { now: Date.parse('2026-12-23T14:00:00Z'), start: '2026-12-22T23:55:00.000Z' };

type Json = Record<string, unknown>;

const issue = (number: number, createdAt: string, fields: Json = {}) =>
  item('Issue', number, { createdAt, ...fields });
const pull = (number: number, createdAt: string, fields: Json = {}) =>
  item('PullRequest', number, { createdAt, ...fields });

function start({ now, start }: typeof MORNING, fields: Partial<World>) {
  return harness(world({ now, kv: new Map([[STATE_KEY, start]]), ...fields }));
}

async function linesFor(fields: Partial<World>, at = MORNING): Promise<string[]> {
  const h = start(at, fields);
  await run(h.env, h.deps);
  return h.messages.flatMap(({ text }) => visible(text).split('\n')).filter(Boolean);
}

describe('未處理的項目', () => {
  it('每天第一次彙整時由新到舊列出，沒有新動態也發送', async () => {
    const lines = await linesFor({
      openIssues: [searchPage([issue(12, '2026-12-21T00:00:00Z')])],
      open: [
        searchPage([
          pull(15, '2026-12-18T00:00:01Z', { repo: 'octo-owner/beta', author: user('bob') }),
          pull(16, '2026-12-22T00:00:01Z'),
          pull(17, '2026-12-22T00:00:00Z'),
        ]),
      ],
    });
    expect(lines).toEqual([
      'Issue 與 PR 彙整　12/23 08:00',
      '沒有新動態',
      '未處理（4）',
      '• alpha PR：#16 標題 16（alice，不到 1 天）',
      '• alpha PR：#17 標題 17（alice，1 天）',
      '• alpha issue：#12 標題 12（alice，2 天）',
      '• beta PR：#15 標題 15（bob，4 天）',
    ]);
  });

  it('列在新動態的後面', async () => {
    const created = issue(1, '2026-12-22T20:00:00Z');
    const lines = await linesFor({
      updated: [searchPage([created])],
      openIssues: [searchPage([created])],
    });
    expect(lines.slice(1)).toEqual([
      'octo-owner/alpha',
      '• issue 開啟：#1 標題 1（alice）',
      '未處理（1）',
      '• alpha issue：#1 標題 1（alice，不到 1 天）',
    ]);
  });

  it('同一天的第二次不列，也不查詢 issue', async () => {
    const h = start(EVENING, {
      openIssues: [searchPage([issue(12, '2026-12-01T00:00:00Z')])],
      open: [searchPage([pull(15, '2026-12-01T00:00:00Z')])],
    });
    await run(h.env, h.deps);
    expect(h.messages).toEqual([]);
    const queries = h.requests.map(({ body }) => body.variables.q);
    expect(queries.filter((q) => q?.includes(' is:issue is:open '))).toEqual([]);
  });

  it('早上那次失敗時，由當天的下一次列出', async () => {
    const at = { ...EVENING, start: MORNING.start };
    const open = [searchPage([pull(15, '2026-12-01T00:00:00Z')])];
    expect(await linesFor({ open }, at)).toContain('未處理（1）');
  });

  it('只查別人開的，不含封存的 repo', async () => {
    const h = start(MORNING, {});
    await run(h.env, h.deps);
    const queries = h.requests.map(({ body }) => body.variables.q);
    for (const kind of ['issue', 'pr']) {
      expect(queries).toContain(
        `user:octo-owner is:${kind} is:open archived:false -author:octo-owner sort:created-desc`,
      );
    }
    expect(h.messages).toEqual([]);
  });

  it('bot 開的依 repo、帳號與種類併成一行，算進總數', async () => {
    const at = '2026-12-01T00:00:00Z';
    const by = (login: string, repo = 'octo-owner/alpha') => ({ author: bot(login), repo });
    const lines = await linesFor({
      openIssues: [searchPage([issue(1, at, by('renovate'))])],
      open: [
        searchPage([
          pull(2, at, by('dependabot', 'octo-owner/beta')),
          pull(3, at, by('renovate')),
          pull(4, at, by('renovate')),
          pull(5, at),
          pull(6, at, by('dependabot')),
        ]),
      ],
    });
    expect(lines.slice(2)).toEqual([
      '未處理（6）',
      '• alpha PR：#5 標題 5（alice，22 天）',
      '• alpha：renovate 1 個 issue',
      '• alpha：renovate 2 個 PR',
      '• alpha：dependabot 1 個 PR',
      '• beta：dependabot 1 個 PR',
    ]);
  });

  it('真人開的最多列 20 個，沒列出的是較早的；bot 的全部列出', async () => {
    const old = Array.from({ length: 20 }, (_, i) => pull(i + 1, '2026-12-01T00:00:00Z'));
    const newest = issue(99, '2026-12-22T01:00:00Z');
    const bots = [21, 22].map((n) =>
      pull(n, '2026-12-01T00:00:00Z', { author: bot('dependabot') }),
    );
    const full = await linesFor({ open: [searchPage(old)] });
    expect([full[2], full.length]).toEqual(['未處理（20）', 23]);
    const more = await linesFor({
      openIssues: [searchPage([newest])],
      open: [searchPage([...old, ...bots])],
    });
    expect([...more.slice(2, 4), ...more.slice(-2)]).toEqual([
      '未處理（23）',
      '• alpha issue：#99 標題 99（alice，不到 1 天）',
      '…另外 1 個較早的沒有列出',
      '• alpha：dependabot 2 個 PR',
    ]);
    expect(more).toHaveLength(25);
  });

  it('超過一頁時讀完', async () => {
    const at = '2026-12-01T00:00:00Z';
    const open = [searchPage([pull(1, at)], 'c1'), searchPage([pull(2, at)])];
    expect(await linesFor({ open })).toContain('未處理（2）');
  });

  it('log 不含標題、帳號與 repo 名稱', async () => {
    const logs: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((...args) => {
      logs.push(args.join(' '));
    });
    const at = '2026-12-01T00:00:00Z';
    await linesFor({ open: [searchPage([pull(1, at), pull(2, at, { author: bot('renovate') })])] });
    log.mockRestore();
    expect(logs).toEqual(['已發送，0 個 repo 有新動態，附上未處理的項目']);
  });

  it('標題、帳號與網址的 HTML 符號跳脫', async () => {
    const h = start(MORNING, {
      openIssues: [
        searchPage([
          issue(7, '2026-12-01T00:00:00Z', {
            title: '<b>&',
            url: 'https://github.com/a?b="1"',
            author: user('<i>'),
          }),
        ]),
      ],
      open: [searchPage([pull(8, '2026-12-01T00:00:00Z', { author: bot('<b>') })])],
    });
    await run(h.env, h.deps);
    expect(h.messages[0]?.text.split('\n').slice(-2)).toEqual([
      '• alpha issue：<a href="https://github.com/a?b=&quot;1&quot;">#7 &lt;b&gt;&amp;</a>（&lt;i&gt;，22 天）',
      '• <a href="https://github.com/octo-owner/alpha">alpha</a>：&lt;b&gt; 1 個 PR',
    ]);
  });

  it('還沒關閉的 issue 超過搜尋上限時註明不完整', async () => {
    const page = searchPage([issue(1, '2026-12-01T00:00:00Z')]);
    (page.search as { issueCount: number }).issueCount = 1001;
    expect((await linesFor({ openIssues: [page] })).at(-1)).toMatch(/這次的內容不完整$/);
  });
});
