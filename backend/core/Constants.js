/* ------------------------------------------------------------------ */
/* 共用常數：資料表、限流、各類動作清單、輸入長度上限
/* ------------------------------------------------------------------ */

/** 維護模式：true 時只有擁有者能登入、使用網站，其他人一律看到 MAINTENANCE_MSG */
var MAINTENANCE = true;
var MAINTENANCE_MSG = '網站維護中，暫時無法登入';

var SHEETS = {
  USERS: { name: 'Users', headers: ['discordId', 'name', 'username', 'avatar', 'lastLogin'] },
  EVENTS: { name: 'Events', headers: ['id', 'name', 'description', 'coverUrl', 'startAt', 'endAt', 'closed', 'allowedRoles', 'createdBy', 'createdAt', 'theme', 'showToAll', 'drawsPerUser', 'extraDraws'] },
  EVENT_ADMINS: { name: 'EventAdmins', headers: ['eventId', 'discordId', 'name', 'canPrize', 'canAccess', 'addedBy', 'addedAt'] },
  DEFAULT_ADMINS: { name: 'DefaultAdmins', headers: ['discordId', 'name', 'canPrize', 'canAccess', 'addedBy', 'addedAt'] },
  PRIZES: { name: 'Prizes', headers: ['id', 'eventId', 'tier', 'name', 'remaining', 'imageUrl', 'variants', 'sp', 'hidden', 'choose', 'perDraw', 'distinct', 'teaser'] },
  DRAWS: { name: 'Draws', headers: ['id', 'eventId', 'time', 'discordId', 'name', 'prizeId', 'tier', 'prizeName', 'reqId', 'message', 'messageAt', 'variantId', 'variantImg'] },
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
  'event.setDrawsPerUser', 'draws.grant', 'draw.clearMessage',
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
var THEME_KEYS = ['boxNet', 'ticket', 'seal', 'posterHead', 'stageBg', 'boardBg'];
var LIMITS = { name: 60, tier: 20, prizeName: 100, description: 1000, url: 500, roleLabel: 40, reason: 200, maxRoles: 20, maxPrizes: 100, maxRemaining: 100000, maxDraws: 100, message: 40, maxVariants: 20, maxPerDraw: 10, variantName: 30 };

// 抽完之後幾分鐘內可以留言（只有開籤畫面有留言框，這是後端的保險）
var MESSAGE_WINDOW_MIN = 30;
// 特效廣播：留言最多 3 行，一行 40 個寬度單位（中文 5、半形 3）＝8 個中文字或 13 個英數字
var BCAST_MSG_LINES = 3;
var BCAST_LINE_UNITS = 40;
var BCAST_WIDE_UNITS = 5;
var BCAST_NARROW_UNITS = 3;
