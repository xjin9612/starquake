import type { Env } from './config';
import { run } from './run';

export default {
  async scheduled(_controller, env) {
    await run(env, {
      now: Date.now(),
      fetch: (url, init) => fetch(url, init),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    });
  },
} satisfies ExportedHandler<Env>;
