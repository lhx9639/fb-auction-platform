# BLOCKER 說明（Gemini 緊急糾偏 Round 1 回覆）

## 問題：APK 能不能直連原本 Muse 環境裡「有 FB 連接器的真主平台」？
**不能。BLOCKER 成立，原因如下（誠實說明，不降級交差）：**

1. 原平台是 Muse Space（slug `fbjing-biao-zhi-hui-ping-tai`），後端、資料庫、
   FB 瀏覽器派送都在 Muse runtime 內執行，沒有獨立 HTTP 後端可匯出。
2. Space 公開連結被內容審查擋下（`public_link.url = null`），沒有可讓手機
   外部開啟的 HTTPS 網址；Cloudflare Tunnel / Tailscale 只能轉發「已有服務」，
   runtime 內沒有可轉發的埠，隧道無處可接。
3. 就算能發布公開副本，副本資料與正式平台不同步，看到的不是即時競標狀態，
   等於斷線遙控器——Shin 已明說不要。

## 定案路線：完整平台部署到 HP 筆電 + Tailscale（已啟動）
- 筆電跑本機後端（`server.js`，port 8787），手機 APK 經 Tailscale 私網
  `http://100.80.141.119:8787` 直達，已實機驗證開啟即進平台。
- FB 自動拆樓/同步現價改由**筆電瀏覽器登入態**執行（Phase 2，`fb-connector.js`）：
  登入由 Shin 本人操作，程式不經手密碼；登入態只存筆電 `fb-profile/`。
- 手貼內文拆樓保留為**離線備援**（FB 連接器失敗時用），已修 emoji 編號、
  子說明行合併、規則欄位萃取、樓層正序。

## Phase 2 現況（骨架已可啟動，未宣稱完成）
- 已做：`/api/fb/status`、`/api/fb/sync`、留言出價解析（`parseBidComments`，有自測）、
  `start-fb-login.bat` 登入流程、未就緒時回 501 + BLOCKER 步驟，不假裝同步。
- 未做/待實機：筆電安裝 `playwright-core` 後 Shin 登入一次，實測留言擷取選擇器；
  FB 改版或風控擋下時需調整。T-6 代標執行器、社團巡查、雙來源查價尚未串接，
  在串接完成前平台會明示「尚未串接」，不冒充真平台功能。
