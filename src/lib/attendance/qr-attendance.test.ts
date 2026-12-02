import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockGetUser, mockRpc, mockCreateClient, mockCreateServerSupabase } = vi.hoisted(() => {
  const mockGetUser = vi.fn();
  const mockRpc = vi.fn();
  const mockClient = {
    auth: { getUser: mockGetUser },
    rpc: mockRpc,
  };
  const mockCreateClient = vi.fn(() => mockClient);
  const mockCreateServerSupabase = vi.fn(async () => mockClient);
  return { mockGetUser, mockRpc, mockCreateClient, mockCreateServerSupabase };
});

vi.mock("@supabase/supabase-js", () => ({
  createClient: mockCreateClient,
}));

vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: mockCreateServerSupabase,
}));

vi.mock("@/lib/env", () => ({
  env: {
    appName: "BSB FitForge",
    supabaseUrl: "https://example.supabase.co",
    supabaseAnonKey: "anon-key-only",
  },
}));

import { POST as postQrKiosk } from "@/app/api/attendance/qr-kiosk/route";
import { POST as postSelfCheckIn } from "@/app/api/attendance/qr-self-checkin/route";
import { POST as postStaffPassCheckIn } from "@/app/api/attendance/member-pass-checkin/route";
import { extractQrToken } from "@/lib/attendance/qr-client";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const BRANCH_ID = "22222222-2222-4222-8222-222222222222";
const USER_ID = "55555555-5555-4555-8555-555555555555";

function makeJsonReq(url: string, body: Record<string, unknown>) {
  return new Request(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer test-jwt",
    },
    body: JSON.stringify(body),
  });
}

describe("QR Attendance Systems (Mocked API + Migration 00048 Static Invariants)", () => {
  const migrationSql = readFileSync(
    resolve(process.cwd(), "supabase/migrations/20261201000048_qr_attendance_systems.sql"),
    "utf8",
  );

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUser.mockResolvedValue({ data: { user: { id: USER_ID } }, error: null });
  });

  it("1. Valid active kiosk QR records exactly one attendance", async () => {
    mockRpc.mockResolvedValueOnce({
      data: {
        status: "checked_in",
        attendanceId: "att-1",
        branchId: BRANCH_ID,
        branchName: "Rashulgarh",
        checkInAt: "2026-12-01T10:00:00.000Z",
        method: "qr",
        memberName: "Aarav",
      },
      error: null,
    });

    const res = await postSelfCheckIn(
      makeJsonReq("https://bsbgym.vercel.app/api/attendance/qr-self-checkin", {
        token: "qkc_0123456789abcdef0123456789abcdef",
      }),
    );

    expect(res.status).toBe(200);
    expect(mockRpc).toHaveBeenCalledTimes(1);
    expect(mockRpc).toHaveBeenCalledWith(
      "member_self_checkin_with_qr",
      expect.objectContaining({ p_token: "qkc_0123456789abcdef0123456789abcdef" }),
    );
  });

  it("2. Expired QR is rejected", async () => {
    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "22023", message: "QR code expired. Please scan the latest QR on the reception screen." },
    });

    const res = await postSelfCheckIn(
      makeJsonReq("https://bsbgym.vercel.app/api/attendance/qr-self-checkin", {
        token: "qkc_expired0123456789abcdef",
      }),
    );

    expect(res.status).toBe(400);
    expect(migrationSql).toContain("v_challenge.expires_at <= v_now");
  });

  it("3. Member A and Member B can both scan the same active QR, while Member A replay is rejected", async () => {
    const sharedToken = "qkc_shared0123456789abcdef012345";

    // Member A scans successfully
    mockGetUser.mockResolvedValueOnce({ data: { user: { id: USER_ID } }, error: null });
    mockRpc.mockResolvedValueOnce({
      data: { status: "checked_in", attendanceId: "att-a", branchId: BRANCH_ID, branchName: "Rashulgarh" },
      error: null,
    });
    const resA = await postSelfCheckIn(
      makeJsonReq("https://bsbgym.vercel.app/api/attendance/qr-self-checkin", { token: sharedToken }),
    );
    expect(resA.status).toBe(200);

    // Member B scans the exact same active QR successfully
    mockGetUser.mockResolvedValueOnce({ data: { user: { id: "66666666-6666-4666-8666-666666666666" } }, error: null });
    mockRpc.mockResolvedValueOnce({
      data: { status: "checked_in", attendanceId: "att-b", branchId: BRANCH_ID, branchName: "Rashulgarh" },
      error: null,
    });
    const resB = await postSelfCheckIn(
      makeJsonReq("https://bsbgym.vercel.app/api/attendance/qr-self-checkin", { token: sharedToken }),
    );
    expect(resB.status).toBe(200);

    // Member A attempts to replay the same QR and is rejected
    mockGetUser.mockResolvedValueOnce({ data: { user: { id: USER_ID } }, error: null });
    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "22023", message: "This QR code has already been used by your account." },
    });
    const replayA = await postSelfCheckIn(
      makeJsonReq("https://bsbgym.vercel.app/api/attendance/qr-self-checkin", { token: sharedToken }),
    );
    expect(replayA.status).toBe(400);

    // Migration 00048 enforces per-member uniqueness without global consumed_at
    expect(migrationSql).toContain("constraint uq_qr_kiosk_redemption_per_user unique (challenge_id, user_id)");
    expect(migrationSql).not.toContain("set consumed_at = v_now");
  });

  it("4. Cross-branch QR is rejected", async () => {
    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "42501", message: "Cross-branch QR rejected: this QR belongs to another branch" },
    });

    const res = await postSelfCheckIn(
      makeJsonReq("https://bsbgym.vercel.app/api/attendance/qr-self-checkin", {
        token: "qkc_otherbranch0123456789ab",
      }),
    );

    expect(res.status).toBe(403);
    expect(migrationSql).toContain("v_member.branch_id <> v_challenge.branch_id");
  });

  it("5. Frozen membership is rejected", async () => {
    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "42501", message: "check-in is not allowed during a membership freeze" },
    });

    const res = await postSelfCheckIn(
      makeJsonReq("https://bsbgym.vercel.app/api/attendance/qr-self-checkin", {
        token: "qkc_frozenmember0123456789",
      }),
    );

    expect(res.status).toBe(403);
    expect(migrationSql).toContain("from public.membership_freezes f");
  });

  it("6. Expired membership is rejected", async () => {
    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "42501", message: "member does not have an active membership" },
    });

    const res = await postSelfCheckIn(
      makeJsonReq("https://bsbgym.vercel.app/api/attendance/qr-self-checkin", {
        token: "qkc_expiredplan0123456789ab",
      }),
    );

    expect(res.status).toBe(403);
    expect(migrationSql).toContain("m.start_date <= v_check_date");
    expect(migrationSql).toContain("m.end_date >= v_check_date");
  });

  it("7. Already checked-in Member cannot create duplicate entry (409)", async () => {
    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "22023", message: "member already has an open check-in" },
    });

    const res = await postSelfCheckIn(
      makeJsonReq("https://bsbgym.vercel.app/api/attendance/qr-self-checkin", {
        token: "qkc_duplicate0123456789abcd",
      }),
    );

    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.code).toBe("already_checked_in");
  });

  it("8. Concurrent scans by same member are serialized with consistent lock order (gym_members -> member_pass_tokens)", () => {
    expect(migrationSql).toContain("from public.qr_kiosk_challenges\n  where nonce_hash = v_nonce_hash;");
    expect(migrationSql).toContain("from public.gym_members\n  where organization_id = v_challenge.organization_id\n    and user_id = v_uid\n  for update");
    expect(migrationSql).toContain("insert into public.qr_kiosk_redemptions");

    const staffFnSql = migrationSql.slice(
      migrationSql.indexOf("create or replace function public.staff_checkin_member_pass"),
    );
    const gymMemberLockPos = staffFnSql.indexOf("from public.gym_members");
    const passTokenLockPos = staffFnSql.indexOf("and member_id = v_locked_member.id\n  for update");
    expect(gymMemberLockPos).toBeGreaterThan(-1);
    expect(passTokenLockPos).toBeGreaterThan(gymMemberLockPos);
  });

  it("9. Valid Member Digital Pass is accepted by an authorized receptionist", async () => {
    mockRpc.mockResolvedValueOnce({
      data: {
        status: "checked_in",
        attendanceId: "att-2",
        checkInAt: "2026-12-01T10:05:00.000Z",
        branchId: BRANCH_ID,
        branchName: "Rashulgarh",
        member: { id: "m-1", code: "MEM-001", fullName: "Riya", photoUrl: null, status: "active" },
        membership: { planName: "Gold Annual", status: "active", endDate: "2027-01-01" },
      },
      error: null,
    });

    const res = await postStaffPassCheckIn(
      makeJsonReq("https://bsbgym.vercel.app/api/attendance/member-pass-checkin", {
        organizationId: ORG_ID,
        branchId: BRANCH_ID,
        passToken: "mpt_0123456789abcdef0123456789abcdef",
      }),
    );

    expect(res.status).toBe(200);
    expect(mockRpc).toHaveBeenCalledWith(
      "staff_checkin_member_pass",
      expect.objectContaining({
        p_org_id: ORG_ID,
        p_branch_id: BRANCH_ID,
        p_pass_token: "mpt_0123456789abcdef0123456789abcdef",
      }),
    );
  });

  it("10. Invalid or static Member Pass is rejected", async () => {
    const staticCodeRes = await postStaffPassCheckIn(
      makeJsonReq("https://bsbgym.vercel.app/api/attendance/member-pass-checkin", {
        organizationId: ORG_ID,
        branchId: BRANCH_ID,
        passToken: "MEM-0001-STATIC",
      }),
    );
    expect(staticCodeRes.status).toBe(400);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("11. Unauthorized staff cannot scan/mark another branch's attendance", async () => {
    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "42501", message: "insufficient branch privileges" },
    });

    const res = await postStaffPassCheckIn(
      makeJsonReq("https://bsbgym.vercel.app/api/attendance/member-pass-checkin", {
        organizationId: ORG_ID,
        branchId: BRANCH_ID,
        passToken: "mpt_validtoken0123456789ab",
      }),
    );

    expect(res.status).toBe(403);
  });

  it("12. Member cannot invoke receptionist-only kiosk or scanner endpoints", async () => {
    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "42501", message: "access denied: members cannot use the receptionist scanner" },
    });

    const scannerRes = await postStaffPassCheckIn(
      makeJsonReq("https://bsbgym.vercel.app/api/attendance/member-pass-checkin", {
        organizationId: ORG_ID,
        branchId: BRANCH_ID,
        passToken: "mpt_validtoken0123456789ab",
      }),
    );
    expect(scannerRes.status).toBe(403);

    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "42501", message: "access denied: members cannot issue kiosk QR challenges" },
    });
    const kioskRes = await postQrKiosk(
      makeJsonReq("https://bsbgym.vercel.app/api/attendance/qr-kiosk", {
        organizationId: ORG_ID,
        branchId: BRANCH_ID,
      }),
    );
    expect(kioskRes.status).toBe(403);
  });

  it("13. Wrong QR type is rejected by the corresponding workflow", async () => {
    const memberScannedPass = await postSelfCheckIn(
      makeJsonReq("https://bsbgym.vercel.app/api/attendance/qr-self-checkin", {
        token: "mpt_memberpass0123456789ab",
      }),
    );
    expect(memberScannedPass.status).toBe(400);
    expect((await memberScannedPass.json()).code).toBe("wrong_qr_type");

    const staffScannedKiosk = await postStaffPassCheckIn(
      makeJsonReq("https://bsbgym.vercel.app/api/attendance/member-pass-checkin", {
        organizationId: ORG_ID,
        branchId: BRANCH_ID,
        passToken: "qkc_kioskqr0123456789abcdef",
      }),
    );
    expect(staffScannedKiosk.status).toBe(400);
    expect((await staffScannedKiosk.json()).code).toBe("wrong_qr_type");
    expect(mockRpc).not.toHaveBeenCalled();

    expect(extractQrToken('{"token":"qkc_abc12345"}')).toBe("qkc_abc12345");
    expect(extractQrToken("https://bsbgym.vercel.app/scan?token=mpt_xyz98765")).toBe("mpt_xyz98765");
  });

  it("14. No service_role or private signing secrets reach QR routes or client modules", () => {
    const filesToCheck = [
      "src/lib/attendance/qr-http.ts",
      "src/lib/attendance/qr-client.ts",
      "src/app/api/attendance/qr-kiosk/route.ts",
      "src/app/api/attendance/qr-self-checkin/route.ts",
      "src/app/api/attendance/member-pass-checkin/route.ts",
      "src/components/attendance/qr-camera-scanner.tsx",
    ];
    for (const rel of filesToCheck) {
      const content = readFileSync(resolve(process.cwd(), rel), "utf8");
      expect(content).not.toMatch(/SUPABASE_SERVICE_ROLE_KEY|service_role|gateway_signing_secret/);
    }
  });

  it("15. Enforces cross-branch pass rejection, used/expired/revoked pass rejection, and attendance.create permission consistency", async () => {
    // Cross-branch Member Pass rejected with 403
    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "42501", message: "Cross-branch Member Pass rejected: member does not belong to this branch" },
    });
    const crossBranchRes = await postStaffPassCheckIn(
      makeJsonReq("https://bsbgym.vercel.app/api/attendance/member-pass-checkin", {
        organizationId: ORG_ID,
        branchId: BRANCH_ID,
        passToken: "mpt_otherbranch0123456789",
      }),
    );
    expect(crossBranchRes.status).toBe(403);
    expect(migrationSql).toContain("v_locked_member.branch_id <> p_branch_id");

    // Used / expired / revoked Member Pass rejected with 400
    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "22023", message: "Invalid, expired, or already used Member Digital Pass" },
    });
    const usedPassRes = await postStaffPassCheckIn(
      makeJsonReq("https://bsbgym.vercel.app/api/attendance/member-pass-checkin", {
        organizationId: ORG_ID,
        branchId: BRANCH_ID,
        passToken: "mpt_usedexpiredrevoked0123",
      }),
    );
    expect(usedPassRes.status).toBe(400);
    expect(migrationSql).toContain("v_pass.revoked_at is not null or v_pass.used_at is not null or v_pass.expires_at <= v_now");

    // Permission consistency: wrapper requires attendance.create matching create_attendance_record
    const staffFnSql = migrationSql.slice(
      migrationSql.indexOf("create or replace function public.staff_checkin_member_pass"),
    );
    expect(staffFnSql).toContain("perform public.require_org_permission(p_org_id, 'attendance.create');");
  });
});
