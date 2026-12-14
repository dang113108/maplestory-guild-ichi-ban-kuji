-- 測試模式：開著時只有管理員（含擁有者）進得去、能抽；一般人看到的跟「尚未開始」一樣。
-- 只能在還沒有人抽過時開，所以開著時的每一張籤都是測試抽的（關掉時預設清掉並放回）
ALTER TABLE events ADD COLUMN test_mode INTEGER NOT NULL DEFAULT 0;
