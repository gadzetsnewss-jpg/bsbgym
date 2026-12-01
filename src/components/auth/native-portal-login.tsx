"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { User, Dumbbell, QrCode, ArrowRightLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { useAuth } from "@/components/auth/auth-provider";
import { NotConfiguredNotice, PasswordInput } from "@/components/auth/password-input";
import { useQueryParam } from "@/hooks/use-query-param";
import {
  detectPortalHintFromIdentifier,
  submitNativePortalLogin,
  type NativeAppPortal,
} from "@/lib/auth/native-login";

const PORTAL_COPY: Record<
  NativeAppPortal,
  {
    cardTitle: string;
    cardSubtitle: string;
    idLabel: string;
    idPlaceholder: string;
    idAutoComplete: string;
    passwordLabel: string;
    passwordPlaceholder: string;
    hint?: string;
  }
> = {
  member: {
    cardTitle: "Member Login",
    cardSubtitle: "QR Pass, workouts & gate check-in",
    idLabel: "Registered Mobile Number",
    idPlaceholder: "e.g. 9876543210",
    idAutoComplete: "tel",
    passwordLabel: "Password",
    passwordPlaceholder: "Enter your password",
    hint: "First-time sign in? Use the temporary password given by your gym (last 4 digits of phone + birth year).",
  },
  trainer: {
    cardTitle: "Trainer Login",
    cardSubtitle: "Shifts, clients & gate attendance",
    idLabel: "Trainer ID",
    idPlaceholder: "TR-0001",
    idAutoComplete: "username",
    passwordLabel: "Assigned Password",
    passwordPlaceholder: "Enter your assigned password",
  },
};

export function NativePortalLoginLanding() {
  const { toast } = useToast();
  const router = useRouter();
  const { configured, signIn } = useAuth();
  const next = useQueryParam("next");
  const gymFromQuery = useQueryParam("gym");

  const [portal, setPortal] = React.useState<NativeAppPortal>("member");
  const [values, setValues] = React.useState({
    gymCode: "",
    id: "",
    password: "",
  });
  const [errors, setErrors] = React.useState<
    Partial<Record<"gymCode" | "id" | "password", string>>
  >({});
  const [formError, setFormError] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);

  React.useEffect(() => {
    if (!gymFromQuery) return;
    setValues((prev) => (prev.gymCode ? prev : { ...prev, gymCode: gymFromQuery }));
  }, [gymFromQuery]);

  const copy = PORTAL_COPY[portal];
  const detectedHint = React.useMemo(
    () => detectPortalHintFromIdentifier(values.id),
    [values.id],
  );
  const showSwitchHint = detectedHint !== null && detectedHint !== portal;

  const handlePortalSelect = (nextPortal: NativeAppPortal) => {
    if (nextPortal === portal) return;
    setPortal(nextPortal);
    setErrors({});
    setFormError(null);
  };

  const setField = (field: "gymCode" | "id" | "password", value: string) => {
    setValues((prev) => ({ ...prev, [field]: value }));
    setErrors((prev) => (prev[field] ? { ...prev, [field]: undefined } : prev));
    setFormError(null);
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!configured || submitting) return;

    setSubmitting(true);
    setFormError(null);

    const result = await submitNativePortalLogin(
      {
        portal,
        gymCode: values.gymCode,
        id: values.id,
        password: values.password,
      },
      (username, password, selectedPortal, gymCode) =>
        signIn(username, password, selectedPortal, gymCode),
    );

    setSubmitting(false);

    if (!result.ok) {
      if (result.fieldErrors) setErrors(result.fieldErrors);
      if (result.formError) setFormError(result.formError);
      return;
    }

    if (typeof document !== "undefined") {
      document.cookie = `bsb_portal=${encodeURIComponent(portal)}; path=/; max-age=86400; samesite=lax`;
    }

    toast({ title: "Welcome back", description: "Signing you in…", variant: "success" });
    router.replace(
      next && next.startsWith("/") ? next : result.redirectTo ?? "/dashboard",
    );
    router.refresh();
  };

  const disabled = !configured || submitting;

  return (
    <div className="space-y-5">
      {/* Native App Header */}
      <div className="text-center sm:text-left">
        <p className="text-xs font-bold uppercase tracking-[0.18em] text-teal-700">
          BSB FITFORGE
        </p>
        <h2 className="mt-1 text-2xl font-bold tracking-tight text-ink">
          Member &amp; Trainer App
        </h2>
        <p className="mt-1 text-sm text-neutral-500">
          Choose your portal to access your gym pass, shifts, and automatic gate check-in.
        </p>
      </div>

      {!configured && <NotConfiguredNotice />}

      {/* Two Prominent Portal Cards */}
      <div className="grid grid-cols-2 gap-3" role="tablist" aria-label="Select login portal">
        <button
          type="button"
          role="tab"
          aria-selected={portal === "member"}
          onClick={() => handlePortalSelect("member")}
          className={`flex flex-col items-start gap-1.5 rounded-2xl border p-3.5 text-left transition-all ${
            portal === "member"
              ? "border-teal-600 bg-teal-50/80 ring-2 ring-teal-500/20 shadow-sm"
              : "border-neutral-200 bg-white hover:border-neutral-300"
          }`}
        >
          <span
            className={`inline-flex size-9 items-center justify-center rounded-xl ${
              portal === "member"
                ? "bg-teal-600 text-white"
                : "bg-neutral-100 text-neutral-600"
            }`}
          >
            <User className="size-4" />
          </span>
          <span className="text-sm font-bold text-ink">Member Login</span>
          <span className="text-[11px] leading-snug text-neutral-500">
            Gym code, mobile &amp; password
          </span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={portal === "trainer"}
          onClick={() => handlePortalSelect("trainer")}
          className={`flex flex-col items-start gap-1.5 rounded-2xl border p-3.5 text-left transition-all ${
            portal === "trainer"
              ? "border-teal-600 bg-teal-50/80 ring-2 ring-teal-500/20 shadow-sm"
              : "border-neutral-200 bg-white hover:border-neutral-300"
          }`}
        >
          <span
            className={`inline-flex size-9 items-center justify-center rounded-xl ${
              portal === "trainer"
                ? "bg-teal-600 text-white"
                : "bg-neutral-100 text-neutral-600"
            }`}
          >
            <Dumbbell className="size-4" />
          </span>
          <span className="text-sm font-bold text-ink">Trainer Login</span>
          <span className="text-[11px] leading-snug text-neutral-500">
            Gym code, Trainer ID &amp; password
          </span>
        </button>
      </div>

      {/* Portal Form */}
      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        <FormField
          label="Gym Code"
          required
          hint="Your gym workspace slug (e.g. bsb-main)."
          error={errors.gymCode}
        >
          <Input
            autoComplete="organization"
            placeholder="your-gym"
            className="h-11 text-base sm:text-sm"
            invalid={Boolean(errors.gymCode)}
            value={values.gymCode}
            onChange={(event) => setField("gymCode", event.target.value)}
            disabled={!configured}
          />
        </FormField>

        <FormField label={copy.idLabel} required error={errors.id}>
          <Input
            autoComplete={copy.idAutoComplete}
            placeholder={copy.idPlaceholder}
            className="h-11 text-base sm:text-sm"
            invalid={Boolean(errors.id)}
            value={values.id}
            onChange={(event) => setField("id", event.target.value)}
            disabled={!configured}
          />
        </FormField>

        {showSwitchHint && detectedHint && (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            <span>
              That looks like a{" "}
              <strong>{detectedHint === "trainer" ? "Trainer ID" : "Member mobile number"}</strong>.
            </span>
            <button
              type="button"
              onClick={() => handlePortalSelect(detectedHint)}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-white px-2.5 py-1 font-semibold text-amber-900 border border-amber-300 hover:bg-amber-100"
            >
              <ArrowRightLeft className="size-3" />
              Switch to {detectedHint === "trainer" ? "Trainer" : "Member"}
            </button>
          </div>
        )}

        <div>
          <label
            htmlFor="native-portal-password"
            className="mb-1.5 block text-sm font-medium text-ink"
          >
            {copy.passwordLabel}
            <span className="ml-0.5 text-red-500">*</span>
          </label>
          <PasswordInput
            id="native-portal-password"
            autoComplete="current-password"
            placeholder={copy.passwordPlaceholder}
            className="h-11 text-base sm:text-sm"
            invalid={Boolean(errors.password)}
            value={values.password}
            onChange={(event) => setField("password", event.target.value)}
            disabled={!configured}
          />
          {copy.hint && !errors.password && (
            <p className="mt-1.5 text-xs text-neutral-500">{copy.hint}</p>
          )}
          {errors.password && (
            <p role="alert" className="mt-1.5 text-xs font-medium text-red-600">
              {errors.password}
            </p>
          )}
        </div>

        {formError && (
          <p
            role="alert"
            className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm font-medium text-red-700"
          >
            {formError}
          </p>
        )}

        <Button type="submit" size="lg" fullWidth isLoading={submitting} disabled={disabled}>
          Sign in as {portal === "member" ? "Member" : "Trainer"}
        </Button>

        {portal === "trainer" && (
          <Link
            href="/trainer/qr-scan"
            className="inline-flex w-full items-center justify-center rounded-xl border border-teal-300/80 bg-teal-50 px-4 py-2.5 text-sm font-semibold text-teal-800 shadow-sm transition-colors hover:bg-teal-100"
          >
            <QrCode className="mr-2 size-4 text-teal-700" />
            Scan QR Code to Sign In
          </Link>
        )}
      </form>

      {/* Separate Owner/Admin Web Panel Link */}
      <div className="border-t border-neutral-200 pt-4 text-center">
        <Link
          href="/owner/login"
          className="text-xs font-medium text-neutral-500 hover:text-teal-700 underline-offset-4 hover:underline"
        >
          Owner / Admin Web Panel
        </Link>
      </div>
    </div>
  );
}
