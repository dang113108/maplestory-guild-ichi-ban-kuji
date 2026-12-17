/* 活動管理、擁有者設定、登入憑證管理、圖片上傳票 */
import type { Ctx, SessionUser } from './context.ts';
import {
  ACTIVE_ADMIN, canCreateEvents, canManageSessions, createAccess, hasCreateGrant, isOwner, liveRoles, requireCreator, requireFullCreator, requireOwner,
} from './auth.ts';
import { secretPrint, signUploadTicket } from './crypto.ts';
import { UNCHANGED, activateBonus } from './events.ts';
import { GIFT_DEFAULT_LINES, GIFT_MAX_LINES, cleanGiftLine, giftLineError, parseGiftMsgs } from './giftMsg.ts';
import { DISCORD_API } from './discord.ts';
import { PUBLIC_LOG_ACTIONS, busyStats, bumpStmt, logStmt, logStmtIf, readLogs } from './log.ts';
import {
  type DrawRow, type EventRow, type PrizeRow, type Role, THEME_KEYS, activeRounds, bonusExcludes, bonusRounds, drawQuota, drawsPerUser, eventStatus, extraDraws, listEventAdmins, listUsers,
  parseRoles, parseTheme, prizeSummary, publicEvent, requireEvent, requirePerm, serializeDraw, userName, userNames, validateEventFields,
} from './models.ts';
import {
  VARIANT_LIMITS, VARIANT_PENDING, type Variant, consumePending, drawVariantIds, isDistinct, parseVariants, perDraw, variantCapacity, variantNames,
} from './variants.ts';
import { DISCORD_ID_RE, LIMITS, clip, cleanText, dateMs, err, int, iso, str, url, uuid } from './util.ts';

type P = Record<string, unknown>;

/* ---------------- 活動管理頁 ---------------- */

export async function getEventAdminData(ctx: Ctx, user: SessionUser, eventId: unknown) {
  // 管理員，或擁有者唯讀檢視
  const { ev, perms } = await requirePerm(ctx, user, eventId, 'view');
  const [dr, pr] = await ctx.db.batch([
    ctx.db.prepare('SELECT * FROM draws WHERE event_id = ? ORDER BY time DESC, id DESC').bind(ev.id),
    ctx.db.prepare('SELECT variants FROM prizes WHERE event_id = ?').bind(ev.id),
  ]);
  const names = variantNames(pr.results as { variants: string }[]);
  const draws = (dr.results as DrawRow[]).map((d) => serializeDraw(d, names, true));
  const data: Record<string, unknown> = {
    version: ev.version,
    // 管理頁：狀態照原本的設定與時間（「活動開關」要看的是結束測試後會怎樣）；testMode 另外給
    event: { ...publicEvent(ev, eventStatus(ev, ctx.now)), allowedRoles: parseRoles(ev.allowed_roles), showToAll: !!ev.show_to_all, closed: !!ev.closed, testMode: !!ev.test_mode },
    // readOnly：擁有者唯讀檢視（什麼都看得到、什麼都不能改）；tempUntil：擁有者開了臨時管理員，到期時間
    perms: { prize: perms.prize, access: perms.access, readOnly: !perms.any, owner: perms.owner, tempUntil: perms.tempUntil ? iso(perms.tempUntil) : null },
    prizes: await prizeSummary(ctx, ev.id, true), // 管理頁：保密的款式也給
    draws,
    admins: await listEventAdmins(ctx, ev.id),
  };
  if (perms.access || perms.owner) {
    data.users = await listUsers(ctx);
    data.logs = await readLogs(ctx, 'event_id = ?', [ev.id], 0);
    data.guildRoles = await guildRoles(ctx);
    data.savedRoles = await savedRoles(ctx);
    const mineOf = new Map<string, { prize_id: string; time: number }[]>();
    for (const d of dr.results as DrawRow[]) {
      const a = mineOf.get(d.discord_id) || [];
      a.push({ prize_id: d.prize_id, time: d.time });
      mineOf.set(d.discord_id, a);
    }
    const extra = extraDraws(ev);
    const names = await userNames(ctx, Object.keys(extra));
    data.extraDraws = Object.keys(extra).map((id) => {
      const mine = mineOf.get(id) || [];
      return { discordId: id, name: names[id] || extra[id].name || '', extra: Math.floor(Number(extra[id].n)) || 0, used: mine.length, quota: drawQuota(ev, id, mine, ctx.now) };
    });
    data.giftMsgs = parseGiftMsgs(ev.gift_msgs);
    data.bonusRounds = bonusRounds(ev).map((r) => ({
      id: r.id, n: r.n, prizeIds: r.prizeIds, tiers: r.tiers, prizes: r.prizes, at: iso(r.at), createdAt: iso(r.createdAt), byName: r.byName,
      announce: !!r.announce, live: r.at <= ctx.now, revokedAt: r.revokedAt ? iso(r.revokedAt) : null,
    }));
    // 抽數總覽：登入過的成員＋抽過的人＋有個人加抽的人，每人基本／全體／個人／共幾抽／已抽
    const base = drawsPerUser(ev);
    const active = activeRounds(ev, ctx.now);
    const who = new Map<string, string>();
    for (const u of data.users as { discordId: string; name: string }[]) who.set(u.discordId, u.name);
    for (const d of dr.results as DrawRow[]) if (!who.has(d.discord_id)) who.set(d.discord_id, d.name);
    for (const id of Object.keys(extra)) if (!who.has(id)) who.set(id, names[id] || extra[id].name || id);
    data.quotaTable = {
      base,
      // 還沒抽過的人：基本＋所有已生效的全體加抽
      fresh: Math.max(0, base + active.reduce((n, r) => n + r.n, 0)),
      rows: [...who].map(([id, name]) => {
        const mine = mineOf.get(id) || [];
        const skipped = active.filter((r) => bonusExcludes(r, mine));
        const bonus = active.reduce((n, r) => (skipped.includes(r) ? n : n + r.n), 0);
        const personal = extra[id] ? Math.floor(Number(extra[id].n)) || 0 : 0;
        return { discordId: id, name, base, bonus, skipped: skipped.map((r) => r.id), personal, quota: drawQuota(ev, id, mine, ctx.now), used: mine.length };
      }),
    };
  }
  return data;
}

/* ---------------- Discord 伺服器身分組（需要 Bot；沒設定回 null） ---------------- */

const rolesMemo = new Map<string, { at: number; roles: { id: string; name: string; color: number }[] }>();

export async function guildRoles(ctx: Ctx) {
  const token = String(ctx.env['DISCORD_BOT_' + ctx.space.code.toUpperCase()] || '').trim();
  if (!token) return null;
  const hit = rolesMemo.get(ctx.space.id);
  if (hit && ctx.now - hit.at < 300_000) return hit.roles;
  let res: Response;
  try {
    res = await ctx.fetch(`${DISCORD_API}/guilds/${ctx.space.guildId}/roles`, { headers: { Authorization: 'Bot ' + token } });
  } catch {
    return null;
  }
  if (res.status !== 200) return null;
  const body = (await res.json().catch(() => null)) as { id: string; name: string; color: number; position: number; managed: boolean }[] | null;
  if (!Array.isArray(body)) return null;
  const roles = body
    .filter((r) => r && DISCORD_ID_RE.test(String(r.id)) && String(r.id) !== ctx.space.guildId && !r.managed)
    .sort((a, b) => (b.position || 0) - (a.position || 0))
    .map((r) => ({ id: String(r.id), name: clip(cleanText(r.name), 100), color: Math.max(0, Math.floor(Number(r.color) || 0)) }));
  rolesMemo.set(ctx.space.id, { at: ctx.now, roles });
  return roles;
}

export async function savedRoles(ctx: Ctx): Promise<Role[]> {
  const rows = await ctx.db.prepare('SELECT role_id, label FROM saved_roles WHERE space_id = ? ORDER BY used_at, role_id').bind(ctx.space.id).all<{ role_id: string; label: string }>();
  return rows.results.map((r) => ({ id: r.role_id, label: r.label }));
}

/** onlyIfEvent：建立活動時，活動真的寫進去了才記（一次權限被搶先用掉時不寫） */
function rememberRolesStmts(ctx: Ctx, roles: Role[], onlyIfEvent = '') {
  if (!roles.length) return [];
  const cond = onlyIfEvent ? ' AND EXISTS (SELECT 1 FROM events WHERE id = ?5)' : '';
  const args = (...a: unknown[]) => (onlyIfEvent ? [...a, onlyIfEvent] : a);
  return [
    ...roles.map((r, i) =>
      ctx.db
        // WHERE true：SQLite 的 INSERT … SELECT … ON CONFLICT 需要 WHERE 才能分辨語法
        .prepare(`INSERT INTO saved_roles (space_id, role_id, label, used_at) SELECT ?1, ?2, ?3, ?4 WHERE true${cond} ON CONFLICT (space_id, role_id) DO UPDATE SET label = excluded.label, used_at = excluded.used_at`)
        .bind(...args(ctx.space.id, r.id, r.label, ctx.now + i)),
    ),
    // 最多記 50 筆
    ctx.db
      .prepare(`DELETE FROM saved_roles WHERE space_id = ?1 AND role_id NOT IN (SELECT role_id FROM saved_roles WHERE space_id = ?1 ORDER BY used_at DESC LIMIT 50)${onlyIfEvent ? ' AND EXISTS (SELECT 1 FROM events WHERE id = ?2)' : ''}`)
      .bind(...(onlyIfEvent ? [ctx.space.id, onlyIfEvent] : [ctx.space.id])),
  ];
}

/** 驗證並整理身分組清單；有 Bot 時以伺服器上的真實名稱為準 */
export async function cleanRoles(ctx: Ctx, roles: unknown): Promise<Role[]> {
  if (roles === undefined || roles === null) return [];
  if (!Array.isArray(roles) || roles.length > LIMITS.maxRoles) throw err('BAD_REQUEST', '身分組格式錯誤');
  const clean: Role[] = [];
  for (const r of roles as { id?: unknown; label?: unknown }[]) {
    const id = String((r && r.id) || '').trim();
    if (!DISCORD_ID_RE.test(id)) throw err('BAD_REQUEST', '身分組 ID 格式不正確：' + clip(id, 30));
    if (clean.some((c) => c.id === id)) continue;
    clean.push({ id, label: clip(cleanText(r.label), LIMITS.roleLabel) || id });
  }
  const gr = await guildRoles(ctx);
  if (gr) for (const c of clean) {
    const g = gr.find((x) => x.id === c.id);
    if (g) c.label = clip(g.name, LIMITS.roleLabel);
  }
  return clean;
}

export async function forgetRole(ctx: Ctx, user: SessionUser, id: unknown, eventId: unknown) {
  const rid = String(id || '');
  if (await canCreateEvents(ctx, user)) await liveRoles(ctx, user, 'admin');
  else if (!eventId) throw err('FORBIDDEN', '你沒有管理身分組的權限');
  else await requirePerm(ctx, user, String(eventId), 'access');
  const gone = await ctx.db.prepare('SELECT role_id, label FROM saved_roles WHERE space_id = ? AND role_id = ?').bind(ctx.space.id, rid).first<{ role_id: string; label: string }>();
  if (gone) {
    await ctx.db.batch([
      ctx.db.prepare('DELETE FROM saved_roles WHERE space_id = ? AND role_id = ?').bind(ctx.space.id, rid),
      logStmt(ctx, user, '', 'roles.forget', { id: gone.role_id, label: gone.label }),
    ]);
  }
  return { saved: await savedRoles(ctx) };
}

/* ---------------- 操作紀錄 ---------------- */

export async function listLogs(ctx: Ctx, user: SessionUser, eventId: unknown, offsetIn: unknown, filter: unknown) {
  const offset = Math.max(0, Math.floor(Number(offsetIn) || 0));
  if (!eventId) {
    requireOwner(ctx, user);
    await liveRoles(ctx, user, 'admin');
    const f = (filter && typeof filter === 'object' ? filter : {}) as P;
    const fEvent = String(f.eventId || ''); // '' = 全部、'-' = 不屬於任何活動的全站操作
    const fActor = String(f.actorId || '');
    const fActions = Array.isArray(f.actions) ? (f.actions as unknown[]).slice(0, 30).map(String) : [];
    const where: string[] = ['1 = 1'];
    const params: unknown[] = [];
    if (fEvent === '-') where.push("event_id = ''");
    else if (fEvent) { where.push('event_id = ?'); params.push(fEvent); }
    if (fActor) { where.push('actor_id = ?'); params.push(fActor); }
    if (fActions.length) { where.push(`action IN (${fActions.map(() => '?').join(',')})`); params.push(...fActions); }
    return readLogs(ctx, where.join(' AND '), params, offset);
  }
  const { ev } = await requirePerm(ctx, user, eventId, 'viewAccess');
  return readLogs(ctx, 'event_id = ?', [ev.id], offset);
}

/* ---------------- 活動設定 ---------------- */

export async function updateEvent(ctx: Ctx, user: SessionUser, p: P) {
  const f = validateEventFields(p);
  const { ev } = await requirePerm(ctx, user, p.eventId, 'prize');
  await ctx.db.batch([
    ctx.db.prepare('UPDATE events SET name = ?, description = ?, cover_url = ?, start_at = ?, end_at = ? WHERE id = ? AND space_id = ?').bind(f.name, f.description, f.coverUrl, f.startAt, f.endAt, ev.id, ctx.space.id),
    logStmt(ctx, user, ev.id, 'event.update', {
      before: { name: ev.name, description: ev.description, coverUrl: ev.cover_url, startAt: iso(ev.start_at), endAt: iso(ev.end_at) },
      after: { name: f.name, description: f.description, coverUrl: f.coverUrl, startAt: iso(f.startAt), endAt: iso(f.endAt) },
    }),
    bumpStmt(ctx, ev.id),
  ]);
  return getEventAdminData(ctx, user, ev.id);
}

export async function setEventTheme(ctx: Ctx, user: SessionUser, eventId: unknown, theme: unknown) {
  const src = (theme && typeof theme === 'object' ? theme : {}) as P;
  const clean: Record<string, string> = {};
  for (const k of THEME_KEYS) {
    const v = url(src[k], '圖片網址');
    if (v) clean[k] = v;
  }
  const { ev } = await requirePerm(ctx, user, eventId, 'prize');
  await ctx.db.batch([
    ctx.db.prepare('UPDATE events SET theme = ? WHERE id = ? AND space_id = ?').bind(JSON.stringify(clean), ev.id, ctx.space.id),
    logStmt(ctx, user, ev.id, 'event.setTheme', { before: parseTheme(ev.theme), after: clean }),
    bumpStmt(ctx, ev.id),
  ]);
  return getEventAdminData(ctx, user, ev.id);
}

export async function setEventClosed(ctx: Ctx, user: SessionUser, eventId: unknown, closed: boolean) {
  const { ev } = await requirePerm(ctx, user, eventId, 'access');
  await ctx.db.batch([
    ctx.db.prepare('UPDATE events SET closed = ? WHERE id = ? AND space_id = ?').bind(closed ? 1 : 0, ev.id, ctx.space.id),
    logStmt(ctx, user, ev.id, closed ? 'event.close' : 'event.reopen', {}),
    bumpStmt(ctx, ev.id),
  ]);
  return getEventAdminData(ctx, user, ev.id);
}

/**
 * 測試模式開關。開：只有還沒有人抽過才能開（開著時的每一張籤都是測試抽的）。
 * 關：clear（預設）把測試抽的籤全部清掉並放回籤池；不 clear 就把它們留下來當正式的。
 * 關掉之後照原本的手動關閉、開始／結束時間決定開不開放。開關都不進公開紀錄
 */
export async function setEventTestMode(ctx: Ctx, user: SessionUser, eventId: unknown, on: boolean, clear: boolean) {
  const { ev } = await requirePerm(ctx, user, eventId, 'access');
  if (on) {
    if (ev.test_mode) throw err('BAD_REQUEST', '已經是測試模式了');
    if (ev.end_at <= ctx.now) throw err('BAD_REQUEST', '活動時間已經結束，請先到「基本資料」延後結束時間');
    const res = await ctx.db.batch([
      // 寫入時再確認一次還沒有人抽（同時有人在抽）
      ctx.db.prepare('UPDATE events SET test_mode = 1 WHERE id = ?1 AND space_id = ?2 AND test_mode = 0 AND NOT EXISTS (SELECT 1 FROM draws WHERE event_id = ?1)').bind(ev.id, ctx.space.id),
      logStmtIf(ctx, user, ev.id, 'event.testStart', {}, 'changes() > 0', []),
      bumpStmt(ctx, ev.id),
    ]);
    if (!res[0].meta.changes) throw err('BAD_REQUEST', '已經有人抽過，不能開測試模式');
  } else {
    if (!ev.test_mode) throw err('BAD_REQUEST', '目前不是測試模式');
    if (clear) await wipeDraws(ctx, user, ev, true, 'testEnd');
    else {
      const n = (await ctx.db.prepare('SELECT COUNT(*) AS n FROM draws WHERE event_id = ?').bind(ev.id).first<{ n: number }>())?.n || 0;
      await ctx.db.batch([
        // 測試時標的領獎狀態不帶進正式活動
        ctx.db.prepare("UPDATE draws SET claim = '', claim_at = NULL, claim_by = '' WHERE event_id = ?1 AND claim != '' AND (SELECT test_mode FROM events WHERE id = ?1) = 1").bind(ev.id),
        ctx.db.prepare('UPDATE events SET test_mode = 0 WHERE id = ? AND space_id = ? AND test_mode = 1').bind(ev.id, ctx.space.id),
        logStmtIf(ctx, user, ev.id, n ? 'event.testKeep' : 'event.testEnd', { cleared: 0, kept: n }, 'changes() > 0', []),
        bumpStmt(ctx, ev.id),
      ]);
    }
  }
  return getEventAdminData(ctx, user, ev.id);
}

/** 立即開放：解除手動關閉，還沒到開始時間就把開始時間改成現在（已經開始的保留原本時間）。結束時間已過不行 */
export async function openEventNow(ctx: Ctx, user: SessionUser, eventId: unknown) {
  const { ev } = await requirePerm(ctx, user, eventId, 'access');
  if (ev.end_at <= ctx.now) throw err('BAD_REQUEST', '活動時間已經結束，請先到「基本資料」延後結束時間');
  if (!ev.closed && ev.start_at <= ctx.now) throw err('BAD_REQUEST', '活動已經開放了');
  const startAt = Math.min(ev.start_at, ctx.now);
  await ctx.db.batch([
    // 寫入時再確認一次結束時間還沒到（同時有人改時間）
    ctx.db.prepare('UPDATE events SET closed = 0, start_at = ? WHERE id = ? AND space_id = ? AND end_at > ?').bind(startAt, ev.id, ctx.space.id, ctx.now),
    logStmtIf(ctx, user, ev.id, 'event.openNow', { before: { closed: !!ev.closed, startAt: iso(ev.start_at) }, after: { closed: false, startAt: iso(startAt) } }, 'changes() > 0', []),
    bumpStmt(ctx, ev.id),
  ]);
  return getEventAdminData(ctx, user, ev.id);
}

export async function setEventRoles(ctx: Ctx, user: SessionUser, eventId: unknown, roles: unknown, showToAll: unknown) {
  const clean = await cleanRoles(ctx, roles);
  const { ev } = await requirePerm(ctx, user, eventId, 'access');
  const beforeShow = !!ev.show_to_all;
  const afterShow = typeof showToAll === 'boolean' ? showToAll : beforeShow;
  await ctx.db.batch([
    ctx.db.prepare('UPDATE events SET allowed_roles = ?, show_to_all = ? WHERE id = ? AND space_id = ?').bind(JSON.stringify(clean), afterShow ? 1 : 0, ev.id, ctx.space.id),
    ...rememberRolesStmts(ctx, clean),
    logStmt(ctx, user, ev.id, 'event.setRoles', { before: parseRoles(ev.allowed_roles), after: clean, showToAll: { before: beforeShow, after: afterShow } }),
    bumpStmt(ctx, ev.id),
  ]);
  return getEventAdminData(ctx, user, ev.id);
}

export async function setDrawsPerUser(ctx: Ctx, user: SessionUser, eventId: unknown, n: unknown) {
  const v = int(n, 0, LIMITS.maxDraws, '每人可抽次數');
  const { ev } = await requirePerm(ctx, user, eventId, 'access');
  const before = drawsPerUser(ev);
  if (before !== v) {
    await ctx.db.batch([
      ctx.db.prepare('UPDATE events SET draws_per_user = ? WHERE id = ? AND space_id = ?').bind(v, ev.id, ctx.space.id),
      logStmt(ctx, user, ev.id, 'event.setDrawsPerUser', { before, after: v }),
      bumpStmt(ctx, ev.id),
    ]);
  }
  return getEventAdminData(ctx, user, ev.id);
}

/** 設定某人的加抽數（直接設定成 n，0 = 取消；負數 = 比全體少） */
export async function grantDraws(ctx: Ctx, user: SessionUser, eventId: unknown, discordId: unknown, n: unknown, name: unknown) {
  const target = String(discordId || '').trim();
  if (!DISCORD_ID_RE.test(target)) throw err('BAD_REQUEST', 'Discord user ID 格式不正確');
  const v = int(n, -LIMITS.maxDraws, LIMITS.maxDraws, '加抽次數');
  const { ev } = await requirePerm(ctx, user, eventId, 'access');
  const map = extraDraws(ev);
  const before = map[target] ? Math.floor(Number(map[target].n)) || 0 : 0;
  const targetName = (await userName(ctx, target)) || clip(cleanText(name), LIMITS.name) || (map[target] && map[target].name) || '';
  if (v === 0) delete map[target];
  else map[target] = { n: v, name: targetName };
  // 用 json 函式只改這個人那一格，避免和同時的其他加抽互相蓋掉
  const path = `$."${target}"`;
  await ctx.db.batch([
    v === 0
      ? ctx.db.prepare('UPDATE events SET extra_draws = json_remove(extra_draws, ?) WHERE id = ? AND space_id = ?').bind(path, ev.id, ctx.space.id)
      : ctx.db.prepare('UPDATE events SET extra_draws = json_set(extra_draws, ?, json(?)) WHERE id = ? AND space_id = ?').bind(path, JSON.stringify({ n: v, name: targetName }), ev.id, ctx.space.id),
    logStmt(ctx, user, ev.id, 'draws.grant', { target, targetName: targetName || target, before, after: v }),
    bumpStmt(ctx, ev.id),
  ]);
  return getEventAdminData(ctx, user, ev.id);
}

/** 批次加抽的寫入：每個人現在的值都還等於 from（?4：{id: from}）才寫，一句完成 */
export const GRANT_MANY_SQL = `UPDATE events SET extra_draws = json_patch(extra_draws, ?1), version = version + 1
  WHERE id = ?2 AND space_id = ?3
    AND NOT EXISTS (SELECT 1 FROM json_each(?4) j WHERE COALESCE(CAST(json_extract(events.extra_draws, '$."' || j.key || '".n') AS INTEGER), 0) != j.value)`;

/** 一次最多改幾個人的個人加抽 */
export const GRANT_MANY_MAX = 200;

/**
 * 一次設定多人的個人加抽（抽數總覽表改完再一起套用）。
 * items：[{ discordId, from（畫面上原本的值）, n（改成）, name }]；有人的值在這段時間被別人改過就整批不套用，請重新整理
 * 一次寫完：加抽表一句（json_patch，只動這幾個人）＋公開紀錄每人一列（一句 INSERT）＋版本號
 */
export async function grantDrawsMany(ctx: Ctx, user: SessionUser, eventId: unknown, items: unknown) {
  if (!Array.isArray(items) || !items.length) throw err('BAD_REQUEST', '沒有要套用的加抽');
  if (items.length > GRANT_MANY_MAX) throw err('BAD_REQUEST', `一次最多改 ${GRANT_MANY_MAX} 人`);
  const { ev } = await requirePerm(ctx, user, eventId, 'access');
  const want = new Map<string, { from: number; n: number; name: string }>();
  for (const it of items as Record<string, unknown>[]) {
    const id = String(it?.discordId || '').trim();
    if (!DISCORD_ID_RE.test(id)) throw err('BAD_REQUEST', 'Discord user ID 格式不正確');
    if (want.has(id)) throw err('BAD_REQUEST', '同一個人出現兩次');
    want.set(id, { from: int(it.from, -LIMITS.maxDraws, LIMITS.maxDraws, '原本的加抽'), n: int(it.n, -LIMITS.maxDraws, LIMITS.maxDraws, '加抽次數'), name: clip(cleanText(it.name), LIMITS.name) });
  }
  const map = extraDraws(ev);
  const cur = (id: string) => (map[id] ? Math.floor(Number(map[id].n)) || 0 : 0);
  const moved = [...want].filter(([id, w]) => cur(id) !== w.from);
  if (moved.length) {
    const [id] = moved[0];
    throw err('CONFLICT', `「${(map[id] && map[id].name) || want.get(id)!.name || id}」的個人加抽剛被改過（現在是 ${cur(id)}），請重新整理後再改${moved.length > 1 ? `（共 ${moved.length} 人）` : ''}`);
  }
  const patch: Record<string, { n: number; name: string } | null> = {};
  const logs: string[] = [];
  const names = await userNames(ctx, [...want.keys()]);
  for (const [id, w] of want) {
    if (w.n === w.from) continue;
    const name = names[id] || w.name || (map[id] && map[id].name) || '';
    patch[id] = w.n === 0 ? null : { n: w.n, name };
    logs.push(JSON.stringify({ target: id, targetName: name || id, before: w.from, after: w.n }));
  }
  if (logs.length) {
    // 寫入時再比一次每個人現在的值（不只靠上面先讀的）：兩位管理員同時套用，後到的那批整批不寫
    const fromMap = Object.fromEntries([...want].map(([id, w]) => [id, w.from]));
    const res = await ctx.db.batch([
      // json_patch：值是 null 的鍵會被拿掉（= 取消加抽），其他人不動
      ctx.db
        .prepare(GRANT_MANY_SQL)
        .bind(JSON.stringify(patch), ev.id, ctx.space.id, JSON.stringify(fromMap)),
      ctx.db
        .prepare("INSERT INTO audit_log (space_id, time, actor_id, actor_name, event_id, action, detail, public) SELECT ?, ?, ?, ?, ?, 'draws.grant', value, ? FROM json_each(?) WHERE changes() > 0")
        .bind(ctx.space.id, ctx.now, user.id, user.name, ev.id, PUBLIC_LOG_ACTIONS.includes('draws.grant') ? 1 : 0, JSON.stringify(logs)),
    ]);
    if (!res[0].meta.changes) throw err('CONFLICT', '有人的個人加抽剛被別人改過，這次沒有套用，請再確認一次');
  }
  return getEventAdminData(ctx, user, ev.id);
}

/** 同樣內容（抽數＋排除獎項）的全體加抽，這段時間內不能再發一次（重複按、兩個分頁、兩位管理員） */
export const BONUS_DUP_MS = 5 * 60_000;

/**
 * 預約全體加抽：at 起每人 +n；在 at 之前抽中 prizeIds 任一項的人不加（抽獎時才判斷，不先存名單）。
 * delayMin（幾分鐘後，0 = 現在）或 at（ISO 時間）擇一。announce：生效前在活動頁預告（公開紀錄也這時才寫）。
 */
export async function grantBonus(ctx: Ctx, user: SessionUser, eventId: unknown, p: { n?: unknown; prizeIds?: unknown; delayMin?: unknown; at?: unknown; announce?: unknown }) {
  const v = int(p.n, 1, LIMITS.maxDraws, '加抽次數');
  if (p.prizeIds !== undefined && !Array.isArray(p.prizeIds)) throw err('BAD_REQUEST', '排除的獎項格式不正確');
  const at0 = p.delayMin !== undefined && p.delayMin !== null && p.delayMin !== '' ? ctx.now + int(p.delayMin, 0, 7 * 24 * 60, '幾分鐘後') * 60_000 : dateMs(p.at, '生效時間');
  if (at0 < ctx.now - 60_000) throw err('BAD_REQUEST', '生效時間已經過了');
  // 不能回溯：選了剛過去的那一分鐘就當「現在」（不然這幾十秒內抽中排除獎項的人也會拿到）
  const at = Math.max(at0, ctx.now);
  const announce = p.announce === true;
  const { ev } = await requirePerm(ctx, user, eventId, 'access');
  if (ev.test_mode) throw err('BAD_REQUEST', '測試模式中不能預約全體加抽');
  if (at >= ev.end_at) throw err('BAD_REQUEST', '生效時間在活動結束之後');
  const prizes = (await ctx.db.prepare('SELECT id, tier, name FROM prizes WHERE event_id = ? ORDER BY sort, id').bind(ev.id).all<{ id: string; tier: string; name: string }>()).results;
  const want = new Set((p.prizeIds as unknown[] | undefined || []).map(String));
  const picked = prizes.filter((x) => want.has(x.id));
  if (picked.length !== want.size) throw err('BAD_REQUEST', '找不到要排除的獎項，請重新整理');
  const ids = picked.map((x) => x.id);
  // 同樣內容（抽數＋排除獎項）：還沒生效、或 5 分鐘內剛發過，就擋下
  const key = v + ':' + [...ids].sort().join(',');
  if (bonusRounds(ev).some((r) => !r.revokedAt && r.key === key && (r.at > ctx.now || r.createdAt > ctx.now - BONUS_DUP_MS))) throw err('BAD_REQUEST', '已經有相同的全體加抽（還沒生效或 5 分鐘內剛發過）');
  const round = {
    // 公開顯示用：同賞別有好幾個獎品、只排除其中幾個時，寫出獎品名稱（免得抽到另一個的人以為自己被排除）
    id: uuid(), n: v, prizeIds: ids, tiers: [...new Set(picked.map((x) => (prizes.filter((y) => y.tier === x.tier).every((y) => want.has(y.id)) ? x.tier : `${x.tier} ${x.name}`)))], prizes: picked.map((x) => ({ tier: x.tier, name: x.name })),
    at, createdAt: ctx.now, byName: user.name, announce, key,
  };
  const res = await ctx.db.batch([
    ctx.db
      .prepare(
        `UPDATE events SET bonus_draws = json_insert(bonus_draws, '$[#]', json(?3)), version = version + 1
         WHERE id = ?1 AND space_id = ?2 AND test_mode = 0 AND json_array_length(bonus_draws) < 100
           AND NOT EXISTS (SELECT 1 FROM json_each(bonus_draws) b WHERE json_extract(b.value, '$.revokedAt') IS NULL
             AND json_extract(b.value, '$.key') = ?5 AND (json_extract(b.value, '$.at') > ?4 OR json_extract(b.value, '$.createdAt') > ?6))`,
      )
      .bind(ev.id, ctx.space.id, JSON.stringify(round), ctx.now, key, ctx.now - BONUS_DUP_MS),
    // 有預告才現在公開；沒預告的等生效時再寫公開紀錄（activateBonus）
    logStmtIf(ctx, user, ev.id, announce ? 'draws.bonus' : 'draws.bonus.private', { n: v, tiers: round.tiers, at: iso(at), announce }, 'changes() > 0', []),
  ]);
  if (!res[0].meta.changes) {
    if (bonusRounds(ev).length >= 100) throw err('BAD_REQUEST', '全體加抽最多 100 輪（含已取消）');
    throw err('BAD_REQUEST', '沒有成功：已經有相同的全體加抽，或活動剛切到測試模式，請重新整理再試');
  }
  return getEventAdminData(ctx, user, ev.id);
}

/** 找到這一輪在陣列裡的位置（只會往後加、不會刪，位置不會變；寫入時再用 id 核對） */
async function bonusRoundAt(ctx: Ctx, user: SessionUser, eventId: unknown, roundId: unknown) {
  const id = String(roundId || '');
  const { ev } = await requirePerm(ctx, user, eventId, 'access');
  const rounds = bonusRounds(ev);
  const i = rounds.findIndex((r) => r.id === id);
  if (i < 0) throw err('NOT_FOUND', '找不到這一輪加抽，請重新整理');
  if (ev.test_mode) throw err('BAD_REQUEST', '測試模式中不能改全體加抽');
  return { ev, r: rounds[i], i, id };
}

/** 取消預約（還沒生效）或撤回（已生效：還沒用掉的收回，已經抽到的獎不動） */
export async function revokeBonus(ctx: Ctx, user: SessionUser, eventId: unknown, roundId: unknown) {
  const { ev, r, i, id } = await bonusRoundAt(ctx, user, eventId, roundId);
  if (r.revokedAt) throw err('BAD_REQUEST', '這一輪已經取消了');
  const live = r.at <= ctx.now;
  // 到點了但還沒人打開頁面標生效：先補「生效」公開紀錄，免得只看到撤回、找不到發放
  if (live && !r.live) await activateBonus(ctx, ev).catch(() => false); // 補不成也照常撤回
  const path = `$[${i}]`;
  const res = await ctx.db.batch([
    ctx.db
      .prepare(`UPDATE events SET bonus_draws = json_set(bonus_draws, ?3, ?4), version = version + 1 WHERE id = ?1 AND space_id = ?2 AND test_mode = 0 AND json_extract(bonus_draws, ?5) = ?6 AND json_extract(bonus_draws, ?3) IS NULL`)
      .bind(ev.id, ctx.space.id, path + '.revokedAt', ctx.now, path + '.id', id),
    // 公開過的（有預告或已生效）取消時也公開
    logStmtIf(ctx, user, ev.id, live || r.announce ? 'draws.bonusRevoke' : 'draws.bonusRevoke.private', { n: r.n, tiers: r.tiers, at: iso(r.at), live }, 'changes() > 0', []),
  ]);
  if (!res[0].meta.changes) throw err('BAD_REQUEST', '沒有取消：剛被別人改過，或活動剛切到測試模式，請重新整理再試');
  return getEventAdminData(ctx, user, ev.id);
}

/** 生效前要不要在活動頁預告 */
export async function setBonusAnnounce(ctx: Ctx, user: SessionUser, eventId: unknown, roundId: unknown, on: unknown) {
  const { ev, r, i, id } = await bonusRoundAt(ctx, user, eventId, roundId);
  const want = on === true;
  if (r.revokedAt || r.at <= ctx.now) throw err('BAD_REQUEST', '只有還沒生效的預約能改');
  if (!!r.announce === want) return getEventAdminData(ctx, user, ev.id);
  const path = `$[${i}]`;
  const res = await ctx.db.batch([
    ctx.db
      .prepare(`UPDATE events SET bonus_draws = json_set(bonus_draws, ?3, json(?4)), version = version + 1 WHERE id = ?1 AND space_id = ?2 AND test_mode = 0 AND json_extract(bonus_draws, ?5) = ?6 AND json_extract(bonus_draws, ?7) IS NULL AND json_extract(bonus_draws, ?8) > ?9`)
      .bind(ev.id, ctx.space.id, path + '.announce', want ? 'true' : 'false', path + '.id', id, path + '.revokedAt', path + '.at', ctx.now),
    // 改成預告：這時公開預約內容
    logStmtIf(ctx, user, ev.id, want ? 'draws.bonus' : 'draws.bonusHide', { n: r.n, tiers: r.tiers, at: iso(r.at), announce: want }, 'changes() > 0', []),
  ]);
  if (!res[0].meta.changes) throw err('BAD_REQUEST', '沒有改到：這一輪剛生效或被取消了，請重新整理');
  return getEventAdminData(ctx, user, ev.id);
}

/** 加抽祝賀訊息：哪些預設訊息不用（off）＋自訂訊息（最多 10 句）。不公開，只記在後台操作紀錄 */
export async function setGiftMsgs(ctx: Ctx, user: SessionUser, eventId: unknown, off: unknown, lines: unknown) {
  const { ev } = await requirePerm(ctx, user, eventId, 'access');
  if (!Array.isArray(lines)) throw err('BAD_REQUEST', '自訂訊息格式不正確');
  if (!Array.isArray(off) || off.length > GIFT_DEFAULT_LINES.length * 2 || off.some((x) => typeof x !== 'string' || !GIFT_DEFAULT_LINES.includes(x))) throw err('BAD_REQUEST', '預設訊息的選擇不正確，請重新整理再試');
  if (lines.length > GIFT_MAX_LINES * 3) throw err('BAD_REQUEST', `自訂訊息最多 ${GIFT_MAX_LINES} 句`);
  const clean: string[] = [];
  lines.forEach((raw, i) => {
    if (typeof raw !== 'string') throw err('BAD_REQUEST', `第 ${i + 1} 句格式不正確`);
    const l = cleanGiftLine(raw);
    if (!l) return; // 空白句略過
    const bad = giftLineError(l);
    if (bad) throw err('BAD_REQUEST', `第 ${i + 1} 句${bad}`);
    if (!clean.includes(l)) clean.push(l);
  });
  if (clean.length > GIFT_MAX_LINES) throw err('BAD_REQUEST', `自訂訊息最多 ${GIFT_MAX_LINES} 句`);
  const next = { off: GIFT_DEFAULT_LINES.filter((l) => off.includes(l)), lines: clean };
  if (next.off.length >= GIFT_DEFAULT_LINES.length && !clean.length) throw err('BAD_REQUEST', '至少要留一句訊息：勾一句預設訊息，或加一句自訂訊息');
  const before = parseGiftMsgs(ev.gift_msgs);
  if (JSON.stringify(before) !== JSON.stringify(next)) {
    await ctx.db.batch([
      ctx.db.prepare('UPDATE events SET gift_msgs = ? WHERE id = ? AND space_id = ?').bind(JSON.stringify(next), ev.id, ctx.space.id),
      logStmt(ctx, user, ev.id, 'event.setGiftMsgs', { before, after: next }),
      bumpStmt(ctx, ev.id),
    ]);
  }
  return getEventAdminData(ctx, user, ev.id);
}

/* ---------------- 獎品 ---------------- */

/** 前端送來的款式：[{ id?, imageUrl, remaining, teaserUrl?, name? }]。沒有 id 的是新款式 */
function cleanVariants(input: unknown): Variant[] {
  if (input === undefined || input === null || input === '') return [];
  if (!Array.isArray(input)) throw err('BAD_REQUEST', '款式格式不正確');
  if (input.length > VARIANT_LIMITS.maxVariants) throw err('BAD_REQUEST', '款式最多 ' + VARIANT_LIMITS.maxVariants + ' 種');
  const seen = new Set<string>();
  return (input as Record<string, unknown>[]).map((v, i) => {
    const label = '第 ' + (i + 1) + ' 款';
    const img = url(v && v.imageUrl, label + '的圖片');
    if (!img) throw err('BAD_REQUEST', '請上傳' + label + '的圖片');
    const id = v && typeof v.id === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(v.id) && !seen.has(v.id) ? v.id : uuid();
    seen.add(id);
    const out: Variant = { id, imageUrl: img, remaining: int(v && v.remaining, 0, LIMITS.maxRemaining, label + '的數量') };
    const teaser = url(v && v.teaserUrl, label + '的預覽圖');
    if (teaser) out.teaserUrl = teaser;
    const vname = v && v.name ? str(v.name, VARIANT_LIMITS.variantName, label + '的名字', true) : '';
    if (vname) out.name = vname;
    return out;
  });
}

type Flags = { sp: boolean; hidden: boolean; choose: boolean; perDraw: number; distinct: boolean; teaser: boolean };

const rowFlags = (r: PrizeRow): Flags => ({ sp: !!r.sp, hidden: !!r.hidden, choose: !!r.choose, perDraw: perDraw(r), distinct: !!r.is_distinct, teaser: !!r.teaser });
const logVariants = (vs: Variant[]) => vs.map((v) => ({ imageUrl: v.imageUrl, remaining: v.remaining }));

/** 待挑張數（SQL 片段；?1 = 活動、?2 = 獎品） */
const PENDING_SQL = "(SELECT COUNT(*) FROM draws WHERE event_id = ?1 AND prize_id = ?2 AND variant_id = '?')";

export async function savePrize(ctx: Ctx, user: SessionUser, p: P) {
  const tier = str(p.tier, LIMITS.tier, '賞別');
  const name = str(p.name, LIMITS.prizeName, '獎品名稱');
  const imageUrl = url(p.imageUrl, '圖片網址');
  const variants = cleanVariants(p.variants);
  const n = int(p.perDraw === undefined || p.perDraw === '' ? 1 : p.perDraw, 1, VARIANT_LIMITS.maxPerDraw, '每張籤給幾個');
  const has = variants.length > 0;
  const hidden = has && p.hidden === true;
  const flags: Flags = {
    sp: p.sp === true, // SP 賞：固定排最後
    hidden, // 抽到前不公開款式
    choose: has && p.choose === true, // 抽到的人自己挑款式
    perDraw: n,
    distinct: has && n > 1 && p.distinct === true, // 一張籤的多個不能同款
    teaser: hidden && p.teaser === true, // 不公開時仍展示每款的問號預覽
  };
  if (flags.distinct && variants.length < n) throw err('BAD_REQUEST', '每個都要不同款時，款式至少要 ' + n + ' 種');
  if (!flags.teaser) for (const v of variants) delete v.teaserUrl;
  const plain = has ? 0 : int(p.remaining, 0, LIMITS.maxRemaining, '剩餘數量');
  const cap = has ? variantCapacity(variants, n, flags.distinct) : 0;
  const vjson = JSON.stringify(variants);
  const flagCols = [flags.sp ? 1 : 0, flags.hidden ? 1 : 0, flags.teaser ? 1 : 0, flags.choose ? 1 : 0, n, flags.distinct ? 1 : 0];
  const { ev } = await requirePerm(ctx, user, p.eventId, 'prize');
  if (p.prizeId) {
    const row = await ctx.db.prepare('SELECT * FROM prizes WHERE id = ? AND event_id = ?').bind(String(p.prizeId), ev.id).first<PrizeRow>();
    if (!row) throw err('NOT_FOUND', '找不到這個獎品');
    // 還沒挑款式的籤：款式數量要留給他們，所以獎項剩餘 = 湊得出的張數 − 待挑
    const pending = (await ctx.db.prepare(`SELECT ${PENDING_SQL} AS n`).bind(ev.id, row.id).first<{ n: number }>())?.n || 0;
    if (pending && !has) throw err('BAD_REQUEST', '還有 ' + pending + ' 人還沒挑款式，不能移除全部款式');
    if (pending && row.choose && !flags.choose) throw err('BAD_REQUEST', '還有 ' + pending + ' 人還沒挑款式，等他們挑完才能改成隨機');
    if (pending && n !== perDraw(row)) throw err('BAD_REQUEST', '還有 ' + pending + ' 人還沒挑款式，不能改每張籤給幾個');
    if (pending && cap < pending) throw err('BAD_REQUEST', '還有 ' + pending + ' 人還沒挑款式，款式數量不夠留給他們');
    const remaining = has ? cap - pending : plain;
    if (remaining > LIMITS.maxRemaining) throw err('BAD_REQUEST', '剩餘數量太多了（最多 ' + LIMITS.maxRemaining + '）');
    const oldVariants = parseVariants(row.variants);
    const before: Record<string, unknown> = { tier: row.tier, name: row.name, remaining: row.remaining, imageUrl: row.image_url, ...rowFlags(row) };
    const after: Record<string, unknown> = { tier, name, remaining, imageUrl, ...flags };
    if (oldVariants.length || has) {
      before.variants = logVariants(oldVariants);
      after.variants = logVariants(variants);
    }
    await ctx.db.batch([
      // 有款式：剩餘張數用寫入當下的待挑張數算（同時有人抽也不會算錯）
      ctx.db
        .prepare(
          `UPDATE prizes SET tier = ?3, name = ?4, image_url = ?5, variants = ?6, sp = ?7, hidden = ?8, teaser = ?9, choose = ?10, per_draw = ?11, is_distinct = ?12,
             remaining = CASE WHEN ?13 THEN MAX(0, ?14 - ${PENDING_SQL}) ELSE ?15 END
           WHERE id = ?2 AND event_id = ?1`,
        )
        .bind(ev.id, row.id, tier, name, imageUrl, vjson, ...flagCols, has ? 1 : 0, cap, plain),
      logStmt(ctx, user, ev.id, 'prize.update', { prizeId: row.id, before, after }),
      bumpStmt(ctx, ev.id),
    ]);
  } else {
    const count = (await ctx.db.prepare('SELECT COUNT(*) AS n, COALESCE(MAX(sort), -1) AS m FROM prizes WHERE event_id = ?').bind(ev.id).first<{ n: number; m: number }>())!;
    if (count.n >= LIMITS.maxPrizes) throw err('BAD_REQUEST', '獎品種類太多了');
    const rem = has ? cap : plain;
    if (rem > LIMITS.maxRemaining) throw err('BAD_REQUEST', '剩餘數量太多了（最多 ' + LIMITS.maxRemaining + '）');
    const id = uuid();
    const created: Record<string, unknown> = { prizeId: id, tier, name, remaining: rem, imageUrl, ...flags };
    if (has) created.variants = logVariants(variants);
    await ctx.db.batch([
      ctx.db
        .prepare('INSERT INTO prizes (id, event_id, sort, tier, name, remaining, image_url, variants, sp, hidden, teaser, choose, per_draw, is_distinct) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(id, ev.id, count.m + 1, tier, name, rem, imageUrl, vjson, ...flagCols),
      logStmt(ctx, user, ev.id, 'prize.create', created),
      bumpStmt(ctx, ev.id),
    ]);
  }
  return getEventAdminData(ctx, user, ev.id);
}

export async function deletePrize(ctx: Ctx, user: SessionUser, eventId: unknown, prizeId: unknown) {
  const { ev } = await requirePerm(ctx, user, eventId, 'prize');
  const row = await ctx.db.prepare('SELECT * FROM prizes WHERE id = ? AND event_id = ?').bind(String(prizeId || ''), ev.id).first<PrizeRow>();
  if (!row) throw err('NOT_FOUND', '找不到這個獎品');
  await ctx.db.batch([
    ctx.db.prepare('DELETE FROM prizes WHERE id = ? AND event_id = ?').bind(row.id, ev.id),
    logStmt(ctx, user, ev.id, 'prize.delete', { prizeId: row.id, tier: row.tier, name: row.name, remaining: row.remaining }),
    bumpStmt(ctx, ev.id),
  ]);
  return getEventAdminData(ctx, user, ev.id);
}

export async function reorderPrizes(ctx: Ctx, user: SessionUser, eventId: unknown, order: unknown) {
  const { ev } = await requirePerm(ctx, user, eventId, 'prize');
  const rows = (await ctx.db.prepare('SELECT * FROM prizes WHERE event_id = ? ORDER BY sort, id').bind(ev.id).all<PrizeRow>()).results;
  const ids = Array.isArray(order) ? (order as unknown[]).map(String) : [];
  const sameSet = ids.length === rows.length && new Set(ids).size === ids.length && rows.every((r) => ids.includes(r.id));
  if (!sameSet) throw err('BAD_REQUEST', '獎品清單已變動，請重新整理後再試');
  const byId = new Map(rows.map((r) => [r.id, r]));
  // SP 賞固定排最後
  ids.sort((a, b) => (byId.get(a)!.sp ? 1 : 0) - (byId.get(b)!.sp ? 1 : 0));
  await ctx.db.batch([
    ...ids.map((id, i) => ctx.db.prepare('UPDATE prizes SET sort = ? WHERE id = ? AND event_id = ?').bind(i, id, ev.id)),
    logStmt(ctx, user, ev.id, 'prize.reorder', {
      before: rows.map((r) => r.tier + ' ' + r.name),
      after: ids.map((id) => byId.get(id)!.tier + ' ' + byId.get(id)!.name),
    }),
    bumpStmt(ctx, ev.id),
  ]);
  return getEventAdminData(ctx, user, ev.id);
}

/* ---------------- 抽獎紀錄 ---------------- */

/** 刪除一筆抽獎紀錄讓這個人可以重抽；restock 時把獎品放回籤池。必須填原因，原因與次數會公開 */
export async function deleteDraw(ctx: Ctx, user: SessionUser, eventId: unknown, drawId: unknown, restock: boolean, reason: unknown) {
  const { ev } = await requirePerm(ctx, user, eventId, 'prize');
  const row = await ctx.db.prepare('SELECT * FROM draws WHERE id = ? AND event_id = ?').bind(String(drawId || ''), ev.id).first<DrawRow>();
  if (!row) throw err('NOT_FOUND', '找不到這筆紀錄');
  const why = str(reason, LIMITS.reason, '刪除原因');
  const times =
    ((await ctx.db
      .prepare("SELECT COUNT(*) AS n FROM audit_log WHERE space_id = ? AND event_id = ? AND action = 'draw.delete' AND json_extract(detail, '$.draw.discordId') = ?")
      .bind(ctx.space.id, ev.id, row.discord_id)
      .first<{ n: number }>())?.n || 0) + 1;
  for (let attempt = 0; attempt < 5; attempt++) {
    const prize = await ctx.db.prepare('SELECT * FROM prizes WHERE id = ? AND event_id = ?').bind(row.prize_id, ev.id).first<PrizeRow>();
    // 要寫回獎項的內容：variants = null 時只把剩餘張數 +1
    let upd: { variants: Variant[] | null; pendingAfter: number } | null = null;
    let restocked = false;
    if (restock) {
      const t = restockTarget(prize, row);
      if (t) {
        if (t.variants) for (const i of t.idx) t.variants[i].remaining += 1;
        upd = { variants: t.variants, pendingAfter: 0 };
        restocked = true;
      }
    }
    // 待挑的籤刪掉但不放回：保留給他的份當作送出
    if (!restocked && row.variant_id === VARIANT_PENDING && prize && parseVariants(prize.variants).length) {
      const vs = parseVariants(prize.variants);
      upd = { variants: consumePending(vs, perDraw(prize), isDistinct(prize, vs), 1), pendingAfter: -1 };
    }
    const stmts: D1PreparedStatement[] = [];
    if (upd && prize) {
      // 也要還是讀到時的模式（同時有人開關測試模式就不做，免得正式的籤被當測試籤刪、紀錄不公開）
      const exists = `AND EXISTS (SELECT 1 FROM draws WHERE id = ?3) AND (SELECT test_mode FROM events WHERE id = ?1) = ${ev.test_mode ? 1 : 0}`;
      if (upd.variants) {
        // 有款式：剩餘張數依款式重算 = 湊得出的張數 − 待挑（這張還沒刪，所以待挑的籤要再減掉自己）
        const cap = variantCapacity(upd.variants, perDraw(prize), isDistinct(prize, upd.variants));
        stmts.push(
          ctx.db
            .prepare(`UPDATE prizes SET variants = ?4, remaining = MAX(0, ?5 - (${PENDING_SQL} + ?6)) WHERE id = ?2 AND event_id = ?1 AND variants = ?7 ${exists}`)
            .bind(ev.id, prize.id, row.id, JSON.stringify(upd.variants), cap, upd.pendingAfter, prize.variants),
        );
      } else {
        stmts.push(ctx.db.prepare(`UPDATE prizes SET remaining = remaining + 1 WHERE id = ?2 AND event_id = ?1 ${exists}`).bind(ev.id, prize.id, row.id));
      }
    }
    stmts.push(
      ctx.db
        .prepare(`DELETE FROM draws WHERE id = ? AND event_id = ?${stmts.length ? ' AND changes() > 0' : ''} AND (SELECT test_mode FROM events WHERE id = ?) = ?`)
        .bind(row.id, ev.id, ev.id, ev.test_mode ? 1 : 0),
      // 測試模式：刪的是測試抽的籤，不進公開紀錄，也不算之後正式的「重抽」次數
      logStmtIf(ctx, user, ev.id, ev.test_mode ? 'test.draw.delete' : 'draw.delete', { draw: serializeDraw(row), restocked, reason: why, times }, 'changes() > 0', []),
      bumpStmt(ctx, ev.id),
    );
    const res = await ctx.db.batch(stmts);
    if (res[stmts.length - 3].meta.changes) return getEventAdminData(ctx, user, ev.id);
    const still = await ctx.db.prepare('SELECT 1 AS x FROM draws WHERE id = ?').bind(row.id).first();
    if (!still) throw err('NOT_FOUND', '找不到這筆紀錄');
    // 款式剛被別人改過（同時有人抽到）：重讀再試
  }
  throw err('BUSY', '同時有人在抽這個獎，請再試一次', 'conflict');
}

/**
 * 放回籤池時要加回的地方：待挑 → 只加獎項；紀錄有款式且那幾款都還在 → 那幾款各 +1；
 * 紀錄沒款式且獎項也沒款式 → 只加獎項；其他（款式被刪、後來才加款式）→ 不放回
 */
function restockTarget(prize: PrizeRow | null, d: DrawRow): { variants: Variant[] | null; idx: number[] } | null {
  if (!prize) return null;
  if (d.variant_id === VARIANT_PENDING) return { variants: null, idx: [] };
  const vs = parseVariants(prize.variants);
  const ids = drawVariantIds(d);
  if (!vs.length) return ids.length ? null : { variants: null, idx: [] };
  if (!ids.length) return null;
  const idx: number[] = [];
  for (const id of ids) {
    const i = vs.findIndex((v) => v.id === id);
    if (i < 0) return null;
    idx.push(i);
  }
  return { variants: vs, idx };
}

/** 一次最多改幾張籤的領獎狀態 */
export const CLAIM_MAX = 200;
export const CLAIM_STATES = ['', 'sent', 'done'] as const;

/**
 * 領獎狀態：drawIds 這幾張籤改成 state（'' 還沒領／'sent' 已寄出／'done' 已領）。
 * 還沒挑款式的籤不能標（不知道要發哪一款）；本來就是這個狀態的略過。只記管理紀錄，不進公開紀錄
 */
export async function setDrawClaim(ctx: Ctx, user: SessionUser, eventId: unknown, drawIds: unknown, state: unknown) {
  const st = String(state ?? '');
  if (!(CLAIM_STATES as readonly string[]).includes(st)) throw err('BAD_REQUEST', '領獎狀態不正確');
  if (!Array.isArray(drawIds) || !drawIds.length) throw err('BAD_REQUEST', '沒有選擇要改的籤');
  if (drawIds.length > CLAIM_MAX) throw err('BAD_REQUEST', `一次最多改 ${CLAIM_MAX} 張`);
  const ids = [...new Set(drawIds.map((x) => String(x || '')))];
  if (ids.some((x) => !x || x.length > 64)) throw err('BAD_REQUEST', '籤的編號不正確');
  const { ev, perms } = await requirePerm(ctx, user, eventId, 'prize');
  const rows = (
    await ctx.db
      .prepare('SELECT * FROM draws WHERE event_id = ? AND id IN (SELECT value FROM json_each(?))')
      .bind(ev.id, JSON.stringify(ids))
      .all<DrawRow>()
  ).results;
  if (rows.length < ids.length) throw err('NOT_FOUND', '有籤已經被刪除了，請重新整理');
  if (st && rows.some((d) => d.variant_id === VARIANT_PENDING)) throw err('BAD_REQUEST', '有籤還沒挑款式，挑完才能標領獎');
  if (st && rows.some((d) => d.revealed_at === null)) throw err('BAD_REQUEST', '有籤抽到的人還沒開，開了才能標領獎');
  const todo = rows.filter((d) => (d.claim || '') !== st);
  let changed = false;
  if (todo.length) {
    const detail = {
      state: st,
      draws: todo.map((d) => ({ id: d.id, name: d.name, tier: d.tier, prizeName: d.prize_name, before: d.claim || '' })),
    };
    const res = await ctx.db.batch([
      // 寫入時再擋一次還沒挑款式、還沒開的（保險）
      ctx.db
        .prepare(`UPDATE draws SET claim = ?1, claim_at = ?2, claim_by = ?3 WHERE event_id = ?4 AND id IN (SELECT value FROM json_each(?5)) AND claim != ?1${st ? ` AND variant_id != '${VARIANT_PENDING}' AND revealed_at IS NOT NULL` : ''}`)
        .bind(st, st ? ctx.now : null, st ? user.name : '', ev.id, JSON.stringify(todo.map((d) => d.id))),
      logStmtIf(ctx, user, ev.id, 'draws.claim', detail, 'changes() > 0', []),
      // 真的有改到才加版本號（大家才會重讀）
      ctx.db.prepare('UPDATE events SET version = version + 1 WHERE id = ? AND space_id = ? AND changes() > 0').bind(ev.id, ctx.space.id),
    ]);
    changed = (res[0].meta.changes || 0) > 0;
  }
  // 領獎頁點很多下：只回抽獎紀錄與版本號（不回整份管理資料）
  const [verRow, dr, pr] = await ctx.db.batch([
    ctx.db.prepare('SELECT version FROM events WHERE id = ?').bind(ev.id),
    ctx.db.prepare('SELECT * FROM draws WHERE event_id = ? ORDER BY time DESC, id DESC').bind(ev.id),
    ctx.db.prepare('SELECT variants FROM prizes WHERE event_id = ?').bind(ev.id),
  ]);
  const names = variantNames(pr.results as { variants: string }[]);
  const out = { version: (verRow.results[0] as { version: number } | undefined)?.version ?? ev.version, draws: (dr.results as DrawRow[]).map((d) => serializeDraw(d, names, true)) } as { version: number; draws: unknown[]; logs?: unknown };
  // 操作紀錄頁也要看得到剛標的
  if (perms.access || perms.owner) out.logs = await readLogs(ctx, 'event_id = ?', [ev.id], 0);
  // 沒改到：不用通知開著活動頁的人
  if (!changed) UNCHANGED.add(out);
  return out;
}

/** 刪除某張籤的留言（特效廣播）。原本的內容會留在管理紀錄裡 */
export async function clearDrawMessage(ctx: Ctx, user: SessionUser, eventId: unknown, drawId: unknown) {
  const { ev } = await requirePerm(ctx, user, eventId, 'prize');
  const row = await ctx.db.prepare('SELECT * FROM draws WHERE id = ? AND event_id = ?').bind(String(drawId || ''), ev.id).first<DrawRow>();
  if (!row) throw err('NOT_FOUND', '找不到這筆紀錄');
  if (row.message) {
    await ctx.db.batch([
      ctx.db.prepare("UPDATE draws SET message = '', message_at = NULL WHERE id = ?").bind(row.id),
      logStmt(ctx, user, ev.id, 'draw.clearMessage', { drawId: row.id, name: row.name, tier: row.tier, prizeName: row.prize_name, message: row.message }),
      bumpStmt(ctx, ev.id),
    ]);
  }
  return getEventAdminData(ctx, user, ev.id);
}

/** 清空活動所有抽獎紀錄；restock 時把抽出的獎品全部放回籤池。每一筆都寫進公開紀錄 */
export async function resetDraws(ctx: Ctx, user: SessionUser, eventId: unknown, restock: boolean) {
  const { ev } = await requirePerm(ctx, user, eventId, 'prize');
  // 測試模式：清的是測試抽的籤，不進公開紀錄
  await wipeDraws(ctx, user, ev, restock, ev.test_mode ? 'test' : 'reset');
  return getEventAdminData(ctx, user, ev.id);
}

/**
 * 清空活動所有抽獎紀錄（restock：放回籤池）。
 * mode：reset＝管理員「全部重來」（公開紀錄）；test＝測試模式裡清掉（不公開）；testEnd＝關掉測試模式並清掉（同一個交易把 test_mode 改回 0）
 */
async function wipeDraws(ctx: Ctx, user: SessionUser, ev: EventRow, restock: boolean, mode: 'reset' | 'test' | 'testEnd') {
  const action = mode === 'reset' ? 'draws.reset' : mode === 'test' ? 'test.reset' : 'event.testEnd';
  const itemAction = mode === 'reset' ? 'draws.reset.item' : 'test.reset.item';
  const isoSql = (col: string) => `strftime('%Y-%m-%dT%H:%M:%fZ', ${col} / 1000.0, 'unixepoch')`;
  for (let attempt = 0; attempt < 5; attempt++) {
    const [dr, pr] = await ctx.db.batch([
      ctx.db.prepare('SELECT * FROM draws WHERE event_id = ?').bind(ev.id),
      ctx.db.prepare('SELECT * FROM prizes WHERE event_id = ?').bind(ev.id),
    ]);
    const draws = dr.results as DrawRow[];
    const prizes = pr.results as PrizeRow[];
    const n = draws.length;
    const pendingN = draws.filter((d) => d.variant_id === VARIANT_PENDING).length;
    // 讀到之後有人抽／挑過就整批不做，重來（每一句都帶這個條件）
    // 關掉測試模式：還要是測試模式中（同時有人按了關掉就不做）
    // 也要還是同一個模式：清測試籤時有人關掉測試（籤變正式的）、全部重來時有人開了測試，都不做
    const guard = `(SELECT COUNT(*) FROM draws WHERE event_id = ?) = ? AND (SELECT COUNT(*) FROM draws WHERE event_id = ? AND variant_id = '?') = ? AND (SELECT test_mode FROM events WHERE id = ?) = ?`;
    const gp = [ev.id, n, ev.id, pendingN, ev.id, mode === 'reset' ? 0 : 1];
    // 每個獎項要寫回的內容（全部清掉後沒有待挑的籤：有款式的剩餘張數 = 湊得出的張數）
    const writes: D1PreparedStatement[] = [];
    for (const p of prizes) {
      const vs = parseVariants(p.variants);
      const mine = draws.filter((d) => d.prize_id === p.id);
      if (!mine.length) continue;
      let next: Variant[] | null = null;
      let add = 0;
      if (restock) {
        const work = vs.map((v) => ({ ...v }));
        let changed = false;
        for (const d of mine) {
          const t = restockTarget({ ...p, variants: JSON.stringify(work) }, d);
          if (!t) continue;
          add += 1;
          if (t.variants) {
            for (const i of t.idx) work[i].remaining += 1;
            changed = true;
          }
        }
        if (changed) next = work;
      } else {
        const pend = mine.filter((d) => d.variant_id === VARIANT_PENDING).length;
        if (pend && vs.length) next = consumePending(vs, perDraw(p), isDistinct(p, vs), pend);
      }
      if (next) {
        const cap = variantCapacity(next, perDraw(p), isDistinct(p, next));
        writes.push(ctx.db.prepare(`UPDATE prizes SET variants = ?, remaining = ? WHERE id = ? AND variants = ? AND ${guard}`).bind(JSON.stringify(next), cap, p.id, p.variants, ...gp));
      } else if (add) {
        // 只有待挑的籤（款式本來就沒扣）或沒款式的獎：直接加回張數
        writes.push(ctx.db.prepare(`UPDATE prizes SET remaining = remaining + ? WHERE id = ? AND ${guard}`).bind(add, p.id, ...gp));
      }
    }
    const res = await ctx.db.batch([
      logStmtIf(ctx, user, ev.id, action, mode === 'testEnd' ? { cleared: n, restock } : { count: n, restock }, guard, gp),
      // 每筆被清掉的紀錄各寫一行（在刪除之前，同一個交易）
      ctx.db
        .prepare(
          `INSERT INTO audit_log (space_id, time, actor_id, actor_name, event_id, action, detail, public)
           SELECT ?1, ?2, ?3, ?4, ?5, ?9, json_object('draw', json_object(
             'id', id, 'eventId', event_id, 'time', ${isoSql('time')}, 'discordId', discord_id, 'name', name,
             'prizeId', prize_id, 'tier', tier, 'prizeName', prize_name, 'message', message, 'variantId', variant_id), 'restock', json(?6)), ?10
           FROM draws WHERE event_id = ?5 AND (SELECT COUNT(*) FROM draws WHERE event_id = ?5) = ?7
             AND (SELECT COUNT(*) FROM draws WHERE event_id = ?5 AND variant_id = '?') = ?8
             AND (?9 = 'draws.reset.item' OR (SELECT test_mode FROM events WHERE id = ?5) = 1) ORDER BY time, id`,
        )
        .bind(ctx.space.id, ctx.now, user.id, user.name, ev.id, restock ? 'true' : 'false', n, pendingN, itemAction, mode === 'reset' ? 1 : 0),
      ...writes,
      ctx.db.prepare(`DELETE FROM draws WHERE event_id = ? AND ${guard}`).bind(ev.id, ...gp),
      // 關掉測試模式：放在刪除之後（guard 還要看得到 test_mode = 1）
      // 一定要真的清乾淨才關（讀到之後又有人抽，上面整批不做，這句也不做，重來）
      ...(mode === 'testEnd' ? [ctx.db.prepare('UPDATE events SET test_mode = 0 WHERE id = ?1 AND space_id = ?2 AND test_mode = 1 AND NOT EXISTS (SELECT 1 FROM draws WHERE event_id = ?1)').bind(ev.id, ctx.space.id)] : []),
      bumpStmt(ctx, ev.id),
      ctx.db.prepare('SELECT COUNT(*) AS n, (SELECT test_mode FROM events WHERE id = ?1) AS t FROM draws WHERE event_id = ?1').bind(ev.id),
    ]);
    const row = res[res.length - 1].results[0] as { n: number; t: number };
    if (!row.n && (mode !== 'testEnd' || !row.t)) return;
  }
  throw err('BUSY', '有人正在抽獎，請再試一次', 'conflict');
}

/* ---------------- 活動管理員 ---------------- */

export async function saveEventAdmin(ctx: Ctx, user: SessionUser, p: P) {
  const target = String(p.discordId || '').trim();
  if (!DISCORD_ID_RE.test(target)) throw err('BAD_REQUEST', 'Discord user ID 格式不正確');
  // 擁有者也可以被加入／移除（擁有者不再自動是每個活動的管理員）
  if (target === user.id && !isOwner(ctx, user)) throw err('BAD_REQUEST', '不能修改自己的權限');
  const canPrize = p.canPrize === true, canAccess = p.canAccess === true;
  const { ev, perms } = await requirePerm(ctx, user, p.eventId, 'access');
  const cur = await ctx.db
    .prepare('SELECT can_prize, can_access, temp_until FROM event_admins WHERE event_id = ?1 AND discord_id = ?2')
    .bind(ev.id, target)
    .first<{ can_prize: number; can_access: number; temp_until: number | null }>();
  const tempActive = !!cur && cur.temp_until !== null && cur.temp_until > ctx.now;
  // 擁有者臨時管理員期間不能改自己（要結束請用「結束臨時管理員」，才會留下公開紀錄）
  if (target === user.id && tempActive) throw err('BAD_REQUEST', '臨時管理員期間不能修改自己的權限，要結束請按「結束臨時管理員」');
  const row = cur && (cur.temp_until === null || tempActive) ? cur : null;
  const before = row ? { canPrize: !!row.can_prize, canAccess: !!row.can_access } : null;
  // 只能給予／拿掉「自己也擁有」的權限
  if (!!before?.canPrize !== canPrize && !perms.prize) throw err('FORBIDDEN', '你沒有獎項權限，不能給予或移除別人的獎項權限');
  const targetName = await userName(ctx, target);
  await ctx.db.batch([
    !canPrize && !canAccess
      ? ctx.db.prepare('DELETE FROM event_admins WHERE event_id = ? AND discord_id = ?').bind(ev.id, target)
      : ctx.db
          .prepare(
            `INSERT INTO event_admins (event_id, discord_id, name, can_prize, can_access, added_by, added_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT (event_id, discord_id) DO UPDATE SET can_prize = excluded.can_prize, can_access = excluded.can_access,
               -- 經由「設定管理員」存的一律是正式管理員（別人把臨時中的擁有者轉正、或過期的臨時列重新加入）；
               -- 擁有者臨時期間改自己已在上面擋掉
               temp_until = NULL`,
          )
          .bind(ev.id, target, targetName, canPrize ? 1 : 0, canAccess ? 1 : 0, user.id, ctx.now),
    logStmt(ctx, user, ev.id, 'eventAdmin.save', { target, targetName, before, after: { canPrize, canAccess } }),
    bumpStmt(ctx, ev.id),
  ]);
  return getEventAdminData(ctx, user, ev.id);
}

/* ---------------- 擁有者：臨時管理員 ---------------- */

/** 臨時管理員可以開多久（分鐘） */
export const TEMP_ADMIN_MINUTES = [30, 60, 120] as const;

/**
 * 擁有者在唯讀的活動裡暫時取得完整管理權限（只有擁有者能用）。會留下公開紀錄，時間到自動失效。
 * enable=false：提早結束（只刪臨時的那一列；正式管理員身分不受影響）
 */
export async function setTempAdmin(ctx: Ctx, user: SessionUser, p: P) {
  requireOwner(ctx, user);
  const ev = await requireEvent(ctx, p.eventId);
  await liveRoles(ctx, user, 'admin');
  const cur = await ctx.db
    .prepare('SELECT can_prize, can_access, temp_until FROM event_admins WHERE event_id = ? AND discord_id = ?')
    .bind(ev.id, user.id)
    .first<{ can_prize: number; can_access: number; temp_until: number | null }>();
  const name = await userName(ctx, user.id) || user.name;
  if (p.enable === true) {
    const minutes = Number(p.minutes);
    if (!(TEMP_ADMIN_MINUTES as readonly number[]).includes(minutes)) throw err('BAD_REQUEST', '時間只能選 30 分鐘、1 小時或 2 小時');
    if (cur && cur.temp_until === null) throw err('BAD_REQUEST', '你已經是這個活動的管理員，不需要臨時管理員');
    const until = ctx.now + minutes * 60_000;
    await ctx.db.batch([
      ctx.db
        .prepare(
          `INSERT INTO event_admins (event_id, discord_id, name, can_prize, can_access, added_by, added_at, temp_until) VALUES (?1, ?2, ?3, 1, 1, ?2, ?4, ?5)
           ON CONFLICT (event_id, discord_id) DO UPDATE SET can_prize = 1, can_access = 1, temp_until = ?5 WHERE temp_until IS NOT NULL`,
        )
        .bind(ev.id, user.id, name, ctx.now, until),
      logStmt(ctx, user, ev.id, 'eventAdmin.temp', { name, minutes, until: iso(until) }),
      bumpStmt(ctx, ev.id),
    ]);
  } else {
    if (!cur || cur.temp_until === null) throw err('BAD_REQUEST', '你沒有開臨時管理員');
    await ctx.db.batch([
      ctx.db.prepare('DELETE FROM event_admins WHERE event_id = ? AND discord_id = ? AND temp_until IS NOT NULL').bind(ev.id, user.id),
      logStmt(ctx, user, ev.id, 'eventAdmin.tempEnd', { name, early: cur.temp_until > ctx.now }),
      bumpStmt(ctx, ev.id),
    ]);
  }
  return getEventAdminData(ctx, user, ev.id);
}

/* ---------------- 擁有者 ---------------- */

async function spaceAdmins(ctx: Ctx, kind: string) {
  const rows = await ctx.db
    .prepare(
      `SELECT a.discord_id, COALESCE(u.name, a.name) AS name, a.can_prize, a.can_access FROM space_admins a
       LEFT JOIN users u ON u.space_id = a.space_id AND u.discord_id = a.discord_id WHERE a.space_id = ? AND a.kind = ? ORDER BY a.added_at, a.discord_id`,
    )
    .bind(ctx.space.id, kind)
    .all<{ discord_id: string; name: string; can_prize: number; can_access: number }>();
  return rows.results;
}

export async function getOwnerData(ctx: Ctx, user: SessionUser) {
  requireOwner(ctx, user);
  await liveRoles(ctx, user, 'admin');
  const events = (await ctx.db.prepare('SELECT id, name FROM events WHERE space_id = ? ORDER BY seq DESC').bind(ctx.space.id).all<{ id: string; name: string }>()).results;
  return {
    defaultAdmins: (await spaceAdmins(ctx, 'default')).map((r) => ({ discordId: r.discord_id, name: r.name, canPrize: !!r.can_prize, canAccess: !!r.can_access })),
    sessionAdmins: (await spaceAdmins(ctx, 'session')).map((r) => ({ discordId: r.discord_id, name: r.name })),
    eventCreators: (await spaceAdmins(ctx, 'creator')).map((r) => ({ discordId: r.discord_id, name: r.name })),
    busyStats: await busyStats(ctx, 48),
    users: await listUsers(ctx),
    events,
    logs: await readLogs(ctx, '1 = 1', [], 0),
  };
}

async function toggleSpaceRole(ctx: Ctx, user: SessionUser, kind: 'session' | 'creator', discordId: unknown, enabled: boolean, action: string, ownerMsg: string) {
  requireOwner(ctx, user);
  const target = String(discordId || '').trim();
  if (!DISCORD_ID_RE.test(target)) throw err('BAD_REQUEST', 'Discord user ID 格式不正確');
  if (target === ctx.space.ownerId) throw err('BAD_REQUEST', ownerMsg);
  await liveRoles(ctx, user, 'admin');
  const targetName = await userName(ctx, target);
  await ctx.db.batch([
    enabled
      ? ctx.db.prepare('INSERT OR IGNORE INTO space_admins (space_id, kind, discord_id, name, added_by, added_at) VALUES (?, ?, ?, ?, ?, ?)').bind(ctx.space.id, kind, target, targetName, user.id, ctx.now)
      : ctx.db.prepare('DELETE FROM space_admins WHERE space_id = ? AND kind = ? AND discord_id = ?').bind(ctx.space.id, kind, target),
    logStmt(ctx, user, '', action, { target, targetName, enabled }),
    // 升成活動建立者：手上沒用掉的一次權限作廢（不然之後被拿掉建立者，又會冒出一次權限）
    ...(kind === 'creator' && enabled ? [ctx.db.prepare('DELETE FROM create_grants WHERE space_id = ? AND discord_id = ?').bind(ctx.space.id, target)] : []),
  ]);
  return getOwnerData(ctx, user);
}

export const saveSessionAdmin = (ctx: Ctx, user: SessionUser, discordId: unknown, enabled: boolean) =>
  toggleSpaceRole(ctx, user, 'session', discordId, enabled, 'sessionAdmin.save', '擁有者本來就有這個權限，且不能被移除');

export const saveEventCreator = (ctx: Ctx, user: SessionUser, discordId: unknown, enabled: boolean) =>
  toggleSpaceRole(ctx, user, 'creator', discordId, enabled, 'eventCreator.save', '擁有者本來就能建立活動，且不能被移除');

export async function saveDefaultAdmin(ctx: Ctx, user: SessionUser, p: P) {
  requireOwner(ctx, user);
  const target = String(p.discordId || '').trim();
  if (!DISCORD_ID_RE.test(target)) throw err('BAD_REQUEST', 'Discord user ID 格式不正確');
  await liveRoles(ctx, user, 'admin');
  const canPrize = p.canPrize === true, canAccess = p.canAccess === true;
  const row = await ctx.db.prepare("SELECT can_prize, can_access FROM space_admins WHERE space_id = ? AND kind = 'default' AND discord_id = ?").bind(ctx.space.id, target).first<{ can_prize: number; can_access: number }>();
  const before = row ? { canPrize: !!row.can_prize, canAccess: !!row.can_access } : null;
  const targetName = await userName(ctx, target);
  await ctx.db.batch([
    !canPrize && !canAccess
      ? ctx.db.prepare("DELETE FROM space_admins WHERE space_id = ? AND kind = 'default' AND discord_id = ?").bind(ctx.space.id, target)
      : ctx.db
          .prepare(
            `INSERT INTO space_admins (space_id, kind, discord_id, name, can_prize, can_access, added_by, added_at) VALUES (?, 'default', ?, ?, ?, ?, ?, ?)
             ON CONFLICT (space_id, kind, discord_id) DO UPDATE SET can_prize = excluded.can_prize, can_access = excluded.can_access`,
          )
          .bind(ctx.space.id, target, targetName, canPrize ? 1 : 0, canAccess ? 1 : 0, user.id, ctx.now),
    logStmt(ctx, user, '', 'defaultAdmin.save', { target, targetName, before, after: { canPrize, canAccess } }),
  ]);
  return getOwnerData(ctx, user);
}

export async function createEvent(ctx: Ctx, user: SessionUser, p: P) {
  const access = await requireCreator(ctx, user);
  await liveRoles(ctx, user, 'admin');
  const f = validateEventFields(p);
  const roles = await cleanRoles(ctx, p.roles);
  const showToAll = p.showToAll === true;
  const openNow = p.openNow === true;
  const id = uuid();
  const once = access === 'once';
  const grant = once
    ? await ctx.db.prepare('SELECT granted_by FROM create_grants WHERE space_id = ? AND discord_id = ?').bind(ctx.space.id, user.id).first<{ granted_by: string }>()
    : null;
  const defaults = (await spaceAdmins(ctx, 'default')).filter((d) => d.discord_id !== user.id);
  const copied: Record<string, unknown>[] = [];
  // 一次性權限：建立和「用掉權限」在同一個 batch；同時按兩次只有一個會成功（其他句子都要活動真的建立了才寫）
  const grantCond = once ? ' WHERE EXISTS (SELECT 1 FROM create_grants WHERE space_id = ?2 AND discord_id = ?11)' : '';
  const made = 'EXISTS (SELECT 1 FROM events WHERE id = ?)';
  const stmts: D1PreparedStatement[] = [
    ctx.db
      .prepare(
        `INSERT INTO events (id, space_id, seq, name, description, cover_url, start_at, end_at, closed, allowed_roles, show_to_all, created_by, created_at)
         SELECT ?1, ?2, (SELECT COALESCE(MAX(seq), 0) + 1 FROM events WHERE space_id = ?2), ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12${grantCond}`,
      )
      // 預設「手動關閉」，建立時勾選才直接依活動時間開放
      .bind(id, ctx.space.id, f.name, f.description, f.coverUrl, f.startAt, f.endAt, openNow ? 0 : 1, JSON.stringify(roles), showToAll ? 1 : 0, user.id, ctx.now),
    ...rememberRolesStmts(ctx, roles, id),
  ];
  const addAdmin = (discordId: string, name: string, cp: boolean, ca: boolean) =>
    ctx.db
      .prepare(`INSERT INTO event_admins (event_id, discord_id, name, can_prize, can_access, added_by, added_at) SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${made}`)
      .bind(id, discordId, name, cp ? 1 : 0, ca ? 1 : 0, user.id, ctx.now, id);
  // 建立者（含擁有者）自動成為這個活動的完整管理員
  stmts.push(addAdmin(user.id, user.name, true, true));
  copied.push({ discordId: user.id, canPrize: true, canAccess: true, creator: true });
  for (const d of defaults) {
    stmts.push(addAdmin(d.discord_id, d.name, !!d.can_prize, !!d.can_access));
    copied.push({ discordId: d.discord_id, canPrize: !!d.can_prize, canAccess: !!d.can_access });
  }
  stmts.push(
    logStmtIf(ctx, user, id, 'event.create', {
      name: f.name, startAt: iso(f.startAt), endAt: iso(f.endAt), coverUrl: f.coverUrl, defaultAdmins: copied, roles, showToAll, openNow,
      ...(once ? { viaGrant: { grantedBy: grant?.granted_by || '' } } : {}),
    }, made, [id]),
  );
  if (once) stmts.push(ctx.db.prepare(`DELETE FROM create_grants WHERE space_id = ? AND discord_id = ? AND ${made}`).bind(ctx.space.id, user.id, id));
  const out = await ctx.db.batch(stmts);
  if (!out[0].meta.changes) throw err('FORBIDDEN', '你的建立次數已經用掉了，需要的話請活動建立者再給你一次');
  return { eventId: id };
}

/* ---------------- 一次性建立權限（活動建立者給別人） ---------------- */

export async function getCreateGrants(ctx: Ctx, user: SessionUser) {
  await requireFullCreator(ctx, user);
  await liveRoles(ctx, user, 'admin'); // 被踢出公會的建立者不能再看成員名單
  const rows = await ctx.db
    .prepare(
      `SELECT g.discord_id, COALESCE(u.name, g.name) AS name, g.granted_by, COALESCE(b.name, '') AS by_name, g.granted_at FROM create_grants g
       LEFT JOIN users u ON u.space_id = g.space_id AND u.discord_id = g.discord_id
       LEFT JOIN users b ON b.space_id = g.space_id AND b.discord_id = g.granted_by
       WHERE g.space_id = ? ORDER BY g.granted_at DESC`,
    )
    .bind(ctx.space.id)
    .all<{ discord_id: string; name: string; granted_by: string; by_name: string; granted_at: number }>();
  const full = new Set([ctx.space.ownerId, ...(await spaceAdmins(ctx, 'creator')).map((r) => r.discord_id)]);
  // 最近的給／收回／用掉紀錄（名單上的人用掉後就消失，這裡留著查）
  const logs = await ctx.db
    .prepare(
      `SELECT l.time, l.actor_id, l.actor_name, l.action, l.detail, COALESCE(e.name, '') AS event_name FROM audit_log l
       LEFT JOIN events e ON e.id = l.event_id
       WHERE l.space_id = ? AND l.action IN ('createGrant.save', 'event.create') AND (l.action = 'createGrant.save' OR l.detail LIKE '%"viaGrant"%')
       ORDER BY l.id DESC LIMIT 50`,
    )
    .bind(ctx.space.id)
    .all<{ time: number; actor_id: string; actor_name: string; action: string; detail: string; event_name: string }>();
  const ids: string[] = [];
  const hist = logs.results.map((l) => {
    let d: { target?: string; targetName?: string; enabled?: boolean; viaGrant?: { grantedBy?: string } } = {};
    try {
      d = JSON.parse(l.detail || '{}');
    } catch {
      /* 略過 */
    }
    if (l.action === 'event.create') {
      // 用掉：動作者是拿到權限的人
      const by = d.viaGrant?.grantedBy || '';
      ids.push(by);
      return { time: iso(l.time), kind: 'used' as const, byId: by, byName: '', targetId: l.actor_id, targetName: l.actor_name, eventName: l.event_name };
    }
    return { time: iso(l.time), kind: d.enabled ? ('grant' as const) : ('revoke' as const), byId: l.actor_id, byName: l.actor_name, targetId: d.target || '', targetName: d.targetName || '', eventName: '' };
  });
  ids.push(...hist.map((h) => h.targetId));
  const names = await userNames(ctx, ids);
  for (const h of hist) {
    h.byName = names[h.byId] || h.byName || h.byId;
    h.targetName = names[h.targetId] || h.targetName || h.targetId;
  }
  return {
    history: hist,
    grants: rows.results.map((r) => ({ discordId: r.discord_id, name: r.name, grantedBy: r.granted_by, grantedByName: r.by_name, grantedAt: iso(r.granted_at) })),
    // 本來就能建立活動的人不用給
    users: (await listUsers(ctx)).filter((u) => !full.has(u.discordId)),
  };
}

export async function saveCreateGrant(ctx: Ctx, user: SessionUser, discordId: unknown, enabled: boolean) {
  await requireFullCreator(ctx, user);
  const target = String(discordId || '').trim();
  if (!DISCORD_ID_RE.test(target)) throw err('BAD_REQUEST', 'Discord user ID 格式不正確');
  await liveRoles(ctx, user, 'admin');
  const targetName = await userName(ctx, target);
  if (enabled) {
    if (await canCreateEvents(ctx, { id: target })) throw err('BAD_REQUEST', '對方本來就是活動建立者，不需要給次數');
    if (await hasCreateGrant(ctx, target)) throw err('BAD_REQUEST', '對方已經有一次建立權限了，用掉之後才能再給');
    await ctx.db.batch([
      // 同時被升為活動建立者：寫入時再確認一次，不留下多餘的一次權限
      ctx.db
        .prepare("INSERT OR IGNORE INTO create_grants (space_id, discord_id, name, granted_by, granted_at) SELECT ?1, ?2, ?3, ?4, ?5 WHERE NOT EXISTS (SELECT 1 FROM space_admins WHERE space_id = ?1 AND kind = 'creator' AND discord_id = ?2)")
        .bind(ctx.space.id, target, targetName, user.id, ctx.now),
      // 兩人同時給：只有真的寫進去的那次留紀錄
      logStmtIf(ctx, user, '', 'createGrant.save', { target, targetName, enabled: true }, 'changes() > 0', []),
    ]);
  } else {
    if (!(await hasCreateGrant(ctx, target))) throw err('NOT_FOUND', '對方的建立權限已經用掉或被收回了');
    await ctx.db.batch([
      ctx.db.prepare('DELETE FROM create_grants WHERE space_id = ? AND discord_id = ?').bind(ctx.space.id, target),
      logStmtIf(ctx, user, '', 'createGrant.save', { target, targetName, enabled: false }, 'changes() > 0', []),
    ]);
  }
  return getCreateGrants(ctx, user);
}

/* ---------------- 登入憑證管理 ---------------- */

async function requireSessionManager(ctx: Ctx, user: SessionUser) {
  if (!(await canManageSessions(ctx, user))) throw err('FORBIDDEN', '你沒有管理登入憑證的權限');
  await liveRoles(ctx, user, 'admin');
}

export async function listSessions(ctx: Ctx, user: SessionUser) {
  await requireSessionManager(ctx, user);
  const rows = await ctx.db
    .prepare(
      `SELECT s.jti, s.discord_id, COALESCE(u.name, s.name) AS name, s.created_at, s.expires_at FROM sessions s
       LEFT JOIN users u ON u.space_id = s.space_id AND u.discord_id = s.discord_id
       WHERE s.space_id = ? AND s.revoked_at IS NULL AND s.expires_at > ? ORDER BY s.created_at DESC`,
    )
    .bind(ctx.space.id, ctx.now)
    .all<{ jti: string; discord_id: string; name: string; created_at: number; expires_at: number }>();
  const owner = isOwner(ctx, user);
  return rows.results.map((s) => {
    const isOwnerSession = s.discord_id === ctx.space.ownerId;
    return {
      jti: s.jti, discordId: s.discord_id, name: s.name, createdAt: iso(s.created_at), expiresAt: iso(s.expires_at),
      isOwner: isOwnerSession, isMine: s.jti === user.jti, canRevoke: !isOwnerSession || owner,
    };
  });
}

async function revokeMany(ctx: Ctx, user: SessionUser, jtis: string[], action: string, extra: Record<string, unknown> = {}) {
  if (!jtis.length) throw err('NOT_FOUND', '沒有可撤銷的有效登入（可能已過期或已撤銷）');
  const ph = jtis.map(() => '?').join(',');
  const rows = (
    await ctx.db
      .prepare(`SELECT jti, discord_id, name FROM sessions WHERE space_id = ? AND jti IN (${ph}) AND revoked_at IS NULL AND expires_at > ?`)
      .bind(ctx.space.id, ...jtis, ctx.now)
      .all<{ jti: string; discord_id: string; name: string }>()
  ).results;
  if (!rows.length) throw err('NOT_FOUND', '沒有可撤銷的有效登入（可能已過期或已撤銷）');
  const ids = rows.map((r) => r.jti);
  await ctx.db.batch([
    ctx.db
      .prepare(`UPDATE sessions SET revoked_at = ?, revoked_by = ?, token_enc = NULL WHERE space_id = ? AND jti IN (${ids.map(() => '?').join(',')}) AND revoked_at IS NULL`)
      .bind(ctx.now, user.id, ctx.space.id, ...ids),
    logStmt(ctx, user, '', action, { sessions: rows.map((r) => ({ jti: r.jti.slice(0, 8), discordId: r.discord_id, name: r.name })), ...extra }),
  ]);
}

export async function revokeSessionById(ctx: Ctx, user: SessionUser, jtiIn: unknown) {
  await requireSessionManager(ctx, user);
  const jti = String(jtiIn || '');
  const row = jti ? await ctx.db.prepare('SELECT discord_id FROM sessions WHERE space_id = ? AND jti = ?').bind(ctx.space.id, jti).first<{ discord_id: string }>() : null;
  if (!row) throw err('NOT_FOUND', '找不到這個登入憑證');
  if (row.discord_id === ctx.space.ownerId && !isOwner(ctx, user)) throw err('FORBIDDEN', '不能撤銷擁有者的登入');
  await revokeMany(ctx, user, [jti], 'session.revoke');
  return listSessions(ctx, user);
}

export async function revokeUserSessions(ctx: Ctx, user: SessionUser, discordIdIn: unknown) {
  await requireSessionManager(ctx, user);
  const discordId = String(discordIdIn || '');
  if (!DISCORD_ID_RE.test(discordId)) throw err('BAD_REQUEST', 'Discord user ID 格式不正確');
  if (discordId === ctx.space.ownerId && !isOwner(ctx, user)) throw err('FORBIDDEN', '不能撤銷擁有者的登入');
  const jtis = (
    await ctx.db.prepare('SELECT jti FROM sessions WHERE space_id = ? AND discord_id = ? AND revoked_at IS NULL AND expires_at > ?').bind(ctx.space.id, discordId, ctx.now).all<{ jti: string }>()
  ).results.map((r) => r.jti);
  await revokeMany(ctx, user, jtis, 'session.revokeUser', { target: discordId, targetName: await userName(ctx, discordId) });
  return listSessions(ctx, user);
}

/* ---------------- 圖片上傳票 ---------------- */

export const UPLOAD_KINDS = ['cover', 'prize', 'boxNet', 'ticket', 'seal', 'posterHead', 'boardBg', 'stageBg'];
const UPLOAD_TICKET_SEC = 600;

export function uploadConfigured(ctx: Ctx) {
  return !!(ctx.env.UPLOAD_URL && String(ctx.env.UPLOAD_SECRET || '').trim());
}

const uploadHits = new Map<string, number[]>();

/** eventId 空白代表「建立新活動時的封面」，只有能建立活動的人可以 */
export async function uploadTicket(ctx: Ctx, user: SessionUser, eventId: string, kind: unknown) {
  if (!UPLOAD_KINDS.includes(String(kind))) throw err('BAD_REQUEST', '不支援的圖片種類');
  let ev: EventRow | null = null;
  if (eventId) ev = (await requirePerm(ctx, user, eventId, 'prize')).ev;
  else {
    if (!(await createAccess(ctx, user))) throw err('FORBIDDEN', '只有能建立活動的人可以上傳');
    await liveRoles(ctx, user, 'admin'); // 已經不在伺服器的人不行（跟有 eventId 時一樣）
  }
  if (!uploadConfigured(ctx)) throw err('NOT_SETUP', '圖片上傳尚未設定');
  // 每人 10 分鐘 30 張（同一個 Worker 執行個體內的粗略限制；正式限流靠 Cloudflare 規則）
  const key = ctx.space.id + ':' + user.id;
  const hits = (uploadHits.get(key) || []).filter((t) => ctx.now - t < 600_000);
  if (hits.length >= 30) throw err('BUSY', '上傳太頻繁，請稍後再試', 'upload');
  hits.push(ctx.now);
  uploadHits.set(key, hits);
  const secret = String(ctx.env.UPLOAD_SECRET).trim();
  const payload = { v: 1, e: ev ? ev.id : '_new', k: String(kind), u: user.id, exp: Math.floor(ctx.now / 1000) + UPLOAD_TICKET_SEC, n: uuid(), f: await secretPrint(secret) };
  return { ticket: await signUploadTicket(secret, payload), uploadUrl: String(ctx.env.UPLOAD_URL) };
}

export { requireEvent };
