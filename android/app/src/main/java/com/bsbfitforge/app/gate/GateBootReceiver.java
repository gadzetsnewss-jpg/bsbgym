package com.bsbfitforge.app.gate;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import androidx.core.content.ContextCompat;
import org.json.JSONObject;

public class GateBootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent != null ? intent.getAction() : null;
        if (!Intent.ACTION_BOOT_COMPLETED.equals(action) && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            return;
        }

        JSONObject cfg = GateConfigStore.loadConfig(context);
        if (cfg == null) return;

        GateAttendancePlugin.registerGeofenceFromConfig(context, cfg);

        if (GateOfflineQueue.loadQueue(context).length() > 0) {
            Intent flushIntent = new Intent(context, GateMonitoringService.class);
            flushIntent.setAction(GateMonitoringService.ACTION_FLUSH_QUEUE);
            ContextCompat.startForegroundService(context, flushIntent);
        }
    }
}
