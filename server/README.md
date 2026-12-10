# 主程式 Worker（Cloudflare Worker + D1）

網站的後端：Discord 登入、活動、抽獎、管理後台 API，並負責回傳前端的 HTML（依網址注入空間設定）。前端建置結果（`../frontend/dist-app`）跟著這個 Worker 一起部署。

第一次架站請看最外層的 [README.md](../README.md)。

## 程式

| 檔案 | 內容 |
|---|---|
| `src/index.ts` | 入口：依 Host 找空間 → `/auth`、`/api`、HTML（注入空間設定）、favicon |
| `src/context.ts` | 環境變數、空間設定的型別，讀取空間 |
| `src/auth.ts` | Discord OAuth 登入、登入憑證（cookie）、身分組快取與重新確認 |
| `src/discord.ts` | 呼叫 Discord API（含限流冷卻） |
| `src/crypto.ts` | 簽章、Discord token 加密、圖片上傳票 |
| `src/router.ts` | `/api` 的 action 分派 |
| `src/events.ts` | 一般成員：活動列表、活動頁、抽獎、留言 |
| `src/admin.ts` | 管理：活動設定、獎品、管理員、權限、紀錄、擁有者功能 |
| `src/variants.ts` | 獎品款式（抽中後選款式） |
| `src/models.ts` | 權限判斷、資料轉成 API 回傳格式 |
| `src/log.ts` | 操作紀錄（只能新增，資料庫 trigger 擋掉修改與刪除） |
| `src/realtime.ts`、`src/room.ts` | 即時推播（每個活動一個 Durable Object，WebSocket） |
| `src/ratelimit.ts` | 每人請求頻率限制（Workers Rate Limiting） |
| `migrations/` | D1 資料表，依序套用 |
| `test/` | 測試（Node 內建的 SQLite 模擬 D1） |
| `loadtest/` | 壓力測試工具（要另外架測試環境才用得到） |
| `scripts/gas-import.ts` | 從舊 GAS 版的試算表匯入活動，**只有從舊架構搬家才需要** |

抽獎的設計（如何保證不超抽、不多抽）見 [design/alliance-backend.md](../design/alliance-backend.md)。

## 指令

```powershell
npm test                     # 全部測試
npm run typecheck            # 型別檢查
npx wrangler deploy --env="" # 部署（先在 ../frontend 跑 npm run build:app）
```

## 資料表變更

新增 `migrations/000N_說明.sql`（已經套用過的檔案不要改），然後：

```powershell
npx wrangler d1 migrations apply kuji --remote
```

先部署程式、還是先套 migration，看改動是否相容；一般是新增欄位或索引時先套 migration 再部署。

## 機密與設定

機密用 `npx wrangler secret put <名稱>` 設定，不放在 `wrangler.toml`：

| 名稱 | 說明 |
|---|---|
| `SESSION_SECRET` | 登入憑證與 OAuth state 的簽章金鑰（64 字以上的隨機字串） |
| `TOKEN_ENC_KEY` | 加密存放 Discord access token 的 AES-256 金鑰（32 bytes 的 base64） |
| `DISCORD_SECRET_<代號>` | 各空間 Discord App 的 Client Secret，代號是 `spaces.code` 的大寫 |
| `UPLOAD_SECRET` | 簽發圖片上傳票，要跟圖片 Worker（`../worker`）設一樣的值；不裝圖片上傳就不用 |

`wrangler.toml` 的 `[vars]`：

| 名稱 | 說明 |
|---|---|
| `UPLOAD_URL` | 圖片 Worker 的網址；沒有這個或沒有 `UPLOAD_SECRET` 時，後台不顯示上傳 |
| `SESSION_DAYS` | 登入有效天數（1～7） |
| `MAINTENANCE` | `"1"` 時全部空間只有擁有者能登入 |

## 空間

每個空間是 `spaces` 表的一列，用 SQL 新增或修改（欄位說明見最外層 README 的「建立空間」）。存放這些 SQL 的 `seed*.sql` 檔不進 git，因為裡面有 Discord ID。

Worker 會把空間設定放在記憶體 60 秒，修改後最多一分鐘生效。

## 權限

- **擁有者**（`spaces.owner_id`）：全部權限，包含建立活動、給別人建立權限、預設管理員、登入憑證管理、全站紀錄。
- **活動管理員**：每個活動分別設定「獎品」（獎品、外觀）和「開放」（開放設定、身分組、管理員）兩種權限。
- **一般成員**：依活動設定的身分組決定能不能看、能不能抽。

所有管理動作都會寫進操作紀錄；和抽獎有關的會公開給所有人看。
