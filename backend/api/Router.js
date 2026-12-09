/**
 * 公會一番賞 — 後端 API（多活動版）
 *
 * 部署成 Web App（以擁有者身分執行、任何人皆可存取），前端用 POST 呼叫。
 * 使用者用 Discord OAuth2 登入，登入成功後由本程式簽發 session token（HMAC 簽章），
 * 之後每個請求都驗這個 token，不相信前端傳來的任何身分或權限資訊。
 *
 * 權限模型：
 *   擁有者（CONFIG.OWNER_DISCORD_ID）：建立活動、設定預設管理員、看全部 log；所有活動擁有全部權限
 *   活動管理員（每個活動各自設定，兩種權限互相獨立）：
 *     canPrize  獎項權限：編輯活動資訊、獎品、刪除抽獎紀錄
 *     canAccess 權限管理：設定可參加身分組、指派／移除管理員、手動開關活動、查看 log
 *
 * Log（AuditLog 表）只會新增，本程式不提供任何修改或刪除 log 的功能。
 */

/* ------------------------------------------------------------------ */
/* HTTP 入口                                                           */
/* ------------------------------------------------------------------ */

function doGet() {
  return json_({ ok: true, message: '公會一番賞 API 運作中' });
}

function doPost(e) {
  try {
    var raw = (e && e.postData && e.postData.contents) || '{}';
    if (raw.length > 20000) throw apiError_('BAD_REQUEST', '請求過大');
    var req = JSON.parse(raw);
    if (!req || typeof req !== 'object') throw apiError_('BAD_REQUEST', '格式錯誤');
    var p = req.payload && typeof req.payload === 'object' ? req.payload : {};

    var data;
    if (req.action === 'login') {
      // 未登入端點：全站每分鐘上限，避免被灌爆 UrlFetch 配額或讓 Discord 限流
      rateLimit_('login', RATE.loginPerMinute, 60, '登入人數過多，請稍後再試', 'login-limit');
      data = login_(p);
    } else {
      var user = verifySession_(req.token);
      // AUTH_ 開頭：前端會登出並在登入頁顯示訊息
      if (MAINTENANCE && !isOwner_(user)) throw apiError_('AUTH_MAINTENANCE', MAINTENANCE_MSG);
      rateLimit_('u:' + user.id, RATE.userPerMinute, 60, '操作太頻繁，請稍後再試', 'user-limit');
      var action = String(req.action || '');
      if (ADMIN_MUTATIONS.indexOf(action) >= 0 || ADMIN_READS.indexOf(action) >= 0) ensureStillMember_(user);
      data = route_(action, p, user);
    }
    return json_({ ok: true, data: data });
  } catch (err) {
    var code = err && err.code ? err.code : 'ERROR';
    // Google 服務本身過載（試算表逾時、呼叫次數過多等）：前端會對「重試也安全」的操作自動重試
    if (code === 'ERROR' && /too many|timed out|temporarily unavailable|service error|try again|rate limit|exceeded/i.test(String(err && err.message))) {
      console.warn(err && err.message);
      noteBusy_('google');
      return json_({ ok: false, code: 'OVERLOADED', reason: 'google', error: '人潮擁擠，請稍後再試' });
    }
    if (code === 'ERROR') {
      console.error(err && err.stack ? err.stack : err);
      return json_({ ok: false, code: code, error: '系統錯誤，請稍後再試' });
    }
    if (code === 'BUSY') noteBusy_(err.reason || 'other');
    return json_({ ok: false, code: code, reason: err.reason || undefined, error: String(err.message) });
  }
}

function route_(action, p, user) {
  switch (action) {
    // 一般使用者
    case 'me': return { user: publicUser_(user), isOwner: isOwner_(user), canManageSessions: canManageSessions_(user), canCreateEvents: canCreateEvents_(user), uploadEnabled: uploadConfigured_() };
    case 'upload.ticket': return uploadTicket_(user, p.eventId ? String(p.eventId) : '', p.kind);
    case 'logout': return logoutSession_(user);

    // 登入憑證管理（擁有者；或任一活動的權限管理員，但不能動擁有者的憑證）
    case 'sessions.list': return listSessions_(user);
    case 'sessions.revoke': return revokeSessionById_(user, p.jti);
    case 'sessions.revokeUser': return revokeUserSessions_(user, p.discordId);
    case 'events.list': return listEvents_(user, p.page);
    case 'event.get': return getEvent_(user, p.eventId);
    case 'event.draw': return drawEvent_(user, p.eventId, p.reqId);
    case 'draw.message': return postDrawMessage_(user, p.eventId, p.drawId, p.message);
    case 'draw.chooseVariant': return chooseVariant_(user, p.eventId, p.drawId, p.variantIds !== undefined ? p.variantIds : p.variantId);
    case 'draw.clearMessage': return clearDrawMessage_(user, p.eventId, p.drawId);
    case 'event.publicLog': return getPublicLogPage_(user, p.eventId, p.offset);

    // 活動管理（權限在各函式內檢查）
    case 'event.adminData': return getEventAdminData_(user, p.eventId);
    case 'event.update': return updateEvent_(user, p);
    case 'prize.save': return savePrize_(user, p);
    case 'prize.delete': return deletePrize_(user, p.eventId, p.prizeId);
    case 'draw.delete': return deleteDraw_(user, p.eventId, p.drawId, p.restock === true, p.reason);
    case 'prize.reorder': return reorderPrizes_(user, p.eventId, p.order);
    case 'draws.reset': return resetDraws_(user, p.eventId, p.restock === true);
    case 'event.setClosed': return setEventClosed_(user, p.eventId, p.closed === true);
    case 'event.setRoles': return setEventRoles_(user, p.eventId, p.roles, p.showToAll);
    case 'event.setDrawsPerUser': return setDrawsPerUser_(user, p.eventId, p.n);
    case 'draws.grant': return grantDraws_(user, p.eventId, p.discordId, p.n, p.name);
    case 'guild.roles': requireCreator_(user); return { roles: guildRoles_(), saved: savedRoles_() };
    case 'roles.forget': return forgetRole_(user, p.id, p.eventId);
    case 'event.setTheme': return setEventTheme_(user, p.eventId, p.theme);
    case 'eventAdmin.save': return saveEventAdmin_(user, p);
    case 'logs.list': return listLogs_(user, p.eventId, p.offset, p.filter);

    // 擁有者
    case 'owner.data': return getOwnerData_(user);
    case 'event.create': return createEvent_(user, p);
    case 'defaultAdmin.save': return saveDefaultAdmin_(user, p);
    case 'sessionAdmin.save': return saveSessionAdmin_(user, p.discordId, p.enabled === true);
    case 'eventCreator.save': return saveEventCreator_(user, p.discordId, p.enabled === true);
  }
  throw apiError_('BAD_REQUEST', '未知的動作');
}
