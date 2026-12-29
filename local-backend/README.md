# FB競標智慧平台 本機後端 v0.1（Tailscale 路線 Phase 1）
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
VIP 前端（首頁/待代標/推文/更多）、拆標（貼連結+內文一行一樓）、頂標武裝、/health、JSON 持久化。
## 未實作（誠實範圍）
FB 自動同步現價、T-6 代標執行器、社團巡查、查價：需 Phase 2（本機瀏覽器自動化 + FB 登入由 Shin 本人操作），目前現價手動更新，不假裝即時。
