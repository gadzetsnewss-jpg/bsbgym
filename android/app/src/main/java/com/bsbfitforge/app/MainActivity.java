package com.bsbfitforge.app;

import android.os.Bundle;
import com.bsbfitforge.app.gate.GateAttendancePlugin;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(GateAttendancePlugin.class);
        super.onCreate(savedInstanceState);
    }
}
