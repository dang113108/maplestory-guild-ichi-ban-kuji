# 圖片上傳服務（Cloudflare Worker + R2）

管理員在後台用「上傳／編輯圖片」裁切、去背後，圖片會轉成 WebP 存到 R2，網址是
`https://<圖片網址>/e/<活動>/<種類>/<uuid>.webp`。另外提供 `/fetch`：別的網站不允許跨網域讀取時，由這裡代抓圖片給後台編輯。

這個 Worker 可以不裝：不裝的話管理員還是能貼圖片網址，只是不能上傳、裁切、去背。

## 費用防護

R2 超過免費額度會**自動扣款**，而且 Cloudflare 沒有 R2 的花費上限。所以 Worker 自己設了硬上限，超過就拒絕上傳：

| 上限 | 預設 | 設定位置 |
| --- | --- | --- |
| 總容量 | 5 GB（免費額度 10 GB 的一半） | `wrangler.toml` 的 `MAX_TOTAL_BYTES` |
| 每日上傳次數（全站） | 300 | `MAX_UPLOADS_PER_DAY` |
| 每日上傳次數（每個帳號） | 100 | `MAX_UPLOADS_PER_USER_DAY` |
| 單檔大小 | 5 MB（前端會先壓成 WebP，通常幾十到幾百 KB） | `MAX_FILE_BYTES` |

### 為什麼不會被打爆（前提要守住）

R2 只能透過這個 Worker 存取，所以每一次 R2 操作都先算一次 Worker 請求。Workers 免費方案每天最多 10 萬次，超過直接回錯誤、不扣款：

| R2 計費項目 | 免費額度／月 | 這個架構的最大值／月 |
| --- | --- | --- |
| 讀取（Class B） | 1,000 萬次 | ≤ 300 萬次（每天 10 萬 × 30） |
| 寫入（Class A） | 100 萬次 | 約 9,000 次（每天 300 張） |
| 容量 | 10 GB | 5 GB（硬上限） |

用量由 Durable Object 記帳：請求依序處理，就算同時送出上千個上傳也不會超過上限（免費方案可用，超量會失敗、不計費）。

上傳要有後端簽發的上傳票（只發給有獎品權限的管理員，10 分鐘過期），一般訪客無法上傳。

**必須維持的前提**（任何一項破了，上表就不成立）：

1. Workers 維持**免費方案**。升級到付費方案後，10 萬次上限會變成超額計費。
2. R2 bucket **不開公開存取**：不開 r2.dev 網址，也不直接幫 bucket 綁網域。只能經過 Worker。
3. 同一個 Cloudflare 帳號不要拿 R2 做別的事。

被惡意大量請求時，最壞情況是當天圖片讀不到（台灣時間早上 8 點重置），不會產生費用。抽獎在另一個 Worker（`../server`），不受影響。

建議再加一層：Cloudflare 後台 → Billing → Notifications 設定帳單提醒（例如超過 US$1 就寄信）。這只會通知，不會阻擋，但萬一前提被改掉了，你會第一時間知道。

## 第一次設定（約 10 分鐘）

先改 `wrangler.toml`（目前是原作者的網址）：

| 欄位 | 改成 |
|---|---|
| `routes` | 圖片網址，例：`[{ pattern = "img.example.com", custom_domain = true }]` |
| `ALLOWED_ORIGINS` | 網站網址，多個用逗號分開，例：`https://kuji.example.com` |
| `PUBLIC_BASE` | 圖片網址，例：`https://img.example.com` |

在 `worker/` 資料夾：

```powershell
npm install
npx wrangler login                       # 開瀏覽器登入 Cloudflare
npx wrangler r2 bucket create kuji-images  # 第一次用 R2 需先在後台開通 R2（會要求付款方式）
npx wrangler deploy
```

部署完後產生上傳金鑰，**兩個 Worker 設一樣的值**（不會顯示在畫面上）：

```powershell
$b = New-Object byte[] 48; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); $s = [Convert]::ToBase64String($b)
$s | npx wrangler secret put UPLOAD_SECRET
cd ..\server; $s | npx wrangler secret put UPLOAD_SECRET --env=""
```

接著：

1. `server/wrangler.toml` 的 `[vars] UPLOAD_URL` 改成圖片網址。
2. `frontend/vite.config.ts` 的 `IMG` 改成圖片網址。
3. 重新建置前端、部署 server（見最外層 README）。後台的圖片欄位會出現「上傳／編輯圖片」。

## 本機測試

```powershell
# .dev.vars 放 UPLOAD_SECRET=dev-upload-secret（已在 .gitignore）
npm run dev   # 使用 wrangler.dev.toml（沒有正式網域的 route）
```

前端用 `?mock` 開啟時，假後端會簽本機用的上傳票，Vite 會把 `/__img` 轉到 `127.0.0.1:8787`。
