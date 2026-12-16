-- 加抽祝賀訊息（每個活動自訂）：{useDefault, lines}。'{}' = 只用預設訊息
ALTER TABLE events ADD COLUMN gift_msgs TEXT NOT NULL DEFAULT '{}';
