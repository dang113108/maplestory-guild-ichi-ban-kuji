# 圖片上傳服務（Cloudflare Worker + R2）

管理員在後台用「上傳／編輯圖片」裁切、去背後，圖片會轉成 WebP 存到 R2，網址是
`https://img.common-cats-tail.fyi/e/<活動>/<種類>/<uuid>.webp`。

## 費用防護

R2 超過免費額度會**自動扣款**，而且 Cloudflare 沒有 R2 的花費上限。所以 Worker 自己設了硬上限，超過就拒絕上傳：

| 上限 | 預設 | 設定位置 |
| --- | --- | --- |
| 總容量 | 5 GB（免費額度 10 GB 的一半） | `wrangler.toml` 的 `MAX_TOTAL_BYTES` |
| 每日上傳次數 | 300 | `MAX_UPLOADS_PER_DAY` |
| 單檔大小 | 5 MB（前端會先壓成 WebP，通常幾十到幾百 KB） | `MAX_FILE_BYTES` |

讀圖有邊緣快取（一年、不變網址），大部分讀取不會碰到 R2。Workers 免費方案每天 10 萬次請求，超過會回錯誤，不會扣款。

## 第一次設定（約 10 分鐘）

在 `worker/` 資料夾：

```powershell
npm install
npx wrangler login                       # 開瀏覽器登入 Cloudflare
npx wrangler r2 bucket create kuji-images  # 第一次用 R2 需先在後台開通 R2（會要求付款方式）
npx wrangler secret put UPLOAD_SECRET    # 貼上一串長亂碼（下面產生方式）
npx wrangler deploy
```

產生亂碼（PowerShell）：

```powershell
[Convert]::ToBase64String((1..48 | % { [byte](Get-Random -Max 256) }))
```

接著：

1. **Apps Script → 專案設定 → 指令碼屬性**：新增 `UPLOAD_SECRET`，值和上面相同。
2. **backend/Config.js**：`UPLOAD_URL: 'https://img.common-cats-tail.fyi'`，然後重新部署後端。
3. 重新整理網站，後台的按鈕會從「編輯圖片」變成「上傳／編輯圖片」。

## 本機測試

```powershell
# .dev.vars 放 UPLOAD_SECRET=dev-upload-secret（已在 .gitignore）
npm run dev   # 使用 wrangler.dev.toml（沒有正式網域的 route）
```

前端用 `?mock` 開啟時，假後端會簽本機用的上傳票，Vite 會把 `/__img` 轉到 `127.0.0.1:8787`。
