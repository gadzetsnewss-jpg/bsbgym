"use client";

import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import type { BranchGateBeacon, BranchGateConfig, GateEventType } from "./gate-types";

export interface NativeGateCapabilities {
  isNativeCapacitor: boolean;
  platform: "android" | "ios" | "web";
  supportsBackgroundGeofence: boolean;
  supportsBackgroundBle: boolean;
  reasonIfUnsupported: string | null;
}

export interface NativePermissionStatus {
  location: "granted" | "denied" | "prompt" | "unavailable";
  backgroundLocation: "granted" | "denied" | "prompt" | "unavailable";
  bluetooth: "granted" | "denied" | "prompt" | "unavailable";
}

const CONSENT_STORAGE_KEY = "bsb_gate_auto_consent_v1";

interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
  Plugins?: {
    GateAttendancePlugin?: {
      checkPermissions?: () => Promise<NativePermissionStatus>;
      requestPermissions?: () => Promise<NativePermissionStatus>;
      configureMonitoring?: (payload: {
        serverUrl: string;
        accessToken: string;
        organizationId: string;
        branchId: string;
        actorRole: "member" | "trainer";
        gate: BranchGateConfig;
        beacons: BranchGateBeacon[];
      }) => Promise<{ active: boolean }>;
      stopMonitoring?: () => Promise<void>;
      flushOfflineQueue?: () => Promise<{ flushed: number }>;
    };
  };
}

function getCapacitor(): CapacitorGlobal | null {
  if (typeof window === "undefined") return null;
  const cap = (window as unknown as { Capacitor?: CapacitorGlobal }).Capacitor;
  return cap ?? null;
}

export function getNativeGateCapabilities(): NativeGateCapabilities {
  const cap = getCapacitor();
  const isNative = Boolean(cap?.isNativePlatform?.());
  const rawPlatform = cap?.getPlatform?.() ?? "web";
  const platform: "android" | "ios" | "web" =
    rawPlatform === "android" ? "android" : rawPlatform === "ios" ? "ios" : "web";

  if (!isNative) {
    return {
      isNativeCapacitor: false,
      platform: "web",
      supportsBackgroundGeofence: false,
      supportsBackgroundBle: false,
      reasonIfUnsupported:
        "Standard browser PWAs cannot run reliable always-on background geofencing or BLE beacon scanning. Install the BSB FitForge mobile app (Capacitor Android/iOS) or use your Digital QR Pass at reception.",
    };
  }

  return {
    isNativeCapacitor: true,
    platform,
    supportsBackgroundGeofence: true,
    supportsBackgroundBle: true,
    reasonIfUnsupported: null,
  };
}

export function getGateAutoConsent(): boolean {
  if (typeof window === "undefined") return false;
  return window.localStorage.getItem(CONSENT_STORAGE_KEY) === "granted";
}

export function setGateAutoConsent(granted: boolean): void {
  if (typeof window === "undefined") return;
  if (granted) {
    window.localStorage.setItem(CONSENT_STORAGE_KEY, "granted");
  } else {
    window.localStorage.removeItem(CONSENT_STORAGE_KEY);
  }
}

export async function checkNativeGatePermissions(): Promise<NativePermissionStatus> {
  const cap = getCapacitor();
  const plugin = cap?.Plugins?.GateAttendancePlugin;
  if (plugin?.checkPermissions) {
    return plugin.checkPermissions();
  }
  return {
    location: "unavailable",
    backgroundLocation: "unavailable",
    bluetooth: "unavailable",
  };
}

export async function requestNativeGatePermissions(): Promise<NativePermissionStatus> {
  const cap = getCapacitor();
  const plugin = cap?.Plugins?.GateAttendancePlugin;
  if (plugin?.requestPermissions) {
    return plugin.requestPermissions();
  }
  return {
    location: "unavailable",
    backgroundLocation: "unavailable",
    bluetooth: "unavailable",
  };
}

export async function syncGateMonitoringConfig(payload: {
  organizationId: string;
  branchId: string;
  actorRole: "member" | "trainer";
  gate: BranchGateConfig;
  beacons: BranchGateBeacon[];
}): Promise<{ active: boolean }> {
  const cap = getCapacitor();
  const plugin = cap?.Plugins?.GateAttendancePlugin;
  if (!getGateAutoConsent()) {
    if (plugin?.stopMonitoring) await plugin.stopMonitoring();
    return { active: false };
  }
  if (plugin?.configureMonitoring) {
    const supabase = getSupabaseBrowserClient();
    const sessionRes = supabase ? await supabase.auth.getSession() : null;
    const accessToken = sessionRes?.data?.session?.access_token ?? "";
    const serverUrl = typeof window !== "undefined" ? window.location.origin : "";
    return plugin.configureMonitoring({
      ...payload,
      serverUrl,
      accessToken,
    });
  }
  return { active: false };
}

export function createGateIdempotencyKey(
  actorRole: "member" | "trainer",
  eventType: GateEventType,
): string {
  const rand =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return `${actorRole}-${eventType}-${rand}`;
}

export async function purgeNativeGateOnSignOut(): Promise<void> {
  setGateAutoConsent(false);
  const cap = getCapacitor();
  const plugin = cap?.Plugins?.GateAttendancePlugin;
  if (plugin?.stopMonitoring) {
    try {
      await plugin.stopMonitoring();
    } catch {
      // Best-effort purge on sign-out
    }
  }
}
