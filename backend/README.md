# 後端（Google Apps Script）— 舊架構，已不採用

> **這是舊的後端，已不使用，也不需要部署。** 2026-12 起網站改成 Cloudflare Worker + D1（`../server`），這裡和 `../docs`（舊前端的 GitHub Pages 建置）只留作紀錄。架站請看最外層的 [README.md](../README.md)。

Apps Script 會把所有 `.js` 檔載入同一個全域範圍，資料夾只是為了整理，檔案之間不需要 import。

| 位置 | 內容 |
|---|---|
| `Config.js` | 可公開的設定：Discord Client ID、伺服器 ID、擁有者 ID、允許的導回網址 |
| `api/Router.js` | HTTP 入口（`doGet` / `doPost`）與 action 分派 |
| `auth/DiscordLogin.js` | Discord OAuth 登入、讀取成員身分組 |
| `auth/SessionToken.js` | 登入憑證簽發與驗證、限流、即時重新檢查身分組 |
| `auth/Permissions.js` | 擁有者／活動管理員／登入管理員的權限判斷 |
| `features/Events.js` | 一般成員：活動列表、活動頁、抽獎、公開紀錄 |
| `features/EventAdmin.js` | 活動管理：活動設定、獎品、抽獎紀錄、身分組、管理員、Log |
| `features/LoginSessions.js` | 登入憑證管理：列出、撤銷、登出 |
| `features/Owner.js` | 擁有者：建立活動、預設管理員、登入管理員、全部 Log |
| `core/Constants.js` | 資料表欄位、限流與輸入長度等常數 |
| `core/Sheets.js` | 試算表讀寫（含防公式注入） |
| `core/Models.js` | 把資料表的列組成 API 回傳的資料 |
| `core/Log.js` | 稽核紀錄（只新增，不提供修改或刪除） |
| `core/Validation.js` | 輸入檢查與清理 |
| `core/Utils.js` | 鎖、亂數、錯誤與 JSON 回應 |
| `setup/Setup.js` | `setup()`：建立資料表、產生密鑰、修正試算表時區 |
| `setup/MigrationV1.js` | 舊版單一活動資料的一次性搬移 |

機密（`DISCORD_CLIENT_SECRET`、`SESSION_SECRET`、`DISCORD_BOT_TOKEN`）只放在 Apps Script 的「指令碼屬性」，不進 git。
