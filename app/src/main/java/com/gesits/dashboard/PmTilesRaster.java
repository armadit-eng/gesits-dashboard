package com.gesits.dashboard;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.PathMeasure;
import android.graphics.RectF;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.util.LruCache;

import java.io.*;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.channels.FileChannel;
import java.util.*;
import java.util.zip.GZIPInputStream;

/** Gambar tile 256 px bergaya mirip Humanitarian dari file .pmtiles vektor (skema Protomaps). */
final class PmTilesRaster {
    private static final Object IO_LOCK = new Object();
    private static String openUri = "";
    private static ParcelFileDescriptor pfd;
    private static FileChannel ch;
    private static long rootOff, rootLen, leafOff, dataOff;
    private static int dirComp, tileComp, minZoom, maxZoom;
    private static final LruCache<Long, long[][]> dirs = new LruCache<>(32);

    private static boolean openLocked(Context ctx) throws IOException {
        String uri = ctx.getSharedPreferences("gesits_prefs", Context.MODE_PRIVATE).getString("pmtiles_uri", "");
        if (uri.isEmpty()) return false;
        if (uri.equals(openUri) && ch != null && ch.isOpen()) return true;
        if (pfd != null) try { pfd.close(); } catch (IOException ignored) {}
        pfd = null; ch = null;
        openUri = "";
        dirs.evictAll();
        pfd = ctx.getContentResolver().openFileDescriptor(Uri.parse(uri), "r");
        if (pfd == null) return false;
        ch = new FileInputStream(pfd.getFileDescriptor()).getChannel();
        ByteBuffer h = ByteBuffer.wrap(readLocked(0, 127)).order(ByteOrder.LITTLE_ENDIAN);
        if (h.get(0) != 'P' || h.get(7) != 3 || h.get(99) != 1) return false;   // hanya v3 vektor
        rootOff = h.getLong(8);  rootLen = h.getLong(16);
        leafOff = h.getLong(40); dataOff = h.getLong(56);
        dirComp = h.get(97) & 0xFF; tileComp = h.get(98) & 0xFF;
        minZoom = h.get(100) & 0xFF; maxZoom = h.get(101) & 0xFF;
        openUri = uri;
        return true;
    }

    private static byte[] readLocked(long off, int len) throws IOException {
        ByteBuffer b = ByteBuffer.allocate(len);
        while (b.hasRemaining()) if (ch.read(b, off + b.position()) < 0) throw new EOFException();
        return b.array();
    }

    private static byte[] unzip(byte[] d, int comp) throws IOException {
        if (comp != 2) return d;
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (InputStream in = new GZIPInputStream(new ByteArrayInputStream(d))) {
            byte[] buf = new byte[8192]; int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        }
        return out.toByteArray();
    }

    /** Pembaca protobuf / varint minimal. */
    private static final class Pb {
        final byte[] d; int p; final int end;
        Pb(byte[] d, int p, int end) { this.d = d; this.p = p; this.end = end; }
        long v() { long r = 0; int s = 0, b; do { b = d[p++]; r |= (long) (b & 127) << s; s += 7; } while (b < 0); return r; }
        Pb sub() { int n = (int) v(); Pb s = new Pb(d, p, p + n); p += n; return s; }
        void skip(int wire) { if (wire == 0) v(); else if (wire == 2) sub(); else p += wire == 5 ? 4 : 8; }
        String str() { Pb s = sub(); return new String(d, s.p, s.end - s.p, java.nio.charset.StandardCharsets.UTF_8); }
    }

    private static byte[] tileDataLocked(int z, int x, int y) throws IOException {
        long id = ((1L << (2 * z)) - 1) / 3;
        long tx = x, ty = y;
        for (long s = (1L << z) / 2; s > 0; s /= 2) {
            long rx = (tx & s) > 0 ? 1 : 0, ry = (ty & s) > 0 ? 1 : 0;
            id += s * s * ((3 * rx) ^ ry);
            if (ry == 0) {
                if (rx == 1) { tx = s - 1 - (tx & (s - 1)); ty = s - 1 - (ty & (s - 1)); }
                long t = tx; tx = ty; ty = t;
            }
        }
        long off = rootOff, len = rootLen;
        for (int depth = 0; depth < 4; depth++) {
            long[][] e = dirs.get(off);
            if (e == null) {
                byte[] raw = unzip(readLocked(off, (int) len), dirComp);
                Pb r = new Pb(raw, 0, raw.length);
                int n = (int) r.v();
                e = new long[4][n];                       // id, run, panjang, offset
                long last = 0;
                for (int i = 0; i < n; i++) e[0][i] = last += r.v();
                for (int i = 0; i < n; i++) e[1][i] = r.v();
                for (int i = 0; i < n; i++) e[2][i] = r.v();
                for (int i = 0; i < n; i++) { long v = r.v(); e[3][i] = v == 0 && i > 0 ? e[3][i - 1] + e[2][i - 1] : v - 1; }
                dirs.put(off, e);
            }
            int i = Arrays.binarySearch(e[0], id);
            if (i < 0) i = -i - 2;
            if (i < 0) return null;
            if (e[1][i] == 0) { off = leafOff + e[3][i]; len = e[2][i]; continue; }
            if (id - e[0][i] >= e[1][i]) return null;
            return unzip(readLocked(dataOff + e[3][i], (int) e[2][i]), tileComp);
        }
        return null;
    }

    static Bitmap render(Context ctx, int z, int x, int y) {
        try {
            byte[] data = null;
            int dz, up = 0;
            synchronized (IO_LOCK) {
                if (!openLocked(ctx)) return null;
                dz = Math.max(minZoom, Math.min(maxZoom, z - 1));
                for (int step = 0; step <= 2 && dz - step >= minZoom; step++) {
                    int tryZ = dz - step;
                    int tryUp = z - tryZ;
                    if (tryUp < 0 || tryUp > 6) continue;
                    byte[] d = tileDataLocked(tryZ, x >> tryUp, y >> tryUp);
                    if (d != null) { data = d; dz = tryZ; up = tryUp; break; }
                }
            }
            if (data == null) return null;
            float size = 256f * (1 << up);
            float ox = -256f * (x & ((1 << up) - 1)), oy = -256f * (y & ((1 << up) - 1));

            // urutan gambar: lahan, air, bangunan, tepi jalan, isi jalan
            List<List<Object[]>> passes = new ArrayList<>();
            for (int i = 0; i < 3; i++) passes.add(new ArrayList<>());
            List<Object[]> roads = new ArrayList<>();
            List<Object[]> roadNames = new ArrayList<>(), places = new ArrayList<>();
            Pb tile = new Pb(data, 0, data.length);
            while (tile.p < tile.end) {
                long tag = tile.v();
                if (tag != 26) { tile.skip((int) (tag & 7)); continue; }
                Pb layer = tile.sub();
                String name = "";
                int extent = 4096;
                List<String> keys = new ArrayList<>(), vals = new ArrayList<>();
                List<Pb> feats = new ArrayList<>();
                while (layer.p < layer.end) {
                    long t = layer.v();
                    int f = (int) (t >> 3);
                    if (f == 1) name = layer.str();
                    else if (f == 2) feats.add(layer.sub());
                    else if (f == 3) keys.add(layer.str());
                    else if (f == 4) {
                        Pb v = layer.sub();
                        String s = "";
                        while (v.p < v.end) { long vt = v.v(); if (vt == 10) s = v.str(); else v.skip((int) (vt & 7)); }
                        vals.add(s);
                    } else if (f == 5) extent = (int) layer.v();
                    else layer.skip((int) (t & 7));
                }
                int pass = name.equals("landuse") || name.equals("landcover") ? 0 : name.equals("water") ? 1
                        : name.equals("buildings") && z >= 15 ? 2 : -1;
                boolean road = name.equals("roads");
                boolean place = name.equals("places");
                if (pass < 0 && !road && !place) continue;
                for (Pb ft : feats) {
                    String kind = "", detail = "", label = "";
                    int type = 0;
                    Pb geom = null;
                    while (ft.p < ft.end) {
                        long t = ft.v();
                        if (t == 18) {
                            Pb tg = ft.sub();
                            while (tg.p < tg.end) {
                                String k = keys.get((int) tg.v()), v = vals.get((int) tg.v());
                                if (k.equals("kind")) kind = v; else if (k.equals("kind_detail")) detail = v; else if (k.equals("name")) label = v;
                            }
                        } else if (t == 24) type = (int) ft.v();
                        else if (t == 34) geom = ft.sub();
                        else ft.skip((int) (t & 7));
                    }
                    if (geom == null) continue;
                    if (place && type == 1 && !label.isEmpty()) {
                        geom.v();                               // perintah MoveTo
                        int a = (int) geom.v(), b = (int) geom.v();
                        float px = ((a >>> 1) ^ -(a & 1)) * size / extent + ox;
                        float py = ((b >>> 1) ^ -(b & 1)) * size / extent + oy;
                        if (px >= 0 && px < 256 && py >= 0 && py < 256) places.add(new Object[] { label, px, py });
                        continue;
                    }
                    if (type < 2 || place) continue;
                    Path path = path(geom, size / extent, ox, oy);
                    if (road) {
                        int rank; float w; int color;
                        if (kind.equals("highway")) { rank = 6; w = 7; color = 0xFFE66E89; }
                        else if (detail.startsWith("trunk") || detail.startsWith("primary")) { rank = 5; w = 6; color = 0xFFE8635A; }
                        else if (detail.startsWith("secondary")) { rank = 4; w = 5.5f; color = 0xFFF5A94F; }
                        else if (detail.startsWith("tertiary")) { rank = 3; w = 5; color = 0xFFF7E463; }
                        else if (kind.equals("rail")) { rank = 2; w = 1.5f; color = 0xFF777777; }
                        else if (kind.equals("path")) { rank = 0; w = 1.2f; color = 0xFFB07A5A; }
                        else if (kind.equals("ferry")) continue;
                        else { rank = 1; w = 3.5f; color = 0xFFFFFFFF; }
                        float k = z >= 17 ? 1.8f : z >= 16 ? 1.3f : z >= 14 ? 1f : 0.55f;
                        roads.add(new Object[] { path, color, w * k, rank });
                        if (!label.isEmpty() && z >= 15 && rank > 0 && rank != 2) roadNames.add(new Object[] { path, label, rank });
                    } else if (type == 3) {
                        int color;
                        if (pass == 1) color = 0xFF9FC9E8;
                        else if (pass == 2) color = 0xFFD6BFAE;
                        else if (kind.matches("park|forest|wood|grass|nature_reserve|golf_course|pitch|garden|meadow|national_park")) color = 0xFFBFE3A8;
                        else if (kind.matches("farmland|orchard|farmyard|scrub")) color = 0xFFE3EDC0;
                        else if (kind.matches("residential|urban_area")) color = 0xFFE8E1DC;
                        else if (kind.matches("industrial|commercial|retail")) color = 0xFFEBD5DC;
                        else if (kind.matches("school|university|college|hospital")) color = 0xFFF6EBB8;
                        else continue;
                        passes.get(pass).add(new Object[] { path, color });
                    }
                }
            }
            Bitmap bmp = Bitmap.createBitmap(256, 256, Bitmap.Config.ARGB_8888);
            Canvas c = new Canvas(bmp);
            c.drawColor(0xFFF4F1E9);
            Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
            p.setStyle(Paint.Style.FILL);
            for (List<Object[]> list : passes)
                for (Object[] o : list) { p.setColor((Integer) o[1]); c.drawPath((Path) o[0], p); }
            roads.sort((a, b) -> Integer.compare((Integer) a[3], (Integer) b[3]));
            p.setStyle(Paint.Style.STROKE);
            p.setStrokeCap(Paint.Cap.ROUND);
            p.setStrokeJoin(Paint.Join.ROUND);
            for (int casing = 1; casing >= 0; casing--)
                for (Object[] o : roads) {
                    int rank = (Integer) o[3];
                    if (casing == 1 && (rank == 0 || rank == 2)) continue;
                    p.setColor(casing == 1 ? 0xFF8A7F78 : (Integer) o[1]);
                    p.setStrokeWidth((Float) o[2] + casing * 1.6f);
                    c.drawPath((Path) o[0], p);
                }
            drawLabels(c, places, roadNames, z);
            return bmp;
        } catch (Exception e) {
            android.util.Log.w("PmTilesRaster", "gagal " + z + "/" + x + "/" + y, e);
            return null;
        }
    }

    /** Nama tempat lalu nama jalan; label yang bertabrakan atau terpotong dilewati. */
    private static void drawLabels(Canvas c, List<Object[]> places, List<Object[]> roadNames, int z) {
        List<RectF> used = new ArrayList<>();
        Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
        fill.setTextAlign(Paint.Align.CENTER);
        Paint halo = new Paint(fill);
        halo.setStyle(Paint.Style.STROKE);
        halo.setStrokeWidth(3f);
        halo.setColor(0xF0FFFFFF);

        fill.setColor(0xFF222222);
        fill.setFakeBoldText(true);
        fill.setTextSize(13); halo.setTextSize(13); halo.setFakeBoldText(true);
        for (Object[] o : places) {
            String t = (String) o[0];
            float w = fill.measureText(t), x = (Float) o[1], y = (Float) o[2];
            RectF r = new RectF(x - w / 2, y - 13, x + w / 2, y + 4);
            if (r.left < 0 || r.right > 256 || r.top < 0 || r.bottom > 256 || hit(used, r)) continue;
            used.add(r);
            c.drawText(t, x, y, halo);
            c.drawText(t, x, y, fill);
        }

        fill.setColor(0xFF3A3A3A);
        fill.setFakeBoldText(false); halo.setFakeBoldText(false);
        fill.setTextSize(11); halo.setTextSize(11);
        roadNames.sort((a, b) -> Integer.compare((Integer) b[2], (Integer) a[2]));   // jalan besar dulu
        Set<String> done = new HashSet<>();
        for (Object[] o : roadNames) {
            String t = (String) o[1];
            if (done.contains(t)) continue;
            float need = fill.measureText(t) + 8;
            PathMeasure pm = new PathMeasure((Path) o[0], false);
            do {
                List<float[]> run = new ArrayList<>();
                float len = pm.getLength(), got = 0;
                float[] pt = new float[2];
                for (float d = 0; d <= len && got < need; d += 4) {
                    pm.getPosTan(d, pt, null);
                    if (pt[0] < 4 || pt[0] > 252 || pt[1] < 8 || pt[1] > 248) { run.clear(); got = 0; continue; }
                    if (!run.isEmpty()) got += (float) Math.hypot(pt[0] - run.get(run.size() - 1)[0], pt[1] - run.get(run.size() - 1)[1]);
                    run.add(pt.clone());
                }
                if (got < need) continue;
                if (run.get(run.size() - 1)[0] < run.get(0)[0]) Collections.reverse(run);   // agar tidak terbalik
                Path seg = new Path();
                seg.moveTo(run.get(0)[0], run.get(0)[1]);
                for (float[] q : run) seg.lineTo(q[0], q[1]);
                RectF r = new RectF();
                seg.computeBounds(r, true);
                r.inset(-4, -6);
                if (hit(used, r)) continue;
                used.add(r);
                done.add(t);
                c.drawTextOnPath(t, seg, 0, 4, halo);
                c.drawTextOnPath(t, seg, 0, 4, fill);
                break;
            } while (pm.nextContour());
        }
    }

    private static boolean hit(List<RectF> used, RectF r) {
        for (RectF u : used) if (RectF.intersects(u, r)) return true;
        return false;
    }

    private static Path path(Pb g, float s, float ox, float oy) {
        Path p = new Path();
        p.setFillType(Path.FillType.EVEN_ODD);
        int x = 0, y = 0;
        while (g.p < g.end) {
            int cmd = (int) g.v(), id = cmd & 7, n = cmd >>> 3;
            if (id == 7) { p.close(); continue; }
            for (int i = 0; i < n; i++) {
                int a = (int) g.v(), b = (int) g.v();
                x += (a >>> 1) ^ -(a & 1);
                y += (b >>> 1) ^ -(b & 1);
                if (id == 1) p.moveTo(x * s + ox, y * s + oy); else p.lineTo(x * s + ox, y * s + oy);
            }
        }
        return p;
    }
}
