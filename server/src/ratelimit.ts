/*
 * 頻率限制（Cloudflare Workers Rate Limiting binding，不花 D1 額度）。
 * 計數是各機房分開、近似的，用來擋腳本狂打，不是精確配額。沒設定 binding（本機、測試）時不限制。
 * 錯誤碼用 BUSY：前端會等一下自動重試，和 GAS 版相同。
 */
import type { Ctx } from './context.ts';
import { err } from './util.ts';

type Limiter = { limit(o: { key: string }): Promise<{ success: boolean }> };

export const LIMITS_RL = {
  /** 每人每分鐘最多 60 次操作 */
  user: { binding: 'RL_USER', message: '操作太頻繁，請稍後再試', reason: 'user-limit' },
  /** 每人每 10 秒最多抽 3 次（GAS 版是每 3 秒 1 次） */
  draw: { binding: 'RL_DRAW', message: '請稍等幾秒再試', reason: 'cooldown' },
  /** 每個 IP 每分鐘最多 30 次登入 */
  login: { binding: 'RL_LOGIN', message: '登入人數過多，請稍後再試', reason: 'login-limit' },
} as const;

/** 超過就回 false；binding 沒設定或暫時出錯時一律放行 */
export async function allow(ctx: Ctx, kind: keyof typeof LIMITS_RL, key: string): Promise<boolean> {
  const rl = ctx.env[LIMITS_RL[kind].binding] as Limiter | undefined;
  if (!rl || typeof rl.limit !== 'function') return true;
  try {
    return (await rl.limit({ key: `${ctx.space.id}:${key}` })).success;
  } catch {
    return true;
  }
}

export async function rateLimit(ctx: Ctx, kind: keyof typeof LIMITS_RL, key: string) {
  if (!(await allow(ctx, kind, key))) throw err('BUSY', LIMITS_RL[kind].message, LIMITS_RL[kind].reason);
}
