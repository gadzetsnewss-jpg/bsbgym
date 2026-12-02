import { NextResponse } from "next/server";
import { z } from "zod";
import { authenticateQrJsonRequest, mapQrRpcError } from "@/lib/attendance/qr-http";

const schema = z.object({
  token: z.string().trim().min(8).max(256),
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
  gpsAccuracyM: z.number().min(0).max(5000).nullable().optional(),
});

export async function POST(request: Request) {
  const auth = await authenticateQrJsonRequest(request);
  if (!auth.ok) return auth.response;

  const parsed = schema.safeParse(auth.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid QR token payload" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const { token, latitude, longitude, gpsAccuracyM } = parsed.data;
  if (token.startsWith("mpt_")) {
    return NextResponse.json(
      {
        error: "Wrong QR type: this is a Member Digital Pass. Please scan the gym Reception QR.",
        code: "wrong_qr_type",
      },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const { data, error } = await auth.supabase.rpc("member_self_checkin_with_qr", {
    p_token: token,
    p_latitude: latitude ?? null,
    p_longitude: longitude ?? null,
    p_accuracy_m: gpsAccuracyM ?? null,
  });

  if (error) {
    return mapQrRpcError(error);
  }

  return NextResponse.json(data, {
    status: 200,
    headers: { "Cache-Control": "no-store" },
  });
}
