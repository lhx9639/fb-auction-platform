#!/usr/bin/env bash
# Generate the FIXED release keystore for the FB競標 shell and print the
# commands to store it in GitHub Secrets. Run this ONCE on Shin's own
# machine (needs a JDK for keytool + the gh CLI). The keystore file and
# its passwords must NEVER be committed to the repo; losing this keystore
# means future APKs can no longer update over installed ones.
set -euo pipefail

KEYSTORE="${1:-$HOME/fb-auction-release.keystore}"
ALIAS="${KEY_ALIAS:-fbauction}"
REPO="lhx9639/fb-auction-platform"

if ! command -v keytool >/dev/null 2>&1; then
  echo "找不到 keytool：請先安裝 JDK 17（例如 Temurin）再重跑。" >&2
  exit 1
fi
if [ -e "$KEYSTORE" ]; then
  echo "已存在 $KEYSTORE —— 固定簽章只能有一把，拒絕覆蓋。" >&2
  echo "若確定要換新鑰匙（舊版將無法直接覆蓋更新），請先自行備份並手動刪除。" >&2
  exit 1
fi

echo "將產生固定簽章 keystore：$KEYSTORE（alias: $ALIAS）"
echo "keytool 會互動詢問 keystore 密碼與憑證資訊；密碼請用密碼管理器保存，遺失無法找回。"
keytool -genkeypair -v \
  -keystore "$KEYSTORE" \
  -alias "$ALIAS" \
  -keyalg RSA -keysize 2048 -validity 10000 \
  -storetype PKCS12
chmod 600 "$KEYSTORE"

# base64 without line wrapping (GNU -w0; macOS base64 wraps by default).
if base64 --help 2>&1 | grep -q -- '-w'; then
  B64="$(base64 -w0 "$KEYSTORE")"
else
  B64="$(base64 -i "$KEYSTORE" | tr -d '\n')"
fi

cat <<EOF

完成。請把 keystore 備份到安全的地方（不要放進 repo），然後設定 GitHub Secrets：

  # 1) keystore 本體（base64）——下面這行含完整 keystore，請勿貼到公開場合
  gh secret set KEYSTORE_BASE64 --repo $REPO --body '<下方 base64>'
  # 2) 密碼與 alias（互動輸入，不進 shell history）
  gh secret set KEYSTORE_PASSWORD --repo $REPO
  gh secret set KEY_PASSWORD --repo $REPO
  gh secret set KEY_ALIAS --repo $REPO --body '$ALIAS'

KEYSTORE_BASE64 的值（複製整行）：
$B64

設定完後到 GitHub Actions 手動跑一次 "Build FB Auction APK"
（或 push android-shell/ 變更），成功後 APK 會發布到
https://github.com/$REPO/releases/download/apk-latest/fb-auction.apk
EOF
