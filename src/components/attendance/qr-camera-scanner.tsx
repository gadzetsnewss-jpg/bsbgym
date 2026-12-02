"use client";

import * as React from "react";
import { Camera, AlertCircle, RefreshCw, Upload, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

interface QrCameraScannerProps {
  onScan: (rawValue: string) => Promise<void> | void;
  paused?: boolean;
  title?: string;
  hint?: string;
  manualPlaceholder?: string;
}

export function QrCameraScanner({
  onScan,
  paused = false,
  title = "Camera QR Scanner",
  hint = "Point your camera at the QR code.",
  manualPlaceholder = "Or paste QR token manually…",
}: QrCameraScannerProps) {
  const videoRef = React.useRef<HTMLVideoElement>(null);
  const processingRef = React.useRef(false);
  const lastScanRef = React.useRef<{ value: string; at: number }>({ value: "", at: 0 });

  const [permissionState, setPermissionState] = React.useState<
    "idle" | "requesting" | "granted" | "denied" | "unsupported"
  >("idle");
  const [detectorSupported, setDetectorSupported] = React.useState(true);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const [manualValue, setManualValue] = React.useState("");
  const [submittingManual, setSubmittingManual] = React.useState(false);

  const stopTracks = React.useCallback(() => {
    if (videoRef.current?.srcObject) {
      const stream = videoRef.current.srcObject as MediaStream;
      stream.getTracks().forEach((track) => track.stop());
      videoRef.current.srcObject = null;
    }
  }, []);

  const startCamera = React.useCallback(async () => {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setPermissionState("unsupported");
      setErrorMsg("Live camera access is unavailable in this browser. Use photo upload or token entry below.");
      return;
    }

    try {
      setPermissionState("requesting");
      setErrorMsg(null);
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
      });

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
        setPermissionState("granted");
      } else {
        stream.getTracks().forEach((t) => t.stop());
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setPermissionState("denied");
      if (/notallowed|permission denied/i.test(msg)) {
        setErrorMsg(
          "Camera permission was denied. Enable Camera access for BSB FitForge in your browser or Android App Settings, then tap Retry.",
        );
      } else {
        setErrorMsg("Unable to start the camera. You can retry or upload/enter the QR token below.");
      }
    }
  }, []);

  React.useEffect(() => {
    void startCamera();
    return () => stopTracks();
  }, [startCamera, stopTracks]);

  const handleDetected = React.useCallback(
    async (raw: string) => {
      const clean = raw.trim();
      if (!clean || paused || processingRef.current) return;

      const now = Date.now();
      if (lastScanRef.current.value === clean && now - lastScanRef.current.at < 3000) {
        return;
      }

      processingRef.current = true;
      lastScanRef.current = { value: clean, at: now };
      try {
        await onScan(clean);
      } finally {
        processingRef.current = false;
      }
    },
    [onScan, paused],
  );

  React.useEffect(() => {
    if (permissionState !== "granted" || paused) return;

    let active = true;
    type BarcodeDetectorLike = {
      detect: (source: ImageBitmapSource) => Promise<Array<{ rawValue: string }>>;
    };
    let detector: BarcodeDetectorLike | null = null;

    if (typeof window !== "undefined" && "BarcodeDetector" in window) {
      try {
        const Cls = (
          window as unknown as {
            BarcodeDetector: new (opts: { formats: string[] }) => BarcodeDetectorLike;
          }
        ).BarcodeDetector;
        detector = new Cls({ formats: ["qr_code"] });
        setDetectorSupported(true);
      } catch {
        detector = null;
        setDetectorSupported(false);
      }
    } else {
      setDetectorSupported(false);
    }

    if (!detector) return;

    let timerId: number | null = null;
    const scanLoop = async () => {
      if (!active || paused || !videoRef.current || videoRef.current.readyState < 2) {
        if (active) timerId = window.setTimeout(scanLoop, 250);
        return;
      }

      try {
        const codes = await detector.detect(videoRef.current);
        const first = codes[0]?.rawValue?.trim();
        if (first) {
          await handleDetected(first);
        }
      } catch {
        // Keep scanning loop alive
      }

      if (active) {
        timerId = window.setTimeout(scanLoop, 300);
      }
    };

    timerId = window.setTimeout(scanLoop, 250);
    return () => {
      active = false;
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [handleDetected, paused, permissionState]);

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = "";

    if (typeof window !== "undefined" && "BarcodeDetector" in window) {
      try {
        const Cls = (
          window as unknown as {
            BarcodeDetector: new (opts: { formats: string[] }) => {
              detect: (source: ImageBitmapSource) => Promise<Array<{ rawValue: string }>>;
            };
          }
        ).BarcodeDetector;
        const detector = new Cls({ formats: ["qr_code"] });
        const bitmap = await createImageBitmap(file);
        const codes = await detector.detect(bitmap);
        if (codes[0]?.rawValue) {
          await handleDetected(codes[0].rawValue);
          return;
        }
      } catch {
        // Fall through to error message
      }
    }
    setErrorMsg("No QR code detected in the selected image. Try live camera or paste the token.");
  };

  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualValue.trim() || submittingManual) return;
    setSubmittingManual(true);
    try {
      await handleDetected(manualValue);
      setManualValue("");
    } finally {
      setSubmittingManual(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="text-xs font-bold text-ink flex items-center gap-1.5">
            <Camera className="w-4 h-4 text-teal-600" />
            {title}
          </p>
          <p className="text-[11px] text-neutral-500">{hint}</p>
        </div>
        {permissionState === "denied" && (
          <Button type="button" variant="outline" size="sm" onClick={() => void startCamera()}>
            <RefreshCw className="w-3.5 h-3.5 mr-1" />
            Retry Camera
          </Button>
        )}
      </div>

      {permissionState === "requesting" && (
        <div className="rounded-xl border border-teal-200 bg-teal-50/70 p-3 text-xs text-teal-900 flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 shrink-0 text-teal-700" />
          <span>Allow camera access when prompted to scan QR attendance codes.</span>
        </div>
      )}

      {errorMsg && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
          <span>{errorMsg}</span>
        </div>
      )}

      <div className="relative overflow-hidden rounded-2xl border border-neutral-200 bg-neutral-950 aspect-[4/3] max-h-80 w-full flex items-center justify-center">
        <video
          ref={videoRef}
          playsInline
          muted
          className={`h-full w-full object-cover ${permissionState === "granted" ? "block" : "hidden"}`}
        />
        {permissionState !== "granted" && (
          <div className="p-6 text-center text-xs text-neutral-300 space-y-2">
            <Camera className="w-8 h-8 mx-auto text-neutral-400" />
            <p>
              {permissionState === "requesting"
                ? "Starting camera…"
                : "Camera preview inactive"}
            </p>
          </div>
        )}
        {permissionState === "granted" && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className="h-44 w-44 rounded-2xl border-2 border-teal-400/90 shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]" />
          </div>
        )}
      </div>

      {!detectorSupported && permissionState === "granted" && (
        <p className="text-[11px] text-amber-700">
          Automatic frame QR decoding is not supported by this browser engine. Use Android Chrome/WebView, upload a QR image, or enter the token below.
        </p>
      )}

      <div className="flex flex-col sm:flex-row gap-2">
        <label className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-neutral-200 bg-white px-3 py-2 text-xs font-semibold text-neutral-700 hover:bg-neutral-50 shrink-0">
          <Upload className="w-3.5 h-3.5" />
          Scan from Photo
          <input type="file" accept="image/*" className="hidden" onChange={(e) => void handleImageUpload(e)} />
        </label>

        <form onSubmit={(e) => void handleManualSubmit(e)} className="flex flex-1 gap-2">
          <Input
            value={manualValue}
            onChange={(e) => setManualValue(e.target.value)}
            placeholder={manualPlaceholder}
            className="h-9 text-xs font-mono"
          />
          <Button type="submit" size="sm" variant="outline" disabled={submittingManual || !manualValue.trim()}>
            {submittingManual ? "Verifying…" : "Submit"}
          </Button>
        </form>
      </div>
    </div>
  );
}
