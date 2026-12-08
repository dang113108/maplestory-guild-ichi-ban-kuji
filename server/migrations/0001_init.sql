-- 一番賞（多空間）資料表。時間一律是 UTC 毫秒整數；布林是 0/1。
-- 每個表都帶 space_id（或能經由 event_id 對應到空間），所有查詢都要限定空間。

-- 空間：一個 Discord 伺服器一個空間，由網址（host）決定
CREATE TABLE spaces (
  id          TEXT PRIMARY KEY,          -- 隨機 UUID
  code        TEXT NOT NULL UNIQUE,      -- 代號（對應 wrangler secret DISCORD_SECRET_<CODE>），只用在伺服器端
  host        TEXT NOT NULL UNIQUE,      -- 例：penguin.common-cats-tail.fyi
  name        TEXT NOT NULL,
  guild_id    TEXT NOT NULL,             -- Discord 伺服器 ID
  client_id   TEXT NOT NULL,             -- Discord App Client ID
  owner_id    TEXT NOT NULL,             -- 擁有者 Discord ID
  config      TEXT NOT NULL DEFAULT '{}' -- 外觀、LOGO、favicon、公會標示 {guildTags:[{roleId,key,label,color,icon}]}
);

CREATE TABLE users (
  space_id    TEXT NOT NULL,
  discord_id  TEXT NOT NULL,
  name        TEXT NOT NULL,
  username    TEXT NOT NULL DEFAULT '',
  avatar      TEXT NOT NULL DEFAULT '',
  last_login  INTEGER NOT NULL,
  PRIMARY KEY (space_id, discord_id)
);

-- 登入憑證（可撤銷）。Discord access token 以 AES-GCM 加密存放，身分組快取也在這裡
CREATE TABLE sessions (
  jti              TEXT PRIMARY KEY,
  space_id         TEXT NOT NULL,
  discord_id       TEXT NOT NULL,
  name             TEXT NOT NULL,
  created_at       INTEGER NOT NULL,
  expires_at       INTEGER NOT NULL,
  revoked_at       INTEGER,
  revoked_by       TEXT,
  token_enc        TEXT,                 -- base64(iv || ciphertext)；登出／撤銷時清除
  roles            TEXT NOT NULL DEFAULT '[]',
  roles_checked_at INTEGER NOT NULL DEFAULT 0,
  cooldown_until   INTEGER NOT NULL DEFAULT 0  -- Discord 限流時，這個時間前不再問
);
CREATE INDEX sessions_user ON sessions (space_id, discord_id);

-- 空間層級的角色：default＝預設管理員（新活動自動加入）、creator＝活動建立者、session＝登入管理員
CREATE TABLE space_admins (
  space_id    TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('default', 'creator', 'session')),
  discord_id  TEXT NOT NULL,
  name        TEXT NOT NULL DEFAULT '',
  can_prize   INTEGER NOT NULL DEFAULT 0,
  can_access  INTEGER NOT NULL DEFAULT 0,
  added_by    TEXT NOT NULL,
  added_at    INTEGER NOT NULL,
  PRIMARY KEY (space_id, kind, discord_id)
);

-- 記住用過的 Discord 身分組（ID ↔ 名稱），建立活動時可直接勾選
CREATE TABLE saved_roles (
  space_id    TEXT NOT NULL,
  role_id     TEXT NOT NULL,
  label       TEXT NOT NULL,
  used_at     INTEGER NOT NULL,
  PRIMARY KEY (space_id, role_id)
);

CREATE TABLE events (
  id             TEXT PRIMARY KEY,
  space_id       TEXT NOT NULL,
  seq            INTEGER NOT NULL,       -- 空間內的流水號（依建立順序）
  name           TEXT NOT NULL,
  description    TEXT NOT NULL DEFAULT '',
  cover_url      TEXT NOT NULL DEFAULT '',
  start_at       INTEGER NOT NULL,
  end_at         INTEGER NOT NULL,
  closed         INTEGER NOT NULL DEFAULT 1,
  allowed_roles  TEXT NOT NULL DEFAULT '[]',
  show_to_all    INTEGER NOT NULL DEFAULT 0,
  draws_per_user INTEGER NOT NULL DEFAULT 1,
  extra_draws    TEXT NOT NULL DEFAULT '{}',  -- {discordId: {n, name}}
  theme          TEXT NOT NULL DEFAULT '{}',
  created_by     TEXT NOT NULL,
  created_at     INTEGER NOT NULL,
  version        INTEGER NOT NULL DEFAULT 1   -- 有人抽、留言、管理員改東西就 +1（自動更新與快取用）
);
CREATE INDEX events_space ON events (space_id, start_at);

CREATE TABLE event_admins (
  event_id    TEXT NOT NULL,
  discord_id  TEXT NOT NULL,
  name        TEXT NOT NULL DEFAULT '',
  can_prize   INTEGER NOT NULL DEFAULT 0,
  can_access  INTEGER NOT NULL DEFAULT 0,
  added_by    TEXT NOT NULL,
  added_at    INTEGER NOT NULL,
  PRIMARY KEY (event_id, discord_id)
);

-- 獎品：張數只存「剩餘」，總張數 = 剩餘 + 已抽筆數。抽獎直接在這裡依剩餘張數加權挑選
CREATE TABLE prizes (
  id            TEXT PRIMARY KEY,
  event_id      TEXT NOT NULL,
  sort          INTEGER NOT NULL,        -- 顯示順序（越前面越大獎）
  tier          TEXT NOT NULL,
  name          TEXT NOT NULL,
  remaining     INTEGER NOT NULL CHECK (remaining >= 0),
  image_url     TEXT NOT NULL DEFAULT '',
  last_draw_id  TEXT                     -- 抽獎交易用：第 1 句標記、第 2 句依此寫入 draws
);
CREATE INDEX prizes_event ON prizes (event_id, sort);

CREATE TABLE draws (
  id          TEXT PRIMARY KEY,
  space_id    TEXT NOT NULL,
  event_id    TEXT NOT NULL,
  time        INTEGER NOT NULL,
  discord_id  TEXT NOT NULL,
  name        TEXT NOT NULL,
  prize_id    TEXT NOT NULL,
  tier        TEXT NOT NULL,
  prize_name  TEXT NOT NULL,
  req_id      TEXT NOT NULL,
  guild_tag   TEXT NOT NULL DEFAULT '',  -- 抽獎當下的公會代號（聯盟用）
  message     TEXT NOT NULL DEFAULT '',  -- 抽完時的留言（特效廣播）
  message_at  INTEGER,
  UNIQUE (event_id, discord_id, req_id)
);
CREATE INDEX draws_event ON draws (event_id, time);
CREATE INDEX draws_user ON draws (space_id, discord_id);

-- 操作紀錄：只能新增。trigger 擋掉 UPDATE／DELETE，連手動 SQL 都改不了
CREATE TABLE audit_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  space_id    TEXT NOT NULL,
  time        INTEGER NOT NULL,
  actor_id    TEXT NOT NULL,
  actor_name  TEXT NOT NULL,
  event_id    TEXT NOT NULL DEFAULT '',
  action      TEXT NOT NULL,
  detail      TEXT NOT NULL DEFAULT '{}',
  public      INTEGER NOT NULL DEFAULT 0  -- 公開變更紀錄（所有參加者看得到）
);
CREATE INDEX audit_event ON audit_log (space_id, event_id, id);
CREATE INDEX audit_public ON audit_log (space_id, event_id, public, id);
CREATE INDEX audit_action ON audit_log (space_id, event_id, action);
CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
-- INSERT OR REPLACE 蓋掉舊列時不一定會觸發 DELETE trigger，所以新增時就擋掉重複的 id
CREATE TRIGGER audit_log_no_replace BEFORE INSERT ON audit_log
WHEN NEW.id IS NOT NULL AND EXISTS (SELECT 1 FROM audit_log WHERE id = NEW.id)
BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;

-- 「忙碌」統計（每小時、每種原因幾次），只在忙碌時寫
CREATE TABLE busy_stats (
  space_id  TEXT NOT NULL,
  hour      TEXT NOT NULL,   -- yyyyMMddHH（台北時間）
  reason    TEXT NOT NULL,
  n         INTEGER NOT NULL,
  PRIMARY KEY (space_id, hour, reason)
);
