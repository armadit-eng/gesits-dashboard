package com.gesits.dashboard;

import android.app.Activity;
import android.os.CancellationSignal;
import android.util.Log;
import android.webkit.WebView;

import androidx.annotation.NonNull;
import androidx.core.content.ContextCompat;
import androidx.credentials.ClearCredentialStateRequest;
import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.CustomCredential;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.exceptions.ClearCredentialException;
import androidx.credentials.exceptions.GetCredentialCancellationException;
import androidx.credentials.exceptions.GetCredentialException;
import androidx.credentials.exceptions.NoCredentialException;

import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;
import com.google.firebase.FirebaseApp;
import com.google.firebase.Timestamp;
import com.google.firebase.auth.AuthCredential;
import com.google.firebase.auth.FirebaseAuth;
import com.google.firebase.auth.FirebaseUser;
import com.google.firebase.auth.GoogleAuthProvider;
import com.google.firebase.firestore.DocumentReference;
import com.google.firebase.firestore.DocumentSnapshot;
import com.google.firebase.firestore.FieldValue;
import com.google.firebase.firestore.FirebaseFirestore;
import com.google.firebase.firestore.FirebaseFirestoreException;
import com.google.firebase.firestore.ListenerRegistration;
import com.google.firebase.firestore.WriteBatch;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

import android.content.Context;
import android.content.SharedPreferences;

/**
 * Mengelola Titik Bengkel & Spot EV Komunitas bersama menggunakan Firebase Firestore
 * dan Google Sign-In via Jetpack Credential Manager.
 * Seluruh operasi baca/tulis memakai named database ID dari firebase_applet_config.xml
 * dan dilindungi oleh firestore.rules.
 */
public class CommunitySpotsManager {
    private static final String TAG = "CommunitySpots";
    private static final String COLLECTION_SPOTS = "community_spots";
    private static final String COLLECTION_PROFILES = "rider_profiles";
    private static final String SUBCOLLECTION_VOTES = "votes";
    private static final String PREFS_NAME = "community_spots_prefs";

    private static final Set<String> VALID_CATEGORIES = new HashSet<>(Arrays.asList(
            "bengkel_ev", "bengkel_umum", "tambal_ban", "cas_umum",
            "mushola", "warung", "minimarket", "kafe", "rest_area", "lainnya"
    ));

    private final Activity activity;
    private final WebView webView;
    private FirebaseAuth auth;
    private FirebaseFirestore db;
    private CredentialManager credentialManager;
    private ListenerRegistration spotsListener;
    private final Map<String, String> myVotes = new HashMap<>();
    private String lastSpotsJson = "[]";
    private boolean initialized = false;
    private String initReason = "";

    public CommunitySpotsManager(Activity activity, WebView webView) {
        this.activity = activity;
        this.webView = webView;
        initFirebase();
    }

    private void initFirebase() {
        try {
            if (FirebaseApp.getApps(activity).isEmpty()) {
                FirebaseApp.initializeApp(activity);
            }
            if (FirebaseApp.getApps(activity).isEmpty()) {
                Log.w(TAG, "Firebase belum dikonfigurasi (google-services.json tidak ada saat build)");
                initialized = false;
                initReason = "missing_config";
                return;
            }
            String dbId = activity.getString(R.string.firestore_database_id);
            if (dbId == null || dbId.trim().isEmpty()) {
                Log.e(TAG, "firestore_database_id kosong");
                initialized = false;
                initReason = "missing_db_id";
                return;
            }
            auth = FirebaseAuth.getInstance();
            db = FirebaseFirestore.getInstance(dbId.trim());
            credentialManager = CredentialManager.create(activity);
            initialized = true;
            initReason = "";
            if (auth.getCurrentUser() != null) {
                loadRiderProfile(auth.getCurrentUser().getUid());
                attachSpotsListener();
            }
        } catch (Exception e) {
            Log.e(TAG, "Gagal inisialisasi Firebase: " + e.getMessage(), e);
            initialized = false;
            initReason = "init_error";
        }
    }

    public boolean isReady() {
        return initialized && auth != null && db != null;
    }

    public String getAuthStateJson() {
        try {
            JSONObject obj = new JSONObject();
            obj.put("ready", isReady());
            obj.put("initReason", initReason);
            FirebaseUser user = (auth != null) ? auth.getCurrentUser() : null;
            if (user != null) {
                String custom = getLocalCustomName(user.getUid());
                String googleName = googleDisplayName(user);
                obj.put("signedIn", true);
                obj.put("uid", user.getUid());
                obj.put("name", safeOwnerName(user));
                obj.put("customName", custom);
                obj.put("googleName", googleName);
                obj.put("photoUrl", user.getPhotoUrl() != null ? user.getPhotoUrl().toString() : "");
            } else {
                obj.put("signedIn", false);
                obj.put("uid", "");
                obj.put("name", "");
                obj.put("customName", "");
                obj.put("googleName", "");
                obj.put("photoUrl", "");
            }
            return obj.toString();
        } catch (Exception e) {
            return "{\"ready\":false,\"signedIn\":false}";
        }
    }

    public String getCachedSpotsJson() {
        return lastSpotsJson;
    }

    public void pushStateToJs() {
        evalJs("window.onCommunityAuthChange && window.onCommunityAuthChange(" + getAuthStateJson() + ");");
        evalJs("window.onCommunitySpotsUpdate && window.onCommunitySpotsUpdate(" + lastSpotsJson + ");");
    }

    public void startListeningIfSignedIn() {
        if (!isReady()) return;
        if (auth.getCurrentUser() != null) {
            attachSpotsListener();
        }
        pushStateToJs();
    }

    public void signInWithGoogle() {
        if (!isReady() || credentialManager == null) {
            String msg = "missing_config".equals(initReason)
                    ? "Build APK ini belum menyertakan google-services.json."
                    : "Layanan cloud belum siap.";
            emitEvent("auth_error", msg);
            return;
        }
        String webClientId;
        try {
            int resId = activity.getResources().getIdentifier(
                    "default_web_client_id", "string", activity.getPackageName());
            webClientId = resId != 0 ? activity.getString(resId) : "";
        } catch (Exception e) {
            webClientId = "";
        }
        if (webClientId == null || webClientId.trim().isEmpty()) {
            emitEvent("auth_error", "Konfigurasi Google Sign-In belum tersedia.");
            return;
        }

        final String clientIdFinal = webClientId.trim();
        activity.runOnUiThread(() -> {
            try {
                GetSignInWithGoogleOption googleOption = new GetSignInWithGoogleOption.Builder(clientIdFinal)
                        .build();
                GetCredentialRequest request = new GetCredentialRequest.Builder()
                        .addCredentialOption(googleOption)
                        .build();
                CancellationSignal cancelSignal = new CancellationSignal();

                credentialManager.getCredentialAsync(
                        activity,
                        request,
                        cancelSignal,
                        ContextCompat.getMainExecutor(activity),
                        new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                            @Override
                            public void onResult(GetCredentialResponse response) {
                                handleCredentialResult(response);
                            }

                            @Override
                            public void onError(@NonNull GetCredentialException e) {
                                if (e instanceof GetCredentialCancellationException) {
                                    emitEvent("auth_cancelled", "Login dibatalkan.");
                                } else if (e instanceof NoCredentialException) {
                                    emitEvent("auth_error", "Tidak ada akun Google tersedia di perangkat ini.");
                                } else {
                                    Log.e(TAG, "CredentialManager error: " + e.getMessage(), e);
                                    emitEvent("auth_error", "Gagal login Google: " + safeMsg(e.getMessage()));
                                }
                            }
                        }
                );
            } catch (Exception e) {
                Log.e(TAG, "signInWithGoogle exception: " + e.getMessage(), e);
                emitEvent("auth_error", "Gagal membuka login Google.");
            }
        });
    }

    private void handleCredentialResult(GetCredentialResponse response) {
        try {
            Credential credential = response.getCredential();
            if (credential instanceof CustomCredential
                    && GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL.equals(credential.getType())) {
                GoogleIdTokenCredential googleCred = GoogleIdTokenCredential.createFrom(credential.getData());
                AuthCredential firebaseCred = GoogleAuthProvider.getCredential(googleCred.getIdToken(), null);
                auth.signInWithCredential(firebaseCred)
                        .addOnSuccessListener(authResult -> {
                            myVotes.clear();
                            if (authResult.getUser() != null) {
                                loadRiderProfile(authResult.getUser().getUid());
                            }
                            attachSpotsListener();
                            evalJs("window.onCommunityAuthChange && window.onCommunityAuthChange(" + getAuthStateJson() + ");");
                            emitEvent("auth_ok", "Berhasil masuk sebagai " + safeOwnerName(authResult.getUser()));
                        })
                        .addOnFailureListener(e -> {
                            Log.e(TAG, "FirebaseAuth signInWithCredential failed: " + e.getMessage(), e);
                            emitEvent("auth_error", "Gagal verifikasi akun Google.");
                        });
            } else {
                emitEvent("auth_error", "Tipe kredensial Google tidak didukung.");
            }
        } catch (Exception e) {
            Log.e(TAG, "handleCredentialResult error: " + e.getMessage(), e);
            emitEvent("auth_error", "Gagal memproses token Google.");
        }
    }

    public void signOut() {
        // Lepas listener Firestore terlebih dahulu sebelum signOut agar tidak race PERMISSION_DENIED
        detachSpotsListener();
        myVotes.clear();
        lastSpotsJson = "[]";
        if (auth != null) {
            auth.signOut();
        }
        if (credentialManager != null) {
            try {
                credentialManager.clearCredentialStateAsync(
                        new ClearCredentialStateRequest(),
                        new CancellationSignal(),
                        ContextCompat.getMainExecutor(activity),
                        new CredentialManagerCallback<Void, ClearCredentialException>() {
                            @Override
                            public void onResult(Void result) {
                                // OK
                            }

                            @Override
                            public void onError(@NonNull ClearCredentialException e) {
                                Log.w(TAG, "clearCredentialState warning: " + e.getMessage());
                            }
                        }
                );
            } catch (Exception ignored) {}
        }
        pushStateToJs();
        emitEvent("signed_out", "Berhasil keluar dari akun.");
    }

    private void attachSpotsListener() {
        detachSpotsListener();
        if (!isReady()) return;
        FirebaseUser user = auth.getCurrentUser();
        if (user == null || user.getUid().trim().isEmpty()) return;

        spotsListener = db.collection(COLLECTION_SPOTS)
                .whereEqualTo("status", "active")
                .addSnapshotListener((snapshots, error) -> {
                    if (error != null) {
                        logFirestoreError("LIST", COLLECTION_SPOTS, error);
                        if (error.getCode() == FirebaseFirestoreException.Code.PERMISSION_DENIED) {
                            emitEvent("spots_error", "Sesi login perlu diperbarui untuk memuat titik komunitas.");
                        } else {
                            emitEvent("spots_error", "Gagal memuat titik komunitas: " + safeMsg(error.getMessage()));
                        }
                        return;
                    }
                    if (snapshots == null) return;
                    try {
                        JSONArray arr = new JSONArray();
                        for (DocumentSnapshot doc : snapshots.getDocuments()) {
                            JSONObject o = docToJson(doc);
                            if (o != null) arr.put(o);
                        }
                        lastSpotsJson = arr.toString();
                        evalJs("window.onCommunitySpotsUpdate && window.onCommunitySpotsUpdate(" + lastSpotsJson + ");");
                    } catch (Exception e) {
                        Log.e(TAG, "Serialize spots failed: " + e.getMessage(), e);
                    }
                });
    }

    public void detachSpotsListener() {
        if (spotsListener != null) {
            try {
                spotsListener.remove();
            } catch (Exception ignored) {}
            spotsListener = null;
        }
    }

    public void setCustomUsername(String rawName) {
        FirebaseUser user = requireUser("mengubah username");
        if (user == null) return;
        String clean = sanitizeText(rawName, 30);
        if (clean.length() < 2) {
            emitEvent("profile_error", "Username minimal 2 karakter.");
            return;
        }
        final String uid = user.getUid();
        Map<String, Object> profile = new HashMap<>();
        profile.put("userId", uid);
        profile.put("displayName", clean);
        profile.put("updatedAt", FieldValue.serverTimestamp());

        db.collection(COLLECTION_PROFILES).document(uid)
                .set(profile)
                .addOnSuccessListener(v -> {
                    saveLocalCustomName(uid, clean);
                    evalJs("window.onCommunityAuthChange && window.onCommunityAuthChange(" + getAuthStateJson() + ");");
                    syncOwnerNameOnOwnSpots(uid, clean);
                    emitEvent("profile_saved", "Username diubah menjadi " + clean);
                })
                .addOnFailureListener(e -> {
                    logFirestoreError("SET_PROFILE", COLLECTION_PROFILES + "/" + uid, e);
                    emitEvent("profile_error", "Gagal menyimpan username: " + safeMsg(e.getMessage()));
                });
    }

    private void loadRiderProfile(String uid) {
        if (!isReady() || uid == null || uid.trim().isEmpty()) return;
        db.collection(COLLECTION_PROFILES).document(uid).get()
                .addOnSuccessListener(doc -> {
                    if (doc.exists()) {
                        String dn = sanitizeText(doc.getString("displayName"), 30);
                        if (dn.length() >= 2) {
                            saveLocalCustomName(uid, dn);
                            evalJs("window.onCommunityAuthChange && window.onCommunityAuthChange(" + getAuthStateJson() + ");");
                        }
                    }
                })
                .addOnFailureListener(e -> logFirestoreError("GET_PROFILE", COLLECTION_PROFILES + "/" + uid, e));
    }

    private void syncOwnerNameOnOwnSpots(String uid, String newOwnerName) {
        db.collection(COLLECTION_SPOTS)
                .whereEqualTo("status", "active")
                .get()
                .addOnSuccessListener(snaps -> {
                    if (snaps == null || snaps.isEmpty()) return;
                    WriteBatch batch = db.batch();
                    int count = 0;
                    for (DocumentSnapshot doc : snaps.getDocuments()) {
                        if (!uid.equals(doc.getString("ownerId"))) continue;
                        Map<String, Object> u = new HashMap<>();
                        u.put("ownerName", newOwnerName);
                        u.put("updatedAt", FieldValue.serverTimestamp());
                        batch.update(doc.getReference(), u);
                        count++;
                        if (count >= 450) break;
                    }
                    if (count > 0) {
                        batch.commit().addOnFailureListener(e ->
                                logFirestoreError("SYNC_OWNER_NAME", COLLECTION_SPOTS, e));
                    }
                })
                .addOnFailureListener(e -> logFirestoreError("LIST_OWN", COLLECTION_SPOTS, e));
    }

    public void createSpot(String name, String category, String customCategory, double lat, double lng, String notes) {
        FirebaseUser user = requireUser("menambah titik");
        if (user == null) return;

        String cleanName = sanitizeText(name, 80);
        String cleanCat = category != null ? category.trim() : "";
        String cleanCustomCat = sanitizeText(customCategory, 32);
        String cleanNotes = sanitizeText(notes, 300);

        if (cleanName.length() < 2) {
            emitEvent("spot_error", "Nama titik minimal 2 karakter.");
            return;
        }
        if (!VALID_CATEGORIES.contains(cleanCat)) {
            emitEvent("spot_error", "Kategori titik tidak valid.");
            return;
        }
        if ("lainnya".equals(cleanCat) && cleanCustomCat.length() < 2) {
            emitEvent("spot_error", "Isi nama kategori custom (minimal 2 karakter).");
            return;
        }
        if (!isValidCoord(lat, lng)) {
            emitEvent("spot_error", "Koordinat GPS tidak valid.");
            return;
        }

        String spotId = "spot_" + System.currentTimeMillis() + "_"
                + UUID.randomUUID().toString().replace("-", "").substring(0, 6);

        Map<String, Object> data = new HashMap<>();
        data.put("ownerId", user.getUid());
        data.put("ownerName", safeOwnerName(user));
        data.put("name", cleanName);
        data.put("category", cleanCat);
        if ("lainnya".equals(cleanCat)) {
            data.put("customCategory", cleanCustomCat);
        }
        data.put("lat", lat);
        data.put("lng", lng);
        data.put("notes", cleanNotes);
        data.put("status", "active");
        data.put("confirmCount", 1L);
        data.put("reportClosedCount", 0L);
        data.put("createdAt", FieldValue.serverTimestamp());
        data.put("updatedAt", FieldValue.serverTimestamp());

        db.collection(COLLECTION_SPOTS).document(spotId)
                .set(data)
                .addOnSuccessListener(v -> {
                    emitEvent("spot_created", "Titik berhasil dibagikan ke semua rider!");
                })
                .addOnFailureListener(e -> {
                    logFirestoreError("CREATE", COLLECTION_SPOTS + "/" + spotId, e);
                    emitEvent("spot_error", "Gagal menyimpan titik: " + safeMsg(e.getMessage()));
                });
    }

    public void updateSpot(String spotId, String name, String category, String customCategory, double lat, double lng, String notes) {
        FirebaseUser user = requireUser("mengubah titik");
        if (user == null) return;
        if (!isValidSpotId(spotId)) {
            emitEvent("spot_error", "ID titik tidak valid.");
            return;
        }

        String cleanName = sanitizeText(name, 80);
        String cleanCat = category != null ? category.trim() : "";
        String cleanCustomCat = sanitizeText(customCategory, 32);
        String cleanNotes = sanitizeText(notes, 300);

        if (cleanName.length() < 2) {
            emitEvent("spot_error", "Nama titik minimal 2 karakter.");
            return;
        }
        if (!VALID_CATEGORIES.contains(cleanCat)) {
            emitEvent("spot_error", "Kategori titik tidak valid.");
            return;
        }
        if ("lainnya".equals(cleanCat) && cleanCustomCat.length() < 2) {
            emitEvent("spot_error", "Isi nama kategori custom (minimal 2 karakter).");
            return;
        }
        if (!isValidCoord(lat, lng)) {
            emitEvent("spot_error", "Koordinat GPS tidak valid.");
            return;
        }

        Map<String, Object> updates = new HashMap<>();
        updates.put("ownerName", safeOwnerName(user));
        updates.put("name", cleanName);
        updates.put("category", cleanCat);
        updates.put("customCategory", "lainnya".equals(cleanCat) ? cleanCustomCat : "");
        updates.put("lat", lat);
        updates.put("lng", lng);
        updates.put("notes", cleanNotes);
        updates.put("updatedAt", FieldValue.serverTimestamp());

        db.collection(COLLECTION_SPOTS).document(spotId)
                .update(updates)
                .addOnSuccessListener(v -> emitEvent("spot_updated", "Data titik berhasil diperbarui."))
                .addOnFailureListener(e -> {
                    logFirestoreError("UPDATE", COLLECTION_SPOTS + "/" + spotId, e);
                    emitEvent("spot_error", "Gagal memperbarui titik: " + safeMsg(e.getMessage()));
                });
    }

    public void closeSpot(String spotId) {
        FirebaseUser user = requireUser("menutup titik bengkel");
        if (user == null) return;
        if (!isValidSpotId(spotId)) return;

        Map<String, Object> updates = new HashMap<>();
        updates.put("status", "closed");
        updates.put("updatedAt", FieldValue.serverTimestamp());

        db.collection(COLLECTION_SPOTS).document(spotId)
                .update(updates)
                .addOnSuccessListener(v -> emitEvent("spot_closed", "Titik ditandai tutup permanen."))
                .addOnFailureListener(e -> {
                    logFirestoreError("UPDATE", COLLECTION_SPOTS + "/" + spotId, e);
                    emitEvent("spot_error", "Gagal menandai tutup: " + safeMsg(e.getMessage()));
                });
    }

    public void deleteSpot(String spotId) {
        FirebaseUser user = requireUser("menghapus titik bengkel");
        if (user == null) return;
        if (!isValidSpotId(spotId)) return;

        db.collection(COLLECTION_SPOTS).document(spotId)
                .delete()
                .addOnSuccessListener(v -> emitEvent("spot_deleted", "Titik berhasil dihapus."))
                .addOnFailureListener(e -> {
                    logFirestoreError("DELETE", COLLECTION_SPOTS + "/" + spotId, e);
                    emitEvent("spot_error", "Gagal menghapus titik: " + safeMsg(e.getMessage()));
                });
    }

    public void voteSpot(String spotId, String voteType) {
        FirebaseUser user = requireUser("memberi konfirmasi");
        if (user == null) return;
        if (!isValidSpotId(spotId)) return;
        if (!"confirm".equals(voteType) && !"closed".equals(voteType)) return;

        if (myVotes.containsKey(spotId)) {
            emitEvent("spot_info", "Kamu sudah memberi suara untuk titik ini.");
            return;
        }

        final String uid = user.getUid();
        final DocumentReference spotRef = db.collection(COLLECTION_SPOTS).document(spotId);
        final DocumentReference voteRef = spotRef.collection(SUBCOLLECTION_VOTES).document(uid);

        voteRef.get().addOnSuccessListener(voteDoc -> {
            if (voteDoc.exists()) {
                String existingVote = voteDoc.getString("vote");
                myVotes.put(spotId, existingVote != null ? existingVote : voteType);
                emitEvent("spot_info", "Kamu sudah memberi suara untuk titik ini.");
                return;
            }
            WriteBatch batch = db.batch();
            Map<String, Object> spotUpdate = new HashMap<>();
            if ("confirm".equals(voteType)) {
                spotUpdate.put("confirmCount", FieldValue.increment(1));
            } else {
                spotUpdate.put("reportClosedCount", FieldValue.increment(1));
            }
            spotUpdate.put("updatedAt", FieldValue.serverTimestamp());
            batch.update(spotRef, spotUpdate);

            Map<String, Object> voteData = new HashMap<>();
            voteData.put("userId", uid);
            voteData.put("vote", voteType);
            voteData.put("createdAt", FieldValue.serverTimestamp());
            batch.set(voteRef, voteData);

            batch.commit()
                    .addOnSuccessListener(v -> {
                        myVotes.put(spotId, voteType);
                        String msg = "confirm".equals(voteType)
                                ? "Terima kasih! Konfirmasi masih buka tercatat."
                                : "Laporan tutup tercatat. Terima kasih!";
                        emitEvent("spot_voted", msg);
                    })
                    .addOnFailureListener(e -> {
                        logFirestoreError("WRITE_BATCH", COLLECTION_SPOTS + "/" + spotId, e);
                        emitEvent("spot_error", "Gagal mengirim konfirmasi: " + safeMsg(e.getMessage()));
                    });
        }).addOnFailureListener(e -> {
            logFirestoreError("GET", COLLECTION_SPOTS + "/" + spotId + "/" + SUBCOLLECTION_VOTES + "/" + uid, e);
            emitEvent("spot_error", "Gagal memeriksa status konfirmasi.");
        });
    }

    public void destroy() {
        detachSpotsListener();
    }

    private FirebaseUser requireUser(String actionDesc) {
        if (!isReady()) {
            emitEvent("spot_error", "Layanan cloud belum siap.");
            return null;
        }
        FirebaseUser user = auth.getCurrentUser();
        if (user == null) {
            emitEvent("auth_required", "Silakan login Google dulu untuk " + actionDesc + ".");
            return null;
        }
        return user;
    }

    private JSONObject docToJson(DocumentSnapshot doc) {
        try {
            Map<String, Object> d = doc.getData(DocumentSnapshot.ServerTimestampBehavior.ESTIMATE);
            if (d == null) return null;
            JSONObject o = new JSONObject();
            o.put("id", doc.getId());
            o.put("ownerId", strOrEmpty(d.get("ownerId")));
            o.put("ownerName", strOrEmpty(d.get("ownerName")));
            o.put("name", strOrEmpty(d.get("name")));
            o.put("category", strOrEmpty(d.get("category")));
            o.put("customCategory", strOrEmpty(d.get("customCategory")));
            o.put("lat", numOrZero(d.get("lat")));
            o.put("lng", numOrZero(d.get("lng")));
            o.put("notes", strOrEmpty(d.get("notes")));
            o.put("status", strOrEmpty(d.get("status")));
            o.put("confirmCount", intOrZero(d.get("confirmCount")));
            o.put("reportClosedCount", intOrZero(d.get("reportClosedCount")));
            o.put("createdAtMs", tsToMs(d.get("createdAt")));
            o.put("updatedAtMs", tsToMs(d.get("updatedAt")));
            return o;
        } catch (Exception e) {
            Log.w(TAG, "docToJson skipped for " + doc.getId() + ": " + e.getMessage());
            return null;
        }
    }

    private static String strOrEmpty(Object v) {
        return v instanceof String ? (String) v : "";
    }

    private static double numOrZero(Object v) {
        return v instanceof Number ? ((Number) v).doubleValue() : 0.0;
    }

    private static int intOrZero(Object v) {
        return v instanceof Number ? ((Number) v).intValue() : 0;
    }

    private static long tsToMs(Object v) {
        if (v instanceof Timestamp) return ((Timestamp) v).toDate().getTime();
        return 0L;
    }

    private String getLocalCustomName(String uid) {
        if (uid == null || uid.trim().isEmpty()) return "";
        try {
            SharedPreferences sp = activity.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            return sanitizeText(sp.getString("nick_" + uid, ""), 30);
        } catch (Exception e) {
            return "";
        }
    }

    private void saveLocalCustomName(String uid, String name) {
        if (uid == null || uid.trim().isEmpty()) return;
        try {
            SharedPreferences sp = activity.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            sp.edit().putString("nick_" + uid, sanitizeText(name, 30)).apply();
        } catch (Exception ignored) {}
    }

    private static String googleDisplayName(FirebaseUser user) {
        if (user == null) return "Rider";
        String dn = user.getDisplayName();
        if (dn == null || dn.trim().isEmpty()) return "Rider";
        return sanitizeText(dn, 60);
    }

    private String safeOwnerName(FirebaseUser user) {
        if (user == null) return "Rider";
        String custom = getLocalCustomName(user.getUid());
        if (custom.length() >= 2) return custom;
        return googleDisplayName(user);
    }

    private static String sanitizeText(String raw, int maxLen) {
        if (raw == null) return "";
        String t = raw.trim().replaceAll("\\s+", " ");
        if (t.length() > maxLen) t = t.substring(0, maxLen).trim();
        return t;
    }

    private static boolean isValidCoord(double lat, double lng) {
        return !Double.isNaN(lat) && !Double.isNaN(lng)
                && !Double.isInfinite(lat) && !Double.isInfinite(lng)
                && lat >= -90.0 && lat <= 90.0
                && lng >= -180.0 && lng <= 180.0;
    }

    private static boolean isValidSpotId(String id) {
        return id != null && !id.isEmpty() && id.length() <= 128 && id.matches("^[a-zA-Z0-9_\\-]+$");
    }

    private static String safeMsg(String msg) {
        if (msg == null || msg.trim().isEmpty()) return "Terjadi gangguan koneksi.";
        return msg.length() > 140 ? msg.substring(0, 140) : msg;
    }

    private void logFirestoreError(String op, String path, Exception e) {
        FirebaseUser user = (auth != null) ? auth.getCurrentUser() : null;
        String uidState = user != null ? "uid=" + user.getUid() : "unauthenticated";
        String code = (e instanceof FirebaseFirestoreException)
                ? ((FirebaseFirestoreException) e).getCode().name()
                : e.getClass().getSimpleName();
        Log.e(TAG, String.format(Locale.US,
                "FirestoreError op=%s path=%s %s code=%s msg=%s",
                op, path, uidState, code, e.getMessage()), e);
    }

    private void emitEvent(String type, String message) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("type", type);
            obj.put("message", message);
            evalJs("window.onCommunitySpotEvent && window.onCommunitySpotEvent(" + obj.toString() + ");");
        } catch (Exception ignored) {}
    }

    private void evalJs(String script) {
        if (webView == null) return;
        activity.runOnUiThread(() -> {
            try {
                webView.evaluateJavascript(script, null);
            } catch (Exception ignored) {}
        });
    }
}
