"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { QrCode, Smartphone, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { useAuth } from "@/components/auth/auth-provider";
import { NotConfiguredNotice, PasswordInput } from "@/components/auth/password-input";
import { useQueryParam } from "@/hooks/use-query-param";
import { portalLoginSchema, type PortalRole } from "@/lib/validation/auth-schemas";
import { PORTAL_HOME } from "@/lib/auth/portals";
import {
  getAndroidApkDownloadUrl,
  getNativeGateCapabilities,
} from "@/lib/attendance/native-gate-bridge";

const COPY: Record<
  PortalRole,
  {
    title: string;
    description: string;
    idLabel: string;
    idPlaceholder: string;
    credentialLabel?: string;
    credentialPlaceholder?: string;
    credentialHint?: string;
  }
> = {
  owner: {
    title: "Owner sign in",
    description: "Sign in with your username and password.",
    idLabel: "Username",
    idPlaceholder: "your.username",
  },
  trainer: {
    title: "Trainer sign in",
    description: "Enter your gym code, trainer ID and password.",
    idLabel: "Trainer ID",
    idPlaceholder: "TR-0001",
  },
  member: {
    title: "Member sign in",
    description: "Enter your gym code, registered mobile number and password.",
    idLabel: "Registered Mobile Number",
    idPlaceholder: "e.g. 9876543210",
    credentialLabel: "Password",
    credentialPlaceholder: "Enter your password",
    credentialHint:
      "First-time sign in? Use the temporary password given by your gym (last 4 digits of phone + birth year). You will set your new password immediately.",
  },
};

export function PortalLoginForm({ portal }: { portal: PortalRole }) {
  const { toast } = useToast();
  const router = useRouter();
  const { configured, signIn } = useAuth();
  const next = useQueryParam("next");
  const gymFromQuery = useQueryParam("gym");
  const copy = COPY[portal];
  const needsGym = portal === "trainer" || portal === "member";

  const [values, setValues] = React.useState({ gymCode: "", id: "", password: "" });
  const [errors, setErrors] = React.useState<Partial<Record<"gymCode" | "id" | "password", string>>>(
    {},
  );
  const [formError, setFormError] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);
  const [isNativeApp, setIsNativeApp] = React.useState(false);
  const apkDownloadUrl = React.useMemo(() => getAndroidApkDownloadUrl(), []);

  React.useEffect(() => {
    setIsNativeApp(getNativeGateCapabilities().isNativeCapacitor);
  }, []);

  React.useEffect(() => {
    if (!needsGym || !gymFromQuery) return;
    setValues((prev) => (prev.gymCode ? prev : { ...prev, gymCode: gymFromQuery }));
  }, [gymFromQuery, needsGym]);

  const setField = (field: "gymCode" | "id" | "password", value: string) => {
    setValues((prev) => ({ ...prev, [field]: value }));
    setErrors((prev) => (prev[field] ? { ...prev, [field]: undefined } : prev));
    setFormError(null);
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!configured || submitting) return;

    const parsed = portalLoginSchema.safeParse({
      id: values.id,
      password: values.password,
      portal,
      ...(needsGym ? { gymCode: values.gymCode } : {}),
    });
    if (!parsed.success) {
      const fieldErrors: Partial<Record<"gymCode" | "id" | "password", string>> = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0];
        if ((key === "gymCode" || key === "id" || key === "password") && !fieldErrors[key]) {
          fieldErrors[key] = issue.message;
        }
      }
      setErrors(fieldErrors);
      return;
    }

    setSubmitting(true);
    setFormError(null);

    const result = await signIn(
      parsed.data.id,
      parsed.data.password,
      portal,
      needsGym ? parsed.data.gymCode : undefined,
    );
    setSubmitting(false);

    if (result.error) {
      setFormError(result.error.message);
      return;
    }

    if (typeof document !== "undefined") {
      document.cookie = `bsb_portal=${encodeURIComponent(portal)}; path=/; max-age=86400; samesite=lax`;
    }

    toast({ title: "Welcome back", description: "Signing you in…", variant: "success" });
    router.replace(next && next.startsWith("/") ? next : PORTAL_HOME[portal]);
    router.refresh();
  };

  const disabled = !configured || submitting;

  return (
    <React.Fragment>
      <div className="mb-6">
        <h2 className="text-2xl font-semibold tracking-tight text-ink">{copy.title}</h2>
        <p className="mt-1 text-sm text-neutral-500">{copy.description}</p>
      </div>

      {!configured && <NotConfiguredNotice className="mb-5" />}

      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        {needsGym && (
          <FormField
            label="Gym code"
            required
            hint="Your gym workspace slug from Settings > Organization."
            error={errors.gymCode}
          >
            <Input
              autoComplete="organization"
              placeholder="your-gym"
              invalid={Boolean(errors.gymCode)}
              value={values.gymCode}
              onChange={(event) => setField("gymCode", event.target.value)}
              disabled={!configured}
            />
          </FormField>
        )}

        <FormField label={copy.idLabel} required error={errors.id}>
          <Input
            autoComplete={portal === "member" ? "tel" : "username"}
            placeholder={copy.idPlaceholder}
            invalid={Boolean(errors.id)}
            value={values.id}
            onChange={(event) => setField("id", event.target.value)}
            disabled={!configured}
          />
        </FormField>

        <div>
          <div className="flex items-center justify-between">
            <label htmlFor="password" className="mb-1.5 block text-sm font-medium text-ink">
              {copy.credentialLabel ?? "Password"}
            </label>
            {portal === "owner" && (
              <Link
                href="/owner/forgot-password"
                className="mb-1.5 text-sm font-medium text-primary-700 transition-colors hover:text-primary-800"
              >
                Forgot Password?
              </Link>
            )}
          </div>
          <PasswordInput
            id="password"
            autoComplete="current-password"
            placeholder={copy.credentialPlaceholder ?? "Enter your password"}
            invalid={Boolean(errors.password)}
            value={values.password}
            onChange={(event) => setField("password", event.target.value)}
            disabled={!configured}
          />
          {copy.credentialHint && !errors.password && (
            <p className="mt-1 text-xs text-neutral-500">{copy.credentialHint}</p>
          )}
          {errors.password && (
            <p role="alert" className="mt-1.5 text-xs font-medium text-red-600">
              {errors.password}
            </p>
          )}
        </div>

        {formError && (
          <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm font-medium text-red-600">
            {formError}
          </p>
        )}

        <Button type="submit" size="lg" fullWidth isLoading={submitting} disabled={disabled}>
          Sign in
        </Button>

        {(portal === "member" || portal === "trainer") && !isNativeApp && (
          <div className="mt-4 rounded-xl border border-teal-200 bg-teal-50/70 p-3.5 text-xs text-teal-950">
            <div className="flex items-start gap-2.5">
              <Smartphone className="mt-0.5 size-4 shrink-0 text-teal-700" />
              <div className="space-y-1.5 flex-1">
                <p className="font-semibold text-teal-950">Install Android App</p>
                <p className="text-[11px] leading-relaxed text-teal-900">
                  Background Geofence + BLE gate attendance requires the native BSB FitForge Android app. In the browser PWA, your Digital QR Pass remains available as a fallback.
                </p>
                {apkDownloadUrl ? (
                  <a
                    href={apkDownloadUrl}
                    download
                    className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-teal-800 transition-colors"
                  >
                    <Download className="size-3.5" />
                    Install Android App (APK)
                  </a>
                ) : (
                  <p className="text-[11px] font-medium text-teal-800">
                    Ask your gym administrator for the signed Android APK download link.
                  </p>
                )}
              </div>
            </div>
          </div>
        )}

        {portal === "trainer" && (
          <div className="pt-2">
            <div className="relative my-3 flex items-center justify-center">
              <div className="absolute inset-0 flex items-center">
                <div className="w-full border-t border-neutral-200" />
              </div>
              <div className="relative bg-surface px-2 text-xs font-medium uppercase text-neutral-400">
                Or Instant Login
              </div>
            </div>
            <Link
              href="/trainer/qr-scan"
              className="inline-flex w-full items-center justify-center rounded-lg border border-teal-300/80 bg-teal-50 px-4 py-2.5 text-sm font-semibold text-teal-800 shadow-sm transition-colors hover:bg-teal-100"
            >
              <QrCode className="mr-2 size-4 text-teal-700" />
              Scan QR Code to Sign In
            </Link>
          </div>
        )}
      </form>
    </React.Fragment>
  );
}
