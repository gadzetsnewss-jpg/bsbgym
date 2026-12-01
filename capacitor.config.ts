import type { CapacitorConfig } from "@capacitor/cli";

/**
 * Capacitor Native Wrapper Configuration for BSB FitForge.
 *
 * Wraps the live Next.js App Router deployment so Member & Trainer authentication,
 * Supabase sessions, and UI stay 100% unified while enabling native Android/iOS
 * background geofencing and BLE gate beacon scanning.
 *
 * Usage after installing @capacitor/core @capacitor/cli @capacitor/android @capacitor/ios:
 *   CAPACITOR_SERVER_URL=https://your-domain.vercel.app npx cap sync
 */
const config: CapacitorConfig = {
  appId: "com.bsbfitforge.app",
  appName: "BSB FitForge",
  webDir: "public",
  server: {
    url: process.env.CAPACITOR_SERVER_URL || "http://localhost:3000",
    cleartext: !process.env.CAPACITOR_SERVER_URL,
  },
  android: {
    allowMixedContent: false,
  },
  ios: {
    contentInset: "automatic",
  },
};

export default config;
