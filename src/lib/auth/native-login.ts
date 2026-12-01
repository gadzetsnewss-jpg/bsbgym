import { PORTAL_HOME } from "@/lib/auth/portals";
import { portalLoginSchema } from "@/lib/validation/auth-schemas";
import type { NativeGateCapabilities } from "@/lib/attendance/native-gate-bridge";

export type NativeAppPortal = "member" | "trainer";

export interface NativePortalLoginInput {
  portal: NativeAppPortal;
  gymCode: string;
  id: string;
  password: string;
}

export interface NativePortalLoginResult {
  ok: boolean;
  redirectTo?: string;
  fieldErrors?: Partial<Record<"gymCode" | "id" | "password", string>>;
  formError?: string;
}

export type SignInFn = (
  username: string,
  password: string,
  portal: NativeAppPortal,
  gymCode?: string,
) => Promise<{ error: { message: string } | null }>;

/**
 * Only genuine Capacitor native app sessions launch directly into the
 * Member & Trainer mobile landing screen. Browser PWAs keep the standard
 * website login experience unchanged.
 */
export function shouldShowNativePortalLanding(
  capabilities: Pick<NativeGateCapabilities, "isNativeCapacitor">,
): boolean {
  return Boolean(capabilities.isNativeCapacitor);
}

/**
 * UX-only identifier hint for switching between Member and Trainer cards.
 * Never used for authorization or automatic cross-portal fallback.
 */
export function detectPortalHintFromIdentifier(
  rawIdentifier: string,
): NativeAppPortal | null {
  const trimmed = rawIdentifier.trim();
  if (!trimmed) return null;

  if (/^TR[-_\s]?\d+/i.test(trimmed)) {
    return "trainer";
  }

  const digitsOnly = trimmed.replace(/[\s()-]/g, "");
  if (/^\+?\d{10,13}$/.test(digitsOnly)) {
    return "member";
  }

  return null;
}

/**
 * Validates and submits credentials strictly for the explicitly chosen portal
 * ("member" or "trainer"). Never falls back from Member to Trainer or vice versa.
 */
export async function submitNativePortalLogin(
  input: NativePortalLoginInput,
  signIn: SignInFn,
): Promise<NativePortalLoginResult> {
  const parsed = portalLoginSchema.safeParse({
    portal: input.portal,
    gymCode: input.gymCode,
    id: input.id,
    password: input.password,
  });

  if (!parsed.success) {
    const fieldErrors: Partial<Record<"gymCode" | "id" | "password", string>> = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path[0];
      if ((key === "gymCode" || key === "id" || key === "password") && !fieldErrors[key]) {
        fieldErrors[key] = issue.message;
      }
    }
    return { ok: false, fieldErrors };
  }

  const result = await signIn(
    parsed.data.id,
    parsed.data.password,
    input.portal,
    parsed.data.gymCode,
  );

  if (result.error) {
    return {
      ok: false,
      formError: result.error.message,
    };
  }

  return {
    ok: true,
    redirectTo: PORTAL_HOME[input.portal],
  };
}
