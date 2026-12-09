/* ------------------------------------------------------------------ */
/* Discord 登入                                                         */
/* ------------------------------------------------------------------ */

function login_(p) {
  var code = String(p.code || '');
  var redirectUri = String(p.redirectUri || '');
  if (!code || code.length > 200) throw apiError_('BAD_REQUEST', '缺少授權碼');
  if (CONFIG.ALLOWED_REDIRECT_URIS.indexOf(redirectUri) < 0) throw apiError_('BAD_REQUEST', '不允許的導回網址');

  var secret = PropertiesService.getScriptProperties().getProperty('DISCORD_CLIENT_SECRET');
  if (!secret) throw apiError_('NOT_SETUP', '伺服器尚未設定 Discord Client Secret');

  // 1. 用授權碼換 access token
  var tokenRes = discordFetch_(DISCORD_API + '/oauth2/token', {
    method: 'post',
    contentType: 'application/x-www-form-urlencoded',
    payload: {
      client_id: CONFIG.DISCORD_CLIENT_ID,
      client_secret: secret,
      grant_type: 'authorization_code',
      code: code,
      redirect_uri: redirectUri,
    },
  });
  if (tokenRes.status !== 200 || !tokenRes.body.access_token) throw apiError_('AUTH_INVALID', 'Discord 登入失敗，請再試一次');
  var scopes = String(tokenRes.body.scope || '').split(' ');
  if (scopes.indexOf('guilds.members.read') < 0) throw apiError_('AUTH_INVALID', '請允許讀取伺服器成員資訊');
  var accessToken = tokenRes.body.access_token;

  // 2. 取得使用者資料
  var meRes = discordFetch_(DISCORD_API + '/users/@me', bearer_(accessToken));
  if (meRes.status !== 200 || !DISCORD_ID_RE.test(String(meRes.body.id))) throw apiError_('AUTH_INVALID', '無法取得 Discord 帳號資料');
  var du = meRes.body;
  if (MAINTENANCE && String(du.id) !== String(CONFIG.OWNER_DISCORD_ID)) throw apiError_('MAINTENANCE', MAINTENANCE_MSG);

  // 3. 必須是伺服器成員
  var member = fetchMember_(accessToken);
  if (member.status === 'not_member') throw apiError_('NOT_MEMBER', '你不是公會 Discord 伺服器的成員');
  if (member.status !== 'ok') throw apiError_('BUSY', '無法確認公會成員資格，請稍後再試', 'discord');

  var user = {
    id: String(du.id),
    name: clip_(cleanText_(member.nick || du.global_name || du.username), 64) || String(du.id),
    username: clip_(cleanText_(du.username), 64),
    avatar: avatarUrl_(du),
    roles: member.roles,
    jti: randomHex_(16),
  };
  var expiresAt = new Date(Date.now() + CONFIG.SESSION_HOURS * 3600 * 1000);
  user.exp = expiresAt.getTime();
  // 登入的所有寫入放在同一次鎖裡（原本分三次搶鎖，大家同時登入時會卡住正在抽獎的人）
  withLock_(function () {
    upsertUserInLock_(user);
    fixLegacyIdsInLock_(user.id);
    appendObject_(SHEETS.SESSIONS, { jti: user.jti, discordId: user.id, name: user.name, createdAt: new Date(), expiresAt: expiresAt });
    // 清掉開頭一段過期超過 1 天的舊紀錄，避免表越來越大（只刪最前面連續的一段）
    var cutoff = Date.now() - 24 * 3600 * 1000;
    var rows = readRows_(SHEETS.SESSIONS);
    var n = 0;
    while (n < rows.length && rows[n]._row === n + 2 && rows[n].expiresAt instanceof Date && rows[n].expiresAt.getTime() < cutoff) n++;
    if (n > 0) { getSheet_(SHEETS.SESSIONS).deleteRows(2, n); invalidateCache_(); }
  });

  // 暫存 Discord access token（每次登入各自一份），抽獎與管理操作時用來即時重新檢查
  CacheService.getScriptCache().put('dtok:' + user.jti, accessToken, Math.min(CONFIG.SESSION_HOURS, 6) * 3600);
  rememberRoles4Fallback_(user.jti, member.roles);

  return { token: signSession_(user), user: publicUser_(user) };
}

/** 讀取登入者在公會伺服器中的成員資料 → {status: ok|not_member|unavailable, roles, nick} */
function fetchMember_(accessToken, jti) {
  var res = discordFetch_(DISCORD_API + '/users/@me/guilds/' + CONFIG.GUILD_ID + '/member', bearer_(accessToken), jti);
  if (res.status === 200) {
    return {
      status: 'ok',
      nick: res.body.nick || '',
      roles: (res.body.roles || []).map(String).filter(function (r) { return DISCORD_ID_RE.test(r); }),
    };
  }
  if (res.status === 404) return { status: 'not_member' };
  if (res.status === 401) return { status: 'token_invalid' };
  return { status: 'unavailable' };
}

function bearer_(token) {
  return { headers: { Authorization: 'Bearer ' + token } };
}

/** 呼叫 Discord API；遇到 429 會依 retry_after 重試一次 */
function discordFetch_(url, opts, jti) {
  var options = Object.assign({ muteHttpExceptions: true, followRedirects: false }, opts);
  for (var attempt = 0; attempt < 2; attempt++) {
    var res = UrlFetchApp.fetch(url, options);
    var status = res.getResponseCode();
    var body = {};
    try { body = JSON.parse(res.getContentText()) || {}; } catch (e) { /* 非 JSON（例如 Cloudflare 錯誤頁） */ }
    if (status === 429) {
      var wait = Number(body.retry_after) || 1;
      // 短暫限流：等一下再試一次；要等很久就記下來，之後先不打擾 Discord
      if (attempt === 0 && wait <= 2) {
        Utilities.sleep(Math.max(0.2, wait) * 1000);
        continue;
      }
      noteDiscordLimit_(jti, body, res.getHeaders && res.getHeaders());
      console.warn('Discord 429 ' + url.replace(/\d{15,21}/g, '#') + ' retry_after=' + wait + (body.global ? ' global' : ''));
    }
    return { status: status, body: body };
  }
}

function avatarUrl_(du) {
  if (du.avatar && /^[a-zA-Z0-9_]+$/.test(du.avatar)) {
    return 'https://cdn.discordapp.com/avatars/' + du.id + '/' + du.avatar + '.png?size=64';
  }
  return 'https://cdn.discordapp.com/embed/avatars/0.png';
}

/** 呼叫端需已持有 withLock_ */
function upsertUserInLock_(user) {
  var row = findRow_(SHEETS.USERS, function (r) { return r.discordId === user.id; });
  var values = [user.id, user.name, user.username, user.avatar, new Date()];
  if (row) writeRow_(SHEETS.USERS, row._row, values);
  else appendRow_(SHEETS.USERS, values);
}
