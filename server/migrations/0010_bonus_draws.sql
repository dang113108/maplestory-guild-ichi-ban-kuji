-- 全體加抽：一次給一批人加抽，可排除當下已抽中指定獎項的人（排除名單在發放時固定）
-- [{id, n, prizeIds, tiers, excluded: [{id, name}], at, byId, byName, revokedAt?}]
ALTER TABLE events ADD COLUMN bonus_draws TEXT NOT NULL DEFAULT '[]';
