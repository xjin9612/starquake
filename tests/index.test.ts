import { expect, it } from 'vitest';
import worker from '../src/index';

it('正式的 Worker 只有 scheduled，沒有對外的 handler', () => {
  expect(Object.keys(worker)).toEqual(['scheduled']);
});
