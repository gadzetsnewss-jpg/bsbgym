package com.bsbfitforge.app.gate;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.PendingIntent;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.google.android.gms.location.Geofence;
import com.google.android.gms.location.GeofencingClient;
import com.google.android.gms.location.GeofencingRequest;
import com.google.android.gms.location.LocationServices;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONObject;

@CapacitorPlugin(
    name = "GateAttendancePlugin",
    permissions = {
        @Permission(
            alias = "location",
            strings = {
                Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.ACCESS_COARSE_LOCATION
            }
        ),
        @Permission(
            alias = "backgroundLocation",
            strings = { Manifest.permission.ACCESS_BACKGROUND_LOCATION }
        ),
        @Permission(
            alias = "bluetooth",
            strings = {
                Manifest.permission.BLUETOOTH_SCAN,
                Manifest.permission.BLUETOOTH_CONNECT
            }
        ),
        @Permission(
            alias = "notifications",
            strings = { Manifest.permission.POST_NOTIFICATIONS }
        )
    }
)
public class GateAttendancePlugin extends Plugin {
    private static final String PERM_PREFS = "bsb_fitforge_perm_prefs";
    private static final String KEY_FOREGROUND_REQUESTED = "fg_requested";
    private static final String KEY_BACKGROUND_REQUESTED = "bg_requested";

    @PluginMethod
    public void checkPermissions(PluginCall call) {
        call.resolve(buildPermissionStatus(getContext()));
    }

    @PluginMethod
    public void requestPermissions(PluginCall call) {
        if (getActivity() == null) {
            call.resolve(buildPermissionStatus(getContext()));
            return;
        }

        List<String> aliasesToRequest = new ArrayList<>();
        if (!hasFineLocation(getContext())) {
            aliasesToRequest.add("location");
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !hasBluetoothScan(getContext())) {
            aliasesToRequest.add("bluetooth");
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && !hasNotifications(getContext())) {
            aliasesToRequest.add("notifications");
        }

        if (!aliasesToRequest.isEmpty()) {
            markRequested(getContext(), KEY_FOREGROUND_REQUESTED);
            requestPermissionForAliases(
                aliasesToRequest.toArray(new String[0]),
                call,
                "onForegroundPermissionsResult"
            );
            return;
        }

        // Foreground location already granted; check Android 10+ background location separately
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && !hasBackgroundLocation(getContext())) {
            markRequested(getContext(), KEY_BACKGROUND_REQUESTED);
            requestPermissionForAliases(
                new String[] { "backgroundLocation" },
                call,
                "onBackgroundLocationResult"
            );
            return;
        }

        call.resolve(buildPermissionStatus(getContext()));
    }

    @PermissionCallback
    private void onForegroundPermissionsResult(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q &&
            hasFineLocation(getContext()) &&
            !hasBackgroundLocation(getContext()) &&
            !wasRequested(getContext(), KEY_BACKGROUND_REQUESTED)) {
            markRequested(getContext(), KEY_BACKGROUND_REQUESTED);
            requestPermissionForAliases(
                new String[] { "backgroundLocation" },
                call,
                "onBackgroundLocationResult"
            );
            return;
        }
        call.resolve(buildPermissionStatus(getContext()));
    }

    @PermissionCallback
    private void onBackgroundLocationResult(PluginCall call) {
        call.resolve(buildPermissionStatus(getContext()));
    }

    @PluginMethod
    public void openAppSettings(PluginCall call) {
        if (getActivity() == null) {
            call.reject("Activity unavailable");
            return;
        }
        Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
        intent.setData(Uri.fromParts("package", getContext().getPackageName(), null));
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(intent);
        call.resolve();
    }

    @PluginMethod
    public void configureMonitoring(PluginCall call) {
        JSObject data = call.getData();
        String serverUrl = data.optString("serverUrl", "");
        String accessToken = data.optString("accessToken", "");

        GateConfigStore.saveConfig(getContext(), data, serverUrl, accessToken);

        GeofencingClient client = LocationServices.getGeofencingClient(getContext());
        PendingIntent pendingIntent = getGeofencePendingIntent(getContext());

        // Remove any existing geofences first to avoid duplicate registrations or stale disabled configs
        client.removeGeofences(pendingIntent).addOnCompleteListener(removeTask -> {
            JSONObject gate = data.optJSONObject("gate");
            if (gate == null || !gate.optBoolean("autoAttendanceEnabled", false)) {
                JSObject ret = new JSObject();
                ret.put("active", false);
                call.resolve(ret);
                return;
            }

            if (!hasFineLocation(getContext())) {
                JSObject ret = new JSObject();
                ret.put("active", false);
                ret.put("reason", "Location permission required");
                call.resolve(ret);
                return;
            }

            GeofencingRequest request = buildGeofencingRequest(data);
            if (request == null) {
                JSObject ret = new JSObject();
                ret.put("active", false);
                ret.put("reason", "Branch gate coordinates are not configured");
                call.resolve(ret);
                return;
            }

            try {
                client.addGeofences(request, pendingIntent)
                    .addOnSuccessListener(unused -> {
                        JSObject ret = new JSObject();
                        ret.put("active", true);
                        call.resolve(ret);
                    })
                    .addOnFailureListener(err -> {
                        JSObject ret = new JSObject();
                        ret.put("active", false);
                        ret.put("reason", err.getMessage() != null ? err.getMessage() : "Geofence registration failed");
                        call.resolve(ret);
                    });
            } catch (SecurityException secEx) {
                JSObject ret = new JSObject();
                ret.put("active", false);
                ret.put("reason", "Location permission denied");
                call.resolve(ret);
            }
        });
    }

    @PluginMethod
    public void stopMonitoring(PluginCall call) {
        GeofencingClient client = LocationServices.getGeofencingClient(getContext());
        client.removeGeofences(getGeofencePendingIntent(getContext()));
        getContext().stopService(new Intent(getContext(), GateMonitoringService.class));
        GateConfigStore.clear(getContext());
        GateOfflineQueue.clear(getContext());
        GateMonitoringService.clearDebounce(getContext());
        call.resolve();
    }

    @PluginMethod
    public void flushOfflineQueue(PluginCall call) {
        int sent = GateOfflineQueue.flush(getContext());
        JSObject ret = new JSObject();
        ret.put("flushed", sent);
        call.resolve(ret);
    }

    @SuppressLint("MissingPermission")
    public static boolean registerGeofenceFromConfig(Context context, JSONObject cfg) {
        if (!hasFineLocation(context)) {
            return false;
        }
        GeofencingRequest request = buildGeofencingRequest(cfg);
        if (request == null) {
            return false;
        }
        GeofencingClient client = LocationServices.getGeofencingClient(context);
        PendingIntent pendingIntent = getGeofencePendingIntent(context);
        client.removeGeofences(pendingIntent).addOnCompleteListener(task -> {
            try {
                client.addGeofences(request, pendingIntent);
            } catch (SecurityException ignored) {
            }
        });
        return true;
    }

    private static GeofencingRequest buildGeofencingRequest(JSONObject cfg) {
        if (cfg == null) return null;
        JSONObject gate = cfg.optJSONObject("gate");
        if (gate == null || !gate.optBoolean("autoAttendanceEnabled", false)) {
            return null;
        }
        double lat = gate.optDouble("latitude", Double.NaN);
        double lng = gate.optDouble("longitude", Double.NaN);
        float radius = (float) Math.max(20.0, gate.optDouble("geofenceRadiusM", 100.0));
        int entryDwellMs = Math.max(0, gate.optInt("entryDwellSeconds", 15)) * 1000;
        String branchId = cfg.optString("branchId", "branch-gate");

        if (Double.isNaN(lat) || Double.isNaN(lng)) {
            return null;
        }

        Geofence geofence = new Geofence.Builder()
            .setRequestId(branchId)
            .setCircularRegion(lat, lng, radius)
            .setExpirationDuration(Geofence.NEVER_EXPIRE)
            .setLoiteringDelay(entryDwellMs)
            .setTransitionTypes(
                Geofence.GEOFENCE_TRANSITION_ENTER |
                Geofence.GEOFENCE_TRANSITION_DWELL |
                Geofence.GEOFENCE_TRANSITION_EXIT
            )
            .build();

        return new GeofencingRequest.Builder()
            .setInitialTrigger(GeofencingRequest.INITIAL_TRIGGER_ENTER)
            .addGeofence(geofence)
            .build();
    }

    private static PendingIntent getGeofencePendingIntent(Context context) {
        Intent intent = new Intent(context, GateGeofenceReceiver.class);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            flags |= PendingIntent.FLAG_MUTABLE;
        }
        return PendingIntent.getBroadcast(context, 4700, intent, flags);
    }

    private static boolean hasFineLocation(Context context) {
        return ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION)
            == PackageManager.PERMISSION_GRANTED;
    }

    private static boolean hasBackgroundLocation(Context context) {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.Q ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_BACKGROUND_LOCATION)
                == PackageManager.PERMISSION_GRANTED;
    }

    private static boolean hasBluetoothScan(Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            return ContextCompat.checkSelfPermission(context, Manifest.permission.BLUETOOTH_SCAN)
                == PackageManager.PERMISSION_GRANTED
                && ContextCompat.checkSelfPermission(context, Manifest.permission.BLUETOOTH_CONNECT)
                == PackageManager.PERMISSION_GRANTED;
        }
        return true;
    }

    private static boolean hasNotifications(Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS)
                == PackageManager.PERMISSION_GRANTED;
        }
        return true;
    }

    private static void markRequested(Context context, String key) {
        SharedPreferences p = context.getApplicationContext().getSharedPreferences(PERM_PREFS, Context.MODE_PRIVATE);
        p.edit().putBoolean(key, true).apply();
    }

    private static boolean wasRequested(Context context, String key) {
        SharedPreferences p = context.getApplicationContext().getSharedPreferences(PERM_PREFS, Context.MODE_PRIVATE);
        return p.getBoolean(key, false);
    }

    private static JSObject buildPermissionStatus(Context context) {
        boolean fine = hasFineLocation(context);
        boolean bg = hasBackgroundLocation(context);
        boolean fgReq = wasRequested(context, KEY_FOREGROUND_REQUESTED);
        boolean bgReq = wasRequested(context, KEY_BACKGROUND_REQUESTED);

        String bluetoothState;
        BluetoothManager bm = (BluetoothManager) context.getSystemService(Context.BLUETOOTH_SERVICE);
        BluetoothAdapter adapter = bm != null ? bm.getAdapter() : null;
        if (adapter == null) {
            bluetoothState = "unavailable";
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            bluetoothState = hasBluetoothScan(context)
                ? (adapter.isEnabled() ? "granted" : "prompt")
                : (fgReq ? "denied" : "prompt");
        } else {
            bluetoothState = adapter.isEnabled() ? "granted" : "prompt";
        }

        String notificationsState = hasNotifications(context)
            ? "granted"
            : (fgReq ? "denied" : "prompt");

        JSObject status = new JSObject();
        status.put("location", fine ? "granted" : (fgReq ? "denied" : "prompt"));
        status.put("backgroundLocation", bg ? "granted" : (bgReq ? "denied" : "prompt"));
        status.put("bluetooth", bluetoothState);
        status.put("notifications", notificationsState);
        return status;
    }
}
