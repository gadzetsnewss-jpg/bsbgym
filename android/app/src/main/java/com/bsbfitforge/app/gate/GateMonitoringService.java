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
import android.bluetooth.le.ScanRecord;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.ParcelUuid;
import android.util.SparseArray;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Foreground service triggered by Geofence transitions or boot/queue flush.
 * Supports iBeacon, Eddystone UID, and AltBeacon (Eddystone EID is disabled by backend policy).
 * Never stores gateway signing secrets or fabricates HMAC signatures.
 */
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
    private static final long TRANSITION_DEBOUNCE_MS = 30_000L;
    private static final ParcelUuid EDDYSTONE_SERVICE_UUID =
        ParcelUuid.fromString("0000FEAA-0000-1000-8000-00805F9B34FB");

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
            if (!"entry".equals(eventType) && !"exit".equals(eventType)) {
                stopSelf();
                return START_NOT_STICKY;
            }
            if (isDuplicateTransition(eventType)) {
                stopSelf();
                return START_NOT_STICKY;
            }
            double lat = intent.getDoubleExtra(EXTRA_LAT, Double.NaN);
            double lng = intent.getDoubleExtra(EXTRA_LNG, Double.NaN);
            double acc = intent.getDoubleExtra(EXTRA_ACC, 9999.0);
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
        if (eventType != null && eventType.equals(lastType) && (now - lastAt) < TRANSITION_DEBOUNCE_MS) {
            return true;
        }
        p.edit().putString("last_type", eventType != null ? eventType : "").putLong("last_at", now).apply();
        return false;
    }

    public static void clearDebounce(Context context) {
        context.getApplicationContext()
            .getSharedPreferences("bsb_fitforge_gate_debounce", Context.MODE_PRIVATE)
            .edit()
            .clear()
            .apply();
    }

    private void verifyBleAndDispatch(String eventType, double lat, double lng, double acc) {
        JSONObject cfg = GateConfigStore.loadConfig(this);
        if (cfg == null) {
            stopSelf();
            return;
        }

        JSONObject gate = cfg.optJSONObject("gate");
        JSONArray beacons = GateConfigStore.getBeacons(this);
        if (gate == null || !gate.optBoolean("autoAttendanceEnabled", false)) {
            stopSelf();
            return;
        }

        if (Double.isNaN(lat) || Double.isNaN(lng)) {
            stopSelf();
            return;
        }

        double maxAccuracyM = gate.optDouble("maxAccuracyM", 50.0);
        if (acc > maxAccuracyM) {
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
                ParsedBeacon detected = parseSupportedBeacon(result.getScanRecord());
                if (detected == null) return;

                int rssi = result.getRssi();
                for (int i = 0; i < beacons.length(); i++) {
                    JSONObject b = beacons.optJSONObject(i);
                    if (b == null || !b.optBoolean("isActive", true)) continue;
                    // Eddystone EID is explicitly disabled by backend policy
                    if (b.optBoolean("isRotatingEid", false)) continue;

                    String expectedProtocol = b.optString("protocol", "ibeacon");
                    if (!expectedProtocol.equalsIgnoreCase(detected.protocol)) continue;

                    String zone = b.optString("zone", "gate");
                    if (!isZoneEligible(eventType, zone)) continue;

                    String expectedId = normalizeHexId(b.optString("beaconUuid", ""));
                    String detectedId = normalizeHexId(detected.beaconUuid);
                    if (expectedId.isEmpty() || !expectedId.equals(detectedId)) continue;

                    int rssiThreshold = b.optInt("rssiThreshold", -78);
                    boolean majorMatch = b.isNull("major") || (detected.major != null && b.optInt("major") == detected.major);
                    boolean minorMatch = b.isNull("minor") || (detected.minor != null && b.optInt("minor") == detected.minor);

                    if (majorMatch && minorMatch && rssi >= rssiThreshold) {
                        matched[0] = true;
                        stopBleScan();
                        String beaconId = b.optString("id", "");
                        dispatchWithGatewayChallenge(
                            cfg,
                            eventType,
                            lat,
                            lng,
                            acc,
                            result.getDevice(),
                            beaconId,
                            detected.beaconUuid,
                            detected.major,
                            detected.minor,
                            rssi
                        );
                        break;
                    }
                }
            }

            @Override
            public void onScanFailed(int errorCode) {
                if (!matched[0]) {
                    stopBleScan();
                    stopSelf();
                }
            }
        };

        ScanSettings settings = new ScanSettings.Builder()
            .setScanMode(ScanSettings.SCAN_MODE_BALANCED)
            .build();
        leScanner.startScan(null, settings, activeScanCallback);

        mainHandler.postDelayed(() -> {
            if (!matched[0]) {
                stopBleScan();
                stopSelf();
            }
        }, BLE_SCAN_WINDOW_MS);
    }

    private static boolean isZoneEligible(String eventType, String zone) {
        if ("gate".equalsIgnoreCase(zone)) return true;
        if ("entry".equals(eventType)) {
            return "inside".equalsIgnoreCase(zone);
        }
        if ("exit".equals(eventType)) {
            return "outside".equalsIgnoreCase(zone);
        }
        return false;
    }

    private static final class ParsedBeacon {
        final String protocol;
        final String beaconUuid;
        final Integer major;
        final Integer minor;

        ParsedBeacon(String protocol, String beaconUuid, Integer major, Integer minor) {
            this.protocol = protocol;
            this.beaconUuid = beaconUuid;
            this.major = major;
            this.minor = minor;
        }
    }

    private static ParsedBeacon parseSupportedBeacon(ScanRecord record) {
        // 1. iBeacon (Apple manufacturer ID 0x004C, prefix 0x02 0x15)
        byte[] appleMfg = record.getManufacturerSpecificData(0x004C);
        if (appleMfg != null && appleMfg.length >= 23 && appleMfg[0] == 0x02 && appleMfg[1] == 0x15) {
            String uuid = formatUuid(appleMfg, 2);
            int major = ((appleMfg[18] & 0xFF) << 8) | (appleMfg[19] & 0xFF);
            int minor = ((appleMfg[20] & 0xFF) << 8) | (appleMfg[21] & 0xFF);
            return new ParsedBeacon("ibeacon", uuid, major, minor);
        }

        // 2. Eddystone UID (Service UUID 0xFEAA, frame type 0x00; reject 0x30 EID)
        byte[] eddystone = record.getServiceData(EDDYSTONE_SERVICE_UUID);
        if (eddystone != null && eddystone.length >= 18 && eddystone[0] == 0x00) {
            String uidHex = formatUuid(eddystone, 2);
            return new ParsedBeacon("eddystone_uid", uidHex, null, null);
        }

        // 3. AltBeacon (Beacon code 0xBE 0xAC at bytes 0..1 of manufacturer data)
        SparseArray<byte[]> allMfg = record.getManufacturerSpecificData();
        if (allMfg != null) {
            for (int i = 0; i < allMfg.size(); i++) {
                byte[] data = allMfg.valueAt(i);
                if (data != null && data.length >= 24 && data[0] == (byte) 0xBE && data[1] == (byte) 0xAC) {
                    String uuid = formatUuid(data, 2);
                    int major = ((data[18] & 0xFF) << 8) | (data[19] & 0xFF);
                    int minor = ((data[20] & 0xFF) << 8) | (data[21] & 0xFF);
                    return new ParsedBeacon("altbeacon", uuid, major, minor);
                }
            }
        }

        return null;
    }

    private static String normalizeHexId(String value) {
        if (value == null) return "";
        return value.replace("-", "").trim().toLowerCase(Locale.US);
    }

    private void dispatchWithGatewayChallenge(
        JSONObject cfg,
        String eventType,
        double lat,
        double lng,
        double acc,
        android.bluetooth.BluetoothDevice device,
        String beaconId,
        String beaconUuid,
        Integer major,
        Integer minor,
        Integer rssi
    ) {
        JSONObject gate = cfg.optJSONObject("gate");
        boolean isTest = gate != null && gate.optBoolean("testMode", false);
        if (isTest) {
            enqueueAndFlush(cfg, eventType, lat, lng, acc, beaconUuid, major, minor, rssi, null);
            return;
        }

        networkExecutor.execute(() -> {
            String orgId = cfg.optString("organizationId", "");
            String branchId = cfg.optString("branchId", "");
            String userId = cfg.optString("userId", "");
            String challengeToken = null;

            if (!beaconId.isEmpty() && !userId.isEmpty()) {
                GateGatewayClient.GatewayProof proof = GateGatewayClient.performGattChallenge(
                    getApplicationContext(),
                    device,
                    orgId,
                    branchId,
                    beaconId,
                    userId,
                    eventType
                );
                if (proof != null) {
                    challengeToken = GateGatewayClient.exchangeProofForChallengeToken(
                        getApplicationContext(),
                        orgId,
                        branchId,
                        beaconId,
                        eventType,
                        proof
                    );
                }
            }

            if (challengeToken == null || challengeToken.isEmpty()) {
                // Non-test mode requires a real gateway-signed challengeToken or gateway HMAC proof.
                // Never fabricate proofs or submit untrusted client-only attendance events.
                mainHandler.post(this::stopSelf);
                return;
            }

            enqueueAndFlush(cfg, eventType, lat, lng, acc, beaconUuid, major, minor, rssi, challengeToken);
        });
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
        enqueueAndFlush(cfg, eventType, lat, lng, acc, beaconUuid, major, minor, rssi, null);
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
        Integer rssi,
        String challengeToken
    ) {
        try {
            JSONObject gate = cfg.optJSONObject("gate");
            String role = cfg.optString("actorRole", "member");
            int dwellSeconds = "entry".equals(eventType)
                ? (gate != null ? gate.optInt("entryDwellSeconds", 15) : 15)
                : (gate != null ? gate.optInt("exitDwellSeconds", 45) : 45);

            SimpleDateFormat iso = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
            iso.setTimeZone(TimeZone.getTimeZone("UTC"));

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
            payload.put("deviceId", GateConfigStore.getOrCreateDeviceId(getApplicationContext()));
            payload.put("eventOccurredAt", iso.format(new Date()));
            if (beaconUuid != null) payload.put("beaconUuid", beaconUuid);
            if (major != null) payload.put("beaconMajor", major);
            if (minor != null) payload.put("beaconMinor", minor);
            if (rssi != null) payload.put("bleRssi", rssi);
            if (challengeToken != null && !challengeToken.isEmpty()) {
                payload.put("challengeToken", challengeToken);
            }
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
            sb.append(String.format(Locale.US, "%02x", data[offset + i] & 0xFF));
            if (i == 3 || i == 5 || i == 7 || i == 9) sb.append('-');
        }
        return sb.toString();
    }

    private void ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "Gate Attendance",
                NotificationManager.IMPORTANCE_LOW
            );
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null) manager.createNotificationChannel(channel);
        }
    }

    @Override
    public void onDestroy() {
        stopBleScan();
        mainHandler.removeCallbacksAndMessages(null);
        networkExecutor.shutdown();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
