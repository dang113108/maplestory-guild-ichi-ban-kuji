/* API 動作分派。身分一律由 cookie 驗證，不相信前端傳來的身分或權限 */
import type { Ctx, SessionUser } from './context.ts';
import * as A from './admin.ts';
import { blockedByMaintenance, canManageSessions, createAccess, currentUser, isOwner, liveRoles, logout, MAINTENANCE_MSG, requireCreator, rolesForDisplay } from './auth.ts';
import * as E from './events.ts';
import { noteBusy } from './log.ts';
import { guildChoices, guildTagOf } from './models.ts';
import { ApiError, err } from './util.ts';
import { rateLimit } from './ratelimit.ts';
import { notifyAfter } from './realtime.ts';

type P = Record<string, unknown>;

/**
 * 公會標示：可選的公會、目前代表哪個、是否自己選過（多個公會的人沒選過時，前端會請他選）。
 * 沒有任何公會身分組的人：可以先暫選一個（temp）；之後拿到公會身分組，就換成那個並通知一次（switched）。
 */
async function guildInfo(ctx: Ctx, user: SessionUser, roles: string[]) {
  const all = (ctx.space.config.guildTags || []).map((g) => g.key);
  if (!all.length) return {};
  const own = guildChoices(ctx, roles);
  const row = await ctx.db.prepare('SELECT guild_pref FROM users WHERE space_id = ? AND discord_id = ?').bind(ctx.space.id, user.id).first<{ guild_pref: string }>();
  const pref = row?.guild_pref || '';
  if (!own.length) {
    const chosen = all.includes(pref);
    return { guild: { choices: all, current: chosen ? pref : '', chosen, temp: true } };
  }
  if (pref && !own.includes(pref)) {
    // 之前選的（暫選的、或身分組被拿掉了）已經不是自己的公會：清掉，換成正確的，通知一次
    await ctx.db.prepare("UPDATE users SET guild_pref = '' WHERE space_id = ? AND discord_id = ?").bind(ctx.space.id, user.id).run();
    const now = guildTagOf(ctx, roles);
    return { guild: { choices: own, current: now, chosen: false, switched: now } };
  }
  const chosen = own.includes(pref);
  return { guild: { choices: own, current: chosen ? pref : guildTagOf(ctx, roles), chosen } };
}

async function chooseGuild(ctx: Ctx, user: SessionUser, keyIn: unknown) {
  const key = String(keyIn || '');
  let roles = user.roles;
  try {
    roles = await liveRoles(ctx, user, 'me');
  } catch (e) {
    if ((e as ApiError).code !== 'BUSY') throw e;
  }
  // 有公會身分組：只能選自己的；一個都沒有：可以暫選任何一個
  const own = guildChoices(ctx, roles);
  const allowed = own.length ? own : (ctx.space.config.guildTags || []).map((g) => g.key);
  if (!allowed.includes(key)) throw err('BAD_REQUEST', own.length ? '你沒有這個公會的身分組' : '沒有這個公會');
  await ctx.db.prepare('UPDATE users SET guild_pref = ? WHERE space_id = ? AND discord_id = ?').bind(key, ctx.space.id, user.id).run();
  return guildInfo(ctx, user, roles);
}

export async function route(ctx: Ctx, user: SessionUser, action: string, p: P): Promise<unknown> {
  switch (action) {
    case 'me': {
      // 開頁時順便確認身分組（超過一段時間沒確認才問 Discord），之後抽獎就不必再問
      let roles = user.roles;
      try {
        roles = await rolesForDisplay(ctx, user, 'me');
      } catch (e) {
        if ((e as ApiError).code !== 'BUSY') throw e;
      }
      return {
        ...(await guildInfo(ctx, user, roles)),
        user: { id: user.id, name: user.name, avatar: user.avatar },
        isOwner: isOwner(ctx, user),
        canManageSessions: await canManageSessions(ctx, user),
        ...(await (async () => {
          const a = await createAccess(ctx, user);
          // createOnce：只有別人給的一次；canGrantCreate：活動建立者，可以給別人一次
          return { canCreateEvents: !!a, createOnce: a === 'once', canGrantCreate: a === 'full' };
        })()),
        uploadEnabled: A.uploadConfigured(ctx),
      };
    }
    case 'guild.choose': return chooseGuild(ctx, user, p.key);
    case 'upload.ticket': return A.uploadTicket(ctx, user, p.eventId ? String(p.eventId) : '', p.kind);
    case 'logout': return logout(ctx, user);

    case 'sessions.list': return A.listSessions(ctx, user);
    case 'sessions.revoke': return A.revokeSessionById(ctx, user, p.jti);
    case 'sessions.revokeUser': return A.revokeUserSessions(ctx, user, p.discordId);

    case 'events.list': return E.listEvents(ctx, user, p.page, p.filter);
    case 'event.get': return E.getEvent(ctx, user, p.eventId, p.version);
    case 'event.draw': return E.drawEvent(ctx, user, p.eventId, p.reqId);
    case 'draw.reveal': return E.revealDraw(ctx, user, p.eventId, p.drawId);
    case 'draw.message': return E.postDrawMessage(ctx, user, p.eventId, p.drawId, p.message);
    case 'draw.chooseVariant': return E.chooseVariant(ctx, user, p.eventId, p.drawId, p.variantIds !== undefined ? p.variantIds : p.variantId);
    case 'event.publicLog': return E.getPublicLogPage(ctx, user, p.eventId, p.offset);

    case 'draws.claim': return A.setDrawClaim(ctx, user, p.eventId, p.drawIds, p.state);
    case 'draw.clearMessage': return A.clearDrawMessage(ctx, user, p.eventId, p.drawId);
    case 'event.adminData': return A.getEventAdminData(ctx, user, p.eventId);
    case 'event.update': return A.updateEvent(ctx, user, p);
    case 'prize.save': return A.savePrize(ctx, user, p);
    case 'prize.delete': return A.deletePrize(ctx, user, p.eventId, p.prizeId);
    case 'draw.delete': return A.deleteDraw(ctx, user, p.eventId, p.drawId, p.restock === true, p.reason);
    case 'prize.reorder': return A.reorderPrizes(ctx, user, p.eventId, p.order);
    case 'draws.reset': return A.resetDraws(ctx, user, p.eventId, p.restock === true);
    case 'event.setClosed': return A.setEventClosed(ctx, user, p.eventId, p.closed === true);
    case 'event.openNow': return A.openEventNow(ctx, user, p.eventId);
    case 'event.setTestMode': return A.setEventTestMode(ctx, user, p.eventId, p.on === true, p.clear !== false);
    case 'event.setRoles': return A.setEventRoles(ctx, user, p.eventId, p.roles, p.showToAll);
    case 'event.setDrawsPerUser': return A.setDrawsPerUser(ctx, user, p.eventId, p.n);
    case 'draws.grant': return A.grantDraws(ctx, user, p.eventId, p.discordId, p.n, p.name);
    case 'draws.grantMany': return A.grantDrawsMany(ctx, user, p.eventId, p.items);
    case 'draws.bonus': return A.grantBonus(ctx, user, p.eventId, p);
    case 'draws.bonusAnnounce': return A.setBonusAnnounce(ctx, user, p.eventId, p.roundId, p.on);
    case 'draws.bonusRevoke': return A.revokeBonus(ctx, user, p.eventId, p.roundId);
    case 'event.setGiftMsgs': return A.setGiftMsgs(ctx, user, p.eventId, p.off, p.lines);
    case 'guild.roles':
      await requireCreator(ctx, user);
      return { roles: await A.guildRoles(ctx), saved: await A.savedRoles(ctx) };
    case 'roles.forget': return A.forgetRole(ctx, user, p.id, p.eventId);
    case 'event.setTheme': return A.setEventTheme(ctx, user, p.eventId, p.theme);
    case 'eventAdmin.save': return A.saveEventAdmin(ctx, user, p);
    case 'owner.tempAdmin': return A.setTempAdmin(ctx, user, p);
    case 'logs.list': return A.listLogs(ctx, user, p.eventId, p.offset, p.filter);

    case 'owner.data': return A.getOwnerData(ctx, user);
    case 'event.create': return A.createEvent(ctx, user, p);
    case 'defaultAdmin.save': return A.saveDefaultAdmin(ctx, user, p);
    case 'sessionAdmin.save': return A.saveSessionAdmin(ctx, user, p.discordId, p.enabled === true);
    case 'eventCreator.save': return A.saveEventCreator(ctx, user, p.discordId, p.enabled === true);
    case 'createGrants.list': return A.getCreateGrants(ctx, user);
    case 'createGrant.save': return A.saveCreateGrant(ctx, user, p.discordId, p.enabled === true);
  }
  throw err('BAD_REQUEST', '未知的動作');
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });

/** POST /api：{ action, payload } → { ok, data } 或 { ok: false, code, error } */
export async function handleApi(ctx: Ctx, req: Request): Promise<Response> {
  try {
    if (req.method !== 'POST') throw err('BAD_REQUEST', '格式錯誤');
    // 只接受同網站送出的請求（cookie 是 SameSite=Lax，這裡再擋一次跨站 POST）
    const origin = req.headers.get('Origin');
    if (origin !== `https://${ctx.space.host}`) throw err('FORBIDDEN', '來源不正確');
    const raw = await req.text();
    if (raw.length > 20000) throw err('BAD_REQUEST', '請求過大');
    let body: { action?: unknown; payload?: unknown };
    try {
      body = JSON.parse(raw || '{}');
    } catch {
      throw err('BAD_REQUEST', '格式錯誤');
    }
    if (!body || typeof body !== 'object') throw err('BAD_REQUEST', '格式錯誤');
    const p = (body.payload && typeof body.payload === 'object' ? body.payload : {}) as P;
    const user = await currentUser(ctx, req);
    // AUTH_ 開頭：前端會登出並在登入頁顯示訊息
    if (blockedByMaintenance(ctx, user.id)) throw err('AUTH_MAINTENANCE', MAINTENANCE_MSG);
    await rateLimit(ctx, 'user', user.id);
    const action = String(body.action || '');
    const data = await route(ctx, user, action, p);
    notifyAfter(ctx, action, p.eventId, data);
    return json({ ok: true, data });
  } catch (e) {
    if (e instanceof ApiError) {
      if (e.code === 'BUSY' && e.reason !== 'user-limit' && e.reason !== 'cooldown') await noteBusy(ctx, e.reason || 'other');
      return json({ ok: false, code: e.code, reason: e.reason, error: e.message });
    }
    const msg = String((e as Error)?.message || e);
    // D1 過載或暫時性錯誤：前端會對「重試也安全」的操作自動重試
    if (/overloaded|too many|timed? ?out|temporarily|reset because|network connection lost|try again/i.test(msg)) {
      // 資料庫已經過載：不再寫忙碌統計（避免雪上加霜），只留在 Worker 日誌
      console.warn('db busy:', msg);
      return json({ ok: false, code: 'OVERLOADED', reason: 'db', error: '人潮擁擠，請稍後再試' });
    }
    console.error((e as Error)?.stack || e);
    return json({ ok: false, code: 'ERROR', error: '系統錯誤，請稍後再試' });
  }
}
