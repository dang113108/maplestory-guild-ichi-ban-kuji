# 新後端設計：多空間（公會／聯盟）＋ Cloudflare Worker + D1

狀態：定稿 v1（2026-12-08，經與 agy 三輪交互審查）。現有的 GAS 後端與 kuji 網站在新後端穩定前完全不動。

## 目標

1. 同時 150 人開抽，幾秒內全部抽完，不會超抽、不會多抽。
2. 一個網站、多個「空間」：每個空間綁一個 Discord 伺服器，各自有名字、LOGO、外觀、管理員、活動。
3. 空間由網址決定，畫面上沒有切換鈕：在聯盟網址看不出還有其他空間。
4. 現有功能全部保留（抽數、加抽、刪除重抽、全部重來、特效廣播、公開變更紀錄、登入憑證管理、圖片上傳…）。
5. 留在 Cloudflare 免費額度內（Workers 10 萬請求/日、CPU 10ms/請求；D1 讀 500 萬列/日、寫 10 萬列/日）。

## 空間

| 空間 | 網址 | Discord |
|---|---|---|
| 企鵝醉醺醺（聯盟） | penguin.common-cats-tail.fyi | 聯盟伺服器，獨立的 Discord App |
| 貓尾草（公會，之後搬） | kuji.common-cats-tail.fyi | 公會伺服器，現有的 Discord App |

- Worker 用請求的 Host 找空間；找不到回 404。
- 回傳 HTML 時依空間直接注入標題、OG 預覽、favicon、LOGO、配色、公會標示（`window.__SPACE__`），只注入「目前空間」的資料。
- Discord Client Secret 存成 wrangler secret（`DISCORD_SECRET_<空間代號>`）。伺服器 ID、身分組 ID 等識別碼只存在資料庫（migration 之外的 seed，不進 repo）。
- 隔離：
  - 全部主鍵用隨機 UUID（看不出有幾個活動）。
  - 資料存取層強制帶 space_id，每個查詢都限定空間（防止拿 A 空間身分讀寫 B 空間資料）。
  - 跨空間的憑證一律只回「請重新登入」；錯誤訊息不出現「公會」等字眼。
  - 管理員、活動建立者、登入管理員、忙碌統計、Discord 冷卻都依空間分開。
- 圖片走 img.common-cats-tail.fyi，物件路徑不含空間代號。

### 公會標示（聯盟限定）

- 名字前放公會 icon，名字用公會顏色；中獎牆標題旁一行小圖例。
- icon 圖檔由使用者提供，放在 repo 的靜態資源（中性檔名）。「身分組 → 公會、顏色、icon」的對應寫在資料庫 seed，沒有任何設定或上傳介面。
- 抽獎時依抽獎者當下的身分組記下公會代號（存在 draws）；沒有公會身分組時用中性樣式。

## 架構

```
瀏覽器 ──► penguin.common-cats-tail.fyi
             ├─ /assets/*  靜態資源直接回（不進 Worker、不計請求數）
             ├─ HTML       Worker 注入空間設定
             └─ /api/*     Worker
                             ├─ D1：所有資料
                             └─ Cache API：活動公開資料（依版本號）
圖片 ──► img.common-cats-tail.fyi（現有 kuji-img Worker + R2）
```

- 靜態資源設定只讓 HTML 與 /api 進 Worker（不全域開 run_worker_first）。
- 過渡期 docs/（GitHub Pages、GAS 版）凍結不動；新前端建置到獨立目錄。

## 抽獎（重點）

不建「每張籤一列」的表，直接在獎品上依剩餘張數加權挑選：每張剩下的籤機率相同，與現在 GAS 版的規則一樣。總張數 = 剩餘 + 已抽筆數。

一次抽獎 = 一個 D1 batch（單一交易，依序執行，全部成功或全部不做）。Worker 先產生 drawId 與 52 位元的密碼學亂數 r：

1. `UPDATE prizes SET remaining = remaining - 1, last_draw_id = drawId`，目標是「累計剩餘張數 > r mod 總剩餘」的第一個獎品，並同時要求：活動開放中、這個人已抽 < 可抽、這個 reqId 沒用過。任何條件不符 → 0 列。
2. `INSERT INTO draws SELECT ... FROM prizes WHERE last_draw_id = drawId`：第 1 步沒扣到庫存，這裡就寫不進任何東西。
3. 寫 audit_log、活動版本號 +1：都加上「這筆 draw 存在」的條件。

- 第 2 步 0 列時，再讀一次判斷原因：賣完／活動未開放／抽數用完／同一個 reqId 已抽過（回傳那一次的結果）。
- 挑選與扣庫存在同一個敘述裡完成，沒有「先讀後寫」的空窗（GAS 版超抽 bug 的根本原因）。
- 每次只讀寫這個活動的獎品列（通常 5～20 列）。
- reqId 必填（格式不符回 400）；draws 有 UNIQUE(event_id, user_id, req_id)。
- 可抽次數（全體 + 個人加抽）在 SQL 內由資料表計算，不信任 Worker 傳入。
- 前端「人多自動重試、同一個 reqId 重送」照舊。

## 自動更新與快取

- 每個活動有版本號：有人抽、留言、管理員改東西就 +1。
- 前端預設每 60 秒自動更新（使用者決定），分頁在背景時暫停；後端可回傳建議間隔（pollMs）。
- `event.get` 帶前端手上的版本號：沒變只回 `{unchanged: true}`。
- 有變：公開資料（獎品、中獎牆、公開紀錄第一頁）以「活動＋版本號」的合成 GET 網址放 Cache API，大家共用；個人資料（我的籤、剩幾抽）走索引另外查。公開紀錄維持分頁。
- `event.get` 不做任何 Discord 查詢。

## 登入、身分組、安全

- Discord OAuth（`identify guilds.members.read`），Worker 處理回呼並簽發憑證。
- 憑證放 HttpOnly; Secure; SameSite=Lax cookie（JS 拿不到）；所有非 GET 請求檢查 Origin。網站憑證效期 ≤ 7 天。
- OAuth state 由伺服器簽章（含 space_id、nonce、5 分鐘效期），並綁 HttpOnly cookie。
- Discord access token 用 AES-256-GCM（隨機 IV，AAD = space_id:user_id:jti）加密存 D1；不存 refresh token；登出／撤銷時清除。
- 身分組快取存在 D1（sessions／users 欄位），取代 GAS 的 CacheService：
  - 開頁時（`auth.me`）若超過 5～10 分鐘沒確認就先刷新；抽獎時在這個時間內直接用，開抽瞬間幾乎不打 Discord。
  - Discord 限流或掛掉時，一般抽獎可沿用上次確認的身分組，最多 15～20 分鐘（原本 1 小時）。
  - 管理操作：確認後快取 5 分鐘；Discord 限流或掛掉時最多再沿用 5 分鐘（距上次確認合計 ≤ 10 分鐘），再久就回「忙碌」。開抽尖峰最容易遇到限流，也是管理員最需要能救火（暫停活動、補抽、刪錯）的時候。
  - Discord 回報不是成員／token 失效 → 立刻失效、要求重新登入。
- 限流：靠 Cloudflare 免費的速率限制規則＋抽獎本身的冪等與抽數限制，不在每個請求都寫 D1。

## 資料表（D1）

| 表 | 用途 |
|---|---|
| spaces | 代號、網址、名稱、伺服器 ID、Discord Client ID、擁有者、外觀與 LOGO、公會標示對應 |
| users | 每個空間的使用者（暱稱、頭像、最後登入、身分組快取、確認時間） |
| sessions | 登入憑證（可撤銷、加密的 Discord token、Discord 冷卻） |
| events | 活動（space_id、version、抽數設定） |
| prizes | 獎品（remaining、排序、last_draw_id） |
| draws | 抽獎紀錄（留言、公會代號、reqId） |
| event_admins / space_roles | 管理員、預設管理員、建立者、登入管理員、記住的身分組 |
| audit_log | 操作紀錄；SQLite trigger 擋掉 UPDATE／DELETE，連手動 SQL 都改不了 |

- 從第一天就用 `wrangler d1 migrations` 管理表結構。

## 維運

- **備份**：定期 `wrangler d1 export`，並至少演練一次還原到測試資料庫（D1 的回溯是整個資料庫一起，不能只還原單一空間）。
- **手動修資料**（使用者不直接改資料，需要時由 Claude 處理）：先備份 → 先在本機驗證 → 在交易裡先確認影響列數 → 補寫 audit_log。常用的才做成後台功能。
- **壓測**：獨立的測試資料庫與測試網址，不在正式開抽當天做。
  - 第一階段用假身分壓 150～300 人同時抽：零超抽、零多抽、零幽靈紀錄、CPU < 10ms。
  - 第二階段模擬 Discord 限流時的降級與重試。

## 實作細節（第三輪審查補充）

- **靜態資源**：`/assets/*` 不進 Worker；HTML 由 Worker 從 `env.ASSETS` 取樣板後注入。HTML 回應不可被 CDN 不分 Host 快取。注入 JSON 時跳脫 `<`。
- **抽獎 SQL**：
  - 加權子查詢一定要 `remaining > 0`；視窗函數與外層用同一組確定性排序（sort, id）；總剩餘 > 0 才挑。
  - prizes 加 `CHECK (remaining >= 0)`。
  - r 用非負 52 位元整數（不經過 JS 32 位元位元運算）。
  - 版本號與 audit_log 的條件用「draws 裡有這個 drawId」。
- **時間**：全部存 UTC 毫秒整數；開放條件 `closed = 0 AND start_at <= now AND now < end_at`。now 由 Worker 傳入，同一個請求（含失敗原因判斷）共用同一個 now。
- **同一個 reqId 同時兩次**：D1 依序執行，後到的通常在第 1 句就 0 列 → 回放。萬一撞到 UNIQUE 而整批回滾，Worker 捕捉後查該 reqId 的紀錄回放；查不到才當錯誤。
- **快取快照**：快取未命中時，版本號與公開資料在同一個 batch 讀取，用讀到的版本號當快取鍵。活動結束或關閉後，pollMs 拉長。
- **機密**（全部是 wrangler secret）：
  - 各空間的 `DISCORD_SECRET_<代號>`
  - `TOKEN_ENC_KEY`（AES-GCM 用）
  - cookie／OAuth state 的簽章金鑰
- **Cookie**：用 `__Host-` 前綴，效期 = min(7 天, Discord token 剩餘效期)。
- **Discord 429**：Worker 不 sleep 重試，記下冷卻時間後直接降級或回忙碌。
- **audit_log**：
  - 不對 draws 設外鍵（刪除重抽、全部重來會刪 draws）。
  - 匯入時用 `INSERT OR IGNORE`，不用 `INSERT OR REPLACE`（底層是 DELETE，會被 trigger 擋）。
  - 舊資料沒有 reqId 的抽獎紀錄，用 `migrated:<原ID>`。

## 搬家（貓尾草）

切換順序：GAS 改唯讀 → 匯出試算表 → 冪等、分批匯入 D1 → 自動對帳（每個活動的總張數、剩餘、抽獎筆數、紀錄筆數）→ kuji 網址改指到新後端 → GAS 寫入永久停用。

## 步驟

1. 本文件（設計）✅
2. 新後端：TypeScript Worker + D1，先在本機（wrangler dev）把所有 API 做完，移植現有後端測試 ✅（`server/`，`npm test` 159 項；本機 workerd + D1 60 人同時抽驗證）
3. 壓測：部署到測試網址，150 人同時抽，與 GAS 比較 ✅（2026-12-08，penguin-test）
   - 150 人各抽 1：2.3 秒全部完成，0 錯誤（GAS：最久 162 秒、30 人失敗）
   - 299 人搶 100 張：3.3 秒；150 人各抽 3：4.6 秒，0 錯誤
   - 299 人各抽 3 搶 600 張（極端）：13 秒，過程中 93 次「人潮擁擠」由自動重試吸收
   - 每一輪對帳：零超抽、零多抽、零幽靈紀錄、零負庫存
   - 第一輪發現每次抽獎與資料庫來回約 11 趟、找空間的錯誤沒接住 → 改成 3 趟、空間放記憶體後才達到上面的數字
4. 前端：依空間換名字／LOGO／配色／favicon、公會標示、API 改走同網域 cookie
5. 聯盟空間上線：建立聯盟的 Discord App、設定 secret、綁網域
6. 穩定後依「搬家」流程搬貓尾草

部署（`wrangler deploy`、`wrangler d1`、`wrangler secret`）由使用者執行，Claude 提供指令。
