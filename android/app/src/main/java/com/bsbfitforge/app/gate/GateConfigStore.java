package com.bsbfitforge.app.gate;

import android.content.Context;
import android.content.SharedPreferences;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

public final class GateConfigStore {
    private static final String PREFS_NAME = "bsb_fitforge_gate_store";
    private static final String KEY_CONFIG = "gate_config_json";
    private static final String KEY_ACCESS_TOKEN = "supabase_access_token";
    private static final String KEY_SERVER_URL = "server_url";

    private GateConfigStore() {}

    private static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    public static void saveConfig(Context context, JSONObject config, String serverUrl, String accessToken) {
        SharedPreferences.Editor editor = prefs(context).edit();
        editor.putString(KEY_CONFIG, config.toString());
        if (serverUrl != null && !serverUrl.isEmpty()) {
            editor.putString(KEY_SERVER_URL, serverUrl);
        }
        if (accessToken != null && !accessToken.isEmpty()) {
            editor.putString(KEY_ACCESS_TOKEN, accessToken);
        }
        editor.apply();
    }

    public static JSONObject loadConfig(Context context) {
        String raw = prefs(context).getString(KEY_CONFIG, null);
        if (raw == null || raw.isEmpty()) return null;
        try {
            return new JSONObject(raw);
        } catch (JSONException e) {
            return null;
        }
    }

    public static String getServerUrl(Context context) {
        return prefs(context).getString(KEY_SERVER_URL, "");
    }

    public static String getAccessToken(Context context) {
        return prefs(context).getString(KEY_ACCESS_TOKEN, "");
    }

    public static JSONArray getBeacons(Context context) {
        JSONObject cfg = loadConfig(context);
        if (cfg == null) return new JSONArray();
        JSONArray arr = cfg.optJSONArray("beacons");
        return arr != null ? arr : new JSONArray();
    }

    public static void clear(Context context) {
        prefs(context).edit()
            .remove(KEY_CONFIG)
            .remove(KEY_ACCESS_TOKEN)
            .apply();
    }
}
