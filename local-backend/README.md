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
