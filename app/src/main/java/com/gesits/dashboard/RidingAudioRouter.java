package com.gesits.dashboard;

import android.app.Notification;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.media.AudioAttributes;
import android.media.AudioDeviceInfo;
import android.media.AudioFocusRequest;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioTrack;
import android.os.Build;
import android.provider.Settings;
import android.service.notification.StatusBarNotification;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Filter Audio Mode Riding & Routing Chime Notifikasi ke Bluetooth Audio Receiver.
 *
 * Prinsip privasi & keselamatan:
 * - Untuk aplikasi perpesanan/lainnya yang masuk whitelist, kelas ini TIDAK PERNAH membaca
 *   EXTRA_TITLE, EXTRA_TEXT, nama pengirim, atau isi pesan — hanya memeriksa nama paket
 *   dan memutar nada notifikasi singkat (chime) via USAGE_MEDIA ke speaker Bluetooth.
 * - Menggunakan Mode Jangan Ganggu (DND) bertipe ALARMS/PRIORITY saat Mode Riding aktif
 *   untuk membungkam notifikasi acak dari sistem/aplikasi lain agar tidak bocor ke speaker motor,
 *   sementara stream media (AVAS, TTS navigasi, dan chime whitelist) tetap terdengar jelas.
 */
public final class RidingAudioRouter {
    private static final String TAG = "RidingAudio";
    private static final String PREFS = "riding_audio_filter";

    private static final String KEY_ENABLED = "enabled";
    private static final String KEY_AUTO_CONNECT = "auto_on_connect";
    private static final String KEY_MUTE_DND = "mute_others_dnd";
    private static final String KEY_DND_MODE = "dnd_mode"; // "alarms" | "priority"
    private static final String KEY_CHIME_STYLE = "chime_style"; // "soft" | "double" | "bell"
    private static final String KEY_CHIME_VOL = "chime_vol_pct";
    private static final String KEY_COOLDOWN_SEC = "cooldown_sec";
    private static final String KEY_WHITELIST = "whitelist_pkgs";
    private static final String KEY_DND_APPLIED = "dnd_applied_by_us";
    private static final String KEY_PREV_FILTER = "prev_interruption_filter";

    private static final Set<String> POPULAR_MESSAGING = new HashSet<>(Arrays.asList(
            "com.whatsapp",
            "com.whatsapp.w4b",
            "org.telegram.messenger",
            "org.telegram.plus",
            "jp.naver.line.android",
            "com.facebook.orca",
            "com.instagram.android",
            "com.google.android.apps.messaging",
            "com.samsung.android.messaging",
            "com.discord",
            "org.thoughtcrime.securesms",
            "com.bbm",
            "com.Slack"
    ));

    private static final Set<String> POPULAR_NAV = new HashSet<>(Arrays.asList(
            "com.google.android.apps.maps",
            "com.waze"
    ));

    private static final Map<String, Long> lastChimeMsByPkg = new ConcurrentHashMap<>();
    private static final ExecutorService chimePool = Executors.newSingleThreadExecutor();
    private static volatile boolean motorConnected = false;

    private RidingAudioRouter() {}

    private static SharedPreferences prefs(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    public static Set<String> getWhitelist(Context ctx) {
        Set<String> out = new HashSet<>();
        String raw = prefs(ctx).getString(KEY_WHITELIST, "[]");
        try {
            JSONArray arr = new JSONArray(raw);
            for (int i = 0; i < arr.length(); i++) {
                String p = arr.optString(i, "").trim();
                if (!p.isEmpty()) out.add(p);
            }
        } catch (Exception ignored) {}
        return out;
    }

    public static boolean isNotifListenerGranted(Context ctx) {
        try {
            String s = Settings.Secure.getString(ctx.getContentResolver(), "enabled_notification_listeners");
            return s != null && s.contains(ctx.getPackageName());
        } catch (Exception e) {
            return false;
        }
    }

    public static boolean isDndAccessGranted(Context ctx) {
        if (Build.VERSION.SDK_INT < 23) return true;
        try {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            return nm != null && nm.isNotificationPolicyAccessGranted();
        } catch (Exception e) {
            return false;
        }
    }

    public static boolean isFilterEffectivelyActive(Context ctx) {
        SharedPreferences sp = prefs(ctx);
        if (!sp.getBoolean(KEY_ENABLED, false)) return false;
        if (sp.getBoolean(KEY_AUTO_CONNECT, true)) {
            return motorConnected;
        }
        return true;
    }

    /** Dipanggil saat status koneksi Bluetooth ke motor berubah. */
    public static void onMotorConnectionChanged(Context ctx, boolean connected) {
        motorConnected = connected;
        syncDndState(ctx);
    }

    /** Sinkronkan state DND sistem sesuai pengaturan Mode Riding (aman, mengembalikan filter awal user). */
    public static synchronized void syncDndState(Context ctx) {
        if (Build.VERSION.SDK_INT < 23) return;
        SharedPreferences sp = prefs(ctx);
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        boolean shouldMute = sp.getBoolean(KEY_ENABLED, false)
                && sp.getBoolean(KEY_MUTE_DND, true)
                && (!sp.getBoolean(KEY_AUTO_CONNECT, true) || motorConnected);

        if (!nm.isNotificationPolicyAccessGranted()) {
            if (sp.getBoolean(KEY_DND_APPLIED, false)) {
                sp.edit().putBoolean(KEY_DND_APPLIED, false).apply();
            }
            return;
        }

        try {
            boolean appliedByUs = sp.getBoolean(KEY_DND_APPLIED, false);
            if (shouldMute) {
                int targetFilter = "priority".equals(sp.getString(KEY_DND_MODE, "alarms"))
                        ? NotificationManager.INTERRUPTION_FILTER_PRIORITY
                        : NotificationManager.INTERRUPTION_FILTER_ALARMS;
                int current = nm.getCurrentInterruptionFilter();
                if (!appliedByUs) {
                    sp.edit()
                            .putInt(KEY_PREV_FILTER, current)
                            .putBoolean(KEY_DND_APPLIED, true)
                            .apply();
                }
                if (current != targetFilter) {
                    nm.setInterruptionFilter(targetFilter);
                    Log.i(TAG, "DND Mode Riding diaktifkan (filter=" + targetFilter + ", prev=" + current + ")");
                }
            } else if (appliedByUs) {
                int prev = sp.getInt(KEY_PREV_FILTER, NotificationManager.INTERRUPTION_FILTER_ALL);
                sp.edit().putBoolean(KEY_DND_APPLIED, false).apply();
                if (nm.getCurrentInterruptionFilter() != prev) {
                    nm.setInterruptionFilter(prev);
                    Log.i(TAG, "DND Mode Riding dimatikan — dikembalikan ke filter=" + prev);
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "syncDndState gagal: " + e.getMessage());
        }
    }

    /** Dipanggil oleh MapsNotifListener setiap ada notifikasi masuk. */
    public static void onNotificationPosted(Context ctx, StatusBarNotification sbn) {
        if (sbn == null) return;
        if (!isFilterEffectivelyActive(ctx)) return;

        String pkg = sbn.getPackageName();
        if (pkg == null || pkg.isEmpty() || pkg.equals(ctx.getPackageName())) return;

        Set<String> whitelist = getWhitelist(ctx);
        if (!whitelist.contains(pkg)) return;

        Notification n = sbn.getNotification();
        if (n == null) return;

        // Lewati notifikasi ongoing / layanan latar belakang / ringkasan grup agar tidak berbunyi berulang
        int flags = n.flags;
        if ((flags & Notification.FLAG_ONGOING_EVENT) != 0) return;
        if ((flags & Notification.FLAG_GROUP_SUMMARY) != 0) return;
        if ((flags & Notification.FLAG_FOREGROUND_SERVICE) != 0) return;

        // Cek cooldown per aplikasi
        long now = System.currentTimeMillis();
        long cooldownMs = Math.max(1, prefs(ctx).getInt(KEY_COOLDOWN_SEC, 4)) * 1000L;
        Long prev = lastChimeMsByPkg.get(pkg);
        if (prev != null && (now - prev) < cooldownMs) return;
        lastChimeMsByPkg.put(pkg, now);

        // PRIVASI: Sengaja TIDAK membaca EXTRA_TITLE, EXTRA_TEXT, atau identitas pengirim.
        // Hanya memutar nada notifikasi singkat ke speaker Bluetooth.
        SharedPreferences sp = prefs(ctx);
        String style = sp.getString(KEY_CHIME_STYLE, "double");
        int volPct = sp.getInt(KEY_CHIME_VOL, 80);
        playChimeAsync(ctx.getApplicationContext(), style, volPct);
    }

    public static void testChime(Context ctx, String style, int volPct) {
        String safeStyle = (style == null || style.isEmpty())
                ? prefs(ctx).getString(KEY_CHIME_STYLE, "double") : style;
        int safeVol = Math.max(20, Math.min(100, volPct));
        playChimeAsync(ctx.getApplicationContext(), safeStyle, safeVol);
    }

    private static AudioDeviceInfo findBluetoothAudioOutput(AudioManager am) {
        if (Build.VERSION.SDK_INT < 23 || am == null) return null;
        try {
            AudioDeviceInfo[] devs = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS);
            AudioDeviceInfo fallback = null;
            for (AudioDeviceInfo d : devs) {
                int t = d.getType();
                if (t == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP) {
                    return d;
                }
                if (Build.VERSION.SDK_INT >= 31 && (t == AudioDeviceInfo.TYPE_BLE_SPEAKER || t == AudioDeviceInfo.TYPE_BLE_HEADSET)) {
                    fallback = d;
                } else if (fallback == null && t == AudioDeviceInfo.TYPE_HEARING_AID) {
                    fallback = d;
                }
            }
            return fallback;
        } catch (Exception e) {
            return null;
        }
    }

    private static void playChimeAsync(Context ctx, String style, int volPct) {
        final String st = (style == null) ? "double" : style;
        final float gain = Math.max(0.15f, Math.min(1.0f, volPct / 100f)) * 0.85f;
        chimePool.execute(() -> {
            AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
            AudioFocusRequest focusReq = null;
            boolean focusGranted = false;
            AudioTrack track = null;
            try {
                AudioAttributes attrs = new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build();

                if (am != null) {
                    if (Build.VERSION.SDK_INT >= 26) {
                        focusReq = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                                .setAudioAttributes(attrs)
                                .setOnAudioFocusChangeListener(focusChange -> {})
                                .build();
                        focusGranted = am.requestAudioFocus(focusReq) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
                    } else {
                        focusGranted = am.requestAudioFocus(null, AudioManager.STREAM_MUSIC,
                                AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
                    }
                }

                final int sr = 44100;
                short[] pcm = synthesizeChime(st, sr, gain);
                AudioFormat fmt = new AudioFormat.Builder()
                        .setSampleRate(sr)
                        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                        .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                        .build();

                track = new AudioTrack.Builder()
                        .setAudioAttributes(attrs)
                        .setAudioFormat(fmt)
                        .setBufferSizeInBytes(Math.max(pcm.length * 2, AudioTrack.getMinBufferSize(sr,
                                AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)))
                        .setTransferMode(AudioTrack.MODE_STATIC)
                        .build();

                if (Build.VERSION.SDK_INT >= 23) {
                    AudioDeviceInfo btOut = findBluetoothAudioOutput(am);
                    if (btOut != null) {
                        track.setPreferredDevice(btOut);
                    }
                }

                track.write(pcm, 0, pcm.length);
                track.play();
                long waitMs = Math.max(180L, (pcm.length * 1000L / sr) + 120L);
                Thread.sleep(waitMs);
            } catch (Exception e) {
                Log.w(TAG, "playChime gagal: " + e.getMessage());
            } finally {
                if (track != null) {
                    try { track.stop(); } catch (Exception ignored) {}
                    try { track.release(); } catch (Exception ignored) {}
                }
                if (am != null && focusGranted) {
                    try {
                        if (Build.VERSION.SDK_INT >= 26 && focusReq != null) {
                            am.abandonAudioFocusRequest(focusReq);
                        } else {
                            am.abandonAudioFocus(null);
                        }
                    } catch (Exception ignored) {}
                }
            }
        });
    }

    private static short[] synthesizeChime(String style, int sr, float gain) {
        if ("soft".equals(style)) {
            return renderNotes(sr, gain, new double[][]{{784.0, 0.16, 0.0}}); // G5 lembut
        }
        if ("bell".equals(style)) {
            return renderBell(sr, gain, 1046.5, 0.42); // C6 lonceng jernih
        }
        // Default: "double" (E5 -> B5 bersih, khas notif motor)
        return renderNotes(sr, gain, new double[][]{
                {659.25, 0.11, 0.04},
                {987.77, 0.19, 0.0}
        });
    }

    private static short[] renderNotes(int sr, float gain, double[][] notes) {
        int total = 0;
        for (double[] n : notes) {
            total += (int) ((n[1] + n[2]) * sr);
        }
        short[] buf = new short[Math.max(1, total)];
        int pos = 0;
        for (double[] n : notes) {
            double freq = n[0];
            int len = (int) (n[1] * sr);
            int gap = (int) (n[2] * sr);
            int attack = Math.min(len / 5, (int) (0.012 * sr));
            for (int i = 0; i < len && pos + i < buf.length; i++) {
                double t = (double) i / sr;
                double env = i < attack ? (double) i / Math.max(1, attack)
                        : Math.exp(-5.0 * (double) (i - attack) / Math.max(1, len - attack));
                double wave = Math.sin(2.0 * Math.PI * freq * t)
                        + 0.25 * Math.sin(4.0 * Math.PI * freq * t);
                double s = wave * env * gain * 0.78;
                buf[pos + i] = (short) Math.max(-32767, Math.min(32767, s * 32767.0));
            }
            pos += len + gap;
        }
        return buf;
    }

    private static short[] renderBell(int sr, float gain, double freq, double durSec) {
        int len = (int) (durSec * sr);
        short[] buf = new short[Math.max(1, len)];
        int attack = (int) (0.006 * sr);
        for (int i = 0; i < len; i++) {
            double t = (double) i / sr;
            double env = i < attack ? (double) i / Math.max(1, attack)
                    : Math.exp(-6.2 * (double) (i - attack) / Math.max(1, len - attack));
            double wave = 0.70 * Math.sin(2.0 * Math.PI * freq * t)
                    + 0.22 * Math.sin(2.0 * Math.PI * freq * 2.0 * t)
                    + 0.08 * Math.sin(2.0 * Math.PI * freq * 3.01 * t);
            double s = wave * env * gain * 0.90;
            buf[i] = (short) Math.max(-32767, Math.min(32767, s * 32767.0));
        }
        return buf;
    }

    public static void saveConfigJson(Context ctx, String json) {
        try {
            JSONObject o = new JSONObject(json == null ? "{}" : json);
            SharedPreferences sp = prefs(ctx);
            SharedPreferences.Editor ed = sp.edit();
            if (o.has("enabled")) ed.putBoolean(KEY_ENABLED, o.optBoolean("enabled", false));
            if (o.has("autoOnConnect")) ed.putBoolean(KEY_AUTO_CONNECT, o.optBoolean("autoOnConnect", true));
            if (o.has("muteOthersViaDnd")) ed.putBoolean(KEY_MUTE_DND, o.optBoolean("muteOthersViaDnd", true));
            if (o.has("dndMode")) {
                String dm = o.optString("dndMode", "alarms");
                ed.putString(KEY_DND_MODE, "priority".equals(dm) ? "priority" : "alarms");
            }
            if (o.has("chimeStyle")) {
                String cs = o.optString("chimeStyle", "double");
                if (!"soft".equals(cs) && !"bell".equals(cs)) cs = "double";
                ed.putString(KEY_CHIME_STYLE, cs);
            }
            if (o.has("chimeVolumePct")) {
                ed.putInt(KEY_CHIME_VOL, Math.max(20, Math.min(100, o.optInt("chimeVolumePct", 80))));
            }
            if (o.has("cooldownSec")) {
                ed.putInt(KEY_COOLDOWN_SEC, Math.max(1, Math.min(60, o.optInt("cooldownSec", 4))));
            }
            if (o.has("whitelist")) {
                JSONArray arr = o.optJSONArray("whitelist");
                JSONArray clean = new JSONArray();
                Set<String> seen = new HashSet<>();
                if (arr != null) {
                    for (int i = 0; i < arr.length(); i++) {
                        String p = arr.optString(i, "").trim();
                        if (!p.isEmpty() && seen.add(p)) clean.put(p);
                    }
                }
                ed.putString(KEY_WHITELIST, clean.toString());
            }
            ed.apply();
            syncDndState(ctx);
        } catch (Exception e) {
            Log.w(TAG, "saveConfigJson gagal: " + e.getMessage());
        }
    }

    public static String getStatusJson(Context ctx) {
        try {
            SharedPreferences sp = prefs(ctx);
            JSONObject o = new JSONObject();
            o.put("enabled", sp.getBoolean(KEY_ENABLED, false));
            o.put("autoOnConnect", sp.getBoolean(KEY_AUTO_CONNECT, true));
            o.put("muteOthersViaDnd", sp.getBoolean(KEY_MUTE_DND, true));
            o.put("dndMode", sp.getString(KEY_DND_MODE, "alarms"));
            o.put("chimeStyle", sp.getString(KEY_CHIME_STYLE, "double"));
            o.put("chimeVolumePct", sp.getInt(KEY_CHIME_VOL, 80));
            o.put("cooldownSec", sp.getInt(KEY_COOLDOWN_SEC, 4));
            o.put("dndGranted", isDndAccessGranted(ctx));
            o.put("dndActive", sp.getBoolean(KEY_DND_APPLIED, false));
            o.put("notifListenerGranted", isNotifListenerGranted(ctx));
            o.put("motorConnected", motorConnected);
            o.put("effectiveActive", isFilterEffectivelyActive(ctx));

            JSONArray wl = new JSONArray();
            for (String p : getWhitelist(ctx)) wl.put(p);
            o.put("whitelist", wl);

            AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
            AudioDeviceInfo bt = findBluetoothAudioOutput(am);
            o.put("btAudioConnected", bt != null);
            String btName = "";
            if (bt != null && Build.VERSION.SDK_INT >= 23 && bt.getProductName() != null) {
                btName = bt.getProductName().toString().trim();
            }
            o.put("btAudioName", btName);
            return o.toString();
        } catch (Exception e) {
            return "{}";
        }
    }

    /** Daftar aplikasi launcher yang terpasang (tanpa QUERY_ALL_PACKAGES, pakai <queries> intent MAIN/LAUNCHER). */
    public static String getSelectableAppsJson(Context ctx) {
        try {
            PackageManager pm = ctx.getPackageManager();
            String selfPkg = ctx.getPackageName();
            Set<String> wl = getWhitelist(ctx);

            Intent mainIntent = new Intent(Intent.ACTION_MAIN, null);
            mainIntent.addCategory(Intent.CATEGORY_LAUNCHER);
            List<ResolveInfo> resolved = pm.queryIntentActivities(mainIntent, 0);

            Map<String, JSONObject> map = new LinkedHashMap<>();
            if (resolved != null) {
                for (ResolveInfo ri : resolved) {
                    if (ri.activityInfo == null) continue;
                    String pkg = ri.activityInfo.packageName;
                    if (pkg == null || pkg.isEmpty() || pkg.equals(selfPkg) || map.containsKey(pkg)) continue;
                    CharSequence cs = ri.loadLabel(pm);
                    String label = cs == null ? pkg : cs.toString().trim();
                    if (label.isEmpty()) label = pkg;
                    JSONObject item = new JSONObject();
                    item.put("pkg", pkg);
                    item.put("label", label);
                    item.put("isMessaging", POPULAR_MESSAGING.contains(pkg));
                    item.put("isNav", POPULAR_NAV.contains(pkg));
                    item.put("selected", wl.contains(pkg));
                    map.put(pkg, item);
                }
            }

            List<JSONObject> list = new ArrayList<>(map.values());
            Collections.sort(list, (a, b) -> {
                boolean as = a.optBoolean("selected", false), bs = b.optBoolean("selected", false);
                if (as != bs) return as ? -1 : 1;
                int ar = a.optBoolean("isMessaging", false) ? 0 : (a.optBoolean("isNav", false) ? 1 : 2);
                int br = b.optBoolean("isMessaging", false) ? 0 : (b.optBoolean("isNav", false) ? 1 : 2);
                if (ar != br) return Integer.compare(ar, br);
                return a.optString("label", "").toLowerCase(Locale.US)
                        .compareTo(b.optString("label", "").toLowerCase(Locale.US));
            });

            JSONArray out = new JSONArray();
            for (JSONObject item : list) out.put(item);
            return out.toString();
        } catch (Exception e) {
            return "[]";
        }
    }

    public static void openDndSettings(Context ctx) {
        if (Build.VERSION.SDK_INT < 23) return;
        try {
            Intent i = new Intent(Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(i);
        } catch (Exception ignored) {}
    }

    public static void openBluetoothSettings(Context ctx) {
        try {
            Intent i = new Intent(Settings.ACTION_BLUETOOTH_SETTINGS);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(i);
        } catch (Exception ignored) {}
    }
}
