/* ------------------------------------------------------------------ */
/* 擁有者                                                               */
/* ------------------------------------------------------------------ */

function getOwnerData_(user) {
  requireOwner_(user);
  return {
    defaultAdmins: readRows_(SHEETS.DEFAULT_ADMINS).map(function (r) {
      return { discordId: r.discordId, name: userName_(r.discordId) || r.name, canPrize: r.canPrize === true, canAccess: r.canAccess === true };
    }),
    sessionAdmins: readRows_(SHEETS.SESSION_ADMINS).map(function (r) {
      return { discordId: r.discordId, name: userName_(r.discordId) || r.name };
    }),
    eventCreators: eventCreators_().map(function (r) {
      return { discordId: r.discordId, name: userName_(r.discordId) || r.name };
    }),
    busyStats: busyStats_(48),
    users: listUsers_(),
    events: readRows_(SHEETS.EVENTS).map(function (e) { return { id: e.id, name: e.name }; }).reverse(),
    logs: readLogs_(function () { return true; }, 0),
  };
}

/** 擁有者指派／移除全站登入管理員（擁有者本身寫死在 Config，不在這張表裡，也無法被移除） */
function saveSessionAdmin_(user, discordId, enabled) {
  requireOwner_(user);
  var target = String(discordId || '').trim();
  if (!DISCORD_ID_RE.test(target)) throw apiError_('BAD_REQUEST', 'Discord user ID 格式不正確');
  if (target === String(CONFIG.OWNER_DISCORD_ID)) throw apiError_('BAD_REQUEST', '擁有者本來就有這個權限，且不能被移除');
  return withLock_(function () {
    var row = findRow_(SHEETS.SESSION_ADMINS, function (r) { return r.discordId === target; });
    if (enabled && !row) {
      appendObject_(SHEETS.SESSION_ADMINS, { discordId: target, name: userName_(target), addedBy: user.id, addedAt: new Date() });
    } else if (!enabled && row) {
      getSheet_(SHEETS.SESSION_ADMINS).deleteRow(row._row);
      invalidateCache_();
    }
    log_(user, '', 'sessionAdmin.save', { target: target, targetName: userName_(target), enabled: enabled });
    return getOwnerData_(user);
  });
}

/** 擁有者指派／移除「活動建立者」：可以建立活動，建立的活動自動成為該活動的完整管理員 */
function saveEventCreator_(user, discordId, enabled) {
  requireOwner_(user);
  var target = String(discordId || '').trim();
  if (!DISCORD_ID_RE.test(target)) throw apiError_('BAD_REQUEST', 'Discord user ID 格式不正確');
  if (target === String(CONFIG.OWNER_DISCORD_ID)) throw apiError_('BAD_REQUEST', '擁有者本來就能建立活動，且不能被移除');
  return withLock_(function () {
    var list = eventCreators_().filter(function (r) { return r.discordId !== target; });
    if (enabled) list.push({ discordId: target, name: userName_(target) });
    PropertiesService.getScriptProperties().setProperty(EVENT_CREATORS_KEY, JSON.stringify(list));
    log_(user, '', 'eventCreator.save', { target: target, targetName: userName_(target), enabled: enabled });
    return getOwnerData_(user);
  });
}

function createEvent_(user, p) {
  requireCreator_(user);
  var fields = validateEventFields_(p);
  var roles = cleanRoles_(p.roles);
  var showToAll = p.showToAll === true;
  var openNow = p.openNow === true;
  return withLock_(function () {
    var id = Utilities.getUuid();
    appendObject_(SHEETS.EVENTS, {
      id: id, name: fields.name, description: fields.description, coverUrl: fields.coverUrl,
      // 預設「手動關閉」，建立時勾選才直接依活動時間開放
      startAt: fields.startAt, endAt: fields.endAt, closed: !openNow, allowedRoles: JSON.stringify(roles), showToAll: showToAll,
      createdBy: user.id, createdAt: new Date(),
    });
    rememberRoles_(roles);
    var copied = [];
    // 非擁有者建立的活動：建立者自動成為這個活動的完整管理員，才能繼續設定
    if (!isOwner_(user)) {
      appendObject_(SHEETS.EVENT_ADMINS, {
        eventId: id, discordId: user.id, name: user.name,
        canPrize: true, canAccess: true, addedBy: user.id, addedAt: new Date(),
      });
      copied.push({ discordId: user.id, canPrize: true, canAccess: true, creator: true });
    }
    readRows_(SHEETS.DEFAULT_ADMINS).forEach(function (d) {
      if (d.discordId === String(CONFIG.OWNER_DISCORD_ID) || d.discordId === user.id) return;
      appendObject_(SHEETS.EVENT_ADMINS, {
        eventId: id, discordId: d.discordId, name: userName_(d.discordId) || d.name,
        canPrize: d.canPrize === true, canAccess: d.canAccess === true, addedBy: user.id, addedAt: new Date(),
      });
      copied.push({ discordId: d.discordId, canPrize: d.canPrize === true, canAccess: d.canAccess === true });
    });
    log_(user, id, 'event.create', {
      name: fields.name, startAt: iso_(fields.startAt), endAt: iso_(fields.endAt), coverUrl: fields.coverUrl, defaultAdmins: copied,
      roles: roles, showToAll: showToAll, openNow: openNow,
    });
    return { eventId: id };
  });
}

function saveDefaultAdmin_(user, p) {
  requireOwner_(user);
  var target = String(p.discordId || '').trim();
  if (!DISCORD_ID_RE.test(target)) throw apiError_('BAD_REQUEST', 'Discord user ID 格式不正確');
  if (target === String(CONFIG.OWNER_DISCORD_ID)) throw apiError_('BAD_REQUEST', '擁有者本來就有全部權限');
  var canPrize = p.canPrize === true, canAccess = p.canAccess === true;

  return withLock_(function () {
    var row = findRow_(SHEETS.DEFAULT_ADMINS, function (r) { return r.discordId === target; });
    var before = row ? { canPrize: row.canPrize === true, canAccess: row.canAccess === true } : null;
    if (!canPrize && !canAccess) {
      if (row) { getSheet_(SHEETS.DEFAULT_ADMINS).deleteRow(row._row); invalidateCache_(); }
    } else if (row) {
      setCells_(SHEETS.DEFAULT_ADMINS, row._row, { canPrize: canPrize, canAccess: canAccess });
    } else {
      appendObject_(SHEETS.DEFAULT_ADMINS, { discordId: target, name: userName_(target), canPrize: canPrize, canAccess: canAccess, addedBy: user.id, addedAt: new Date() });
    }
    log_(user, '', 'defaultAdmin.save', { target: target, targetName: userName_(target), before: before, after: { canPrize: canPrize, canAccess: canAccess } });
    return getOwnerData_(user);
  });
}
