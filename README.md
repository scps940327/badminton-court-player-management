# 羽球球場管理

第一階段驗證團主和團員在不同手機上的即時喊人流程。這個網頁位於獨立目錄，Firebase CLI 的預設目標為 `badminton-player-management`。

## Firebase 設定

在 Firebase Console 開啟 Cloud Firestore Standard 的預設資料庫，並在 Authentication 啟用「匿名登入」。團主和團員的瀏覽器會自動取得匿名身分。

安裝 Node.js 後，在本目錄用有專案部署權限的 Google 帳號登入並部署。

```sh
npx firebase-tools login
npx firebase-tools deploy --only firestore,hosting --project badminton-player-management
```

部署會更新專案的 Firestore 規則、查詢索引和預設 Hosting 網站。程式用 Firebase Web SDK 的公開設定連線，權限由 `firestore.rules` 控制。

## 兩支手機驗收

1. 手機 A 開啟 CLI 印出的 Hosting URL，建立測試房間並立即開團。展開「查看團主代碼」後自行保管代碼，換手機時可用它在主控台入口接回同一個房間。
2. 手機 B 開啟團主分享的連結，選擇「球員 A」。手機 A 應顯示該球員已綁定。
3. 手機 A 依序點選球員卡和實際場地上的位置。第一次填滿四席才開始計時，並依通知開關送出上場通知。手機 B 頁面應出現「請到 1 號場」、搭檔和對手。
4. 手機 B 按「收到」，手機 A 應顯示已收到。重整手機 B 後應保留身分及確認狀態。
5. 手機 A 按「結束」，手機 B 的提示應消失，並可在主控台查到該場的開始時間、時長、球員和場地。
6. 用另一個瀏覽器輸入團主代碼，確認能接回原房間。用團員連結進入時，只能使用團員功能。也可確認同一姓名無法重複認領。

用「場地數量」和「預排組數」調整看板規模。預排組填滿後按「上場」，會依場地編號補到第一個空場。滿場時會保留預排組。場上球員可以先排一個預排席位，等當前對戰結束才能派出該組。可以修改場地編號，用不到的空場可以直接移除。上場後若把場上球員全部移出，該場會取消並清除計時，不留下對戰紀錄。名單可按分區批次匯入，每行貼上一個姓名。送出上場前的排點草稿儲存在操作中的瀏覽器。

在備戰區、休息區或未報到點選一位或多位球員，該區標題旁會出現「刪除」與已選人數。確認後只從目前的場次移除，並清除本場的報到、繳費與備註。已綁定的團員會解除綁定，團員頁回到未綁定。對戰紀錄會保留，下一場開團時球員會回到未報到。要在本場加回，請用「新增球員」輸入同一個姓名。場上或預排中的球員要先移出才能刪除。

已報到的球員顯示戰力、已打場次和等待場次。只有已報到且在場下的球員會累計等待場次，上場時等待歸零。每個場次開始時重設等待場次、已打場次與報到狀態，保留名單和戰力。已打場次只統計目前的場次，修改或刪除紀錄會同步更新。

團員可以在頁面點「啟用並試播聲音」或「啟用並試播聲音與震動」。提示在頁面前景播放，震動依裝置支援程度而定。每次重新開啟或重整頁面後請重新啟用。

對戰紀錄按開始時間由新到舊排列。直接選取一張或兩張球員卡即可篩選同場紀錄，所選球員會加框。選兩張卡時可按中央交換按鈕。長按場上或預排席位兩秒可移出球員。計時開始後，加人、換位或移出不會重設計時。滿一小時顯示「已超時」，時長上限為 60 分鐘。按「結束」保存已開始計時的場次與當時的陣容。

團員連結可直接選訪客模式，只瀏覽開團期間目前的實際場地與上場名單。已綁定球員也可查看場次，收到自己的上場通知時才顯示可回報的視窗。

已綁定球員可在「關於我」查看團主登記的繳費方式與金額、最近報到時間，以及依台北日期篩選的今日個人紀錄。報到時間記錄於團主將球員從未報到移至備戰區時。團員「當前場次」會顯示全部實際場地，以及自己的預排。

## 場次

同一個房間可以預先建立多個有日期的場次，一次只能有一個進行中。名單、戰力、搭檔、團員連結與綁定屬於房間；報到、繳費和對戰紀錄屬於場次。

- 在標題列的「📅 場次」新增、編輯、刪除場次，或一次建立每週固定場次。選擇場次按「開團」後，所有球員從未報到開始。
- 建立房間時會同時建立第一個場次，可設定日期、開始與結束時間、場地和程度（0～18 的上下限）。結束時間早於開始時間時視為隔天。團員頁會顯示進行中場次的這些資訊。
- 場地的輸入建議來自 `public/venues.json`，資料取自運動部[全國運動場館資訊網](https://iplay.sports.gov.tw/)（使用時需註明出處）。學校與公立場館較完整，民營球館多半沒有收錄，可以直接輸入。輸入過的場地會記在該瀏覽器，下次優先建議。
- 「開團」開關只暫停或繼續目前的場次，資料都會保留。「結束場次」會將報到、繳費與備註存檔並清空排點板。
- 過去的場次可以查看、匯出、補登繳費，也可以重新開啟。
- 離線時可以繼續目前的場次。新增、切換和結束場次需要網路。

資料儲存方式：`rooms/{id}` 與 `memberDetails` 是進行中場次的工作區，`rooms/{id}.session` 是目前的場次。報到表的備註存在 `hostNotes`，只有團主可讀寫，團員頁讀不到。`rooms/{id}/sessions/{id}` 儲存排程與存檔名單，只有團主可讀寫。`matchHistory` 以 `session` 欄位標示所屬場次。舊房間在團主第一次開啟時，會依台北日期將舊紀錄整理成過去的場次（`sessionsReady`）。

## LINE 登入與 30 天房間保留（免費方案）

現有 Firebase Spark 專案透過帳號專屬的 `accounts/{uid}/hostRooms` 同步房間清單，建立房間及團主操作時更新 `lastUsedAt`。房間保留時間從團主最後開啟或操作房間計算。只有團主可選用 LINE 登入同步房間。團員使用獨立的匿名身分，可直接旁觀或選擇姓名綁定。團主登入或登出不會轉移團員綁定。

LINE 認證採 Cloudflare Workers 免費方案驗證 LINE Login 的 authorization code、PKCE 和 nonce，使用 Firebase Custom Token 登入。不需升級 Firebase Authentication 至 Identity Platform。Worker 原始碼位於 `worker/`。

### 設定步驟

1. 在 LINE Developers 建立「永支排點」Provider 及 LINE Login Channel，選擇臺灣和 Web app。將 Callback URL 設為 `https://badminton-player-management.web.app/?lineLogin=1`。LINE Channel ID 是公開設定，Channel Secret 必須保存在 Worker 的 Secret 中。
2. 在 Google Cloud IAM 為 `badminton-player-management` 建立專用服務帳戶，賦予 Cloud Datastore User 權限。若使用服務帳戶 JSON 金鑰，保存在 Worker Secret 中，切勿將金鑰貼在聊天、Git 或前端網頁。該服務帳戶也會用來簽署 Firebase Custom Token。
3. 在 Cloudflare 免費帳號建立 Worker。將 `worker/wrangler.toml` 的 LINE_CHANNEL_ID 設為 Channel ID，設定 `LINE_CHANNEL_SECRET`、`FIREBASE_SERVICE_ACCOUNT` 及 `FIREBASE_API_KEY` 為 Worker Secrets。最初維持 `RETENTION_ENABLED=false`，部署後先驗證登入及房間轉移。
4. 將 Worker 網址和公開 Channel ID 填入 `public/line-config.mjs`，部署 Hosting。設定完成前不顯示 LINE 登入按鈕，原本匿名流程仍可使用。
5. 完成實際登入、匿名轉移及測試房間驗證後，啟用 Worker 的 `RETENTION_ENABLED=true`，並同步更新 `public/line-config.mjs` 的 retentionEnabled。Cron 每小時檢查超過 30 天未使用的房間，逐批清除房間、成員資訊、對戰紀錄、綁定、通知和代碼等資料。啟用時原本沒有最後使用時間的房間先取得完整 30 天保留期。既有 LINE 帳號不會被清除。

本地驗證：

```sh
node --test ../test/court-room-retention.test.mjs
node --test ../test/court-pairing.test.mjs
```

## 測試環境與正式環境

同一份程式部署到兩個 Firebase 專案，網頁依網址自動選用對應設定（`public/config.mjs`、`public/line-config.mjs`）。

| 環境 | Firebase 專案（別名） | 網址 | LINE Worker |
| --- | --- | --- | --- |
| 測試 | `badminton-player-stg`（`staging`） | https://badminton-player-stg.web.app | `yongzhi-line-login-staging` |
| 正式 | `badminton-player-management`（`prod`） | https://badminton-player-management.web.app | `yongzhi-line-login` |

`firebase` 指令未指定專案時預設部署到測試環境，避免誤發到正式站。

```sh
npm run deploy:staging   # 部署 Firestore 規則、索引與網站到測試環境
npm run deploy:prod      # 部署到正式環境
npm run worker:staging   # 部署測試用 LINE Worker
npm run worker:prod      # 部署正式 LINE Worker
```

### 分支與發佈流程

| 分支 | 對應環境 |
| --- | --- |
| `staging` | 測試站 https://badminton-player-stg.web.app |
| `main` | 正式站 https://badminton-player-management.web.app |

1. 新改動先 commit 到 `staging`，推上 GitHub 後執行 `npm run deploy:staging`（Worker 有改再執行 `npm run worker:staging`）。
2. 在測試站確認沒問題後，把 `staging` 合併進 `main`：`git checkout main && git merge --ff-only staging && git push`。
3. 在 `main` 上執行 `npm run deploy:prod`（Worker 有改再執行 `npm run worker:prod`）。

`main` 永遠對應正式站目前的版本，正式站只從 `main` 部署。

### 第一次建立測試環境

1. 在 Firebase Console 建立專案 `badminton-player-stg`，開啟 Cloud Firestore Standard 預設資料庫及 Authentication 的「匿名登入」。
2. 新增 Web App，將設定值填入 `public/config.mjs` 的 `staging` 區塊。
3. 在 LINE Developers 的同一個 LINE Login Channel 加上 Callback URL `https://badminton-player-stg.web.app/?lineLogin=1`。
4. 在測試專案建立服務帳戶（Cloud Datastore User，與正式環境相同），並設定測試 Worker 的 Secrets：

   ```sh
   cd worker
   npx wrangler secret put LINE_CHANNEL_SECRET --env staging
   npx wrangler secret put FIREBASE_SERVICE_ACCOUNT --env staging
   npx wrangler secret put FIREBASE_API_KEY --env staging
   ```

5. 執行 `npm run worker:staging` 和 `npm run deploy:staging`。

## 本機模擬環境（Docker）

用 Docker 啟動 Firebase Emulator Suite，在本機跑一套不連雲端的假後端（Auth、Firestore、Hosting），資料不會寫到測試或正式專案。

```sh
docker compose up --build
```

- 網站：http://localhost:5000（自動連到模擬器）
- Emulator UI：http://localhost:4000（查看 Firestore 資料與匿名帳號）

`public/` 與 `firestore.rules` 以唯讀方式掛進容器，修改後重新整理網頁即可。本機沒有 LINE Worker，LINE 登入按鈕不會顯示。停止後模擬器資料會清空。
