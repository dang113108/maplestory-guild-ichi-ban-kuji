-- 建立權限頁的紀錄：依空間＋動作找最近 50 筆（原本要掃整個空間的操作紀錄，每一抽都會寫一筆）
CREATE INDEX IF NOT EXISTS audit_space_action ON audit_log (space_id, action, id);