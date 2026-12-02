"use client";

import * as React from "react";
import { Calendar, Flame, CheckCircle, Clock, QrCode, TrendingUp, RefreshCw, ShieldCheck, Info, Camera, X } from "lucide-react";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useOrganization } from "@/components/auth/org-provider";
import { loadMemberMyAttendanceStats, loadMemberAttendanceHistory, getOrCreateMemberPassToken, rotateMemberPassToken } from "@/lib/attendance/client";
import { fetchLinkedGymMemberId, fetchGymMember, type GymMemberRow } from "@/lib/org/gym-members";
import { MemberQrSvg } from "@/components/dashboard/role-home";
import { GateConsentAndStatusCard } from "./gate-consent-status-card";
import { QrCameraScanner } from "./qr-camera-scanner";
import {
  extractQrToken,
  submitMemberSelfQrCheckIn,
  type MemberSelfQrCheckInResult,
} from "@/lib/attendance/qr-client";
import type { MemberAttendanceRow, MemberAttendanceStats } from "@/lib/attendance/types";

export function MemberPortalAttendance() {
  const { organization, profile } = useOrganization();

  const [member, setMember] = React.useState<GymMemberRow | null>(null);
  const [stats, setStats] = React.useState<MemberAttendanceStats | null>(null);
  const [records, setRecords] = React.useState<MemberAttendanceRow[]>([]);
  const [passToken, setPassToken] = React.useState<string | null>(null);
  const [rotatingToken, setRotatingToken] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [scannerOpen, setScannerOpen] = React.useState(false);
  const [checkingInQr, setCheckingInQr] = React.useState(false);
  const [qrSuccess, setQrSuccess] = React.useState<MemberSelfQrCheckInResult | null>(null);
  const [qrError, setQrError] = React.useState<string | null>(null);

  const fetchData = React.useCallback(async () => {
    if (!organization?.id) return;
    setLoading(true);

    const [statsRes, historyRes, linkedRes, passRes] = await Promise.all([
      loadMemberMyAttendanceStats(organization.id),
      loadMemberAttendanceHistory(organization.id, { limit: 50 }),
      profile?.id ? fetchLinkedGymMemberId(organization.id, profile.id) : Promise.resolve({ data: null, error: null }),
      getOrCreateMemberPassToken(organization.id),
    ]);

    setLoading(false);
    if (statsRes.data) setStats(statsRes.data);
    if (historyRes.data) setRecords(historyRes.data);
    if (passRes.data?.token) setPassToken(passRes.data.token);
    if (linkedRes.data) {
      const gMember = await fetchGymMember(organization.id, linkedRes.data);
      if (gMember.data) setMember(gMember.data);
    }
  }, [organization?.id, profile?.id]);

  const handleRotatePass = async () => {
    if (!organization?.id || rotatingToken) return;
    setRotatingToken(true);
    const res = await rotateMemberPassToken(organization.id);
    setRotatingToken(false);
    if (res.data?.token) {
      setPassToken(res.data.token);
    }
  };

  const handleGymQrScan = React.useCallback(
    async (rawValue: string) => {
      if (checkingInQr) return;
      const token = extractQrToken(rawValue);
      if (!token) return;

      setCheckingInQr(true);
      setQrError(null);

      const res = await submitMemberSelfQrCheckIn({ token });
      setCheckingInQr(false);

      if (res.error || !res.data) {
        setQrSuccess(null);
        setQrError(res.error?.error ?? "Unable to complete QR check-in.");
        return;
      }

      setQrSuccess(res.data);
      setQrError(null);
      setScannerOpen(false);
      await fetchData();
    },
    [checkingInQr, fetchData],
  );

  React.useEffect(() => {
    void fetchData();
  }, [fetchData]);

  // Compute days present this month for the calendar
  const now = new Date();
  const currentMonthName = now.toLocaleString("default", { month: "long" });
  const currentYear = now.getFullYear();

  const attendedDaysSet = React.useMemo(() => {
    const s = new Set<number>();
    records.forEach((r) => {
      const d = new Date(r.checkInAt);
      if (d.getMonth() === now.getMonth() && d.getFullYear() === currentYear) {
        s.add(d.getDate());
      }
    });
    return s;
  }, [records, now, currentYear]);

  const daysInMonth = stats?.daysInMonth ?? 30;
  const daysArray = Array.from({ length: daysInMonth }, (_, i) => i + 1);

  return (
    <div className="space-y-5 max-w-5xl mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-ink">My Attendance & Digital Pass</h1>
          <p className="text-xs text-neutral-500 mt-0.5">
            Your personal QR gym pass, consistency streak, attendance rate, and check-in history.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => void fetchData()}
          disabled={loading}
          className="text-xs gap-1.5 self-start"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </Button>
      </div>

      {/* Digital QR Pass Card */}
      {member && (
        <div className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-[#063C3B] via-[#0E8F8B] to-[#17C6C4] p-5 sm:p-6 text-white shadow-xl">
          <div className="flex flex-col sm:flex-row items-center justify-between gap-6">
            <div className="space-y-3 text-center sm:text-left flex-1">
              <div className="flex items-center justify-center sm:justify-start gap-2 border-b border-white/20 pb-2.5">
                <ShieldCheck className="size-4 text-teal-200" />
                <span className="text-xs font-bold uppercase tracking-wider text-teal-100">
                  {organization?.name ?? "BSB FitForge"} Member Pass
                </span>
                <span className="rounded-full bg-white/20 px-2 py-0.5 text-[10px] font-semibold text-white">
                  {member.branchName || "Main Branch"}
                </span>
              </div>
              <div>
                <p className="text-xs font-medium uppercase text-teal-100/70">Member Name</p>
                <h2 className="text-xl sm:text-2xl font-black text-white">{member.fullName}</h2>
                <p className="font-mono text-xs font-bold tracking-wider text-teal-200 mt-0.5">
                  ID: {member.code}
                </p>
              </div>
              <div className="flex items-start gap-2 rounded-xl bg-black/20 p-2.5 text-[11px] text-teal-100/90 backdrop-blur-xs">
                <Info className="size-4 text-teal-300 shrink-0 mt-0.5" />
                <span>
                  Present this QR pass to reception for contactless check-in. Showing the pass does not mark attendance.
                </span>
              </div>
            </div>

            <div className="flex flex-col items-center shrink-0 rounded-2xl bg-white p-3.5 shadow-lg text-ink">
              <MemberQrSvg code={passToken || member.code} size={130} />
              <span className="mt-2 font-mono text-[11px] font-bold tracking-wider text-neutral-600">
                {member.code}
              </span>
              <button
                type="button"
                onClick={() => void handleRotatePass()}
                disabled={rotatingToken}
                className="mt-1 flex items-center gap-1 rounded-full bg-teal-50 hover:bg-teal-100 text-teal-800 text-[10px] font-semibold px-2 py-0.5 transition"
                title="Rotate to new dynamic secure pass token"
              >
                <RefreshCw className={`w-2.5 h-2.5 ${rotatingToken ? "animate-spin" : ""}`} />
                <span>Rotate Pass</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Smart Gym QR Self Check-in */}
      <Card className="border-teal-200 bg-white shadow-sm">
        <CardContent className="p-4 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-ink flex items-center gap-2">
                <QrCode className="w-4 h-4 text-teal-600" />
                Smart Gym QR Self Check-In
              </h2>
              <p className="text-xs text-neutral-500 mt-0.5">
                Scan the live 30-second QR code displayed at your branch reception desk to check in instantly.
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setScannerOpen((prev) => !prev);
                setQrError(null);
              }}
              className="gap-1.5 self-start sm:self-auto"
            >
              {scannerOpen ? (
                <>
                  <X className="w-4 h-4" />
                  Close Scanner
                </>
              ) : (
                <>
                  <Camera className="w-4 h-4" />
                  Scan Gym QR — Check In
                </>
              )}
            </Button>
          </div>

          {qrSuccess && (
            <div className="rounded-xl border border-emerald-300 bg-emerald-50 p-3.5 text-xs text-emerald-950 space-y-1">
              <p className="font-bold text-sm text-emerald-900 flex items-center gap-1.5">
                <CheckCircle className="w-4 h-4 text-emerald-700" />
                Attendance marked successfully.
              </p>
              <p>
                Branch: <strong>{qrSuccess.branchName}</strong> · Status:{" "}
                <strong className="uppercase">{qrSuccess.status.replace("_", " ")}</strong>
              </p>
              <p className="text-[11px] text-emerald-800">
                Check-in time: {new Date(qrSuccess.checkInAt).toLocaleTimeString()}
              </p>
            </div>
          )}

          {qrError && (
            <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-900 font-medium">
              {qrError}
            </div>
          )}

          {scannerOpen && (
            <div className="pt-2 border-t border-neutral-100">
              <QrCameraScanner
                onScan={handleGymQrScan}
                paused={checkingInQr}
                title="Scan Reception Kiosk QR"
                hint="Point your camera at the rotating QR on the gym reception screen."
                manualPlaceholder="Or enter qkc_ kiosk token…"
              />
            </div>
          )}
        </CardContent>
      </Card>

      {/* Automatic Gate Attendance Status & Consent */}
      <GateConsentAndStatusCard
        role="member"
        organizationId={organization?.id}
        branchId={member?.branchId}
      />

      {/* KPI Stats Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Card className="border-neutral-200 bg-white">
          <CardContent className="p-4">
            <div className="flex items-center justify-between text-neutral-500 text-xs mb-1">
              <span>Current Streak</span>
              <Flame className="w-4 h-4 text-amber-500" />
            </div>
            <div className="text-2xl font-black text-ink">
              {stats?.currentStreak ?? 0}{" "}
              <span className="text-xs font-semibold text-neutral-500">days</span>
            </div>
            <p className="text-[11px] text-neutral-500 mt-1">
              {(stats?.currentStreak ?? 0) > 0 ? "🔥 Keep the momentum going!" : "Check in today to start streak"}
            </p>
          </CardContent>
        </Card>

        <Card className="border-neutral-200 bg-white">
          <CardContent className="p-4">
            <div className="flex items-center justify-between text-neutral-500 text-xs mb-1">
              <span>{currentMonthName} Visits</span>
              <Calendar className="w-4 h-4 text-teal-600" />
            </div>
            <div className="text-2xl font-black text-ink">
              {stats?.monthDaysPresent ?? 0}{" "}
              <span className="text-xs font-semibold text-neutral-500">days</span>
            </div>
            <p className="text-[11px] text-neutral-500 mt-1">
              {stats?.monthVisits ?? 0} total check-ins this month
            </p>
          </CardContent>
        </Card>

        <Card className="border-neutral-200 bg-white">
          <CardContent className="p-4">
            <div className="flex items-center justify-between text-neutral-500 text-xs mb-1">
              <span>Monthly Consistency</span>
              <TrendingUp className="w-4 h-4 text-emerald-600" />
            </div>
            <div className="text-2xl font-black text-ink">
              {stats?.attendancePercentage ?? 0}%
            </div>
            <p className="text-[11px] text-neutral-500 mt-1">
              Active gym visit rate in {currentMonthName}
            </p>
          </CardContent>
        </Card>

        <Card className="border-neutral-200 bg-white">
          <CardContent className="p-4">
            <div className="flex items-center justify-between text-neutral-500 text-xs mb-1">
              <span>Total Lifetime Visits</span>
              <CheckCircle className="w-4 h-4 text-blue-600" />
            </div>
            <div className="text-2xl font-black text-ink">
              {stats?.totalVisits ?? 0}{" "}
              <span className="text-xs font-semibold text-neutral-500">visits</span>
            </div>
            <p className="text-[11px] text-neutral-500 mt-1">All verified check-ins on record</p>
          </CardContent>
        </Card>
      </div>

      {/* Monthly Attendance Calendar */}
      <Card className="border-neutral-200 bg-white">
        <CardHeader className="pb-3 border-b border-neutral-100 flex flex-row items-center justify-between">
          <CardTitle className="text-sm font-bold text-ink flex items-center gap-2">
            <Calendar className="w-4 h-4 text-teal-600" />
            {currentMonthName} {currentYear} Workout Activity
          </CardTitle>
          <div className="flex items-center gap-3 text-xs text-neutral-500">
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-teal-600" /> Attended
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-neutral-100 border border-neutral-200" /> Rest Day
            </span>
          </div>
        </CardHeader>
        <CardContent className="pt-4">
          <div className="grid grid-cols-7 sm:grid-cols-10 md:grid-cols-15 gap-1.5">
            {daysArray.map((day) => {
              const attended = attendedDaysSet.has(day);
              const isToday = day === now.getDate();

              return (
                <div
                  key={day}
                  className={`h-11 rounded-lg flex flex-col items-center justify-center border text-xs transition-colors ${
                    attended
                      ? "bg-teal-600 border-teal-700 text-white font-bold shadow-xs"
                      : isToday
                      ? "border-teal-500 bg-teal-50/50 text-teal-800 font-semibold"
                      : "bg-neutral-50/60 border-neutral-200 text-neutral-600"
                  }`}
                >
                  <span className="text-[11px]">{day}</span>
                  {attended && <CheckCircle className="w-3 h-3 text-white mt-0.5" />}
                </div>
              );
            })}
          </div>
        </CardContent>
      </Card>

      {/* History Table */}
      <Card className="border-neutral-200 bg-white">
        <CardHeader className="pb-3 border-b border-neutral-100">
          <CardTitle className="text-sm font-bold text-ink flex items-center gap-2">
            <Clock className="w-4 h-4 text-teal-600" />
            Recent Check-in History
          </CardTitle>
        </CardHeader>
        <CardContent className="pt-3">
          {loading && records.length === 0 ? (
            <div className="py-8 text-center text-xs text-neutral-500">
              <RefreshCw className="w-5 h-5 mx-auto mb-2 animate-spin text-teal-600" />
              Loading history...
            </div>
          ) : records.length === 0 ? (
            <div className="py-8 text-center text-xs text-neutral-500">
              No attendance records recorded yet. Check in at the gym front desk to see your history!
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-neutral-600">
                <thead className="bg-neutral-50 text-neutral-700 font-semibold uppercase text-[11px] border-b border-neutral-200">
                  <tr>
                    <th className="py-2.5 px-3">Date</th>
                    <th className="py-2.5 px-3">Branch</th>
                    <th className="py-2.5 px-3">Check-in</th>
                    <th className="py-2.5 px-3">Check-out</th>
                    <th className="py-2.5 px-3">Duration</th>
                    <th className="py-2.5 px-3">Method</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-100">
                  {records.map((r) => {
                    const inDate = new Date(r.checkInAt);
                    const outDate = r.checkOutAt ? new Date(r.checkOutAt) : null;

                    return (
                      <tr key={r.id} className="hover:bg-neutral-50/50">
                        <td className="py-2.5 px-3 font-semibold text-ink">
                          {inDate.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" })}
                        </td>
                        <td className="py-2.5 px-3 text-neutral-600">{r.branchName}</td>
                        <td className="py-2.5 px-3 font-medium text-ink">
                          {inDate.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                        </td>
                        <td className="py-2.5 px-3">
                          {outDate ? (
                            <span className="text-ink">
                              {outDate.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                            </span>
                          ) : (
                            <span className="text-amber-700 font-bold bg-amber-50 px-2 py-0.5 rounded-full text-[10px]">
                              In gym
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 font-medium text-neutral-700">
                          {r.durationMinutes !== null ? `${r.durationMinutes} min` : "—"}
                        </td>
                        <td className="py-2.5 px-3 capitalize">
                          <span className="px-2 py-0.5 rounded bg-neutral-100 text-[10px] font-medium">
                            {r.method}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
