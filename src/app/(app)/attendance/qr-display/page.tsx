"use client";

import * as React from "react";
import Link from "next/link";
import QRCode from "qrcode";
import {
  Maximize2,
  Minimize2,
  RefreshCw,
  ShieldCheck,
  WifiOff,
  ArrowLeft,
  Clock,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useOrganization } from "@/components/auth/org-provider";
import { issueQrKioskChallenge, type QrKioskChallenge } from "@/lib/attendance/qr-client";

export default function ReceptionQrDisplayPage() {
  const { organization, branches, currentBranch, can } = useOrganization();
  const canIssue = can("attendance.create") || can("attendance.manage");

  const [branchId, setBranchId] = React.useState<string>(
    currentBranch?.id ?? branches[0]?.id ?? "",
  );
  const [challenge, setChallenge] = React.useState<QrKioskChallenge | null>(null);
  const [qrDataUrl, setQrDataUrl] = React.useState<string>("");
  const [secondsLeft, setSecondsLeft] = React.useState<number>(30);
  const [loading, setLoading] = React.useState<boolean>(true);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = React.useState<boolean>(false);
  const containerRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!branchId && branches.length > 0) {
      setBranchId(branches[0].id);
    }
  }, [branches, branchId]);

  const fetchChallenge = React.useCallback(async () => {
    if (!organization?.id || !branchId || !canIssue) return;
    setLoading(true);
    const res = await issueQrKioskChallenge(organization.id, branchId);
    setLoading(false);

    if (res.error || !res.data) {
      setErrorMsg(res.error?.error ?? "Unable to fetch reception QR challenge.");
      return;
    }

    setErrorMsg(null);
    setChallenge(res.data);
    setSecondsLeft(res.data.ttlSeconds || 30);

    try {
      const url = await QRCode.toDataURL(res.data.token, {
        width: 380,
        margin: 2,
        errorCorrectionLevel: "M",
      });
      setQrDataUrl(url);
    } catch {
      setErrorMsg("Failed to render QR graphic.");
    }
  }, [branchId, canIssue, organization?.id]);

  React.useEffect(() => {
    void fetchChallenge();
  }, [fetchChallenge]);

  // Countdown + automatic rotation before 30s expiration
  React.useEffect(() => {
    if (!challenge || !canIssue) return;

    const timer = window.setInterval(() => {
      const msRemaining = new Date(challenge.expiresAt).getTime() - Date.now();
      const secs = Math.max(0, Math.ceil(msRemaining / 1000));
      setSecondsLeft(secs);
      if (secs <= 2) {
        void fetchChallenge();
      }
    }, 1000);

    return () => window.clearInterval(timer);
  }, [canIssue, challenge, fetchChallenge]);

  const toggleFullscreen = async () => {
    if (typeof document === "undefined") return;
    if (!document.fullscreenElement && containerRef.current) {
      await containerRef.current.requestFullscreen();
      setIsFullscreen(true);
    } else if (document.fullscreenElement) {
      await document.exitFullscreen();
      setIsFullscreen(false);
    }
  };

  if (!canIssue) {
    return (
      <Card className="max-w-lg mx-auto border-neutral-200 bg-white">
        <CardContent className="py-10 text-center text-sm text-neutral-600">
          You do not have permission to display Reception Check-in QR codes.
        </CardContent>
      </Card>
    );
  }

  const branchName =
    challenge?.branchName ?? branches.find((b) => b.id === branchId)?.name ?? "Branch";

  return (
    <div ref={containerRef} className="max-w-3xl mx-auto space-y-4 p-2 sm:p-4 bg-canvas">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Link
            href="/attendance"
            className="inline-flex items-center gap-1 rounded-lg border border-neutral-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-neutral-700 hover:bg-neutral-50"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Attendance
          </Link>
          <h1 className="text-lg font-bold text-ink">Reception QR Kiosk Display</h1>
        </div>

        <div className="flex items-center gap-2">
          <select
            value={branchId}
            onChange={(e) => setBranchId(e.target.value)}
            className="text-xs font-semibold rounded-lg border border-neutral-200 bg-white px-3 py-1.5 text-ink"
            aria-label="Select Kiosk Branch"
          >
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>

          <Button type="button" variant="outline" size="sm" onClick={() => void toggleFullscreen()}>
            {isFullscreen ? (
              <>
                <Minimize2 className="w-3.5 h-3.5 mr-1" />
                Exit Fullscreen
              </>
            ) : (
              <>
                <Maximize2 className="w-3.5 h-3.5 mr-1" />
                Fullscreen
              </>
            )}
          </Button>
        </div>
      </div>

      <Card className="border-teal-200 bg-white shadow-md">
        <CardHeader className="text-center border-b border-neutral-100 pb-4">
          <div className="inline-flex items-center justify-center gap-1.5 text-xs font-bold uppercase tracking-wider text-teal-700">
            <ShieldCheck className="w-4 h-4" />
            {organization?.name ?? "BSB FitForge"} — Smart Self Check-In
          </div>
          <CardTitle className="text-2xl sm:text-3xl font-black text-ink mt-1">
            {branchName}
          </CardTitle>
          <p className="text-xs text-neutral-500">
            Members: Open the BSB FitForge app and tap &ldquo;Scan Gym QR — Check In&rdquo;.
          </p>
        </CardHeader>

        <CardContent className="py-8 flex flex-col items-center justify-center gap-5">
          {errorMsg ? (
            <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-center text-xs text-red-800 space-y-2 max-w-sm">
              <WifiOff className="w-6 h-6 mx-auto text-red-600" />
              <p className="font-semibold">{errorMsg}</p>
              <Button type="button" size="sm" variant="outline" onClick={() => void fetchChallenge()}>
                <RefreshCw className="w-3.5 h-3.5 mr-1" />
                Retry Connection
              </Button>
            </div>
          ) : qrDataUrl ? (
            <div className="rounded-3xl border-4 border-teal-600/20 bg-white p-4 shadow-sm">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={qrDataUrl}
                alt={`Reception Check-in QR for ${branchName}`}
                className="w-64 h-64 sm:w-80 sm:h-80 object-contain"
              />
            </div>
          ) : (
            <div className="w-64 h-64 sm:w-80 sm:h-80 rounded-3xl bg-neutral-100 animate-pulse flex items-center justify-center text-xs text-neutral-500">
              Generating secure QR…
            </div>
          )}

          <div className="flex flex-wrap items-center justify-center gap-3">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-teal-50 border border-teal-200 px-3.5 py-1.5 text-xs font-bold text-teal-800">
              <Clock className="w-3.5 h-3.5" />
              Rotates in {secondsLeft}s
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={loading}
              onClick={() => void fetchChallenge()}
            >
              <RefreshCw className={`w-3.5 h-3.5 mr-1 ${loading ? "animate-spin" : ""}`} />
              Refresh Now
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
