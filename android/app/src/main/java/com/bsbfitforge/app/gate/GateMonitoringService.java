package com.bsbfitforge.app.gate;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothManager;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;

public class GateMonitoringService extends Service {
    public static final String ACTION_VERIFY_TRANSITION = "com.bsbfitforge.app.VERIFY_TRANSITION";
    public static final String ACTION_FLUSH_QUEUE = "com.bsbfitforge.app.FLUSH_QUEUE";
    public static final String EXTRA_EVENT_TYPE = "event_type";
    public static final String EXTRA_LAT = "lat";
    public static final String EXTRA_LNG = "lng";
    public static final String EXTRA_ACC = "acc";

    private static final String CHANNEL_ID = "bsb_gate_attendance_channel";
    private static final int NOTIFICATION_ID = 4701;
    private static final long BLE_SCAN_WINDOW_MS = 8000L;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService networkExecutor = Executors.newSingleThreadExecutor();
    private BluetoothLeScanner leScanner;
    private ScanCallback activeScanCallback;

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        ensureNotificationChannel();
        Notification notification = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("BSB FitForge Gate Attendance")
            .setContentText("Verifying gym entrance proximity")
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setOngoing(true)
            .build();
        startForeground(NOTIFICATION_ID, notification);

        if (intent == null) {
            stopSelf();
            return START_NOT_STICKY;
        }

        if (ACTION_FLUSH_QUEUE.equals(intent.getAction())) {
            networkExecutor.execute(() -> {
                GateOfflineQueue.flush(getApplicationContext());
                mainHandler.post(this::stopSelf);
            });
            return START_NOT_STICKY;
        }

        if (ACTION_VERIFY_TRANSITION.equals(intent.getAction())) {
            String eventType = intent.getStringExtra(EXTRA_EVENT_TYPE);
            if (isDuplicateTransition(eventType)) {
                stopSelf();
                return START_NOT_STICKY;
            }
            double lat = intent.getDoubleExtra(EXTRA_LAT, 0.0);
            double lng = intent.getDoubleExtra(EXTRA_LNG, 0.0);
            double acc = intent.getDoubleExtra(EXTRA_ACC, 999.0);
            verifyBleAndDispatch(eventType, lat, lng, acc);
        } else {
            stopSelf();
        }
        return START_NOT_STICKY;
    }

    private boolean isDuplicateTransition(String eventType) {
        android.content.SharedPreferences p = getApplicationContext()
            .getSharedPreferences("bsb_fitforge_gate_debounce", Context.MODE_PRIVATE);
        String lastType = p.getString("last_type", "");
        long lastAt = p.getLong("last_at", 0L);
        long now = System.currentTimeMillis();
        if (eventType != null && eventType.equals(lastType) && (now - lastAt) < 30_000L) {
            return true;
        }
        p.edit().putString("last_type", eventType != null ? eventType : "").putLong("last_at", now).apply();
        return false;
    }

    private void verifyBleAndDispatch(String eventType, double lat, double lng, double acc) {
        JSONObject cfg = GateConfigStore.loadConfig(this);
        if (cfg == null) {
            stopSelf();
            return;
        }

        JSONObject gate = cfg.optJSONObject("gate");
        JSONArray beacons = GateConfigStore.getBeacons(this);
        if (gate == null) {
            stopSelf();
            return;
        }

        boolean requireBle = "entry".equals(eventType)
            ? gate.optBoolean("requireBleForEntry", true)
            : gate.optBoolean("requireBleOrDirectionForExit", true);

        if (!requireBle || beacons.length() == 0) {
            enqueueAndFlush(cfg, eventType, lat, lng, acc, null, null, null, null);
            return;
        }

        BluetoothManager bm = (BluetoothManager) getSystemService(Context.BLUETOOTH_SERVICE);
        BluetoothAdapter adapter = bm != null ? bm.getAdapter() : null;
        if (adapter == null || !adapter.isEnabled()) {
            stopSelf();
            return;
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.BLUETOOTH_SCAN) != PackageManager.PERMISSION_GRANTED) {
            stopSelf();
            return;
        }

        leScanner = adapter.getBluetoothLeScanner();
        if (leScanner == null) {
            stopSelf();
            return;
        }

        final boolean[] matched = {false};
        activeScanCallback = new ScanCallback() {
            @Override
            public void onScanResult(int callbackType, ScanResult result) {
                if (matched[0] || result.getScanRecord() == null) return;
                byte[] mfg = result.getScanRecord().getManufacturerSpecificData(0x004C); // Apple iBeacon
                if (mfg == null || mfg.length < 23 || mfg[0] != 0x02 || mfg[1] != 0x15) {
                    return;
                }
                String detectedUuid = formatUuid(mfg, 2);
                int major = ((mfg[18] & 0xFF) << 8) | (mfg[19] & 0xFF);
                int minor = ((mfg[20] & 0xFF) << 8) | (mfg[21] & 0xFF);
                int rssi = result.getRssi();

                for (int i = 0; i < beacons.length(); i++) {
                    JSONObject b = beacons.optJSONObject(i);
                    if (b == null || !b.optBoolean("isActive", true)) continue;
                    String expectedUuid = b.optString("beaconUuid", "").toLowerCase();
                    int rssiThreshold = b.optInt("rssiThreshold", -78);
                    boolean majorMatch = b.isNull("major") || b.optInt("major") == major;
                    boolean minorMatch = b.isNull("minor") || b.optInt("minor") == minor;

                    if (expectedUuid.equalsIgnoreCase(detectedUuid) && majorMatch && minorMatch && rssi >= rssiThreshold) {
                        matched[0] = true;
                        stopBleScan();
                        enqueueAndFlush(cfg, eventType, lat, lng, acc, detectedUuid, major, minor, rssi);
                        break;
                    }
                }
            }
        };

        ScanSettings settings = new ScanSettings.Builder()
            .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
            .build();
        leScanner.startScan(null, settings, activeScanCallback);

        mainHandler.postDelayed(() -> {
            if (!matched[0]) {
                stopBleScan();
                stopSelf();
            }
        }, BLE_SCAN_WINDOW_MS);
    }

    private void enqueueAndFlush(
        JSONObject cfg,
        String eventType,
        double lat,
        double lng,
        double acc,
        String beaconUuid,
        Integer major,
        Integer minor,
        Integer rssi
    ) {
        try {
            JSONObject gate = cfg.optJSONObject("gate");
            String role = cfg.optString("actorRole", "member");
            int dwellSeconds = "entry".equals(eventType)
                ? (gate != null ? gate.optInt("entryDwellSeconds", 15) : 15)
                : (gate != null ? gate.optInt("exitDwellSeconds", 45) : 45);

            JSONObject payload = new JSONObject();
            payload.put("organizationId", cfg.optString("organizationId"));
            payload.put("branchId", cfg.optString("branchId"));
            payload.put("actorRole", role);
            payload.put("eventType", eventType);
            payload.put("idempotencyKey", role + "-" + eventType + "-" + UUID.randomUUID().toString());
            payload.put("latitude", lat);
            payload.put("longitude", lng);
            payload.put("gpsAccuracyM", acc);
            payload.put("dwellSeconds", dwellSeconds);
            if (beaconUuid != null) payload.put("beaconUuid", beaconUuid);
            if (major != null) payload.put("beaconMajor", major);
            if (minor != null) payload.put("beaconMinor", minor);
            if (rssi != null) payload.put("bleRssi", rssi);
            payload.put("isTest", gate != null && gate.optBoolean("testMode", false));

            GateOfflineQueue.enqueue(getApplicationContext(), payload);
        } catch (Exception ignored) {
        }

        networkExecutor.execute(() -> {
            GateOfflineQueue.flush(getApplicationContext());
            mainHandler.post(this::stopSelf);
        });
    }

    private void stopBleScan() {
        try {
            if (leScanner != null && activeScanCallback != null) {
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S ||
                    ContextCompat.checkSelfPermission(this, Manifest.permission.BLUETOOTH_SCAN) == PackageManager.PERMISSION_GRANTED) {
                    leScanner.stopScan(activeScanCallback);
                }
            }
        } catch (Exception ignored) {
        }
        activeScanCallback = null;
    }

    private static String formatUuid(byte[] data, int offset) {
        StringBuilder sb = new StringBuilder(36);
        for (int i = 0; i < 16; i++) {
            sb.append(String.format("%02x", data[offset + i] & 0xFF));
            if (i == 3 || i == 5 || i == 7 || i == 9) sb.append('-');
        }
        return sb.toString();
    }

    private void ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel ch = new NotificationChannel(
                CHANNEL_ID,
                "Gate Attendance Verification",
                NotificationManager.IMPORTANCE_LOW
            );
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm != null) nm.createNotificationChannel(ch);
        }
    }

    @Override
    public void onDestroy() {
        stopBleScan();
        networkExecutor.shutdownNow();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
