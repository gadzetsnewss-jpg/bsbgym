import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import { createServerSupabase } from "@/lib/supabase/server";
import { env } from "@/lib/env";

const MAX_BODY_BYTES = 16_384;

const gateEventSchema = z.object({
  organizationId: z.string().uuid(),
  branchId: z.string().uuid(),
  actorRole: z.enum(["member", "trainer"]),
  eventType: z.enum(["entry", "exit", "return", "test_ping"]),
  idempotencyKey: z.string().min(8).max(128),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  gpsAccuracyM: z.number().min(0).max(5000),
  dwellSeconds: z.number().int().min(0).max(86400).optional().default(0),
  beaconUuid: z.string().max(128).nullable().optional(),
  beaconMajor: z.number().int().min(0).max(65535).nullable().optional(),
  beaconMinor: z.number().int().min(0).max(65535).nullable().optional(),
  bleRssi: z.number().int().min(-120).max(0).nullable().optional(),
  deviceId: z.string().max(128).nullable().optional(),
  isTest: z.boolean().optional().default(false),
  eventOccurredAt: z.string().datetime().nullable().optional(),
  challengeToken: z.string().max(256).nullable().optional(),
  gatewayId: z.string().uuid().nullable().optional(),
  gatewayTimestamp: z.string().datetime().nullable().optional(),
  gatewayNonce: z.string().max(128).nullable().optional(),
  gatewaySignature: z.string().max(256).nullable().optional(),
});

function getAllowedOrigins(request: Request): Set<string> {
  const allowed = new Set<string>();
  const configured = [
    process.env.NEXT_PUBLIC_APP_URL,
    process.env.NEXT_PUBLIC_SITE_URL,
    process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : undefined,
  ];
  for (const raw of configured) {
    if (!raw) continue;
    try {
      allowed.add(new URL(raw).origin);
    } catch {
      // Ignore malformed env URL
    }
  }
  if (allowed.size === 0) {
    const host = request.headers.get("host");
    if (host) {
      try {
        const proto = new URL(request.url).protocol;
        allowed.add(`${proto}//${host}`);
      } catch {
        allowed.add(`https://${host}`);
        allowed.add(`http://${host}`);
      }
    }
  }
  return allowed;
}

function isValidSameOriginCsrf(request: Request): boolean {
  const allowedOrigins = getAllowedOrigins(request);
  if (allowedOrigins.size === 0) return false;

  const origin = request.headers.get("origin");
  if (origin) {
    try {
      return allowedOrigins.has(new URL(origin).origin);
    } catch {
      return false;
    }
  }

  const referer = request.headers.get("referer");
  if (referer) {
    try {
      return allowedOrigins.has(new URL(referer).origin);
    } catch {
      return false;
    }
  }

  return false;
}

function isJsonContentType(request: Request): boolean {
  const raw = request.headers.get("content-type");
  if (!raw) return false;
  const mediaType = raw.split(";")[0]?.trim().toLowerCase();
  return mediaType === "application/json";
}

async function readBoundedJsonBody(
  request: Request,
): Promise<{ ok: true; data: unknown } | { ok: false; status: number; error: string }> {
  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader !== null) {
    const declaredBytes = Number(contentLengthHeader);
    if (Number.isFinite(declaredBytes) && declaredBytes > MAX_BODY_BYTES) {
      return { ok: false, status: 413, error: "Payload too large" };
    }
  }

  if (!request.body) {
    return { ok: false, status: 400, error: "Request body is required" };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > MAX_BODY_BYTES) {
          try {
            await reader.cancel();
          } catch {
            // Preserve 413 status even if stream cancellation throws
          }
          return { ok: false, status: 413, error: "Payload too large" };
        }
        chunks.push(value);
      }
    }
  } catch {
    return { ok: false, status: 400, error: "Unable to read request body" };
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(combined);
    return { ok: true, data: JSON.parse(decoded) };
  } catch {
    return { ok: false, status: 400, error: "Invalid JSON payload" };
  }
}

export async function POST(request: Request) {
  // Never fall back to cookies if Authorization header is present in any form
  const hasAuthHeader = request.headers.has("authorization");
  const authHeader = request.headers.get("authorization");
  const bearerToken =
    authHeader && authHeader.toLowerCase().startsWith("bearer ")
      ? authHeader.slice(7).trim()
      : null;

  if (hasAuthHeader && !bearerToken) {
    return NextResponse.json(
      { error: "Invalid Authorization header" },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  // Cookie-session requests must pass same-origin Origin/Referer CSRF validation
  if (!hasAuthHeader && !isValidSameOriginCsrf(request)) {
    return NextResponse.json(
      { error: "Invalid request origin" },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  }

  if (!isJsonContentType(request)) {
    return NextResponse.json(
      { error: "Content-Type must be application/json" },
      { status: 415, headers: { "Cache-Control": "no-store" } },
    );
  }

  const bodyResult = await readBoundedJsonBody(request);
  if (!bodyResult.ok) {
    return NextResponse.json(
      { error: bodyResult.error },
      { status: bodyResult.status, headers: { "Cache-Control": "no-store" } },
    );
  }

  const parsed = gateEventSchema.safeParse(bodyResult.data);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed", details: parsed.error.flatten().fieldErrors },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  let supabase = null;
  if (bearerToken) {
    if (env.supabaseUrl && env.supabaseAnonKey) {
      supabase = createClient(env.supabaseUrl, env.supabaseAnonKey, {
        global: { headers: { Authorization: `Bearer ${bearerToken}` } },
        auth: { persistSession: false, autoRefreshToken: false },
      });
    }
  } else {
    supabase = await createServerSupabase();
  }

  if (!supabase) {
    return NextResponse.json(
      { error: "Service unavailable" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();
  if (authError || !user) {
    return NextResponse.json(
      { error: "Authentication required" },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  const input = parsed.data;
  if (input.actorRole === "member" && input.eventType === "return") {
    return NextResponse.json(
      { error: "Members cannot submit 'return' gate events" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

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
    p_dwell_seconds: input.dwellSeconds,
    p_beacon_uuid: input.beaconUuid ?? null,
    p_beacon_major: input.beaconMajor ?? null,
    p_beacon_minor: input.beaconMinor ?? null,
    p_ble_rssi: input.bleRssi ?? null,
    p_device_id: input.deviceId ?? null,
    p_is_test: input.isTest,
    p_event_occurred_at: input.eventOccurredAt ?? null,
    p_challenge_token: input.challengeToken ?? null,
    p_gateway_id: input.gatewayId ?? null,
    p_gateway_timestamp: input.gatewayTimestamp ?? null,
    p_gateway_nonce: input.gatewayNonce ?? null,
    p_gateway_signature: input.gatewaySignature ?? null,
  });

  if (error) {
    if (typeof error.message === "string" && error.message.includes("RATE_LIMIT_EXCEEDED")) {
      return NextResponse.json(
        { error: "Too many gate event requests. Please retry shortly." },
        { status: 429, headers: { "Retry-After": "60", "Cache-Control": "no-store" } },
      );
    }

    const pgCode = typeof (error as { code?: unknown }).code === "string"
      ? (error as { code: string }).code
      : "";

    if (pgCode === "28000") {
      return NextResponse.json(
        { error: "Authentication required" },
        { status: 401, headers: { "Cache-Control": "no-store" } },
      );
    }

    if (pgCode === "42501") {
      return NextResponse.json(
        { error: "Forbidden" },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      );
    }

    if (pgCode === "22023" || pgCode === "22P02") {
      return NextResponse.json(
        { error: "Invalid gate event parameters" },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    console.error("[gate-event] Transient/unexpected RPC error:", error.message);
    return NextResponse.json(
      { error: "Temporary service error processing gate event" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  const resultRecord =
    data && typeof data === "object" ? (data as Record<string, unknown>) : null;

  if (resultRecord?.status === "rate_limited") {
    return NextResponse.json(
      { error: "Too many gate event requests. Please retry shortly.", result: data },
      { status: 429, headers: { "Retry-After": "60", "Cache-Control": "no-store" } },
    );
  }

  // Accepted, duplicate, test_only, and terminal business-rejected outcomes return HTTP 200
  // so native offline queues remove processed events without purging valid auth tokens.
  return NextResponse.json(
    { result: data },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
}
