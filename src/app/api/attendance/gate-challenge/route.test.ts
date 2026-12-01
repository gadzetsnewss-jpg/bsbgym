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

import { POST } from "./route";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const BRANCH_ID = "22222222-2222-4222-8222-222222222222";
const BEACON_ID = "33333333-3333-4333-8333-333333333333";
const GATEWAY_ID = "44444444-4444-4444-8444-444444444444";
const USER_ID = "55555555-5555-4555-8555-555555555555";
const OTHER_USER_ID = "66666666-6666-4666-8666-666666666666";
const VALID_SIG = "a".repeat(64);

function makeRequest(body: Record<string, unknown>, headers?: Record<string, string>) {
  return new Request("https://app.bsbfitforge.test/api/attendance/gate-challenge", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer user-jwt-token",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

describe("POST /api/attendance/gate-challenge", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUser.mockResolvedValue({
      data: { user: { id: USER_ID } },
      error: null,
    });
  });

  it("allows an authenticated user to request their own user-bound challenge", async () => {
    mockRpc.mockResolvedValue({
      data: {
        challengeToken: "gch_0123456789abcdef",
        expiresAt: "2026-12-01T08:01:30.000Z",
        beaconId: BEACON_ID,
        userId: USER_ID,
        direction: "entry",
      },
      error: null,
    });

    const res = await POST(
      makeRequest({
        organizationId: ORG_ID,
        branchId: BRANCH_ID,
        beaconId: BEACON_ID,
        expectedDirection: "entry",
        gatewayId: GATEWAY_ID,
        gatewayTimestamp: "2026-12-01T08:00:00.000Z",
        gatewayNonce: "nonce-12345678",
        gatewaySignature: VALID_SIG,
      }),
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({
      challengeToken: "gch_0123456789abcdef",
      expiresAt: "2026-12-01T08:01:30.000Z",
      beaconId: BEACON_ID,
      userId: USER_ID,
      direction: "entry",
    });
    expect(mockRpc).toHaveBeenCalledWith(
      "issue_gate_presence_challenge",
      expect.objectContaining({
        p_org_id: ORG_ID,
        p_branch_id: BRANCH_ID,
        p_beacon_id: BEACON_ID,
        p_expected_direction: "entry",
        p_target_user_id: USER_ID,
        p_gateway_id: GATEWAY_ID,
      }),
    );
  });

  it("rejects another user's targetUserId with 403 before calling the RPC", async () => {
    const res = await POST(
      makeRequest({
        organizationId: ORG_ID,
        branchId: BRANCH_ID,
        beaconId: BEACON_ID,
        expectedDirection: "entry",
        targetUserId: OTHER_USER_ID,
        gatewayId: GATEWAY_ID,
        gatewayTimestamp: "2026-12-01T08:00:00.000Z",
        gatewayNonce: "nonce-12345678",
        gatewaySignature: VALID_SIG,
      }),
    );

    expect(res.status).toBe(403);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("rejects missing gateway proof or invalid HMAC signature format", async () => {
    const missingProofRes = await POST(
      makeRequest({
        organizationId: ORG_ID,
        branchId: BRANCH_ID,
        beaconId: BEACON_ID,
        expectedDirection: "entry",
      }),
    );
    expect(missingProofRes.status).toBe(400);
    expect(mockRpc).not.toHaveBeenCalled();

    const badSigRes = await POST(
      makeRequest({
        organizationId: ORG_ID,
        branchId: BRANCH_ID,
        beaconId: BEACON_ID,
        expectedDirection: "entry",
        gatewayId: GATEWAY_ID,
        gatewayTimestamp: "2026-12-01T08:00:00.000Z",
        gatewayNonce: "nonce-12345678",
        gatewaySignature: "not-a-valid-hmac",
      }),
    );
    expect(badSigRes.status).toBe(400);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("maps expired timestamps, replayed nonces, and invalid HMAC rejections to 403", async () => {
    for (const reason of [
      "Gateway challenge timestamp expired",
      "Replay detected: gateway nonce already used",
      "Invalid gateway HMAC signature",
    ]) {
      mockRpc.mockResolvedValueOnce({
        data: { status: "rejected", reason },
        error: null,
      });

      const res = await POST(
        makeRequest({
          organizationId: ORG_ID,
          branchId: BRANCH_ID,
          beaconId: BEACON_ID,
          expectedDirection: "entry",
          gatewayId: GATEWAY_ID,
          gatewayTimestamp: "2026-12-01T08:00:00.000Z",
          gatewayNonce: "nonce-12345678",
          gatewaySignature: VALID_SIG,
        }),
      );

      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.error).toBe(reason);
    }
  });

  it("never uses service_role or exposes gateway_signing_secret in the route", () => {
    const routeSource = readFileSync(
      resolve(process.cwd(), "src/app/api/attendance/gate-challenge/route.ts"),
      "utf8",
    );
    expect(routeSource).not.toMatch(/SUPABASE_SERVICE_ROLE_KEY|service_role|gateway_signing_secret/);

    const migrationSql = readFileSync(
      resolve(process.cwd(), "supabase/migrations/20261130000047_automatic_gate_attendance.sql"),
      "utf8",
    );
    const challengeFnStart = migrationSql.indexOf("create or replace function public.issue_gate_presence_challenge");
    const challengeFnEnd = migrationSql.indexOf("-- 11. RPC: process_member_gate_event", challengeFnStart);
    const challengeSql = migrationSql.slice(challengeFnStart, challengeFnEnd);

    // Invalid HMAC is rejected before nonce insertion
    expect(challengeSql.indexOf("lower(v_clean_sig) is distinct from v_expected_sig")).toBeLessThan(
      challengeSql.indexOf("insert into public.gate_gateway_nonces"),
    );
    // Challenge consumption in _verify_gate_proof is user-bound and single-use
    expect(migrationSql).toContain("and user_id = p_uid");
    expect(migrationSql).toContain("and consumed_at is null");
    expect(migrationSql).toContain("set consumed_at = v_now");
  });

  it("accepts cookie-session CSRF Origin https://bsbgym.vercel.app and rejects cross-origin", async () => {
    const prevAppUrl = process.env.NEXT_PUBLIC_APP_URL;
    const prevSiteUrl = process.env.NEXT_PUBLIC_SITE_URL;
    process.env.NEXT_PUBLIC_APP_URL = "https://bsbgym.vercel.app";
    process.env.NEXT_PUBLIC_SITE_URL = "https://bsbgym.vercel.app";

    try {
      mockRpc.mockResolvedValueOnce({
        data: {
          challengeToken: "gch_cookie_origin_ok",
          expiresAt: "2026-12-01T08:01:30.000Z",
          beaconId: BEACON_ID,
          userId: USER_ID,
          direction: "entry",
        },
        error: null,
      });

      const okReq = new Request("https://bsbgym.vercel.app/api/attendance/gate-challenge", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://bsbgym.vercel.app",
        },
        body: JSON.stringify({
          organizationId: ORG_ID,
          branchId: BRANCH_ID,
          beaconId: BEACON_ID,
          expectedDirection: "entry",
          gatewayId: GATEWAY_ID,
          gatewayTimestamp: "2026-12-01T08:00:00.000Z",
          gatewayNonce: "nonce-12345678",
          gatewaySignature: VALID_SIG,
        }),
      });
      const okRes = await POST(okReq);
      expect(okRes.status).toBe(200);

      const badReq = new Request("https://bsbgym.vercel.app/api/attendance/gate-challenge", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://evil.example",
        },
        body: JSON.stringify({
          organizationId: ORG_ID,
          branchId: BRANCH_ID,
          beaconId: BEACON_ID,
          expectedDirection: "entry",
          gatewayId: GATEWAY_ID,
          gatewayTimestamp: "2026-12-01T08:00:00.000Z",
          gatewayNonce: "nonce-12345678",
          gatewaySignature: VALID_SIG,
        }),
      });
      const badRes = await POST(badReq);
      expect(badRes.status).toBe(403);
    } finally {
      if (prevAppUrl === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
      else process.env.NEXT_PUBLIC_APP_URL = prevAppUrl;
      if (prevSiteUrl === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
      else process.env.NEXT_PUBLIC_SITE_URL = prevSiteUrl;
    }
  });
});
