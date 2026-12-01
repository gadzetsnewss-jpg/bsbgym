"use client";

import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import type {
  BranchGateBeacon,
  BranchGateConfig,
  BranchGateGateway,
  GateAttendanceEvent,
  SubmitGateEventInput,
  SubmitGateEventResult,
  TrainerIntervalType,
  TrainerShiftInterval,
} from "./gate-types";

function mapGateConfig(r: Record<string, unknown>): BranchGateConfig {
  return {
    id: String(r.id),
    organizationId: String(r.organization_id),
    branchId: String(r.branch_id),
    autoAttendanceEnabled: Boolean(r.auto_attendance_enabled),
    gateLabel: String(r.gate_label ?? "Main Entrance"),
    latitude: r.latitude !== null && r.latitude !== undefined ? Number(r.latitude) : null,
    longitude: r.longitude !== null && r.longitude !== undefined ? Number(r.longitude) : null,
    geofenceRadiusM: Number(r.geofence_radius_m ?? 100),
    entryDwellSeconds: Number(r.entry_dwell_seconds ?? 15),
    exitDwellSeconds: Number(r.exit_dwell_seconds ?? 45),
    maxAccuracyM: Number(r.max_accuracy_m ?? 50),
    requireBleForEntry: Boolean(r.require_ble_for_entry),
    requireBleOrDirectionForExit: Boolean(r.require_ble_or_direction_for_exit),
    testMode: Boolean(r.test_mode),
    trainerShortExitGraceMinutes: Number(r.trainer_short_exit_grace_minutes ?? 15),
    trainerLongExitAlertMinutes: Number(r.trainer_long_exit_alert_minutes ?? 30),
    trainerDeductBreakFromHours: Boolean(r.trainer_deduct_break_from_hours),
    trainerCountOfficialWorkInHours: Boolean(r.trainer_count_official_work_in_hours),
    trainerEscalateToManager: Boolean(r.trainer_escalate_to_manager),
    trainerAllowSelfClassification: Boolean(r.trainer_allow_self_classification),
    lastDetectionAt: r.last_detection_at ? String(r.last_detection_at) : null,
    updatedAt: String(r.updated_at ?? ""),
  };
}

function mapGateBeacon(r: Record<string, unknown>): BranchGateBeacon {
  return {
    id: String(r.id),
    organizationId: String(r.organization_id),
    branchId: String(r.branch_id),
    gateConfigId: String(r.gate_config_id),
    label: String(r.label ?? ""),
    zone: (r.zone as BranchGateBeacon["zone"]) ?? "gate",
    protocol: (r.protocol as BranchGateBeacon["protocol"]) ?? "ibeacon",
    beaconUuid: String(r.beacon_uuid ?? ""),
    major: r.major !== null && r.major !== undefined ? Number(r.major) : null,
    minor: r.minor !== null && r.minor !== undefined ? Number(r.minor) : null,
    rssiThreshold: Number(r.rssi_threshold ?? -78),
    isRotatingEid: Boolean(r.is_rotating_eid),
    isActive: Boolean(r.is_active),
    lastSeenAt: r.last_seen_at ? String(r.last_seen_at) : null,
    lastRssi: r.last_rssi !== null && r.last_rssi !== undefined ? Number(r.last_rssi) : null,
    updatedAt: String(r.updated_at ?? ""),
  };
}

function mapShiftInterval(r: Record<string, unknown>): TrainerShiftInterval {
  return {
    id: String(r.id),
    organizationId: String(r.organization_id),
    branchId: String(r.branch_id),
    staffAttendanceId: String(r.staff_attendance_id),
    userId: String(r.user_id),
    trainerId: r.trainer_id ? String(r.trainer_id) : null,
    intervalType: (r.interval_type as TrainerIntervalType) ?? "unclassified_exit",
    status: (r.status as "open" | "closed") ?? "open",
    startedAt: String(r.started_at),
    endedAt: r.ended_at ? String(r.ended_at) : null,
    durationMinutes:
      r.duration_minutes !== null && r.duration_minutes !== undefined ? Number(r.duration_minutes) : null,
    deductFromShift: Boolean(r.deduct_from_shift),
    notes: r.notes ? String(r.notes) : null,
    classifiedBy: r.classified_by ? String(r.classified_by) : null,
    classifiedAt: r.classified_at ? String(r.classified_at) : null,
    escalatedAt: r.escalated_at ? String(r.escalated_at) : null,
  };
}

function mapGateEvent(r: Record<string, unknown>): GateAttendanceEvent {
  return {
    id: String(r.id),
    organizationId: String(r.organization_id),
    branchId: String(r.branch_id),
    userId: String(r.user_id),
    actorRole: (r.actor_role as "member" | "trainer") ?? "member",
    eventType: (r.event_type as GateAttendanceEvent["eventType"]) ?? "entry",
    source: (r.source as GateAttendanceEvent["source"]) ?? "native_geofence_ble",
    gpsAccuracyM: r.gps_accuracy_m !== null && r.gps_accuracy_m !== undefined ? Number(r.gps_accuracy_m) : null,
    distanceFromGateM:
      r.distance_from_gate_m !== null && r.distance_from_gate_m !== undefined
        ? Number(r.distance_from_gate_m)
        : null,
    bleRssi: r.ble_rssi !== null && r.ble_rssi !== undefined ? Number(r.ble_rssi) : null,
    dwellSeconds: r.dwell_seconds !== null && r.dwell_seconds !== undefined ? Number(r.dwell_seconds) : null,
    isTestMode: Boolean(r.is_test_mode),
    status: (r.status as GateAttendanceEvent["status"]) ?? "rejected",
    rejectionReason: r.rejection_reason ? String(r.rejection_reason) : null,
    attendanceRecordId: r.attendance_record_id ? String(r.attendance_record_id) : null,
    staffAttendanceRecordId: r.staff_attendance_record_id ? String(r.staff_attendance_record_id) : null,
    recordedAt: String(r.recorded_at ?? ""),
  };
}

export async function loadBranchGateConfig(
  organizationId: string,
  branchId: string,
): Promise<{ data: BranchGateConfig | null; error: Error | null }> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return { data: null, error: new Error("Supabase client unavailable") };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase as any)
    .from("branch_gate_configs")
    .select("*")
    .eq("organization_id", organizationId)
    .eq("branch_id", branchId)
    .maybeSingle();

  if (error) return { data: null, error: new Error(error.message) };
  return { data: data ? mapGateConfig(data as Record<string, unknown>) : null, error: null };
}

export async function loadBranchGateBeacons(
  organizationId: string,
  branchId: string,
): Promise<{ data: BranchGateBeacon[]; error: Error | null }> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return { data: [], error: new Error("Supabase client unavailable") };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase as any)
    .from("branch_gate_beacons")
    .select("*")
    .eq("organization_id", organizationId)
    .eq("branch_id", branchId)
    .order("created_at", { ascending: true });

  if (error) return { data: [], error: new Error(error.message) };
  return {
    data: Array.isArray(data) ? data.map((row) => mapGateBeacon(row as Record<string, unknown>)) : [],
    error: null,
  };
}

export async function upsertBranchGateConfig(input: {
  organizationId: string;
  branchId: string;
  autoAttendanceEnabled: boolean;
  gateLabel: string;
  latitude: number | null;
  longitude: number | null;
  geofenceRadiusM: number;
  entryDwellSeconds: number;
  exitDwellSeconds: number;
  maxAccuracyM: number;
  requireBleForEntry: boolean;
  requireBleOrDirectionForExit: boolean;
  testMode: boolean;
  trainerShortExitGraceMinutes: number;
  trainerLongExitAlertMinutes: number;
  trainerDeductBreakFromHours: boolean;
  trainerCountOfficialWorkInHours: boolean;
  trainerEscalateToManager: boolean;
  trainerAllowSelfClassification: boolean;
}): Promise<{ data: BranchGateConfig | null; error: Error | null }> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return { data: null, error: new Error("Supabase client unavailable") };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase.rpc as any)("upsert_branch_gate_config", {
    p_org_id: input.organizationId,
    p_branch_id: input.branchId,
    p_auto_attendance_enabled: input.autoAttendanceEnabled,
    p_gate_label: input.gateLabel,
    p_latitude: input.latitude,
    p_longitude: input.longitude,
    p_geofence_radius_m: input.geofenceRadiusM,
    p_entry_dwell_seconds: input.entryDwellSeconds,
    p_exit_dwell_seconds: input.exitDwellSeconds,
    p_max_accuracy_m: input.maxAccuracyM,
    p_require_ble_for_entry: input.requireBleForEntry,
    p_require_ble_or_direction_for_exit: input.requireBleOrDirectionForExit,
    p_test_mode: input.testMode,
    p_trainer_short_exit_grace_minutes: input.trainerShortExitGraceMinutes,
    p_trainer_long_exit_alert_minutes: input.trainerLongExitAlertMinutes,
    p_trainer_deduct_break_from_hours: input.trainerDeductBreakFromHours,
    p_trainer_count_official_work_in_hours: input.trainerCountOfficialWorkInHours,
    p_trainer_escalate_to_manager: input.trainerEscalateToManager,
    p_trainer_allow_self_classification: input.trainerAllowSelfClassification,
  });

  if (error) return { data: null, error: new Error(error.message) };
  return { data: data ? mapGateConfig(data as Record<string, unknown>) : null, error: null };
}

export async function upsertBranchGateBeacon(input: {
  organizationId: string;
  branchId: string;
  beaconId?: string | null;
  label: string;
  zone: BranchGateBeacon["zone"];
  protocol: BranchGateBeacon["protocol"];
  beaconUuid: string;
  major: number | null;
  minor: number | null;
  rssiThreshold: number;
  isRotatingEid: boolean;
  isActive: boolean;
}): Promise<{ data: BranchGateBeacon | null; error: Error | null }> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return { data: null, error: new Error("Supabase client unavailable") };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase.rpc as any)("upsert_branch_gate_beacon", {
    p_org_id: input.organizationId,
    p_branch_id: input.branchId,
    p_label: input.label,
    p_zone: input.zone,
    p_protocol: input.protocol,
    p_beacon_uuid: input.beaconUuid,
    p_major: input.major,
    p_minor: input.minor,
    p_rssi_threshold: input.rssiThreshold,
    p_is_rotating_eid: input.isRotatingEid,
    p_is_active: input.isActive,
    p_beacon_id: input.beaconId ?? null,
  });

  if (error) return { data: null, error: new Error(error.message) };
  return { data: data ? mapGateBeacon(data as Record<string, unknown>) : null, error: null };
}

export async function deleteBranchGateBeacon(
  organizationId: string,
  beaconId: string,
): Promise<{ error: Error | null }> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return { error: new Error("Supabase client unavailable") };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await (supabase.rpc as any)("delete_branch_gate_beacon", {
    p_org_id: organizationId,
    p_beacon_id: beaconId,
  });

  return { error: error ? new Error(error.message) : null };
}

export async function submitGateEvent(
  input: SubmitGateEventInput,
): Promise<{ data: SubmitGateEventResult | null; error: Error | null }> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return { data: null, error: new Error("Supabase client unavailable") };

  const rpcName =
    input.actorRole === "trainer" ? "process_trainer_gate_event" : "process_member_gate_event";

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase.rpc as any)(rpcName, {
    p_org_id: input.organizationId,
    p_branch_id: input.branchId,
    p_event_type: input.eventType,
    p_idempotency_key: input.idempotencyKey,
    p_latitude: input.latitude,
    p_longitude: input.longitude,
    p_gps_accuracy_m: input.gpsAccuracyM,
    p_dwell_seconds: input.dwellSeconds ?? 0,
    p_beacon_uuid: input.beaconUuid ?? null,
    p_beacon_major: input.beaconMajor ?? null,
    p_beacon_minor: input.beaconMinor ?? null,
    p_ble_rssi: input.bleRssi ?? null,
    p_device_id: input.deviceId ?? null,
    p_is_test: Boolean(input.isTest),
    p_event_occurred_at: input.eventOccurredAt ?? null,
    p_challenge_token: input.challengeToken ?? null,
    p_gateway_id: input.gatewayId ?? null,
    p_gateway_timestamp: input.gatewayTimestamp ?? null,
    p_gateway_nonce: input.gatewayNonce ?? null,
    p_gateway_signature: input.gatewaySignature ?? null,
  });

  if (error) return { data: null, error: new Error(error.message) };
  return { data: (data as SubmitGateEventResult) ?? null, error: null };
}

export async function loadTrainerShiftIntervals(
  organizationId: string,
  staffAttendanceId: string,
): Promise<{ data: TrainerShiftInterval[]; error: Error | null }> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return { data: [], error: new Error("Supabase client unavailable") };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase as any)
    .from("trainer_shift_intervals")
    .select("*")
    .eq("organization_id", organizationId)
    .eq("staff_attendance_id", staffAttendanceId)
    .order("started_at", { ascending: false });

  if (error) return { data: [], error: new Error(error.message) };
  return {
    data: Array.isArray(data) ? data.map((row) => mapShiftInterval(row as Record<string, unknown>)) : [],
    error: null,
  };
}

export async function classifyTrainerExitInterval(input: {
  organizationId: string;
  intervalId: string;
  intervalType: Exclude<TrainerIntervalType, "unclassified_exit">;
  notes?: string;
}): Promise<{ data: TrainerShiftInterval | null; error: Error | null }> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return { data: null, error: new Error("Supabase client unavailable") };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase.rpc as any)("classify_trainer_exit_interval", {
    p_org_id: input.organizationId,
    p_interval_id: input.intervalId,
    p_interval_type: input.intervalType,
    p_notes: input.notes ?? null,
  });

  if (error) return { data: null, error: new Error(error.message) };
  return { data: data ? mapShiftInterval(data as Record<string, unknown>) : null, error: null };
}

export async function endTrainerShift(input: {
  organizationId: string;
  shiftId: string;
  reason?: string;
}): Promise<{ error: Error | null }> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return { error: new Error("Supabase client unavailable") };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await (supabase.rpc as any)("end_trainer_shift", {
    p_org_id: input.organizationId,
    p_shift_id: input.shiftId,
    p_reason: input.reason ?? null,
  });

  return { error: error ? new Error(error.message) : null };
}

export async function checkTrainerLongExits(
  organizationId: string,
  branchId?: string,
): Promise<{ count: number; error: Error | null }> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return { count: 0, error: new Error("Supabase client unavailable") };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase.rpc as any)("check_trainer_long_exits", {
    p_org_id: organizationId,
    p_branch_id: branchId ?? null,
  });

  if (error) return { count: 0, error: new Error(error.message) };
  return { count: Number(data ?? 0), error: null };
}

export async function loadGateAttendanceEvents(
  organizationId: string,
  branchId?: string,
  limit = 25,
): Promise<{ data: GateAttendanceEvent[]; error: Error | null }> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return { data: [], error: new Error("Supabase client unavailable") };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let query = (supabase as any)
    .from("gate_attendance_events")
    .select("*")
    .eq("organization_id", organizationId)
    .order("recorded_at", { ascending: false })
    .limit(limit);

  if (branchId) {
    query = query.eq("branch_id", branchId);
  }

  const { data, error } = await query;
  if (error) return { data: [], error: new Error(error.message) };
  return {
    data: Array.isArray(data) ? data.map((row) => mapGateEvent(row as Record<string, unknown>)) : [],
    error: null,
  };
}
