# FB競標 Android 薄殼（android-shell）

原生薄殼 WebView，純 Java 單 Activity（`com.shin.fbauction.MainActivity`），
不用 Capacitor。舊的 `../android-app/` 是已棄用的遙控器專案，不要沿用其 www UI。

## 為什麼首次啟動要貼網址

平台（Muse Space `fbjing-biao-zhi-hui-ping-tai`）目前沒有公開 HTTPS 網址，
public link 被內容審查擋下。所以殼**不寫死任何猜測 URL**：

1. 首次啟動顯示設定頁，貼上平台網址（有「從剪貼簿貼上」按鈕）。
2. 網址存進 SharedPreferences，之後開啟直載該網址。
3. 之後可在「更多 ⋯ → 修改平台網址」更換或清除。

平台網域（含子網域）留在殼內；其他網域（facebook.com、snkrdunk.com、
getcollectr.com 等）跳外部 App／瀏覽器。JS／DOM storage 開、Cookie 持久化、
檔案上傳（`onShowFileChooser`）、返回鍵先回上一頁、首頁再按一次退出、
暗黑狀態列 `#0A0B0E`。

## 一鍵更新

- 啟動靜默檢查
  `https://raw.githubusercontent.com/lhx9639/fb-auction-platform/main/version.json`
  （`versionCode` / `versionName` / `apkUrl` / `changelog` / `forceUpdate` /
  `webBuildVersion`）。
- 有新版彈更新卡片（版本 + changelog + 立即更新／稍後；
  `forceUpdate: true` 時不可稍後、不可取消）。
- 下載顯示進度條，完成後用 FileProvider + `ACTION_VIEW` 安裝；
  未授權 `REQUEST_INSTALL_PACKAGES` 時引導跳系統
  「允許安裝未知應用程式」設定頁，授權後回 App 自動續裝。
- 「更多 ⋯」入口：手動檢查更新、網頁熱更新（清 WebView cache 後 reload，
  不清 Cookie／登入）、修改平台網址、回平台首頁、版本資訊
  （versionName／versionCode／網頁版號／平台網址）。

發新版：改 repo 根目錄 `version.json`（`versionCode` +1、`versionName`、
`changelog`，需要時 `forceUpdate`），push 到 `main` 即自動建置發布。
`versionCode`／`versionName` 由 Gradle 直接讀 `version.json` 注入，
單一真相來源。

## 固定簽章（推 repo 前 Shin 要做的事）

Release 一律用固定 keystore 簽，CI 從 GitHub Secrets 讀：
`KEYSTORE_BASE64` / `KEYSTORE_PASSWORD` / `KEY_ALIAS` / `KEY_PASSWORD`。
Secret 缺失時 workflow 與 Gradle 都會**明確失敗**，不會產生臨時簽章冒充。

在本機（有 JDK 17 + `gh` CLI）跑一次：

```bash
bash android-shell/scripts/make-keystore.sh
```

照它印出的指令設定 4 個 secrets，並把 keystore 檔備份好
（**絕不進 repo**；遺失就無法再覆蓋更新已安裝的 App）。

## CI 建置

`.github/workflows/build-apk.yml`：push `main` 且 `android-shell/**` 或
`version.json` 變更、或手動 `workflow_dispatch` 觸發。JDK 17 +
`gradle/actions/setup-gradle` 提供 Gradle 8.7（本專案在無 Java 的機器上
產生，**不含 gradle-wrapper.jar**，所以 CI 不用 `./gradlew`，直接跑
`gradle :app:assembleRelease`；AGP 8.5.2 需要 Gradle 8.7+／JDK 17）。
產出 `fb-auction.apk`，上傳 artifact 並發布／更新 GitHub Release
tag `apk-latest`（`gh release upload --clobber`），對應 `version.json`
的 `apkUrl`。

本機要編：裝 JDK 17 + Gradle 8.7 後
`cd android-shell && gradle :app:assembleDebug`；
release 需先 export `KEYSTORE_PATH` / `KEYSTORE_PASSWORD` /
`KEY_ALIAS` / `KEY_PASSWORD`。想補 wrapper：
`gradle wrapper --gradle-version 8.7` 後把 `gradlew*` 與
`gradle/wrapper/gradle-wrapper.jar` 一起 commit。

## 結構

```
android-shell/
  settings.gradle / build.gradle / gradle.properties
  gradle/wrapper/gradle-wrapper.properties   # 無 wrapper jar，CI 用 setup-gradle
  scripts/make-keystore.sh
  app/build.gradle                          # 讀 ../version.json + 固定簽章守衛
  app/src/main/AndroidManifest.xml          # INTERNET / REQUEST_INSTALL_PACKAGES / FileProvider
  app/src/main/java/com/shin/fbauction/MainActivity.java
  app/src/main/res/…                        # 暗黑主題、adaptive icon、file_paths
../version.json                             # 版號單一真相來源
../.github/workflows/build-apk.yml
```
