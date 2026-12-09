-- 抽到的人開籤之後才公開（中獎牆、獎池數量、公開紀錄）。沒開的話一段時間後自動公開
-- revealed_at：公開的時間；NULL = 還沒公開（只有本人和管理員看得到）
ALTER TABLE draws ADD COLUMN revealed_at INTEGER;
-- 這一抽是「重抽」時，被刪過幾次（公開時才寫「重抽結果」紀錄）；0 = 不是重抽
ALTER TABLE draws ADD COLUMN redo_times INTEGER NOT NULL DEFAULT 0;
-- 既有的紀錄都已經公開過
UPDATE draws SET revealed_at = time;
-- 還沒公開的籤（數量很少）
CREATE INDEX draws_held ON draws (event_id, time) WHERE revealed_at IS NULL;
