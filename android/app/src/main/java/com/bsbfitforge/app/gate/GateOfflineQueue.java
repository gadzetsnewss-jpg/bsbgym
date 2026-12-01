package com.bsbfitforge.app.gate;

import android.content.Context;
import android.content.SharedPreferences;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

public final class GateOfflineQueue {
    private static final String PREFS_NAME = "bsb_fitforge_gate_queue";
    private static final String KEY_EVENTS = "pending_gate_events";
    private static final int MAX_QUEUE_SIZE = 50;
    private static final int MAX_RETRY_COUNT = 5;
    private static final long MAX_EVENT_AGE_MS = 15L * 60L * 1000L;

    private GateOfflineQueue() {}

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
        int sentCount = 0;

        for (int i = 0; i < queue.length(); i++) {
            JSONObject item = queue.optJSONObject(i);
            if (item == null) continue;

            long queuedAt = item.optLong("queuedAtMs", now);
            int retries = item.optInt("retryCount", 0);
            if (now - queuedAt > MAX_EVENT_AGE_MS || retries >= MAX_RETRY_COUNT) {
                // Drop stale or max-retried events to prevent infinite retry loops or stale state reversal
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

            int status = postEvent(serverUrl, accessToken, outbound);
            if (status >= 200 && status < 300) {
                sentCount++;
            } else if (status == 401 || status == 403) {
                // Expired or revoked session: clear stored token and stop retrying
                GateConfigStore.clear(context);
                break;
            } else if (status == 400 || status == 413) {
                // Permanent validation rejection: drop from queue
            } else {
                try {
                    item.put("retryCount", retries + 1);
                } catch (JSONException ignored) {
                }
                remaining.put(item);
            }
        }

        prefs(context).edit().putString(KEY_EVENTS, remaining.toString()).apply();
        return sentCount;
    }

    private static int postEvent(String serverUrl, String accessToken, JSONObject payload) {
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
            return conn.getResponseCode();
        } catch (Exception e) {
            return -1;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }
}
