/* ------------------------------------------------------------------ */
/* 共用常數：資料表、限流、各類動作清單、輸入長度上限
/* ------------------------------------------------------------------ */

var SHEETS = {
  USERS: { name: 'Users', headers: ['discordId', 'name', 'username', 'avatar', 'lastLogin'] },
  EVENTS: { name: 'Events', headers: ['id', 'name', 'description', 'coverUrl', 'startAt', 'endAt', 'closed', 'allowedRoles', 'createdBy', 'createdAt', 'theme', 'showToAll', 'drawsPerUser', 'extraDraws'] },
  EVENT_ADMINS: { name: 'EventAdmins', headers: ['eventId', 'discordId', 'name', 'canPrize', 'canAccess', 'addedBy', 'addedAt'] },
  DEFAULT_ADMINS: { name: 'DefaultAdmins', headers: ['discordId', 'name', 'canPrize', 'canAccess', 'addedBy', 'addedAt'] },
  PRIZES: { name: 'Prizes', headers: ['id', 'eventId', 'tier', 'name', 'remaining', 'imageUrl'] },
  DRAWS: { name: 'Draws', headers: ['id', 'eventId', 'time', 'discordId', 'name', 'prizeId', 'tier', 'prizeName', 'reqId'] },
  LOGS: { name: 'AuditLog', headers: ['time', 'actorId', 'actorName', 'eventId', 'action', 'detail'] },
  SESSIONS: { name: 'Sessions', headers: ['jti', 'discordId', 'name', 'createdAt', 'expiresAt', 'revokedAt', 'revokedBy'] },
  // 全站「登入管理員」：只有擁有者能指派，可管理擁有者以外的登入憑證
  SESSION_ADMINS: { name: 'SessionAdmins', headers: ['discordId', 'name', 'addedBy', 'addedAt'] },
};

var DISCORD_API = 'https://discord.com/api/v10';
var RATE = { loginPerMinute: 300, userPerMinute: 60, drawCooldownSec: 3 };

// 會改變資料的管理操作：執行前會確認操作者仍是 Discord 伺服器成員
var ADMIN_MUTATIONS = [
  'event.update', 'prize.save', 'prize.delete', 'prize.reorder', 'draw.delete', 'draws.reset',
  'event.setClosed', 'event.setRoles', 'event.setTheme', 'eventAdmin.save', 'event.create', 'defaultAdmin.save',
  'sessions.revoke', 'sessions.revokeUser', 'sessionAdmin.save', 'roles.forget', 'eventCreator.save',
  'event.setDrawsPerUser', 'draws.grant',
];

// 公開給所有參加者看的「公平性相關」變更紀錄
var PUBLIC_LOG_ACTIONS = [
  'event.update', 'event.close', 'event.reopen', 'event.setRoles', 'event.setDrawsPerUser', 'draws.grant',
  'prize.create', 'prize.update', 'prize.delete', 'prize.reorder', 'draw.delete', 'draw.redo', 'draws.reset', 'draws.reset.item',
];

// 需要確認操作者仍是伺服器成員的唯讀管理端點
var ADMIN_READS = ['event.adminData', 'logs.list', 'sessions.list', 'owner.data', 'guild.roles'];
var DISCORD_ID_RE = /^\d{15,21}$/;

// 活動外觀：每一項都是圖片網址，沒設定就用預設風格（規格見前端「外觀」頁）
var THEME_KEYS = ['boxNet', 'ticket', 'seal', 'posterHead', 'boardBg'];
var LIMITS = { name: 60, tier: 20, prizeName: 100, description: 1000, url: 500, roleLabel: 40, reason: 200, maxRoles: 20, maxPrizes: 100, maxRemaining: 100000, maxDraws: 100 };
