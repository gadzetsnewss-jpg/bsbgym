"use client";

export interface QrKioskChallenge {
  challengeId: string;
  token: string;
  expiresAt: string;
  ttlSeconds: number;
  branchId: string;
  branchName: string;
}

export interface MemberSelfQrCheckInResult {
  status: "checked_in";
  attendanceId: string;
  branchId: string;
  branchName: string;
  checkInAt: string;
  method: "qr";
  memberName: string;
}

export interface StaffMemberPassCheckInResult {
  status: "checked_in";
  attendanceId: string;
  checkInAt: string;
  branchId: string;
  branchName: string;
  member: {
    id: string;
    code: string;
    fullName: string;
    photoUrl: string | null;
    status: string;
  };
  membership: {
    planName: string | null;
    status: string | null;
    endDate: string | null;
  };
}

export interface QrApiFailure {
  error: string;
  code?: string;
  status: number;
}

export function extractQrToken(rawValue: string): string {
  const trimmed = rawValue.trim();
  if (!trimmed) return "";

  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as { token?: unknown };
      if (typeof parsed.token === "string") {
        return parsed.token.trim();
      }
    } catch {
      // Fall through to raw string
    }
  }

  try {
    if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
      const url = new URL(trimmed);
      const tokenParam = url.searchParams.get("token");
      if (tokenParam) return tokenParam.trim();
    }
  } catch {
    // Ignore invalid URL
  }

  return trimmed;
}

export async function issueQrKioskChallenge(
  organizationId: string,
  branchId: string,
): Promise<{ data: QrKioskChallenge | null; error: QrApiFailure | null }> {
  try {
    const res = await fetch("/api/attendance/qr-kiosk", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ organizationId, branchId }),
    });
    const json = (await res.json()) as QrKioskChallenge & { error?: string; code?: string };
    if (!res.ok) {
      return {
        data: null,
        error: {
          error: json.error || "Unable to generate reception QR.",
          code: json.code,
          status: res.status,
        },
      };
    }
    return { data: json, error: null };
  } catch {
    return {
      data: null,
      error: { error: "Network error while refreshing QR.", status: 0 },
    };
  }
}

export async function submitMemberSelfQrCheckIn(input: {
  token: string;
  latitude?: number | null;
  longitude?: number | null;
  gpsAccuracyM?: number | null;
}): Promise<{ data: MemberSelfQrCheckInResult | null; error: QrApiFailure | null }> {
  try {
    const res = await fetch("/api/attendance/qr-self-checkin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    const json = (await res.json()) as MemberSelfQrCheckInResult & {
      error?: string;
      code?: string;
    };
    if (!res.ok) {
      return {
        data: null,
        error: {
          error: json.error || "Check-in could not be completed.",
          code: json.code,
          status: res.status,
        },
      };
    }
    return { data: json, error: null };
  } catch {
    return {
      data: null,
      error: {
        error: "You appear to be offline. Reconnect to mark QR attendance.",
        code: "offline",
        status: 0,
      },
    };
  }
}

export async function submitStaffMemberPassCheckIn(input: {
  organizationId: string;
  branchId: string;
  passToken: string;
  notes?: string;
}): Promise<{ data: StaffMemberPassCheckInResult | null; error: QrApiFailure | null }> {
  try {
    const res = await fetch("/api/attendance/member-pass-checkin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    const json = (await res.json()) as StaffMemberPassCheckInResult & {
      error?: string;
      code?: string;
    };
    if (!res.ok) {
      return {
        data: null,
        error: {
          error: json.error || "Member pass check-in rejected.",
          code: json.code,
          status: res.status,
        },
      };
    }
    return { data: json, error: null };
  } catch {
    return {
      data: null,
      error: {
        error: "Network error while verifying member pass.",
        code: "offline",
        status: 0,
      },
    };
  }
}
