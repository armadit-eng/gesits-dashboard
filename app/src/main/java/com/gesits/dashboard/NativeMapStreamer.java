package com.gesits.dashboard;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.Typeface;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.PowerManager;
import android.text.TextPaint;
import android.text.TextUtils;
import android.util.Base64;
import android.util.Log;
import android.util.LruCache;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * PETA LIVE NATIVE untuk MID (AT+MAPS) — pengganti captureAndSend() di WebView.
 *
 * Semuanya digambar di Java pada thread sendiri: tile raster (256 px, sumber sama dengan style OSM di aplikasi),
 * garis rute, panah posisi (heading-up), dan bar navigasi (panah belok, jarak, instruksi, nama jalan, sisa/ETA/tiba).
 * Posisi dibaca langsung dari GPS native; langkah navigasi (step) maju otomatis. Jadi tetap jalan walau WebView
 * di-pause (Maps di depan / layar terkunci) dan tidak ada render WebGL / toDataURL di thread UI.
 *
 * Frame dikirim lewat BluetoothService yang sama dengan ScreenCaptureService (ScreenCaptureService.btRef),
 * dengan pengecekan antrean tepat sebelum kirim.
 *
 * Dipanggil dari JS lewat JsBridge (lihat potongan MainActivity):
 *   start(ctx, cfgJson)  stop()  setRoute(json)  update(json)
 */
public final class NativeMapStreamer {
    private static final String TAG = "NativeMap";
    private static final int MAX_CHARS = 6900;        // batas aman agar tidak menyentuh plafon 7000 di MID
    private static final int TILE = 256;

    private NativeMapStreamer() {}

    // ── lifecycle / thread ──
    private static HandlerThread ht;
    private static Handler h;
    private static ExecutorService pool;
    private static Context app;
    private static volatile boolean running = false;
    private static LocationManager lm;
    private static PowerManager.WakeLock wakeLock;   // CPU tetap hidup saat layar mati / terkunci

    // ── konfigurasi (dari JS) ──
    private static final String[] DEFAULT_OSM_TILES = {
            "https://a.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png",
            "https://b.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png"
    };
    private static final String[] DEFAULT_SAT_TILES = {
            "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
    };
    private static final String[] DEFAULT_HYBRID_OVERLAY_TILES = {
            "https://a.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png",
            "https://b.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png"
    };
    private static final String[] FALLBACK_OSM_STD_TILES = {
            "https://tile.openstreetmap.org/{z}/{x}/{y}.png"
    };
    private static volatile String[] tileUrls = DEFAULT_OSM_TILES;
    private static volatile String[] overlayUrls = DEFAULT_HYBRID_OVERLAY_TILES;
    private static volatile String styleId = "day";   // day | night | satellite | hybrid
    private static volatile double zoom = 16.5;
    private static volatile JSONArray konvoi = new JSONArray();
    private static volatile String konvoiInfo = "";
    private static volatile String pmMode = "off";   // off | auto | always
    private static volatile int outW = 350, outH = 225;
    private static volatile boolean night = false;
    private static volatile boolean yieldToWebView = false;

    // ── posisi ──
    private static volatile double lat = Double.NaN, lng = Double.NaN;
    private static volatile float hdg = 0f;
    private static volatile double spdKmh = 0;       // kecepatan GPS (km/j)
    private static volatile double accM = 0;           // akurasi horizontal fix terakhir (m); 0 = tidak diketahui
    private static String fixProv = "";
    private static long lastAccLogMs = 0, lastDiffLogMs = 0;
    private static volatile long preferJsUntil = 0;     // sampai kapan fix JS (fused WebView) dipakai karena lebih akurat
    private static volatile double motorKmh = -1;    // kecepatan motor dari JS (opsional)
    // ── layout MID: "full" = peta penuh, "split" = peta + info, "text" = teks OLED, "hud" = HUD 3D neon OLED ──
    private static volatile String layout = "full";
    private static volatile String hudStyle = "rambu"; // rambu | minimal | touring
    private static volatile String midTheme = "hijau_cyan"; // hijau_cyan | kuning_malam | amber_touring | putih_tajam
    private static volatile String midScale = "normal"; // normal | besar | xl
    private static volatile boolean navOverlayOn = true; // true = tampilkan info navigasi penuh; false = peta lebih murni/tajam
    private static volatile String nearSpotLbl = "", nearSpotCat = "", nearSpotTag = "", nearSpotDistTxt = "";
    private static volatile int nearSpotDistM = -1;
    private static String normalizeLayout(String v) {
        if ("split".equals(v) || "text".equals(v) || "hud".equals(v)) return v;
        return "full";
    }
    private static String normalizeHudStyle(String v) {
        if ("minimal".equals(v) || "touring".equals(v)) return v;
        return "rambu";
    }
    private static String normalizeMidTheme(String v) {
        if ("kuning_malam".equals(v) || "amber_touring".equals(v) || "putih_tajam".equals(v)) return v;
        return "hijau_cyan";
    }
    private static String normalizeMidScale(String v) {
        if ("besar".equals(v) || "xl".equals(v)) return v;
        return "normal";
    }
    private static float textScaleFactor() {
        if ("besar".equals(midScale)) return 1.12f;
        if ("xl".equals(midScale)) return 1.24f;
        return 1.0f;
    }
    private static int themeAccent() {
        if ("kuning_malam".equals(midTheme)) return 0xFFFFD54F;
        if ("amber_touring".equals(midTheme)) return 0xFFFF9100;
        if ("putih_tajam".equals(midTheme)) return 0xFFFFFFFF;
        return 0xFF00E676;
    }
    private static int themeDist() {
        if ("kuning_malam".equals(midTheme)) return 0xFFFFFFFF;
        if ("amber_touring".equals(midTheme)) return 0xFFAEEA00;
        return 0xFF38BDF8;
    }
    private static int themeWarn() {
        if ("kuning_malam".equals(midTheme)) return 0xFFFFAB00;
        if ("amber_touring".equals(midTheme)) return 0xFFFF5252;
        return 0xFFFFD54F;
    }
    private static int themeText() {
        return "kuning_malam".equals(midTheme) ? 0xFFFFE066 : 0xFFFFFFFF;
    }
    private static int themeMeta() {
        if ("amber_touring".equals(midTheme)) return 0xFFFFD180;
        if ("putih_tajam".equals(midTheme)) return 0xFF00E676;
        return 0xFF38BDF8;
    }
    private static int themeTopMeta() {
        if ("kuning_malam".equals(midTheme)) return 0xFFFFE066;
        if ("amber_touring".equals(midTheme)) return 0xFFFFD180;
        if ("putih_tajam".equals(midTheme)) return 0xFFE2E8F0;
        return 0xFFFFD54F;
    }
    // Palet terang kontras tinggi khusus HUD (agar jelas di layar TFT LCD MID siang hari)
    private static int hudLightAccent() {
        if ("kuning_malam".equals(midTheme)) return 0xFFB45309;
        if ("amber_touring".equals(midTheme)) return 0xFFEA580C;
        if ("putih_tajam".equals(midTheme)) return 0xFF0F172A;
        return 0xFF059669;
    }
    private static int hudLightMeta() {
        if ("putih_tajam".equals(midTheme)) return 0xFF047857;
        return 0xFF0369A1;
    }
    private static int hudLightWarn() {
        if ("amber_touring".equals(midTheme) || "kuning_malam".equals(midTheme)) return 0xFFDC2626;
        return 0xFFB45309;
    }
    private static int hudLightRoadFill() {
        if ("kuning_malam".equals(midTheme)) return 0xFFFEF3C7;
        if ("amber_touring".equals(midTheme)) return 0xFFFFEDD5;
        if ("putih_tajam".equals(midTheme)) return 0xFFCBD5E1;
        return 0xFFD1FAE5;
    }
    private static int spotCategoryColorLight(String cat) {
        if ("mushola".equals(cat)) return 0xFF047857;
        if ("spklu".equals(cat)) return 0xFFB45309;
        if ("bengkel_ev".equals(cat)) return 0xFF0369A1;
        if ("tambal_ban".equals(cat)) return 0xFFC2410C;
        return 0xFF334155;
    }
    // posisi rider saat NAVIGASI: true = agak ke bawah (jalan di depan lebih luas), false = tengah peta
    private static volatile boolean riderLow = true;
    private static volatile Bitmap riderBmp = null;
    private static volatile String riderBmpKey = "";
    private static volatile String cursorStyle = "rider3d"; // rider3d | arrow
    // Profil ketinggian + daftar tanjakan SELURUH rute (dikirim JS sekali per rute). Posisi pada rute dihitung di Java dari GPS
    // native, jadi grafik profil & label tanjakan di panel split tetap bergerak walau JS/WebView terjeda saat layar mati.
    private static volatile double[] elevD = null, elevH = null;        // jarak kumulatif (m), tinggi (m)
    private static volatile double[][] hillsArr = null;                 // {startM, endM, avg%, up(1/0), notable(1/0), steep(1/0)}
    // Kunci rute dari JS: profil hanya dipakai kalau kuncinya sama dengan rute yang sedang aktif di Java. Tidak ada lagi
    // penghapusan saat rute di-push ulang (yang dulu bisa menghapus profil yang baru tiba, atau tidak pernah dikirim ulang).
    private static volatile String routeKey = null, elevKey = null;
    private static boolean elevValid() { String a = elevKey, b = routeKey; return elevD != null && elevH != null && a != null && a.length() > 0 && a.equals(b); }

    /** Penerus fix GPS native ke JS (geolocation WebView ikut terjeda saat layar mati). Diset oleh MainActivity. */
    public interface GpsSink { void onFix(double lat, double lng, float spdMs, boolean hasSpd, float hdg, boolean hasHdg, float acc, double alt, boolean hasAlt); }
    private static volatile GpsSink gpsSink = null;
    private static long lastSinkMs = 0;
    public static void setGpsSink(GpsSink s) { gpsSink = s; }
    private static volatile double pSoc = -1, pRng = -1;     // SOC (%) dan range (km) dari JS; -1 = belum ada
    private static volatile String pHill = "";               // teks tanjakan/turunan di depan (<=20 char ASCII), kosong = tidak ada
    private static volatile boolean pHillUp = true;
    private static volatile double pAlt = Double.NaN, pEff = -1;   // elevasi GPS (m) & efisiensi (Wh/km) dari JS
    // Elevasi dari GPS native (dihaluskan) — dipakai panel bila segar, jadi elevasi tetap bergerak walau JS/WebView tidak memperbarui pAlt.
    private static volatile double natAlt = Double.NaN;
    private static volatile long natAltTs = 0, lastJsUpdMs = 0;
    private static double altNow() {
        return (!Double.isNaN(natAlt) && System.currentTimeMillis() - natAltTs < 8000) ? natAlt : pAlt;
    }
    private static volatile double pArrSoc = Double.NaN;            // perkiraan SOC saat tiba (%), dari JS
    private static volatile String pSpklu = "";                      // "SPKLU 4.2km" bila SOC tiba rendah
    private static volatile String pPace = "";                       // saran kecepatan hemat ("MAKS 30KM/J->16%")
    private static volatile String pRain = "";                       // "HUJAN 200m" / "HUJAN LEBAT 500m" dari JS
    private static volatile boolean pRainHeavy = false;
    // Kartu ringkasan trip (tiba / akhiri trip): menutupi seluruh frame selama sumUntil, dikirim dari JS lewat update({sum:...}).
    private static volatile String sumTitle = "";
    private static volatile String[] sumTxt = null;
    private static volatile long[] sumCol = null;
    private static volatile long sumUntil = 0;
    private static boolean sumActive() { return sumTxt != null && System.currentTimeMillis() < sumUntil; }
    private static volatile String pRoad = "";                      // nama lokasi saat free ride
    private static volatile String pJalan = "";                     // nama JALAN dari JS (label di depan panah)
    private static volatile double[] pProf = null;                  // profil ketinggian rute ke depan (m), tiap pProfStep meter
    private static volatile int pProfStep = 150;
    private static volatile long gpsTs = 0;          // kapan fix GPS native terakhir
    private static volatile long posTs = 0;

    // ── rute ──
    private static final class Step {
        double lng, lat, dist; String type = "", mod = "", name = "";
        int ri = -1;                 // indeks titik rute terdekat dari titik manuver (-1 = tidak diketahui)
    }
    private static final class Route {
        double[] lng, lat; float[] cum; List<Step> steps = new ArrayList<>(); double[] suffix;
    }
    private static volatile Route route = null;
    private static int stepIdx = 0, rIdx = 0;        // hanya diakses dari thread worker
    private static int distStep = -1;                // step yang jarak tampilnya sedang dihitung
    private static double shownDist = 0;             // jarak ke belokan yang DITAMPILKAN (tidak boleh naik karena jitter)
    private static double minDist = 1e9;             // jarak terdekat yang pernah dicapai ke titik belok step ini
    private static double offRoute = 1e9;            // jarak user ke garis rute (m)
    // Status navigasi eksplisit dari JS agar MID tidak pernah jatuh ke mode Free Ride saat navActive=true
    private static volatile boolean jsNavActive = false;
    private static volatile String jsNavType = "", jsNavMod = "", jsNavRoad = "", jsDestLabel = "";
    private static volatile double jsNavDist = -1, jsNavRem = -1;
    private static volatile double jsDestLat = Double.NaN, jsDestLng = Double.NaN;
    // Banner alert real-time di atas AT+MAPS (mis. status/ping konvoi, delta sel, suhu kritis)
    private static volatile String pAlertText = "";
    private static volatile int pAlertColor = 0xFFEF4444;
    private static volatile long pAlertUntil = 0;
    private static boolean mapAlertActive() { return pAlertText != null && !pAlertText.isEmpty() && System.currentTimeMillis() < pAlertUntil; }
    // Mode Adaptif Otomatis MID (AT+MAPS Context-Aware Focus)
    private static volatile boolean jsAdaptiveOn = true;
    private static volatile double pTmot = Double.NaN, pTinv = Double.NaN, pIbat = Double.NaN, pPwrW = Double.NaN;
    private static volatile String pKonvoiAlert = "";
    private static volatile boolean pKonvoiCrit = false;

    // ── tile ──
    private static final LruCache<String, Bitmap> mem = new LruCache<>(56);
    private static final Set<String> loading = ConcurrentHashMap.newKeySet();
    private static final ConcurrentHashMap<String, Long> failedAt = new ConcurrentHashMap<>();
    private static volatile int tilesLoaded = 0;     // naik tiap tile baru masuk → memicu render ulang
    private static File diskDir;

    // ── pengiriman ──
    private static boolean gpsWarned = false;
    private static volatile boolean useGpsCfg = true;
    private static long lastGpsRecoverMs = 0;
    private static String lastSig = "";
    private static long lastSendMs = 0;
    private static long lastWriteMs = 0;
    // ── diagnosa: alasan tick terakhir tidak/ sudah mengirim frame (dilog tiap 10 dtk sebagai "hb") ──
    private static volatile String why = "init";
    private static long lastHbMs = 0, ticks = 0, sentCount = 0;
    private static long busySince = 0;                   // sejak kapan antrean BT terlihat "sibuk" terus-menerus
    private static long disconnectedSince = 0;           // sejak kapan MID tidak tersambung
    private static volatile boolean timePending = false; // kirim AT+TIME setelah MID tersambung ulang (MID tanpa baterai CMOS lupa jam)
    private static volatile long reconnectAt = 0;
    private static final long IDLE_STOP_MS = 10 * 60 * 1000;   // MID putus > 10 menit → hentikan sendiri (hemat baterai HP)

    // ═════════════════════════ API publik ═════════════════════════

    public static synchronized void start(Context ctx, String cfgJson) {
        try {
            JSONObject c = new JSONObject(cfgJson == null ? "{}" : cfgJson);
            JSONArray t = c.optJSONArray("tiles");
            if (t != null && t.length() > 0) {
                String[] u = new String[t.length()];
                for (int i = 0; i < u.length; i++) u[i] = t.getString(i);
                tileUrls = u;
            }
            JSONArray ov = c.optJSONArray("overlayTiles");
            if (ov != null && ov.length() > 0) {
                String[] ou = new String[ov.length()];
                for (int i = 0; i < ou.length; i++) ou[i] = ov.getString(i);
                overlayUrls = ou;
            }
            String prevStyle = styleId;
            String nextStyle = c.optString("style", "day").replaceAll("[^A-Za-z0-9_]", "");
            if (nextStyle.isEmpty()) nextStyle = "day";
            styleId = nextStyle;
            night = c.optBoolean("night", "night".equals(nextStyle));
            zoom = Math.max(3, Math.min(19.5, c.optDouble("zoom", 16.5)));
            outW = Math.max(64, Math.min(1024, c.optInt("w", 350)));
            outH = Math.max(64, Math.min(1024, c.optInt("h", 225)));
            layout = normalizeLayout(c.optString("layout", "full"));
            hudStyle = normalizeHudStyle(c.optString("hudStyle", "rambu"));
            midTheme = normalizeMidTheme(c.optString("midTheme", "hijau_cyan"));
            midScale = normalizeMidScale(c.optString("midScale", "normal"));
            navOverlayOn = c.optBoolean("navOverlay", true);
            riderLow = !"center".equals(c.optString("rider", "low"));
            final boolean useGps = c.optBoolean("gps", true);
            useGpsCfg = useGps;
            if (!nextStyle.equals(prevStyle)) failedAt.clear();
            String nextPm = c.optString("pm", "off");
            if (!nextPm.equals(pmMode)) { pmMode = nextPm; mem.evictAll(); failedAt.clear(); }

            if (running) {
                lastSig = "";
                tilesLoaded++;                        // paksa render ulang segera saat style/zoom/ukuran diperbarui
                if (useGps) ensureGpsAlive();
                return;
            }
            app = ctx.getApplicationContext();
            diskDir = new File(app.getCacheDir(), "ntiles");
            //noinspection ResultOfMethodCallIgnored
            diskDir.mkdirs();
            pruneDisk();

            ht = new HandlerThread("NativeMap");
            ht.start();
            h = new Handler(ht.getLooper());
            pool = Executors.newFixedThreadPool(3);
            running = true;
            jsNavActive = c.optBoolean("nav", false);
            lastSig = "";
            try {
                PowerManager pm = (PowerManager) app.getSystemService(Context.POWER_SERVICE);
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "gesits:nativemap");
                wakeLock.acquire(8 * 60 * 60 * 1000L);       // batas aman 8 jam (butuh izin WAKE_LOCK di manifest)
            } catch (Exception e) { Log.w(TAG, "wakelock gagal: " + e.getMessage()); }
            if (useGps) {
                startLocationService();                // service foreground tipe location → pemilik GPS latar belakang
                h.post(() -> { if (!NativeMapService.isForegroundActive()) registerGps(); });
            }
            h.postDelayed(loop, 800);
            Log.i(TAG, "start zoom=" + zoom + " " + outW + "x" + outH + " tiles=" + tileUrls.length);
        } catch (Exception e) {
            Log.w(TAG, "start gagal: " + e.getMessage());
        }
    }

    public static synchronized void stop() {
        if (!running) return;
        running = false;
        yieldToWebView = false;
        try { if (h != null) h.removeCallbacksAndMessages(null); } catch (Exception ignored) {}
        try { if (lm != null) lm.removeUpdates(gpsListener); } catch (Exception ignored) {}
        lm = null;
        try { if (pool != null) pool.shutdownNow(); } catch (Exception ignored) {}
        try { if (ht != null) ht.quitSafely(); } catch (Exception ignored) {}
        pool = null; ht = null; h = null;
        route = null;
        routeKey = null;
        jsNavActive = false;
        jsNavDist = -1;
        jsNavRem = -1;
        jsNavType = "";
        jsNavMod = "";
        jsNavRoad = "";
        jsDestLabel = "";
        jsDestLat = Double.NaN;
        jsDestLng = Double.NaN;
        pAlertText = "";
        pAlertUntil = 0;
        pTmot = Double.NaN;
        pTinv = Double.NaN;
        pIbat = Double.NaN;
        pPwrW = Double.NaN;
        pKonvoiAlert = "";
        pKonvoiCrit = false;
        try { if (app != null) app.stopService(new Intent(app, NativeMapService.class)); } catch (Exception ignored) {}
        try { if (wakeLock != null && wakeLock.isHeld()) wakeLock.release(); } catch (Exception ignored) {}
        wakeLock = null;
        Log.i(TAG, "stop");
    }

    public static void setYieldToWebView(boolean yield) {
        if (yieldToWebView == yield) return;
        yieldToWebView = yield;
        if (!yield && running) {
            lastSig = "";
            lastSinkMs = 0; // langsung kirim fix GPS segar berikutnya ke WebView saat layar mati / app pause
            ensureGpsAlive();
            final Handler hh = h;
            if (hh != null) {
                hh.removeCallbacks(loop);
                hh.post(loop);
            }
        }
    }

    public static boolean isRunning() { return running; }

    public static String getRouteKey() {
        String rk = routeKey;
        return rk == null ? "" : rk;
    }

    /** Dipanggil MainActivity saat BluetoothService melaporkan MID tersambung kembali (jalan walau WebView dijeda / layar mati). */
    public static void onBtReconnected() {
        if (!running) return;
        reconnectAt = System.currentTimeMillis();
        timePending = true;
        busySince = 0;
        lastSig = "";                                   // paksa kirim frame segera
        Log.i(TAG, "MID tersambung kembali → lanjut kirim peta (+ sinkron jam)");
    }

    public static void onBtDisconnected() {
        if (!running) return;
        lastSig = "";
        Log.i(TAG, "MID terputus → peta menunggu sambung ulang");
    }

    /** JSON: {pts:[lng,lat,lng,lat,...], steps:[{lo,la,t,m,n,d}], si:0}. Dipanggil tiap rute baru / reroute. */
    public static void setRoute(String json) {
        if (!running) return;
        try {
            JSONObject o = new JSONObject(json);
            JSONArray p = o.optJSONArray("pts");
            if (p == null || p.length() < 4) {
                routeKey = null;
                final Handler hh = h;
                if (hh != null) {
                    hh.post(() -> {
                        route = null; routeKey = null; stepIdx = 0; rIdx = 0;
                        distStep = -1; minDist = 1e9; shownDist = 0; lastSig = "";
                        pRain = ""; pRainHeavy = false; pHill = "";
                        elevKey = ""; elevD = null; elevH = null; hillsArr = null;
                        pProf = null; pArrSoc = Double.NaN; pSpklu = ""; pPace = "";
                    });
                    if (!yieldToWebView) { hh.removeCallbacks(loop); hh.post(loop); }
                }
                return;
            }
            int n = p.length() / 2;
            Route r = new Route();
            r.lng = new double[n]; r.lat = new double[n]; r.cum = new float[n];
            for (int i = 0; i < n; i++) { r.lng[i] = p.getDouble(2 * i); r.lat[i] = p.getDouble(2 * i + 1); }
            for (int i = 1; i < n; i++) r.cum[i] = r.cum[i - 1] + (float) haversine(r.lat[i - 1], r.lng[i - 1], r.lat[i], r.lng[i]);
            JSONArray s = o.optJSONArray("steps");
            if (s != null) {
                for (int i = 0; i < s.length(); i++) {
                    try {
                        JSONObject so = s.optJSONObject(i);
                        if (so == null) continue;
                        Step st = new Step();
                        double lo = so.optDouble("lo", Double.NaN);
                        double la = so.optDouble("la", Double.NaN);
                        if (Double.isNaN(lo) || Double.isNaN(la)) {
                            int fbIdx = Math.min(n - 1, Math.max(0, i == 0 ? 0 : n - 1));
                            lo = r.lng[fbIdx];
                            la = r.lat[fbIdx];
                        }
                        st.lng = lo; st.lat = la;
                        st.type = so.optString("t", "").toLowerCase(Locale.US);
                        st.mod = so.optString("m", "").toLowerCase(Locale.US);
                        st.name = so.optString("n", "");
                        st.dist = Math.max(0, so.optDouble("d", 0));
                        r.steps.add(st);
                    } catch (Exception ignored) {}
                }
            }
            if (r.steps.isEmpty()) {
                Step dep = new Step();
                dep.lng = r.lng[0]; dep.lat = r.lat[0];
                dep.type = "depart"; dep.mod = "straight";
                dep.dist = r.cum[n - 1];
                r.steps.add(dep);
                Step arr = new Step();
                arr.lng = r.lng[n - 1]; arr.lat = r.lat[n - 1];
                arr.type = "arrive"; arr.mod = "straight";
                arr.name = jsDestLabel;
                arr.dist = 0;
                r.steps.add(arr);
            }
            // Indeks titik rute tiap manuver: posisi kumulatif = jumlah jarak step sebelumnya, dihaluskan ke titik terdekat.
            double geomTotal = r.cum[n - 1], stepsTotal = 0;
            for (Step st0 : r.steps) stepsTotal += st0.dist;
            if (geomTotal > 0 && Math.abs(stepsTotal - geomTotal) <= 0.05 * geomTotal + 30) {
                double target = 0; int from = 0;
                for (Step st0 : r.steps) {
                    int k = from;
                    while (k < n - 1 && r.cum[k] < target) k++;
                    int lo = Math.max(from, k - 15), hi = Math.min(n - 1, k + 15);
                    int best = k; double bd = Double.MAX_VALUE;
                    for (int j = lo; j <= hi; j++) {
                        double dd = haversine(r.lat[j], r.lng[j], st0.lat, st0.lng);
                        if (dd < bd) { bd = dd; best = j; }
                    }
                    st0.ri = best; from = best;
                    target += st0.dist;
                }
            }
            r.suffix = new double[r.steps.size() + 1];
            for (int i = r.steps.size() - 1; i >= 0; i--) r.suffix[i] = r.suffix[i + 1] + r.steps.get(i).dist;
            final int si = Math.max(0, o.optInt("si", 0));
            final String rk = o.optString("rk", "");
            final Handler hh = h;
            if (hh != null) hh.post(() -> { route = r; routeKey = rk; stepIdx = Math.min(si, Math.max(0, r.steps.size() - 1)); rIdx = 0; lastSig = ""; distStep = -1; minDist = 1e9; });
        } catch (Exception e) {
            Log.w(TAG, "setRoute gagal: " + e.getMessage());
        }
    }

    /** JSON: {lat,lng,hdg,spd,mspd,zoom,night}. Posisi dari JS hanya dipakai kalau GPS native tidak ada fix baru. */
    public static void update(String json) {
        lastJsUpdMs = System.currentTimeMillis();
        if (!running) return;
        try {
            JSONObject o = new JSONObject(json);
            if (o.has("nav")) {
                boolean nextNav = o.optBoolean("nav", false);
                boolean navChanged = (nextNav != jsNavActive);
                if (navChanged) {
                    jsNavActive = nextNav;
                    lastSig = "";
                }
                if (!nextNav) {
                    jsNavDist = -1;
                    jsNavRem = -1;
                    jsNavType = "";
                    jsNavMod = "";
                    jsNavRoad = "";
                    jsDestLabel = "";
                    jsDestLat = Double.NaN;
                    jsDestLng = Double.NaN;
                    pRain = "";
                    pRainHeavy = false;
                    pHill = "";
                    pProf = null;
                    pArrSoc = Double.NaN;
                    pSpklu = "";
                    routeKey = null;
                    final Handler hh = h;
                    if (hh != null) {
                        hh.post(() -> {
                            route = null; routeKey = null; stepIdx = 0; rIdx = 0;
                            distStep = -1; minDist = 1e9; shownDist = 0; lastSig = "";
                            elevKey = ""; elevD = null; elevH = null; hillsArr = null;
                        });
                        if (navChanged && !yieldToWebView) { hh.removeCallbacks(loop); hh.post(loop); }
                    }
                } else if (navChanged && !yieldToWebView) {
                    final Handler hh = h;
                    if (hh != null) { hh.removeCallbacks(loop); hh.post(loop); }
                }
            }
            if (o.has("navInfo")) {
                JSONObject ni = o.optJSONObject("navInfo");
                if (ni != null) {
                    jsNavType = ni.optString("t", "").toLowerCase(Locale.US);
                    jsNavMod = ni.optString("m", "").toLowerCase(Locale.US);
                    jsNavRoad = ni.optString("rn", "");
                    jsDestLabel = ni.optString("dlbl", "");
                    jsNavDist = ni.has("d") ? ni.optDouble("d", -1) : -1;
                    jsNavRem = ni.has("rem") ? ni.optDouble("rem", -1) : -1;
                    jsDestLat = ni.has("dla") ? ni.optDouble("dla", Double.NaN) : Double.NaN;
                    jsDestLng = ni.has("dlo") ? ni.optDouble("dlo", Double.NaN) : Double.NaN;
                }
            }
            if (o.has("konvoi")) {
                JSONArray ka = o.optJSONArray("konvoi");
                String ki = o.optString("konvoiInfo", "");
                if (ka != null && (!ka.toString().equals(konvoi.toString()) || !ki.equals(konvoiInfo))) {
                    konvoi = ka; konvoiInfo = ki; lastSig = ""; tilesLoaded++;
                }
            }
            if (o.has("zoom")) zoom = Math.max(3, Math.min(19.5, o.optDouble("zoom", zoom)));
            if (o.has("style")) {
                String ns = o.optString("style", styleId).replaceAll("[^A-Za-z0-9_]", "");
                if (!ns.isEmpty() && !ns.equals(styleId)) { styleId = ns; lastSig = ""; tilesLoaded++; }
            }
            if (o.has("night")) night = o.optBoolean("night", night);
            if (o.has("mspd")) motorKmh = o.optDouble("mspd", -1);
            if (o.has("layout")) {
                String nl = normalizeLayout(o.optString("layout", "full"));
                if (!nl.equals(layout)) { layout = nl; lastSig = ""; tilesLoaded++; }
            }
            if (o.has("hudStyle")) {
                String nhs = normalizeHudStyle(o.optString("hudStyle", "rambu"));
                if (!nhs.equals(hudStyle)) { hudStyle = nhs; lastSig = ""; tilesLoaded++; }
            }
            if (o.has("midTheme")) {
                String nt = normalizeMidTheme(o.optString("midTheme", "hijau_cyan"));
                if (!nt.equals(midTheme)) { midTheme = nt; lastSig = ""; tilesLoaded++; }
            }
            if (o.has("midScale")) {
                String ns = normalizeMidScale(o.optString("midScale", "normal"));
                if (!ns.equals(midScale)) { midScale = ns; lastSig = ""; tilesLoaded++; }
            }
            if (o.has("navOverlay")) {
                boolean no = o.optBoolean("navOverlay", true);
                if (no != navOverlayOn) { navOverlayOn = no; lastSig = ""; tilesLoaded++; }
            }
            if (o.has("nearSpot")) {
                JSONObject sp = o.optJSONObject("nearSpot");
                String nLbl = "", nCat = "", nTag = "", nDt = "";
                int nDm = -1;
                if (sp != null) {
                    nLbl = sp.optString("lbl", "").trim();
                    nCat = sp.optString("cat", "").trim();
                    nTag = sp.optString("tag", "").trim();
                    nDt = sp.optString("distTxt", "").trim();
                    nDm = sp.optInt("distM", -1);
                }
                if (!nLbl.equals(nearSpotLbl) || nDm != nearSpotDistM) {
                    nearSpotLbl = nLbl;
                    nearSpotCat = nCat;
                    nearSpotTag = nTag;
                    nearSpotDistTxt = nDt;
                    nearSpotDistM = nDm;
                    lastSig = "";
                }
            }
            if (o.has("rider")) riderLow = !"center".equals(o.optString("rider", "low"));
            if (o.has("cursorStyle")) {
                String cs = "arrow".equals(o.optString("cursorStyle", "rider3d")) ? "arrow" : "rider3d";
                if (!cs.equals(cursorStyle)) { cursorStyle = cs; lastSig = ""; tilesLoaded++; }
            }
            if (o.has("riderImg")) {
                String rk = o.optString("riderKey", "");
                String b64 = o.optString("riderImg", "");
                if (b64.isEmpty()) {
                    riderBmp = null;
                    riderBmpKey = "";
                    lastSig = "";
                    tilesLoaded++;
                } else if (!rk.equals(riderBmpKey) || riderBmp == null) {
                    try {
                        byte[] raw = Base64.decode(b64, Base64.DEFAULT);
                        Bitmap decoded = BitmapFactory.decodeByteArray(raw, 0, raw.length);
                        if (decoded != null) {
                            riderBmp = decoded;
                            riderBmpKey = rk;
                            lastSig = "";
                            tilesLoaded++;
                        }
                    } catch (Exception ignored) {}
                }
            }
            if (o.has("soc")) pSoc = o.optDouble("soc", -1);
            if (o.has("rng")) pRng = o.optDouble("rng", -1);
            if (o.has("hill")) { pHill = o.optString("hill", ""); pHillUp = o.optBoolean("hillUp", true); }
            if (o.has("elev")) {
                elevKey = o.optString("rk", "");
                JSONObject eo = o.optJSONObject("elev");
                JSONArray da = eo == null ? null : eo.optJSONArray("d"), ha = eo == null ? null : eo.optJSONArray("h");
                if (da == null || ha == null || da.length() < 2 || da.length() != ha.length()) { elevD = null; elevH = null; }
                else {
                    double[] dd = new double[da.length()], hh2 = new double[ha.length()];
                    for (int i = 0; i < dd.length; i++) { dd[i] = da.optDouble(i); hh2[i] = ha.optDouble(i); }
                    elevD = dd; elevH = hh2;
                }
            }
            if (o.has("hills")) {
                JSONArray ha2 = o.optJSONArray("hills");
                if (ha2 == null) hillsArr = null;
                else {
                    double[][] hs = new double[ha2.length()][];
                    for (int i = 0; i < hs.length; i++) {
                        JSONArray row = ha2.optJSONArray(i);
                        hs[i] = row == null || row.length() < 6 ? new double[] { 0, 0, 0, 0, 0, 0 }
                                : new double[] { row.optDouble(0), row.optDouble(1), row.optDouble(2), row.optDouble(3), row.optDouble(4), row.optDouble(5) };
                    }
                    hillsArr = hs;
                }
            }
            if (o.has("sum")) {
                JSONObject so = o.optJSONObject("sum");
                if (so == null) { sumUntil = 0; sumTxt = null; }
                else {
                    JSONArray ra = so.optJSONArray("rows");
                    if (ra != null && ra.length() > 0) {
                        String[] tx = new String[ra.length()]; long[] cl = new long[ra.length()];
                        for (int i = 0; i < tx.length; i++) {
                            JSONObject ro = ra.optJSONObject(i);
                            tx[i] = ro == null ? "" : ro.optString("t", "");
                            cl[i] = ro == null ? 0xFFFFFFFFL : ro.optLong("c", 0xFFFFFFFFL);
                        }
                        sumTitle = so.optString("title", "SELESAI"); sumCol = cl; sumTxt = tx;
                        sumUntil = System.currentTimeMillis() + Math.max(1000L, o.optLong("sumMs", 20000L));
                    }
                }
            }
            if (o.has("alt")) pAlt = o.optDouble("alt", Double.NaN);
            if (o.has("arr")) pArrSoc = o.optDouble("arr", Double.NaN);
            if (o.has("spklu")) pSpklu = o.optString("spklu", "");
            if (o.has("pace")) pPace = o.optString("pace", "");
            if (o.has("rain")) pRain = o.optString("rain", "");
            if (o.has("rainHeavy")) pRainHeavy = o.optBoolean("rainHeavy", false);
            if (o.has("adapt")) {
                boolean nextAdapt = o.optBoolean("adapt", true);
                if (nextAdapt != jsAdaptiveOn) { jsAdaptiveOn = nextAdapt; lastSig = ""; }
            }
            if (o.has("tmot")) pTmot = o.isNull("tmot") ? Double.NaN : o.optDouble("tmot", Double.NaN);
            if (o.has("tinv")) pTinv = o.isNull("tinv") ? Double.NaN : o.optDouble("tinv", Double.NaN);
            if (o.has("ibat")) pIbat = o.isNull("ibat") ? Double.NaN : o.optDouble("ibat", Double.NaN);
            if (o.has("pw")) pPwrW = o.isNull("pw") ? Double.NaN : o.optDouble("pw", Double.NaN);
            if (o.has("konvoiAlert")) pKonvoiAlert = o.optString("konvoiAlert", "");
            if (o.has("konvoiCrit")) pKonvoiCrit = o.optBoolean("konvoiCrit", false);
            if (o.has("alert")) {
                String at = o.optString("alert", "");
                if (at.isEmpty()) {
                    if (!pAlertText.isEmpty()) { pAlertText = ""; pAlertUntil = 0; lastSig = ""; }
                } else {
                    String hex = o.optString("alertCol", "#f44336");
                    int col = 0xFFEF4444;
                    try { col = android.graphics.Color.parseColor(hex); } catch (Exception ignored) {}
                    long remSec = Math.max(1L, Math.min(120L, o.optLong("alertSec", 12L)));
                    pAlertText = at;
                    pAlertColor = col;
                    pAlertUntil = System.currentTimeMillis() + remSec * 1000L;
                    lastSig = "";
                }
            }
            if (o.has("eff")) pEff = o.optDouble("eff", -1);
            if (o.has("road")) pRoad = o.optString("road", "");
            if (o.has("jalan")) pJalan = o.optString("jalan", "");
            if (o.has("prof")) {
                JSONArray pa = o.optJSONArray("prof");
                if (pa == null || pa.length() < 3) pProf = null;
                else { double[] pp = new double[pa.length()]; for (int i = 0; i < pp.length; i++) pp[i] = pa.optDouble(i); pProf = pp; }
                pProfStep = Math.max(20, o.optInt("profStep", 150));
            }
            long now = System.currentTimeMillis();
            if (o.has("lat") && o.has("lng")) {
                double jl = o.getDouble("lat"), jg = o.getDouble("lng"), jsAcc = o.optDouble("acc", 0);
                long posAge = o.optLong("posAge", -1);
                boolean jsFresh = (posAge < 0) || (posAge <= 4500L);
                if (Double.isNaN(lat) || (now - gpsTs > 4500L && jsFresh)) {
                    lat = jl; lng = jg;
                    if (jsAcc > 0) accM = jsAcc;
                    if (o.has("hdg")) hdg = (float) o.optDouble("hdg", hdg);
                    if (o.has("spd")) spdKmh = o.optDouble("spd", spdKmh);
                    posTs = now;
                    final Handler hh = h;
                    if (hh != null) hh.post(() -> { updateRouteIdx(); advanceStep(); });
                } else if (jsFresh) {
                    // Dua sumber posisi aktif (GPS native & fused WebView): catat selisihnya, dan pakai yang jauh lebih akurat.
                    double diff = haversine(lat, lng, jl, jg);
                    if (diff > 30 && now - lastDiffLogMs > 15000) {
                        lastDiffLogMs = now;
                        Log.w(TAG, "posisi native vs JS beda " + Math.round(diff) + " m (native " + fixProv + " ±" + Math.round(accM) + " m, JS ±" + Math.round(jsAcc) + " m)");
                    }
                    if (jsAcc > 0 && jsAcc <= 25 && accM > 35 && accM > 2 * jsAcc) {
                        lat = jl; lng = jg; accM = jsAcc; posTs = now;
                        preferJsUntil = now + 2500L;
                        final Handler hh = h;
                        if (hh != null) hh.post(() -> { updateRouteIdx(); advanceStep(); });
                    }
                }
            }
        } catch (Exception ignored) {}
    }

    // ═════════════════════════ GPS native ═════════════════════════

    private static void startLocationService() {
        if (app == null) return;
        try {
            Intent i = new Intent(app, NativeMapService.class);
            if (Build.VERSION.SDK_INT >= 26) app.startForegroundService(i); else app.startService(i);
        } catch (Exception e) {
            Log.w(TAG, "service lokasi gagal dijalankan: " + e.getMessage() + " — cek izin & deklarasi NativeMapService di AndroidManifest.xml");
        }
    }

    /** Dipanggil NativeMapService tepat setelah startForeground(LOCATION) berhasil. */
    public static void onLocationServiceReady() {
        // Lepas listener fallback di NativeMapStreamer agar tidak dobel; NativeMapService kini pemilik resmi GPS
        try { if (lm != null) lm.removeUpdates(gpsListener); } catch (Exception ignored) {}
        lm = null;
        lastSinkMs = 0;
        Log.i(TAG, "NativeMapService siap sebagai pemilik GPS latar belakang");
    }

    /** Pastikan service foreground & listener GPS hidup saat layar mati atau setelah sinyal GPS sepi. */
    public static void ensureGpsAlive() {
        if (!running || !useGpsCfg || app == null) return;
        long now = System.currentTimeMillis();
        if (NativeMapService.isForegroundActive()) {
            if (gpsTs == 0 || (now - gpsTs) > 10000L) {
                lastGpsRecoverMs = now;
                NativeMapService.rebindGps();
            }
            return;
        }
        lastGpsRecoverMs = now;
        startLocationService();
        final Handler hh = h;
        if (hh != null) hh.post(NativeMapStreamer::registerGps);
    }

    /** Penerima fix GPS terpadu dari NativeMapService maupun fallback listener. */
    public static void onLocationFromService(Location l) {
        if (l == null) return;
        handleLocation(l);
    }

    private static void handleLocation(Location l) {
        long now = System.currentTimeMillis();
        String prov = String.valueOf(l.getProvider());
        float acc = l.hasAccuracy() ? l.getAccuracy() : 999f;
        // Jangan biarkan preferJsUntil memblokir fix GPS segar jika native GPS sudah sepi >2.5 dtk atau fix sangat akurat
        if (now < preferJsUntil && (now - gpsTs) <= 2500L && acc > 35f && acc > accM) return;
        // Dua provider (GPS + fused): jangan timpa fix segar yang akurat dengan provider lain yang jauh lebih kasar
        if (LocationManager.NETWORK_PROVIDER.equals(prov)
                && !LocationManager.NETWORK_PROVIDER.equals(fixProv)
                && (now - gpsTs) < 8000L && accM > 0 && accM <= 35f) return;
        if (now - gpsTs < 4000L && !prov.equals(fixProv) && accM > 0 && acc > accM * 1.35) return;

        boolean wasStale = (gpsTs == 0 || (now - gpsTs) > 4000L);
        fixProv = prov; accM = acc;
        if (now - lastAccLogMs > 30000) { lastAccLogMs = now; Log.i(TAG, "GPS " + prov + " akurasi ±" + Math.round(acc) + " m"); }
        lat = l.getLatitude(); lng = l.getLongitude();
        float sp = l.hasSpeed() ? l.getSpeed() : 0f;
        spdKmh = sp * 3.6;
        if (l.hasBearing() && sp > 1.5f) {
            float diff = ((l.getBearing() - hdg + 540f) % 360f) - 180f;
            hdg = (hdg + diff * 0.6f + 360f) % 360f;
        }
        gpsTs = now; posTs = now;
        final Handler hh = h;
        if (hh != null) {
            hh.post(() -> { updateRouteIdx(); advanceStep(); });
        } else {
            updateRouteIdx(); advanceStep();
        }
        if (l.hasAltitude()) {                     // elevasi native (EMA ringan supaya tidak melompat)
            double a = l.getAltitude();
            natAlt = Double.isNaN(natAlt) ? a : natAlt * 0.7 + a * 0.3;
            natAltTs = now;
        }
        GpsSink gs = gpsSink;                      // teruskan ke JS (≤1x/dtk, langsung bila sebelumnya sepi) supaya trip, navigasi & AT+NAV tetap hidup
        if (gs != null && (wasStale || now - lastSinkMs >= 850L)) {
            lastSinkMs = now;
            try { gs.onFix(lat, lng, sp, l.hasSpeed(), l.getBearing(), l.hasBearing(), acc, l.getAltitude(), l.hasAltitude()); } catch (Throwable ignored) {}
        }
    }

    private static final LocationListener gpsListener = new LocationListener() {
        @Override public void onLocationChanged(Location l) {
            if (l != null) handleLocation(l);
        }
        @Override public void onStatusChanged(String p, int s, Bundle e) {}
        @Override public void onProviderEnabled(String p) {}
        @Override public void onProviderDisabled(String p) {}
    };

    private static void registerGps() {
        try {
            if (app == null || ht == null || NativeMapService.isForegroundActive()) return;
            boolean hasFine = app.checkSelfPermission(android.Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
            boolean hasCoarse = app.checkSelfPermission(android.Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
            if (!hasFine && !hasCoarse) {
                Log.w(TAG, "izin lokasi belum ada → posisi hanya dari JS");
                return;
            }
            if (lm == null) lm = (LocationManager) app.getSystemService(Context.LOCATION_SERVICE);
            if (lm != null) {
                try { lm.removeUpdates(gpsListener); } catch (Exception ignored) {}
                List<String> provs = lm.getAllProviders();
                if (hasFine && provs != null && provs.contains(LocationManager.GPS_PROVIDER)) {
                    lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, 1000, 0, gpsListener, ht.getLooper());
                }
                if (provs != null && provs.contains(LocationManager.NETWORK_PROVIDER)) {
                    lm.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, 2500, 5, gpsListener, ht.getLooper());
                }
                try {
                    if (Build.VERSION.SDK_INT >= 31 && provs != null && provs.contains("fused"))
                        lm.requestLocationUpdates("fused", 1000, 0, gpsListener, ht.getLooper());
                } catch (Exception e) { Log.w(TAG, "provider fused tidak tersedia: " + e.getMessage()); }
            }
        } catch (Exception e) {
            Log.w(TAG, "GPS native gagal: " + e.getMessage());
        }
    }

    // ═════════════════════════ loop kirim ═════════════════════════

    private static final Runnable loop = new Runnable() {
        @Override public void run() {
            if (!running) return;
            long delay = 1000;
            try { delay = tick(); ticks++; } catch (Throwable t) { why = "EXC " + t; Log.w(TAG, "tick: " + t); }
            heartbeat();
            Handler hh = h;
            if (running && hh != null) hh.postDelayed(this, delay);
        }
    };

    private static long tick() {
        if (Double.isNaN(lat)) { why = "belum ada fix posisi"; return 1000; }
        BluetoothService bt = ScreenCaptureService.btRef;
        long now = System.currentTimeMillis();
        if (bt == null || !bt.isConnected()) {
            if (disconnectedSince == 0) disconnectedSince = now;
            else if (now - disconnectedSince > IDLE_STOP_MS) {       // MID lama tidak ada → jangan boroskan baterai HP
                Log.i(TAG, "MID tidak tersambung > 10 menit → peta native berhenti (JS akan memulai lagi saat tersambung)");
                stop();
            }
            why = "MID/BT tidak tersambung";
            return 1500;
        }
        disconnectedSince = 0;
        if (ScreenCaptureService.mirrorActive) { why = "mirror aktif"; return 1500; }       // mirror layar HP lebih prioritas

        if (timePending && now - reconnectAt > 1500) {            // MID baru restart: jamnya reset → sinkron lagi (sama seperti JS sendTimeCmd)
            timePending = false;
            java.util.Calendar cal = java.util.Calendar.getInstance();
            bt.send(String.format(Locale.US, "AT+TIME=\"%02d%02d\"", cal.get(java.util.Calendar.HOUR_OF_DAY), cal.get(java.util.Calendar.MINUTE)));
            return 800;
        }
        if (yieldToWebView) { why = "webview aktif"; return 450; }
        if (useGpsCfg && (gpsTs == 0 || now - gpsTs > 10000L)) {
            if (!gpsWarned && gpsTs > 0) {
                gpsWarned = true;
                Log.w(TAG, "GPS native tidak update >10 dtk (svcFgs=" + NativeMapService.isForegroundActive() + ") — coba rebind");
            }
            if (now - lastGpsRecoverMs >= 12000L) {
                ensureGpsAlive();
            }
        } else gpsWarned = false;
        updateRouteIdx();
        advanceStep();

        // tanda tangan keadaan: kalau tidak berubah, kirim ulang paling cepat tiap 4 dtk
        Step st = effectiveNavStep();
        String sig = Math.round(lat * 1e5) + "," + Math.round(lng * 1e5) + "," + Math.round(hdg / 4f) + ","
                + (jsNavActive ? 1 : 0) + "," + stepIdx + "," + (st == null ? 0 : Math.round(distToStep(st) / 5.0)) + "," + tilesLoaded + ","
                + effectiveStyle() + "," + night + "," + zoom + panelSig();
        if (sig.equals(lastSig) && now - lastSendMs < 4000) { why = "sig sama (tidak ada perubahan)"; return 500; }

        int[] stt = queueStatus(bt);
        if (queueBusy(stt, now)) { why = "antrean BT sibuk pending=" + stt[0]; return 300; }                       // frame sebelumnya masih ditulis ke MID
        lastWriteMs = stt[1];

        Bitmap bmp = render();
        String b64 = encodeWithQ(bmp);
        bmp.recycle();
        if (b64 == null) { why = "frame > batas karakter"; Log.w(TAG, "frame > batas karakter"); return 1500; }

        stt = queueStatus(bt);                                     // cek ULANG tepat sebelum kirim
        if (queueBusy(stt, System.currentTimeMillis())) { why = "antrean BT sibuk (cek ulang) pending=" + stt[0]; return 300; }
        bt.send("AT+MAPS=\"" + b64 + "\"");
        lastSig = sig;
        lastSendMs = now;
        sentCount++; why = "terkirim";
        return Math.max(1000, Math.round(lastWriteMs * 1.2));
    }

    /** Log ringkas tiap 10 dtk: kalau peta "macet", baris ini menunjukkan di mana berhentinya (thread mati? GPS? antrean BT? frame?). */
    private static void heartbeat() {
        long now = System.currentTimeMillis();
        if (now - lastHbMs < 10000) return;
        lastHbMs = now;
        BluetoothService bt = ScreenCaptureService.btRef;
        int[] q = bt == null ? new int[] { -1, -1 } : queueStatus(bt);
        Route r = route;
        Log.i(TAG, "hb ticks=" + ticks + " terkirim=" + sentCount + " alasan=[" + why + "]"
                + " gpsUmur=" + (gpsTs == 0 ? -1 : (now - gpsTs) / 1000) + "s svcFgs=" + NativeMapService.isForegroundActive() + " kirimUmur=" + (lastSendMs == 0 ? -1 : (now - lastSendMs) / 1000) + "s"
                + " antrean=" + q[0] + "/" + q[1] + "ms bt=" + (bt != null && bt.isConnected())
                + " rute=" + (r == null ? "-" : r.lng.length + "pt/" + r.steps.size() + "step") + " step=" + stepIdx
                + " tile(muat/gagal)=" + loading.size() + "/" + failedAt.size()
                + " jsUpdUmur=" + (lastJsUpdMs == 0 ? -1 : (now - lastJsUpdMs) / 1000) + "s natAlt=" + (Double.isNaN(natAlt) ? "-" : String.valueOf(Math.round(natAlt))) + " pAlt=" + (Double.isNaN(pAlt) ? "-" : String.valueOf(Math.round(pAlt)))
                + " profil=" + (elevValid() ? "ok" : (elevD == null ? "belum-ada" : "tak-cocok-rute")) + " layout=" + layout);
    }

    /** Antrean dianggap sibuk selama ada tulisan tertunda; kalau "sibuk" terus > 10 dtk (mis. sisa antrean sebelum MID putus) → abaikan. */
    private static boolean queueBusy(int[] stt, long now) {
        if (stt[0] <= 0) { busySince = 0; return false; }
        if (busySince == 0) busySince = now;
        if (now - busySince < 10000) return true;
        Log.w(TAG, "antrean BT sibuk > 10 dtk — diabaikan (kemungkinan sisa dari koneksi sebelumnya)");
        busySince = 0;
        return false;
    }

    private static int[] queueStatus(BluetoothService bt) {
        try {
            String[] p = bt.mapsStatus().split(",");
            return new int[] { Integer.parseInt(p[0].trim()), p.length > 1 ? Integer.parseInt(p[1].trim()) : 0 };
        } catch (Exception e) { return new int[] { 0, 0 }; }
    }

    private static String encodeWithQ(Bitmap bmp) {
        final int[] qs = { 85, 78, 70, 62, 54, 46, 38, 32, 26, 20, 15, 12, 10, 8, 6, 5 };
        for (int q : qs) {
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            bmp.compress(Bitmap.CompressFormat.JPEG, q, bos);
            String s = Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP);
            if (s.length() <= MAX_CHARS) {
                if (q <= 15) Log.i(TAG, "AT+MAPS (" + layout + "/" + hudStyle + ") len=" + s.length() + " q=" + q);
                return s;
            }
        }
        // Fallback aman: haluskan frekuensi tinggi via downscale->upscale ke ukuran asli (W×H) agar tidak pernah drop >7000 char
        final float[] scales = { 0.84f, 0.72f, 0.60f, 0.50f };
        final int[] fbQs = { 36, 26, 18, 12, 8, 5 };
        final int origW = bmp.getWidth(), origH = bmp.getHeight();
        for (float sc : scales) {
            int sw = Math.max(80, Math.round(origW * sc));
            int sh = Math.max(52, Math.round(origH * sc));
            Bitmap small = null, smoothed = null;
            try {
                small = Bitmap.createScaledBitmap(bmp, sw, sh, true);
                smoothed = Bitmap.createScaledBitmap(small, origW, origH, true);
                for (int q : fbQs) {
                    ByteArrayOutputStream bos = new ByteArrayOutputStream();
                    smoothed.compress(Bitmap.CompressFormat.JPEG, q, bos);
                    String s = Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP);
                    if (s.length() <= MAX_CHARS) {
                        Log.i(TAG, "AT+MAPS fallback (" + layout + "/" + hudStyle + ") sc=" + sc + " q=" + q + " len=" + s.length());
                        return s;
                    }
                }
            } finally {
                if (small != null && small != bmp && !small.isRecycled()) small.recycle();
                if (smoothed != null && smoothed != bmp && smoothed != small && !smoothed.isRecycled()) smoothed.recycle();
            }
        }
        return null;
    }

    // ═════════════════════════ navigasi ═════════════════════════

    private static Step currentStep() {
        Route r = route;
        if (r == null || r.steps.isEmpty()) return null;
        int idx = Math.max(0, Math.min(stepIdx, r.steps.size() - 1));
        return r.steps.get(idx);
    }

    /** Step aktif untuk render AT+MAPS: hanya saat navigasi JS aktif, pakai rute native jika ada atau fallback status navigasi JS. */
    private static Step effectiveNavStep() {
        if (!jsNavActive) return null;
        Step st = currentStep();
        if (st != null) return st;
        Step fb = new Step();
        fb.type = (jsNavType != null && !jsNavType.isEmpty()) ? jsNavType : "calculating";
        fb.mod = jsNavMod != null ? jsNavMod : "";
        fb.name = (jsNavRoad != null && !jsNavRoad.isEmpty()) ? jsNavRoad : (jsDestLabel != null ? jsDestLabel : "");
        fb.lat = jsDestLat;
        fb.lng = jsDestLng;
        fb.dist = jsNavDist >= 0 ? jsNavDist : 0;
        return fb;
    }

    private static double straightTo(Step s) {
        if (s == null || Double.isNaN(s.lat) || Double.isNaN(s.lng) || Double.isNaN(lat) || Double.isNaN(lng)) return 0;
        return haversine(lat, lng, s.lat, s.lng);
    }

    /** Jarak ke belokan yang ditampilkan: sudah dihitung & dihaluskan oleh advanceStep() (tidak naik karena jitter / lengkungan). */
    private static double distToStep(Step s) {
        if (s == null) return 0;
        if ("calculating".equals(s.type) || route == null || route.steps.isEmpty()) {
            if (jsNavDist >= 0) return jsNavDist;
            return straightTo(s);
        }
        return distStep == stepIdx ? shownDist : straightTo(s);
    }

    /** Posisi user pada rute dalam meter kumulatif (diproyeksikan ke segmen terdekat, bukan ke titik terdekat). */
    private static double progressCum(Route r) {
        int n = r.lng.length;
        int i0 = Math.max(0, Math.min(rIdx, n - 1));
        double cosLat = Math.cos(Math.toRadians(lat)), best = Double.MAX_VALUE, cumAt = r.cum[i0];
        for (int sg = i0 - 1; sg <= i0; sg++) {
            if (sg < 0 || sg >= n - 1) continue;
            double bx = (r.lng[sg + 1] - r.lng[sg]) * 111320.0 * cosLat, by = (r.lat[sg + 1] - r.lat[sg]) * 110540.0;
            double px = (lng - r.lng[sg]) * 111320.0 * cosLat, py = (lat - r.lat[sg]) * 110540.0;
            double len2 = bx * bx + by * by;
            double t = len2 > 0 ? Math.max(0, Math.min(1, (px * bx + py * by) / len2)) : 0;
            double off = Math.hypot(px - t * bx, py - t * by);
            if (off < best) { best = off; cumAt = r.cum[sg] + t * Math.sqrt(len2); }
        }
        offRoute = best;
        return cumAt;
    }

    /**
     * Maju ke belokan berikutnya + hitung jarak tampil. Dievaluasi di setiap fix GPS dan tiap siklus kirim.
     * Step dianggap terlewati kalau: (a) < 20 m dari titik belok (aturan lama), (b) posisi pada rute sudah melewati titik belok,
     * atau (c) sudah sempat dekat (< 50 m) lalu menjauh > 30 m. Aturan (b)/(c) mencegah belokan "terlewat" saat sampel GPS jarang.
     */
    private static void advanceStep() {
        Route r = route;
        if (r == null || r.steps.isEmpty() || Double.isNaN(lat)) return;
        int last = r.steps.size() - 1;
        for (int guard = 0; guard < 8; guard++) {
            while (stepIdx < last && "depart".equals(r.steps.get(stepIdx).type)) { stepIdx++; minDist = 1e9; }
            if (stepIdx >= last) break;                          // step terakhir (tiba) tidak di-advance
            Step s = r.steps.get(stepIdx);
            double d = straightTo(s);
            if (distStep != stepIdx) minDist = 1e9;
            if (d < minDist) minDist = d;
            boolean passed = d < 20
                    || (s.ri >= 0 && rIdx > s.ri && rIdx - s.ri < 300)
                    || (minDist < 50 && d > minDist + 30);
            if (!passed) break;
            stepIdx++;
            minDist = 1e9;
        }
        Step s = r.steps.get(Math.min(stepIdx, last));
        double raw = straightTo(s);
        if (s.ri >= 0 && rIdx <= s.ri) {                         // di rute → pakai jarak SEPANJANG rute (turun monoton)
            double along = r.cum[s.ri] - progressCum(r);
            if (offRoute < 45 && along >= -5) raw = Math.max(0, along);
        }
        if (distStep != stepIdx) { distStep = stepIdx; shownDist = raw; }
        else if (raw <= shownDist) shownDist = raw;
        else if (raw - shownDist >= 40) shownDist = raw;         // naik ≥ 40 m = benar-benar menjauh / reroute; selain itu tahan
    }

    /** Titik terdekat pada rute (pencarian maju dari indeks terakhir; kalau jauh, cari ulang global). */
    private static void updateRouteIdx() {
        Route r = route;
        if (r == null) return;
        int n = r.lng.length;
        double cosLat = Math.cos(Math.toRadians(lat));
        double[] bd = new double[1];
        int best = nearest(r, Math.max(0, rIdx - 3), Math.min(n - 1, rIdx + 120), cosLat, bd);
        if (bd[0] > 5e-6) best = nearest(r, 0, n - 1, cosLat, bd);   // > ±250 m dari jendela → cari di seluruh rute
        if (best >= 0) rIdx = best;
    }

    private static int nearest(Route r, int from, int to, double cosLat, double[] outD) {
        int best = -1; double bd = Double.MAX_VALUE;
        for (int i = from; i <= to; i++) {
            double dx = (r.lng[i] - lng) * cosLat, dy = r.lat[i] - lat;
            double d = dx * dx + dy * dy;
            if (d < bd) { bd = d; best = i; }
        }
        outD[0] = bd;
        return best;
    }

    private static double remainingMeters() {
        Route r = route;
        Step s = currentStep();
        if (r == null || s == null) {
            if (!jsNavActive) return -1;
            if (jsNavRem >= 0) return jsNavRem;
            if (!Double.isNaN(jsDestLat) && !Double.isNaN(jsDestLng) && !Double.isNaN(lat) && !Double.isNaN(lng)) {
                return haversine(lat, lng, jsDestLat, jsDestLng);
            }
            return -1;
        }
        int idx = Math.max(0, Math.min(stepIdx, r.steps.size() - 1));
        double total = r.suffix[idx];
        double d = distToStep(s);
        return Math.max(0, total - (s.dist - d));
    }

    // ═════════════════════════ tile ═════════════════════════

    private static String effectiveStyle() {
        String s = styleId;
        if ("hybrid".equals(s)) return "hyb";
        if ("satellite".equals(s)) return "sat";
        if (night || "night".equals(s)) return "night4";
        return "day4";
    }

    private static String key(int z, int x, int y) { return effectiveStyle() + "/" + z + "/" + x + "/" + y; }

    /** Ubah tile OSM terang menjadi peta malam kontras tinggi utk layar TFT MID (bebas semburat oranye kari). */
    static Bitmap toHighContrastNightTile(Bitmap src) {
        if (src == null) return null;
        final int w = src.getWidth(), h = src.getHeight();
        if (w <= 0 || h <= 0) return src;
        final int[] px = new int[w * h];
        src.getPixels(px, 0, w, 0, 0, w, h);
        for (int i = 0; i < px.length; i++) {
            final int c = px[i];
            final int a = (c >>> 24) & 0xFF;
            final int r = (c >>> 16) & 0xFF;
            final int g = (c >>> 8) & 0xFF;
            final int b = c & 0xFF;
            final int mx = Math.max(r, Math.max(g, b));
            final int mn = Math.min(r, Math.min(g, b));
            final int sat = mx - mn;
            final int lum = (r + g + b) / 3;

            int nr, ng, nb;
            if (mx < 155 && sat < 45) {
                // Teks nama jalan & ikon gelap -> putih lembut ala MapTiler dark
                final float t = (155f - lum) / 155f;
                nr = Math.round(198 + t * 44);
                ng = Math.round(204 + t * 40);
                nb = Math.round(216 + t * 34);
            } else if (b > r + 14 && b >= g - 4) {
                // Sungai / laut -> biru slate malam (#13243b)
                nr = 19; ng = 36; nb = 59;
            } else if (g > r + 8 && g > b + 6) {
                // Taman / vegetasi -> hijau gelap teduh (#172520)
                nr = 23; ng = 37; nb = 32;
            } else if (sat >= 62 && (r - b) >= 52 && lum > 140) {
                // Tol / arteri utama -> bronze-amber teduh atau slate terang
                if ((r - g) >= 35) {
                    nr = 163; ng = 130; nb = 73;
                } else {
                    nr = 126; ng = 137; nb = 158;
                }
            } else if (sat >= 34 && (r - b) >= 30 && lum > 175) {
                // Jalan sekunder kuning pucat OSM -> abu-abu slate jelas (#626c80)
                nr = 98; ng = 108; nb = 128;
            } else if ((mn >= 244 && sat <= 10) || (mn >= 236 && sat <= 5)) {
                // Jalan lokal putih + tepi anti-alias -> slate terang (#4d5668 - #5c667a)
                float roadW = mn >= 244 ? Math.min(1f, (mn - 243f) / 12f) : Math.min(0.85f, (mn - 235f) / 10f);
                nr = Math.round(22 + (88 - 22) * roadW);
                ng = Math.round(26 + (98 - 26) * roadW);
                nb = Math.round(35 + (118 - 35) * roadW);
            } else if (lum >= 165 && lum <= 217 && sat <= 32) {
                // Bangunan OSM (#D9D0C9 dkk) -> slate biru lembut agar blok kota tampak rapi
                boolean isOutline = lum < 194;
                nr = isOutline ? 52 : 39;
                ng = isOutline ? 61 : 46;
                nb = isOutline ? 80 : 62;
            } else if (lum >= 218 && lum <= 227 && sat <= 8) {
                nr = 25; ng = 30; nb = 40;
            } else {
                // Latar tanah (#F2EFE9 / #EAE6DF dkk) -> charcoal biru malam (#161A23)
                final int inv = Math.max(0, 240 - lum);
                nr = 22 + (inv * 14) / 120;
                ng = 26 + (inv * 16) / 120;
                nb = 35 + (inv * 20) / 120;
            }
            nr = Math.max(0, Math.min(255, nr));
            ng = Math.max(0, Math.min(255, ng));
            nb = Math.max(0, Math.min(255, nb));
            px[i] = (a << 24) | (nr << 16) | (ng << 8) | nb;
        }
        return Bitmap.createBitmap(px, w, h, Bitmap.Config.ARGB_8888);
    }

    /** Ekstrak hanya label teks & ruas jalan dari tile OSM menjadi overlay transparan utk Satelit Hybrid MID. */
    static Bitmap toSatelliteOverlayTile(Bitmap src) {
        if (src == null) return null;
        final int w = src.getWidth(), h = src.getHeight();
        if (w <= 0 || h <= 0) return null;
        final int[] px = new int[w * h];
        src.getPixels(px, 0, w, 0, 0, w, h);
        for (int i = 0; i < px.length; i++) {
            final int c = px[i];
            final int r = (c >>> 16) & 0xFF;
            final int g = (c >>> 8) & 0xFF;
            final int b = c & 0xFF;
            final int mx = Math.max(r, Math.max(g, b));
            final int mn = Math.min(r, Math.min(g, b));
            final int sat = mx - mn;
            final int lum = (r + g + b) / 3;
            if (mx < 140 && sat < 45) {
                int a = Math.round(Math.min(255f, ((140f - lum) / 140f) * 255f));
                px[i] = (a << 24) | 0x00FFFFFF;
            } else if (sat >= 62 && (r - b) >= 52 && lum > 140) {
                if ((r - g) >= 35) {
                    px[i] = (190 << 24) | (248 << 16) | (218 << 8) | 124;
                } else {
                    px[i] = (170 << 24) | 0x00FFFFFF;
                }
            } else if (mn >= 242 && sat <= 12) {
                int a = Math.round(Math.min(155f, ((mn - 241f) / 14f) * 155f));
                px[i] = (a << 24) | 0x00FFFFFF;
            } else {
                px[i] = 0;
            }
        }
        return Bitmap.createBitmap(px, w, h, Bitmap.Config.ARGB_8888);
    }

    private static Bitmap downloadAndCacheTile(File cacheFile, File fbFile, String[] urls, String[] fallbackUrls, int z, int x, int y, boolean[] usedFallbackOut) {
        Bitmap b = null;
        if (cacheFile.exists()) b = BitmapFactory.decodeFile(cacheFile.getAbsolutePath());
        if (b != null) return b;
        if (urls != null && urls.length > 0) {
            String u = urls[(x + y) % urls.length].replace("{z}", "" + z).replace("{x}", "" + x).replace("{y}", "" + y);
            b = fetchBitmapFromUrl(u, cacheFile);
        }
        if (b == null && fallbackUrls != null && fallbackUrls.length > 0) {
            File fTarget = fbFile != null ? fbFile : cacheFile;
            if (fTarget.exists()) b = BitmapFactory.decodeFile(fTarget.getAbsolutePath());
            if (b == null) {
                String fb = fallbackUrls[(x + y) % fallbackUrls.length].replace("{z}", "" + z).replace("{x}", "" + x).replace("{y}", "" + y);
                b = fetchBitmapFromUrl(fb, fTarget);
            }
            if (b != null && usedFallbackOut != null && usedFallbackOut.length > 0) usedFallbackOut[0] = true;
        }
        return b;
    }

    private static Bitmap fetchBitmapFromUrl(String u, File cacheFile) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(u).openConnection();
            c.setConnectTimeout(6000); c.setReadTimeout(8000);
            c.setRequestProperty("User-Agent", "GesitsMID/1.0 (Android; +https://github.com/armadit-eng/gesits-dashboard)");
            if (c.getResponseCode() == 200) {
                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                try (InputStream in = c.getInputStream()) {
                    byte[] buf = new byte[8192]; int n;
                    while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
                }
                byte[] data = bos.toByteArray();
                Bitmap b = BitmapFactory.decodeByteArray(data, 0, data.length);
                if (b != null) try (FileOutputStream fo = new FileOutputStream(cacheFile)) { fo.write(data); } catch (Exception ignored) {}
                return b;
            }
        } catch (Exception ignored) {
        } finally {
            if (c != null) try { c.disconnect(); } catch (Exception ignored) {}
        }
        return null;
    }

    /** Ambil dari memori; kalau belum ada, minta dimuat di latar belakang. */
    private static Bitmap tile(int z, int x, int y, boolean request) {
        String st = effectiveStyle();
        String k = st + "/" + z + "/" + x + "/" + y;
        Bitmap b = mem.get(k);
        if (b != null) return b;
        if (request) requestTile(z, x, y, k, st);
        return null;
    }

    private static void requestTile(final int z, final int x, final int y, final String k, final String st) {
        Long f = failedAt.get(k);
        if (f != null && System.currentTimeMillis() - f < 15000) return;
        if (!loading.add(k)) return;
        final ExecutorService p = pool;
        if (p == null) { loading.remove(k); return; }
        try {
            p.execute(() -> {
                try {
                    final boolean isSat = "sat".equals(st) || "hyb".equals(st);
                    final boolean isHyb = "hyb".equals(st);
                    final boolean isNight = "night4".equals(st);
                    final String diskPrefix = isSat ? "sat4_" : (isNight ? "dark4_" : "hot4_");
                    final File primaryFile = new File(diskDir, diskPrefix + z + "_" + x + "_" + y + ".png");
                    final File fbFile = isSat ? null : new File(diskDir, "osmstd4_" + z + "_" + x + "_" + y + ".png");
                    String[] pUrls = tileUrls;
                    if (isSat) {
                        if (pUrls == null || pUrls.length == 0 || !pUrls[0].contains("arcgisonline")) {
                            pUrls = DEFAULT_SAT_TILES;
                        }
                    } else {
                        if (pUrls == null || pUrls.length == 0 || pUrls[0].contains("arcgisonline") || pUrls[0].contains("cartocdn")) {
                            pUrls = DEFAULT_OSM_TILES;
                        }
                    }
                    String[] fbUrls = isSat ? null : FALLBACK_OSM_STD_TILES;
                    Bitmap b = null;
                    if (!isSat && "always".equals(pmMode)) b = PmTilesRaster.render(app, z, x, y);
                    if (b == null) b = downloadAndCacheTile(primaryFile, fbFile, pUrls, fbUrls, z, x, y, null);
                    if (b == null && !isSat && "auto".equals(pmMode)) b = PmTilesRaster.render(app, z, x, y);
                    if (b != null) {
                        if (isHyb) {
                            File ovFile = new File(diskDir, "hybov4_" + z + "_" + x + "_" + y + ".png");
                            String[] ovUrls = (overlayUrls != null && overlayUrls.length > 0 && !overlayUrls[0].contains("cartocdn")) ? overlayUrls : DEFAULT_HYBRID_OVERLAY_TILES;
                            Bitmap osmRaw = downloadAndCacheTile(ovFile, fbFile, ovUrls, FALLBACK_OSM_STD_TILES, z, x, y, null);
                            if (osmRaw != null) {
                                Bitmap ov = toSatelliteOverlayTile(osmRaw);
                                if (ov != null) {
                                    Bitmap comp = b.copy(Bitmap.Config.ARGB_8888, true);
                                    if (comp != null) {
                                        new Canvas(comp).drawBitmap(ov, 0, 0, null);
                                        try { b.recycle(); } catch (Exception ignored) {}
                                        b = comp;
                                    }
                                    try { ov.recycle(); } catch (Exception ignored) {}
                                }
                                if (osmRaw != b) try { osmRaw.recycle(); } catch (Exception ignored) {}
                            }
                        } else if (isNight) {
                            Bitmap darkBmp = toHighContrastNightTile(b);
                            if (darkBmp != null && darkBmp != b) {
                                try { b.recycle(); } catch (Exception ignored) {}
                                b = darkBmp;
                            }
                        }
                        mem.put(k, b); tilesLoaded++; failedAt.remove(k);
                    } else {
                        failedAt.put(k, System.currentTimeMillis());
                    }
                } catch (Exception e) {
                    failedAt.put(k, System.currentTimeMillis());
                } finally {
                    loading.remove(k);
                }
            });
        } catch (Exception e) { loading.remove(k); }
    }

    private static void pruneDisk() {
        try {
            File[] fs = diskDir.listFiles();
            if (fs == null) return;
            for (File f : fs) {
                String nm = f.getName();
                if (nm.startsWith("voy2_") || nm.startsWith("dark2_")) {
                    //noinspection ResultOfMethodCallIgnored
                    f.delete();
                }
            }
            fs = diskDir.listFiles();
            if (fs == null || fs.length < 4000) return;
            Arrays.sort(fs, (a, b) -> Long.compare(a.lastModified(), b.lastModified()));
            for (int i = 0; i < 1000 && i < fs.length; i++) //noinspection ResultOfMethodCallIgnored
                fs[i].delete();
        } catch (Exception ignored) {}
    }

    // ═════════════════════════ proyeksi ═════════════════════════

    private static double worldX(double lo, int z) { return (lo + 180.0) / 360.0 * TILE * (1L << z); }
    private static double worldY(double la, int z) {
        double s = Math.sin(Math.toRadians(Math.max(-85.05, Math.min(85.05, la))));
        return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * TILE * (1L << z);
    }

    static double haversine(double la1, double lo1, double la2, double lo2) {
        double R = 6371000.0;
        double dLa = Math.toRadians(la2 - la1), dLo = Math.toRadians(lo2 - lo1);
        double a = Math.sin(dLa / 2) * Math.sin(dLa / 2)
                + Math.cos(Math.toRadians(la1)) * Math.cos(Math.toRadians(la2)) * Math.sin(dLo / 2) * Math.sin(dLo / 2);
        return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    }

    // ═════════════════════════ render ═════════════════════════

    private static Bitmap render() {
        final int W = outW, H = outH;
        final float SC = W / 350f;
        final boolean split = "split".equals(layout);
        final int mapW = split ? W / 2 : W;
        Bitmap bmp = Bitmap.createBitmap(W, H, Bitmap.Config.ARGB_8888);
        Canvas c = new Canvas(bmp);
        if (sumActive()) { drawSummaryCard(c, W, H, SC); return bmp; }   // kartu ringkasan trip menggantikan peta sementara
        final Step stEarly = effectiveNavStep();
        if ("text".equals(layout)) { drawTextMode(c, W, H, SC, stEarly); return bmp; }
        if ("hud".equals(layout)) { drawHudMode(c, W, H, SC, stEarly); return bmp; }
        final String curStyle = effectiveStyle();
        final boolean isSatStyle = "sat".equals(curStyle) || "hyb".equals(curStyle);
        c.drawColor("day4".equals(curStyle) ? 0xFFF2EFE9 : 0xFF161A23);

        final Step st = effectiveNavStep();
        final boolean navOn = (st != null) || jsNavActive;
        // Posisi marker: saat navigasi rider agak ke bawah supaya jalan yang akan dilalui terlihat lebih luas.
        // Mode penuh: area peta efektif = di atas bar navigasi (78*SC); split: seluruh tinggi.
        final float visH = (navOn && !split && navOverlayOn) ? H - 78 * SC : H;
        final float mx = mapW / 2f, my = navOn ? visH * (riderLow ? 0.74f : 0.5f) : H * 0.5f;
        final float hd = hdg;
        final double zm = zoom + 1.0;
        final int tz = Math.max(3, Math.min(isSatStyle ? 18 : 19, (int) Math.floor(zm)));
        final float sc = (float) Math.pow(2, zm - tz);
        final double cx = worldX(lng, tz), cy = worldY(lat, tz);
        final int n = 1 << tz;

        // batas tile yang terlihat: proyeksi balik 4 sudut kanvas ke ruang peta
        double th = Math.toRadians(hd), ct = Math.cos(th), sn = Math.sin(th);
        double minX = 1e18, maxX = -1e18, minY = 1e18, maxY = -1e18;
        float[][] corners = { { 0, 0 }, { mapW, 0 }, { 0, H }, { mapW, H } };
        for (float[] k : corners) {
            double vx = (k[0] - mx) / sc, vy = (k[1] - my) / sc;
            double px = cx + vx * ct - vy * sn, py = cy + vx * sn + vy * ct;
            minX = Math.min(minX, px); maxX = Math.max(maxX, px); minY = Math.min(minY, py); maxY = Math.max(maxY, py);
        }
        int x0 = (int) Math.floor(minX / TILE), x1 = (int) Math.floor(maxX / TILE);
        int y0 = (int) Math.floor(minY / TILE), y1 = (int) Math.floor(maxY / TILE);

        Paint tp = new Paint(Paint.FILTER_BITMAP_FLAG);
        c.save();
        if (split) c.clipRect(0, 0, mapW, H);        // peta hanya di separuh kiri
        c.save();
        c.translate(mx, my);
        c.rotate(-hd);
        c.scale(sc, sc);
        for (int ty = y0; ty <= y1; ty++) {
            if (ty < 0 || ty >= n) continue;
            for (int tx = x0; tx <= x1; tx++) {
                int wx = ((tx % n) + n) % n;
                float dx = (float) (tx * TILE - cx), dy = (float) (ty * TILE - cy);
                Bitmap t = tile(tz, wx, ty, true);
                if (t != null) { c.drawBitmap(t, dx, dy, tp); continue; }
                // cadangan: tile induk (z-1, z-2) diperbesar sementara tile asli dimuat
                for (int up = 1; up <= 2 && tz - up >= 3; up++) {
                    int pz = tz - up, px = wx >> up, py = ty >> up;
                    Bitmap pt = tile(pz, px, py, up <= 2);
                    if (pt != null) {
                        int sub = TILE >> up;                       // ukuran potongan di tile induk
                        int sx = (wx - (px << up)) * sub, sy = (ty - (py << up)) * sub;
                        c.drawBitmap(pt, new Rect(sx, sy, sx + sub, sy + sub), new RectF(dx, dy, dx + TILE, dy + TILE), tp);
                        break;
                    }
                }
            }
        }
        // minta juga ring tile di sekeliling (prefetch), supaya belokan berikutnya sudah siap
        for (int ty = y0 - 1; ty <= y1 + 1; ty++)
            for (int tx = x0 - 1; tx <= x1 + 1; tx++)
                if (ty >= 0 && ty < n) tile(tz, ((tx % n) + n) % n, ty, true);

        if (navOn) drawRoute(c, tz, cx, cy, sc);
        drawKonvoi(c, tz, cx, cy, sc, hd, SC);
        c.restore();

        final double mppScr = 156543.03392 * Math.cos(Math.toRadians(lat)) / (1L << tz) / sc;   // meter per piksel layar
        drawMarker(c, mx, my, SC, navOn, accM > 0 ? (float) (accM / mppScr) : 0f);
        drawRoadAhead(c, mx, my, SC, mapW, curStyle);
        if (!konvoiInfo.isEmpty()) {
            Paint kp = new Paint(Paint.ANTI_ALIAS_FLAG);
            kp.setTextSize(13 * SC);
            kp.setColor(0xDD000000);
            c.drawRect(4 * SC, 4 * SC, 14 * SC + kp.measureText(konvoiInfo), 24 * SC, kp);
            kp.setColor(0xFFFFFFFF);
            c.drawText(konvoiInfo, 9 * SC, 19 * SC, kp);
        }
        if (navOn && !pRain.isEmpty()) {
            final String rTxt = pRain;
            final boolean heavy = pRainHeavy;
            final float rx = 4f * SC;
            final float ry = konvoiInfo.isEmpty() ? 4f * SC : 27f * SC;
            final float rh = 20f * SC;
            final float maxPw = Math.max(70f * SC, mapW - 8f * SC);
            final float padL = 5f * SC, iconW = 15f * SC, padR = 6f * SC;
            TextPaint rp = new TextPaint(Paint.ANTI_ALIAS_FLAG);
            rp.setTypeface(Typeface.create("sans-serif-black", Typeface.NORMAL));
            thick(rp, SC);
            float fs = 10.5f * SC, fsMin = 8f * SC;
            rp.setTextSize(fs);
            while (fs > fsMin && (padL + iconW + rp.measureText(rTxt) + padR) > maxPw) {
                fs = Math.max(fsMin, fs - Math.max(0.8f, SC));
                rp.setTextSize(fs);
            }
            float pw = Math.min(maxPw, padL + iconW + rp.measureText(rTxt) + padR);
            android.graphics.RectF pill = new android.graphics.RectF(rx, ry, rx + pw, ry + rh);
            Paint pf = new Paint(Paint.ANTI_ALIAS_FLAG);
            pf.setStyle(Paint.Style.FILL);
            pf.setColor(heavy ? 0xEB7F1D1D : 0xE60B2E4E);
            c.drawRoundRect(pill, 5f * SC, 5f * SC, pf);
            pf.setStyle(Paint.Style.STROKE);
            pf.setStrokeWidth(Math.max(1.2f, 1.3f * SC));
            pf.setColor(heavy ? 0xFFF87171 : 0xFF38BDF8);
            c.drawRoundRect(pill, 5f * SC, 5f * SC, pf);
            // Ikon awan + titik hujan vektor
            float ix = rx + padL + 6f * SC, iy = ry + 8.2f * SC, ir = 4.2f * SC;
            pf.setStyle(Paint.Style.FILL);
            pf.setColor(heavy ? 0xFFFECACA : 0xFFBAE6FD);
            c.drawCircle(ix - ir * 0.55f, iy + ir * 0.18f, ir * 0.56f, pf);
            c.drawCircle(ix + ir * 0.05f, iy - ir * 0.18f, ir * 0.68f, pf);
            c.drawCircle(ix + ir * 0.65f, iy + ir * 0.20f, ir * 0.50f, pf);
            c.drawRect(ix - ir * 0.65f, iy + ir * 0.12f, ix + ir * 0.65f, iy + ir * 0.68f, pf);
            pf.setStyle(Paint.Style.STROKE);
            pf.setStrokeCap(Paint.Cap.ROUND);
            pf.setStrokeWidth(Math.max(1.2f, 1.3f * SC));
            pf.setColor(heavy ? 0xFFFDE047 : 0xFF38BDF8);
            for (int d = -1; d <= 1; d++) {
                float dx = ix + d * 3.1f * SC;
                c.drawLine(dx, iy + 3.8f * SC, dx - 1.1f * SC, iy + 7.1f * SC, pf);
            }
            rp.setColor(0xFFFFFFFF);
            Paint.FontMetrics fm = rp.getFontMetrics();
            float tyText = ry + rh / 2f - (fm.ascent + fm.descent) / 2f + 0.4f * SC;
            c.drawText(rTxt, rx + padL + iconW, tyText, rp);
        }
        c.restore();                                  // akhiri clip area peta
        if (mapAlertActive()) drawMapAlertBanner(c, split ? mapW : W, H, SC);
        if (split) drawSplitPanel(c, mapW, W, H, SC, st);
        else if (navOn && navOverlayOn) drawNavBar(c, W, H, SC, st);
        return bmp;
    }

    private static void drawMapAlertBanner(Canvas c, int maxW, int H, float SC) {
        String txt = pAlertText;
        if (txt == null || txt.isEmpty()) return;
        float padX = 6f * SC, topY = 4f * SC, bw = maxW - 12f * SC, bh = 24f * SC;
        Paint pf = new Paint(Paint.ANTI_ALIAS_FLAG);
        pf.setStyle(Paint.Style.FILL);
        pf.setColor(0xEE07121E);
        RectF r = new RectF(padX, topY, padX + bw, topY + bh);
        c.drawRoundRect(r, 6f * SC, 6f * SC, pf);
        pf.setStyle(Paint.Style.STROKE);
        pf.setStrokeWidth(Math.max(1.5f, 1.6f * SC));
        pf.setColor(pAlertColor);
        c.drawRoundRect(r, 6f * SC, 6f * SC, pf);
        pf.setStyle(Paint.Style.FILL);
        c.drawRoundRect(new RectF(padX, topY, padX + 5f * SC, topY + bh), 4f * SC, 4f * SC, pf);

        TextPaint tp = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        tp.setTypeface(Typeface.create("sans-serif-black", Typeface.NORMAL));
        tp.setColor(0xFFFFFFFF);
        fitText(tp, txt, bw - 14f * SC, 11.5f * SC, 8.5f * SC);
        c.drawText(TextUtils.ellipsize(txt, tp, bw - 14f * SC, TextUtils.TruncateAt.END).toString(),
                padX + 9f * SC, midBase(tp, topY + bh / 2f), tp);
    }

    /** Titik anggota konvoi (dipanggil dalam koordinat peta yang sudah diputar). */
    private static void drawKonvoi(Canvas c, int tz, double cx, double cy, float sc, float hd, float SC) {
        JSONArray list = konvoi;
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        p.setTextAlign(Paint.Align.CENTER);
        p.setTextSize(12 * SC / sc);
        for (int i = 0; i < list.length(); i++) {
            JSONObject m = list.optJSONObject(i);
            if (m == null) continue;
            float x = (float) (worldX(m.optDouble("lo"), tz) - cx), y = (float) (worldY(m.optDouble("la"), tz) - cy);
            p.setColor(0xFFFFFFFF);
            c.drawCircle(x, y, 11 * SC / sc, p);
            p.setColor(0xFF7B1FA2);
            c.drawCircle(x, y, 9 * SC / sc, p);
            p.setColor(0xFFFFFFFF);
            c.save();
            c.rotate(hd, x, y);
            c.drawText(m.optString("n"), x, y + 4 * SC / sc, p);
            c.restore();
        }
    }

    private static void drawRoute(Canvas c, int tz, double cx, double cy, float sc) {
        Route r = route;
        if (r == null || r.lng.length < 2) return;
        double mpp = 156543.03392 * Math.cos(Math.toRadians(lat)) / (1L << tz);       // meter per piksel tile
        double limitM = Math.hypot(mapWidth(), outH) / sc * mpp * 1.3;
        // Garis mulai dari posisi rider yang DIPROYEKSIKAN ke segmen rute, bukan dari vertex terdekat. Vertex di jalan lurus bisa
        // berjarak ratusan meter, sehingga dulu garis biru terlihat mulai jauh di belakang rider (jalan yang sudah dilewati ikut biru).
        final int n = r.lng.length;
        final int i0 = Math.max(0, Math.min(rIdx, n - 1));
        final double cosLat = Math.cos(Math.toRadians(lat));
        int bestSg = Math.max(0, Math.min(i0, n - 2));
        double bestT = 0, bestOff = Double.MAX_VALUE, bestProg = r.cum[bestSg];
        for (int sg = i0 - 1; sg <= i0; sg++) {
            if (sg < 0 || sg >= n - 1) continue;
            double bx = (r.lng[sg + 1] - r.lng[sg]) * 111320.0 * cosLat, by = (r.lat[sg + 1] - r.lat[sg]) * 110540.0;
            double px = (lng - r.lng[sg]) * 111320.0 * cosLat, py = (lat - r.lat[sg]) * 110540.0;
            double len2 = bx * bx + by * by;
            double t = len2 > 0 ? Math.max(0, Math.min(1, (px * bx + py * by) / len2)) : 0;
            double off = Math.hypot(px - t * bx, py - t * by);
            if (off < bestOff) { bestOff = off; bestSg = sg; bestT = t; bestProg = r.cum[sg] + t * Math.sqrt(len2); }
        }
        double sLng = r.lng[bestSg] + (r.lng[bestSg + 1] - r.lng[bestSg]) * bestT;
        double sLat = r.lat[bestSg] + (r.lat[bestSg + 1] - r.lat[bestSg]) * bestT;
        Path path = new Path();
        path.moveTo((float) (worldX(sLng, tz) - cx), (float) (worldY(sLat, tz) - cy));
        boolean started = true, reachedEnd = true;
        // Penting: vertex pertama yang melewati batas layar TIDAK boleh dibuang begitu saja. Di jalan lurus jarak antar vertex bisa
        // ratusan meter, jadi kalau vertex berikutnya > limitM, seluruh ruas di depan rider tidak tergambar (jalan di depan tidak
        // tertutup warna biru). Ruas terakhir dipotong tepat di batas layar dengan interpolasi.
        double prevLng = sLng, prevLat = sLat, prevAlong = 0;
        for (int i = bestSg + 1; i < n; i++) {
            double along = r.cum[i] - bestProg;
            if (along > limitM) {
                double f = (along - prevAlong) > 0 ? (limitM - prevAlong) / (along - prevAlong) : 1.0;
                double eLng = prevLng + (r.lng[i] - prevLng) * f, eLat = prevLat + (r.lat[i] - prevLat) * f;
                path.lineTo((float) (worldX(eLng, tz) - cx), (float) (worldY(eLat, tz) - cy));
                reachedEnd = false;
                break;
            }
            path.lineTo((float) (worldX(r.lng[i], tz) - cx), (float) (worldY(r.lat[i], tz) - cy));
            prevLng = r.lng[i]; prevLat = r.lat[i]; prevAlong = along;
        }
        if (!started) return;
        // Lebar rute mengikuti skala fisik jalan (~10.5 m) agar selalu selebar aspal saat zoom in/out
        final float routeFillW = (float) Math.max(8f / sc, Math.min(34f / sc, 10.5 / Math.max(0.05, mpp)));
        final float routeCasingW = routeFillW + (float) Math.max(3.0f / sc, Math.min(6.0f / sc, 2.2 / Math.max(0.05, mpp)));
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        p.setStyle(Paint.Style.STROKE);
        p.setStrokeJoin(Paint.Join.ROUND);
        p.setStrokeCap(Paint.Cap.ROUND);
        p.setColor(0xFFFFFFFF);
        p.setStrokeWidth(routeCasingW);
        c.drawPath(path, p);
        p.setColor(0xFF2979FF);
        p.setStrokeWidth(routeFillW);
        c.drawPath(path, p);
        drawRouteTurnArrows(c, r, tz, cx, cy, sc, bestProg, limitM, routeFillW);
        if (reachedEnd) {                                                              // titik tujuan
            int e = r.lng.length - 1;
            float x = (float) (worldX(r.lng[e], tz) - cx), y = (float) (worldY(r.lat[e], tz) - cy);
            Paint d = new Paint(Paint.ANTI_ALIAS_FLAG);
            d.setColor(0xFFFFFFFF); c.drawCircle(x, y, 9f / sc, d);
            d.setColor(0xFFE53935); c.drawCircle(x, y, 6f / sc, d);
        }
    }

    private static double[] sampleRouteDist(Route r, double targetD) {
        final int n = r.lng.length;
        final double total = r.cum[n - 1];
        final double clamped = Math.max(0, Math.min(total, targetD));
        int lo = 0, hi = n - 1;
        while (lo + 1 < hi) {
            int mid = (lo + hi) >>> 1;
            if (r.cum[mid] <= clamped) lo = mid; else hi = mid;
        }
        double seg = r.cum[hi] - r.cum[lo];
        double f = seg > 0.01 ? (clamped - r.cum[lo]) / seg : 0;
        return new double[]{ r.lng[lo] + (r.lng[hi] - r.lng[lo]) * f, r.lat[lo] + (r.lat[hi] - r.lat[lo]) * f };
    }

    private static double segBearingDeg(double lng1, double lat1, double lng2, double lat2) {
        double cosL = Math.cos(Math.toRadians((lat1 + lat2) * 0.5));
        return (Math.toDegrees(Math.atan2((lng2 - lng1) * cosL, lat2 - lat1)) + 360.0) % 360.0;
    }

    private static double angDiffDeg(double a, double b) {
        return ((b - a + 540.0) % 360.0) - 180.0;
    }

    private static void drawRouteTurnArrows(Canvas c, Route r, int tz, double cx, double cy, float sc,
                                            double bestProg, double limitM, float routeFillW) {
        final int n = r.lng.length;
        if (n < 3) return;
        final double totalLen = r.cum[n - 1];
        if (totalLen < 22) return;
        // Kumpulkan titik belokan dari daftar step (lewati depart/arrive/straight)
        List<double[]> anchors = new ArrayList<>(); // {distM, forceFlag}
        int searchFrom = 0;
        if (r.steps != null) {
            for (int s = 0; s < r.steps.size(); s++) {
                Step st = r.steps.get(s);
                if (st == null) continue;
                String t = st.type == null ? "" : st.type.toLowerCase(Locale.US);
                String mod = st.mod == null ? "" : st.mod.toLowerCase(Locale.US);
                if ("depart".equals(t) || "arrive".equals(t)) continue;
                if ("continue".equals(t) && (mod.isEmpty() || "straight".equals(mod))) continue;
                int ri = st.ri;
                if (ri < 0 || ri >= n) {
                    int bestIdx = -1; double bestD = 38.0;
                    for (int i = searchFrom; i < n; i++) {
                        double d = haversine(st.lat, st.lng, r.lat[i], r.lng[i]);
                        if (d < bestD) { bestD = d; bestIdx = i; }
                        if (bestIdx >= 0 && d > bestD + 60.0) break;
                    }
                    ri = bestIdx;
                }
                if (ri > 0 && ri < n - 1) {
                    searchFrom = ri;
                    anchors.add(new double[]{ r.cum[ri], 1.0 });
                }
            }
        }
        // Fallback geometri bila step tidak lengkap
        if (anchors.isEmpty()) {
            double lastD = -100;
            for (int i = 1; i < n - 1; i++) {
                double dCur = r.cum[i];
                if (dCur < 12 || totalLen - dCur < 12 || dCur - lastD < 24) continue;
                double bIn = segBearingDeg(r.lng[i - 1], r.lat[i - 1], r.lng[i], r.lat[i]);
                double bOut = segBearingDeg(r.lng[i], r.lat[i], r.lng[i + 1], r.lat[i + 1]);
                if (Math.abs(angDiffDeg(bIn, bOut)) >= 36.0) {
                    anchors.add(new double[]{ dCur, 0.0 });
                    lastD = dCur;
                }
            }
        }
        if (anchors.isEmpty()) return;

        final float outlineW = Math.max(3.6f / sc, routeFillW * 0.58f);
        final float coreW = Math.max(2.0f / sc, routeFillW * 0.34f);
        final float headLen = Math.max(5.5f / sc, routeFillW * 0.62f);
        final float headHalfW = Math.max(4.0f / sc, routeFillW * 0.44f);
        final float headOutlineW = Math.max(1.4f / sc, (outlineW - coreW) * 0.72f);

        Paint outlineP = new Paint(Paint.ANTI_ALIAS_FLAG);
        outlineP.setStyle(Paint.Style.STROKE);
        outlineP.setStrokeJoin(Paint.Join.ROUND);
        outlineP.setStrokeCap(Paint.Cap.ROUND);
        outlineP.setColor(0xFF0B2F66);
        outlineP.setStrokeWidth(outlineW);

        Paint coreP = new Paint(Paint.ANTI_ALIAS_FLAG);
        coreP.setStyle(Paint.Style.STROKE);
        coreP.setStrokeJoin(Paint.Join.ROUND);
        coreP.setStrokeCap(Paint.Cap.ROUND);
        coreP.setColor(0xFFFFFFFF);
        coreP.setStrokeWidth(coreW);

        Paint headFillP = new Paint(Paint.ANTI_ALIAS_FLAG);
        headFillP.setStyle(Paint.Style.FILL);
        headFillP.setColor(0xFFFFFFFF);

        Paint headStrokeP = new Paint(Paint.ANTI_ALIAS_FLAG);
        headStrokeP.setStyle(Paint.Style.STROKE);
        headStrokeP.setStrokeJoin(Paint.Join.ROUND);
        headStrokeP.setColor(0xFF0B2F66);
        headStrokeP.setStrokeWidth(headOutlineW);

        for (int a = 0; a < anchors.size(); a++) {
            double curD = anchors.get(a)[0];
            boolean forced = anchors.get(a)[1] > 0.5;
            if (curD < bestProg - 12 || curD > bestProg + limitM + 10) continue;

            double prevD = a > 0 ? anchors.get(a - 1)[0] : 0;
            double nextD = a < anchors.size() - 1 ? anchors.get(a + 1)[0] : totalLen;
            double availBack = Math.max(6, (curD - prevD) * 0.44);
            double availFwd = Math.max(6, (nextD - curD) * 0.44);
            double arm = Math.min(18, Math.max(9, Math.min(availBack, availFwd)));
            double dStart = Math.max(0, curD - arm);
            double dEnd = Math.min(totalLen, curD + arm);
            if (dEnd - dStart < 10) continue;

            double[] pStart = sampleRouteDist(r, dStart);
            double[] pMid = sampleRouteDist(r, curD);
            double[] pEnd = sampleRouteDist(r, dEnd);
            double turnAbs = Math.abs(angDiffDeg(
                    segBearingDeg(pStart[0], pStart[1], pMid[0], pMid[1]),
                    segBearingDeg(pMid[0], pMid[1], pEnd[0], pEnd[1])
            ));
            if ((!forced && turnAbs < 28.0) || (forced && turnAbs < 16.0)) continue;

            double dLineEnd = Math.max(dStart + 6, dEnd - 2.4);
            double[] pLineStart = sampleRouteDist(r, dStart);
            double[] pLineEnd = sampleRouteDist(r, dLineEnd);
            Path ap = new Path();
            ap.moveTo((float) (worldX(pLineStart[0], tz) - cx), (float) (worldY(pLineStart[1], tz) - cy));
            float lastX = (float) (worldX(pLineStart[0], tz) - cx);
            float lastY = (float) (worldY(pLineStart[1], tz) - cy);
            for (int i = 1; i < n - 1; i++) {
                if (r.cum[i] > dStart + 0.5 && r.cum[i] < dLineEnd - 0.5) {
                    lastX = (float) (worldX(r.lng[i], tz) - cx);
                    lastY = (float) (worldY(r.lat[i], tz) - cy);
                    ap.lineTo(lastX, lastY);
                }
            }
            float endLineX = (float) (worldX(pLineEnd[0], tz) - cx);
            float endLineY = (float) (worldY(pLineEnd[1], tz) - cy);
            ap.lineTo(endLineX, endLineY);

            c.drawPath(ap, outlineP);
            c.drawPath(ap, coreP);

            // Kepala panah putih segitiga sejajar arah keluar belokan
            float tipX = (float) (worldX(pEnd[0], tz) - cx);
            float tipY = (float) (worldY(pEnd[1], tz) - cy);
            float dx = tipX - lastX;
            float dy = tipY - lastY;
            if (dx * dx + dy * dy < 0.01f) { dx = tipX - (float) (worldX(pMid[0], tz) - cx); dy = tipY - (float) (worldY(pMid[1], tz) - cy); }
            float ang = (float) Math.atan2(dy, dx);

            Path hp = new Path();
            hp.moveTo(headLen * 0.55f, 0);
            hp.lineTo(-headLen * 0.55f, -headHalfW);
            hp.lineTo(-headLen * 0.32f, 0);
            hp.lineTo(-headLen * 0.55f, headHalfW);
            hp.close();

            c.save();
            c.translate(tipX, tipY);
            c.rotate((float) Math.toDegrees(ang));
            c.drawPath(hp, headStrokeP);
            c.drawPath(hp, headFillP);
            c.restore();
        }
    }

    /** Nama jalan yang sedang dilalui, mendatar di depan panah rider (teks bertepi, tanpa latar). */
    private static void drawRoadAhead(Canvas c, float x, float y, float SC, int mapW, String style) {
        Route r = route;
        // step.name = jalan SESUDAH manuver; stepIdx = manuver berikutnya, jadi jalan sekarang ada di stepIdx - 1
        String road = "";
        if (r != null && stepIdx > 0 && stepIdx <= r.steps.size() && offRoute <= 60) road = r.steps.get(stepIdx - 1).name;
        if (road == null || road.isEmpty()) road = pJalan;         // free ride / luar rute: nama jalan dari JS
        if (road == null || road.isEmpty()) return;
        final boolean gelap = !"day4".equals(style);
        TextPaint p = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        p.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
        p.setTextSize(Math.max(13f, 15f * SC));
        p.setTextAlign(Paint.Align.CENTER);
        String t = TextUtils.ellipsize(road, p, mapW - 16f * SC, TextUtils.TruncateAt.END).toString();
        float base = y - 30f * SC;
        p.setStyle(Paint.Style.STROKE);
        p.setStrokeWidth(3.5f * SC);
        p.setStrokeJoin(Paint.Join.ROUND);
        p.setColor(gelap ? 0xFF10131A : 0xFFFFFFFF);
        c.drawText(t, x, base, p);
        p.setStyle(Paint.Style.FILL);
        p.setColor(gelap ? 0xFFFFFFFF : 0xFF111111);
        c.drawText(t, x, base, p);
    }

    private static void drawMarker(Canvas c, float cx, float cy, float SC, boolean navOn, float accPx) {
        final float R = ("split".equals(layout) ? 8.5f : 10f) * SC;
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        if (accPx > 12f * SC) {                         // halo akurasi GPS proporsional: dibatasi agar tidak menutup separuh peta
            float rr = Math.min(accPx, mapWidth() * 0.22f);
            p.setStyle(Paint.Style.FILL); p.setColor(0x302979FF); c.drawCircle(cx, cy, rr, p);
            p.setStyle(Paint.Style.STROKE); p.setStrokeWidth(Math.max(1f, SC)); p.setColor(0x802979FF); c.drawCircle(cx, cy, rr, p);
        }
        if (navOn) {                                   // pakai marker Motor 3D + Pengendara bila tersedia & dipilih
            Bitmap rb = riderBmp;
            if (!"arrow".equals(cursorStyle) && rb != null && !rb.isRecycled()) {
                float sz = ("split".equals(layout) ? 38f : 44f) * SC;
                p.setStyle(Paint.Style.FILL); p.setColor(0x2E38BDF8);
                c.drawOval(new RectF(cx - sz * 0.34f, cy - sz * 0.10f, cx + sz * 0.34f, cy + sz * 0.22f), p);
                p.setStyle(Paint.Style.STROKE); p.setColor(0x9938BDF8); p.setStrokeWidth(Math.max(1f, 1.3f * SC));
                c.drawOval(new RectF(cx - sz * 0.34f, cy - sz * 0.10f, cx + sz * 0.34f, cy + sz * 0.22f), p);
                Paint bp = new Paint(Paint.FILTER_BITMAP_FLAG | Paint.ANTI_ALIAS_FLAG);
                float half = sz / 2f;
                c.drawBitmap(rb, null, new RectF(cx - half, cy - sz * 0.72f, cx + half, cy + sz * 0.28f), bp);
                return;
            }
            float ah = R * 1.4f, aw = R * 0.9f;
            c.save(); c.translate(cx, cy);
            p.setColor(0x402979FF); p.setStyle(Paint.Style.FILL); c.drawCircle(0, 0, R * 0.45f, p);
            Path a = new Path();
            a.moveTo(0, -ah); a.lineTo(aw, ah * 0.5f); a.lineTo(0, ah * 0.2f); a.lineTo(-aw, ah * 0.5f); a.close();
            p.setColor(0xFF2979FF); p.setStyle(Paint.Style.FILL); c.drawPath(a, p);
            p.setColor(0xFFFFFFFF); p.setStyle(Paint.Style.STROKE); p.setStrokeWidth(Math.max(1f, R * 0.15f)); p.setStrokeJoin(Paint.Join.ROUND);
            c.drawPath(a, p);
            c.restore();
        } else {                                       // free drive: titik biru bercincin putih
            p.setStyle(Paint.Style.FILL); p.setColor(0x382196F3); c.drawCircle(cx, cy, R * 1.1f, p);
            p.setColor(0xFFFFFFFF); c.drawCircle(cx, cy, R * 0.82f, p);
            p.setColor(0xFF1E88E5); c.drawCircle(cx, cy, R * 0.55f, p);
        }
    }

    // ═════════════════════════ layout split (peta kiri + info kanan) ═════════════════════════

    /** Lebar area peta: seluruh layar (layout "full") atau separuh kiri (layout "split"). */
    private static int mapWidth() { return "split".equals(layout) ? outW / 2 : outW; }

    /** Kecepatan untuk panel: kecepatan motor kalau ada, selain itu GPS. */
    private static double panelSpeed() { return motorKmh >= 0 ? motorKmh : spdKmh; }

    private static String resolveAdaptiveFocus(Step st) {
        if (!jsAdaptiveOn) return "";
        if (pRain != null && !pRain.isEmpty()) return "RAIN";
        if ((pSoc > 0 && pSoc <= 20) || (!Double.isNaN(pArrSoc) && pArrSoc <= 15)) return "LOW_BAT";
        boolean[] hu = { false };
        String nh = hillTextNative(hu);
        String hill = nh != null ? nh : pHill;
        if (hill != null && !hill.isEmpty()) {
            String hl = hill.toLowerCase(Locale.US);
            if (hl.contains("naik") || hl.contains("tanjak") || hl.contains("turun")) return "CLIMB";
        }
        if (pKonvoiCrit || (pKonvoiAlert != null && !pKonvoiAlert.isEmpty())) return "KONVOI";
        if (panelSpeed() >= 55) return "CRUISE";
        return "";
    }

    /** Potongan tanda tangan keadaan panel supaya frame dikirim ulang saat angkanya berubah (hanya mode split). */
    private static String panelSig() {
        String focus = resolveAdaptiveFocus(effectiveNavStep());
        String base = ",L:" + layout + ",T:" + midTheme + ",SC:" + midScale + ",NO:" + (navOverlayOn ? 1 : 0)
                + ",CS:" + cursorStyle + (riderBmpKey.isEmpty() ? "" : ",RK:" + riderBmpKey)
                + (nearSpotLbl.isEmpty() ? "" : ",NS:" + nearSpotLbl.hashCode())
                + (riderLow ? ",rL" : ",rC") + (sumActive() ? ",SUM" : "")
                + (pRain.isEmpty() ? "" : ",R:" + pRain + ":" + (pRainHeavy ? 1 : 0))
                + (mapAlertActive() ? ",A:" + pAlertText : "")
                + (focus.isEmpty() ? "" : ",F:" + focus);
        if ("text".equals(layout) || "hud".equals(layout)) {
            boolean[] hu = { false };
            String nh = hillTextNative(hu);
            String hill = nh != null ? nh : pHill;
            return base + ",O:" + hudStyle + "," + Math.round(panelSpeed()) + "," + Math.round(pSoc)
                    + "," + rIdx + "," + stepIdx + "," + Math.round(altNow()) + "," + Math.round(pEff)
                    + "," + (Double.isNaN(pTmot) ? 0 : Math.round(pTmot))
                    + "," + (Double.isNaN(pTinv) ? 0 : Math.round(pTinv))
                    + "," + (hill == null ? 0 : hill.hashCode())
                    + "," + (pRoad == null ? 0 : pRoad.hashCode()) + "," + pJalan.hashCode()
                    + "," + (pSpklu == null ? 0 : pSpklu.hashCode())
                    + "," + (pKonvoiAlert == null ? 0 : pKonvoiAlert.hashCode())
                    + "," + Math.round(pArrSoc)
                    + (jsNavActive ? "," + (sentCount % 3) : "");
        }
        if (!"split".equals(layout)) return base;
        double[] pr = elevValid() ? profileAhead(20, 150) : pProf;
        boolean[] hu = { false };
        String nh = hillTextNative(hu);
        String hill = nh != null ? nh : pHill;
        return base + ",S," + (pr == null ? 0 : pr.length) + "," + (pr == null ? 0 : Math.round(pr[0] * 2)) + "," + Math.round(altNow()) + ","
                + Math.round(pEff) + "," + hill + "," + (pRoad == null ? 0 : pRoad.hashCode()) + "," + pJalan.hashCode() + "," + Math.round(pArrSoc) + "," + pSpklu
                + "," + (pPace == null ? 0 : pPace.hashCode())
                + "," + (Double.isNaN(pTmot) ? 0 : Math.round(pTmot)) + "," + (Double.isNaN(pPwrW) ? 0 : Math.round(pPwrW / 50.0)) + "," + (pKonvoiAlert == null ? 0 : pKonvoiAlert.hashCode());
    }

    private static void fitText(TextPaint tp, String s, float maxW, float size, float min) {
        tp.setTextSize(size);
        while (size > min && tp.measureText(s) > maxW) { size -= 1f; tp.setTextSize(size); }
    }

    /** Kartu ringkasan trip (tiba / akhiri trip): judul hijau + 5 baris teks besar berwarna. Teks & warna dikirim dari JS. */
    private static void drawSummaryCard(Canvas c, int W, int H, float SC) {
        Paint f = new Paint(Paint.ANTI_ALIAS_FLAG);
        f.setStyle(Paint.Style.FILL);
        f.setColor(0xFF0B1620); c.drawRect(0, 0, W, H, f);
        f.setColor(0xFF00E676); c.drawRect(0, 0, W, Math.max(3f, 4 * SC), f);
        TextPaint tp = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        tp.setTypeface(Typeface.create("sans-serif-black", Typeface.NORMAL));
        thick(tp, SC);
        tp.setTextAlign(Paint.Align.CENTER);
        String[] tx = sumTxt; long[] cl = sumCol;
        if (tx == null || cl == null) return;
        final float maxW = W - 24 * SC;
        tp.setColor(0xFF00E676);
        fitText(tp, sumTitle, maxW, 26 * SC, 14 * SC);
        c.drawText(sumTitle, W / 2f, midBase(tp, 24 * SC), tp);
        final float[] sizes = { 30, 22, 22, 18, 16 };
        float y = 64 * SC;
        for (int i = 0; i < tx.length && i < sizes.length; i++) {
            if (i > 0) y += (sizes[i - 1] + sizes[i]) / 2f * SC + 10 * SC;
            if (tx[i] == null || tx[i].isEmpty()) continue;
            tp.setColor((int) cl[i]);
            fitText(tp, tx[i], maxW, sizes[i] * SC, 10 * SC);
            c.drawText(tx[i], W / 2f, midBase(tp, y), tp);
        }
    }

    /** Profil ketinggian n titik ke depan dari posisi sekarang (dihitung dari GPS native + profil rute). null = tidak ada data. */
    private static double[] profileAhead(int n, double stepM) {
        Route r = route; double[] D = elevD, H = elevH;
        if (r == null || !elevValid() || D.length < 2) return null;
        double prog = progressCum(r);
        double[] out = new double[n]; int cnt = 0, i = 1;
        for (int k = 0; k < n; k++) {
            double m = prog + k * stepM;
            if (m > D[D.length - 1]) break;
            while (i < D.length - 1 && D[i] < m) i++;
            double span = D[i] - D[i - 1];
            double t = span > 0 ? Math.max(0, Math.min(1, (m - D[i - 1]) / span)) : 0;
            out[cnt++] = H[i - 1] + (H[i] - H[i - 1]) * t;
        }
        return cnt < 3 ? null : java.util.Arrays.copyOf(out, cnt);
    }

    /** Teks tanjakan/turunan di depan (<=20 char ASCII, sama dengan hillShortText di JS). null = tidak ada data native; "" = tidak ada tanjakan dekat. */
    private static String hillTextNative(boolean[] up) {
        Route r = route; double[][] hs = hillsArr;
        if (r == null || hs == null || !elevValid()) return null;
        double prog = progressCum(r);
        for (double[] h : hs) {
            if (h[4] < 0.5 || h[1] <= prog + 15) continue;
            boolean inside = prog >= h[0];
            double dist = inside ? 0 : h[0] - prog;
            if (dist > 3000) return "";
            up[0] = h[3] > 0.5;
            int g = (int) Math.round(Math.abs(h[2]));
            double m = inside ? h[1] - prog : dist;
            String ds = m >= 1000 ? String.format(Locale.US, "%.1fkm", m / 1000.0) : Math.max(10L, Math.round(m / 10.0) * 10L) + "m";
            return inside ? (up[0] ? "Naik " : "Turun ") + g + "% sisa " + ds : (up[0] ? "Tanjakan " : "Turunan ") + g + "% " + ds;
        }
        return "";
    }

    /** Warna segmen profil/peta menurut kemiringan (sama dengan palet di app: hijau datar, kuning-oranye-merah naik, ungu turun). */
    private static int gradeColorInt(double g) {
        double a = Math.abs(g);
        if (a < 2) return 0xFF00E676;
        int t = a < 4 ? 0 : (a < 7 ? 1 : 2);
        if (g > 0) return t == 0 ? 0xFFFFD740 : (t == 1 ? 0xFFFF9100 : 0xFFFF3D00);
        return t == 0 ? 0xFFC792EA : (t == 1 ? 0xFFA24BF0 : 0xFF7C4DFF);
    }

    private static int gradeColorIntLight(double g) {
        double a = Math.abs(g);
        if (a < 2) return 0xFF059669;
        int t = a < 4 ? 0 : (a < 7 ? 1 : 2);
        if (g > 0) return t == 0 ? 0xFFB45309 : (t == 1 ? 0xFFEA580C : 0xFFDC2626);
        return t == 0 ? 0xFF7C3AED : (t == 1 ? 0xFF6D28D9 : 0xFF4C1D95);
    }

    private static final String[] CARD8 = { "UTARA", "TIMUR LAUT", "TIMUR", "TENGGARA", "SELATAN", "BARAT DAYA", "BARAT", "BARAT LAUT" };

    /** Teks tebal & tajam: font paling tebal + goresan cukup tebal agar tidak pudar/kabur setelah JPEG + silau siang hari. */
    private static void thick(TextPaint tp, float SC) {
        tp.setStyle(Paint.Style.FILL_AND_STROKE);
        tp.setStrokeWidth(Math.max(0.85f, 1.05f * SC));
    }

    private static void thickLabel(TextPaint tp, float SC, float mult) {
        // sans-serif-black sudah tebal; FILL murni mencegah huruf kecil pecah/kabur & menghemat ukuran JPEG AT+MAPS
        tp.setStyle(Paint.Style.FILL);
    }

    /** Profil ketinggian rute ke depan: garis tipis tegas tanpa isian bawah (lebih tajam & hemat ukuran JPEG). */
    private static void drawProfile(Canvas c, Paint f, double[] p, int stepM, float x1, float y1, float x2, float y2, float SC) {
        drawProfile(c, f, p, stepM, x1, y1, x2, y2, SC, false);
    }

    private static void drawProfile(Canvas c, Paint f, double[] p, int stepM, float x1, float y1, float x2, float y2, float SC, boolean light) {
        double mn = p[0], mx = p[0];
        for (double v : p) { if (v < mn) mn = v; if (v > mx) mx = v; }
        double range = Math.max(20.0, mx - mn);               // rute datar tidak tampak seperti gunung
        double base = mn - (range - (mx - mn)) / 2.0;
        int n = p.length;
        float w = x2 - x1, h = y2 - y1;
        float[] xs = new float[n], ys = new float[n];
        for (int i = 0; i < n; i++) {
            xs[i] = x1 + w * i / (n - 1f);
            ys[i] = (float) (y2 - (p[i] - base) / range * h);
        }
        double totalGrade = (p[n - 1] - p[0]) / Math.max(1.0, (n - 1) * stepM) * 100.0;
        int lineCol = light ? gradeColorIntLight(totalGrade) : gradeColorInt(totalGrade);
        Path line = new Path();
        line.moveTo(xs[0], ys[0]);
        for (int i = 1; i < n; i++) line.lineTo(xs[i], ys[i]);
        f.setStyle(Paint.Style.STROKE);
        f.setStrokeCap(Paint.Cap.ROUND);
        f.setStrokeJoin(Paint.Join.ROUND);
        f.setColor(lineCol);
        f.setStrokeWidth(Math.max(2.0f, 2.3f * SC));
        c.drawPath(line, f);

        f.setStyle(Paint.Style.FILL);
        f.setColor(light ? 0xFF0F172A : 0xFFFFFFFF);
        c.drawCircle(xs[0], ys[0], 3.2f * SC, f);
    }

    /**
     * Panel kanan layout split. SOC, range, kecepatan, dan jam TIDAK ditampilkan di sini karena MID sudah memilikinya
     * di luar area AT+MAPS. Navigasi: belokan + jarak, instruksi, nama jalan, sisa/ETA/tiba, profil ketinggian ke depan
     * (dengan label tanjakan). Free ride: arah mata angin, elevasi, nama lokasi, efisiensi.
     */
    private static void drawSplitPanel(Canvas c, int x0, int W, int H, float SC, Step st) {
        final float pw = W - x0, L = x0 + 7 * SC, TW = pw - 12 * SC;
        final String focus = resolveAdaptiveFocus(st);
        final int focusCol = "RAIN".equals(focus) ? (pRainHeavy ? 0xFFF87171 : 0xFF38BDF8)
                : ("LOW_BAT".equals(focus) ? 0xFFFF9100
                : ("CLIMB".equals(focus) ? 0xFFFFCA28
                : ("KONVOI".equals(focus) ? 0xFF22D3EE : ("CRUISE".equals(focus) ? 0xFF00E676 : 0xFF355469))));
        Paint f = new Paint(Paint.ANTI_ALIAS_FLAG);
        f.setStyle(Paint.Style.FILL);
        f.setColor(0xFF0B1620); c.drawRect(x0, 0, W, H, f);
        f.setColor(focus.isEmpty() ? 0xFF355469 : focusCol); c.drawRect(x0, 0, x0 + Math.max(1.8f, 2f * SC), H, f);

        TextPaint tp = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        tp.setTypeface(Typeface.create("sans-serif-black", Typeface.NORMAL));
        thick(tp, SC);
        tp.setTextAlign(Paint.Align.LEFT);

        // kartu profil / info di bagian bawah
        final float cx1 = x0 + 6 * SC, cx2 = W - 5 * SC, cy1 = (st != null ? 148 : 100) * SC, cy2 = H - 5 * SC;
        boolean[] hu = { pHillUp };
        String nh = hillTextNative(hu);                 // dihitung native dari GPS (tetap jalan saat JS terjeda)
        String hill = nh != null ? nh : pHill;
        final boolean hillUp = nh != null ? hu[0] : pHillUp;

        if (st != null) {
            // panah belok + jarak (besar)
            final float ACX = x0 + 28 * SC, ACY = 30 * SC, S = (19 * SC) / 22f;
            float[] pts = arrowPts(st);
            Path ap = new Path();
            for (int i = 0; i < pts.length; i += 2) {
                float x = ACX + (pts[i] - 22) * S, y = ACY + (pts[i + 1] - 22) * S;
                if (i == 0) ap.moveTo(x, y); else ap.lineTo(x, y);
            }
            ap.close();
            f.setStyle(Paint.Style.FILL); f.setColor(st.type.equals("arrive") ? 0xFFFFD740 : 0xFF00F078); c.drawPath(ap, f);
            f.setStyle(Paint.Style.STROKE); f.setColor(0xFFFFFFFF); f.setStrokeWidth(Math.max(1.2f, 1.5f * SC)); f.setStrokeJoin(Paint.Join.ROUND);
            c.drawPath(ap, f);
            f.setStyle(Paint.Style.FILL);

            double d = distToStep(st);
            boolean unknownDist = "calculating".equals(st.type) && jsNavDist < 0 && Double.isNaN(jsDestLat);
            String distStr = unknownDist ? "--" : (d >= 1000 ? String.format(Locale.US, "%.1fkm", d / 1000) : Math.round(d) + "m");
            tp.setColor(0xFFFFFFFF); // Jarak paling atas selalu putih agar tetap tajam di siang hari
            float ts = textScaleFactor();
            fitText(tp, distStr, pw - 62 * SC, (("CRUISE".equals(focus) ? 31 : 28) * Math.min(1.12f, ts)) * SC, 18 * SC);
            c.drawText(distStr, x0 + 57 * SC, midBase(tp, 30 * SC), tp);

            if (navOverlayOn) {
                Step nxtSplit = nextTurnStep(st);
                if (nxtSplit != null) {
                    double nd = nextTurnGapM(st, nxtSplit);
                    String nLbl = nd >= 1000 ? String.format(Locale.US, "%.1fk", nd / 1000.0) : Math.round(nd) + "m";
                    drawNextTurnPill(c, f, W - 70 * SC, 45 * SC, 0.90f * SC, nxtSplit, nLbl);
                }
            }

            String act = action(st);
            act = act.substring(0, 1).toUpperCase(Locale.US) + act.substring(1);
            tp.setColor(0xFFFFFFFF);
            fitText(tp, act, TW, 17 * SC, 12 * SC);
            c.save(); c.clipRect(L, 52 * SC, L + TW, 78 * SC);
            c.drawText(act, L, midBase(tp, 66 * SC), tp);
            c.restore();

            Route r = route;
            String road = "";
            if (r != null) {
                if (stepIdx + 1 < r.steps.size() && !r.steps.get(stepIdx + 1).name.isEmpty()) road = r.steps.get(stepIdx + 1).name;
                else road = st.name;
            } else if (st.name != null) {
                road = st.name;
            }
            if (!road.isEmpty()) {
                tp.setColor(0xFFB3E5FC);
                tp.setTextSize(Math.max(11f, 12.5f * SC));
                CharSequence rt = TextUtils.ellipsize("KE " + road, tp, TW, TextUtils.TruncateAt.END);
                c.drawText(rt.toString(), L, midBase(tp, 86 * SC), tp);
            }

            double rem = remainingMeters();
            if (rem >= 0) {
                double rawSp = spdKmh > 4 ? spdKmh : (motorKmh > 4 ? motorKmh : 30);
                double sp = Math.max(12.0, rawSp);
                double min = Math.max(0, (rem / 1000.0) / sp * 60.0);
                String eta = min < 1 ? "<1 mnt" : (min < 60 ? Math.round(min) + " mnt" : ((int) Math.floor(min / 60)) + "j " + Math.round(min % 60) + "m");
                java.util.Calendar cal = java.util.Calendar.getInstance();
                cal.add(java.util.Calendar.SECOND, (int) Math.round(min * 60));
                String arr = String.format(Locale.US, "%02d:%02d", cal.get(java.util.Calendar.HOUR_OF_DAY), cal.get(java.util.Calendar.MINUTE));
                String remTxt = rem >= 1000 ? String.format(Locale.US, "%.1f km", rem / 1000) : Math.round(rem) + " m";
                tp.setColor(0xFFFFFFFF);
                fitText(tp, "SISA " + remTxt, TW, 14 * SC, 10.5f * SC);
                c.drawText("SISA " + remTxt, L, midBase(tp, 105 * SC), tp);
                tp.setColor(0xFF00E676);
                fitText(tp, "ETA " + eta + "  " + arr, TW, 14 * SC, 10.5f * SC);
                c.drawText("ETA " + eta + "  " + arr, L, midBase(tp, 122 * SC), tp);
            }
            // Baris adaptif kontekstual atau SOC Tiba + SPKLU
            if ("KONVOI".equals(focus) && pKonvoiAlert != null && !pKonvoiAlert.isEmpty()) {
                tp.setColor(pKonvoiCrit ? 0xFFFF5252 : 0xFF38BDF8);
                fitText(tp, pKonvoiAlert, TW, 13 * SC, 8.8f * SC);
                c.drawText(TextUtils.ellipsize(pKonvoiAlert, tp, TW, TextUtils.TruncateAt.END).toString(), L, midBase(tp, 138 * SC), tp);
            } else if ("CLIMB".equals(focus) && (!Double.isNaN(pTmot) || !Double.isNaN(pPwrW))) {
                String climbLine = "";
                if (!Double.isNaN(pTmot) && pTmot > 0) climbLine += "MOT " + Math.round(pTmot) + "°C";
                if (!Double.isNaN(pTinv) && pTinv > 0) climbLine += (climbLine.isEmpty() ? "" : " ") + "INV " + Math.round(pTinv) + "°";
                if (!Double.isNaN(pPwrW) && Math.abs(pPwrW) > 10) climbLine += (climbLine.isEmpty() ? "" : " ") + Math.round(pPwrW) + "W";
                tp.setColor(0xFFFFCA28);
                fitText(tp, climbLine, TW, 13 * SC, 8.8f * SC);
                c.drawText(climbLine, L, midBase(tp, 138 * SC), tp);
            } else if (!Double.isNaN(pArrSoc)) {
                String t = "TIBA SOC " + Math.max(0, Math.round(pArrSoc)) + "%";
                if (pPace != null && !pPace.isEmpty()) t += " · " + pPace;
                else if (pSpklu != null && !pSpklu.isEmpty()) t += "  " + pSpklu;
                tp.setColor(pArrSoc < 5 ? 0xFFFF5252 : (pArrSoc < 15 ? 0xFFFFA726 : 0xFFFFFFFF));
                fitText(tp, t, TW, 14 * SC, 8.2f * SC);
                c.drawText(TextUtils.ellipsize(t, tp, TW, TextUtils.TruncateAt.END).toString(), L, midBase(tp, 138 * SC), tp);
            }
        } else {
            // free ride: arah mata angin, elevasi, lokasi, efisiensi + fokus adaptif
            float h360 = ((hdg % 360f) + 360f) % 360f;
            String card = CARD8[((int) Math.floor((h360 + 22.5f) / 45f)) % 8];
            tp.setColor(0xFFFFFFFF);
            fitText(tp, card, TW, 26 * SC, 16 * SC);
            c.drawText(card, L, midBase(tp, 24 * SC), tp);
            tp.setColor(0xFFB3E5FC); tp.setTextSize(14 * SC);
            c.drawText(String.format(Locale.US, "%03d°", Math.round(h360)), L, midBase(tp, 48 * SC), tp);

            tp.setColor(0xFF9DB8CC); tp.setTextSize(11 * SC);
            c.drawText("ELEVASI", L, midBase(tp, 70 * SC), tp);
            tp.setColor(0xFFFFFFFF);
            double altV = altNow();
            String alt = Double.isNaN(altV) ? "--" : Math.round(altV) + " m";
            fitText(tp, alt, TW, 23 * SC, 14 * SC);
            c.drawText(alt, L, midBase(tp, 90 * SC), tp);

            String road = pRoad;
            if (road != null && !road.isEmpty()) {
                tp.setColor(0xFFD0E4F5); tp.setTextSize(13 * SC);
                CharSequence rt = TextUtils.ellipsize(road, tp, TW, TextUtils.TruncateAt.END);
                c.drawText(rt.toString(), L, midBase(tp, 114 * SC), tp);
            }
            if ("LOW_BAT".equals(focus) && pSoc > 0) {
                tp.setColor(0xFFFF9100); tp.setTextSize(11 * SC);
                c.drawText("BATERAI RENDAH", L, midBase(tp, 140 * SC), tp);
                String bt = "SOC " + Math.round(pSoc) + "%" + (pSpklu != null && !pSpklu.isEmpty() ? " · " + pSpklu : "");
                tp.setColor(0xFFFFD180);
                fitText(tp, bt, TW, 17 * SC, 10 * SC);
                c.drawText(bt, L, midBase(tp, 162 * SC), tp);
            } else if ("CLIMB".equals(focus) && !Double.isNaN(pTmot) && pTmot > 0) {
                tp.setColor(0xFFFFCA28); tp.setTextSize(11 * SC);
                c.drawText("BEBAN MOTOR", L, midBase(tp, 140 * SC), tp);
                String mt = Math.round(pTmot) + "°C" + (!Double.isNaN(pPwrW) && Math.abs(pPwrW) > 10 ? " · " + Math.round(pPwrW) + "W" : "");
                tp.setColor(0xFFFFFFFF);
                fitText(tp, mt, TW, 19 * SC, 11 * SC);
                c.drawText(mt, L, midBase(tp, 162 * SC), tp);
            } else if (pEff >= 0) {
                tp.setColor(0xFF9DB8CC); tp.setTextSize(11 * SC);
                c.drawText("EFISIENSI", L, midBase(tp, 140 * SC), tp);
                tp.setColor(0xFF00E676);
                String ef = Math.round(pEff) + " Wh/km";
                fitText(tp, ef, TW, 21 * SC, 14 * SC);
                c.drawText(ef, L, midBase(tp, 162 * SC), tp);
            }
            if (!navOverlayOn) return;
        }

        // Pill Mode Adaptif Otomatis di sudut kanan atas panel
        if (!focus.isEmpty() && navOverlayOn) {
            String fLbl = "RAIN".equals(focus) ? "HUJAN"
                    : ("LOW_BAT".equals(focus) ? "LOW BAT"
                    : ("CLIMB".equals(focus) ? "TANJAKAN"
                    : ("KONVOI".equals(focus) ? "KONVOI" : "CRUISE")));
            TextPaint fp = new TextPaint(Paint.ANTI_ALIAS_FLAG);
            fp.setTypeface(Typeface.create("sans-serif-black", Typeface.NORMAL));
            fp.setTextSize(9 * SC);
            float fw = fp.measureText(fLbl) + 10 * SC;
            float fx = W - fw - 4 * SC, fy = 4 * SC, fh = 15 * SC;
            f.setStyle(Paint.Style.FILL);
            f.setColor(0xE6081420);
            c.drawRoundRect(new RectF(fx, fy, fx + fw, fy + fh), 4 * SC, 4 * SC, f);
            f.setStyle(Paint.Style.STROKE);
            f.setStrokeWidth(Math.max(1f, SC));
            f.setColor(focusCol);
            c.drawRoundRect(new RectF(fx, fy, fx + fw, fy + fh), 4 * SC, 4 * SC, f);
            f.setStyle(Paint.Style.FILL);
            fp.setColor(focusCol);
            fp.setTextAlign(Paint.Align.CENTER);
            c.drawText(fLbl, fx + fw / 2f, midBase(fp, fy + fh / 2f), fp);
        }

        // ── kartu profil ketinggian ke depan (navigasi) ──
        if (st != null && navOverlayOn) {
            f.setStyle(Paint.Style.FILL); f.setColor(0xFF0F2030);
            c.drawRoundRect(new RectF(cx1, cy1, cx2, cy2), 4 * SC, 4 * SC, f);
            f.setStyle(Paint.Style.STROKE); f.setColor("CLIMB".equals(focus) ? 0xFFFFCA28 : ("LOW_BAT".equals(focus) ? 0xFFFF9100 : 0xFF28465D));
            f.setStrokeWidth(Math.max(1f, ("CLIMB".equals(focus) || "LOW_BAT".equals(focus)) ? 1.5f * SC : SC));
            c.drawRoundRect(new RectF(cx1, cy1, cx2, cy2), 4 * SC, 4 * SC, f);
            if ("LOW_BAT".equals(focus) && ((pSpklu != null && !pSpklu.isEmpty()) || (pPace != null && !pPace.isEmpty()))) {
                boolean hasSpklu = pSpklu != null && !pSpklu.isEmpty();
                String topHdr = hasSpklu ? "CHARGER TERDEKAT" : "TARGET HEMAT (PASTI SAMPAI)";
                String mainTxt = hasSpklu ? pSpklu : pPace;
                tp.setColor(hasSpklu ? 0xFFFFB74D : 0xFF00E676);
                fitText(tp, topHdr, cx2 - cx1 - 10 * SC, 11 * SC, 8.2f * SC);
                c.drawText(topHdr, cx1 + 6 * SC, midBase(tp, cy1 + 14 * SC), tp);
                tp.setColor(0xFFFFFFFF);
                fitText(tp, mainTxt, cx2 - cx1 - 10 * SC, 16.5f * SC, 10 * SC);
                c.drawText(TextUtils.ellipsize(mainTxt, tp, cx2 - cx1 - 10 * SC, TextUtils.TruncateAt.END).toString(), cx1 + 6 * SC, midBase(tp, cy1 + 36 * SC), tp);
                String footTxt = "";
                if (!Double.isNaN(pArrSoc)) footTxt = "TIBA " + Math.max(0, Math.round(pArrSoc)) + "%";
                if (hasSpklu && pPace != null && !pPace.isEmpty()) footTxt += (footTxt.isEmpty() ? "" : " · ") + pPace;
                if (!footTxt.isEmpty()) {
                    tp.setColor(!Double.isNaN(pArrSoc) && pArrSoc < 10 ? 0xFFFF5252 : 0xFF86EFAC);
                    fitText(tp, footTxt, cx2 - cx1 - 10 * SC, 11 * SC, 8f * SC);
                    c.drawText(TextUtils.ellipsize(footTxt, tp, cx2 - cx1 - 10 * SC, TextUtils.TruncateAt.END).toString(), cx1 + 6 * SC, midBase(tp, cy2 - 12 * SC), tp);
                }
            } else {
                double[] pr = elevValid() ? profileAhead(20, 150) : pProf;
                if (pr != null && pr.length >= 3) {
                    String label;
                    int lc;
                    if (hill != null && !hill.isEmpty()) { label = hill; lc = hillUp ? 0xFFFFB74D : 0xFFCE93D8; }
                    else {
                        double up = 0, dn = 0;
                        for (int i = 1; i < pr.length; i++) { double dd = pr[i] - pr[i - 1]; if (dd > 0) up += dd; else dn -= dd; }
                        double km = (pr.length - 1) * (double) pProfStep / 1000.0;
                        label = String.format(Locale.US, "%.1fkm: naik %dm turun %dm", km, Math.round(up), Math.round(dn));
                        lc = 0xFFD0E4F5;
                    }
                    tp.setColor(lc);
                    fitText(tp, label, cx2 - cx1 - 10 * SC, 12.5f * SC, 9 * SC);
                    c.drawText(label, cx1 + 5 * SC, midBase(tp, cy1 + 12 * SC), tp);
                    drawProfile(c, f, pr, pProfStep, cx1 + 8 * SC, cy1 + 24 * SC, cx2 - 8 * SC, cy2 - 7 * SC, SC);
                } else {
                    // tanpa data elevasi (offline / belum termuat): arah + elevasi GPS
                    float h360 = ((hdg % 360f) + 360f) % 360f;
                    tp.setColor(0xFFFFFFFF);
                    String a1 = "ARAH " + CARD8[((int) Math.floor((h360 + 22.5f) / 45f)) % 8];
                    fitText(tp, a1, cx2 - cx1 - 12 * SC, 14 * SC, 10 * SC);
                    c.drawText(a1, cx1 + 6 * SC, midBase(tp, cy1 + 18 * SC), tp);
                    if (!Double.isNaN(altNow())) {
                        tp.setColor(0xFFB3E5FC); tp.setTextSize(13 * SC);
                        c.drawText("ELEV " + Math.round(altNow()) + " m", cx1 + 6 * SC, midBase(tp, cy1 + 42 * SC), tp);
                    }
                }
            }
        }
    }

    // ── bar navigasi (port dari snapMapToBase64 di JS) ──

    private static String action(Step s) {
        if (s == null) return "lurus terus";
        String t = s.type, m = s.mod;
        if (t.equals("calculating")) return "menghitung rute...";
        if (t.equals("arrive")) return "tiba di tujuan";
        if (m.contains("uturn")) return "putar balik";
        if (m.contains("sharp left")) return "belok tajam kiri";
        if (m.contains("sharp right")) return "belok tajam kanan";
        if (m.contains("slight left")) return "agak kiri";
        if (m.contains("slight right")) return "agak kanan";
        if (m.contains("left")) return "belok kiri";
        if (m.contains("right")) return "belok kanan";
        if (t.equals("roundabout") || t.equals("rotary")) return "masuk bundaran";
        return "lurus terus";
    }

    private static float[] arrowPts(Step s) {
        String t = s.type, m = s.mod;
        if (t.equals("arrive")) return new float[] { 22,3, 36,20, 29,20, 29,41, 15,41, 15,20, 8,20 };
        if (m.contains("uturn")) return new float[] { 22,39, 10,22, 16,22, 16,9, 28,9, 28,22, 34,22 };
        if (m.contains("sharp left")) return new float[] { 5,39, 5,5, 23,24, 14,24 };
        if (m.contains("sharp right")) return new float[] { 39,39, 39,5, 21,24, 30,24 };
        if (m.contains("slight left")) return new float[] { 7,7, 37,19, 26,22, 22,37 };
        if (m.contains("slight right")) return new float[] { 37,7, 7,19, 18,22, 22,37 };
        if (m.contains("left")) return new float[] { 3,22, 36,8, 27,22, 36,36 };
        if (m.contains("right")) return new float[] { 41,22, 8,8, 17,22, 8,36 };
        return new float[] { 22,3, 36,36, 22,27, 8,36 };
    }

    private static float midBase(Paint p, float y) { return y - (p.ascent() + p.descent()) / 2f; }   // baseline "middle"

    private static void drawNavBar(Canvas c, int W, int H, float SC, Step st) {
        final String focus = resolveAdaptiveFocus(st);
        final float BAR_H = 78 * SC, BAR_Y = H - BAR_H, ARROW_W = 62 * SC;
        Paint f = new Paint(Paint.ANTI_ALIAS_FLAG);
        f.setStyle(Paint.Style.FILL);
        f.setColor(0xFF071827); c.drawRect(0, BAR_Y, W, H, f);
        f.setColor(0xFF102F43); c.drawRect(0, BAR_Y, ARROW_W, H, f);
        final int barAccent = "RAIN".equals(focus) ? 0xFF38BDF8
                : ("LOW_BAT".equals(focus) ? 0xFFFF9100
                : ("CLIMB".equals(focus) ? 0xFFFFCA28
                : ("KONVOI".equals(focus) ? 0xFF22D3EE : 0xFFFFFFFF)));
        f.setColor(barAccent); c.drawRect(0, BAR_Y, W, BAR_Y + Math.max(2f, 2 * SC), f);
        f.setColor(0xFF456477); c.drawRect(ARROW_W, BAR_Y + 7 * SC, ARROW_W + Math.max(1f, SC), BAR_Y + BAR_H - 7 * SC, f);

        // panah belok
        final float ACX = ARROW_W / 2f, ACY = BAR_Y + 27 * SC, S = (19 * SC) / 22f;
        float[] pts = arrowPts(st);
        Path ap = new Path();
        for (int i = 0; i < pts.length; i += 2) {
            float x = ACX + (pts[i] - 22) * S, y = ACY + (pts[i + 1] - 22) * S;
            if (i == 0) ap.moveTo(x, y); else ap.lineTo(x, y);
        }
        ap.close();
        f.setColor(st.type.equals("arrive") ? 0xFFFFD740 : 0xFF00F078); f.setStyle(Paint.Style.FILL); c.drawPath(ap, f);
        f.setColor(0xFFFFFFFF); f.setStyle(Paint.Style.STROKE); f.setStrokeWidth(Math.max(1.2f, 1.6f * SC)); f.setStrokeJoin(Paint.Join.ROUND);
        c.drawPath(ap, f);

        TextPaint tp = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        tp.setTypeface(Typeface.create(Typeface.SANS_SERIF, Typeface.BOLD));
        tp.setColor(0xFFFFFFFF);

        // jarak ke manuver (di bawah panah)
        double d = distToStep(st);
        boolean unknownDist = "calculating".equals(st.type) && jsNavDist < 0 && Double.isNaN(jsDestLat);
        String distStr = unknownDist ? "--" : (d >= 1000 ? String.format(Locale.US, "%.1fkm", d / 1000) : Math.round(d) + "m");
        tp.setTextAlign(Paint.Align.CENTER);
        tp.setTextSize(Math.max(13f, Math.round(14 * SC)));
        c.drawText(distStr, ACX, midBase(tp, BAR_Y + 59 * SC), tp);
        tp.setTextAlign(Paint.Align.LEFT);

        final float TX = ARROW_W + 9 * SC, TW = W - TX - 7 * SC;

        // baris 1: instruksi
        String act = action(st);
        act = act.substring(0, 1).toUpperCase(Locale.US) + act.substring(1);
        float fs = Math.round(18 * SC), fsMin = Math.round(14 * SC);
        tp.setTextSize(fs);
        while (fs > fsMin && tp.measureText(act) > TW) { fs -= Math.max(1f, SC); tp.setTextSize(fs); }
        c.save(); c.clipRect(TX, BAR_Y + 3 * SC, TX + TW, BAR_Y + 26 * SC);
        c.drawText(act, TX, midBase(tp, BAR_Y + 15 * SC), tp);
        c.restore();

        // baris 2: "KE <nama jalan>" (jalan setelah manuver, fallback jalan step ini)
        Route r = route;
        String road = "";
        if (r != null) {
            if (stepIdx + 1 < r.steps.size() && !r.steps.get(stepIdx + 1).name.isEmpty()) road = r.steps.get(stepIdx + 1).name;
            else road = st.name;
        } else if (st.name != null) {
            road = st.name;
        }
        if (!road.isEmpty()) {
            tp.setTextSize(Math.round(13 * SC));
            CharSequence rt = TextUtils.ellipsize("KE " + road, tp, TW, TextUtils.TruncateAt.END);
            c.save(); c.clipRect(TX, BAR_Y + 27 * SC, TX + TW, BAR_Y + 45 * SC);
            c.drawText(rt.toString(), TX, midBase(tp, BAR_Y + 36 * SC), tp);
            c.restore();
        }

        // baris 3: SISA · ETA · TIBA (+ fokus adaptif ringkas bila aktif)
        double rem = remainingMeters();
        double rawSp = spdKmh > 4 ? spdKmh : (motorKmh > 4 ? motorKmh : 30);
        double sp = Math.max(12.0, rawSp);
        String eta = "--", arr = "--:--", remTxt = "";
        if (rem >= 0) {
            double min = Math.max(0, (rem / 1000.0) / sp * 60.0);
            eta = min < 1 ? "<1 mnt" : (min < 60 ? Math.round(min) + " mnt" : ((int) Math.floor(min / 60)) + "j " + Math.round(min % 60) + "m");
            java.util.Calendar cal = java.util.Calendar.getInstance();
            cal.add(java.util.Calendar.SECOND, (int) Math.round(min * 60));
            arr = String.format(Locale.US, "%02d:%02d", cal.get(java.util.Calendar.HOUR_OF_DAY), cal.get(java.util.Calendar.MINUTE));
            remTxt = rem >= 1000 ? String.format(Locale.US, "%.1f km", rem / 1000) : Math.round(rem) + " m";
        }
        String meta = (remTxt.isEmpty() ? "" : "SISA " + remTxt + "   ") + "ETA " + eta + "   TIBA " + arr;
        if ("LOW_BAT".equals(focus) && pPace != null && !pPace.isEmpty()) meta = pPace + " · " + meta;
        else if ("LOW_BAT".equals(focus) && pSpklu != null && !pSpklu.isEmpty()) meta = pSpklu + " · " + meta;
        else if ("CLIMB".equals(focus) && !Double.isNaN(pTmot) && pTmot > 0) meta = "MOT " + Math.round(pTmot) + "°C · " + meta;
        float ms = Math.round(12 * SC);
        tp.setTextSize(ms);
        while (ms > 8 * SC && tp.measureText(meta) > TW) { ms -= 1f; tp.setTextSize(ms); }
        float metaY = road.isEmpty() ? 43 * SC : 62 * SC;
        c.save(); c.clipRect(TX, BAR_Y + (road.isEmpty() ? 31 : 47) * SC, TX + TW, H);
        c.drawText(meta, TX, midBase(tp, BAR_Y + metaY), tp);
        c.restore();
    }

    // ═════════════════════════ AT+MAPS OLED MODES: TEKS & HUD (ala G-Navi) ═════════════════════════

    private static String roadNameForNav(Step st) {
        if (st == null) return pRoad != null ? pRoad : "";
        Route r = route;
        String road = "";
        if (r != null) {
            if (stepIdx + 1 < r.steps.size() && r.steps.get(stepIdx + 1).name != null && !r.steps.get(stepIdx + 1).name.isEmpty()) {
                road = r.steps.get(stepIdx + 1).name;
            } else if (st.name != null) {
                road = st.name;
            }
        } else if (st.name != null) {
            road = st.name;
        }
        if (road.isEmpty() && jsNavRoad != null && !jsNavRoad.isEmpty()) road = jsNavRoad;
        if (road.isEmpty() && jsDestLabel != null && !jsDestLabel.isEmpty()) road = jsDestLabel;
        if (road.isEmpty() && pRoad != null) road = pRoad;
        return road;
    }

    private static String[] etaSummaryParts(double rem) {
        if (rem < 0) return null;
        double rawSp = spdKmh > 4 ? spdKmh : (motorKmh > 4 ? motorKmh : 30);
        double sp = Math.max(12.0, rawSp);
        double min = Math.max(0, (rem / 1000.0) / sp * 60.0);
        String eta = min < 1 ? "<1 mnt" : (min < 60 ? Math.round(min) + " mnt" : ((int) Math.floor(min / 60)) + "j " + Math.round(min % 60) + "m");
        java.util.Calendar cal = java.util.Calendar.getInstance();
        cal.add(java.util.Calendar.SECOND, (int) Math.round(min * 60));
        String arr = String.format(Locale.US, "%02d:%02d", cal.get(java.util.Calendar.HOUR_OF_DAY), cal.get(java.util.Calendar.MINUTE));
        String remTxt = rem >= 1000 ? String.format(Locale.US, "%.1f km", rem / 1000) : Math.round(rem) + " m";
        return new String[] { eta, remTxt, arr };
    }

    private static final class AlertBadge {
        final String label;
        final String kind; // alert | rain | konvoi | hill | spklu
        final int color;
        AlertBadge(String label, String kind, int color) {
            this.label = label;
            this.kind = kind;
            this.color = color;
        }
    }

    private static AlertBadge resolveAlertBadge(String hill, boolean hillUp) {
        if (mapAlertActive()) {
            String up = pAlertText.toUpperCase(Locale.US);
            boolean isPrayer = up.contains("SHOLAT") || up.contains("ADZAN")
                    || up.contains("SUBUH") || up.contains("DZUHUR")
                    || up.contains("ASHAR") || up.contains("MAGHRIB") || up.contains("ISYA");
            return new AlertBadge(pAlertText, isPrayer ? "prayer" : "alert", pAlertColor);
        }
        if (pRain != null && !pRain.isEmpty()) return new AlertBadge(pRain, "rain", pRainHeavy ? 0xFFFF5252 : 0xFF38BDF8);
        if (pKonvoiCrit || (pKonvoiAlert != null && !pKonvoiAlert.isEmpty())) {
            String kt = (pKonvoiAlert != null && !pKonvoiAlert.isEmpty()) ? pKonvoiAlert : "KONVOI";
            return new AlertBadge(kt, "konvoi", pKonvoiCrit ? 0xFFFF5252 : 0xFF22D3EE);
        }
        if (hill != null && !hill.isEmpty()) {
            return new AlertBadge(hill, "hill", hillUp ? 0xFFFFB74D : 0xFFCE93D8);
        }
        if (pSpklu != null && !pSpklu.isEmpty() && ((pSoc > 0 && pSoc <= 22) || (!Double.isNaN(pArrSoc) && pArrSoc <= 15))) {
            return new AlertBadge(pSpklu, "spklu", 0xFFFF9100);
        }
        return null;
    }

    private static int resolveAdvisorySpeed(Step st, String hill) {
        if (st != null && !"calculating".equals(st.type) && !"arrive".equals(st.type)) {
            double d = distToStep(st);
            if (d >= 0 && d <= 180) {
                String m = st.mod == null ? "" : st.mod;
                String t = st.type == null ? "" : st.type;
                if (m.contains("uturn") || m.contains("sharp")) return 20;
                if (m.contains("left") || m.contains("right") || "roundabout".equals(t) || "rotary".equals(t)) return 30;
            }
        }
        if (hill != null && !hill.isEmpty()) {
            java.util.regex.Matcher mt = java.util.regex.Pattern.compile("(\\d+)%").matcher(hill);
            if (mt.find()) {
                try {
                    if (Integer.parseInt(mt.group(1)) >= 6) return 35;
                } catch (NumberFormatException ignored) {}
            }
        }
        if ((pSoc > 0 && pSoc <= 20) || (!Double.isNaN(pArrSoc) && pArrSoc <= 15)) return 40;
        return 0;
    }

    private static float computeRouteCurvature(Step st) {
        Route r = route;
        if (r != null && r.lng != null && r.lng.length >= 3 && r.cum != null) {
            int i0 = Math.max(0, Math.min(rIdx, r.lng.length - 2));
            double startM = r.cum[i0];
            int iNear = i0, iFar = i0;
            while (iNear < r.lng.length - 1 && r.cum[iNear] - startM < 28) iNear++;
            while (iFar < r.lng.length - 1 && r.cum[iFar] - startM < 135) iFar++;
            if (iFar > iNear) {
                double b1 = quickBearing(r.lat[i0], r.lng[i0], r.lat[iNear], r.lng[iNear]);
                double b2 = quickBearing(r.lat[iNear], r.lng[iNear], r.lat[iFar], r.lng[iFar]);
                double diff = b2 - b1;
                while (diff > 180) diff -= 360;
                while (diff < -180) diff += 360;
                return Math.max(-1f, Math.min(1f, (float) (diff / 55.0)));
            }
        }
        if (st != null && distToStep(st) <= 220) {
            String m = st.mod == null ? "" : st.mod;
            if (m.contains("sharp left")) return -0.92f;
            if (m.contains("sharp right")) return 0.92f;
            if (m.contains("slight left")) return -0.35f;
            if (m.contains("slight right")) return 0.35f;
            if (m.contains("left")) return -0.68f;
            if (m.contains("right")) return 0.68f;
        }
        return 0f;
    }

    private static double quickBearing(double la1, double lo1, double la2, double lo2) {
        double p1 = Math.toRadians(la1), p2 = Math.toRadians(la2), dl = Math.toRadians(lo2 - lo1);
        double y = Math.sin(dl) * Math.cos(p2);
        double x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
        return (Math.toDegrees(Math.atan2(y, x)) + 360.0) % 360.0;
    }

    private static void drawTurnArrow(Canvas c, Paint p, Step st, float cx, float cy, float radius, int fillCol, int strokeCol, float strokeW) {
        float[] pts = arrowPts(st);
        float s = radius / 22f;
        Path ap = new Path();
        for (int i = 0; i < pts.length; i += 2) {
            float x = cx + (pts[i] - 22f) * s;
            float y = cy + (pts[i + 1] - 22f) * s;
            if (i == 0) ap.moveTo(x, y); else ap.lineTo(x, y);
        }
        ap.close();
        p.setStyle(Paint.Style.FILL);
        p.setColor(fillCol);
        c.drawPath(ap, p);
        if (strokeW > 0f) {
            p.setStyle(Paint.Style.STROKE);
            p.setColor(strokeCol);
            p.setStrokeWidth(strokeW);
            p.setStrokeJoin(Paint.Join.ROUND);
            c.drawPath(ap, p);
        }
    }

    private static Step nextTurnStep(Step st) {
        if (st == null || "arrive".equals(st.type) || "calculating".equals(st.type)) return null;
        Route r = route;
        if (r == null || stepIdx + 1 >= r.steps.size()) return null;
        Step next = r.steps.get(stepIdx + 1);
        if (next == null || "arrive".equals(next.type) || "calculating".equals(next.type)) return null;
        double gap = nextTurnGapM(st, next);
        return (gap > 0 && gap <= 220) ? next : null;
    }

    private static double nextTurnGapM(Step st, Step next) {
        if (st == null || next == null) return -1;
        if (st.dist > 0) return st.dist;
        Route r = route;
        if (r != null && r.cum != null && st.ri >= 0 && next.ri > st.ri && next.ri < r.cum.length) {
            return r.cum[next.ri] - r.cum[st.ri];
        }
        return -1;
    }

    private static int spotCategoryColor(String cat) {
        if ("mushola".equals(cat)) return 0xFF10B981;
        if ("spklu".equals(cat)) return 0xFFF59E0B;
        if ("bengkel_ev".equals(cat)) return 0xFF38BDF8;
        if ("tambal_ban".equals(cat)) return 0xFFFB923C;
        return 0xFF94A3B8;
    }

    private static void drawNextTurnPill(Canvas c, Paint f, float x, float y, float SC, Step nxt, String distLbl) {
        drawNextTurnPill(c, f, x, y, SC, nxt, distLbl, false);
    }

    private static void drawNextTurnPill(Canvas c, Paint f, float x, float y, float SC, Step nxt, String distLbl, boolean light) {
        float w = 78 * SC, h = 24 * SC;
        int accent = light ? hudLightAccent() : themeAccent();
        RectF pr = new RectF(x, y, x + w, y + h);
        f.setStyle(Paint.Style.FILL);
        f.setColor(light ? 0xFFFFFFFF : 0xFF0E1D2E);
        c.drawRoundRect(pr, 11 * SC, 11 * SC, f);
        f.setStyle(Paint.Style.STROKE);
        f.setColor(accent);
        f.setStrokeWidth(Math.max(1.8f, 2.2f * SC));
        c.drawRoundRect(pr, 11 * SC, 11 * SC, f);

        TextPaint lp = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        lp.setTypeface(Typeface.create("sans-serif-black", Typeface.NORMAL));
        thickLabel(lp, SC, 0.55f);
        lp.setTextSize(Math.max(8.5f, 9.6f * SC));
        lp.setColor(light ? 0xFF0F172A : 0xFFFFFFFF);
        lp.setTextAlign(Paint.Align.LEFT);
        c.drawText("LALU", x + 6.5f * SC, midBase(lp, y + h * 0.5f), lp);

        drawTurnArrow(c, f, nxt, x + 44 * SC, y + h * 0.5f, 7.2f * SC, light ? 0xFF0F172A : 0xFFFFFFFF, accent, 0.8f * SC);

        lp.setColor(light ? hudLightMeta() : themeMeta());
        lp.setTextAlign(Paint.Align.RIGHT);
        c.drawText(distLbl, x + w - 6f * SC, midBase(lp, y + h * 0.5f), lp);
    }

    private static void drawSpotBadgeBox(Canvas c, Paint f, float cx, float y, float SC) {
        drawSpotBadgeBox(c, f, cx, y, SC, false);
    }

    private static void drawSpotBadgeBox(Canvas c, Paint f, float cx, float y, float SC, boolean light) {
        if (nearSpotTag == null || nearSpotTag.isEmpty()) return;
        int col = light ? spotCategoryColorLight(nearSpotCat) : spotCategoryColor(nearSpotCat);
        int bgCol = light ? 0xFFFFFFFF : 0xFF0E1D2E;
        boolean isMushola = "mushola".equals(nearSpotCat);
        TextPaint lp = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        lp.setTypeface(Typeface.create("sans-serif-black", Typeface.NORMAL));
        thickLabel(lp, SC, 0.55f);
        lp.setTextSize(Math.max(9f, 10.2f * SC));
        float tw = lp.measureText(nearSpotTag);
        lp.setTextSize(Math.max(11f, 13.0f * SC));
        float dw = lp.measureText(nearSpotDistTxt);
        float w = Math.min(100 * SC, Math.max(76 * SC, Math.max(tw, dw) + 24 * SC));
        float h = 40 * SC;
        float x = cx - w * 0.5f;
        RectF pr = new RectF(x, y, x + w, y + h);
        f.setStyle(Paint.Style.FILL);
        f.setColor(bgCol);
        c.drawRoundRect(pr, 9 * SC, 9 * SC, f);
        f.setStyle(Paint.Style.STROKE);
        f.setColor(col);
        f.setStrokeWidth(Math.max(2.0f, 2.4f * SC));
        c.drawRoundRect(pr, 9 * SC, 9 * SC, f);

        float icx = x + 11.5f * SC, icy = y + 12.5f * SC;
        if (isMushola) {
            f.setStyle(Paint.Style.FILL);
            f.setColor(col);
            c.drawCircle(icx, icy, 5.4f * SC, f);
            f.setColor(bgCol);
            c.drawCircle(icx + 2.2f * SC, icy - 1.5f * SC, 4.4f * SC, f);
        } else {
            f.setStyle(Paint.Style.FILL);
            f.setColor(col);
            c.drawCircle(icx, icy, 4.8f * SC, f);
        }

        lp.setTextSize(Math.max(9f, 10.2f * SC));
        lp.setColor(light ? 0xFF0F172A : 0xFFFFFFFF);
        lp.setTextAlign(Paint.Align.LEFT);
        String tagTxt = TextUtils.ellipsize(nearSpotTag, lp, w - 22 * SC, TextUtils.TruncateAt.END).toString();
        c.drawText(tagTxt, x + 20 * SC, midBase(lp, y + 12.5f * SC), lp);

        lp.setTextSize(Math.max(11f, 13.0f * SC));
        lp.setColor(col);
        lp.setTextAlign(Paint.Align.CENTER);
        c.drawText(nearSpotDistTxt, cx, midBase(lp, y + 29 * SC), lp);
    }

    private static String[] wrapLinesSimple(TextPaint tp, String text, float maxW, int maxLines) {
        if (text == null || text.trim().isEmpty()) return new String[0];
        String[] words = text.trim().split("\\s+");
        List<String> lines = new ArrayList<>();
        String cur = words[0];
        for (int i = 1; i < words.length; i++) {
            String cand = cur + " " + words[i];
            if (tp.measureText(cand) <= maxW) {
                cur = cand;
            } else {
                lines.add(cur);
                cur = words[i];
                if (lines.size() == maxLines - 1) {
                    StringBuilder rest = new StringBuilder(cur);
                    for (int j = i + 1; j < words.length; j++) rest.append(' ').append(words[j]);
                    lines.add(TextUtils.ellipsize(rest.toString(), tp, maxW, TextUtils.TruncateAt.END).toString());
                    return lines.toArray(new String[0]);
                }
            }
        }
        lines.add(TextUtils.ellipsize(cur, tp, maxW, TextUtils.TruncateAt.END).toString());
        return lines.toArray(new String[0]);
    }

    /** Mode TEKS OLED Simetris ala G Navi (350x225, tanpa download tile): super tebal & tajam untuk MID di siang hari. */
    private static void drawTextMode(Canvas c, int W, int H, float SC, Step st) {
        c.drawColor(0xFF000000);
        boolean[] hu = { pHillUp };
        String nh = hillTextNative(hu);
        String hill = nh != null ? nh : pHill;
        boolean hillUp = nh != null ? hu[0] : pHillUp;
        AlertBadge ab = resolveAlertBadge(hill, hillUp);
        int advSpd = resolveAdvisorySpeed(st, hill);
        double spd = Math.max(0, panelSpeed());
        final int accent = themeAccent();
        final int distCol = themeDist();
        final int txtCol = themeText();
        final int metaCol = themeMeta();
        final int topMetaCol = themeTopMeta();
        final float k = textScaleFactor();

        Paint f = new Paint(Paint.ANTI_ALIAS_FLAG);
        f.setStyle(Paint.Style.FILL);
        f.setColor(ab != null ? ab.color : accent);
        c.drawRect(0, 0, W, Math.max(4f, 5f * SC), f);

        TextPaint tp = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        tp.setTypeface(Typeface.create("sans-serif-black", Typeface.NORMAL));
        thick(tp, SC);

        if (st != null) {
            String[] eta = etaSummaryParts(remainingMeters());

            // 1. Baris meta atas simetris (jarak · jam tiba)
            tp.setTextAlign(Paint.Align.CENTER);
            if (eta != null) {
                String topMeta = eta[1] + " · " + eta[2];
                tp.setColor(topMetaCol);
                tp.setTextSize(Math.max(13f, 15 * SC));
                c.drawText(topMeta, W * 0.5f, midBase(tp, 20 * SC), tp);
            }

            // 2. Panah belok besar putih di tengah dengan outline tegas
            drawTurnArrow(c, f, st, W * 0.5f, 66 * SC, 33 * SC,
                    st.type.equals("arrive") ? 0xFFFFD740 : 0xFFFFFFFF, accent, 2.0f * SC);

            // 3. Jarak sangat tebal tepat di bawah panah (selalu putih agar jelas di siang hari)
            double d = distToStep(st);
            boolean unknownDist = "calculating".equals(st.type) && jsNavDist < 0 && Double.isNaN(jsDestLat);
            String distStr = unknownDist ? "--" : (d >= 1000 ? String.format(Locale.US, "%.1f km", d / 1000.0) : Math.round(d) + " m");
            tp.setColor(0xFFFFFFFF);
            fitText(tp, distStr, 165 * SC, Math.min(40f, 34f * k) * SC, 23 * SC);
            c.drawText(distStr, W * 0.5f, midBase(tp, 114 * SC), tp);

            // 4. Kiri: Rambu lingkar merah saran kecepatan + badge biru kecepatan aktual bertumpuk
            if (advSpd > 0) {
                float sx = 47 * SC, sy = 74 * SC, sr = 23 * SC;
                f.setStyle(Paint.Style.FILL); f.setColor(0xFFFFFFFF);
                c.drawCircle(sx, sy, sr, f);
                f.setStyle(Paint.Style.STROKE); f.setColor(0xFFFF2E2E); f.setStrokeWidth(Math.max(4.5f, 5.4f * SC));
                c.drawCircle(sx, sy, sr - 2.4f * SC, f);
                tp.setTextAlign(Paint.Align.CENTER);
                tp.setColor(0xFF0A0A0A);
                tp.setTextSize(19f * SC);
                c.drawText(String.valueOf(advSpd), sx, midBase(tp, sy), tp);

                float bx = 77 * SC, by = 52 * SC, br = 16.5f * SC;
                f.setStyle(Paint.Style.FILL); f.setColor(0xFF1565C0);
                c.drawCircle(bx, by, br, f);
                f.setStyle(Paint.Style.STROKE); f.setColor(0xFFFFFFFF); f.setStrokeWidth(Math.max(2.0f, 2.4f * SC));
                c.drawCircle(bx, by, br, f);
                tp.setColor(0xFFFFFFFF);
                tp.setTextSize(13.5f * SC);
                c.drawText(String.valueOf(Math.round(spd)), bx, midBase(tp, by), tp);
            } else {
                float bx = 52 * SC, by = 71 * SC, br = 25 * SC;
                f.setStyle(Paint.Style.FILL); f.setColor(0xFF1565C0);
                c.drawCircle(bx, by, br, f);
                f.setStyle(Paint.Style.STROKE); f.setColor(0xFFFFFFFF); f.setStrokeWidth(Math.max(2.2f, 2.6f * SC));
                c.drawCircle(bx, by, br, f);
                tp.setTextAlign(Paint.Align.CENTER);
                tp.setColor(0xFFFFFFFF);
                tp.setTextSize(21.5f * SC);
                c.drawText(String.valueOf(Math.round(spd)), bx, midBase(tp, by - 3 * SC), tp);
                tp.setColor(0xFFFFFFFF);
                tp.setTextSize(9.5f * SC);
                c.drawText("km/h", bx, midBase(tp, by + 12.5f * SC), tp);
            }

            // 5. Indikator LALU (belokan berikutnya < 220 m)
            Step nxt = nextTurnStep(st);
            if (nxt != null) {
                double nd = nextTurnGapM(st, nxt);
                String nLbl = nd >= 1000 ? String.format(Locale.US, "%.1fk", nd / 1000.0) : Math.round(nd) + "m";
                drawNextTurnPill(c, f, 12 * SC, 104 * SC, 0.96f * SC, nxt, nLbl);
            }

            // 6. Kanan: Alert nyata (bulan sabit untuk sholat) &/atau badge spot komunitas terdekat
            boolean hasSpot = nearSpotTag != null && !nearSpotTag.isEmpty();
            if (ab != null) {
                float ax = W - 52 * SC, ay = hasSpot ? 52 * SC : 68 * SC, ar = 18.5f * SC;
                f.setStyle(Paint.Style.FILL); f.setColor(0xFF0E1D2E);
                c.drawCircle(ax, ay, ar, f);
                f.setStyle(Paint.Style.STROKE); f.setColor(ab.color); f.setStrokeWidth(Math.max(3.0f, 3.8f * SC));
                c.drawCircle(ax, ay, ar, f);
                if ("prayer".equals(ab.kind)) {
                    f.setStyle(Paint.Style.FILL);
                    f.setColor(ab.color);
                    c.drawCircle(ax - 1 * SC, ay, 9 * SC, f);
                    f.setColor(0xFF0E1D2E);
                    c.drawCircle(ax + 3.4f * SC, ay - 2.2f * SC, 7.5f * SC, f);
                } else {
                    tp.setTextAlign(Paint.Align.CENTER);
                    tp.setColor(ab.color);
                    tp.setTextSize(17 * SC);
                    String glyph = "rain".equals(ab.kind) ? "!" : ("hill".equals(ab.kind) ? (hillUp ? "▲" : "▼") : ("spklu".equals(ab.kind) ? "⚡" : "!"));
                    c.drawText(glyph, ax, midBase(tp, ay), tp);
                }
                TextPaint lp = new TextPaint(Paint.ANTI_ALIAS_FLAG);
                lp.setTypeface(Typeface.create("sans-serif-black", Typeface.NORMAL));
                thickLabel(lp, SC, 0.55f);
                lp.setTextSize(Math.max(9.2f, 10.5f * SC));
                String lbl = TextUtils.ellipsize(ab.label, lp, 90 * SC, TextUtils.TruncateAt.END).toString();
                lp.setColor(ab.color); lp.setTextAlign(Paint.Align.CENTER);
                c.drawText(lbl, ax, midBase(lp, ay + ar + 10 * SC), lp);

                if (hasSpot) {
                    drawSpotBadgeBox(c, f, W - 52 * SC, 92 * SC, 0.94f * SC);
                }
            } else if (hasSpot) {
                drawSpotBadgeBox(c, f, W - 52 * SC, 54 * SC, 1.0f * SC);
            }

            // 7. Baris instruksi terang (maks 2 baris, tengah, tebal)
            String act = action(st);
            act = act.substring(0, 1).toUpperCase(Locale.US) + act.substring(1);
            String road = roadNameForNav(st);
            String instr = (!road.isEmpty() && !act.toLowerCase(Locale.US).contains(road.toLowerCase(Locale.US)))
                    ? (act + " ke " + road) : act;
            tp.setTextAlign(Paint.Align.CENTER);
            tp.setColor(txtCol);
            tp.setTextSize(Math.min(22f, 18.5f * k) * SC);
            String[] lines = wrapLinesSimple(tp, instr, W - 26 * SC, 2);
            if (lines.length == 1) {
                c.drawText(lines[0], W * 0.5f, midBase(tp, 158 * SC), tp);
            } else if (lines.length >= 2) {
                c.drawText(lines[0], W * 0.5f, midBase(tp, 148 * SC), tp);
                c.drawText(lines[1], W * 0.5f, midBase(tp, 171 * SC), tp);
            }

            // 8. Garis pemisah & footer ETA bawah simetris tebal
            f.setStyle(Paint.Style.FILL); f.setColor(0xFF334E68);
            c.drawRect(20 * SC, 189 * SC, W - 20 * SC, 189 * SC + Math.max(1.8f, 2f * SC), f);
            tp.setColor(metaCol);
            tp.setTextSize(Math.max(13.5f, 15.5f * SC));
            if (eta != null) {
                c.drawText(eta[0] + " · Tiba " + eta[2], W * 0.5f, midBase(tp, 207 * SC), tp);
            } else {
                c.drawText("MENGHITUNG RUTE...", W * 0.5f, midBase(tp, 207 * SC), tp);
            }
        } else {
            // Free ride OLED simetris
            float h360 = ((hdg % 360f) + 360f) % 360f;
            String card = CARD8[((int) Math.floor((h360 + 22.5f) / 45f)) % 8];
            tp.setTextAlign(Paint.Align.CENTER);
            tp.setColor(topMetaCol);
            tp.setTextSize(Math.max(13f, 15 * SC));
            c.drawText("JELAJAH EV · " + String.format(Locale.US, "%03d°", Math.round(h360)), W * 0.5f, midBase(tp, 20 * SC), tp);

            tp.setColor(distCol);
            fitText(tp, card, 160 * SC, Math.min(48f, 40f * k) * SC, 25 * SC);
            c.drawText(card, W * 0.5f, midBase(tp, 76 * SC), tp);

            float bx = 54 * SC, by = 75 * SC, br = 26 * SC;
            f.setStyle(Paint.Style.FILL); f.setColor(0xFF1565C0);
            c.drawCircle(bx, by, br, f);
            f.setStyle(Paint.Style.STROKE); f.setColor(0xFFFFFFFF); f.setStrokeWidth(Math.max(2.2f, 2.6f * SC));
            c.drawCircle(bx, by, br, f);
            tp.setColor(0xFFFFFFFF);
            tp.setTextSize(22 * SC);
            c.drawText(String.valueOf(Math.round(spd)), bx, midBase(tp, by - 3 * SC), tp);
            tp.setColor(0xFFFFFFFF);
            tp.setTextSize(9.5f * SC);
            c.drawText("km/h", bx, midBase(tp, by + 13 * SC), tp);

            if (nearSpotTag != null && !nearSpotTag.isEmpty()) {
                drawSpotBadgeBox(c, f, W - 54 * SC, 55 * SC, 1.0f * SC);
            } else if (ab != null) {
                float ax = W - 52 * SC, ay = 75 * SC, ar = 20 * SC;
                f.setStyle(Paint.Style.FILL); f.setColor(0xFF0E1D2E);
                c.drawCircle(ax, ay, ar, f);
                f.setStyle(Paint.Style.STROKE); f.setColor(ab.color); f.setStrokeWidth(Math.max(3.0f, 3.8f * SC));
                c.drawCircle(ax, ay, ar, f);
                if ("prayer".equals(ab.kind)) {
                    f.setStyle(Paint.Style.FILL);
                    f.setColor(ab.color);
                    c.drawCircle(ax - 1 * SC, ay, 9 * SC, f);
                    f.setColor(0xFF0E1D2E);
                    c.drawCircle(ax + 3.4f * SC, ay - 2.2f * SC, 7.5f * SC, f);
                } else {
                    tp.setColor(ab.color); tp.setTextSize(17 * SC);
                    c.drawText("!", ax, midBase(tp, ay), tp);
                }
            }

            String road = (pRoad != null && !pRoad.isEmpty()) ? pRoad : "Mode Jelajah EV";
            tp.setColor(txtCol);
            tp.setTextSize(Math.min(21f, 18 * k) * SC);
            String[] lines = wrapLinesSimple(tp, road, W - 28 * SC, 2);
            if (lines.length == 1) {
                c.drawText(lines[0], W * 0.5f, midBase(tp, 146 * SC), tp);
            } else if (lines.length >= 2) {
                c.drawText(lines[0], W * 0.5f, midBase(tp, 138 * SC), tp);
                c.drawText(lines[1], W * 0.5f, midBase(tp, 160 * SC), tp);
            }

            if (ab != null && nearSpotTag != null && !nearSpotTag.isEmpty()) {
                TextPaint lp = new TextPaint(Paint.ANTI_ALIAS_FLAG);
                lp.setTypeface(Typeface.create("sans-serif-black", Typeface.NORMAL));
                thickLabel(lp, SC, 0.55f);
                lp.setTextSize(Math.max(10.5f, 12f * SC));
                lp.setColor(ab.color); lp.setTextAlign(Paint.Align.CENTER);
                c.drawText(TextUtils.ellipsize(ab.label, lp, W - 36 * SC, TextUtils.TruncateAt.END).toString(),
                        W * 0.5f, midBase(lp, 178 * SC), lp);
            }

            f.setStyle(Paint.Style.FILL); f.setColor(0xFF334E68);
            c.drawRect(20 * SC, 189 * SC, W - 20 * SC, 189 * SC + Math.max(1.8f, 2f * SC), f);
            double altV = altNow();
            String foot = Double.isNaN(altV) ? "" : ("Elev " + Math.round(altV) + " m");
            if (pEff >= 0) foot += (foot.isEmpty() ? "" : " · ") + Math.round(pEff) + " Wh/km";
            if (foot.isEmpty()) foot = "MODE JELAJAH EV";
            tp.setColor(metaCol);
            tp.setTextSize(Math.max(13.5f, 15.5f * SC));
            c.drawText(foot, W * 0.5f, midBase(tp, 207 * SC), tp);
        }
    }

    /** Mode HUD 3D Terang (350x225, latar putih bersih & teks hitam tajam untuk layar TFT MID siang hari): Rambu, Minimal, dan Touring EV. */
    private static void drawHudMode(Canvas c, int W, int H, float SC, Step st) {
        c.drawColor(0xFFF1F5F9);
        final boolean minimal = "minimal".equals(hudStyle);
        final boolean touring = "touring".equals(hudStyle);
        boolean[] hu = { pHillUp };
        String nh = hillTextNative(hu);
        String hill = nh != null ? nh : pHill;
        boolean hillUp = nh != null ? hu[0] : pHillUp;
        AlertBadge ab = resolveAlertBadge(hill, hillUp);
        int advSpd = resolveAdvisorySpeed(st, hill);
        float curve = computeRouteCurvature(st);
        double spd = Math.max(0, panelSpeed());

        final int accent = hudLightAccent();
        final int inkCol = 0xFF0F172A;
        final int subInkCol = 0xFF334155;
        final int metaCol = hudLightMeta();
        final int warnCol = hudLightWarn();
        final float k = textScaleFactor();

        Paint f = new Paint(Paint.ANTI_ALIAS_FLAG);
        f.setStyle(Paint.Style.FILL);
        f.setColor(ab != null ? ab.color : accent);
        c.drawRect(0, 0, W, Math.max(4f, 4.5f * SC), f);

        TextPaint tp = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        tp.setTypeface(Typeface.create("sans-serif-black", Typeface.NORMAL));
        thick(tp, SC);

        // 1. Arc indikator pinggir kiri (kecepatan) & kanan (SOC) — hanya di Rambu/Minimal agar tidak tabrakan dengan panel Touring EV
        if (!touring) {
            f.setStyle(Paint.Style.STROKE);
            f.setStrokeCap(Paint.Cap.ROUND);
            f.setStrokeWidth(Math.max(4.4f, 5.4f * SC));
            RectF leftArc = new RectF(6 * SC, 28 * SC, 86 * SC, H - 22 * SC);
            f.setColor(0xFFCBD5E1);
            c.drawArc(leftArc, 140f, 82f, false, f);
            float spdFrac = Math.max(0.04f, Math.min(1f, (float) (spd / 80.0)));
            f.setColor(spd >= 60 ? 0xFFDC2626 : (spd >= 45 ? warnCol : metaCol));
            c.drawArc(leftArc, 222f - spdFrac * 82f, spdFrac * 82f, false, f);

            RectF rightArc = new RectF(W - 86 * SC, 28 * SC, W - 6 * SC, H - 22 * SC);
            f.setColor(0xFFCBD5E1);
            c.drawArc(rightArc, 318f, 82f, false, f);
            if (pSoc >= 0) {
                float socFrac = Math.max(0.04f, Math.min(1f, (float) (pSoc / 100.0)));
                f.setColor(pSoc <= 15 ? 0xFFDC2626 : (pSoc <= 30 ? 0xFFEA580C : accent));
                c.drawArc(rightArc, 40f - socFrac * 82f, socFrac * 82f, false, f);
            }
        }

        // 2. Jalur 3D terang ber-kontras tinggi
        float bL = W * 0.5f - (touring ? 56 : 66) * SC, bR = W * 0.5f + (touring ? 56 : 66) * SC, bY = H - 28 * SC;
        float tCX = W * 0.5f + curve * (touring ? 34 : 46) * SC;
        float tL = tCX - 16 * SC, tR = tCX + 16 * SC, tY = 74 * SC;
        float cLX = W * 0.5f - (touring ? 26 : 30) * SC + curve * 12 * SC;
        float cRX = W * 0.5f + (touring ? 26 : 30) * SC + curve * 12 * SC;
        float cY = 128 * SC;

        Path roadFill = new Path();
        roadFill.moveTo(bL, bY);
        roadFill.quadTo(cLX, cY, tL, tY);
        roadFill.lineTo(tR, tY);
        roadFill.quadTo(cRX, cY, bR, bY);
        roadFill.close();
        f.setStyle(Paint.Style.FILL);
        f.setColor(hudLightRoadFill());
        c.drawPath(roadFill, f);

        if (!minimal && !touring) {
            f.setStyle(Paint.Style.STROKE);
            f.setColor((accent & 0x00FFFFFF) | 0x44000000);
            f.setStrokeWidth(Math.max(1.6f, 2.0f * SC));
            for (int lane : new int[] { -1, 1 }) {
                Path lp = new Path();
                lp.moveTo(W * 0.5f + lane * 28 * SC, bY);
                lp.quadTo(W * 0.5f + lane * 13 * SC + curve * 12 * SC, cY, tCX + lane * 7f * SC, tY);
                c.drawPath(lp, f);
            }
        }

        Path railL = new Path(); railL.moveTo(bL, bY); railL.quadTo(cLX, cY, tL, tY);
        Path railR = new Path(); railR.moveTo(bR, bY); railR.quadTo(cRX, cY, tR, tY);
        f.setStyle(Paint.Style.STROKE);
        f.setStrokeCap(Paint.Cap.ROUND);
        f.setColor(accent); f.setStrokeWidth(Math.max(4.4f, (touring ? 4.8f : 5.4f) * SC));
        c.drawPath(railL, f); c.drawPath(railR, f);

        // 3. Chevron penunjuk arah maju — gelap & tegas di atas jalur terang
        float phase = (jsNavActive || spd > 3) ? ((sentCount % 3) * 0.11f) : 0f;
        f.setStyle(Paint.Style.STROKE);
        f.setStrokeJoin(Paint.Join.ROUND);
        f.setStrokeCap(Paint.Cap.ROUND);
        for (int idx = 0; idx < 3; idx++) {
            float t = Math.min(0.92f, 0.28f + idx * 0.25f + phase * 0.5f);
            float omt = 1f - t;
            float cx = omt * omt * (W * 0.5f) + 2 * omt * t * (W * 0.5f + curve * 14 * SC) + t * t * tCX;
            float cy = omt * omt * bY + 2 * omt * t * cY + t * t * tY;
            float cw = (21f - 10f * t) * SC;
            float ch = (10f - 4.5f * t) * SC;
            f.setColor(idx == 0 ? inkCol : accent);
            f.setStrokeWidth(Math.max(3.0f, (4.4f - 1.2f * t) * SC));
            Path chv = new Path();
            chv.moveTo(cx - cw, cy + ch * 0.45f);
            chv.lineTo(cx, cy - ch * 0.55f);
            chv.lineTo(cx + cw, cy + ch * 0.45f);
            c.drawPath(chv, f);
        }

        // 4. Ikon motor 3D GESITS + pengendara di tengah jalur
        drawHudScooter(c, f, W * 0.5f, 166 * SC, SC, true);

        // 5. Header atas: panah hitam tegas + jarak hitam tebal + nama jalan + pill LALU terang
        if (st != null) {
            double d = distToStep(st);
            boolean unknownDist = "calculating".equals(st.type) && jsNavDist < 0 && Double.isNaN(jsDestLat);
            String distStr = unknownDist ? "--" : (d >= 1000 ? String.format(Locale.US, "%.1f km", d / 1000.0) : Math.round(d) + " m");
            tp.setTextAlign(Paint.Align.LEFT);
            tp.setColor(inkCol);
            tp.setTextSize(Math.min(34f, Math.max(24f, 29f * k)) * SC);
            float dw = tp.measureText(distStr);
            float arrowW = 34 * SC, gap = 8 * SC;
            Step nxt = nextTurnStep(st);
            float startX = nxt != null ? Math.max(18 * SC, (W - 84 * SC - (arrowW + gap + dw)) / 2f) : (W - (arrowW + gap + dw)) / 2f;
            drawTurnArrow(c, f, st, startX + arrowW / 2f, 26 * SC, 16.5f * SC,
                    st.type.equals("arrive") ? 0xFFD97706 : inkCol, accent, 1.2f * SC);
            c.drawText(distStr, startX + arrowW + gap, midBase(tp, 27 * SC), tp);

            if (nxt != null) {
                double nd = nextTurnGapM(st, nxt);
                String nLbl = nd >= 1000 ? String.format(Locale.US, "%.1fk", nd / 1000.0) : Math.round(nd) + "m";
                drawNextTurnPill(c, f, W - 84 * SC, 12 * SC, 0.96f * SC, nxt, nLbl, true);
            }

            String road = roadNameForNav(st);
            if (!road.isEmpty()) {
                tp.setTextAlign(Paint.Align.CENTER);
                tp.setColor(subInkCol);
                tp.setTextSize(Math.max(14f, 15.6f * SC));
                c.drawText(TextUtils.ellipsize(road, tp, W - 40 * SC, TextUtils.TruncateAt.END).toString(),
                        W * 0.5f, midBase(tp, 55 * SC), tp);
            }
        } else {
            float h360 = ((hdg % 360f) + 360f) % 360f;
            String card = CARD8[((int) Math.floor((h360 + 22.5f) / 45f)) % 8];
            tp.setTextAlign(Paint.Align.CENTER);
            tp.setColor(inkCol);
            fitText(tp, card + " · " + Math.round(h360) + "°", W - 50 * SC, 27 * SC, 18 * SC);
            c.drawText(card + " · " + Math.round(h360) + "°", W * 0.5f, midBase(tp, 27 * SC), tp);
            String road = (pRoad != null && !pRoad.isEmpty()) ? pRoad : "Mode Jelajah EV";
            tp.setColor(subInkCol);
            tp.setTextSize(Math.max(14f, 15.6f * SC));
            c.drawText(TextUtils.ellipsize(road, tp, W - 40 * SC, TextUtils.TruncateAt.END).toString(),
                    W * 0.5f, midBase(tp, 55 * SC), tp);
        }

        // 6. Konten samping berdasarkan gaya HUD (panel terang bersih & hemat JPEG)
        boolean hasSpot = nearSpotTag != null && !nearSpotTag.isEmpty();
        if (touring) {
            String effStr = pEff >= 0 ? Math.round(pEff) + " Wh/km" : "-- Wh";
            String tmpStr = "";
            if (!Double.isNaN(pTmot) && pTmot > 0) tmpStr += Math.round(pTmot) + "°";
            if (!Double.isNaN(pTinv) && pTinv > 0) tmpStr += (tmpStr.isEmpty() ? "--" : "/") + Math.round(pTinv) + "°";
            if (tmpStr.isEmpty()) tmpStr = "--/--";
            String socStr = !Double.isNaN(pArrSoc) ? (Math.max(0, Math.round(pArrSoc)) + "%") : (pSoc >= 0 ? (Math.round(pSoc) + "%") : "--%");
            String socLbl = !Double.isNaN(pArrSoc) ? "TIBA SOC" : "SOC";

            String[] cKeys = { "EFF", "MOT/INV", socLbl };
            String[] cVals = { effStr, tmpStr, socStr };
            int[] cCols = { accent, warnCol, metaCol };

            // Panel telemetri kiri tunggal (putih solid + aksen kiri tegas)
            RectF lPanel = new RectF(8 * SC, 72 * SC, 108 * SC, 184 * SC);
            f.setStyle(Paint.Style.FILL);
            f.setColor(0xFFFFFFFF);
            c.drawRoundRect(lPanel, 7 * SC, 7 * SC, f);
            f.setStyle(Paint.Style.STROKE); f.setColor(0xFFCBD5E1); f.setStrokeWidth(Math.max(1.2f, 1.4f * SC));
            c.drawRoundRect(lPanel, 7 * SC, 7 * SC, f);
            f.setStyle(Paint.Style.FILL);
            f.setColor(accent);
            c.drawRect(8 * SC, 79 * SC, 12 * SC, 177 * SC, f);

            TextPaint cp = new TextPaint(Paint.ANTI_ALIAS_FLAG);
            cp.setTypeface(Typeface.create("sans-serif-black", Typeface.NORMAL));
            cp.setStyle(Paint.Style.FILL);
            for (int i = 0; i < 3; i++) {
                float cy = (74 + i * 36.5f) * SC;
                if (i > 0) {
                    f.setStyle(Paint.Style.FILL);
                    f.setColor(0xFFE2E8F0);
                    c.drawRect(17 * SC, cy - 1 * SC, 101 * SC, cy + 0.5f * SC, f);
                }
                cp.setTextAlign(Paint.Align.LEFT);
                cp.setColor(0xFF475569); cp.setTextSize(Math.max(8.5f, 9.4f * SC));
                c.drawText(cKeys[i], 18 * SC, midBase(cp, cy + 9.5f * SC), cp);
                cp.setColor(cCols[i]); cp.setTextSize(Math.max(12.5f, 14.2f * SC));
                c.drawText(TextUtils.ellipsize(cVals[i], cp, 83 * SC, TextUtils.TruncateAt.END).toString(),
                        18 * SC, midBase(cp, cy + 23.5f * SC), cp);
            }

            // Pill kecepatan biru solid di kiri bawah
            RectF spPill = new RectF(8 * SC, 189 * SC, 92 * SC, 212 * SC);
            f.setStyle(Paint.Style.FILL); f.setColor(0xFF1D4ED8);
            c.drawRoundRect(spPill, 11 * SC, 11 * SC, f);
            cp.setTextAlign(Paint.Align.CENTER);
            cp.setColor(0xFFFFFFFF); cp.setTextSize(Math.max(11.5f, 13.0f * SC));
            c.drawText(Math.round(spd) + " km/h", spPill.centerX(), midBase(cp, spPill.centerY()), cp);

            // Panel kanan tunggal: grafik elevasi garis tipis (tanpa isian) + badge spot/alert
            RectF rPanel = new RectF(W - 108 * SC, 72 * SC, W - 8 * SC, (hasSpot || ab != null) ? 196 * SC : 154 * SC);
            f.setStyle(Paint.Style.FILL);
            f.setColor(0xFFFFFFFF);
            c.drawRoundRect(rPanel, 7 * SC, 7 * SC, f);
            f.setStyle(Paint.Style.STROKE); f.setColor(0xFFCBD5E1); f.setStrokeWidth(Math.max(1.2f, 1.4f * SC));
            c.drawRoundRect(rPanel, 7 * SC, 7 * SC, f);
            f.setStyle(Paint.Style.FILL);
            f.setColor(accent);
            c.drawRect(W - 12 * SC, 79 * SC, W - 8 * SC, (hasSpot || ab != null) ? 189 * SC : 147 * SC, f);

            cp.setTextAlign(Paint.Align.LEFT);
            cp.setColor(inkCol); cp.setTextSize(Math.max(9.0f, 10.2f * SC));
            String gTitle = (hill != null && !hill.isEmpty()) ? hill : (Double.isNaN(altNow()) ? "ELEVASI" : ("ELEV " + Math.round(altNow()) + "m"));
            c.drawText(TextUtils.ellipsize(gTitle, cp, 82 * SC, TextUtils.TruncateAt.END).toString(),
                    rPanel.left + 8 * SC, midBase(cp, rPanel.top + 12.5f * SC), cp);
            double[] pr = elevValid() ? profileAhead(12, 150) : pProf;
            if (pr != null && pr.length >= 2) {
                drawProfile(c, f, pr, Math.max(50, pProfStep), rPanel.left + 8 * SC, rPanel.top + 25 * SC, rPanel.right - 10 * SC, 145 * SC, SC, true);
            } else {
                cp.setTextAlign(Paint.Align.CENTER);
                cp.setColor(accent); cp.setTextSize(Math.max(11f, 13f * SC));
                c.drawText(ab != null ? ab.label : "DATAR", rPanel.centerX() - 2 * SC, midBase(cp, 118 * SC), cp);
            }

            if (hasSpot || ab != null) {
                f.setStyle(Paint.Style.FILL);
                f.setColor(0xFFE2E8F0);
                c.drawRect(rPanel.left + 8 * SC, 153 * SC, rPanel.right - 10 * SC, 154.5f * SC, f);
                if (hasSpot) {
                    int sCol = spotCategoryColorLight(nearSpotCat);
                    cp.setTextAlign(Paint.Align.LEFT);
                    cp.setColor(inkCol); cp.setTextSize(Math.max(8.8f, 9.8f * SC));
                    c.drawText(TextUtils.ellipsize(nearSpotTag, cp, 82 * SC, TextUtils.TruncateAt.END).toString(),
                            rPanel.left + 8 * SC, midBase(cp, 165 * SC), cp);
                    cp.setColor(sCol); cp.setTextSize(Math.max(11.5f, 13.0f * SC));
                    c.drawText(nearSpotDistTxt, rPanel.left + 8 * SC, midBase(cp, 181.5f * SC), cp);
                } else {
                    cp.setTextAlign(Paint.Align.CENTER);
                    cp.setColor(ab.color); cp.setTextSize(Math.max(10f, 11.4f * SC));
                    c.drawText(TextUtils.ellipsize(ab.label, cp, 82 * SC, TextUtils.TruncateAt.END).toString(),
                            rPanel.centerX() - 2 * SC, midBase(cp, 174 * SC), cp);
                }
            }
        } else if (!minimal) {
            // Gaya Rambu (terang & sangat kontras)
            float bx = 54 * SC, by = 152 * SC, br = 26 * SC;
            f.setStyle(Paint.Style.FILL); f.setColor(0xFF1D4ED8);
            c.drawCircle(bx, by, br, f);
            f.setStyle(Paint.Style.STROKE); f.setColor(0xFFFFFFFF); f.setStrokeWidth(Math.max(2.2f, 2.6f * SC));
            c.drawCircle(bx, by, br, f);
            tp.setTextAlign(Paint.Align.CENTER);
            tp.setColor(0xFFFFFFFF);
            tp.setTextSize(22 * SC);
            c.drawText(String.valueOf(Math.round(spd)), bx, midBase(tp, by - 3 * SC), tp);
            tp.setColor(0xFFFFFFFF);
            tp.setTextSize(9.5f * SC);
            c.drawText("km/h", bx, midBase(tp, by + 13 * SC), tp);

            if (advSpd > 0) {
                float sx = 46 * SC, sy = 96 * SC, sr = 22 * SC;
                f.setStyle(Paint.Style.FILL); f.setColor(0xFFFFFFFF);
                c.drawCircle(sx, sy, sr, f);
                f.setStyle(Paint.Style.STROKE); f.setColor(0xFFDC2626); f.setStrokeWidth(Math.max(4.4f, 5.2f * SC));
                c.drawCircle(sx, sy, sr - 2.3f * SC, f);
                tp.setTextAlign(Paint.Align.CENTER);
                tp.setColor(inkCol);
                tp.setTextSize(19f * SC);
                c.drawText(String.valueOf(advSpd), sx, midBase(tp, sy), tp);
            }

            if (ab != null) {
                float ax = W - 54 * SC, ay = hasSpot ? 92 * SC : 112 * SC, ar = 19 * SC;
                f.setStyle(Paint.Style.FILL); f.setColor(0xFFFFFFFF);
                c.drawCircle(ax, ay, ar, f);
                f.setStyle(Paint.Style.STROKE); f.setColor(ab.color); f.setStrokeWidth(Math.max(3.2f, 3.8f * SC));
                c.drawCircle(ax, ay, ar, f);
                if ("prayer".equals(ab.kind)) {
                    f.setStyle(Paint.Style.FILL);
                    f.setColor(ab.color);
                    c.drawCircle(ax - 1 * SC, ay, 9.2f * SC, f);
                    f.setColor(0xFFFFFFFF);
                    c.drawCircle(ax + 3.4f * SC, ay - 2.2f * SC, 7.6f * SC, f);
                } else {
                    tp.setTextAlign(Paint.Align.CENTER);
                    tp.setColor(ab.color);
                    tp.setTextSize(17.5f * SC);
                    String glyph = "rain".equals(ab.kind) ? "!" : ("hill".equals(ab.kind) ? (hillUp ? "▲" : "▼") : ("spklu".equals(ab.kind) ? "⚡" : "!"));
                    c.drawText(glyph, ax, midBase(tp, ay), tp);
                }
                TextPaint lp = new TextPaint(Paint.ANTI_ALIAS_FLAG);
                lp.setTypeface(Typeface.create("sans-serif-black", Typeface.NORMAL));
                thickLabel(lp, SC, 0.55f);
                lp.setTextSize(Math.max(9.5f, 10.6f * SC));
                String shortLbl = TextUtils.ellipsize(ab.label, lp, 90 * SC, TextUtils.TruncateAt.END).toString();
                float pw = Math.min(96 * SC, lp.measureText(shortLbl) + 14 * SC);
                RectF pr = new RectF(ax - pw / 2f, ay + ar + 5 * SC, ax + pw / 2f, ay + ar + 23 * SC);
                f.setStyle(Paint.Style.FILL); f.setColor(0xFFFFFFFF);
                c.drawRoundRect(pr, 9 * SC, 9 * SC, f);
                f.setStyle(Paint.Style.STROKE); f.setColor(ab.color); f.setStrokeWidth(Math.max(1.8f, 2.2f * SC));
                c.drawRoundRect(pr, 9 * SC, 9 * SC, f);
                lp.setColor(inkCol); lp.setTextAlign(Paint.Align.CENTER);
                c.drawText(shortLbl, pr.centerX(), midBase(lp, pr.centerY()), lp);
                if (hasSpot) {
                    drawSpotBadgeBox(c, f, W - 54 * SC, 140 * SC, 0.94f * SC, true);
                }
            } else {
                if (hasSpot) {
                    drawSpotBadgeBox(c, f, W - 54 * SC, 84 * SC, 0.98f * SC, true);
                }
                if (st != null && !Double.isNaN(pArrSoc)) {
                    String txt = "TIBA " + Math.max(0, Math.round(pArrSoc)) + "%";
                    int scCol = pArrSoc < 10 ? 0xFFDC2626 : (pArrSoc < 20 ? 0xFFEA580C : accent);
                    TextPaint lp = new TextPaint(Paint.ANTI_ALIAS_FLAG);
                    lp.setTypeface(Typeface.create("sans-serif-black", Typeface.NORMAL));
                    thickLabel(lp, SC, 0.65f);
                    lp.setTextSize(Math.max(10.5f, 12.0f * SC));
                    float pw = lp.measureText(txt) + 16 * SC;
                    RectF pr = new RectF(W - 12 * SC - pw, 134 * SC, W - 12 * SC, 159 * SC);
                    f.setStyle(Paint.Style.FILL); f.setColor(0xFFFFFFFF);
                    c.drawRoundRect(pr, 10 * SC, 10 * SC, f);
                    f.setStyle(Paint.Style.STROKE); f.setColor(scCol); f.setStrokeWidth(Math.max(1.8f, 2.2f * SC));
                    c.drawRoundRect(pr, 10 * SC, 10 * SC, f);
                    lp.setColor(scCol); lp.setTextAlign(Paint.Align.CENTER);
                    c.drawText(txt, pr.centerX(), midBase(lp, pr.centerY()), lp);
                }
            }
        }

        // 7. Footer bawah tebal & hitam tajam
        tp.setTextAlign(Paint.Align.CENTER);
        if (st != null) {
            String[] eta = etaSummaryParts(remainingMeters());
            if (eta != null) {
                String foot = eta[0] + " · " + eta[1] + " · " + eta[2];
                tp.setColor(inkCol);
                tp.setTextSize(Math.max(13f, 14.5f * SC));
                c.drawText(foot, W * 0.5f, midBase(tp, H - 12 * SC), tp);
            }
        } else {
            double altV = altNow();
            String foot = "";
            if (!Double.isNaN(altV)) foot = Math.round(altV) + " m";
            if (pEff >= 0) foot += (foot.isEmpty() ? "" : " · ") + Math.round(pEff) + " Wh/km";
            if (pSoc >= 0) foot += (foot.isEmpty() ? "" : " · ") + "SOC " + Math.round(pSoc) + "%";
            if (foot.isEmpty()) foot = Math.round(spd) + " km/h · HUD";
            tp.setColor(inkCol);
            tp.setTextSize(Math.max(12.5f, 14.2f * SC));
            c.drawText(foot, W * 0.5f, midBase(tp, H - 12 * SC), tp);
        }
    }

    /** Marker Motor 3D GESITS + Pengendara (sama persis dengan peta aplikasi) untuk tengah jalur HUD. */
    private static void drawHudScooter(Canvas c, Paint f, float cx, float cy, float SC, boolean light) {
        // Halo ground oval biru tegas agar motor menonjol di layar MID siang hari
        f.setStyle(Paint.Style.FILL);
        f.setColor(light ? 0x330284C7 : 0x4D38BDF8);
        c.drawOval(new RectF(cx - 29 * SC, cy + 7 * SC, cx + 29 * SC, cy + 25 * SC), f);
        f.setStyle(Paint.Style.STROKE);
        f.setColor(light ? 0xCC0369A1 : 0xEEFFFFFF);
        f.setStrokeWidth(Math.max(2.0f, 2.4f * SC));
        c.drawOval(new RectF(cx - 29 * SC, cy + 7 * SC, cx + 29 * SC, cy + 25 * SC), f);

        Bitmap rb = riderBmp;
        if (rb != null && !rb.isRecycled()) {
            Paint bp = new Paint(Paint.FILTER_BITMAP_FLAG | Paint.ANTI_ALIAS_FLAG);
            float sz = 86 * SC;
            c.drawBitmap(rb, null, new RectF(cx - sz * 0.5f, cy - sz * 0.72f, cx + sz * 0.5f, cy + sz * 0.28f), bp);
            return;
        }

        // Fallback vektor putih GESITS + pengendara abu-abu (sebelum snapshot JS tiba)
        f.setStyle(Paint.Style.FILL);
        f.setColor(0x88000000);
        c.drawOval(new RectF(cx - 18 * SC, cy + 12 * SC, cx + 18 * SC, cy + 20 * SC), f);
        // Roda belakang
        f.setColor(0xFF1F2937);
        c.drawRoundRect(new RectF(cx - 5.5f * SC, cy + 2 * SC, cx + 5.5f * SC, cy + 17 * SC), 4 * SC, 4 * SC, f);
        // Bodi belakang putih GESITS
        f.setColor(0xFFF1F5F9);
        c.drawRoundRect(new RectF(cx - 12 * SC, cy - 11 * SC, cx + 12 * SC, cy + 8 * SC), 6 * SC, 6 * SC, f);
        // Lampu rem merah
        f.setColor(0xFFEF4444);
        c.drawRoundRect(new RectF(cx - 8.5f * SC, cy - 5 * SC, cx + 8.5f * SC, cy - 0.5f * SC), 2 * SC, 2 * SC, f);
        // Jok gelap
        f.setColor(0xFF1E293B);
        c.drawRoundRect(new RectF(cx - 9 * SC, cy - 15 * SC, cx + 9 * SC, cy - 5 * SC), 4 * SC, 4 * SC, f);
        // Setang
        f.setStyle(Paint.Style.STROKE);
        f.setColor(0xFF334155);
        f.setStrokeWidth(Math.max(2f, 2.4f * SC));
        f.setStrokeCap(Paint.Cap.ROUND);
        c.drawLine(cx - 16 * SC, cy - 22 * SC, cx + 16 * SC, cy - 22 * SC, f);
        // Jaket pengendara abu-abu
        f.setStyle(Paint.Style.FILL);
        f.setColor(0xFF64748B);
        c.drawRoundRect(new RectF(cx - 10 * SC, cy - 27 * SC, cx + 10 * SC, cy - 10 * SC), 6 * SC, 6 * SC, f);
        // Helm putih/abu mengilap
        f.setColor(0xFFCBD5E1);
        c.drawCircle(cx, cy - 33 * SC, 8.5f * SC, f);
        f.setColor(0xFFF8FAFC);
        c.drawCircle(cx - 2 * SC, cy - 35.5f * SC, 3.2f * SC, f);
    }
}
