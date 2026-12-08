# 獎項多款式（一個獎項多張圖，抽到時隨機給一款）

狀態：2026-12-09 先做貓尾草（GAS 後端）。聯盟網站（Worker + D1）照這份規格搬過去。

## 需求

- 一個獎項可以有多種「款式」，每款一張圖、各自有數量（例：E 賞 10 個 = 款 1 ×5 + 款 2 ×5）。
- 抽到這個獎項時，從還有剩的款式中隨機給一款，抽完的款式不會再出現。
- 沒設款式的獎項照舊。
- 之後可能做「獎池只看到封面，抽到才揭曉」（神秘賞），這次不做，但資料結構要能支援。

## 機率

- 每一張剩下的籤機率相同（一番賞原則）。
- 實作：先依各獎項剩餘數量挑獎項（同現在），再依該獎項各款剩餘數量挑款式。兩段加權等於整個籤池均勻抽一張。

## 資料

### 獎項 Prize

| 欄位 | 說明 |
|---|---|
| `imageUrl` | 獎項封面（獎池顯示用）。有款式但沒封面時，前端用第 1 款的圖當封面 |
| `remaining` | 有款式時 **一律等於各款剩餘的總和**，由後端維護，前端送的值忽略 |
| `variants` | `[{ id, imageUrl, remaining }]`，空陣列 = 沒有款式。最多 20 款，每款圖片必填 |

回傳給前端時每款多一個 `total`（剩餘 + 已抽出）。

- GAS：`Prizes` 表最後加一欄 `variants`（JSON 字串）。
- D1：`prizes` 加 `variants TEXT NOT NULL DEFAULT '[]'`；或另開 `prize_variants` 表，二選一，見下方「D1 注意事項」。

### 抽獎紀錄 Draw

| 欄位 | 說明 |
|---|---|
| `variantId` | 抽到的款式 id，沒有款式 = 空字串 |
| `variantImg` | 抽到那款的圖片網址（快照：之後款式被改或刪，紀錄仍看得到當時抽到哪張） |

- GAS：`Draws` 表最後加 `variantId`、`variantImg` 兩欄。
- 前端 `Draw.imageUrl` = `variantImg`（有款式才有）。`publicDraws` 也帶 `imageUrl`（特效廣播要顯示抽到的那款）。
- `DrawResult.imageUrl`：有款式時是那款的圖，否則是獎項圖（同現在）。

## 後端行為

- **儲存獎項**（`prize.save`）：可帶 `variants: [{ id?, imageUrl, remaining }]`。
  - 沒有 id 的是新款式，後端給 id。
  - 有款式時 `remaining` 改用總和。
  - 公開紀錄 before / after 帶上款式數量（`variants: [{imageUrl, remaining}]`）。
- **抽獎**：挑到的獎項有款式 → 再挑款式。該款 `remaining - 1`，獎項 `remaining - 1`，紀錄寫 `variantId`、`variantImg`。`draw` log 加 `variantId`、`variantImg`。
- **刪除單筆紀錄並放回**：
  - 紀錄有 `variantId`，且那款還在 → 那款 +1、獎項 +1。
  - 紀錄沒有款式，且獎項也沒有款式 → 獎項 +1（同現在）。
  - 其他情況（款式已被刪、或獎項後來才加款式）→ 不放回，`restocked: false`。
- **清空全部紀錄並放回**：同上規則逐筆處理。
- **調整順序**：款式跟著獎項走。

## 前端

- **管理 › 獎品 › 編輯**：「款式（選填）」區塊。
  - 每款：圖片（上傳工具，正方形）+ 數量 + 刪除；「新增款式」按鈕。
  - 有款式時「剩餘數量」變成唯讀，顯示總和。
  - 「獎品圖」改叫「封面圖」，提示：有款式時獎池顯示這張。
- **管理 › 獎品列表**：有款式的獎項名稱後面標「N 款」。
- **獎品海報（獎池）**：
  - 封面照舊；沒封面時用第 1 款圖。
  - 卡片下方一排款式縮圖，每張角落標剩餘數，抽完的變灰。
- **開籤畫面**：有款式時撕開後顯示抽到那款的圖（沒款式的照舊不顯示圖）。
- **側欄「你的籤」**：有款式時顯示抽到那款的圖。
- **特效廣播**：獎品圖改用抽到那款的圖。
- **管理 › 抽獎紀錄**：顯示款式縮圖，發獎時知道要給哪一款。
- **公開紀錄文字**：數量變化寫成「款式 3+2 → 2+2」。

## D1 注意事項（明天搬聯盟時）

- 抽獎是單一 batch 交易，挑獎項用 SQL 視窗函式。款式挑選要在同一個 batch 裡多一句：
  - **另開表**：用 `prize_variants (id, prize_id, event_id, sort, image_url, remaining, last_draw_id)`，同樣用 `SUM() OVER` 加權挑一列。
  - **JSON 欄位**：用 `json_each` + `json_set` 更新。
  - 建議另開表，比較好查、好加索引。
- 款式要用另一個隨機數（`random52()` 再取一個）。
- `draws` 加 `variant_id`、`variant_img` 欄（migration 0004）。
- 已抽數：`total` 要用 `draws (event_id, prize_id)` 索引（0003）；款式的已抽數可以 `GROUP BY variant_id` 一次算完，不要每款各掃一次。
- 測試：款式數量加總不變、抽完的款式不再出現、放回規則、重送同一個 reqId 拿到同一款。

## 追加：保密、自己挑、SP 賞

### 欄位（Prizes 表追加，GAS 依欄名讀，D1 加欄位）
- `sp`：SP 賞。名次和特效同 2 獎（銅色），**固定排在獎品清單最後**；1 獎、2 獎只在非 SP 的獎之間算（第 1 個非 SP = 1 獎、非 SP 三種以上時第 2 個 = 2 獎）。活動列表的「最大獎」排名：1 獎 > 2 獎 > SP > 其他（bestDraw 把 SP 當 1.5）。
- `hidden`：抽到前不公開款式（只有有款式時能開）。一般成員的 `event.get` / 抽獎回傳的獎品 `variants` 是空陣列，只給 `variantCount`；管理頁照常完整。封面建議放問號圖，沒封面時海報顯示「?」。
- `choose`：抽到的人自己挑（只有有款式時能開）。

### 自己挑的流程
- 抽到 choose 的獎：獎項 remaining −1，**款式不扣**，Draw 的 `variantId = '?'`（待挑），`variantImg` 空白。回傳的 draw 帶 `variantPending: true` 與 `choices`（還有剩的款式，只給本人）。
- 不變式：`prize.remaining = Σ variant.remaining − 待挑張數`。
- `draw.chooseVariant {eventId, drawId, variantId}`：鎖內檢查本人、待挑中、該款 remaining > 0 → 款式 −1、寫入 variantId / variantImg，記 log `draw.choose`。挑過不能改。
- `event.get` 的 myDraws 對待挑的籤附 `choices`；側欄有「挑選款式」按鈕可以之後補挑。
- 刪除／重來並放回：待挑的籤只放回獎項（款式本來就沒扣）。
- 修改獎項：有人待挑時不能把款式全刪，且款式加總要 ≥ 待挑張數；remaining = 款式加總 − 待挑。管理頁顯示「N 人待挑款式」。

### 前端
- 開籤：封條底下只有賞別與名稱，撕的時候不會先瞄到圖；**完全撕開後**才在籤下方跳出款式圖（或挑選格）。
- 海報上排：1 獎、2 獎、SP 賞（SP 在 2 獎右邊）。中獎牆 SP 區排最後；每張籤右側顯示抽到的款式縮圖。
- 廣播：SP 用銅色邊框。

### D1
- prizes 表加 `sp`、`hidden`、`choose`（INTEGER 0/1）。若款式用 `prize_variants` 表，待挑張數用 `SELECT COUNT(*) FROM draws WHERE prize_id=? AND variant_id='?'`。
- `draw.chooseVariant` 要用條件式 UPDATE（`... SET remaining = remaining - 1 WHERE id=? AND remaining > 0`）＋檢查 draws 的 variant_id 仍是 '?'，兩句放同一個 batch，避免兩個人同時挑走最後一個。
