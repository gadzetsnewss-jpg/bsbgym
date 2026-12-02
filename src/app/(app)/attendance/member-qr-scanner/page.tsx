"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowLeft, CheckCircle2, XCircle, QrCode, UserCheck } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useOrganization } from "@/components/auth/org-provider";
import { QrCameraScanner } from "@/components/attendance/qr-camera-scanner";
import {
  extractQrToken,
  submitStaffMemberPassCheckIn,
  type StaffMemberPassCheckInResult,
} from "@/lib/attendance/qr-client";

interface RecentScanEntry {
  id: string;
  at: string;
  ok: boolean;
  label: string;
  detail: string;
}

export default function MemberQrScannerPage() {
  const { organization, branches, currentBranch, can } = useOrganization();
  const canScan = can("attendance.create") || can("attendance.manage");

  const [branchId, setBranchId] = React.useState<string>(
    currentBranch?.id ?? branches[0]?.id ?? "",
  );
  const [lastSuccess, setLastSuccess] = React.useState<StaffMemberPassCheckInResult | null>(null);
  const [lastError, setLastError] = React.useState<string | null>(null);
  const [recentScans, setRecentScans] = React.useState<RecentScanEntry[]>([]);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (!branchId && branches.length > 0) {
      setBranchId(branches[0].id);
    }
  }, [branches, branchId]);

  const handleScan = React.useCallback(
    async (rawValue: string) => {
      if (!organization?.id || !branchId || busy) return;
      const token = extractQrToken(rawValue);
      if (!token) return;

      setBusy(true);
      setLastError(null);

      const res = await submitStaffMemberPassCheckIn({
        organizationId: organization.id,
        branchId,
        passToken: token,
      });

      setBusy(false);

      if (res.error || !res.data) {
        const msg = res.error?.error ?? "Check-in rejected.";
        setLastSuccess(null);
        setLastError(msg);
        setRecentScans((prev) => [
          {
            id: `${Date.now()}`,
            at: new Date().toLocaleTimeString(),
            ok: false,
            label: "Rejected Scan",
            detail: msg,
          },
          ...prev.slice(0, 9),
        ]);
        return;
      }

      setLastSuccess(res.data);
      setLastError(null);
      setRecentScans((prev) => [
        {
          id: res.data!.attendanceId,
          at: new Date(res.data!.checkInAt).toLocaleTimeString(),
          ok: true,
          label: res.data!.member.fullName,
          detail: `${res.data!.member.code} · ${res.data!.branchName}`,
        },
        ...prev.slice(0, 9),
      ]);
    },
    [branchId, busy, organization?.id],
  );

  if (!canScan) {
    return (
      <Card className="max-w-lg mx-auto border-neutral-200 bg-white">
        <CardContent className="py-10 text-center text-sm text-neutral-600">
          Only authorized reception and attendance staff can use the Member QR Scanner.
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="max-w-4xl mx-auto space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Link
            href="/attendance"
            className="inline-flex items-center gap-1 rounded-lg border border-neutral-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-neutral-700 hover:bg-neutral-50"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Attendance
          </Link>
          <h1 className="text-lg font-bold text-ink flex items-center gap-2">
            <QrCode className="w-5 h-5 text-teal-600" />
            Reception Member Pass Scanner
          </h1>
        </div>

        <select
          value={branchId}
          onChange={(e) => setBranchId(e.target.value)}
          className="text-xs font-semibold rounded-lg border border-neutral-200 bg-white px-3 py-1.5 text-ink"
          aria-label="Select Scanner Branch"
        >
          {branches.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <Card className="border-neutral-200 bg-white">
          <CardHeader className="pb-3 border-b border-neutral-100">
            <CardTitle className="text-sm font-bold text-ink">
              Scan Member Digital QR Pass
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-4">
            <QrCameraScanner
              onScan={handleScan}
              paused={busy}
              title="Receptionist Camera"
              hint="Scan the rotating Digital QR Pass shown on the member's phone."
              manualPlaceholder="Or enter mpt_ pass token…"
            />
          </CardContent>
        </Card>

        <div className="space-y-4">
          {lastSuccess && (
            <Card className="border-emerald-300 bg-emerald-50/70">
              <CardContent className="p-4 flex items-start gap-3">
                {lastSuccess.member.photoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={lastSuccess.member.photoUrl}
                    alt={lastSuccess.member.fullName}
                    className="w-14 h-14 rounded-full object-cover border border-emerald-300 shrink-0"
                  />
                ) : (
                  <div className="w-12 h-12 rounded-full bg-emerald-600 text-white flex items-center justify-center shrink-0">
                    <UserCheck className="w-6 h-6" />
                  </div>
                )}
                <div className="space-y-1 text-xs">
                  <p className="font-bold text-emerald-900 flex items-center gap-1.5 text-sm">
                    <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                    Check-In Approved
                  </p>
                  <p className="font-bold text-ink text-base">{lastSuccess.member.fullName}</p>
                  <p className="text-neutral-700">
                    ID: <span className="font-mono font-semibold">{lastSuccess.member.code}</span> ·{" "}
                    Branch: <strong>{lastSuccess.branchName}</strong>
                  </p>
                  <p className="text-emerald-900">
                    Membership: <strong>{lastSuccess.membership.planName ?? "Active Plan"}</strong>{" "}
                    ({lastSuccess.membership.status ?? "active"}
                    {lastSuccess.membership.endDate ? ` · ends ${lastSuccess.membership.endDate}` : ""})
                  </p>
                  <p className="text-[11px] text-neutral-600">
                    Checked in at {new Date(lastSuccess.checkInAt).toLocaleTimeString()}
                  </p>
                </div>
              </CardContent>
            </Card>
          )}

          {lastError && (
            <Card className="border-red-300 bg-red-50">
              <CardContent className="p-4 flex items-start gap-2.5 text-xs text-red-900">
                <XCircle className="w-5 h-5 text-red-600 shrink-0" />
                <div>
                  <p className="font-bold text-sm">Check-In Rejected</p>
                  <p className="mt-0.5">{lastError}</p>
                </div>
              </CardContent>
            </Card>
          )}

          <Card className="border-neutral-200 bg-white">
            <CardHeader className="pb-2 border-b border-neutral-100">
              <CardTitle className="text-xs font-bold uppercase tracking-wider text-neutral-500">
                Recent QR Scans (This Session)
              </CardTitle>
            </CardHeader>
            <CardContent className="pt-3">
              {recentScans.length === 0 ? (
                <p className="text-xs text-neutral-500 py-4 text-center">
                  No scans yet. Point the camera at a Member Digital QR Pass to check in.
                </p>
              ) : (
                <ul className="divide-y divide-neutral-100 text-xs">
                  {recentScans.map((entry) => (
                    <li key={entry.id} className="py-2 flex items-center justify-between gap-2">
                      <div>
                        <p className="font-semibold text-ink">{entry.label}</p>
                        <p className="text-[11px] text-neutral-500">{entry.detail}</p>
                      </div>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          entry.ok
                            ? "bg-emerald-100 text-emerald-800"
                            : "bg-red-100 text-red-800"
                        }`}
                      >
                        {entry.ok ? "Checked In" : "Rejected"} · {entry.at}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
