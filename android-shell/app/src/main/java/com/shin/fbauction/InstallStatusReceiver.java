package com.shin.fbauction;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.os.Build;
import android.util.Log;
import android.widget.Toast;

/**
 * Receives PackageInstaller session results for the one-tap self-update.
 * Using the session API (instead of ACTION_VIEW on the APK file) means no
 * "choose an app" chooser (Termux etc.) and real install failure codes are
 * surfaced to the user instead of a bare 「未安裝應用程式」.
 */
public class InstallStatusReceiver extends BroadcastReceiver {

    private static final String TAG = "FbAuctionShell";
    public static final String ACTION_INSTALL_STATUS =
            "com.shin.fbauction.INSTALL_STATUS";
    /** Timestamp of the last status received; MainActivity's watchdog
     *  uses it to detect a session that never reports back. */
    public static volatile long lastStatusAt = 0L;

    @Override
    public void onReceive(Context context, Intent intent) {
        lastStatusAt = System.currentTimeMillis();
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, -999);
        String message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
        Log.i(TAG, "Install status=" + status + " message=" + message);

        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent confirm = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                    ? intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent.class)
                    : intent.getParcelableExtra(Intent.EXTRA_INTENT);
            if (confirm != null) {
                confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                try {
                    context.startActivity(confirm);
                    return;
                } catch (Exception e) {
                    Log.w(TAG, "Cannot launch install confirmation", e);
                    show(context, "安裝失敗（開啟確認畫面）",
                            "無法開啟系統安裝確認畫面。\n\n原始錯誤：" + e);
                    return;
                }
            }
            show(context, "安裝失敗（開啟確認畫面）",
                    "系統要求使用者確認，但沒有提供確認畫面（EXTRA_INTENT 為空）。"
                            + "\n\n系統訊息：" + message);
            return;
        }

        if (status == PackageInstaller.STATUS_SUCCESS) {
            MainActivity.updateInFlight = false;
            Toast.makeText(context, "更新安裝成功", Toast.LENGTH_LONG).show();
            return;
        }
        if (status == PackageInstaller.STATUS_FAILURE_ABORTED) {
            // User cancelled the system confirmation: light hint only,
            // no error dialog, and unlock so they can retry.
            MainActivity.updateInFlight = false;
            Toast.makeText(context, "已取消更新", Toast.LENGTH_SHORT).show();
            return;
        }
        MainActivity.updateInFlight = false;

        String detail = describe(status);
        if (message != null && !message.isEmpty()) {
            detail += "\n\n系統訊息：" + message;
        }
        show(context, "安裝失敗（錯誤碼 " + status + "）", detail);
    }

    private void show(Context context, String title, String body) {
        // BroadcastReceiver context cannot always show a dialog; try the
        // foreground activity first, fall back to a long toast.
        Activity activity = MainActivity.foregroundActivity();
        if (activity != null && !activity.isFinishing()) {
            activity.runOnUiThread(() -> new AlertDialog.Builder(activity)
                    .setTitle(title)
                    .setMessage(body)
                    .setPositiveButton("知道了", null)
                    .show());
        } else {
            Toast.makeText(context, title + "：" + body, Toast.LENGTH_LONG).show();
        }
    }

    static String describe(int status) {
        switch (status) {
            case PackageInstaller.STATUS_FAILURE:
                return "STATUS_FAILURE：安裝失敗（未指定原因）。";
            case PackageInstaller.STATUS_FAILURE_BLOCKED:
                return "STATUS_FAILURE_BLOCKED：被系統或 Play 安全防護封鎖。";
            case PackageInstaller.STATUS_FAILURE_ABORTED:
                return "STATUS_FAILURE_ABORTED：安裝被取消。";
            case PackageInstaller.STATUS_FAILURE_INVALID:
                return "STATUS_FAILURE_INVALID：APK 無效或損壞（INSTALL_FAILED_INVALID_APK）。";
            case PackageInstaller.STATUS_FAILURE_CONFLICT:
                return "STATUS_FAILURE_CONFLICT：與已安裝版本衝突，"
                        + "常見原因為簽章不一致（INSTALL_FAILED_UPDATE_INCOMPATIBLE）"
                        + "或版本號較舊（INSTALL_FAILED_VERSION_DOWNGRADE）。";
            case PackageInstaller.STATUS_FAILURE_STORAGE:
                return "STATUS_FAILURE_STORAGE：儲存空間不足。";
            case PackageInstaller.STATUS_FAILURE_INCOMPATIBLE:
                return "STATUS_FAILURE_INCOMPATIBLE：裝置不相容。";
            default:
                return "未知安裝狀態碼 " + status + "。";
        }
    }

    /** Referenced so the compiler keeps the Build import honest on old APIs. */
    static boolean isAtLeastOreo() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.O;
    }
}
