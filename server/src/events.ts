/* 活動（一般使用者）：列表、活動頁、抽獎、留言 */
import type { Ctx, SessionUser } from './context.ts';
import { liveRoles } from './auth.ts';
import { bumpStmt, logStmtIf, mapPublicLog, publicLog, publicLogStmts } from './log.ts';
import {
  type DrawRow, type EventRow, adminsStmt, canSeeEvent, drawQuota, eventStatus, guildChoices, guildTagOf, hasEventRole, hasEventRoleLive, listEventAdmins,
  mapAdmins, mapPrizes, parseRoles, prizeSummary, prizeSummaryStmt, publicEvent, serializeDraw, statusMessage,
} from './models.ts';
import { REQ_ID_RE, err, iso, random52, uuid } from './util.ts';

export const EVENT_PAGE_SIZE = 12;
export const MESSAGE_WINDOW_MIN = 30;
export const POLL_OPEN_MS = 60_000;
export const POLL_IDLE_MS = 300_000;

/* ---------------- 列表 ---------------- */

export async function listEvents(ctx: Ctx, user: SessionUser, page: unknown) {
  const evs = (await ctx.db.prepare('SELECT * FROM events WHERE space_id = ? ORDER BY start_at DESC, seq DESC').bind(ctx.space.id).all<EventRow>()).results;
  const adminRows = (
    await ctx.db
      .prepare('SELECT a.event_id, a.can_prize, a.can_access FROM event_admins a JOIN events e ON e.id = a.event_id WHERE e.space_id = ? AND a.discord_id = ?')
      .bind(ctx.space.id, user.id)
      .all<{ event_id: string; can_prize: number; can_access: number }>()
  ).results;
  const adminOf = new Map(adminRows.map((r) => [r.event_id, !!(r.can_prize || r.can_access)]));
  const owner = user.id === ctx.space.ownerId;

  const visible: { ev: EventRow; isAdmin: boolean; hasRole: boolean }[] = [];
  for (const ev of evs) {
    const hasRole = await hasEventRoleLive(ctx, user, ev);
    if (!canSeeEvent(ctx, user, ev, hasRole)) continue;
    visible.push({ ev, isAdmin: owner || !!adminOf.get(ev.id), hasRole });
  }

  const paged = page !== undefined && page !== null;
  const pageNo = paged ? Math.max(0, Math.floor(Number(page) || 0)) : 0;
  const slice = paged ? visible.slice(pageNo * EVENT_PAGE_SIZE, pageNo * EVENT_PAGE_SIZE + EVENT_PAGE_SIZE) : visible;

  const mine = (
    await ctx.db.prepare('SELECT event_id, prize_id, tier, prize_name FROM draws WHERE space_id = ? AND discord_id = ? ORDER BY time').bind(ctx.space.id, user.id).all<{ event_id: string; prize_id: string; tier: string; prize_name: string }>()
  ).results;

  const items = [];
  for (const x of slice) {
    const ev = x.ev;
    const status = eventStatus(ev, ctx.now);
    const my = mine.filter((d) => d.event_id === ev.id);
    let best = null;
    if (my.length) {
      // 抽到過的最大獎：獎品清單越前面越大；獎品已被刪掉的排最後
      const order = (await ctx.db.prepare('SELECT id FROM prizes WHERE event_id = ? ORDER BY sort, id').bind(ev.id).all<{ id: string }>()).results.map((p) => p.id);
      const rank = (d: { prize_id: string }) => (order.includes(d.prize_id) ? order.indexOf(d.prize_id) : 1e9);
      best = my.reduce((b, d) => (rank(d) < rank(b) ? d : b));
    }
    items.push({
      id: ev.id,
      no: ev.seq,
      name: ev.name,
      description: ev.description,
      coverUrl: ev.cover_url,
      startAt: iso(ev.start_at),
      endAt: iso(ev.end_at),
      status,
      canEnter: status !== 'upcoming' || x.isAdmin,
      hasRole: x.hasRole,
      isAdmin: x.isAdmin,
      admins: await listEventAdmins(ctx, ev.id),
      myDraw: best ? { tier: best.tier, prizeName: best.prize_name } : null,
      myDrawCount: my.length,
      drawsLeft: Math.max(0, drawQuota(ev, user.id) - my.length),
    });
  }
  return paged ? { items, total: visible.length, page: pageNo, pageSize: EVENT_PAGE_SIZE } : items;
}

/* ---------------- 活動頁 ---------------- */

type PublicData = {
  version: number;
  prizes: Awaited<ReturnType<typeof prizeSummary>>;
  admins: Awaited<ReturnType<typeof listEventAdmins>>;
  publicLog: Awaited<ReturnType<typeof publicLog>>;
  publicDraws: { time: string; name: string; tier: string; prizeName: string; message?: string; guild?: string }[];
};

function cacheKey(ctx: Ctx, eventId: string, version: number) {
  // 合成的 GET 網址當快取鍵；只在這個 Worker 內使用，不會真的對外請求
  return new Request(`https://${ctx.space.host}/__cache/ev/${eventId}/v${version}`);
}

/**
 * 活動頁裡「每個人都一樣」的部分，依「活動＋版本號」快取；版本號一變，大家自然拿到新的。
 * 快取沒有時一趟 batch 讀完（同一個快照），用讀到的版本號當快取鍵。
 */
async function eventPublicData(ctx: Ctx, ev: EventRow): Promise<PublicData> {
  if (ctx.cache) {
    const hit = await ctx.cache.match(cacheKey(ctx, ev.id, ev.version));
    if (hit) return (await hit.json()) as PublicData;
  }
  const [verRes, drawsRes, prizesRes, adminsRes, ...logRes] = await ctx.db.batch([
    ctx.db.prepare('SELECT version FROM events WHERE id = ? AND space_id = ?').bind(ev.id, ctx.space.id),
    ctx.db.prepare('SELECT time, name, tier, prize_name, message, guild_tag FROM draws WHERE event_id = ? ORDER BY time DESC, id DESC').bind(ev.id),
    prizeSummaryStmt(ctx, ev.id),
    adminsStmt(ctx, ev.id),
    ...publicLogStmts(ctx, ev.id, 0),
  ]);
  const version = (verRes.results[0] as { version: number } | undefined)?.version ?? ev.version;
  const publicDraws = (drawsRes.results as { time: number; name: string; tier: string; prize_name: string; message: string; guild_tag: string }[]).map((d) => {
    const pd: PublicData['publicDraws'][number] = { time: iso(d.time), name: d.name, tier: d.tier, prizeName: d.prize_name };
    if (d.message) pd.message = d.message;
    if (d.guild_tag) pd.guild = d.guild_tag;
    return pd;
  });
  const data: PublicData = {
    version,
    prizes: mapPrizes(prizesRes.results),
    admins: mapAdmins(adminsRes.results),
    publicLog: mapPublicLog(logRes, 0),
    publicDraws,
  };
  if (ctx.cache) {
    const put = ctx.cache.put(cacheKey(ctx, ev.id, version), new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=600' } }));
    if (ctx.waitUntil) ctx.waitUntil(put);
    else await put;
  }
  return data;
}

/** 活動、我的權限、我的籤：一趟讀完 */
async function loadForUser(ctx: Ctx, user: SessionUser, eventId: unknown) {
  const id = String(eventId || '');
  if (!id) throw err('NOT_FOUND', '找不到這個活動');
  const [evRes, admRes, myRes] = await ctx.db.batch([
    ctx.db.prepare('SELECT * FROM events WHERE id = ? AND space_id = ?').bind(id, ctx.space.id),
    ctx.db.prepare('SELECT can_prize, can_access FROM event_admins WHERE event_id = ? AND discord_id = ?').bind(id, user.id),
    ctx.db.prepare('SELECT * FROM draws WHERE event_id = ? AND discord_id = ? ORDER BY time DESC, id DESC').bind(id, user.id),
  ]);
  const ev = evRes.results[0] as EventRow | undefined;
  if (!ev) throw err('NOT_FOUND', '找不到這個活動');
  const a = admRes.results[0] as { can_prize: number; can_access: number } | undefined;
  const owner = user.id === ctx.space.ownerId;
  const prize = owner || !!a?.can_prize, access = owner || !!a?.can_access;
  return { ev, perms: { owner, prize, access, any: prize || access }, mine: myRes.results as DrawRow[] };
}

/** 進入活動頁的權限檢查。這裡不主動問 Discord，除非手上的身分組不符合 */
async function enterEvent(ctx: Ctx, user: SessionUser, eventId: unknown) {
  const { ev, perms, mine } = await loadForUser(ctx, user, eventId);
  const status = eventStatus(ev, ctx.now);
  const hasRole = await hasEventRoleLive(ctx, user, ev);
  if (!canSeeEvent(ctx, user, ev, hasRole)) throw err('FORBIDDEN', '你沒有參加這個活動的資格');
  // 尚未開始：管理員以外不能進入。已結束／已關閉：可唯讀查看結果與公開紀錄
  if (!perms.any && status === 'upcoming') throw err('EVENT_CLOSED', statusMessage(status));
  return { ev, perms, status, hasRole, mine };
}

export async function getEvent(ctx: Ctx, user: SessionUser, eventId: unknown, knownVersion?: unknown) {
  const { ev, perms, status, hasRole, mine } = await enterEvent(ctx, user, eventId);
  const pollMs = status === 'open' || status === 'upcoming' ? POLL_OPEN_MS : POLL_IDLE_MS;
  if (knownVersion !== undefined && knownVersion !== null && Number(knownVersion) === ev.version) {
    return { unchanged: true, version: ev.version, pollMs };
  }
  const pub = await eventPublicData(ctx, ev);
  const myDraws = mine.map(serializeDraw);
  const quota = drawQuota(ev, user.id);
  const drawsLeft = Math.max(0, quota - myDraws.length);
  return {
    version: pub.version,
    pollMs,
    event: publicEvent(ev, status),
    prizes: pub.prizes,
    admins: pub.admins,
    myDraw: myDraws[0] || null,
    myDraws,
    drawQuota: quota,
    drawsLeft,
    canDraw: status === 'open' && hasRole && drawsLeft > 0,
    hasRole,
    requiredRoles: hasRole ? [] : parseRoles(ev.allowed_roles).map((r) => r.label),
    perms: { prize: perms.prize, access: perms.access },
    publicLog: pub.publicLog,
    publicDraws: pub.publicDraws,
  };
}

export async function getPublicLogPage(ctx: Ctx, user: SessionUser, eventId: unknown, offset: unknown) {
  const { ev } = await enterEvent(ctx, user, eventId);
  return publicLog(ctx, ev.id, Math.max(0, Math.floor(Number(offset) || 0)));
}

/* ---------------- 抽獎 ---------------- */

const DRAW_BY_REQ = 'SELECT * FROM draws WHERE event_id = ? AND discord_id = ? AND req_id = ?';
const COUNT_MINE = 'SELECT COUNT(*) AS n FROM draws WHERE event_id = ? AND discord_id = ?';

function drawResult(row: DrawRow, ev: EventRow, prizeRows: unknown[], used: number) {
  const prizes = mapPrizes(prizeRows);
  const p = prizes.find((x) => x.id === row.prize_id);
  return { draw: serializeDraw(row), imageUrl: p ? p.imageUrl : '', drawsLeft: Math.max(0, drawQuota(ev, row.discord_id) - used), prizes };
}

/** 已經抽過的那一次（同一個 reqId 重送）：一趟讀完回傳需要的資料 */
async function replayResult(ctx: Ctx, row: DrawRow, ev: EventRow) {
  const [pr, cnt] = await ctx.db.batch([prizeSummaryStmt(ctx, ev.id), ctx.db.prepare(COUNT_MINE).bind(ev.id, row.discord_id)]);
  return drawResult(row, ev, pr.results, (cnt.results[0] as { n: number }).n);
}

function noDrawsLeft(ev: EventRow, discordId: string) {
  return err('ALREADY_DRAWN', drawQuota(ev, discordId) <= 1 ? '你已經抽過這個活動了' : '你的抽獎次數已經用完了');
}

/* 這個人在這個活動可抽幾次（SQL 版，與 drawQuota 相同規則；?1 = 活動、?2 = 使用者） */
const QUOTA_SQL = `MAX(0, e.draws_per_user + COALESCE(CAST(json_extract(e.extra_draws, '$."' || ?2 || '".n') AS INTEGER), 0))`;

/**
 * 抽一張。reqId：前端每按一次抽獎產生一個編號，自動重送時沿用同一個；同一個編號只會抽一次。
 * 挑選與扣庫存在同一個 SQL 敘述裡完成，整個抽獎是一個 batch（單一交易）。
 * 資料庫來回：登入 1 + 檢查 1 + 抽獎（含讀回結果）1。
 */
export async function drawEvent(ctx: Ctx, user: SessionUser, eventId: unknown, reqIdIn: unknown) {
  const reqId = String(reqIdIn || '');
  if (!REQ_ID_RE.test(reqId)) throw err('BAD_REQUEST', '請重新整理頁面後再抽');
  const id = String(eventId || '');
  if (!id) throw err('NOT_FOUND', '找不到這個活動');
  const db = ctx.db;
  const sp = ctx.space.id;

  // 檢查用的資料一趟讀完：活動、同一個 reqId 是否已抽、已抽幾次、被刪過幾次（重抽紀錄用）
  const [evRes, replayRes, usedRes, delRes] = await db.batch([
    db.prepare('SELECT * FROM events WHERE id = ? AND space_id = ?').bind(id, sp),
    db.prepare(DRAW_BY_REQ).bind(id, user.id, reqId),
    db.prepare(COUNT_MINE).bind(id, user.id),
    db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE space_id = ? AND event_id = ? AND action = 'draw.delete' AND json_extract(detail, '$.draw.discordId') = ?").bind(sp, id, user.id),
  ]);
  const ev = evRes.results[0] as EventRow | undefined;
  if (!ev) throw err('NOT_FOUND', '找不到這個活動');
  const replay = replayRes.results[0] as DrawRow | undefined;
  if (replay) return replayResult(ctx, replay, ev);

  const status = eventStatus(ev, ctx.now);
  if (status !== 'open') throw err('EVENT_CLOSED', statusMessage(status));
  if (!(await hasEventRoleLive(ctx, user, ev))) throw err('FORBIDDEN', '你沒有參加這個活動的資格');
  const used = (usedRes.results[0] as { n: number }).n;
  if (used >= drawQuota(ev, user.id)) throw noDrawsLeft(ev, user.id);

  // 身分組：10 分鐘內確認過就直接用；Discord 限流時最多沿用 20 分鐘
  const roles = await liveRoles(ctx, user, 'draw');
  if (!hasEventRole(roles, ev)) throw err('FORBIDDEN', '你目前沒有參加這個活動所需的身分組');
  const deletes = (delRes.results[0] as { n: number }).n;

  const drawId = uuid();
  const r = random52();
  const stmts = [
    // 1. 依剩餘張數加權挑一個獎品並扣 1；活動未開放／抽數用完／reqId 用過 → 0 列
    db.prepare(
      `UPDATE prizes SET remaining = remaining - 1, last_draw_id = ?3
       WHERE id = (
         SELECT id FROM (SELECT id, SUM(remaining) OVER (ORDER BY sort, id) AS cum FROM prizes WHERE event_id = ?1 AND remaining > 0)
         WHERE cum > (?4 % (SELECT SUM(remaining) FROM prizes WHERE event_id = ?1 AND remaining > 0))
         ORDER BY cum LIMIT 1
       )
       AND event_id = ?1 AND remaining > 0
       AND EXISTS (
         SELECT 1 FROM events e WHERE e.id = ?1 AND e.space_id = ?5 AND e.closed = 0 AND e.start_at <= ?6 AND ?6 < e.end_at
           AND (SELECT COUNT(*) FROM draws d WHERE d.event_id = ?1 AND d.discord_id = ?2) < ${QUOTA_SQL}
       )
       AND NOT EXISTS (SELECT 1 FROM draws WHERE event_id = ?1 AND discord_id = ?2 AND req_id = ?7)`,
    ).bind(ev.id, user.id, drawId, r, sp, ctx.now, reqId),
    // 2. 依第 1 句的標記寫入抽獎紀錄；第 1 句沒扣到就什麼都不寫
    db.prepare(
      `INSERT INTO draws (id, space_id, event_id, time, discord_id, name, prize_id, tier, prize_name, req_id, guild_tag)
       SELECT ?3, ?5, event_id, ?6, ?2, ?8, id, tier, name, ?7,
         -- 公會標示：自己選的（仍有該身分組才算），否則預設
         COALESCE((SELECT u.guild_pref FROM users u WHERE u.space_id = ?5 AND u.discord_id = ?2 AND u.guild_pref IN (SELECT value FROM json_each(?10))), ?9)
       FROM prizes WHERE event_id = ?1 AND last_draw_id = ?3`,
    ).bind(ev.id, user.id, drawId, null, sp, ctx.now, reqId, user.name, guildTagOf(ctx, roles), JSON.stringify(guildChoices(ctx, roles))),
    // 3. 紀錄（只有真的抽到才寫）
    db.prepare(
      `INSERT INTO audit_log (space_id, time, actor_id, actor_name, event_id, action, detail, public)
       SELECT ?5, ?6, ?2, ?8, ?1, 'draw', json_object(
         'drawId', d.id, 'prizeId', d.prize_id, 'tier', d.tier, 'prizeName', d.prize_name,
         'poolBefore', (SELECT SUM(remaining) FROM prizes WHERE event_id = ?1) + 1,
         'nth', (SELECT COUNT(*) FROM draws x WHERE x.event_id = ?1 AND x.discord_id = ?2),
         'quota', (SELECT ${QUOTA_SQL} FROM events e WHERE e.id = ?1)), 0
       FROM draws d WHERE d.id = ?3`,
    ).bind(ev.id, user.id, drawId, null, sp, ctx.now, null, user.name),
    // 4. 重抽：這一抽用的是「被刪掉的紀錄退回來的次數」（已抽 + 被刪 ≥ 可抽次數）
    db.prepare(
      `INSERT INTO audit_log (space_id, time, actor_id, actor_name, event_id, action, detail, public)
       SELECT ?5, ?6, ?2, ?8, ?1, 'draw.redo', json_object('name', ?8, 'tier', d.tier, 'prizeName', d.prize_name, 'times', ?9), 1
       FROM draws d WHERE d.id = ?3 AND ?9 > 0
         AND (SELECT COUNT(*) FROM draws x WHERE x.event_id = ?1 AND x.discord_id = ?2) - 1 + ?9 >= (SELECT ${QUOTA_SQL} FROM events e WHERE e.id = ?1)`,
    ).bind(ev.id, user.id, drawId, null, sp, ctx.now, null, user.name, deletes),
    // 5. 版本號 +1（只有真的抽到才加）
    db.prepare('UPDATE events SET version = version + 1 WHERE id = ?1 AND space_id = ?2 AND EXISTS (SELECT 1 FROM draws WHERE id = ?3)').bind(ev.id, sp, drawId),
    // 6～10. 同一趟讀回結果（同一個交易內，看得到上面寫入的內容）
    db.prepare('SELECT * FROM draws WHERE id = ?').bind(drawId),
    db.prepare(DRAW_BY_REQ).bind(ev.id, user.id, reqId),
    db.prepare('SELECT * FROM events WHERE id = ?').bind(ev.id),
    db.prepare(COUNT_MINE).bind(ev.id, user.id),
    prizeSummaryStmt(ctx, ev.id),
  ];
  let res: D1Result[];
  try {
    res = await db.batch(stmts);
  } catch (e) {
    // 同一個 reqId 同時送兩次、撞到 UNIQUE 整批回滾 → 回放先成功的那一次
    const dup = await db.prepare(DRAW_BY_REQ).bind(ev.id, user.id, reqId).first<DrawRow>();
    if (dup) return replayResult(ctx, dup, ev);
    throw e;
  }
  const mineNow = res[5].results[0] as DrawRow | undefined;
  const dup = res[6].results[0] as DrawRow | undefined;
  const fresh = (res[7].results[0] as EventRow | undefined) || ev;
  const usedNow = (res[8].results[0] as { n: number }).n;
  const prizeRows = res[9].results;
  if (mineNow) return drawResult(mineNow, fresh, prizeRows, usedNow);
  if (dup) return drawResult(dup, fresh, prizeRows, usedNow);

  // 沒抽到：判斷原因（用同一個 now、同一個快照）
  const st = eventStatus(fresh, ctx.now);
  if (st !== 'open') throw err('EVENT_CLOSED', statusMessage(st));
  if (usedNow >= drawQuota(fresh, user.id)) throw noDrawsLeft(fresh, user.id);
  if (mapPrizes(prizeRows).every((p) => p.remaining <= 0)) throw err('SOLD_OUT', '獎品已全部抽完');
  throw err('BUSY', '抽獎人數眾多，請再試一次', 'conflict');
}

/* ---------------- 抽完留言（特效廣播） ---------------- */

/* 排版規則與前端 lib/bcastText.ts 相同：中文、全形 5 單位，半形 3 單位，一行 40 單位，最多 3 行 */
export const BCAST_WIDE_UNITS = 5;
export const BCAST_NARROW_UNITS = 3;
export const BCAST_LINE_UNITS = 40;
export const BCAST_MSG_LINES = 3;

export function normalizeBroadcast(text: string) {
  return String(text)
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.replace(/[^\S\n]+/g, ' ').trim())
    .filter((l) => l)
    .join('\n');
}

export function wrapBroadcast(text: string) {
  const out: string[] = [];
  for (const para of normalizeBroadcast(text).split('\n')) {
    let line = '';
    let w = 0;
    for (const ch of Array.from(para)) {
      const u = ch.codePointAt(0)! > 0xff ? BCAST_WIDE_UNITS : BCAST_NARROW_UNITS;
      if (w + u > BCAST_LINE_UNITS) {
        out.push(line.replace(/\s+$/, ''));
        line = ch === ' ' ? '' : ch;
        w = ch === ' ' ? 0 : u;
      } else {
        line += ch;
        w += u;
      }
    }
    if (line) out.push(line);
  }
  return out;
}

export async function postDrawMessage(ctx: Ctx, user: SessionUser, eventId: unknown, drawId: unknown, text: unknown) {
  const msg = normalizeBroadcast(String(text == null ? '' : text).slice(0, 200));
  if (!msg) throw err('BAD_REQUEST', '請輸入留言');
  if (wrapBroadcast(msg).length > BCAST_MSG_LINES) throw err('BAD_REQUEST', '留言最多三行（一行 8 個中文字或 13 個英數字）');
  const row = await ctx.db.prepare('SELECT * FROM draws WHERE id = ? AND event_id = ? AND space_id = ?').bind(String(drawId || ''), String(eventId || ''), ctx.space.id).first<DrawRow>();
  if (!row || row.discord_id !== user.id) throw err('NOT_FOUND', '找不到這張籤');
  if (row.message) throw err('BAD_REQUEST', '這張籤已經留過言了');
  if (!(ctx.now - row.time <= MESSAGE_WINDOW_MIN * 60000)) throw err('BAD_REQUEST', '留言時間已過，只有抽完當下可以留言');
  const res = await ctx.db.batch([
    ctx.db.prepare("UPDATE draws SET message = ?, message_at = ? WHERE id = ? AND message = ''").bind(msg, ctx.now, row.id),
    logStmtIf(ctx, user, row.event_id, 'draw.message', { drawId: row.id, tier: row.tier, prizeName: row.prize_name, message: msg }, 'changes() > 0', []),
    bumpStmt(ctx, row.event_id),
  ]);
  if (!res[0].meta.changes) throw err('BAD_REQUEST', '這張籤已經留過言了');
  return { message: msg };
}
