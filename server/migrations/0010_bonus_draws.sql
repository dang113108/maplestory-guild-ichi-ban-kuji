-- 全體加抽（預約）：at 起每人 +n；在 at 之前抽中 prizeIds 任一項的人不加（抽獎時從 draws 判斷，不存名單）
-- [{id, n, prizeIds, tiers, prizes, at, createdAt, byName, announce, key, revokedAt?, live?}]
ALTER TABLE events ADD COLUMN bonus_draws TEXT NOT NULL DEFAULT '[]';
