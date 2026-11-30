"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Bell,
  CalendarCheck,
  ChevronRight,
  Clock,
  CreditCard,
  Dumbbell,
  HeartPulse,
  LayoutDashboard,
  LogOut,
  Menu,
  QrCode,
  Salad,
  TrendingUp,
  UserRound,
  Users,
  X,
} from "lucide-react";
import { useOrganization } from "@/components/auth/org-provider";
import { useAuth } from "@/components/auth/auth-provider";
import { cn } from "@/lib/utils";

interface NavTab {
  label: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  exact?: boolean;
}

export function MobileBottomNav() {
  const pathname = usePathname();
  const { hasRole, profile, organization } = useOrganization();
  const { signOut } = useAuth();
  const [cookiePortal, setCookiePortal] = React.useState<string | null>(null);
  const [menuOpen, setMenuOpen] = React.useState(false);

  React.useEffect(() => {
    if (typeof document !== "undefined") {
      const match = document.cookie.split("; ").find((row) => row.startsWith("bsb_portal="));
      if (match) setCookiePortal(decodeURIComponent(match.split("=")[1]));
    }
  }, []);

  // Close menu on route change
  React.useEffect(() => {
    setMenuOpen(false);
  }, [pathname]);

  const isMember = hasRole(["member"]) || cookiePortal === "member";
  const isTrainer = hasRole(["trainer"]) || cookiePortal === "trainer";

  // Bottom navigation is specifically optimized for phone-first Member & Trainer PWA roles
  if (!isMember && !isTrainer) {
    return null;
  }

  const memberTabs: NavTab[] = [
    { label: "Home", href: "/dashboard", icon: LayoutDashboard, exact: true },
    { label: "Pass", href: "/attendance", icon: QrCode },
    { label: "Workouts", href: "/fitness/workout-plans", icon: Dumbbell },
    { label: "Membership", href: "/memberships/active", icon: CreditCard },
  ];

  const trainerTabs: NavTab[] = [
    { label: "Home", href: "/dashboard", icon: LayoutDashboard, exact: true },
    { label: "Members", href: "/members", icon: Users },
    { label: "Shift", href: "/attendance", icon: Clock },
    { label: "Workouts", href: "/fitness/workout-plans", icon: HeartPulse },
  ];

  const tabs = isMember ? memberTabs : trainerTabs;

  const memberMoreItems = [
    { label: "My Diet Plan", href: "/fitness/diet-plans", icon: Salad, desc: "Assigned nutrition & daily meal plans" },
    { label: "My Trainer", href: "/trainers", icon: UserRound, desc: "Personal trainer profile & contact" },
    { label: "PT Sessions", href: "/trainers/pt-sessions", icon: CalendarCheck, desc: "1-on-1 scheduled sessions" },
    { label: "Progress & Metrics", href: "/fitness/progress", icon: TrendingUp, desc: "Body measurements & transformation" },
    { label: "Notifications", href: "/notifications", icon: Bell, desc: "Session updates & announcements" },
    { label: "My Profile", href: "/settings/profile", icon: UserRound, desc: "Account settings & security" },
  ];

  const trainerMoreItems = [
    { label: "Diet Plans", href: "/fitness/diet-plans", icon: Salad, desc: "Nutrition builder & meal targets" },
    { label: "PT Sessions", href: "/trainers/pt-sessions", icon: CalendarCheck, desc: "Session logs & schedules" },
    { label: "Progress & Metrics", href: "/fitness/progress", icon: TrendingUp, desc: "Member transformation logs" },
    { label: "Notifications", href: "/notifications", icon: Bell, desc: "Schedule alerts & gym notices" },
    { label: "My Profile", href: "/settings/profile", icon: UserRound, desc: "Trainer account & password" },
  ];

  const moreItems = isMember ? memberMoreItems : trainerMoreItems;

  const isTabActive = (tab: NavTab) => {
    if (tab.exact) return pathname === tab.href;
    return pathname.startsWith(tab.href);
  };

  const isAnyMoreActive = moreItems.some((item) => pathname.startsWith(item.href));

  return (
    <>
      {/* Mobile Bottom Bar */}
      <nav
        aria-label="Mobile Navigation Bar"
        className="fixed bottom-0 left-0 right-0 z-30 flex items-center justify-around border-t border-teal-900/30 bg-[#063C3B]/95 text-white shadow-2xl backdrop-blur-lg lg:hidden"
        style={{ paddingBottom: "max(0.35rem, env(safe-area-inset-bottom))" }}
      >
        {tabs.map((tab) => {
          const active = isTabActive(tab);
          const Icon = tab.icon;
          return (
            <Link
              key={tab.href}
              href={tab.href}
              className={cn(
                "flex flex-1 flex-col items-center justify-center py-2 text-[10px] font-semibold tracking-wide transition-all",
                active
                  ? "text-[#17C6C4]"
                  : "text-teal-100/70 hover:text-white"
              )}
            >
              <div
                className={cn(
                  "relative flex size-9 items-center justify-center rounded-xl transition-all",
                  active
                    ? "bg-white/15 text-[#17C6C4] shadow-xs"
                    : "text-teal-200/70"
                )}
              >
                <Icon className="size-5" />
                {active && (
                  <span className="absolute -bottom-1 size-1 rounded-full bg-[#17C6C4]" />
                )}
              </div>
              <span className="mt-0.5 truncate">{tab.label}</span>
            </Link>
          );
        })}

        {/* 5th Tab: More Menu */}
        <button
          type="button"
          onClick={() => setMenuOpen(!menuOpen)}
          aria-expanded={menuOpen}
          className={cn(
            "flex flex-1 flex-col items-center justify-center py-2 text-[10px] font-semibold tracking-wide transition-all",
            menuOpen || isAnyMoreActive
              ? "text-[#17C6C4]"
              : "text-teal-100/70 hover:text-white"
          )}
        >
          <div
            className={cn(
              "relative flex size-9 items-center justify-center rounded-xl transition-all",
              menuOpen || isAnyMoreActive
                ? "bg-white/15 text-[#17C6C4] shadow-xs"
                : "text-teal-200/70"
            )}
          >
            {menuOpen ? <X className="size-5" /> : <Menu className="size-5" />}
          </div>
          <span className="mt-0.5">More</span>
        </button>
      </nav>

      {/* Slide-over "More" sheet on mobile */}
      {menuOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-40 flex flex-col justify-end bg-black/60 backdrop-blur-xs lg:hidden"
          onClick={() => setMenuOpen(false)}
        >
          <div
            className="max-h-[82vh] overflow-y-auto rounded-t-3xl border-t border-neutral-200 bg-white p-5 text-ink shadow-2xl space-y-4"
            style={{ paddingBottom: "max(5.5rem, env(safe-area-inset-bottom))" }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-center justify-between border-b border-neutral-100 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="flex size-9 items-center justify-center rounded-xl bg-teal-50 text-teal-800 font-bold text-xs">
                  {profile?.firstName?.[0] || profile?.username?.[0] || (isMember ? "M" : "T")}
                </div>
                <div>
                  <h3 className="text-sm font-bold text-ink leading-none">
                    {profile?.firstName ? `${profile.firstName} ${profile.lastName || ""}` : profile?.username || "My Account"}
                  </h3>
                  <p className="text-[11px] text-neutral-500 mt-1">
                    {organization?.name ?? "BSB FitForge"} &middot; {isMember ? "Member" : "Trainer"}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setMenuOpen(false)}
                className="rounded-lg p-1 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700"
              >
                <X className="size-5" />
              </button>
            </div>

            {/* Navigation List */}
            <div className="grid grid-cols-1 gap-1.5">
              {moreItems.map((item) => {
                const active = pathname.startsWith(item.href);
                const Icon = item.icon;
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={() => setMenuOpen(false)}
                    className={cn(
                      "flex items-center justify-between rounded-xl p-3 text-xs font-semibold transition-colors",
                      active
                        ? "bg-teal-50 text-teal-900 border border-teal-200/60"
                        : "text-neutral-700 hover:bg-neutral-50"
                    )}
                  >
                    <div className="flex items-center gap-3">
                      <div
                        className={cn(
                          "flex size-8 items-center justify-center rounded-lg",
                          active ? "bg-teal-600 text-white" : "bg-neutral-100 text-neutral-600"
                        )}
                      >
                        <Icon className="size-4" />
                      </div>
                      <div>
                        <span className="block font-bold text-ink">{item.label}</span>
                        <span className="text-[11px] font-normal text-neutral-500">{item.desc}</span>
                      </div>
                    </div>
                    <ChevronRight className="size-4 text-neutral-400" />
                  </Link>
                );
              })}
            </div>

            {/* Sign Out */}
            <div className="pt-2 border-t border-neutral-100">
              <button
                type="button"
                onClick={async () => {
                  setMenuOpen(false);
                  await signOut();
                }}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-red-50 p-2.5 text-xs font-semibold text-red-600 transition hover:bg-red-100"
              >
                <LogOut className="size-4" />
                Sign Out
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
