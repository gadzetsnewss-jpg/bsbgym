"use client";

import * as React from "react";
import {
  Radio,
  MapPin,
  ShieldCheck,
  Plus,
  Trash2,
  Save,
  FlaskConical,
  RefreshCw,
  CheckCircle2,
  XCircle,
  Clock,
  AlertTriangle,
  Loader2,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { useOrganization } from "@/components/auth/org-provider";
import {
  captureHighAccuracyLocation,
  GATE_GPS_ACCURACY_WARN_METRES,
} from "@/lib/attendance/geolocation";
import {
  loadBranchGateConfig,
  loadBranchGateBeacons,
  loadGateAttendanceEvents,
  upsertBranchGateConfig,
  upsertBranchGateBeacon,
  deleteBranchGateBeacon,
} from "@/lib/attendance/gate-client";
import type {
  BeaconProtocol,
  BeaconZone,
  BranchGateBeacon,
  BranchGateConfig,
  GateAttendanceEvent,
} from "@/lib/attendance/gate-types";

export function GateConfigTab() {
  const { organization, branches, currentBranch, can } = useOrganization();
  const { toast } = useToast();

  const canConfigure =
    can("attendance.manage") || can("branches.manage") || can("settings.manage");

  const [branchId, setBranchId] = React.useState<string>(
    currentBranch?.id ?? branches[0]?.id ?? "",
  );
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [locatingGps, setLocatingGps] = React.useState(false);
  const [gpsAccuracyM, setGpsAccuracyM] = React.useState<number | null>(null);
  const [gpsLowAccuracy, setGpsLowAccuracy] = React.useState(false);
  const [gpsError, setGpsError] = React.useState<{
    title: string;
    description: string;
  } | null>(null);

  // Gate config form state
  const [autoEnabled, setAutoEnabled] = React.useState(false);
  const [gateLabel, setGateLabel] = React.useState("Main Entrance");
  const [latitude, setLatitude] = React.useState("");
  const [longitude, setLongitude] = React.useState("");
  const [radiusM, setRadiusM] = React.useState("100");
  const [entryDwell, setEntryDwell] = React.useState("15");
  const [exitDwell, setExitDwell] = React.useState("45");
  const [maxAccuracy, setMaxAccuracy] = React.useState("50");
  const [requireBleEntry, setRequireBleEntry] = React.useState(true);
  const [requireBleExit, setRequireBleExit] = React.useState(true);
  const [testMode, setTestMode] = React.useState(false);

  // Trainer policy state
  const [graceMin, setGraceMin] = React.useState("15");
  const [longExitMin, setLongExitMin] = React.useState("30");
  const [deductBreak, setDeductBreak] = React.useState(true);
  const [countOfficial, setCountOfficial] = React.useState(true);
  const [escalateMgr, setEscalateMgr] = React.useState(true);
  const [allowSelfClassify, setAllowSelfClassify] = React.useState(true);

  const [configMeta, setConfigMeta] = React.useState<BranchGateConfig | null>(null);
  const [beacons, setBeacons] = React.useState<BranchGateBeacon[]>([]);
  const [events, setEvents] = React.useState<GateAttendanceEvent[]>([]);

  // New beacon form
  const [beaconLabel, setBeaconLabel] = React.useState("");
  const [beaconZone, setBeaconZone] = React.useState<BeaconZone>("gate");
  const [beaconProtocol, setBeaconProtocol] = React.useState<BeaconProtocol>("ibeacon");
  const [beaconUuid, setBeaconUuid] = React.useState("");
  const [beaconMajor, setBeaconMajor] = React.useState("");
  const [beaconMinor, setBeaconMinor] = React.useState("");
  const [beaconRssi, setBeaconRssi] = React.useState("-78");
  const [beaconRotating, setBeaconRotating] = React.useState(false);
  const [addingBeacon, setAddingBeacon] = React.useState(false);

  const loadAll = React.useCallback(async () => {
    if (!organization?.id || !branchId) return;
    setLoading(true);
    const [cfgRes, bcnRes, evtRes] = await Promise.all([
      loadBranchGateConfig(organization.id, branchId),
      loadBranchGateBeacons(organization.id, branchId),
      loadGateAttendanceEvents(organization.id, branchId, 20),
    ]);
    setLoading(false);

    if (cfgRes.data) {
      const c = cfgRes.data;
      setConfigMeta(c);
      setAutoEnabled(c.autoAttendanceEnabled);
      setGateLabel(c.gateLabel);
      setLatitude(c.latitude !== null ? String(c.latitude) : "");
      setLongitude(c.longitude !== null ? String(c.longitude) : "");
      setRadiusM(String(c.geofenceRadiusM));
      setEntryDwell(String(c.entryDwellSeconds));
      setExitDwell(String(c.exitDwellSeconds));
      setMaxAccuracy(String(c.maxAccuracyM));
      setRequireBleEntry(c.requireBleForEntry);
      setRequireBleExit(c.requireBleOrDirectionForExit);
      setTestMode(c.testMode);
      setGraceMin(String(c.trainerShortExitGraceMinutes));
      setLongExitMin(String(c.trainerLongExitAlertMinutes));
      setDeductBreak(c.trainerDeductBreakFromHours);
      setCountOfficial(c.trainerCountOfficialWorkInHours);
      setEscalateMgr(c.trainerEscalateToManager);
      setAllowSelfClassify(c.trainerAllowSelfClassification);
    } else {
      setConfigMeta(null);
      setAutoEnabled(false);
      setGateLabel("Main Entrance");
      setLatitude("");
      setLongitude("");
      setRadiusM("100");
      setEntryDwell("15");
      setExitDwell("45");
      setMaxAccuracy("50");
      setRequireBleEntry(true);
      setRequireBleExit(true);
      setTestMode(false);
      setGraceMin("15");
      setLongExitMin("30");
      setDeductBreak(true);
      setCountOfficial(true);
      setEscalateMgr(true);
      setAllowSelfClassify(true);
    }

    setBeacons(bcnRes.data);
    setEvents(evtRes.data);
    setGpsAccuracyM(null);
    setGpsLowAccuracy(false);
    setGpsError(null);
  }, [organization?.id, branchId]);

  React.useEffect(() => {
    void loadAll();
  }, [loadAll]);

  if (!canConfigure) {
    return (
      <Card className="border-neutral-200 bg-white">
        <CardContent className="py-8 text-center text-sm text-neutral-500">
          You do not have permission to configure branch gates or BLE beacons.
        </CardContent>
      </Card>
    );
  }

  const handleUseCurrentGps = async () => {
    if (locatingGps) return;
    setLocatingGps(true);
    setGpsError(null);

    const res = await captureHighAccuracyLocation();
    setLocatingGps(false);

    if (!res.ok) {
      setGpsError({ title: res.title, description: res.description });
      toast({
        title: res.title,
        description: res.description,
        variant: "error",
      });
      return;
    }

    setLatitude(res.latitude);
    setLongitude(res.longitude);
    setGpsAccuracyM(res.accuracyM);
    setGpsLowAccuracy(res.isLowAccuracy);

    toast({
      title: res.isLowAccuracy ? "Low GPS Accuracy" : "Coordinates Captured",
      description: res.isLowAccuracy
        ? `Accuracy is ±${res.accuracyM}m (worse than ${GATE_GPS_ACCURACY_WARN_METRES}m). You can retry or review before saving.`
        : `Accuracy: ±${res.accuracyM}m. Review coordinates and press Save.`,
    });
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!organization?.id || !branchId) return;

    const latNum = latitude.trim() ? Number(latitude) : null;
    const lngNum = longitude.trim() ? Number(longitude) : null;

    if (autoEnabled && (latNum === null || lngNum === null || Number.isNaN(latNum) || Number.isNaN(lngNum))) {
      toast({
        title: "Coordinates Required",
        description: "Provide valid latitude and longitude before enabling automatic attendance.",
        variant: "error",
      });
      return;
    }

    setSaving(true);
    const res = await upsertBranchGateConfig({
      organizationId: organization.id,
      branchId,
      autoAttendanceEnabled: autoEnabled,
      gateLabel,
      latitude: latNum,
      longitude: lngNum,
      geofenceRadiusM: Number(radiusM) || 100,
      entryDwellSeconds: Number(entryDwell) || 15,
      exitDwellSeconds: Number(exitDwell) || 45,
      maxAccuracyM: Number(maxAccuracy) || 50,
      requireBleForEntry: requireBleEntry,
      requireBleOrDirectionForExit: requireBleExit,
      testMode,
      trainerShortExitGraceMinutes: Number(graceMin) || 15,
      trainerLongExitAlertMinutes: Number(longExitMin) || 30,
      trainerDeductBreakFromHours: deductBreak,
      trainerCountOfficialWorkInHours: countOfficial,
      trainerEscalateToManager: escalateMgr,
      trainerAllowSelfClassification: allowSelfClassify,
    });
    setSaving(false);

    if (res.error) {
      toast({ title: "Save Failed", description: res.error.message, variant: "error" });
      return;
    }

    toast({
      title: "Gate Configuration Saved",
      description: "Branch geofence, BLE rules, and trainer shift policies updated.",
    });
    await loadAll();
  };

  const handleAddBeacon = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!organization?.id || !branchId || !beaconUuid.trim()) return;

    setAddingBeacon(true);
    const res = await upsertBranchGateBeacon({
      organizationId: organization.id,
      branchId,
      label: beaconLabel.trim() || "Entrance Beacon",
      zone: beaconZone,
      protocol: beaconProtocol,
      beaconUuid: beaconUuid.trim(),
      major: beaconMajor.trim() ? Number(beaconMajor) : null,
      minor: beaconMinor.trim() ? Number(beaconMinor) : null,
      rssiThreshold: Number(beaconRssi) || -78,
      isRotatingEid: beaconRotating,
      isActive: true,
    });
    setAddingBeacon(false);

    if (res.error) {
      toast({ title: "Beacon Registration Failed", description: res.error.message, variant: "error" });
      return;
    }

    toast({ title: "Beacon Registered", description: "BLE gate beacon linked to branch." });
    setBeaconLabel("");
    setBeaconUuid("");
    setBeaconMajor("");
    setBeaconMinor("");
    await loadAll();
  };

  const handleDeleteBeacon = async (id: string) => {
    if (!organization?.id) return;
    const res = await deleteBranchGateBeacon(organization.id, id);
    if (res.error) {
      toast({ title: "Delete Failed", description: res.error.message, variant: "error" });
      return;
    }
    toast({ title: "Beacon Removed" });
    await loadAll();
  };

  return (
    <div className="space-y-6">
      {/* Branch Selector + Status Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 bg-white p-4 rounded-xl border border-neutral-200">
        <div>
          <h2 className="text-sm font-bold text-ink flex items-center gap-2">
            <Radio className="w-4 h-4 text-teal-600" />
            Automatic Gate & BLE Beacon Configuration
          </h2>
          <p className="text-xs text-neutral-500 mt-0.5">
            {configMeta?.lastDetectionAt
              ? `Last verified gate detection: ${new Date(configMeta.lastDetectionAt).toLocaleString()}`
              : "No gate detections recorded for this branch yet."}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <select
            value={branchId}
            onChange={(e) => setBranchId(e.target.value)}
            className="text-xs font-medium rounded-lg border border-neutral-200 bg-white px-2.5 py-1.5 text-neutral-700"
            aria-label="Select Gate Branch"
          >
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
          <Button variant="outline" size="sm" onClick={() => void loadAll()} disabled={loading}>
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          </Button>
        </div>
      </div>

      {/* Main Gate + Trainer Policy Form */}
      <form onSubmit={handleSaveConfig} className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card className="border-neutral-200 bg-white">
          <CardHeader className="pb-3 border-b border-neutral-100">
            <CardTitle className="text-sm font-bold text-ink flex items-center gap-2">
              <MapPin className="w-4 h-4 text-teal-600" />
              Geofence & Gate Thresholds
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-4 space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-neutral-50 p-3 border border-neutral-200">
              <label className="flex items-center gap-2 font-semibold text-ink cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoEnabled}
                  onChange={(e) => setAutoEnabled(e.target.checked)}
                  className="rounded border-neutral-300 text-teal-600"
                />
                Enable Automatic Gate Attendance
              </label>

              <label className="flex items-center gap-2 font-semibold text-amber-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={testMode}
                  onChange={(e) => setTestMode(e.target.checked)}
                  className="rounded border-amber-400 text-amber-600"
                />
                <FlaskConical className="w-3.5 h-3.5" />
                Test Mode (No Real Records)
              </label>
            </div>

            <div>
              <label className="block font-semibold text-neutral-700 mb-1">Gate Label</label>
              <Input
                value={gateLabel}
                onChange={(e) => setGateLabel(e.target.value)}
                placeholder="Main Entrance"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto] gap-3 items-end">
              <div>
                <label className="block font-semibold text-neutral-700 mb-1">Latitude</label>
                <Input
                  value={latitude}
                  onChange={(e) => {
                    setLatitude(e.target.value);
                    setGpsAccuracyM(null);
                    setGpsLowAccuracy(false);
                    setGpsError(null);
                  }}
                  placeholder="28.613900"
                />
              </div>
              <div>
                <label className="block font-semibold text-neutral-700 mb-1">Longitude</label>
                <Input
                  value={longitude}
                  onChange={(e) => {
                    setLongitude(e.target.value);
                    setGpsAccuracyM(null);
                    setGpsLowAccuracy(false);
                    setGpsError(null);
                  }}
                  placeholder="77.209000"
                />
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-10 whitespace-nowrap"
                disabled={locatingGps}
                onClick={handleUseCurrentGps}
              >
                {locatingGps ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                    Getting Location…
                  </>
                ) : (
                  <>
                    <MapPin className="w-3.5 h-3.5 mr-1.5" />
                    Get Current Location
                  </>
                )}
              </Button>
            </div>

            {gpsAccuracyM !== null && !gpsLowAccuracy && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-teal-200 bg-teal-50/70 px-3 py-2 text-xs text-teal-800">
                <span className="flex items-center gap-1.5 font-medium">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-teal-600" />
                  GPS accuracy: ±{gpsAccuracyM} m. Review coordinates and press Save to apply.
                </span>
              </div>
            )}

            {gpsAccuracyM !== null && gpsLowAccuracy && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                <span className="flex items-center gap-1.5 font-medium">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-600" />
                  Low GPS accuracy: ±{gpsAccuracyM} m (worse than {GATE_GPS_ACCURACY_WARN_METRES} m).
                  Retry near the entrance or enter coordinates manually.
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 px-2.5 text-xs border-amber-300 bg-white hover:bg-amber-100"
                  disabled={locatingGps}
                  onClick={handleUseCurrentGps}
                >
                  Retry
                </Button>
              </div>
            )}

            {gpsError && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
                <span className="flex items-start gap-1.5">
                  <XCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-red-600" />
                  <span>
                    <strong className="font-semibold">{gpsError.title}:</strong>{" "}
                    {gpsError.description}
                  </span>
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 px-2.5 text-xs border-red-200 bg-white hover:bg-red-100"
                  disabled={locatingGps}
                  onClick={handleUseCurrentGps}
                >
                  Retry
                </Button>
              </div>
            )}

            {latitude && longitude && (
              <div className="flex items-center justify-end">
                <a
                  href={`https://www.openstreetmap.org/?mlat=${encodeURIComponent(latitude)}&mlon=${encodeURIComponent(longitude)}#map=18/${encodeURIComponent(latitude)}/${encodeURIComponent(longitude)}`}
                  target="_blank"
                  rel="noreferrer"
                  className="text-teal-700 font-semibold hover:underline"
                >
                  Verify on Map →
                </a>
              </div>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div>
                <label className="block font-semibold text-neutral-700 mb-1">Radius (m)</label>
                <Input type="number" min={25} max={1000} value={radiusM} onChange={(e) => setRadiusM(e.target.value)} />
              </div>
              <div>
                <label className="block font-semibold text-neutral-700 mb-1">Entry Dwell (s)</label>
                <Input type="number" min={0} max={300} value={entryDwell} onChange={(e) => setEntryDwell(e.target.value)} />
              </div>
              <div>
                <label className="block font-semibold text-neutral-700 mb-1">Exit Dwell (s)</label>
                <Input type="number" min={0} max={600} value={exitDwell} onChange={(e) => setExitDwell(e.target.value)} />
              </div>
              <div>
                <label className="block font-semibold text-neutral-700 mb-1">Max GPS Acc (m)</label>
                <Input type="number" min={5} max={250} value={maxAccuracy} onChange={(e) => setMaxAccuracy(e.target.value)} />
              </div>
            </div>

            <div className="space-y-2 pt-1">
              <label className="flex items-center gap-2 text-neutral-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={requireBleEntry}
                  onChange={(e) => setRequireBleEntry(e.target.checked)}
                />
                Require BLE gate beacon proximity for Entry (recommended)
              </label>
              <label className="flex items-center gap-2 text-neutral-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={requireBleExit}
                  onChange={(e) => setRequireBleExit(e.target.checked)}
                />
                Require BLE / directional gate evidence for Exit
              </label>
            </div>
          </CardContent>
        </Card>

        <Card className="border-neutral-200 bg-white">
          <CardHeader className="pb-3 border-b border-neutral-100">
            <CardTitle className="text-sm font-bold text-ink flex items-center gap-2">
              <Clock className="w-4 h-4 text-teal-600" />
              Trainer Shift Exit & Break Policy
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-4 space-y-4 text-xs">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-semibold text-neutral-700 mb-1">
                  Short Exit Grace (min)
                </label>
                <Input type="number" min={1} max={120} value={graceMin} onChange={(e) => setGraceMin(e.target.value)} />
              </div>
              <div>
                <label className="block font-semibold text-neutral-700 mb-1">
                  Long Exit Alert (min)
                </label>
                <Input type="number" min={5} max={480} value={longExitMin} onChange={(e) => setLongExitMin(e.target.value)} />
              </div>
            </div>

            <div className="space-y-2.5">
              <label className="flex items-center gap-2 text-neutral-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={deductBreak}
                  onChange={(e) => setDeductBreak(e.target.checked)}
                />
                Deduct classified Break intervals from total working hours
              </label>
              <label className="flex items-center gap-2 text-neutral-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={countOfficial}
                  onChange={(e) => setCountOfficial(e.target.checked)}
                />
                Count Official Gym Work outside gate as paid shift time
              </label>
              <label className="flex items-center gap-2 text-neutral-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={escalateMgr}
                  onChange={(e) => setEscalateMgr(e.target.checked)}
                />
                Escalate unreturned long exits to Branch Managers
              </label>
              <label className="flex items-center gap-2 text-neutral-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={allowSelfClassify}
                  onChange={(e) => setAllowSelfClassify(e.target.checked)}
                />
                Allow Trainers to self-classify their temporary exit intervals
              </label>
            </div>

            <div className="pt-3 border-t border-neutral-100 flex justify-end">
              <Button type="submit" variant="primary" size="sm" disabled={saving}>
                <Save className="w-3.5 h-3.5 mr-1.5" />
                {saving ? "Saving..." : "Save Gate & Shift Policy"}
              </Button>
            </div>
          </CardContent>
        </Card>
      </form>

      {/* BLE Beacons Management */}
      <Card className="border-neutral-200 bg-white">
        <CardHeader className="pb-3 border-b border-neutral-100">
          <CardTitle className="text-sm font-bold text-ink flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-teal-600" />
            Registered Gate BLE Beacons ({beacons.length})
          </CardTitle>
        </CardHeader>
        <CardContent className="pt-4 space-y-5">
          {beacons.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-neutral-600">
                <thead className="bg-neutral-50 text-neutral-700 font-semibold uppercase text-[11px] border-b border-neutral-200">
                  <tr>
                    <th className="py-2 px-3">Label</th>
                    <th className="py-2 px-3">Zone</th>
                    <th className="py-2 px-3">Protocol</th>
                    <th className="py-2 px-3">UUID / Namespace</th>
                    <th className="py-2 px-3">Major / Minor</th>
                    <th className="py-2 px-3">RSSI Min</th>
                    <th className="py-2 px-3">Last Seen</th>
                    <th className="py-2 px-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-100">
                  {beacons.map((b) => (
                    <tr key={b.id}>
                      <td className="py-2 px-3 font-semibold text-ink">{b.label}</td>
                      <td className="py-2 px-3 capitalize">{b.zone}</td>
                      <td className="py-2 px-3 font-mono">{b.protocol}</td>
                      <td className="py-2 px-3 font-mono text-[11px]">{b.beaconUuid}</td>
                      <td className="py-2 px-3 font-mono">
                        {b.major ?? "—"} / {b.minor ?? "—"}
                      </td>
                      <td className="py-2 px-3">{b.rssiThreshold} dBm</td>
                      <td className="py-2 px-3">
                        {b.lastSeenAt
                          ? `${new Date(b.lastSeenAt).toLocaleTimeString()} (${b.lastRssi ?? "?"} dBm)`
                          : "Never"}
                      </td>
                      <td className="py-2 px-3 text-right">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => void handleDeleteBeacon(b.id)}
                          className="text-red-600 hover:text-red-700"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <form onSubmit={handleAddBeacon} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-2 border-t border-neutral-100 text-xs">
            <Input
              placeholder="Label (e.g. Reception Gate)"
              value={beaconLabel}
              onChange={(e) => setBeaconLabel(e.target.value)}
            />
            <select
              value={beaconZone}
              onChange={(e) => setBeaconZone(e.target.value as BeaconZone)}
              className="rounded-lg border border-neutral-200 bg-white px-2.5 py-2 text-xs"
            >
              <option value="gate">Zone: Gate</option>
              <option value="outside">Zone: Outside</option>
              <option value="inside">Zone: Inside</option>
            </select>
            <select
              value={beaconProtocol}
              onChange={(e) => setBeaconProtocol(e.target.value as BeaconProtocol)}
              className="rounded-lg border border-neutral-200 bg-white px-2.5 py-2 text-xs"
            >
              <option value="ibeacon">iBeacon</option>
              <option value="eddystone_uid">Eddystone-UID</option>
              <option value="altbeacon">AltBeacon</option>
            </select>
            <Input
              placeholder="Beacon UUID / Namespace *"
              value={beaconUuid}
              onChange={(e) => setBeaconUuid(e.target.value)}
              required
            />
            <Input
              type="number"
              placeholder="Major (optional)"
              value={beaconMajor}
              onChange={(e) => setBeaconMajor(e.target.value)}
            />
            <Input
              type="number"
              placeholder="Minor (optional)"
              value={beaconMinor}
              onChange={(e) => setBeaconMinor(e.target.value)}
            />
            <Input
              type="number"
              placeholder="RSSI Threshold (-78)"
              value={beaconRssi}
              onChange={(e) => setBeaconRssi(e.target.value)}
            />
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-neutral-500">
                EID disabled; gateway/challenge verified
              </span>
              <Button type="submit" variant="primary" size="sm" disabled={addingBeacon}>
                <Plus className="w-3.5 h-3.5 mr-1" />
                Add Beacon
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {/* Recent Gate Events Telemetry */}
      <Card className="border-neutral-200 bg-white">
        <CardHeader className="pb-3 border-b border-neutral-100">
          <CardTitle className="text-sm font-bold text-ink">
            Recent Gate Events & Security Verifications
          </CardTitle>
        </CardHeader>
        <CardContent className="pt-3">
          {events.length === 0 ? (
            <p className="text-xs text-neutral-500 py-4 text-center">
              No gate events recorded for this branch yet.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-neutral-600">
                <thead className="bg-neutral-50 text-neutral-700 font-semibold uppercase text-[11px] border-b border-neutral-200">
                  <tr>
                    <th className="py-2 px-3">Time</th>
                    <th className="py-2 px-3">Role</th>
                    <th className="py-2 px-3">Event</th>
                    <th className="py-2 px-3">Status</th>
                    <th className="py-2 px-3">Distance / Acc</th>
                    <th className="py-2 px-3">BLE RSSI</th>
                    <th className="py-2 px-3">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-100">
                  {events.map((ev) => (
                    <tr key={ev.id}>
                      <td className="py-2 px-3">{new Date(ev.recordedAt).toLocaleString()}</td>
                      <td className="py-2 px-3 capitalize">{ev.actorRole}</td>
                      <td className="py-2 px-3 font-mono">{ev.eventType}</td>
                      <td className="py-2 px-3">
                        <span className="inline-flex items-center gap-1 font-semibold">
                          {ev.status === "accepted" ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                          ) : ev.status === "test_only" ? (
                            <FlaskConical className="w-3.5 h-3.5 text-amber-600" />
                          ) : (
                            <XCircle className="w-3.5 h-3.5 text-red-500" />
                          )}
                          {ev.status}
                        </span>
                      </td>
                      <td className="py-2 px-3">
                        {ev.distanceFromGateM !== null ? `${ev.distanceFromGateM}m` : "—"} /{" "}
                        {ev.gpsAccuracyM !== null ? `±${ev.gpsAccuracyM}m` : "—"}
                      </td>
                      <td className="py-2 px-3">{ev.bleRssi !== null ? `${ev.bleRssi} dBm` : "—"}</td>
                      <td className="py-2 px-3 text-neutral-500">{ev.rejectionReason ?? (ev.isTestMode ? "Test simulation" : "Verified")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
