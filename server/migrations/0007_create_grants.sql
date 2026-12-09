-- 一次性的「建立活動」權限：活動建立者（含擁有者）可以給某人一次，建立一個活動後就用掉（刪除這列），可以再給
CREATE TABLE create_grants (
  space_id    TEXT NOT NULL,
  discord_id  TEXT NOT NULL,
  name        TEXT NOT NULL DEFAULT '',
  granted_by  TEXT NOT NULL,
  granted_at  INTEGER NOT NULL,
  PRIMARY KEY (space_id, discord_id)
);
