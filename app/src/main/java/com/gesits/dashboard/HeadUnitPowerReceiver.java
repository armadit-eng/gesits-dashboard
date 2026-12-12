package com.gesits.dashboard;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.util.Log;

/**
 * Receiver opsional untuk Mode Head-Unit Motor (mis. Google Pixel 3 dedicated di stang).
 * Default mode ini NONAKTIF (hu_enabled = false), sehingga pengguna aplikasi biasa
 * tidak terpengaruh sama sekali.
 */
public class HeadUnitPowerReceiver extends BroadcastReceiver {

    private static final String TAG = "HeadUnitReceiver";
    private static final String PREFS_NAME = "gesits_prefs";
    public static final String ACTION_HEAD_UNIT_POWER_OFF = "com.gesits.dashboard.HEAD_UNIT_POWER_OFF";
    public static final String EXTRA_TRIGGER = "head_unit_trigger";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null || intent.getAction() == null) return;
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        if (!prefs.getBoolean("hu_enabled", false)) {
            return; // Pengguna mode aplikasi biasa — abaikan total
        }

        String action = intent.getAction();
        Log.d(TAG, "Received action in Head-Unit mode: " + action);

        if (Intent.ACTION_BOOT_COMPLETED.equals(action)
                || "android.intent.action.QUICKBOOT_POWERON".equals(action)) {
            if (prefs.getBoolean("hu_auto_boot", true)) {
                launchMainActivity(context, "boot");
            }
        } else if (Intent.ACTION_POWER_CONNECTED.equals(action)) {
            if (prefs.getBoolean("hu_power_wake", true)) {
                launchMainActivity(context, "power_on");
            }
        } else if (Intent.ACTION_POWER_DISCONNECTED.equals(action)) {
            if (prefs.getBoolean("hu_power_sleep", true)) {
                Intent offIntent = new Intent(ACTION_HEAD_UNIT_POWER_OFF);
                offIntent.setPackage(context.getPackageName());
                context.sendBroadcast(offIntent);
            }
        }
    }

    public static void launchMainActivity(Context context, String trigger) {
        try {
            Intent launch = new Intent(context, MainActivity.class);
            launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK
                | Intent.FLAG_ACTIVITY_SINGLE_TOP
                | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
                | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            launch.putExtra(EXTRA_TRIGGER, trigger);
            context.startActivity(launch);
        } catch (Exception e) {
            Log.w(TAG, "Gagal launch MainActivity (" + trigger + "): " + e.getMessage());
        }
    }
}
