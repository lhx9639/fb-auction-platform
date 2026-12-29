# 本機後端封裝包評估（2026-12-29，情境 B）

## 結論
目前**不能**把正式平台封裝成本機後端包直接給 APK 連。誠實界定如下，不做斷線遙控器。

## 為什麼
- 正式平台是 Muse Space（`fbjing-biao-zhi-hui-ping-tai`）：前端 + server actions + 資料庫都在 Muse runtime，**沒有可匯出的獨立 HTTP 後端**，也沒有公開固定網址（public link 被內容審查擋下）。
- 拆標/同步/代標派送依賴 Muse 的瀏覽器執行器與排程，這部分無法搬到本機封裝包。
- 公開副本資料與正式平台不同步，封裝靜態前端只會得到看不到即時資料的空殼（斷線遙控器），已明確拒絕。

## 可封裝 / 不可封裝
| 項目 | 可否 | 說明 |
|---|---|---|
| APK 薄殼 + 一鍵更新 | ✅ 已完成 | 固定 keystore、PackageInstaller |
| endpoint.json 自動導流 | ✅ v1.0.9 | 有網址填入即全裝置自動導流 |
| 平台前端靜態檔 | ⚠️ 可封但無用 | 無後端資料，僅展示 |
| 平台後端/資料庫 | ❌ | 在 Space runtime，無匯出介面 |
| FB 瀏覽器派送/排程 | ❌ | Muse runtime 專屬 |

## 未來可行路線（需 Shin 拍板）
1. **Tailscale + 本機後端重寫**：把平台邏輯重寫成可在 Shin 筆電跑的服務，手機經 Tailscale 固定內網位址連，填入 endpoint.json。工程量大，需另開專案。
2. **Cloudflare Tunnel**：同上需本機後端 + 網域 + Access 驗證。
3. **維持現況**：正式平台在 Muse App 使用，APK 做更新殼 + endpoint 導流待命（目前採此）。

## v1.0.9 已落地
endpoint.json 導流、VIP 啟動過場、8 秒斷線卡片、移除原生頂列（全螢幕 + JS Bridge 整合更多頁）。
