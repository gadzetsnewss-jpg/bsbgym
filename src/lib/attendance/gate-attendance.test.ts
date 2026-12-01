import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  getNativeGateCapabilities,
  createGateIdempotencyKey,
  purgeNativeGateOnSignOut,
  setGateAutoConsent,
  getGateAutoConsent,
} from "./native-gate-bridge";

const MIGRATION_00047_PATH = path.resolve(
  process.cwd(),
  "supabase/migrations/20261130000047_automatic_gate_attendance.sql",
);

const mockGetUser = vi.fn();
const mockRpc = vi.fn();
const mockAdminRpc = vi.fn();
const mockBearerGetUser = vi.fn();
const mockBearerRpc = vi.fn();

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({
    auth: { getUser: mockBearerGetUser },
    rpc: mockBearerRpc,
  })),
}));

vi.mock("@/lib/env", () => ({
  env: {
    appName: "BSB FitForge",
    supabaseUrl: "https://example.supabase.co",
    supabaseAnonKey: "anon-key-test",
  },
  isSupabaseConfigured: true,
}));

vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: vi.fn(async () => ({
    auth: { getUser: mockGetUser },
    rpc: mockRpc,
  })),
  createServerSupabaseAdmin: vi.fn(async () => ({
    rpc: mockAdminRpc,
  })),
}));

describe("Migration 00047: Final Security Patch & State Machine", () => {
  const sql = fs.readFileSync(MIGRATION_00047_PATH, "utf8");

  it("1-3. validates HMAC signature BEFORE consuming nonce so invalid HMAC cannot burn valid nonce", () => {
    const verifyFnStart = sql.indexOf("create or replace function public._verify_gate_proof(");
    const verifyFnEnd = sql.indexOf("revoke all on function public._verify_gate_proof(");
    const verifyFn = sql.slice(verifyFnStart, verifyFnEnd);

    const sigCheckIdx = verifyFn.indexOf("is distinct from v_expected_sig");
    const nonceInsertIdx = verifyFn.indexOf("insert into public.gate_gateway_nonces");
    expect(sigCheckIdx).toBeGreaterThan(0);
    expect(nonceInsertIdx).toBeGreaterThan(sigCheckIdx);
    expect(verifyFn).toContain("if p_org_id is null or p_branch_id is null or p_uid is null");
    expect(verifyFn).toContain("or p_event_type is null or p_event_type not in ('entry', 'exit', 'return')");
    expect(verifyFn).toContain("v_clean_sig !~ '^[0-9a-fA-F]{64}$'");
    expect(verifyFn).toContain("v_clean_nonce !~ '^[A-Za-z0-9._-]+$'");
    expect(verifyFn).toContain("Replay detected: gateway nonce already used");

    const challengeFnStart = sql.indexOf("create or replace function public.issue_gate_presence_challenge(");
    const challengeFnEnd = sql.indexOf("revoke all on function public.issue_gate_presence_challenge(");
    const challengeFn = sql.slice(challengeFnStart, challengeFnEnd);
    expect(challengeFn).toContain("if p_expected_direction is null or p_expected_direction not in ('entry', 'exit', 'return') then");
    expect(challengeFn.indexOf("is distinct from v_expected_sig")).toBeLessThan(
      challengeFn.indexOf("insert into public.gate_gateway_nonces"),
    );

    // Fail-closed NULL event_type check in both Member & Trainer RPCs before rate-limit/proof
    const memberFnStart = sql.indexOf("create or replace function public.process_member_gate_event(");
    const trainerFnStart = sql.indexOf("create or replace function public.process_trainer_gate_event(");
    const memberFn = sql.slice(memberFnStart, trainerFnStart);
    expect(memberFn).toContain("if p_event_type is null or p_event_type not in ('entry', 'exit', 'test_ping') then");
    expect(memberFn.indexOf("if p_event_type is null")).toBeLessThan(memberFn.indexOf("_consume_gate_rate_limit"));
  });

  it("4-5. binds complete telemetry into HMAC and validates coordinates/telemetry at SQL RPC level", () => {
    expect(sql).toContain("round(p_latitude::numeric, 6)::text");
    expect(sql).toContain("round(p_longitude::numeric, 6)::text");
    expect(sql).toContain("round(p_gps_accuracy_m::numeric, 2)::text");
    expect(sql).toContain("coalesce(p_dwell_seconds, 0)::text");
    expect(sql).toContain("coalesce(p_ble_rssi, 0)::text");
    expect(sql).toContain("Valid latitude (-90..90) and longitude (-180..180) are required");
    expect(sql).toContain("Valid GPS accuracy (0..5000m) is required");
    expect(sql).toContain("Invalid ble_rssi range (-120..0)");
  });

  it("6-7. removes client-controlled test-mode trust and prevents test events from updating gate health", () => {
    expect(sql).toContain("Test mode requires branch test_mode enabled or attendance.manage permission");
    expect(sql).toContain("v_effective_test := v_gate.test_mode or ((p_is_test or p_event_type = 'test_ping') and v_can_test);");
    expect(sql).toContain("Update operational gate-health telemetry ONLY for verified non-test events");
  });

  it("8-10. enforces transaction-safe rate limits, advisory-lock idempotency, and verified-gateway-only buckets", () => {
    expect(sql).toContain("create table if not exists public.gate_rate_limits");
    expect(sql).toContain("create or replace function public._consume_gate_rate_limit(");
    expect(sql).toContain("on conflict (scope_key) do update set");
    expect(sql).toContain("limit 200");
    expect(sql).toContain("'member_org:' || p_org_id::text || ':' || v_uid::text");
    expect(sql).toContain("'trainer_org:' || p_org_id::text || ':' || v_uid::text");
    expect(sql).toContain("'challenge_org:' || v_gateway.organization_id::text || ':' || coalesce(v_uid::text, 'service_role')");
    expect(sql).toContain("'challenge_gw:' || v_gateway.id::text");

    // Challenge RPC validates org membership, branch access, AND active gateway BEFORE creating any rate-limit bucket
    const challengeFnStart = sql.indexOf("create or replace function public.issue_gate_presence_challenge(");
    const challengeFnEnd = sql.indexOf("revoke all on function public.issue_gate_presence_challenge(");
    const challengeFn = sql.slice(challengeFnStart, challengeFnEnd);
    const orgMemberCheckIdx = challengeFn.indexOf("public.is_org_member(p_org_id)");
    const branchCheckIdx = challengeFn.indexOf("public.user_has_branch_access(p_org_id, p_branch_id)");
    const gwLookupIdx = challengeFn.indexOf("from public.branch_gate_gateways");
    const orgLimitIdx = challengeFn.indexOf("'challenge_org:'");
    const gwLimitIdx = challengeFn.indexOf("'challenge_gw:'");
    const hmacCheckIdx = challengeFn.indexOf("is distinct from v_expected_sig");
    const nonceInsertIdx = challengeFn.indexOf("insert into public.gate_gateway_nonces");

    expect(orgMemberCheckIdx).toBeGreaterThan(0);
    expect(branchCheckIdx).toBeGreaterThan(orgMemberCheckIdx);
    expect(gwLookupIdx).toBeGreaterThan(branchCheckIdx);
    expect(orgLimitIdx).toBeGreaterThan(gwLookupIdx);
    expect(gwLimitIdx).toBeGreaterThan(orgLimitIdx);
    expect(hmacCheckIdx).toBeGreaterThan(gwLimitIdx);
    expect(nonceInsertIdx).toBeGreaterThan(hmacCheckIdx);
    expect(challengeFn).toContain("return jsonb_build_object('status', 'rejected', 'reason', 'Invalid gateway HMAC signature');");
    expect(challengeFn).toContain("'status', 'rate_limited'");
    expect(challengeFn).not.toContain("coalesce(auth.uid()::text, current_user)");
    expect(challengeFn).toContain("current_setting('request.jwt.claim.role', true)");
    expect(challengeFn).toContain("session_user not in ('postgres', 'service_role')");
    expect(sql).toContain("grant execute on function public.issue_gate_presence_challenge(\n  uuid, uuid, uuid, text, uuid, uuid, timestamptz, text, text\n) to authenticated, service_role;");

    // Both Member & Trainer RPCs acquire pg_advisory_xact_lock -> re-check gate_attendance_events -> charge rate limit
    const memberFnStart = sql.indexOf("create or replace function public.process_member_gate_event(");
    const trainerFnStart = sql.indexOf("create or replace function public.process_trainer_gate_event(");
    const classifyFnStart = sql.indexOf("create or replace function public.classify_trainer_exit_interval(");
    const memberFn = sql.slice(memberFnStart, trainerFnStart);
    const trainerFn = sql.slice(trainerFnStart, classifyFnStart);

    for (const fnBody of [memberFn, trainerFn]) {
      const lockIdx = fnBody.indexOf("pg_advisory_xact_lock(");
      const idempIdx = fnBody.indexOf("from public.gate_attendance_events");
      const rateIdx = fnBody.indexOf("_consume_gate_rate_limit(");
      expect(lockIdx).toBeGreaterThan(0);
      expect(idempIdx).toBeGreaterThan(lockIdx);
      expect(rateIdx).toBeGreaterThan(idempIdx);
      expect(fnBody).toContain("'status', 'rate_limited'");
    }
  });

  it("15c. enforces strict Trainer shift state machine and return state/interval consistency", () => {
    const trainerFnStart = sql.indexOf("create or replace function public.process_trainer_gate_event(");
    const classifyFnStart = sql.indexOf("create or replace function public.classify_trainer_exit_interval(");
    const trainerFn = sql.slice(trainerFnStart, classifyFnStart);

    expect(trainerFn).toContain("if p_event_type is null or p_event_type not in ('entry', 'exit', 'return', 'test_ping') then");
    expect(trainerFn).toContain("Trainer already has an open shift; cannot start a new shift with entry");
    expect(trainerFn).toContain("Trainer has no open exit interval to return from");
    expect(trainerFn).toContain("if found or v_open_shift.shift_state <> 'on_duty_inside' then");
    expect(trainerFn).toContain("Trainer is already outside on an open exit interval");
    expect(trainerFn).toContain("v_open_interval.interval_type in ('short_personal_exit', 'unclassified_exit') and v_open_shift.shift_state <> 'temporarily_outside'");
    expect(trainerFn).toContain("v_open_interval.interval_type = 'break' and v_open_shift.shift_state <> 'on_break'");
    expect(trainerFn).toContain("v_open_interval.interval_type = 'official_gym_work' and v_open_shift.shift_state <> 'official_work_outside'");
    expect(trainerFn).toContain("Trainer shift_state and open interval_type are inconsistent");
  });

  it("15a. preserves verified membership_freezes, Trainer branch isolation, payroll locks, and SKIP LOCKED cron", () => {
    expect(sql).not.toContain("member_freeze_requests");
    expect(sql).toContain("from public.membership_freezes f");
    expect(sql).toContain("if v_open_shift.id is not null and v_open_shift.branch_id <> p_branch_id then");
    expect(sql).toContain("if v_shift.is_payroll_finalized then");
    expect(sql).toContain("for update of tsi skip locked");
  });

  it("15b. explicitly revokes EXECUTE from PUBLIC and anon on every function and uses fixed search_path", () => {
    const fnNames = [
      "calculate_haversine_distance_m",
      "_consume_gate_rate_limit",
      "_verify_gate_proof",
      "upsert_branch_gate_config",
      "upsert_branch_gate_beacon",
      "delete_branch_gate_beacon",
      "register_branch_gate_gateway",
      "revoke_branch_gate_gateway",
      "issue_gate_presence_challenge",
      "process_member_gate_event",
      "process_trainer_gate_event",
      "classify_trainer_exit_interval",
      "_recalculate_trainer_shift_hours",
      "end_trainer_shift",
      "check_trainer_long_exits",
      "run_scheduled_trainer_long_exit_check",
    ];
    for (const fn of fnNames) {
      const revokeRegex = new RegExp(`revoke all on function public\\.${fn}\\([\\s\\S]*?from public, anon`, "i");
      expect(sql).toMatch(revokeRegex);
    }
    const secDefMatches = sql.match(/\nsecurity definer\n/gi) ?? [];
    const searchPathMatches = sql.match(/\nset search_path = public\n/gi) ?? [];
    expect(secDefMatches.length).toBe(15);
    expect(searchPathMatches.length).toBe(secDefMatches.length);
  });
});

describe("API /api/attendance/gate-event: Streaming Size Limit & DB 429 Handling", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("14. rejects oversized Content-Length and oversized streamed UTF-8 body with 413 even if reader.cancel throws", async () => {
    const { POST } = await import("@/app/api/attendance/gate-event/route");

    const validHeaders = {
      host: "app.bsbfitforge.com",
      origin: "https://app.bsbfitforge.com",
      "content-type": "application/json; charset=utf-8",
    };

    // Case A: Content-Length > 16384
    const headerOversizedRes = await POST(
      new Request("https://app.bsbfitforge.com/api/attendance/gate-event", {
        method: "POST",
        headers: { ...validHeaders, "content-length": "20000" },
        body: "{}",
      }),
    );
    expect(headerOversizedRes.status).toBe(413);

    // Case B: Streamed multi-byte UTF-8 payload exceeding 16384 bytes where cancel() throws
    let chunksRead = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksRead++;
        controller.enqueue(new TextEncoder().encode("€".repeat(5000)));
      },
      cancel() {
        throw new Error("cancel failed");
      },
    });
    const streamReq = new Request("https://app.bsbfitforge.com/api/attendance/gate-event", {
      method: "POST",
      headers: validHeaders,
      body: stream,
      // @ts-expect-error duplex required in Node fetch Request for ReadableStream
      duplex: "half",
    });
    const streamRes = await POST(streamReq);
    expect(streamRes.status).toBe(413);
    expect(chunksRead).toBe(2);
  });

  it("rejects non-JSON Content-Type (415) and cookie cross-origin POST (403); allows same-origin cookie POST (200)", async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: "u-cookie" } }, error: null });
    mockRpc.mockResolvedValue({ data: { status: "accepted" }, error: null });
    const { POST } = await import("@/app/api/attendance/gate-event/route");

    const payload = JSON.stringify({
      organizationId: "11111111-1111-4111-8111-111111111111",
      branchId: "22222222-2222-4222-8222-222222222222",
      actorRole: "member",
      eventType: "entry",
      idempotencyKey: "member-entry-12345678",
      latitude: 28.6139,
      longitude: 77.209,
      gpsAccuracyM: 12,
    });

    // Cross-origin cookie POST rejected (403)
    const crossRes = await POST(
      new Request("https://app.bsbfitforge.com/api/attendance/gate-event", {
        method: "POST",
        headers: {
          host: "app.bsbfitforge.com",
          origin: "https://evil.example.com",
          "content-type": "application/json",
        },
        body: payload,
      }),
    );
    expect(crossRes.status).toBe(403);

    // Non-JSON Content-Type rejected (415)
    const nonJsonRes = await POST(
      new Request("https://app.bsbfitforge.com/api/attendance/gate-event", {
        method: "POST",
        headers: {
          host: "app.bsbfitforge.com",
          origin: "https://app.bsbfitforge.com",
          "content-type": "text/plain",
        },
        body: payload,
      }),
    );
    expect(nonJsonRes.status).toBe(415);

    // Same-origin cookie POST accepted (200)
    const sameOriginRes = await POST(
      new Request("https://app.bsbfitforge.com/api/attendance/gate-event", {
        method: "POST",
        headers: {
          host: "app.bsbfitforge.com",
          origin: "https://app.bsbfitforge.com",
          "content-type": "application/json; charset=utf-8",
        },
        body: payload,
      }),
    );
    expect(sameOriginRes.status).toBe(200);
  });

  it("maps rate_limited to 429, business rejected to 200 (no token purge), 42501 to 403, and transient RPC error to 503", async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: "u-rate" } }, error: null });
    const { POST } = await import("@/app/api/attendance/gate-event/route");

    const makeReq = () =>
      new Request("https://app.bsbfitforge.com/api/attendance/gate-event", {
        method: "POST",
        headers: {
          host: "app.bsbfitforge.com",
          origin: "https://app.bsbfitforge.com",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          organizationId: "11111111-1111-4111-8111-111111111111",
          branchId: "22222222-2222-4222-8222-222222222222",
          actorRole: "member",
          eventType: "entry",
          idempotencyKey: "member-entry-12345678",
          latitude: 28.6139,
          longitude: 77.209,
          gpsAccuracyM: 12,
        }),
      });

    // Structured rate_limited JSON from RPC -> 429 + Retry-After
    mockRpc.mockResolvedValueOnce({
      data: { status: "rate_limited", reason: "RATE_LIMIT_EXCEEDED: Too many gate event requests" },
      error: null,
    });
    const jsonLimitRes = await POST(makeReq());
    expect(jsonLimitRes.status).toBe(429);
    expect(jsonLimitRes.headers.get("retry-after")).toBe("60");
    expect(jsonLimitRes.headers.get("cache-control")).toBe("no-store");

    // Business rejection -> HTTP 200 with result.status='rejected' (native queue removes event without purging token)
    mockRpc.mockResolvedValueOnce({
      data: { status: "rejected", reason: "Outside configured branch geofence radius" },
      error: null,
    });
    const jsonRejectedRes = await POST(makeReq());
    expect(jsonRejectedRes.status).toBe(200);
    expect(jsonRejectedRes.headers.get("cache-control")).toBe("no-store");
    expect(await jsonRejectedRes.json()).toEqual({
      result: { status: "rejected", reason: "Outside configured branch geofence radius" },
    });

    // Genuine permission failure (42501) -> 403
    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "42501", message: "Not a member of organization" },
    });
    const forbiddenRes = await POST(makeReq());
    expect(forbiddenRes.status).toBe(403);

    // Transient DB / unexpected RPC error -> retryable 503 (never 403)
    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "57014", message: "canceling statement due to statement timeout" },
    });
    const transientRes = await POST(makeReq());
    expect(transientRes.status).toBe(503);
    expect(transientRes.headers.get("cache-control")).toBe("no-store");
  });

  it("never falls back from empty/whitespace/malformed Authorization to cookies, and supports valid Bearer JWT", async () => {
    const { POST } = await import("@/app/api/attendance/gate-event/route");
    const payload = JSON.stringify({
      organizationId: "11111111-1111-4111-8111-111111111111",
      branchId: "22222222-2222-4222-8222-222222222222",
      actorRole: "member",
      eventType: "entry",
      idempotencyKey: "member-entry-12345678",
      latitude: 28.6139,
      longitude: 77.209,
      gpsAccuracyM: 12,
    });

    for (const badAuth of ["", "   ", "Basic invalid", "Bearer   "]) {
      const res = await POST(
        new Request("https://app.bsbfitforge.com/api/attendance/gate-event", {
          method: "POST",
          headers: {
            host: "app.bsbfitforge.com",
            origin: "https://app.bsbfitforge.com",
            "content-type": "application/json",
            Authorization: badAuth,
          },
          body: payload,
        }),
      );
      expect(res.status).toBe(401);
      expect(mockGetUser).not.toHaveBeenCalled();
    }

    // Valid Bearer JWT works without Origin/Referer
    mockBearerGetUser.mockResolvedValue({ data: { user: { id: "u-jwt" } }, error: null });
    mockBearerRpc.mockResolvedValue({ data: { status: "accepted" }, error: null });
    const jwtRes = await POST(
      new Request("https://app.bsbfitforge.com/api/attendance/gate-event", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Authorization: "Bearer valid-supabase-jwt",
        },
        body: payload,
      }),
    );
    expect(jwtRes.status).toBe(200);
    expect(mockBearerGetUser).toHaveBeenCalledTimes(1);
    expect(mockBearerRpc).toHaveBeenCalledTimes(1);
  });
});

describe("API /api/attendance/check-long-exits: Cron GET & CSRF POST", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("11. rejects cookie-only or unauthenticated GET with 401 (never runs session workflow on GET)", async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: "mgr-1" } }, error: null });
    const { GET } = await import("@/app/api/attendance/check-long-exits/route");

    const res = await GET(
      new Request("http://localhost/api/attendance/check-long-exits?organizationId=11111111-1111-4111-8111-111111111111"),
    );
    expect(res.status).toBe(401);
    expect(mockRpc).not.toHaveBeenCalled();
    expect(mockAdminRpc).not.toHaveBeenCalled();
  });

  it("12. executes scheduled processing on valid CRON_SECRET GET with Cache-Control: no-store", async () => {
    process.env.CRON_SECRET = "test-cron-secret";
    mockAdminRpc.mockResolvedValue({ data: 3, error: null });
    const { GET } = await import("@/app/api/attendance/check-long-exits/route");

    const res = await GET(
      new Request("http://localhost/api/attendance/check-long-exits", {
        headers: { Authorization: "Bearer test-cron-secret" },
      }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ mode: "cron", escalatedCount: 3 });
    delete process.env.CRON_SECRET;
  });

  it("13. rejects empty/whitespace Authorization on POST (401), rejects CSRF/Origin (403), and allows same-origin POST (200)", async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: "mgr-1" } }, error: null });
    mockRpc.mockResolvedValue({ data: 1, error: null });
    const { POST } = await import("@/app/api/attendance/check-long-exits/route");

    for (const badAuth of ["", "   ", "Bearer invalid"]) {
      const badAuthRes = await POST(
        new Request("https://app.bsbfitforge.com/api/attendance/check-long-exits?organizationId=11111111-1111-4111-8111-111111111111", {
          method: "POST",
          headers: {
            host: "app.bsbfitforge.com",
            origin: "https://app.bsbfitforge.com",
            Authorization: badAuth,
          },
        }),
      );
      expect(badAuthRes.status).toBe(401);
      expect(mockGetUser).not.toHaveBeenCalled();
    }

    const crossOriginRes = await POST(
      new Request("https://app.bsbfitforge.com/api/attendance/check-long-exits?organizationId=11111111-1111-4111-8111-111111111111", {
        method: "POST",
        headers: { host: "app.bsbfitforge.com", origin: "https://evil.example.com" },
      }),
    );
    expect(crossOriginRes.status).toBe(403);

    const sameOriginRes = await POST(
      new Request("https://app.bsbfitforge.com/api/attendance/check-long-exits?organizationId=11111111-1111-4111-8111-111111111111", {
        method: "POST",
        headers: { host: "app.bsbfitforge.com", origin: "https://app.bsbfitforge.com" },
      }),
    );
    expect(sameOriginRes.status).toBe(200);
    expect(sameOriginRes.headers.get("cache-control")).toBe("no-store");
    expect(await sameOriginRes.json()).toEqual({ mode: "session", escalatedCount: 1 });
  });
});

describe("Native Capacitor Bridge & Logout Purge", () => {
  it("never presents a standard browser PWA as supporting background geofencing or BLE", () => {
    const caps = getNativeGateCapabilities();
    expect(caps.isNativeCapacitor).toBe(false);
    expect(caps.supportsBackgroundGeofence).toBe(false);
    expect(caps.supportsBackgroundBle).toBe(false);
  });

  it("purges consent and native monitoring on sign-out", async () => {
    const k1 = createGateIdempotencyKey("member", "entry");
    const k2 = createGateIdempotencyKey("member", "entry");
    expect(k1).not.toBe(k2);

    const storage = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => storage.set(k, v),
        removeItem: (k: string) => storage.delete(k),
      },
    });
    const stopMock = vi.fn(async () => {});
    (window as unknown as { Capacitor?: unknown }).Capacitor = {
      Plugins: { GateAttendancePlugin: { stopMonitoring: stopMock } },
    };

    setGateAutoConsent(true);
    expect(getGateAutoConsent()).toBe(true);
    await purgeNativeGateOnSignOut();
    expect(getGateAutoConsent()).toBe(false);
    expect(stopMock).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });
});
