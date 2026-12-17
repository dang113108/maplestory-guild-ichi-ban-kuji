/* 操作紀錄（只新增）與活動版本號 */
import type { Ctx } from './context.ts';
import { clip, iso } from './util.ts';

/** 公開給所有參加者看的「公平性相關」變更 */
export const PUBLIC_LOG_ACTIONS = [
  'event.update', 'event.close', 'event.reopen', 'event.openNow', 'event.setRoles', 'event.setDrawsPerUser', 'draws.grant', 'draws.bonus', 'draws.bonusRevoke', 'draws.bonusHide', 'draws.bonusLive',
  'prize.create', 'prize.update', 'prize.delete', 'prize.reorder', 'draw.delete', 'draw.redo', 'draws.reset', 'draws.reset.item',
  // 擁有者開／結束臨時管理員：一定公開，大家都看得到
  'eventAdmin.temp', 'eventAdmin.tempEnd',
  // 結束測試、保留測試抽的籤（變成正式的）：一定公開
  'event.testKeep',
];

export interface Actor {
  id: string;
  name: string;
}

/** 回傳一個寫 log 的敘述，放進同一個 batch（和資料變更一起成功或一起失敗） */
export function logStmt(ctx: Ctx, actor: Actor, eventId: string, action: string, detail: unknown): D1PreparedStatement {
  return ctx.db
    .prepare('INSERT INTO audit_log (space_id, time, actor_id, actor_name, event_id, action, detail, public) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(ctx.space.id, ctx.now, actor.id, actor.name, eventId || '', action, clip(JSON.stringify(detail ?? {}), 45000), PUBLIC_LOG_ACTIONS.includes(action) ? 1 : 0);
}

/** 只有 cond（SQL 條件）成立時才寫 log；用在「前一句可能 0 列」的 batch，避免留下沒發生的紀錄 */
export function logStmtIf(ctx: Ctx, actor: Actor, eventId: string, action: string, detail: unknown, cond: string, params: unknown[]): D1PreparedStatement {
  return ctx.db
    .prepare(`INSERT INTO audit_log (space_id, time, actor_id, actor_name, event_id, action, detail, public) SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE ${cond}`)
    .bind(ctx.space.id, ctx.now, actor.id, actor.name, eventId || '', action, clip(JSON.stringify(detail ?? {}), 45000), PUBLIC_LOG_ACTIONS.includes(action) ? 1 : 0, ...params);
}

/** 活動有變動：版本號 +1（前端自動更新、公開資料快取都靠它） */
export function bumpStmt(ctx: Ctx, eventId: string): D1PreparedStatement {
  return ctx.db.prepare('UPDATE events SET version = version + 1 WHERE id = ? AND space_id = ?').bind(eventId, ctx.space.id);
}

export const LOG_PAGE_SIZE = 100;

export interface LogItem {
  time: string;
  actorId: string;
  actorName: string;
  eventId: string;
  action: string;
  detail: string;
}

type LogRow = { time: number; actor_id: string; actor_name: string; event_id: string; action: string; detail: string };

/** 由新到舊分頁的兩個查詢（總數、這一頁）。where 只能是程式內寫死的條件（參數另外帶） */
export function logStmts(ctx: Ctx, where: string, params: unknown[], offset: number): D1PreparedStatement[] {
  return [
    ctx.db.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE space_id = ? AND ${where}`).bind(ctx.space.id, ...params),
    ctx.db
      .prepare(`SELECT time, actor_id, actor_name, event_id, action, detail FROM audit_log WHERE space_id = ? AND ${where} ORDER BY id DESC LIMIT ? OFFSET ?`)
      .bind(ctx.space.id, ...params, LOG_PAGE_SIZE, offset),
  ];
}

export function mapLogs(res: D1Result[], offset: number) {
  const total = (res[0].results[0] as { n: number } | undefined)?.n || 0;
  const items: LogItem[] = (res[1].results as LogRow[]).map((l) => ({ time: iso(l.time), actorId: l.actor_id, actorName: l.actor_name, eventId: l.event_id, action: l.action, detail: l.detail }));
  return { items, total, offset, pageSize: LOG_PAGE_SIZE };
}

export async function readLogs(ctx: Ctx, where: string, params: unknown[], offset: number) {
  return mapLogs(await ctx.db.batch(logStmts(ctx, where, params, offset)), offset);
}

/**
 * 公開前移除 detail 裡的 ID 類欄位，以及圖片網址、抽到哪一款
 * （不公開的獎品抽到前不能看到款式，例如還沒開就被刪掉的籤；公開紀錄只顯示文字和每款數量，用不到這些）
 */
export function sanitizePublicDetail(json: string): string {
  let d: unknown;
  try {
    d = JSON.parse(json || '{}');
  } catch {
    return '{}';
  }
  const strip = (o: unknown, inVariants = false): unknown => {
    if (Array.isArray(o)) return o.map((x) => strip(x, inVariants));
    if (o && typeof o === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(o)) {
        if (/^(discordId|actorId|target|drawId|prizeId|jti|eventId|id)$/.test(k)) continue;
        if (/^(imageUrl|imageUrls|teaserUrl|variantId|variantIds|variantNames)$/.test(k)) continue;
        // 領獎狀態只給管理員看（刪除已領的籤時，公開紀錄不帶出來）
        if (/^(claim|claimAt|claimBy)$/.test(k)) continue;
        if (inVariants && k === 'name') continue;
        out[k] = strip(v, k === 'variants');
      }
      return out;
    }
    return o;
  };
  return JSON.stringify(strip(d));
}

export const publicLogStmts = (ctx: Ctx, eventId: string, offset: number) => logStmts(ctx, 'event_id = ? AND public = 1', [eventId], offset);

export function mapPublicLog(res: D1Result[], offset: number) {
  const page = mapLogs(res, offset);
  return { ...page, items: page.items.map((l) => ({ time: l.time, actorName: l.actorName, action: l.action, detail: sanitizePublicDetail(l.detail) })) };
}

export async function publicLog(ctx: Ctx, eventId: string, offset: number) {
  return mapPublicLog(await ctx.db.batch(publicLogStmts(ctx, eventId, offset)), offset);
}

/* 「忙碌」統計 */
export function busyHour(ms: number): string {
  const d = new Date(ms + 8 * 3600 * 1000); // 台北時間
  return d.toISOString().slice(0, 13).replace(/[-T]/g, '');
}

export async function noteBusy(ctx: Ctx, reason: string) {
  try {
    await ctx.db
      .prepare('INSERT INTO busy_stats (space_id, hour, reason, n) VALUES (?, ?, ?, 1) ON CONFLICT (space_id, hour, reason) DO UPDATE SET n = n + 1')
      .bind(ctx.space.id, busyHour(ctx.now), reason)
      .run();
  } catch {
    /* 統計失敗不影響主流程 */
  }
}

export async function busyStats(ctx: Ctx, hours: number) {
  const from = busyHour(ctx.now - (hours - 1) * 3600 * 1000);
  const rows = await ctx.db.prepare('SELECT hour, reason, n FROM busy_stats WHERE space_id = ? AND hour >= ? ORDER BY hour DESC').bind(ctx.space.id, from).all<{ hour: string; reason: string; n: number }>();
  const byHour = new Map<string, Record<string, number>>();
  for (const r of rows.results) {
    const o = byHour.get(r.hour) || {};
    o[r.reason] = r.n;
    byHour.set(r.hour, o);
  }
  return [...byHour.entries()].map(([h, counts]) => ({ hour: `${h.slice(4, 6)}/${h.slice(6, 8)} ${h.slice(8, 10)}:00`, counts }));
}
