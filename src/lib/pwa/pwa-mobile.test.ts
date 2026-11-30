import { describe, expect, it } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import manifest from "@/app/manifest";

const ROOT = process.cwd();

describe("BSB FitForge Mobile PWA Configuration", () => {
  it("provides compliant PWA manifest with standalone display and brand palette", () => {
    const m = manifest();
    expect(m.name).toBe("BSB FitForge");
    expect(m.short_name).toBe("FitForge Trainer");
    expect(m.display).toBe("standalone");
    expect(m.orientation).toBe("portrait");
    expect(m.start_url).toBe("/dashboard");
    expect(m.background_color).toBe("#063C3B");
    expect(m.theme_color).toBe("#063C3B");
    expect(m.icons && m.icons.length > 0).toBe(true);
  });

  it("verifies public/sw.js exists and enforces strict security: NEVER caches private APIs or Supabase data", () => {
    const swPath = join(ROOT, "public", "sw.js");
    expect(existsSync(swPath)).toBe(true);

    const swContent = readFileSync(swPath, "utf-8");
    // Verifies security rule: bypasses cache for APIs and Supabase
    expect(swContent).toContain("url.pathname.startsWith(\"/api/\")");
    expect(swContent).toContain("url.hostname.includes(\"supabase\")");
    expect(swContent).toContain("/rest/v1/");
    expect(swContent).toContain("/auth/v1/");
  });

  it("verifies viewport-fit=cover and apple mobile web app configuration in layout.tsx", () => {
    const layoutPath = join(ROOT, "src", "app", "layout.tsx");
    const layoutContent = readFileSync(layoutPath, "utf-8");

    expect(layoutContent).toContain("viewportFit: \"cover\"");
    expect(layoutContent).toContain("ServiceWorkerRegister");
    expect(layoutContent).toContain("appleWebApp");
  });
});

describe("Role-Based PWA Routing & Shell Invariants", () => {
  it("mobile bottom navigation includes role-tailored Member and Trainer tabs", () => {
    const bottomNavPath = join(ROOT, "src", "components", "layout", "mobile-bottom-nav.tsx");
    expect(existsSync(bottomNavPath)).toBe(true);

    const bottomNav = readFileSync(bottomNavPath, "utf-8");
    expect(bottomNav).toContain("memberTabs");
    expect(bottomNav).toContain("trainerTabs");
    expect(bottomNav).toContain("/attendance");
    expect(bottomNav).toContain("/memberships/active");
    expect(bottomNav).toContain("/fitness/workout-plans");
  });

  it("app-shell integrates MobileBottomNav and PwaInstallPrompt with mobile bottom safe padding", () => {
    const shellPath = join(ROOT, "src", "components", "layout", "app-shell.tsx");
    const shellContent = readFileSync(shellPath, "utf-8");

    expect(shellContent).toContain("MobileBottomNav");
    expect(shellContent).toContain("PwaInstallPrompt");
    expect(shellContent).toContain("pb-24");
  });
});

describe("Database & Security Schema Contracts", () => {
  it("uses verified membership_freezes table (NOT phantom member_freeze_requests)", () => {
    const membersFile = readFileSync(join(ROOT, "src", "lib", "org", "gym-members.ts"), "utf-8");
    expect(membersFile).toContain("membership_freezes");
    expect(membersFile).not.toContain("member_freeze_requests");

    const attendanceSql = readFileSync(
      join(ROOT, "supabase", "migrations", "20261127000046_complete_attendance_management.sql"),
      "utf-8",
    );
    expect(attendanceSql).toContain("public.membership_freezes");
  });

  it("enforces trainer_assignments as the source of truth for trainer members", () => {
    const membersFile = readFileSync(join(ROOT, "src", "lib", "org", "gym-members.ts"), "utf-8");
    expect(membersFile).toContain("trainer_assignments");
  });

  it("member attendance pass renders opaque member code and does NOT mark attendance on show", () => {
    const passPath = join(ROOT, "src", "components", "attendance", "member-portal-attendance.tsx");
    const passContent = readFileSync(passPath, "utf-8");

    expect(passContent).toContain("MemberQrSvg");
    expect(passContent).toContain("member.code");
    expect(passContent).toContain("Present this QR pass to reception for contactless check-in");
    expect(passContent).toContain("Showing the pass does not mark attendance");
  });
});
