"use client";

import * as React from "react";
import { Download, Share, X, Smartphone, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

export function PwaInstallPrompt() {
  const [deferredPrompt, setDeferredPrompt] = React.useState<BeforeInstallPromptEvent | null>(null);
  const [showPrompt, setShowPrompt] = React.useState(false);
  const [isIOS, setIsIOS] = React.useState(false);
  const [showIosGuide, setShowIosGuide] = React.useState(false);
  const [installed, setInstalled] = React.useState(false);

  React.useEffect(() => {
    // Check if already running in standalone PWA mode
    const isStandalone =
      window.matchMedia("(display-mode: standalone)").matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;

    if (isStandalone) {
      setInstalled(true);
      return;
    }

    // Detect iOS
    const ua = window.navigator.userAgent.toLowerCase();
    const isIosDevice = /iphone|ipad|ipod/.test(ua);
    setIsIOS(isIosDevice);

    const handleBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
      // Check if user previously dismissed today
      const dismissed = sessionStorage.getItem("bsb_pwa_dismissed");
      if (!dismissed) {
        setShowPrompt(true);
      }
    };

    const handleAppInstalled = () => {
      setInstalled(true);
      setShowPrompt(false);
      setDeferredPrompt(null);
    };

    window.addEventListener("beforeinstallprompt", handleBeforeInstall);
    window.addEventListener("appinstalled", handleAppInstalled);

    // On iOS Safari, show prompt if not dismissed
    if (isIosDevice && !isStandalone) {
      const dismissed = sessionStorage.getItem("bsb_pwa_dismissed");
      if (!dismissed) {
        setShowPrompt(true);
      }
    }

    return () => {
      window.removeEventListener("beforeinstallprompt", handleBeforeInstall);
      window.removeEventListener("appinstalled", handleAppInstalled);
    };
  }, []);

  const handleInstallClick = async () => {
    if (deferredPrompt) {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      if (choice.outcome === "accepted") {
        setInstalled(true);
        setShowPrompt(false);
      }
      setDeferredPrompt(null);
    } else if (isIOS) {
      setShowIosGuide(true);
    }
  };

  const handleDismiss = () => {
    setShowPrompt(false);
    sessionStorage.setItem("bsb_pwa_dismissed", "1");
  };

  if (installed || !showPrompt) return null;

  return (
    <>
      {/* Bottom Floating Install Banner on mobile / desktop */}
      <aside
        aria-label="Install App Banner"
        className="fixed bottom-20 left-4 right-4 z-40 sm:bottom-6 sm:left-auto sm:right-6 sm:max-w-sm"
      >
        <div className="flex items-center gap-3 rounded-2xl border border-teal-500/30 bg-[#063C3B]/95 p-3.5 text-white shadow-xl backdrop-blur-md">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#0E8F8B] to-[#17C6C4] text-white shadow-inner">
            <Smartphone className="size-5" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-xs font-bold text-white tracking-wide">
              Install BSB FitForge
            </p>
            <p className="text-[11px] text-teal-100/80 truncate">
              {isIOS ? "Add to Home Screen for quick pass access" : "Install mobile app for fast offline access"}
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <Button
              size="sm"
              variant="primary"
              onClick={handleInstallClick}
              className="h-8 rounded-lg bg-teal-400 px-3 text-xs font-semibold text-slate-950 hover:bg-teal-300"
            >
              <Download className="mr-1 size-3.5" />
              Install
            </Button>
            <button
              type="button"
              onClick={handleDismiss}
              aria-label="Dismiss install banner"
              className="inline-flex size-7 items-center justify-center rounded-lg text-teal-200/60 hover:bg-white/10 hover:text-white"
            >
              <X className="size-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* iOS Safari Installation Guide Modal */}
      {showIosGuide && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
        >
          <div className="w-full max-w-sm rounded-2xl bg-white p-5 text-ink shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-neutral-100 pb-3">
              <div className="flex items-center gap-2">
                <div className="flex size-8 items-center justify-center rounded-lg bg-teal-50 text-teal-700">
                  <Smartphone className="size-4" />
                </div>
                <h3 className="text-sm font-bold text-ink">Install on iPhone / iPad</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowIosGuide(false)}
                className="rounded-lg p-1 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700"
              >
                <X className="size-4" />
              </button>
            </div>

            <ol className="space-y-3 text-xs text-neutral-600">
              <li className="flex items-start gap-2.5">
                <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-teal-100 text-teal-800 font-bold text-[11px]">
                  1
                </span>
                <span>
                  Tap the <strong className="text-ink">Share</strong> button <Share className="inline size-3.5 text-teal-600 mx-1 align-sub" /> at the bottom of Safari.
                </span>
              </li>
              <li className="flex items-start gap-2.5">
                <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-teal-100 text-teal-800 font-bold text-[11px]">
                  2
                </span>
                <span>
                  Scroll down the menu and tap <strong className="text-ink">&quot;Add to Home Screen&quot;</strong>.
                </span>
              </li>
              <li className="flex items-start gap-2.5">
                <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-teal-100 text-teal-800 font-bold text-[11px]">
                  3
                </span>
                <span>
                  Tap <strong className="text-ink">Add</strong> in the top-right corner to open BSB FitForge as a full-screen app.
                </span>
              </li>
            </ol>

            <Button
              variant="primary"
              size="sm"
              className="w-full justify-center bg-teal-700 hover:bg-teal-800 text-white"
              onClick={() => setShowIosGuide(false)}
            >
              <CheckCircle2 className="mr-1.5 size-4" />
              Got it
            </Button>
          </div>
        </div>
      )}
    </>
  );
}
