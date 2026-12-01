import { NextResponse } from "next/server";
import { z } from "zod";
import { createServerSupabase, createServerSupabaseAdmin } from "@/lib/supabase/server";

const postQuerySchema = z.object({
  organizationId: z.string().uuid(),
  branchId: z.string().uuid().optional().nullable(),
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

function isValidCronAuth(request: Request): boolean {
  const cronSecret = process.env.CRON_SECRET;
  const authHeader = request.headers.get("authorization");
  return Boolean(cronSecret) && authHeader === `Bearer ${cronSecret}`;
}

/**
 * GET is strictly reserved for CRON_SECRET-authenticated scheduled execution.
 * Cookie-only or unauthenticated GET requests are always rejected with 401.
 */
export async function GET(request: Request) {
  if (!isValidCronAuth(request)) {
    return NextResponse.json(
      { error: "Unauthorized" },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  const admin = await createServerSupabaseAdmin();
  if (!admin) {
    return NextResponse.json(
      { error: "Service unavailable" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (admin.rpc as any)("run_scheduled_trainer_long_exit_check");
  if (error) {
    console.error("[check-long-exits] Cron RPC error:", error.message);
    return NextResponse.json(
      { error: "Scheduled long-exit check failed" },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }

  return NextResponse.json(
    { mode: "cron", escalatedCount: Number(data ?? 0) },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
}

/**
 * POST supports manual session-based execution with CSRF/Origin protection.
 * Never falls back from any present Authorization header (including whitespace) to cookies.
 */
export async function POST(request: Request) {
  if (request.headers.has("authorization")) {
    if (isValidCronAuth(request)) {
      return GET(request);
    }
    return NextResponse.json(
      { error: "Invalid Authorization header" },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  if (!isValidSameOriginCsrf(request)) {
    return NextResponse.json(
      { error: "Invalid request origin" },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  }

  const supabase = await createServerSupabase();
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
      { error: "Unauthorized" },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  const url = new URL(request.url);
  const parsed = postQuerySchema.safeParse({
    organizationId: url.searchParams.get("organizationId"),
    branchId: url.searchParams.get("branchId"),
  });
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid organizationId or branchId" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase.rpc as any)("check_trainer_long_exits", {
    p_org_id: parsed.data.organizationId,
    p_branch_id: parsed.data.branchId ?? null,
  });

  if (error) {
    console.error("[check-long-exits] Session RPC error:", error.message);
    return NextResponse.json(
      { error: "Authorization or validation failed" },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  }

  return NextResponse.json(
    { mode: "session", escalatedCount: Number(data ?? 0) },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
}
