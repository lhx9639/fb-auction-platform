# FB競標智慧平台 本機後端 v0.1（Tailscale 路線 Phase 1）
Shin 決定不再在 Muse 上使用平台，改本機後端 + Tailscale 私網 + APK 直達。

## 啟動（筆電，需 Node >=18）
Windows: 雙擊 start-windows.bat；或 `node server.js`（預設 port 8787）
## Tailscale
1. 筆電與手機都登入同一 Tailscale 帳號並連線。
2. 筆電查 Tailscale IP（100.x.x.x），手機瀏覽器開 http://<IP>:8787 驗證。
3. 把該網址填入 repo endpoint.json 的 platformUrl，APK 下次啟動自動導流直達。
   注意：APK 驗證平台標記需頁面含「FB競標」字樣（本前端已含）；http 私網若被 WebView 擋 mixed content，需下一版 APK 放行 cleartext 私網。
## 已實作
VIP 前端（首頁/待代標/推文/更多）、拆標（貼連結+內文一行一樓）、頂標武裝、/health、JSON 持久化。
## 未實作（誠實範圍）
FB 自動同步現價、T-6 代標執行器、社團巡查、查價：需 Phase 2（本機瀏覽器自動化 + FB 登入由 Shin 本人操作），目前現價手動更新，不假裝即時。
