"use client";

import * as React from "react";
import Link from "next/link";
import {
  AlertCircle,
  Calendar,
  CheckCircle2,
  Clock,
  CreditCard,
  FileText,
  Flame,
  HelpCircle,
  RefreshCw,
  ShieldCheck,
  Snowflake,
  TrendingUp,
} from "lucide-react";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { LoadingState } from "@/components/ui/loading-state";
import { useOrganization } from "@/components/auth/org-provider";
import {
  fetchGymMember,
  fetchLinkedGymMemberId,
  fetchMemberActiveMembership,
  fetchMemberFreezeHistory,
  fetchMemberRecentInvoices,
  type GymMemberRow,
  type MemberActiveMembership,
  type MemberFreezeRecord,
  type MemberInvoiceSummary,
} from "@/lib/org/gym-members";
import { formatCurrency, formatDate } from "@/lib/format";

export function MemberMyMembershipView() {
  const { organization, profile } = useOrganization();
  const orgId = organization?.id;
  const userId = profile?.id;

  const [member, setMember] = React.useState<GymMemberRow | null>(null);
  const [membership, setMembership] = React.useState<MemberActiveMembership | null>(null);
  const [freezes, setFreezes] = React.useState<MemberFreezeRecord[]>([]);
  const [invoices, setInvoices] = React.useState<MemberInvoiceSummary[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    if (!orgId || !userId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);

    const linked = await fetchLinkedGymMemberId(orgId, userId);
    if (linked.error) {
      setLoading(false);
      setError(linked.error.message);
      return;
    }
    if (!linked.data) {
      setMember(null);
      setMembership(null);
      setFreezes([]);
      setInvoices([]);
      setLoading(false);
      return;
    }

    const memberId = linked.data;
    const [memberResult, membershipResult, invoiceResult] = await Promise.all([
      fetchGymMember(orgId, memberId),
      fetchMemberActiveMembership(orgId, memberId),
      fetchMemberRecentInvoices(orgId, memberId, 10),
    ]);

    if (memberResult.error) {
      setLoading(false);
      setError(memberResult.error.message);
      return;
    }
    setMember(memberResult.data);
    setMembership(membershipResult.data ?? null);
    setInvoices(invoiceResult.data ?? []);

    // Load freeze history if membership exists
    if (membershipResult.data?.id) {
      const freezeResult = await fetchMemberFreezeHistory(orgId, membershipResult.data.id);
      if (freezeResult.data) {
        setFreezes(freezeResult.data);
      }
    }

    setLoading(false);
  }, [orgId, userId]);

  React.useEffect(() => {
    void load();
  }, [load]);

  if (error) return <ErrorState description={error} onRetry={() => void load()} />;
  if (loading) return <LoadingState label="Loading your membership profile…" />;
  if (!member) {
    return (
      <EmptyState
        icon={CreditCard}
        title="Member profile not linked"
        description="Your member account has not been linked to a gym profile yet. Please visit the reception desk."
      />
    );
  }

  const isMembershipActive = membership?.status === "active";
  const daysLeft = membership?.daysRemaining ?? 0;
  const isExpiringSoon = isMembershipActive && daysLeft <= 14 && daysLeft >= 0;

  // Active freeze check: does today's date fall within any freeze window?
  const todayStr = new Date().toISOString().slice(0, 10);
  const activeFreeze = freezes.find(
    (f) => f.startDate <= todayStr && f.endDate >= todayStr
  );

  return (
    <div className="space-y-6 max-w-4xl mx-auto">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight text-ink">My Membership</h1>
            {membership && (
              <span
                className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                  activeFreeze
                    ? "bg-sky-100 text-sky-800"
                    : isMembershipActive
                    ? isExpiringSoon
                      ? "bg-amber-100 text-amber-800"
                      : "bg-emerald-100 text-emerald-800"
                    : "bg-neutral-100 text-neutral-600"
                }`}
              >
                {activeFreeze
                  ? "Frozen"
                  : isMembershipActive
                  ? isExpiringSoon
                    ? "Expiring Soon"
                    : "Active"
                  : membership.status}
              </span>
            )}
          </div>
          <p className="text-xs text-neutral-500 mt-1">
            Current plan validity, membership freeze status, renewal, and billing history.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => void load()}
          disabled={loading}
          className="text-xs gap-1.5 self-start"
        >
          <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </Button>
      </div>

      {/* Active Freeze Alert */}
      {activeFreeze && (
        <div className="flex items-start gap-3 rounded-2xl border border-sky-300 bg-sky-50/80 p-4 text-sky-900 shadow-xs">
          <Snowflake className="size-5 text-sky-600 shrink-0 mt-0.5" />
          <div className="text-xs space-y-1">
            <p className="font-bold">Membership Currently Frozen</p>
            <p className="text-sky-800">
              Your membership is on hold from <strong>{formatDate(activeFreeze.startDate)}</strong> to{" "}
              <strong>{formatDate(activeFreeze.endDate)}</strong> ({activeFreeze.days} days). Gym check-ins
              and class bookings are temporarily paused during this freeze period.
            </p>
            {activeFreeze.reason && (
              <p className="text-sky-700 italic">Reason: &quot;{activeFreeze.reason}&quot;</p>
            )}
          </div>
        </div>
      )}

      {/* Expiring Soon Alert */}
      {isExpiringSoon && !activeFreeze && (
        <div className="flex items-start gap-3 rounded-2xl border border-amber-300 bg-amber-50/80 p-4 text-amber-900 shadow-xs">
          <AlertCircle className="size-5 text-amber-600 shrink-0 mt-0.5" />
          <div className="text-xs space-y-1">
            <p className="font-bold">Membership Expiring in {daysLeft} Day{daysLeft === 1 ? "" : "s"}</p>
            <p className="text-amber-800">
              Your membership will end on <strong>{formatDate(membership!.endDate)}</strong>. Please visit the reception
              desk or contact your gym manager to renew your plan without any lapse in service.
            </p>
          </div>
        </div>
      )}

      {/* Digital Membership Card */}
      <div className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-[#063C3B] via-[#0E8F8B] to-[#17C6C4] p-6 text-white shadow-xl sm:p-8">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-20 -top-20 size-72 rounded-full bg-white/10 blur-3xl"
        />

        <div className="relative z-10 space-y-6">
          <div className="flex items-center justify-between border-b border-white/20 pb-4">
            <div className="flex items-center gap-2">
              <ShieldCheck className="size-5 text-teal-200" />
              <span className="text-xs font-bold tracking-wider uppercase text-white/90">
                {organization?.name ?? "BSB FitForge"}
              </span>
            </div>
            <span className="rounded-full bg-white/15 px-3 py-1 text-xs font-medium text-white backdrop-blur-xs">
              {member.branchName || "Main Branch"}
            </span>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div>
              <p className="text-xs font-medium tracking-wide uppercase text-teal-100/70">
                Active Membership Plan
              </p>
              <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white mt-1">
                {membership?.planName ?? "No Active Plan"}
              </h2>
              <p className="text-xs text-teal-100/80 mt-1">
                Member: <strong className="text-white">{member.fullName}</strong> &middot; ID:{" "}
                <span className="font-mono text-teal-200">{member.code}</span>
              </p>
            </div>

            <div className="rounded-2xl bg-black/20 p-4 backdrop-blur-xs text-right sm:text-left">
              <span className="block text-[11px] font-medium uppercase text-teal-200/80">
                Validity Period
              </span>
              <p className="text-sm font-bold text-white mt-0.5">
                {membership?.startDate ? formatDate(membership.startDate) : "—"} &rarr;{" "}
                {membership?.endDate ? formatDate(membership.endDate) : "—"}
              </p>
              {membership && (
                <p className="text-xs text-teal-100 font-semibold mt-1">
                  {daysLeft >= 0 ? `${daysLeft} days remaining` : "Expired"}
                </p>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Plan Details & Freeze Allowance Breakdown */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Membership Details */}
        <Card className="border-neutral-200 bg-white">
          <CardHeader className="pb-3 border-b border-neutral-100">
            <CardTitle className="text-sm font-bold text-ink flex items-center gap-2">
              <CreditCard className="size-4 text-teal-600" />
              Plan Specifications
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-4 space-y-3 text-xs">
            <div className="flex justify-between items-center py-1 border-b border-neutral-100">
              <span className="text-neutral-500">Plan Name</span>
              <span className="font-bold text-ink">{membership?.planName ?? "—"}</span>
            </div>
            <div className="flex justify-between items-center py-1 border-b border-neutral-100">
              <span className="text-neutral-500">Plan Code</span>
              <span className="font-mono text-neutral-700">{membership?.planCode ?? "—"}</span>
            </div>
            <div className="flex justify-between items-center py-1 border-b border-neutral-100">
              <span className="text-neutral-500">Start Date</span>
              <span className="text-ink font-medium">{membership?.startDate ? formatDate(membership.startDate) : "—"}</span>
            </div>
            <div className="flex justify-between items-center py-1 border-b border-neutral-100">
              <span className="text-neutral-500">Expiry Date</span>
              <span className="text-ink font-bold">{membership?.endDate ? formatDate(membership.endDate) : "—"}</span>
            </div>
            <div className="flex justify-between items-center py-1 border-b border-neutral-100">
              <span className="text-neutral-500">Freeze Days Used</span>
              <span className="font-bold text-sky-700">{membership?.freezeDaysUsed ?? 0} days</span>
            </div>
            <div className="flex justify-between items-center py-1">
              <span className="text-neutral-500">Final Plan Price</span>
              <span className="text-ink font-extrabold text-sm">
                {membership ? formatCurrency(membership.finalAmount, organization?.currency ?? "INR") : "—"}
              </span>
            </div>
          </CardContent>
        </Card>

        {/* Freeze History */}
        <Card className="border-neutral-200 bg-white">
          <CardHeader className="pb-3 border-b border-neutral-100 flex flex-row items-center justify-between">
            <CardTitle className="text-sm font-bold text-ink flex items-center gap-2">
              <Snowflake className="size-4 text-sky-600" />
              Freeze Records
            </CardTitle>
            <span className="text-[11px] text-neutral-500">
              {freezes.length} record{freezes.length === 1 ? "" : "s"}
            </span>
          </CardHeader>
          <CardContent className="pt-4 text-xs">
            {freezes.length === 0 ? (
              <div className="py-8 text-center text-neutral-400">
                <Snowflake className="size-6 mx-auto mb-2 opacity-40 text-sky-500" />
                No membership freezes on record.
              </div>
            ) : (
              <div className="space-y-2.5">
                {freezes.map((f) => (
                  <div
                    key={f.id}
                    className="flex items-center justify-between rounded-xl border border-neutral-100 bg-neutral-50/70 p-3"
                  >
                    <div>
                      <p className="font-bold text-ink">
                        {formatDate(f.startDate)} &rarr; {formatDate(f.endDate)}
                      </p>
                      {f.reason && (
                        <p className="text-[11px] text-neutral-500 mt-0.5 truncate max-w-xs">
                          {f.reason}
                        </p>
                      )}
                    </div>
                    <span className="rounded-lg bg-sky-100 px-2 py-1 font-bold text-sky-800 text-[11px]">
                      {f.days} days
                    </span>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Invoices & Dues History */}
      <Card className="border-neutral-200 bg-white">
        <CardHeader className="pb-3 border-b border-neutral-100">
          <CardTitle className="text-sm font-bold text-ink flex items-center gap-2">
            <FileText className="size-4 text-teal-600" />
            Billing & Invoices History
          </CardTitle>
        </CardHeader>
        <CardContent className="pt-3">
          {invoices.length === 0 ? (
            <div className="py-8 text-center text-xs text-neutral-500">
              No invoice records found for your account.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-neutral-600">
                <thead className="bg-neutral-50 text-neutral-700 font-semibold uppercase text-[11px] border-b border-neutral-200">
                  <tr>
                    <th className="py-2.5 px-3">Invoice #</th>
                    <th className="py-2.5 px-3">Date</th>
                    <th className="py-2.5 px-3">Total Amount</th>
                    <th className="py-2.5 px-3">Paid Amount</th>
                    <th className="py-2.5 px-3">Balance Due</th>
                    <th className="py-2.5 px-3">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-100">
                  {invoices.map((inv) => (
                    <tr key={inv.id} className="hover:bg-neutral-50/50">
                      <td className="py-2.5 px-3 font-mono font-semibold text-ink">
                        {inv.invoiceNumber}
                      </td>
                      <td className="py-2.5 px-3 text-neutral-600">
                        {formatDate(inv.invoiceDate)}
                      </td>
                      <td className="py-2.5 px-3 font-bold text-ink">
                        {formatCurrency(inv.totalAmount, organization?.currency ?? "INR")}
                      </td>
                      <td className="py-2.5 px-3 text-emerald-700 font-medium">
                        {formatCurrency(inv.paidAmount, organization?.currency ?? "INR")}
                      </td>
                      <td className="py-2.5 px-3 font-medium">
                        {inv.balanceAmount > 0 ? (
                          <span className="font-bold text-red-600">
                            {formatCurrency(inv.balanceAmount, organization?.currency ?? "INR")}
                          </span>
                        ) : (
                          <span className="text-neutral-400">0.00</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3">
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-semibold uppercase ${
                            inv.status === "paid"
                              ? "bg-emerald-100 text-emerald-800"
                              : inv.status === "partial" || inv.status === "partially_paid"
                              ? "bg-amber-100 text-amber-800"
                              : "bg-red-100 text-red-800"
                          }`}
                        >
                          {inv.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
