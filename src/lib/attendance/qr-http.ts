import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { createServerSupabase } from "@/lib/supabase/server";
import { env } from "@/lib/env";

const MAX_BODY_BYTES = 16_384;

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
            // Preserve 413 status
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

export async function authenticateQrJsonRequest(request: Request): Promise<
  | {
      ok: true;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      supabase: any;
      user: { id: string };
      body: unknown;
    }
  | { ok: false; response: NextResponse }
> {
  const hasAuthHeader = request.headers.has("authorization");
  const authHeader = request.headers.get("authorization");
  const bearerToken =
    authHeader && authHeader.toLowerCase().startsWith("bearer ")
      ? authHeader.slice(7).trim()
      : null;

  if (hasAuthHeader && !bearerToken) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Invalid Authorization header" },
        { status: 401, headers: { "Cache-Control": "no-store" } },
      ),
    };
  }

  if (!hasAuthHeader && !isValidSameOriginCsrf(request)) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Invalid request origin" },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      ),
    };
  }

  if (!isJsonContentType(request)) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Content-Type must be application/json" },
        { status: 415, headers: { "Cache-Control": "no-store" } },
      ),
    };
  }

  const bodyResult = await readBoundedJsonBody(request);
  if (!bodyResult.ok) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: bodyResult.error },
        { status: bodyResult.status, headers: { "Cache-Control": "no-store" } },
      ),
    };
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
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Service unavailable" },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      ),
    };
  }

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Authentication required" },
        { status: 401, headers: { "Cache-Control": "no-store" } },
      ),
    };
  }

  return { ok: true, supabase, user, body: bodyResult.data };
}

export function mapQrRpcError(error: { message?: string; code?: string }): NextResponse {
  const message = error.message ?? "Attendance request failed";
  const code = typeof error.code === "string" ? error.code : "";

  if (code === "28000" || /not authenticated/i.test(message)) {
    return NextResponse.json(
      { error: message },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  if (
    code === "42501" ||
    /access denied|insufficient|cross-branch|not an organization|not an active member|suspended|inactive|freeze|active membership|pending|cancelled|already has an open/i.test(
      message,
    )
  ) {
    const isDuplicate = /already has an open check-in|already checked in/i.test(message);
    return NextResponse.json(
      { error: message, code: isDuplicate ? "already_checked_in" : "forbidden_or_rejected" },
      { status: isDuplicate ? 409 : 403, headers: { "Cache-Control": "no-store" } },
    );
  }

  if (
    code === "22023" ||
    code === "22P02" ||
    /expired|already been used|invalid|wrong qr type/i.test(message)
  ) {
    const isDuplicate = /already has an open check-in/i.test(message);
    return NextResponse.json(
      { error: message, code: isDuplicate ? "already_checked_in" : "invalid_qr" },
      { status: isDuplicate ? 409 : 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  return NextResponse.json(
    { error: message },
    { status: 500, headers: { "Cache-Control": "no-store" } },
  );
}
