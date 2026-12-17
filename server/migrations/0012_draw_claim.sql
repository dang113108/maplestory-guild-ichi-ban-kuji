-- 領獎狀態（每張籤）：'' = 還沒領、'sent' = 已寄出、'done' = 已領。只有管理員能改，只記在管理紀錄
ALTER TABLE draws ADD COLUMN claim TEXT NOT NULL DEFAULT '';
ALTER TABLE draws ADD COLUMN claim_at INTEGER;
ALTER TABLE draws ADD COLUMN claim_by TEXT NOT NULL DEFAULT '';
