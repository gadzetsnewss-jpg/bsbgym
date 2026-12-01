export type BeaconZone = "outside" | "gate" | "inside";
export type BeaconProtocol = "ibeacon" | "eddystone_uid" | "altbeacon";
export type GateEventType = "entry" | "exit" | "return" | "test_ping";
export type GateEventStatus = "accepted" | "rejected" | "duplicate" | "test_only";

export type TrainerShiftState =
  | "on_duty_inside"
  | "temporarily_outside"
  | "on_break"
  | "official_work_outside"
  | "shift_ended";

export type TrainerIntervalType =
  | "short_personal_exit"
  | "break"
  | "official_gym_work"
  | "unclassified_exit";

export interface BranchGateConfig {
  id: string;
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
  lastDetectionAt: string | null;
  updatedAt: string;
}

export interface BranchGateBeacon {
  id: string;
  organizationId: string;
  branchId: string;
  gateConfigId: string;
  label: string;
  zone: BeaconZone;
  protocol: BeaconProtocol;
  beaconUuid: string;
  major: number | null;
  minor: number | null;
  rssiThreshold: number;
  isRotatingEid: boolean;
  isActive: boolean;
  lastSeenAt: string | null;
  lastRssi: number | null;
  updatedAt: string;
}

export interface GateAttendanceEvent {
  id: string;
  organizationId: string;
  branchId: string;
  userId: string;
  actorRole: "member" | "trainer";
  eventType: GateEventType;
  source: "native_geofence_ble" | "manual_override" | "test_simulation";
  gpsAccuracyM: number | null;
  distanceFromGateM: number | null;
  bleRssi: number | null;
  dwellSeconds: number | null;
  isTestMode: boolean;
  status: GateEventStatus;
  rejectionReason: string | null;
  attendanceRecordId: string | null;
  staffAttendanceRecordId: string | null;
  recordedAt: string;
}

export interface TrainerShiftInterval {
  id: string;
  organizationId: string;
  branchId: string;
  staffAttendanceId: string;
  userId: string;
  trainerId: string | null;
  intervalType: TrainerIntervalType;
  status: "open" | "closed";
  startedAt: string;
  endedAt: string | null;
  durationMinutes: number | null;
  deductFromShift: boolean;
  notes: string | null;
  classifiedBy: string | null;
  classifiedAt: string | null;
  escalatedAt: string | null;
}

export interface SubmitGateEventInput {
  organizationId: string;
  branchId: string;
  actorRole: "member" | "trainer";
  eventType: GateEventType;
  idempotencyKey: string;
  latitude: number;
  longitude: number;
  gpsAccuracyM: number;
  dwellSeconds?: number;
  beaconUuid?: string | null;
  beaconMajor?: number | null;
  beaconMinor?: number | null;
  bleRssi?: number | null;
  deviceId?: string | null;
  isTest?: boolean;
  eventOccurredAt?: string | null;
  challengeToken?: string | null;
  gatewayId?: string | null;
  gatewayTimestamp?: string | null;
  gatewayNonce?: string | null;
  gatewaySignature?: string | null;
}

export interface BranchGateGateway {
  id: string;
  organizationId: string;
  branchId: string;
  label: string;
  gatewayKeyPrefix: string;
  isActive: boolean;
  lastSeenAt: string | null;
  createdAt: string;
}

export interface SubmitGateEventResult {
  status: GateEventStatus;
  action?: string;
  eventId?: string;
  attendanceRecordId?: string;
  shiftId?: string;
  intervalId?: string;
  shiftState?: TrainerShiftState;
  distanceMeters?: number;
  reason?: string;
  recordedAt?: string;
}
