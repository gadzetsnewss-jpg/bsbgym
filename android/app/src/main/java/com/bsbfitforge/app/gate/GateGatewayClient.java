package com.bsbfitforge.app.gate;

import android.Manifest;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothProfile;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import androidx.core.content.ContextCompat;
import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONObject;

/**
 * BSB-GATE-GATT-v1 Transport Adapter.
 *
 * Exchanges a fresh timestamp + unpredictable nonce with a physical BSB FitForge
 * BLE Gate Gateway over GATT, receives the gateway's HMAC-SHA256 proof (computed
 * inside the gateway using its protected gateway_signing_secret), and exchanges it
 * at POST /api/attendance/gate-challenge for a short-lived, user-bound challengeToken.
 *
 * Never stores gateway secrets or fabricates HMAC signatures on the client.
 */
public final class GateGatewayClient {
    public static final UUID SERVICE_UUID =
        UUID.fromString("6b736201-4669-7446-6f72-676174650001");
    public static final UUID CHAR_CHALLENGE_REQUEST_UUID =
        UUID.fromString("6b736202-4669-7446-6f72-676174650002");
    public static final UUID CHAR_CHALLENGE_PROOF_UUID =
        UUID.fromString("6b736203-4669-7446-6f72-676174650003");

    private static final long GATT_TIMEOUT_MS = 6000L;
    private static final SecureRandom SECURE_RANDOM = new SecureRandom();

    private GateGatewayClient() {}

    public static final class GatewayProof {
        public final String gatewayId;
        public final String timestamp;
        public final String nonce;
        public final String signature;

        public GatewayProof(String gatewayId, String timestamp, String nonce, String signature) {
            this.gatewayId = gatewayId;
            this.timestamp = timestamp;
            this.nonce = nonce;
            this.signature = signature;
        }
    }

    public static String generateNonce() {
        byte[] bytes = new byte[16];
        SECURE_RANDOM.nextBytes(bytes);
        StringBuilder sb = new StringBuilder(32);
        for (byte b : bytes) {
            sb.append(String.format(Locale.US, "%02x", b & 0xFF));
        }
        return sb.toString();
    }

    public static String formatIsoTimestampUtc(Date date) {
        SimpleDateFormat iso = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
        iso.setTimeZone(TimeZone.getTimeZone("UTC"));
        return iso.format(date);
    }

    /**
     * Attempts a BSB-GATE-GATT-v1 challenge-response exchange with the detected BLE device.
     * Returns null if the device is a passive beacon without the GATT challenge service.
     */
    public static GatewayProof performGattChallenge(
        Context context,
        BluetoothDevice device,
        String orgId,
        String branchId,
        String beaconId,
        String userId,
        String direction
    ) {
        if (device == null || userId == null || userId.isEmpty()) {
            return null;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.BLUETOOTH_CONNECT)
                != PackageManager.PERMISSION_GRANTED) {
            return null;
        }

        final String nonce = generateNonce();
        final String timestamp = formatIsoTimestampUtc(new Date());
        final CountDownLatch latch = new CountDownLatch(1);
        final AtomicReference<GatewayProof> proofRef = new AtomicReference<>(null);
        final AtomicReference<BluetoothGatt> gattRef = new AtomicReference<>(null);

        BluetoothGattCallback callback = new BluetoothGattCallback() {
            @Override
            public void onConnectionStateChange(BluetoothGatt gatt, int status, int newState) {
                if (status != BluetoothGatt.GATT_SUCCESS || newState == BluetoothProfile.STATE_DISCONNECTED) {
                    latch.countDown();
                    return;
                }
                if (newState == BluetoothProfile.STATE_CONNECTED) {
                    try {
                        gatt.discoverServices();
                    } catch (SecurityException e) {
                        latch.countDown();
                    }
                }
            }

            @Override
            public void onServicesDiscovered(BluetoothGatt gatt, int status) {
                if (status != BluetoothGatt.GATT_SUCCESS) {
                    latch.countDown();
                    return;
                }
                BluetoothGattService svc = gatt.getService(SERVICE_UUID);
                if (svc == null) {
                    latch.countDown();
                    return;
                }
                BluetoothGattCharacteristic reqChar = svc.getCharacteristic(CHAR_CHALLENGE_REQUEST_UUID);
                if (reqChar == null) {
                    latch.countDown();
                    return;
                }
                try {
                    JSONObject reqJson = new JSONObject();
                    reqJson.put("v", 1);
                    reqJson.put("orgId", orgId);
                    reqJson.put("branchId", branchId);
                    reqJson.put("beaconId", beaconId);
                    reqJson.put("userId", userId);
                    reqJson.put("direction", direction);
                    reqJson.put("timestamp", timestamp);
                    reqJson.put("nonce", nonce);

                    byte[] payload = reqJson.toString().getBytes(StandardCharsets.UTF_8);
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                        gatt.writeCharacteristic(
                            reqChar,
                            payload,
                            BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT
                        );
                    } else {
                        reqChar.setValue(payload);
                        reqChar.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
                        gatt.writeCharacteristic(reqChar);
                    }
                } catch (Exception e) {
                    latch.countDown();
                }
            }

            @Override
            public void onCharacteristicWrite(
                BluetoothGatt gatt,
                BluetoothGattCharacteristic characteristic,
                int status
            ) {
                if (status != BluetoothGatt.GATT_SUCCESS) {
                    latch.countDown();
                    return;
                }
                BluetoothGattService svc = gatt.getService(SERVICE_UUID);
                BluetoothGattCharacteristic proofChar =
                    svc != null ? svc.getCharacteristic(CHAR_CHALLENGE_PROOF_UUID) : null;
                if (proofChar == null) {
                    latch.countDown();
                    return;
                }
                try {
                    gatt.readCharacteristic(proofChar);
                } catch (SecurityException e) {
                    latch.countDown();
                }
            }

            @Override
            @SuppressWarnings("deprecation")
            public void onCharacteristicRead(
                BluetoothGatt gatt,
                BluetoothGattCharacteristic characteristic,
                int status
            ) {
                handleProofBytes(status, characteristic.getValue());
            }

            @Override
            public void onCharacteristicRead(
                BluetoothGatt gatt,
                BluetoothGattCharacteristic characteristic,
                byte[] value,
                int status
            ) {
                handleProofBytes(status, value);
            }

            private void handleProofBytes(int status, byte[] value) {
                if (status == BluetoothGatt.GATT_SUCCESS && value != null && value.length > 0) {
                    try {
                        JSONObject json = new JSONObject(new String(value, StandardCharsets.UTF_8));
                        String gwId = json.optString("gatewayId", "");
                        String ts = json.optString("timestamp", timestamp);
                        String resNonce = json.optString("nonce", nonce);
                        String sig = json.optString("signature", "");
                        if (!gwId.isEmpty() && !sig.isEmpty()) {
                            proofRef.set(new GatewayProof(gwId, ts, resNonce, sig));
                        }
                    } catch (Exception ignored) {
                    }
                }
                latch.countDown();
            }
        };

        try {
            BluetoothGatt gatt = device.connectGatt(context, false, callback, BluetoothDevice.TRANSPORT_LE);
            gattRef.set(gatt);
            latch.await(GATT_TIMEOUT_MS, TimeUnit.MILLISECONDS);
        } catch (Exception ignored) {
        } finally {
            BluetoothGatt gatt = gattRef.get();
            if (gatt != null) {
                try {
                    gatt.disconnect();
                    gatt.close();
                } catch (Exception ignored) {
                }
            }
        }

        return proofRef.get();
    }

    /**
     * Exchanges a real physical-gateway HMAC proof for a short-lived user-bound challengeToken
     * via POST /api/attendance/gate-challenge.
     */
    public static String exchangeProofForChallengeToken(
        Context context,
        String orgId,
        String branchId,
        String beaconId,
        String direction,
        GatewayProof proof
    ) {
        if (proof == null) return null;
        String serverUrl = GateConfigStore.getServerUrl(context);
        String accessToken = GateConfigStore.getAccessToken(context);
        if (serverUrl.isEmpty() || accessToken.isEmpty()) {
            return null;
        }

        HttpURLConnection conn = null;
        try {
            String endpoint = serverUrl.replaceAll("/+$", "") + "/api/attendance/gate-challenge";
            URL url = new URL(endpoint);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(10000);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
            conn.setRequestProperty("Authorization", "Bearer " + accessToken);

            JSONObject body = new JSONObject();
            body.put("organizationId", orgId);
            body.put("branchId", branchId);
            body.put("beaconId", beaconId);
            body.put("expectedDirection", direction);
            body.put("gatewayId", proof.gatewayId);
            body.put("gatewayTimestamp", proof.timestamp);
            body.put("gatewayNonce", proof.nonce);
            body.put("gatewaySignature", proof.signature);

            byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(bytes);
            }

            int code = conn.getResponseCode();
            if (code >= 200 && code < 300) {
                String respBody = readStream(conn.getInputStream());
                JSONObject json = new JSONObject(respBody);
                String token = json.optString("challengeToken", "");
                return token.isEmpty() ? null : token;
            }
            return null;
        } catch (Exception e) {
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static String readStream(InputStream stream) {
        if (stream == null) return "";
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = reader.readLine()) != null) {
                sb.append(line);
                if (sb.length() > 8192) break;
            }
            return sb.toString();
        } catch (Exception e) {
            return "";
        }
    }
}
