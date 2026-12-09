-- 擁有者不再自動是每個活動的管理員（改成：所有活動唯讀檢視，要改東西時可以開「臨時管理員」）
-- temp_until：臨時管理員到期時間；NULL = 一般管理員。過期的列視同不是管理員
ALTER TABLE event_admins ADD COLUMN temp_until INTEGER;
-- 擁有者自己建立的活動：照一般建立者的規則，補成這些活動的完整管理員（以前擁有者不需要列在名單上）
INSERT OR IGNORE INTO event_admins (event_id, discord_id, name, can_prize, can_access, added_by, added_at)
SELECT e.id, s.owner_id, COALESCE((SELECT u.name FROM users u WHERE u.space_id = s.id AND u.discord_id = s.owner_id), ''), 1, 1, s.owner_id, e.created_at
FROM events e JOIN spaces s ON s.id = e.space_id
WHERE e.created_by = s.owner_id;
