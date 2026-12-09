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

## 追加 2：一張籤多個、不公開但顯示問號、後台改對話框

> 貓尾草（GAS）先做，**聯盟網站（D1）也要全部搬過去**，規則以這份為準。

### 欄位
- Prizes 追加：`perDraw`（一張籤給幾個，1～10，預設 1）、`distinct`（一張籤的多個不能同款，只在有款式且 perDraw > 1 時有效）、`teaser`（不公開時仍顯示每款的問號／預覽圖，只在 hidden 時有效）。
- 款式 JSON 追加 `teaserUrl`（不公開時的預覽圖，選填；沒有就用前端預設的不同顏色問號）。只有 teaser 開著時才存。
- Draws：`variantId` 改成逗號分隔的款式 id（一張多個時，例如 `v1,v1` 或 `v1,v3`），`variantImg` 改成空白分隔的圖網址。待挑仍是 `?`。回傳的 draw 多了 `variantIds[]`、`imageUrls[]`（`variantId`／`imageUrl` 是第一個，相容舊前端）。
  - D1 建議：draws 加 `variant_ids TEXT`、`variant_imgs TEXT` 同樣格式；或另開 `draw_items(draw_id, variant_id, image_url)`。

### 剩餘張數怎麼算（有款式時）
- capacity（湊得出幾張籤）：
  - 可同款：`floor(總個數 / n)`
  - 不同款：最大的 t 使 `Σ min(各款剩餘, t) ≥ t × n`（二分搜尋）
- `prize.remaining = capacity − 待挑張數`。每次款式數量變動（抽、挑、放回、儲存）都重算。
- 後台顯示「共 X 張籤，每張 n 個」，湊不成一張的個數另外提示（不會被抽到）。
- 沒款式的獎項：remaining 照舊是籤數，一張籤 = n 個同樣的獎品。

### 抽獎
- 隨機＋可同款：從所有剩下的「個」裡不放回均勻抽 n 個。
- 隨機＋不同款：依剩餘數量加權、抽過的款式不再抽；抽完後 capacity 要 ≥（剩餘＋待挑），否則重抽（最多 30 次），都不行就拿剩最多的 n 款（一定湊得齊）。
- 自己挑：抽到時只扣獎項張數（保留），draw 回傳 `choices`、`chooseCount`（n）、`chooseDistinct`。

### 挑款式 `draw.chooseVariant {eventId, drawId, variantIds: string[]}`（舊的 `variantId` 也收）
- 數量要剛好 n；不同款時不能重複；每款不能超過剩餘；挑完後 capacity 要 ≥（剩餘＋其他待挑），否則拒絕「這樣挑會讓後面的人湊不齊」。
- D1：用 batch 包住「條件式扣款式數量」＋「draws 的 variant_id 仍是 '?' 才更新」。

### 放回／刪除
- 放回：紀錄上的每個款式各 +1（有任何一款已被刪就整張不放回），再重算 remaining。待挑的籤只放回獎項張數。
- **待挑的籤刪除但不放回**：保留給他的份當作送出 → 從剩最多的款式扣 n 個（不同款時扣 n 個不同款），再重算 remaining。全部重來（不放回）時同樣處理。

### 儲存獎項的限制
- 有人待挑時：不能移除全部款式、不能改成隨機、不能改 perDraw；capacity 要 ≥ 待挑張數。
- 不同款時款式種類要 ≥ n。

### 一般成員看到的獎項
- hidden＋teaser：`variants` 照常列出（id、remaining、total、teaserUrl），但 `imageUrl` 一律空字串。
- hidden 沒 teaser：`variants: []`，只有 `variantCount`。
- 回傳都帶 `perDraw`、`distinct`、`teaser`。

### 前端
- 獎池款式縮圖：一排跑馬燈（放不下才捲，三份複製、左右無限捲），滑鼠移上去停、可以按住拖（放開有慣性，拖完不會開大圖）、手機用手指滑。不公開＋問號：每款顯示預覽圖或不同顏色的問號。圖片角落：「N 款」「一抽 N 個」。
- 開籤：撕開後跳出所有款式（多個時疊成扇形）；自己挑時挑選格會顯示「挑 n 款／個 x / n」，可同款時同一款可以點多次（角落 − 減一）。
- 側欄：待挑款式獨立一塊，每張一行「挑選」，不再掛在最新一張下面；還沒挑的籤不顯示封面圖。
- 中獎牆：每張籤貼一疊紙膠帶小照片（最多 3 張，右下 ×N）。
- 後台：新增／編輯獎品改成置中對話框；有未儲存的變更時關閉（✕、Esc、點背景、取消）會先問。內容分區：基本（賞別、名稱、SP）→ 封面（大縮圖本身就是上傳按鈕）→ 獎品內容（只有一種／有多種款式，款式是卡片）→ 抽到時（一張籤給幾個、隨機／自己挑、可以同款／每個不同款）→ 獎池怎麼顯示款式（公開／不公開／不公開顯示問號）。底部即時顯示「共 X 張籤，每張 n 個」。

## D1 實作（2026-12-09 完成）

- migration 0004：prizes 加 `variants`（JSON，同 GAS）、`sp`、`hidden`、`teaser`、`choose`、`per_draw`、`is_distinct`；draws 加 `variant_id`、`variant_img`（格式同 GAS）；部分索引 `draws_pending (event_id, prize_id) WHERE variant_id = '?'`。
- 抽獎分兩步：
  1. 原本的單一 batch 只挑獎項、扣獎項張數；有款式的獎，紀錄先寫 `variant_id = '?'`（待定）。
  2. 不是「自己挑」的獎，接著用 `resolvePending`（server/src/events.ts）隨機給款式。這跟「自己挑」的「隨機給我」走同一條路。
- `resolvePending` 用樂觀鎖：款式 JSON 沒被改過、這張籤仍是待定，才寫入；有衝突就重讀，最多試 8 次。
  - 一張待定的籤定下來時，湊得出的張數和待挑張數各少 1，所以獎項剩餘張數不用改。
  - 第 2 步失敗時，這張籤會先留著待定。之後有幾種方式補上：同一個 reqId 重送時補給；超過 10 分鐘，下一個人抽時隨機給；前端打開活動頁時自動送 `random`。
- 一般隨機款式記 `draw.variant`（給款式），自己挑的記 `draw.choose`。GAS 版把款式寫在 `draw` 紀錄裡，不會有 `draw.variant`。
- 刪除／全部重來：放回和不放回的規則同 GAS。寫入時帶條件（款式 JSON、籤數、待挑數沒變），衝突就重來。
- 測試：server/test/variants.test.ts。

## 追加 3：當場挑、款式名字

- **一定要當場挑**：開籤畫面上挑；按「隨機給我」或沒挑就離開（會先問「離開的話會隨機給，之後不能換」）→ `draw.chooseVariant {variantIds: 'random'}`，伺服器用 `pickVariants_`（need = 剩餘＋其他待挑）隨機給。不能之後再挑，側欄也沒有待挑區。
- 關掉分頁沒挑：下次打開活動頁時前端自動送 `'random'`；伺服器端，同活動下一次有人抽時（鎖內）把超過 `CHOOSE_WINDOW_MIN = 10` 分鐘的待挑籤全部隨機給；過期後才送來的指定款式也改成隨機（回傳 `auto: true`）。log `draw.choose` 帶 `random: true`。
- **款式名字**：款式 JSON 加 `name`（選填，最多 30 字）。公開時一般成員拿得到；不公開（含顯示問號）時不給名字。draw 回傳 `variantNames[]`（跟 variantIds 對應，沒名字是空字串），中獎牆 publicDraws 也有。choices 也帶 name。
- 放大圖：顯示名字；同一組（獎池某賞的所有款式、一張籤的多個款式）可以左右切換（← → 鍵、兩側按鈕），顯示「x / n」。中獎牆的款式小照片也能點開。
- D1：variants JSON 同樣加 name；`chooseVariant` 支援 `'random'`；抽獎前在同一個 batch 先處理過期待挑。
- 中獎牆每張籤一律貼照片：有款式貼款式；沒款式（或還沒挑）貼獎品封面；連封面都沒有就貼一張賞別小卡。放大圖的名字：款式名字 → 沒取名時用獎品名稱（只有一張時）。
- **只有一種、抽到才揭曉**：後台「只有一種」可選「抽到才揭曉」，存成 1 款＋hidden（不 teaser、不自選），款式數量 = 籤數 × 每張幾個。後端不用改。前端：只有 1 款時不顯示「N 款」標籤，後台列表顯示「抽到才揭曉」，開籤寫「你的獎品」，抽獎紀錄不寫「第 1 款」。
