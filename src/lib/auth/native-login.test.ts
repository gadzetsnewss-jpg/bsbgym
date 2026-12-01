import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { PORTAL_HOME } from "./portals";
import {
  detectPortalHintFromIdentifier,
  shouldShowNativePortalLanding,
  submitNativePortalLogin,
} from "./native-login";

describe("native app smart role-based login", () => {
  it("shows Member/Trainer landing in Capacitor native app and preserves Browser PWA login", () => {
    expect(shouldShowNativePortalLanding({ isNativeCapacitor: true })).toBe(true);
    expect(shouldShowNativePortalLanding({ isNativeCapacitor: false })).toBe(false);
  });

  it("detects UX identifier hints without inferring authorization", () => {
    expect(detectPortalHintFromIdentifier("TR-0001")).toBe("trainer");
    expect(detectPortalHintFromIdentifier("tr_12")).toBe("trainer");
    expect(detectPortalHintFromIdentifier("9876543210")).toBe("member");
    expect(detectPortalHintFromIdentifier("+91 98765 43210")).toBe("member");
    expect(detectPortalHintFromIdentifier("owner.user")).toBeNull();
    expect(detectPortalHintFromIdentifier("")).toBeNull();
  });

  it("routes Member credentials only to Member authentication and opens Member dashboard", async () => {
    const signIn = vi.fn().mockResolvedValue({ error: null });

    const res = await submitNativePortalLogin(
      {
        portal: "member",
        gymCode: "BSB-MAIN",
        id: "9876543210",
        password: "Password123",
      },
      signIn,
    );

    expect(signIn).toHaveBeenCalledTimes(1);
    expect(signIn).toHaveBeenCalledWith("9876543210", "Password123", "member", "bsb-main");
    expect(res).toEqual({
      ok: true,
      redirectTo: PORTAL_HOME.member,
    });
  });

  it("routes Trainer credentials only to Trainer authentication and opens Trainer dashboard", async () => {
    const signIn = vi.fn().mockResolvedValue({ error: null });

    const res = await submitNativePortalLogin(
      {
        portal: "trainer",
        gymCode: "BSB-MAIN",
        id: "TR-0001",
        password: "AssignedPassword123",
      },
      signIn,
    );

    expect(signIn).toHaveBeenCalledTimes(1);
    expect(signIn).toHaveBeenCalledWith("TR-0001", "AssignedPassword123", "trainer", "bsb-main");
    expect(res).toEqual({
      ok: true,
      redirectTo: PORTAL_HOME.trainer,
    });
  });

  it("does not silently fall back from a failed Member login to Trainer or vice versa", async () => {
    const signIn = vi.fn().mockResolvedValue({
      error: { message: "Invalid gym code, ID, or password." },
    });

    const memberRes = await submitNativePortalLogin(
      {
        portal: "member",
        gymCode: "bsb-main",
        id: "TR-0001",
        password: "secret",
      },
      signIn,
    );

    expect(signIn).toHaveBeenCalledTimes(1);
    expect(signIn).toHaveBeenCalledWith("TR-0001", "secret", "member", "bsb-main");
    expect(memberRes).toEqual({
      ok: false,
      formError: "Invalid gym code, ID, or password.",
    });

    signIn.mockClear();

    const trainerRes = await submitNativePortalLogin(
      {
        portal: "trainer",
        gymCode: "bsb-main",
        id: "9876543210",
        password: "secret",
      },
      signIn,
    );

    expect(signIn).toHaveBeenCalledTimes(1);
    expect(signIn).toHaveBeenCalledWith("9876543210", "secret", "trainer", "bsb-main");
    expect(trainerRes).toEqual({
      ok: false,
      formError: "Invalid gym code, ID, or password.",
    });
  });

  it("keeps Owner/Admin login separate from the Member/Trainer landing component", () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/components/auth/native-portal-login.tsx"),
      "utf8",
    );

    expect(source).toContain("BSB FITFORGE");
    expect(source).toContain("Member &amp; Trainer App");
    expect(source).toContain('href="/owner/login"');
    expect(source).toContain("Owner / Admin Web Panel");
    expect(source).not.toContain('"owner"');
  });
});
