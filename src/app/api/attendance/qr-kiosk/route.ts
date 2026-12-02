import { NextResponse } from "next/server";
import { z } from "zod";
import { authenticateQrJsonRequest, mapQrRpcError } from "@/lib/attendance/qr-http";

const schema = z.object({
  organizationId: z.string().uuid(),
  branchId: z.string().uuid(),
});

export async function POST(request: Request) {
  const auth = await authenticateQrJsonRequest(request);
  if (!auth.ok) return auth.response;

  const parsed = schema.safeParse(auth.body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid organizationId or branchId" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const { data, error } = await auth.supabase.rpc("issue_qr_kiosk_challenge", {
    p_org_id: parsed.data.organizationId,
    p_branch_id: parsed.data.branchId,
  });

  if (error) {
    return mapQrRpcError(error);
  }

  return NextResponse.json(data, {
    status: 200,
    headers: { "Cache-Control": "no-store" },
  });
}
