package com.gesits.dashboard;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Looper;
import android.os.IBinder;
import android.os.PowerManager;
import android.util.Log;

import java.util.List;

/**
 * Service foreground bertipe LOCATION untuk peta native & navigasi latar belakang.
 * Sejak Android 10 (dan diperketat di Android 14+), aplikasi yang layar/jendelanya mati hanya mendapat
 * update GPS terus-menerus jika memiliki service foreground bertipe location yang aktif DAN mendaftarkan
 * LocationListener selama service tersebut berjalan.
 */
public class NativeMapService extends Service {
    private static final String TAG = "NativeMapSvc";
    private static final String CHANNEL = "gesits_nativemap";
    private static final int NOTIF_ID = 7311;

    private static volatile NativeMapService instance = null;
    private static volatile boolean foregroundActive = false;

    private LocationManager lm;
    private boolean gpsRegistered = false;
    private PowerManager.WakeLock wakeLock;

    public static boolean isForegroundActive() {
        return foregroundActive && instance != null;
    }

    /** Memaksa service memasang ulang listener GPS (dipanggil watchdog saat GPS sepi > 10 dtk). */
    public static void rebindGps() {
        NativeMapService svc = instance;
        if (svc == null || !foregroundActive) return;
        try {
            svc.registerLocationUpdates(true);
        } catch (Throwable t) {
            Log.w(TAG, "rebindGps gagal: " + t.getMessage());
        }
    }

    private final LocationListener svcListener = new LocationListener() {
        @Override public void onLocationChanged(Location l) {
            if (l != null) NativeMapStreamer.onLocationFromService(l);
        }
        @Override public void onStatusChanged(String provider, int status, Bundle extras) {}
        @Override public void onProviderEnabled(String provider) {
            registerLocationUpdates(true);
        }
        @Override public void onProviderDisabled(String provider) {}
    };

    private boolean hasLocationPermission() {
        return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
                || checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (!hasLocationPermission()) {
            Log.w(TAG, "Izin lokasi belum diberikan — NativeMapService tidak dijalankan");
            foregroundActive = false;
            stopSelf();
            return START_NOT_STICKY;
        }
        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (Build.VERSION.SDK_INT >= 26 && nm != null) {
                NotificationChannel ch = new NotificationChannel(CHANNEL, "Peta navigasi ke MID", NotificationManager.IMPORTANCE_LOW);
                ch.setShowBadge(false);
                nm.createNotificationChannel(ch);
            }
            Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
            b.setContentTitle("Peta navigasi aktif")
             .setContentText("Navigasi & GPS tetap berjalan saat layar mati")
             .setSmallIcon(android.R.drawable.ic_dialog_map)
             .setOngoing(true);
            Notification n = b.build();
            if (Build.VERSION.SDK_INT >= 29) startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
            else startForeground(NOTIF_ID, n);
            instance = this;
            foregroundActive = true;
        } catch (Exception e) {
            foregroundActive = false;
            instance = null;
            Log.w(TAG, "startForeground gagal: " + e.getMessage());
            stopSelf();
            return START_NOT_STICKY;
        }

        try {
            if (wakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "gesits:nativemapsvc");
            }
            if (wakeLock != null && !wakeLock.isHeld()) {
                wakeLock.acquire(8 * 60 * 60 * 1000L);
            }
        } catch (Exception e) {
            Log.w(TAG, "WakeLock gagal: " + e.getMessage());
        }

        registerLocationUpdates(false);
        NativeMapStreamer.onLocationServiceReady();
        return START_NOT_STICKY;
    }

    @SuppressWarnings({"MissingPermission", "deprecation"})
    private synchronized void registerLocationUpdates(boolean forceRebind) {
        if (!hasLocationPermission()) return;
        try {
            if (lm == null) lm = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
            if (lm == null) return;
            if (forceRebind && gpsRegistered) {
                try { lm.removeUpdates(svcListener); } catch (Exception ignored) {}
                gpsRegistered = false;
            }
            if (gpsRegistered) return;

            boolean hasFine = checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
            List<String> providers = lm.getAllProviders();
            boolean any = false;
            Looper looper = Looper.getMainLooper();

            if (hasFine && providers != null && providers.contains(LocationManager.GPS_PROVIDER)) {
                try {
                    lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, 1000L, 0f, svcListener, looper);
                    any = true;
                } catch (Exception e) {
                    Log.w(TAG, "GPS_PROVIDER gagal: " + e.getMessage());
                }
            }
            if (Build.VERSION.SDK_INT >= 31 && providers != null && providers.contains("fused")) {
                try {
                    lm.requestLocationUpdates("fused", 1000L, 0f, svcListener, looper);
                    any = true;
                } catch (Exception e) {
                    Log.w(TAG, "provider fused gagal: " + e.getMessage());
                }
            }
            // Daftarkan NETWORK_PROVIDER sebagai cadangan jika GPS satelit terhenti di layar mati / area beratap
            if (providers != null && providers.contains(LocationManager.NETWORK_PROVIDER)) {
                try {
                    lm.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, 2500L, 5f, svcListener, looper);
                    any = true;
                } catch (Exception e) {
                    Log.w(TAG, "NETWORK_PROVIDER gagal: " + e.getMessage());
                }
            }
            gpsRegistered = any;

            // Seed awal bila ada fix segar (< 2 menit) supaya posisi langsung aktif tanpa menunggu fix satelit berikutnya
            long now = System.currentTimeMillis();
            Location best = null;
            String[] seedProvs = Build.VERSION.SDK_INT >= 31
                    ? new String[]{"fused", LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER}
                    : new String[]{LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER};
            for (String p : seedProvs) {
                if (providers == null || !providers.contains(p)) continue;
                try {
                    Location l = lm.getLastKnownLocation(p);
                    if (l != null && (now - l.getTime()) <= 120000L) {
                        if (best == null || l.getTime() > best.getTime()) best = l;
                    }
                } catch (SecurityException | IllegalArgumentException ignored) {}
            }
            if (best != null) {
                NativeMapStreamer.onLocationFromService(best);
            }
            Log.i(TAG, "Location listener aktif di NativeMapService (any=" + any + ", fine=" + hasFine + ", rebind=" + forceRebind + ")");
        } catch (Exception e) {
            Log.w(TAG, "registerLocationUpdates error: " + e.getMessage());
        }
    }

    @Override public void onDestroy() {
        foregroundActive = false;
        if (instance == this) instance = null;
        try {
            if (lm != null && gpsRegistered) lm.removeUpdates(svcListener);
        } catch (Exception ignored) {}
        gpsRegistered = false;
        try {
            if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        } catch (Exception ignored) {}
        wakeLock = null;
        try { stopForeground(true); } catch (Exception ignored) {}
        super.onDestroy();
    }
}
