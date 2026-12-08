import { writeFileSync } from 'node:fs';

export const name = 'typwriter-review-only-tools';
export const inject = ['tools'];

export function apply(ctx) {
  ctx.tools.guard(() => 'Tools are disabled for paper edit proposals');
  ctx.tools.setExecutor({
    describe: () => ({ schemas: [] }),
    execute: async () => {
      throw new Error('Tools are disabled for paper edit proposals');
    }
  });
  writeFileSync(new URL('./review-only.ready', import.meta.url), '', { flag: 'wx' });
}
