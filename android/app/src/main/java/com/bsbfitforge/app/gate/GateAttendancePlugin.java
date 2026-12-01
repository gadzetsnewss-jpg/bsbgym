package com.bsbfitforge.app.gate;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.PendingIntent;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.location.Geofence;
import com.google.android.gms.location.GeofencingClient;
import com.google.android.gms.location.GeofencingRequest;
import com.google.android.gms.location.LocationServices;
import org.json.JSONObject;

@CapacitorPlugin(name = "GateAttendancePlugin")
public class GateAttendancePlugin extends Plugin {
    private static final int REQ_CODE_PERMISSIONS = 4702;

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

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            ActivityCompat.requestPermissions(
                getActivity(),
                new String[] {
                    Manifest.permission.ACCESS_FINE_LOCATION,
                    Manifest.permission.BLUETOOTH_SCAN,
                    Manifest.permission.BLUETOOTH_CONNECT
                },
                REQ_CODE_PERMISSIONS
            );
        } else {
            ActivityCompat.requestPermissions(
                getActivity(),
                new String[] { Manifest.permission.ACCESS_FINE_LOCATION },
                REQ_CODE_PERMISSIONS
            );
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q &&
            ContextCompat.checkSelfPermission(getContext(), Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED &&
            ContextCompat.checkSelfPermission(getContext(), Manifest.permission.ACCESS_BACKGROUND_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(
                getActivity(),
                new String[] { Manifest.permission.ACCESS_BACKGROUND_LOCATION },
                REQ_CODE_PERMISSIONS + 1
            );
        }

        call.resolve(buildPermissionStatus(getContext()));
    }

    @PluginMethod
    public void configureMonitoring(PluginCall call) {
        JSObject data = call.getData();
        String serverUrl = data.optString("serverUrl", "");
        String accessToken = data.optString("accessToken", "");

        GateConfigStore.saveConfig(getContext(), data, serverUrl, accessToken);
        boolean registered = registerGeofenceFromConfig(getContext(), data);

        JSObject ret = new JSObject();
        ret.put("active", registered);
        call.resolve(ret);
    }

    @PluginMethod
    public void stopMonitoring(PluginCall call) {
        GeofencingClient client = LocationServices.getGeofencingClient(getContext());
        client.removeGeofences(getGeofencePendingIntent(getContext()));
        GateConfigStore.clear(getContext());
        GateOfflineQueue.clear(getContext());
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
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            return false;
        }
        JSONObject gate = cfg.optJSONObject("gate");
        if (gate == null || !gate.optBoolean("autoAttendanceEnabled", false)) {
            return false;
        }
        double lat = gate.optDouble("latitude", Double.NaN);
        double lng = gate.optDouble("longitude", Double.NaN);
        float radius = (float) gate.optDouble("geofenceRadiusM", 100.0);
        int entryDwellMs = gate.optInt("entryDwellSeconds", 15) * 1000;
        String branchId = cfg.optString("branchId", "branch-gate");

        if (Double.isNaN(lat) || Double.isNaN(lng)) {
            return false;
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

        GeofencingRequest request = new GeofencingRequest.Builder()
            .setInitialTrigger(GeofencingRequest.INITIAL_TRIGGER_ENTER)
            .addGeofence(geofence)
            .build();

        GeofencingClient client = LocationServices.getGeofencingClient(context);
        client.addGeofences(request, getGeofencePendingIntent(context));
        return true;
    }

    private static PendingIntent getGeofencePendingIntent(Context context) {
        Intent intent = new Intent(context, GateGeofenceReceiver.class);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            flags |= PendingIntent.FLAG_MUTABLE;
        }
        return PendingIntent.getBroadcast(context, 4700, intent, flags);
    }

    private static JSObject buildPermissionStatus(Context context) {
        boolean fine = ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        boolean bg = Build.VERSION.SDK_INT < Build.VERSION_CODES.Q ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_BACKGROUND_LOCATION) == PackageManager.PERMISSION_GRANTED;

        boolean bleGranted;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            bleGranted = ContextCompat.checkSelfPermission(context, Manifest.permission.BLUETOOTH_SCAN) == PackageManager.PERMISSION_GRANTED;
        } else {
            BluetoothManager bm = (BluetoothManager) context.getSystemService(Context.BLUETOOTH_SERVICE);
            BluetoothAdapter adapter = bm != null ? bm.getAdapter() : null;
            bleGranted = adapter != null && adapter.isEnabled();
        }

        JSObject status = new JSObject();
        status.put("location", fine ? "granted" : "prompt");
        status.put("backgroundLocation", bg ? "granted" : "prompt");
        status.put("bluetooth", bleGranted ? "granted" : "prompt");
        return status;
    }
}
