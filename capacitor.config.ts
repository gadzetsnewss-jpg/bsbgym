import type { CapacitorConfig } from "@capacitor/cli";

const PRIVATE_OR_LOCAL_HOSTS = [
  /^localhost$/i,
  /^127\./,
  /^0\.0\.0\.0$/,
  /^::1$/,
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /\.local$/i,
];

function isDisallowedDevHost(hostname: string): boolean {
  return PRIVATE_OR_LOCAL_HOSTS.some((pattern) => pattern.test(hostname));
}

function resolveCapacitorServerConfig(): {
  url: string;
  cleartext: boolean;
  allowNavigation: string[];
} {
  const isRelease =
    process.env.CAPACITOR_BUILD_MODE === "release" ||
    process.env.NODE_ENV === "production";
  const allowDevServer =
    !isRelease && process.env.CAPACITOR_ALLOW_DEV_SERVER === "true";

  const rawUrl =
    process.env.CAPACITOR_SERVER_URL?.trim() ||
    process.env.NEXT_PUBLIC_APP_URL?.trim() ||
    process.env.NEXT_PUBLIC_SITE_URL?.trim() ||
    "";

  if (!rawUrl) {
    if (allowDevServer) {
      return {
        url: "http://localhost:3000",
        cleartext: true,
        allowNavigation: ["localhost"],
      };
    }
    throw new Error(
      "[Capacitor] Missing production HTTPS URL. Set CAPACITOR_SERVER_URL (or NEXT_PUBLIC_APP_URL / NEXT_PUBLIC_SITE_URL) to your canonical https:// domain. Localhost fallback is disabled for production/release builds.",
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`[Capacitor] Invalid CAPACITOR_SERVER_URL: "${rawUrl}"`);
  }

  if (parsed.protocol !== "https:") {
    throw new Error(
      `[Capacitor] Production server URL must use https:// (got "${parsed.protocol}").`,
    );
  }

  if (isDisallowedDevHost(parsed.hostname)) {
    throw new Error(
      `[Capacitor] Development/private host "${parsed.hostname}" is prohibited in production Capacitor builds.`,
    );
  }

  const allowNavigation = [parsed.hostname];
  const supabaseRaw = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  if (supabaseRaw) {
    try {
      const sbUrl = new URL(supabaseRaw);
      if (sbUrl.protocol === "https:" && !allowNavigation.includes(sbUrl.hostname)) {
        allowNavigation.push(sbUrl.hostname);
      }
    } catch {
      // Ignore malformed optional Supabase URL
    }
  }

  return {
    url: parsed.origin,
    cleartext: false,
    allowNavigation,
  };
}

const serverConfig = resolveCapacitorServerConfig();

/**
 * Capacitor Native Wrapper Configuration for BSB FitForge.
 *
 * Next.js App Router API routes (/api/attendance/gate-event, /api/attendance/gate-challenge,
 * /api/org/*) and cookie/session middleware require a live HTTPS server origin.
 */
const config: CapacitorConfig = {
  appId: "com.bsbfitforge.app",
  appName: "BSB FitForge",
  webDir: "public",
  server: {
    url: serverConfig.url,
    cleartext: serverConfig.cleartext,
    allowNavigation: serverConfig.allowNavigation,
  },
  android: {
    allowMixedContent: false,
  },
  ios: {
    contentInset: "automatic",
  },
};

export default config;
