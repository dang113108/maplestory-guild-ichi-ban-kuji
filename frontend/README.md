# 前端（React + Vite）

建置結果由 `../server` 的 Worker 一起部署；名稱、LOGO、配色由 Worker 依網址注入（`<script id="kuji-space">`），同一份建置給所有空間用。

## 指令

```powershell
npm install
npm run dev          # 開發，http://localhost:5173/?mock
npm run build:app    # 正式建置 → dist-app/（給 server 部署）
```

`npm run build`（輸出到 `../docs`）是**舊 GAS 架構**用的，已不採用，不要跑。

## 本機開發：假資料模式

網址加 `?mock` 就不需要後端，所有 API 由 `src/dev/mock.ts` 假造（只在開發模式有效，正式建置不會包進去）。

| 參數 | 效果 |
|---|---|
| `?mock` | 假資料模式（登入身分是擁有者） |
| `&space=penguin` | 模擬聯盟空間：冰藍配色、公會小圖示 |
| `&nomsg` | 不跑特效廣播 |
| `&rich` | 接近正式活動的資料：頭獎／二獎／SP 都有圖和款式、中獎留言跑特效廣播（檢查版面與效能用，圖片來自 picsum.photos） |
| `&once` | 模擬只有「建立一次活動」權限的使用者 |

例：`http://localhost:5173/?mock&space=penguin#/event/ev1`

也可以接本機的真後端：在 `../server` 跑 `npx wrangler dev --port 8799`，Vite 會把 `/api`、`/auth` 轉過去。但 Discord 登入需要正式網址的 redirect，所以一般都用 `?mock`。

## 資料夾

| 位置 | 內容 |
|---|---|
| `src/pages/` | 各頁：活動列表、建立活動、設定、權限 |
| `src/event/` | 活動頁：獎品海報、3D 籤箱（`stage/`）、中獎牆、特效廣播 |
| `src/admin/` | 活動管理後台 |
| `src/ui/` | 共用元件（圖片編輯、選成員…） |
| `src/api/` | 呼叫後端 |
| `src/lib/` | 工具函式（紀錄文字、廣播排版…） |
| `src/styles/` | CSS；`theme-frost.css` 是冰藍配色 |
| `src/space.ts` | 讀取 Worker 注入的空間設定、3D 籤箱用的配色 |
| `public/` | 原樣複製的檔案：特效廣播背景（`bcast/`）、預設籤箱圖（`stage/`） |

## 換成你自己的樣子

| 想換的 | 位置 |
|---|---|
| 網站名稱、印章、配色 | 資料庫 `spaces.config`（見最外層 README），不用改程式 |
| favicon、手機主畫面圖示 | 圖檔放 `../brand/`，在 `vite.config.ts` 的 `BRAND_FILES` 加對應（例：`'brand/m/favicon.ico': 'mine/favicon.ico'`），再到 `spaces.config.icons` 填 `/brand/m/favicon.ico` 等路徑。沒設定 `icons` 就沒有 favicon |
| 公會小圖示（聯盟用） | 同上，在 `BRAND_FILES` 加 `guild/<key>.png`，`spaces.config.guildTags` 的 `icon` 填 `/guild/<key>.png` |
| 預設籤箱圖 | `public/stage/net-kraft.jpg`、`net-frost.jpg`（依配色）。1640×1020，中間的綠色窗格會被挖空，活動名稱印在正面下方 |
| 特效廣播背景 | `public/bcast/01.gif`～`26.gif`，數量在 `src/event/bcastBgs.ts` |
| 新配色 | 目前只有 `kraft`、`frost`。要加的話：`src/styles/` 新增一份 theme CSS、`src/space.ts` 的 `ThemeName` 和 `PAINT`、`../server/src/context.ts` 的 `theme` 型別 |
| 圖片網址 | `vite.config.ts` 的 `IMG`（寫進 CSP，不改的話後台上傳圖片會被瀏覽器擋）。不裝圖片上傳可不管 |
