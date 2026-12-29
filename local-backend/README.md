# FB競標智慧平台 本機後端 v0.3（Tailscale 路線 Phase 1+2 骨架）
Shin 決定不再在 Muse 上使用平台，改本機後端 + Tailscale 私網 + APK 直達。

## 筆電啟動（最簡步驟）
1. 筆電安裝 Node.js LTS（https://nodejs.org），裝一次就好；Tailscale 已連線（筆電 IP `100.80.141.119`）。
2. 下載 repo：https://github.com/lhx9639/fb-auction-platform → Code → Download ZIP → 解壓縮。
3. 進 `local-backend` 資料夾，雙擊 `start-windows.bat`，視窗不要關（關掉=後端停）。
4. 筆電瀏覽器開 http://localhost:8787/health ，看到 `{"ok":true,...}` 就是成功。
5. 手機確認 Tailscale 已連線，開 FB競標 APK → 自動直達平台（endpoint.json 已指向 `http://100.80.141.119:8787`，不用貼網址）。
   - 若 Windows 防火牆跳出詢問，勾「私人網路」→ 允許存取。
   - 之後每次用平台：筆電開機 + 雙擊 bat + 手機開 APK，三步。

## 連不上時檢查
- 筆電 bat 視窗還開著嗎？localhost:8787/health 通嗎？
- 手機與筆電 Tailscale 都顯示已連線嗎？（同一帳號）
- 筆電 Tailscale IP 還是 100.80.141.119 嗎？變了要改 repo 的 endpoint.json（APK 下次啟動自動跟著改，不用重裝；但 cleartext 只放行舊 IP，新 IP 需發新版 APK）。

## 已實作
VIP 前端（首頁/待代標/推文/更多）、拆標（認 `1.`/`1️⃣`/`第1組` 編號樓層、子說明行合併、規則欄位萃取、樓層正序）、頂標武裝、/health、JSON 持久化。
Phase 2 FB 連接器骨架（`fb-connector.js`）：`/api/fb/status`、`/api/fb/sync`、留言出價解析、未就緒回 BLOCKER 步驟。
## Phase 2 啟用（筆電，一次）
1. `local-backend` 內執行 `npm install`（裝選配 `playwright-core`，用筆電已裝的 Chrome）。
2. 雙擊 `start-fb-login.bat`，瀏覽器開啟後 **Shin 本人登入 FB**（程式不經手密碼），登入後關閉視窗。
3. 平台每篇競標文按「同步現價」。登入態存 `fb-profile/`（本機專用，已 gitignore，勿上傳）。
## 未實作（誠實範圍）
T-6 代標執行器、社團巡查、雙來源查價尚未串接；FB 留言擷取選擇器待筆電實機驗證（FB 改版可能需調整）。詳見 `BLOCKER.md`。

## Watchdog 自動升級（watchdog.js，純 Node 零依賴）
之後不用再手動下載 zip 換後端：watchdog 監督 server、自動升級、壞版自動回滾。

### 啟動方式
- 一鍵：雙擊 `start-watchdog.bat`（視窗不要關）。
- 開機自啟：雙擊 `install_autostart.bat` 一次（schtasks 建立登入時啟動的工作 `FB-Auction-Watchdog`）。
  解除：`schtasks /Delete /TN "FB-Auction-Watchdog" /F`
- 首次啟動會自動：把舊的 `data.json`、`fb-profile/` 移入 `user_data/`（不覆蓋既有），
  把目前程式複製成 `releases/<package.json 版本>/` 並寫 `current.json`。

### 目錄佈局
```
local-backend/
  watchdog.js            監督程序（升級不覆蓋自己）
  releases/<version>/    各版本程式（升級只寫這裡；zip 內的 data.json/fb-profile 會被擋下）
  user_data/             data.json、fb-profile/、update-request.flag（升級永不覆蓋）
  current.json           指標 {version, previousVersion, versionCode, lastFailedVersion, ...}
  watchdog.log           監督/升級/回滾紀錄（server 輸出也寫進來；>5MB 輪替 .1）
```

### 行為
1. 啟動 current 版 `server.js`（env `PORT=8787`、`USER_DATA_DIR=<local-backend>/user_data`、
   `BACKEND_VERSION`、`WATCHDOG_MANAGED=1`、`NODE_PATH=<local-backend>/node_modules` 讓 release 共用 playwright-core）。
   15 秒內 `/health` 不通或程序退出 → 自動回滾上一版。
2. 每 60 秒輪詢遠端 `backend-version.json`（啟動後 15 秒也會先查一次；抓取加時間戳 cache-busting 繞 raw CDN 快取）。
   有新版 → 下載 zip → sha256 校驗（不符拒絕並刪 zip）→ 解壓到 `releases/<new>`
   （Windows 用 PowerShell `Expand-Archive`，其他用 `unzip`；zip 結構容錯：
   `server.js` 在根目錄、`local-backend/` 或 `<repo>-main/local-backend/` 都可）
   → 切換 current → 重啟 → 15 秒健康檢查，失敗回滾並記錄 `lastFailedVersion`。
3. **尾盤鎖**：`user_data/data.json` 有 armed 樓（`status:'armed'`/`armed:true`，結標時間讀
   lot 或其 post 的 `closeAt`）且距結標 <15 分鐘（或結標後 30 分鐘內，延時結標可能還在跑）
   → 延後升級，下次輪詢再試；下載前與切換前各查一次。data.json 讀不到也 fail-safe 延後。
4. **手機觸發**：server 端點寫入 `user_data/update-request.flag` → watchdog 2 秒內發現、
   刪 flag、立刻檢查更新。
5. 健康後崩潰自動重啟同版；60 秒內崩 3 次回滾上一版。

### Env 變數（可覆寫）
| 變數 | 預設 | 說明 |
|---|---|---|
| `PORT` | `8787` | server 埠（健康檢查打 127.0.0.1:PORT/health） |
| `USER_DATA_DIR` | `<local-backend>/user_data` | 傳給 server 的資料目錄 |
| `WATCHDOG_BASE_DIR` | watchdog.js 所在目錄 | releases/user_data/current.json 的根 |
| `WATCHDOG_REMOTE_VERSION_URL` | `https://raw.githubusercontent.com/lhx9639/fb-auction-platform/main/backend-version.json` | 遠端版本檔 |
| `WATCHDOG_POLL_MS` | `60000`（60 秒） | 輪詢間隔 |
| `WATCHDOG_HEALTH_TIMEOUT_MS` | `15000` | 健康檢查時限 |
| `WATCHDOG_FLAG_POLL_MS` | `2000` | flag 監看間隔 |
| `WATCHDOG_TAIL_LOCK_MS` | `900000`（15 分鐘） | 尾盤鎖窗口 |
| `WATCHDOG_INITIAL_CHECK_MS` | `15000`（0=停用） | 啟動後首次檢查延遲 |

### 發布新版後端（維護者）
1. 改版後把 `local-backend/` 打包成 zip，**建議上傳 GitHub Release 資產**（位元組固定、sha 穩定）。
   repo 根目錄 `backend-version.json` 範本的 `zipUrl` 先指向 main.zip
   （`https://github.com/lhx9639/fb-auction-platform/archive/refs/heads/main.zip`），
   但 GitHub archive zip 的 sha 不保證長期穩定、且每次 push 都變，正式發布請改用 release 資產 URL。
2. 算 zip 的 SHA-256 填入 `backend-version.json` 的 `sha256`（**發布時必須填實值**）：
   Windows PowerShell：`Get-FileHash .\backend.zip -Algorithm SHA256`
   Linux/macOS：`sha256sum backend.zip`
3. 同步 bump `version`、`versionCode`（只增不減，watchdog 優先比 versionCode）、`changelog`、`minNode`，push 到 main。
4. `sha256` 若為 `"PENDING"`（範本預設）或未填，watchdog 會**跳過升級並在 log 明講**，不會假裝已更新。
   Node 版本低於 `minNode` 也跳過。版本號只允許英數與 `. _ -`（防路徑穿越）。

### 測試
`node test-watchdog.js`：本機暫存目錄 + 本機 HTTP 供應 manifest/zip，真下載+sha256+解壓，
驗證 flag 觸發升級、壞版回滾、sha256 不符拒絕、尾盤鎖延後、PENDING 跳過（healthTimeoutMs 注入縮短）。

## v0.4 真平台（North Star）
流程只兩步：①丟 FB 連結自動拆標 ②設頂標武裝。其餘自動：同步現價/出價者、防尾三模式（無/單樓延/全圖延）、T-6/跟喊代標、斷線紅框告警、查價背景佇列分流。
- 首次：雙擊 `login_fb.bat` 本人登入 FB 一次 → 雙擊 `start.bat`（或 `start-watchdog.bat` 自動升級版）。
- **Dry-Run 預設開**：只記錄將出價不真送出；更多頁可切換真出價。先用 Dry-Run 驗證一場再開真。
- 資料在 `user_data/`（data.json + fb-profile 登入態），升級不覆蓋；切勿上傳/分享。
- 開機自啟：雙擊 `install_autostart.bat`。

## 風控 + 推播
- 異常跳價熔斷：單次跳 >20標且>3倍（或>50標）自動停喊該樓+推播，平台手動清除熔斷才恢復。
- 防重送鎖：同樓同額送出前落持久鎖，重啟不重送。同步間隔 jitter ±20%、跟喊 0~2 秒隨機。
- 推播設定：複製 `notify.example.json` 到 `user_data/notify.json` 填 Telegram/Discord（不進 repo）。
  4類事件：被超車 / 已出價 / 結標結果 / 斷線熔斷告警。
