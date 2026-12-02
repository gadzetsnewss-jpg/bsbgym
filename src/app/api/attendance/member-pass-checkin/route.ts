import { NextResponse } from "next/server";
import { z } from "zod";
import { authenticateQrJsonRequest, mapQrRpcError } from "@/lib/attendance/qr-http";

const schema = z.object({
  organizationId: z.string().uuid(),
  branchId: z.string().uuid(),
  passToken: z.string().trim().min(8).max(256),
  notes: z.string().max(250).optional(),
});

export async function POST(request: Request) {
  const auth = await authenticateQrJsonRequest(request);
  if (!auth.ok) return auth.response;

  const parsed = schema.safeParse(auth.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid member pass scan payload" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const { organizationId, branchId, passToken, notes } = parsed.data;
  if (passToken.startsWith("qkc_")) {
    return NextResponse.json(
      {
        error: "Wrong QR type: this is a Reception Kiosk QR. Please scan the Member Digital Pass.",
        code: "wrong_qr_type",
      },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  if (!passToken.startsWith("mpt_")) {
    return NextResponse.json(
      {
        error: "Invalid Member Digital Pass token. Static member codes are not accepted in QR scanner mode.",
        code: "invalid_qr",
      },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const { data, error } = await auth.supabase.rpc("staff_checkin_member_pass", {
    p_org_id: organizationId,
    p_branch_id: branchId,
    p_pass_token: passToken,
    p_notes: notes ?? null,
  });

  if (error) {
    return mapQrRpcError(error);
  }

  return NextResponse.json(data, {
    status: 200,
    headers: { "Cache-Control": "no-store" },
  });
}
