package com.bsbfitforge.app.gate;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.UUID;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Persists branch gate configuration and sensitive Supabase session access tokens
 * using Android Keystore-backed AES-256-GCM encryption.
 */
public final class GateConfigStore {
    private static final String PREFS_NAME = "bsb_fitforge_gate_store";
    private static final String KEY_CONFIG = "gate_config_json";
    private static final String KEY_ACCESS_TOKEN_ENC = "supabase_access_token_enc";
    private static final String KEY_LEGACY_ACCESS_TOKEN = "supabase_access_token";
    private static final String KEY_SERVER_URL = "server_url";
    private static final String KEY_DEVICE_ID = "app_device_id";
    private static final String KEYSTORE_PROVIDER = "AndroidKeyStore";
    private static final String KEY_ALIAS = "bsb_fitforge_gate_aes_v1";
    private static final int GCM_TAG_BITS = 128;

    private GateConfigStore() {}

    private static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    public static synchronized void saveConfig(
        Context context,
        JSONObject config,
        String serverUrl,
        String accessToken
    ) {
        SharedPreferences.Editor editor = prefs(context).edit();
        editor.putString(KEY_CONFIG, config.toString());
        if (serverUrl != null && !serverUrl.isEmpty()) {
            editor.putString(KEY_SERVER_URL, serverUrl);
        }
        if (accessToken != null && !accessToken.isEmpty()) {
            String encrypted = encryptString(accessToken);
            if (encrypted != null) {
                editor.putString(KEY_ACCESS_TOKEN_ENC, encrypted);
                editor.remove(KEY_LEGACY_ACCESS_TOKEN);
            }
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

    public static synchronized String getAccessToken(Context context) {
        SharedPreferences p = prefs(context);
        String enc = p.getString(KEY_ACCESS_TOKEN_ENC, null);
        if (enc != null && !enc.isEmpty()) {
            String decrypted = decryptString(enc);
            if (decrypted != null) {
                return decrypted;
            }
        }
        // Migrate any legacy plaintext token into Keystore-encrypted storage if present
        String legacy = p.getString(KEY_LEGACY_ACCESS_TOKEN, "");
        if (legacy != null && !legacy.isEmpty()) {
            String migrated = encryptString(legacy);
            if (migrated != null) {
                p.edit()
                    .putString(KEY_ACCESS_TOKEN_ENC, migrated)
                    .remove(KEY_LEGACY_ACCESS_TOKEN)
                    .apply();
            }
            return legacy;
        }
        return "";
    }

    public static synchronized String getOrCreateDeviceId(Context context) {
        SharedPreferences p = prefs(context);
        String existing = p.getString(KEY_DEVICE_ID, "");
        if (existing != null && !existing.isEmpty()) {
            return existing;
        }
        String created = "android-" + UUID.randomUUID().toString();
        p.edit().putString(KEY_DEVICE_ID, created).apply();
        return created;
    }

    public static JSONArray getBeacons(Context context) {
        JSONObject cfg = loadConfig(context);
        if (cfg == null) return new JSONArray();
        JSONArray arr = cfg.optJSONArray("beacons");
        return arr != null ? arr : new JSONArray();
    }

    public static synchronized void clearAccessToken(Context context) {
        prefs(context).edit()
            .remove(KEY_ACCESS_TOKEN_ENC)
            .remove(KEY_LEGACY_ACCESS_TOKEN)
            .apply();
    }

    public static synchronized void clear(Context context) {
        prefs(context).edit()
            .remove(KEY_CONFIG)
            .remove(KEY_ACCESS_TOKEN_ENC)
            .remove(KEY_LEGACY_ACCESS_TOKEN)
            .apply();
    }

    private static SecretKey getOrCreateKey() throws Exception {
        KeyStore keyStore = KeyStore.getInstance(KEYSTORE_PROVIDER);
        keyStore.load(null);
        KeyStore.Entry existing = keyStore.getEntry(KEY_ALIAS, null);
        if (existing instanceof KeyStore.SecretKeyEntry) {
            return ((KeyStore.SecretKeyEntry) existing).getSecretKey();
        }

        KeyGenerator keyGenerator = KeyGenerator.getInstance(
            KeyProperties.KEY_ALGORITHM_AES,
            KEYSTORE_PROVIDER
        );
        KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build();
        keyGenerator.init(spec);
        return keyGenerator.generateKey();
    }

    private static String encryptString(String plaintext) {
        try {
            SecretKey key = getOrCreateKey();
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key);
            byte[] iv = cipher.getIV();
            byte[] ciphertext = cipher.doFinal(plaintext.getBytes(StandardCharsets.UTF_8));
            return Base64.encodeToString(iv, Base64.NO_WRAP)
                + ":"
                + Base64.encodeToString(ciphertext, Base64.NO_WRAP);
        } catch (Exception e) {
            return null;
        }
    }

    private static String decryptString(String encoded) {
        try {
            String[] parts = encoded.split(":", 2);
            if (parts.length != 2) return null;
            byte[] iv = Base64.decode(parts[0], Base64.NO_WRAP);
            byte[] ciphertext = Base64.decode(parts[1], Base64.NO_WRAP);
            SecretKey key = getOrCreateKey();
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(GCM_TAG_BITS, iv));
            byte[] plainBytes = cipher.doFinal(ciphertext);
            return new String(plainBytes, StandardCharsets.UTF_8);
        } catch (Exception e) {
            return null;
        }
    }
}
