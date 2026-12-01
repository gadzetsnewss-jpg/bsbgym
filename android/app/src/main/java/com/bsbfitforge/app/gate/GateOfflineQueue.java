package com.bsbfitforge.app.gate;

import android.content.Context;
import android.content.SharedPreferences;
import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Persistent offline attendance queue backed by SharedPreferences.
 * Preserves idempotency keys across process restarts and follows the /api/attendance/gate-event
 * HTTP contract:
 *  - HTTP 200 (accepted, duplicate, test_only, or terminal result.status == "rejected"): remove event.
 *  - HTTP 401: genuine authentication failure -> purge stored access token and stop flushing.
 *  - HTTP 403: authorization failure -> remove affected event WITHOUT purging valid credentials.
 *  - HTTP 429 / 503 / 5xx / network error (-1): retain event and increment retryCount.
 *  - Other 4xx (400, 404, 409, 413, 415, 422): terminal validation rejection -> remove event.
 */
public final class GateOfflineQueue {
    private static final String PREFS_NAME = "bsb_fitforge_gate_queue";
    private static final String KEY_EVENTS = "pending_gate_events";
    private static final int MAX_QUEUE_SIZE = 50;
    private static final int MAX_RETRY_COUNT = 5;
    private static final long MAX_EVENT_AGE_MS = 15L * 60L * 1000L;

    private GateOfflineQueue() {}

    private static final class HttpResult {
        final int statusCode;
        final String body;

        HttpResult(int statusCode, String body) {
            this.statusCode = statusCode;
            this.body = body;
        }
    }

    private static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    public static synchronized void clear(Context context) {
        prefs(context).edit().remove(KEY_EVENTS).apply();
    }

    public static synchronized void enqueue(Context context, JSONObject payload) {
        JSONArray queue = loadQueue(context);
        if (queue.length() >= MAX_QUEUE_SIZE) {
            JSONArray trimmed = new JSONArray();
            for (int i = 1; i < queue.length(); i++) {
                trimmed.put(queue.opt(i));
            }
            queue = trimmed;
        }
        try {
            if (!payload.has("queuedAtMs")) {
                payload.put("queuedAtMs", System.currentTimeMillis());
            }
            if (!payload.has("retryCount")) {
                payload.put("retryCount", 0);
            }
        } catch (JSONException ignored) {
        }
        queue.put(payload);
        prefs(context).edit().putString(KEY_EVENTS, queue.toString()).apply();
    }

    public static synchronized JSONArray loadQueue(Context context) {
        String raw = prefs(context).getString(KEY_EVENTS, "[]");
        try {
            return new JSONArray(raw);
        } catch (JSONException e) {
            return new JSONArray();
        }
    }

    public static synchronized int flush(Context context) {
        String serverUrl = GateConfigStore.getServerUrl(context);
        String accessToken = GateConfigStore.getAccessToken(context);
        if (serverUrl.isEmpty() || accessToken.isEmpty()) {
            return 0;
        }

        JSONArray queue = loadQueue(context);
        if (queue.length() == 0) return 0;

        long now = System.currentTimeMillis();
        JSONArray remaining = new JSONArray();
        int processedCount = 0;

        for (int i = 0; i < queue.length(); i++) {
            JSONObject item = queue.optJSONObject(i);
            if (item == null) continue;

            long queuedAt = item.optLong("queuedAtMs", now);
            int retries = item.optInt("retryCount", 0);
            if (now - queuedAt > MAX_EVENT_AGE_MS || retries >= MAX_RETRY_COUNT) {
                continue;
            }

            JSONObject outbound = new JSONObject();
            try {
                java.util.Iterator<String> keys = item.keys();
                while (keys.hasNext()) {
                    String k = keys.next();
                    if (!"queuedAtMs".equals(k) && !"retryCount".equals(k)) {
                        outbound.put(k, item.get(k));
                    }
                }
            } catch (JSONException e) {
                continue;
            }

            HttpResult res = postEvent(serverUrl, accessToken, outbound);
            int status = res.statusCode;

            if (status >= 200 && status < 300) {
                // HTTP 200 with result.status = accepted, duplicate, test_only, or rejected is terminal.
                String resultStatus = extractResultStatus(res.body);
                if (!"rejected".equals(resultStatus)) {
                    processedCount++;
                }
            } else if (status == 401) {
                // Genuine authentication failure: purge stored access token and keep remaining events
                GateConfigStore.clearAccessToken(context);
                remaining.put(item);
                for (int j = i + 1; j < queue.length(); j++) {
                    JSONObject tail = queue.optJSONObject(j);
                    if (tail != null) remaining.put(tail);
                }
                break;
            } else if (status == 403) {
                // Authorization failure: remove affected event WITHOUT deleting valid session credentials
            } else if (status == 429 || status == 503 || status == -1 || status >= 500) {
                // Transient network, rate-limit, or server availability error: retry
                try {
                    item.put("retryCount", retries + 1);
                } catch (JSONException ignored) {
                }
                remaining.put(item);
            } else {
                // Terminal 4xx validation/payload rejection (400, 404, 409, 413, 415, 422): drop event
            }
        }

        prefs(context).edit().putString(KEY_EVENTS, remaining.toString()).apply();
        return processedCount;
    }

    private static String extractResultStatus(String body) {
        if (body == null || body.isEmpty()) return "";
        try {
            JSONObject root = new JSONObject(body);
            JSONObject result = root.optJSONObject("result");
            if (result != null) {
                return result.optString("status", "");
            }
        } catch (JSONException ignored) {
        }
        return "";
    }

    private static HttpResult postEvent(String serverUrl, String accessToken, JSONObject payload) {
        HttpURLConnection conn = null;
        try {
            String endpoint = serverUrl.replaceAll("/+$", "") + "/api/attendance/gate-event";
            URL url = new URL(endpoint);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(10000);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
            conn.setRequestProperty("Authorization", "Bearer " + accessToken);

            byte[] bytes = payload.toString().getBytes(StandardCharsets.UTF_8);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(bytes);
            }
            int code = conn.getResponseCode();
            String body = readResponseBody(code >= 400 ? conn.getErrorStream() : conn.getInputStream());
            return new HttpResult(code, body);
        } catch (Exception e) {
            return new HttpResult(-1, "");
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static String readResponseBody(InputStream stream) {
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
