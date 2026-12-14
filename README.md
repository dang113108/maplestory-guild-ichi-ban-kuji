# 公會一番賞

給 Discord 社群用的線上一番賞抽獎網站：用 Discord 登入、依身分組決定誰能抽、3D 籤箱、中獎牆、特效廣播、公開操作紀錄。

同一套程式可以同時跑好幾個「空間」（例如一個公會、一個聯盟），每個空間有自己的網址、Discord 伺服器、名稱、LOGO、配色、管理員和活動。空間由網址決定，畫面上看不出還有其他空間。

全部跑在 Cloudflare 免費方案上（Workers + D1 + Durable Objects + R2）。

## 架構

```
瀏覽器 ──► 你的網址（例：kuji.example.com）
             ├─ /assets/*  靜態檔（前端建置結果，不進 Worker）
             ├─ HTML       Worker 依網址注入空間設定（名稱、LOGO、配色）
             ├─ /auth/*    Discord 登入
             └─ /api/*     Worker ─► D1 資料庫
                                  └► Durable Object（即時推播）
圖片 ──► img.example.com（另一個 Worker + R2，管理員上傳的圖片）
```

| 資料夾 | 內容 | 說明 |
|---|---|---|
| `server/` | 主程式 Worker（TypeScript）＋ D1 資料表 | [server/README.md](server/README.md) |
| `frontend/` | 前端（React + Vite），建置後由 `server/` 的 Worker 一起部署 | [frontend/README.md](frontend/README.md) |
| `worker/` | 圖片上傳 Worker（R2），可不裝 | [worker/README.md](worker/README.md) |
| `brand/` | 各空間的 favicon、公會小圖示原始檔 | |
| `scripts/` | 建置時寫入版本號的小腳本 | |
| `design/` | 設計文件與待辦 | |
| `backend/`、`docs/` | **舊架構（Google Apps Script + GitHub Pages），已不採用**，只留作紀錄，不用看也不用部署 | |

## 在 Cloudflare 架站

### 需要準備

- Cloudflare 帳號，並把**你的網域**加進 Cloudflare（DNS 由 Cloudflare 管理）。自訂網址只能綁在這個帳號管理的網域上。
- Node.js 24（至少 22.18；後端測試直接執行 .ts 檔）。
- 一個 Discord 伺服器（不用管理權限：開「開發者模式」就能複製伺服器 ID 和身分組 ID，見下方第 2 步）。

以下指令都在 Windows PowerShell 下測過；macOS／Linux 把 `npx.cmd`、`npm.cmd` 換成 `npx`、`npm` 即可。

### 1. 安裝

```powershell
git clone <這個 repo> kuji
cd kuji\frontend; npm install
cd ..\server;   npm install
npx wrangler login          # 開瀏覽器登入 Cloudflare
```

### 2. 建 Discord App（每個空間一個）

1. 到 <https://discord.com/developers/applications> → New Application。
2. **OAuth2** 頁：
   - 記下 **Client ID**、按 Reset Secret 拿到 **Client Secret**。
   - Redirects 加上 `https://<你的網址>/auth/callback`（例：`https://kuji.example.com/auth/callback`）。
3. 不需要 Bot。登入時會要求 `identify` 和 `guilds.members.read` 權限，用來確認是不是伺服器成員、有哪些身分組。

Discord 裡開「開發者模式」（使用者設定 → 進階），之後就能在伺服器、身分組、使用者上按右鍵「複製 ID」。不用管理權限：身分組在任何成員的個人資料上就看得到（右鍵那個身分組）。

### 3. 建資料庫

```powershell
cd server
npx wrangler d1 create kuji
```

把輸出的 `database_id` 貼到 `server/wrangler.toml` 的 `[[d1_databases]]`。然後建立資料表：

```powershell
npx wrangler d1 migrations apply kuji --remote
```

### 4. 改 `server/wrangler.toml`

這份設定是原作者的，要換成你的：

| 欄位 | 改成 |
|---|---|
| `routes` | 你的網址，例：`[{ pattern = "kuji.example.com", custom_domain = true }]`。多個空間就列多個 |
| `database_id` | 上一步拿到的 |
| `[vars] UPLOAD_URL` | 圖片 Worker 的網址；不裝圖片上傳就刪掉這行 |
| `[env.test]` 整段 | 原作者的壓測環境，**直接刪掉** |

`custom_domain = true` 會在部署時自動幫你建好 DNS 和憑證。

### 5. 設定機密

每一行執行後貼上值（不會顯示、不會進 git）：

```powershell
# 登入憑證的簽章金鑰：隨機 64 字以上
npx wrangler secret put SESSION_SECRET
# 加密 Discord token 的金鑰：32 bytes 的 base64
npx wrangler secret put TOKEN_ENC_KEY
# 各空間的 Discord Client Secret，<代號> 用大寫，對應下一步的 code
npx wrangler secret put DISCORD_SECRET_<代號>
```

產生隨機值（PowerShell）：

```powershell
# SESSION_SECRET
$b = New-Object byte[] 48; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b)
# TOKEN_ENC_KEY
$b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b)
```

### 6. 建立空間

空間直接寫在資料庫裡，沒有設定介面。寫一個 `server/seed-mine.sql`（`seed*.sql` 已在 `.gitignore`，不會被 commit）：

```sql
INSERT INTO spaces (id, code, host, name, guild_id, client_id, owner_id, config) VALUES (
  'a3f1c2d4-0000-4000-8000-000000000001',  -- 隨便一個 UUID
  'mine',                                   -- 代號，對應 DISCORD_SECRET_MINE
  'kuji.example.com',                       -- 網址（不含 https://）
  '我的公會',                                -- 短名稱
  '111111111111111111',                     -- Discord 伺服器 ID
  '222222222222222222',                     -- Discord App 的 Client ID
  '333333333333333333',                     -- 擁有者（你自己）的 Discord 使用者 ID
  '{"title":"我的公會一番賞","org":"我的公會","seal":["我的","公會"],"theme":"kraft","themeColor":"#c49663","description":"我的公會的一番賞抽獎"}'
);
```

```powershell
npx wrangler d1 execute kuji --remote --file seed-mine.sql
```

`config` 可用的欄位（都可省略）：

| 欄位 | 說明 |
|---|---|
| `title` | 網頁標題 |
| `org` | 主辦單位全名（頁尾、海報） |
| `seal` | 報頭印章，兩行各兩個字 |
| `theme` | 配色：`kraft`（牛皮紙紅金）或 `frost`（冰藍） |
| `themeColor` | 手機瀏覽器網址列顏色 |
| `description` | 分享連結的預覽說明 |
| `icons` | `{"ico":"/brand/a/favicon.ico","png32":"…","png180":"…"}`，見 [frontend/README.md](frontend/README.md) 的「換 LOGO」 |
| `guildTags` | 聯盟用：依身分組在名字前顯示公會小圖示，`[{"roleId":"…","key":"cat","label":"貓尾草","color":"#6b7b2a","icon":"/guild/cat.png"}]` |
| `maintenance` | `true` 時只有擁有者能登入 |

改了空間設定後，Worker 最多 60 秒內生效。

### 7. 建置、部署

```powershell
cd ..\frontend; npm run build:app      # 輸出到 frontend/dist-app
cd ..\server;   npx wrangler deploy --env=""
```

`--env=""` 是因為 wrangler.toml 裡有環境設定時，要明確指定部署最上層的正式設定。

打開 `https://<你的網址>`，用 Discord 登入。擁有者（seed 裡的 `owner_id`）可以建立活動、設定預設管理員、管理登入憑證。

確認版本：`https://<你的網址>/api/version` 會回傳這次部署的 commit。

### 8.（可選）圖片上傳

不裝的話，管理員還是可以貼圖片網址，只是不能在後台上傳、裁切、去背。要裝的話照 [worker/README.md](worker/README.md)。

## 之後更新

```powershell
git pull
cd server; npx wrangler d1 migrations apply kuji --remote   # 有新的 migrations 才需要
cd ..\frontend; npm run build:app
cd ..\server; npx wrangler deploy --env=""
```

## 費用

照預設設定都在免費額度內：Workers 每天 10 萬次請求、D1 每天讀 500 萬列／寫 10 萬列、Durable Objects（SQLite）免費方案可用。150 人同時開抽實測約 2～3 秒抽完。

超過 Workers 免費額度時，請求會直接失敗、不會扣款。R2（圖片）有自動扣款的風險，已用硬上限擋住，詳見 [worker/README.md](worker/README.md)。建議在 Cloudflare 後台 → Billing → Notifications 設帳單提醒。

## 本機開發

不用架後端，前端有假資料模式：

```powershell
cd frontend; npm run dev
# 開 http://localhost:5173/?mock
```

細節見 [frontend/README.md](frontend/README.md)。後端測試：`cd server; npm test`。
