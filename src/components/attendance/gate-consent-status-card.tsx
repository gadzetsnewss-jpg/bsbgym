"use client";

import * as React from "react";
import {
  Bluetooth,
  MapPin,
  ShieldAlert,
  Smartphone,
  CheckCircle2,
  Info,
  Bell,
  Settings,
  Download,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { loadBranchGateBeacons, loadBranchGateConfig } from "@/lib/attendance/gate-client";
import {
  getNativeGateCapabilities,
  getGateAutoConsent,
  setGateAutoConsent,
  checkNativeGatePermissions,
  requestNativeGatePermissions,
  openNativeGateSettings,
  syncGateMonitoringConfig,
  getAndroidApkDownloadUrl,
  type NativePermissionStatus,
} from "@/lib/attendance/native-gate-bridge";

export function GateConsentAndStatusCard({
  role,
  organizationId,
  branchId,
}: {
  role: "member" | "trainer";
  organizationId?: string | null;
  branchId?: string | null;
}) {
  const [capabilities, setCapabilities] = React.useState(() => getNativeGateCapabilities());
  const [consentGranted, setConsentGranted] = React.useState(false);
  const [permissions, setPermissions] = React.useState<NativePermissionStatus>({
    location: "unavailable",
    backgroundLocation: "unavailable",
    bluetooth: "unavailable",
    notifications: "unavailable",
  });
  const [requesting, setRequesting] = React.useState(false);
  const [monitoringState, setMonitoringState] = React.useState<{
    active: boolean;
    reason?: string;
  } | null>(null);

  const apkUrl = React.useMemo(() => getAndroidApkDownloadUrl(), []);

  const syncMonitoring = React.useCallback(
    async (granted: boolean) => {
      if (!capabilities.isNativeCapacitor || !organizationId || !branchId) {
        setMonitoringState(null);
        return;
      }

      if (!granted) {
        const res = await syncGateMonitoringConfig({
          organizationId,
          branchId,
          actorRole: role,
          gate: {
            id: "",
            organizationId,
            branchId,
            autoAttendanceEnabled: false,
            gateLabel: "Main Entrance",
            latitude: null,
            longitude: null,
            geofenceRadiusM: 100,
            entryDwellSeconds: 15,
            exitDwellSeconds: 45,
            maxAccuracyM: 50,
            requireBleForEntry: true,
            requireBleOrDirectionForExit: true,
            testMode: false,
            trainerShortExitGraceMinutes: 15,
            trainerLongExitAlertMinutes: 30,
            trainerDeductBreakFromHours: true,
            trainerCountOfficialWorkInHours: true,
            trainerEscalateToManager: true,
            trainerAllowSelfClassification: true,
            lastDetectionAt: null,
            updatedAt: "",
          },
          beacons: [],
        });
        setMonitoringState(res);
        return;
      }

      const [cfgRes, beaconRes] = await Promise.all([
        loadBranchGateConfig(organizationId, branchId),
        loadBranchGateBeacons(organizationId, branchId),
      ]);

      if (!cfgRes.data) {
        setMonitoringState({
          active: false,
          reason: "Branch gate configuration has not been set up yet.",
        });
        return;
      }

      const res = await syncGateMonitoringConfig({
        organizationId,
        branchId,
        actorRole: role,
        gate: cfgRes.data,
        beacons: beaconRes.data,
      });
      setMonitoringState(res);
    },
    [branchId, capabilities.isNativeCapacitor, organizationId, role],
  );

  React.useEffect(() => {
    const caps = getNativeGateCapabilities();
    const consent = getGateAutoConsent();
    setCapabilities(caps);
    setConsentGranted(consent);
    void checkNativeGatePermissions().then(setPermissions);
    if (caps.isNativeCapacitor && consent && organizationId && branchId) {
      void syncMonitoring(true);
    }
  }, [branchId, organizationId, syncMonitoring]);

  const anyPermissionDenied =
    permissions.location === "denied" ||
    permissions.backgroundLocation === "denied" ||
    permissions.bluetooth === "denied" ||
    permissions.notifications === "denied";

  const handleToggleConsent = async () => {
    const next = !consentGranted;
    setGateAutoConsent(next);
    setConsentGranted(next);
    if (next && capabilities.isNativeCapacitor) {
      if (!anyPermissionDenied) {
        setRequesting(true);
        const perm = await requestNativeGatePermissions();
        setPermissions(perm);
        setRequesting(false);
      }
      await syncMonitoring(true);
    } else if (!next && capabilities.isNativeCapacitor) {
      await syncMonitoring(false);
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
          <div className="space-y-2.5">
            <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-900">
              <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
              <div>
                <p className="font-semibold">Background Gate Monitoring Unavailable in Browser</p>
                <p className="mt-0.5 text-[11px] text-amber-800">
                  {capabilities.reasonIfUnsupported}
                </p>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 rounded-lg border border-teal-200 bg-teal-50/70 p-3 text-teal-950">
              <div className="space-y-0.5">
                <p className="font-semibold flex items-center gap-1.5">
                  <Download className="w-3.5 h-3.5 text-teal-700" />
                  Install Android App
                </p>
                <p className="text-[11px] text-teal-900">
                  Background Geofence + BLE beacon attendance requires the native BSB FitForge Android app. Sign in with your existing {role} account once installed.
                </p>
                {!apkUrl && (
                  <p className="text-[11px] text-teal-800 font-medium pt-0.5">
                    APK download link will appear here once the signed release APK URL is published by your gym administrator.
                  </p>
                )}
              </div>
              {apkUrl && (
                <a
                  href={apkUrl}
                  download
                  className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg bg-teal-700 px-3 py-2 text-[11px] font-semibold text-white hover:bg-teal-800 transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  Install Android App
                </a>
              )}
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

        {capabilities.isNativeCapacitor && (
          <div className="rounded-lg border border-neutral-200 bg-white p-3 space-y-2">
            <p className="font-semibold text-ink">Required Native Android Permissions</p>
            <ul className="space-y-1 text-[11px] text-neutral-600 list-disc pl-4">
              <li>
                <strong>Precise Location:</strong> Detects when you cross your branch gate geofence boundary.
              </li>
              <li>
                <strong>Background Location (&ldquo;Allow all the time&rdquo;):</strong> Required for hands-free entry/exit detection while the app is closed or your phone is locked.
              </li>
              <li>
                <strong>Bluetooth Nearby Devices:</strong> Verifies proximity to your gym&apos;s entrance BLE beacon (iBeacon / Eddystone UID / AltBeacon).
              </li>
              <li>
                <strong>Notifications:</strong> Displays Android&apos;s required foreground monitoring status during active gate verification.
              </li>
            </ul>
          </div>
        )}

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
            <div className="flex items-center gap-2">
              {anyPermissionDenied ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void openNativeGateSettings()}
                >
                  <Settings className="w-3.5 h-3.5 mr-1.5" />
                  Open Android Settings
                </Button>
              ) : (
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
                    if (consentGranted) {
                      await syncMonitoring(true);
                    }
                  }}
                >
                  {requesting ? "Checking..." : "Grant / Verify Permissions"}
                </Button>
              )}
            </div>
          )}
        </div>

        {capabilities.isNativeCapacitor && (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 text-[11px]">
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
              <div className="rounded-lg border border-neutral-200 p-2 flex items-center gap-1.5">
                <Bell className="w-3.5 h-3.5 text-teal-600 shrink-0" />
                <span>Alerts: {permissions.notifications ?? "prompt"}</span>
              </div>
            </div>

            {anyPermissionDenied && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-[11px] text-amber-900">
                One or more permissions were denied. Android will not show the prompt again automatically—use{" "}
                <strong>Open Android Settings</strong> to enable Location (&ldquo;Allow all the time&rdquo;) and Nearby Devices, then tap Refresh.
              </div>
            )}

            {monitoringState && (
              <div
                className={`rounded-lg border p-2.5 text-[11px] font-medium ${
                  monitoringState.active
                    ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                    : "border-neutral-200 bg-neutral-50 text-neutral-700"
                }`}
              >
                {monitoringState.active
                  ? "Native Geofence + BLE monitoring is registered for your branch gate."
                  : `Native monitoring inactive${monitoringState.reason ? `: ${monitoringState.reason}` : "."}`}
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
