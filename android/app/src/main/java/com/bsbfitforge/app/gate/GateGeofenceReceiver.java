package com.bsbfitforge.app.gate;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import androidx.core.content.ContextCompat;
import com.google.android.gms.location.Geofence;
import com.google.android.gms.location.GeofencingEvent;

public class GateGeofenceReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        GeofencingEvent event = GeofencingEvent.fromIntent(intent);
        if (event == null || event.hasError()) {
            return;
        }

        int transition = event.getGeofenceTransition();
        String eventType;
        if (transition == Geofence.GEOFENCE_TRANSITION_ENTER || transition == Geofence.GEOFENCE_TRANSITION_DWELL) {
            eventType = "entry";
        } else if (transition == Geofence.GEOFENCE_TRANSITION_EXIT) {
            eventType = "exit";
        } else {
            return;
        }

        Intent serviceIntent = new Intent(context, GateMonitoringService.class);
        serviceIntent.setAction(GateMonitoringService.ACTION_VERIFY_TRANSITION);
        serviceIntent.putExtra(GateMonitoringService.EXTRA_EVENT_TYPE, eventType);
        if (event.getTriggeringLocation() != null) {
            serviceIntent.putExtra(GateMonitoringService.EXTRA_LAT, event.getTriggeringLocation().getLatitude());
            serviceIntent.putExtra(GateMonitoringService.EXTRA_LNG, event.getTriggeringLocation().getLongitude());
            serviceIntent.putExtra(GateMonitoringService.EXTRA_ACC, (double) event.getTriggeringLocation().getAccuracy());
        }
        ContextCompat.startForegroundService(context, serviceIntent);
    }
}
