-- 獎項款式與各種設定（規格：design/prize-variants.md）
-- variants：[{id, imageUrl, remaining, teaserUrl?, name?}]，空陣列 = 沒有款式
ALTER TABLE prizes ADD COLUMN variants TEXT NOT NULL DEFAULT '[]';
ALTER TABLE prizes ADD COLUMN sp INTEGER NOT NULL DEFAULT 0;          -- SP 賞（固定排最後）
ALTER TABLE prizes ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;      -- 抽到前不公開款式
ALTER TABLE prizes ADD COLUMN teaser INTEGER NOT NULL DEFAULT 0;      -- 不公開時仍顯示問號／預覽
ALTER TABLE prizes ADD COLUMN choose INTEGER NOT NULL DEFAULT 0;      -- 抽到的人當場挑款式
ALTER TABLE prizes ADD COLUMN per_draw INTEGER NOT NULL DEFAULT 1;    -- 一張籤給幾個
ALTER TABLE prizes ADD COLUMN is_distinct INTEGER NOT NULL DEFAULT 0; -- 一張籤的多個不能同款

-- 抽到的款式：逗號分隔的款式 id（一張多個時可重複）；'?' = 還沒定（待挑或待隨機）；'' = 沒有款式
ALTER TABLE draws ADD COLUMN variant_id TEXT NOT NULL DEFAULT '';
-- 抽到那幾款的圖（空白分隔，快照）
ALTER TABLE draws ADD COLUMN variant_img TEXT NOT NULL DEFAULT '';

-- 待定款式的籤（數量很少）：算待挑張數、找過期的待挑都靠它
CREATE INDEX draws_pending ON draws (event_id, prize_id) WHERE variant_id = '?';
