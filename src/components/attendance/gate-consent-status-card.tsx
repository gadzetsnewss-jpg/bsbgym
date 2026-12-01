"use client";

import * as React from "react";
import { Bluetooth, MapPin, ShieldAlert, Smartphone, CheckCircle2, Info } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  getNativeGateCapabilities,
  getGateAutoConsent,
  setGateAutoConsent,
  checkNativeGatePermissions,
  requestNativeGatePermissions,
  type NativePermissionStatus,
} from "@/lib/attendance/native-gate-bridge";

export function GateConsentAndStatusCard({ role }: { role: "member" | "trainer" }) {
  const [capabilities, setCapabilities] = React.useState(() => getNativeGateCapabilities());
  const [consentGranted, setConsentGranted] = React.useState(false);
  const [permissions, setPermissions] = React.useState<NativePermissionStatus>({
    location: "unavailable",
    backgroundLocation: "unavailable",
    bluetooth: "unavailable",
  });
  const [requesting, setRequesting] = React.useState(false);

  React.useEffect(() => {
    setCapabilities(getNativeGateCapabilities());
    setConsentGranted(getGateAutoConsent());
    void checkNativeGatePermissions().then(setPermissions);
  }, []);

  const handleToggleConsent = async () => {
    const next = !consentGranted;
    setGateAutoConsent(next);
    setConsentGranted(next);
    if (next && capabilities.isNativeCapacitor) {
      setRequesting(true);
      const perm = await requestNativeGatePermissions();
      setPermissions(perm);
      setRequesting(false);
    }
  };

  return (
    <Card className="border-neutral-200 bg-white">
      <CardHeader className="pb-3 border-b border-neutral-100">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-sm font-bold text-ink flex items-center gap-2">
            <Smartphone className="w-4 h-4 text-teal-600" />
            Automatic Gate Check-In (Geofence + BLE)
          </CardTitle>
          <span
            className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full ${
              capabilities.isNativeCapacitor
                ? "bg-emerald-100 text-emerald-800"
                : "bg-amber-100 text-amber-800"
            }`}
          >
            {capabilities.isNativeCapacitor
              ? `Native ${capabilities.platform.toUpperCase()} Ready`
              : "Browser PWA (QR Fallback)"}
          </span>
        </div>
      </CardHeader>
      <CardContent className="pt-4 space-y-3 text-xs">
        {!capabilities.isNativeCapacitor && (
          <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-900">
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
            <div>
              <p className="font-semibold">Background Gate Monitoring Unavailable in Browser</p>
              <p className="mt-0.5 text-[11px] text-amber-800">
                {capabilities.reasonIfUnsupported}
              </p>
            </div>
          </div>
        )}

        <div className="flex items-start gap-2 rounded-lg border border-neutral-200 bg-neutral-50 p-3 text-neutral-700">
          <Info className="w-4 h-4 shrink-0 mt-0.5 text-teal-600" />
          <div className="space-y-1">
            <p className="font-semibold text-ink">Privacy & Consent Notice</p>
            <p className="text-[11px] leading-relaxed">
              {role === "member"
                ? "Automatic gate attendance only checks your branch geofence and entrance BLE beacon to record check-in/check-out. Your continuous movement history is never stored."
                : "Automatic gate tracking detects your first shift entry and temporary gate exits/returns. You remain in control of break/work classification and explicit shift end."}
            </p>
            <p className="text-[11px] text-neutral-500">
              Note: Battery saver mode, OS background restrictions, revoked permissions, or disabled Bluetooth can delay or prevent automatic detection. Reception QR / manual clock-in always works as a fallback.
            </p>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pt-1">
          <label className="flex items-center gap-2 font-semibold text-ink cursor-pointer">
            <input
              type="checkbox"
              checked={consentGranted}
              onChange={() => void handleToggleConsent()}
              disabled={requesting}
              className="rounded border-neutral-300 text-teal-600"
            />
            I consent to geofence + BLE gate detection when supported
          </label>

          {capabilities.isNativeCapacitor && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={requesting}
              onClick={async () => {
                setRequesting(true);
                const perm = await requestNativeGatePermissions();
                setPermissions(perm);
                setRequesting(false);
              }}
            >
              {requesting ? "Checking..." : "Verify Permissions"}
            </Button>
          )}
        </div>

        {capabilities.isNativeCapacitor && (
          <div className="grid grid-cols-3 gap-2 pt-1 text-[11px]">
            <div className="rounded-lg border border-neutral-200 p-2 flex items-center gap-1.5">
              <MapPin className="w-3.5 h-3.5 text-teal-600 shrink-0" />
              <span>Location: {permissions.location}</span>
            </div>
            <div className="rounded-lg border border-neutral-200 p-2 flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5 text-teal-600 shrink-0" />
              <span>Background: {permissions.backgroundLocation}</span>
            </div>
            <div className="rounded-lg border border-neutral-200 p-2 flex items-center gap-1.5">
              <Bluetooth className="w-3.5 h-3.5 text-teal-600 shrink-0" />
              <span>Bluetooth: {permissions.bluetooth}</span>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
