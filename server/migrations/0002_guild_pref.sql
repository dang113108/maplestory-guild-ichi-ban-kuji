-- 同時有多個公會身分組的人，自己選要代表哪個公會（只影響名字前的公會標示）
ALTER TABLE users ADD COLUMN guild_pref TEXT NOT NULL DEFAULT '';