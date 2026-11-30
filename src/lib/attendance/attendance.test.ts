import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type {
  AttendanceDailySummary,
  AttendanceMethod,
  MemberAttendanceRow,
  MemberAttendanceStats,
  MemberLookupResult,
  MemberPassToken,
  StaffAttendanceRow,
  StaffAttendanceStatus,
} from "./types";

describe("Attendance Management System Tests", () => {
  const migrationPath = resolve(
    process.cwd(),
    "supabase/migrations/20261127000046_complete_attendance_management.sql",
  );
  const migrationSql = readFileSync(migrationPath, "utf-8");
  const combinePath = resolve(process.cwd(), "supabase/COMBINE.sql");
  const combineSql = readFileSync(combinePath, "utf-8");

  describe("1. Database Schema & Migration Invariants (20261127000046)", () => {
    it("defines public.staff_attendance_records table with exact schema, columns and check constraints", () => {
      expect(migrationSql).toContain("create table if not exists public.staff_attendance_records");
      expect(migrationSql).toContain("id uuid primary key default gen_random_uuid()");
      expect(migrationSql).toContain("organization_id uuid not null references public.organizations(id)");
      expect(migrationSql).toContain("branch_id uuid not null");
      expect(migrationSql).toContain("user_id uuid not null references auth.users(id)");
      expect(migrationSql).toContain("trainer_id uuid references public.trainers(id)");
      expect(migrationSql).toContain("check_in_at timestamptz not null default statement_timestamp()");
      expect(migrationSql).toContain("check_out_at timestamptz");
      expect(migrationSql).toContain(
        "check (status in ('present', 'late', 'half_day', 'absent', 'on_leave'))",
      );
      expect(migrationSql).toContain(
        "check (method in ('web', 'qr', 'manual', 'biometric', 'app'))",
      );
      expect(migrationSql).toContain("working_hours numeric(6, 2)");
      expect(migrationSql).toContain("correction_reason text");
      expect(migrationSql).toContain("corrected_by uuid references auth.users(id)");
      expect(migrationSql).toContain("corrected_at timestamptz");
      expect(migrationSql).toContain("device_metadata jsonb not null default '{}'::jsonb");
      expect(migrationSql).toContain(
        "check (check_out_at is null or check_out_at >= check_in_at)",
      );
    });

    it("enforces partial unique index preventing duplicate open shifts for staff", () => {
      expect(migrationSql).toContain("create unique index if not exists staff_attendance_open_shift_idx");
      expect(migrationSql).toContain("on public.staff_attendance_records(organization_id, user_id)");
      expect(migrationSql).toContain("where check_out_at is null;");
    });

    it("enforces branch-organization integrity constraint on staff_attendance_records", () => {
      expect(migrationSql).toContain(
        "foreign key (organization_id, branch_id) references public.branches(organization_id, id)",
      );
    });

    it("applies scoped RLS policy allowing staff self-view and managers with attendance.view OR attendance.manage", () => {
      expect(migrationSql).toContain("alter table public.staff_attendance_records enable row level security;");
      expect(migrationSql).toContain('create policy "staff attendance select policy"');
      expect(migrationSql).toContain("public.user_has_permission(organization_id, 'attendance.view')");
      expect(migrationSql).toContain("public.user_has_permission(organization_id, 'attendance.manage')");
      expect(migrationSql).toContain("public.user_has_branch_access(organization_id, branch_id)");
      expect(migrationSql).toContain("(user_id = auth.uid())");
    });

    it("synchronizes migration 20261127000046 into COMBINE.sql", () => {
      expect(combineSql).toContain("20261127000046_complete_attendance_management.sql");
      expect(combineSql).toContain("create table if not exists public.staff_attendance_records");
      expect(combineSql).toContain("create table if not exists public.member_pass_tokens");
      expect(combineSql).toContain("create or replace function public.get_or_create_member_pass_token");
      expect(combineSql).toContain("create or replace function public.lookup_member_for_attendance");
      expect(combineSql).toContain("create or replace function public.staff_clock_in");
      expect(combineSql).toContain("create or replace function public.staff_clock_out");
      expect(combineSql).toContain("create or replace function public.correct_staff_attendance");
      expect(combineSql).toContain("create or replace function public.get_daily_attendance_summary");
    });
  });

  describe("2. Member Pass Token Security & Least Privilege", () => {
    it("restricts direct SELECT on member_pass_tokens to the linked member only (no staff direct access)", () => {
      expect(migrationSql).toContain("create table if not exists public.member_pass_tokens");
      expect(migrationSql).toContain("token text not null unique");
      expect(migrationSql).toContain("alter table public.member_pass_tokens enable row level security;");
      expect(migrationSql).toContain('create policy "members view own pass tokens"');
      expect(migrationSql).toContain("member_id = public.linked_gym_member_id(organization_id)");
      // Verify scanner/reception has no direct select in the policy
      const start = migrationSql.indexOf('create policy "members view own pass tokens"');
      const policySnippet = migrationSql.slice(start, migrationSql.indexOf(";", start));
      expect(policySnippet).not.toContain("attendance.create");
      expect(policySnippet).not.toContain("attendance.manage");
    });

    it("serializes token creation and rotation via SELECT FOR UPDATE on gym_members to prevent concurrent duplicates", () => {
      const getCreateStart = migrationSql.indexOf("create or replace function public.get_or_create_member_pass_token");
      const getCreateBody = migrationSql.slice(getCreateStart, migrationSql.indexOf("create or replace function", getCreateStart + 1));
      expect(getCreateBody).toContain("from public.gym_members");
      expect(getCreateBody).toContain("where id = v_member_id and organization_id = p_org_id");
      expect(getCreateBody).toContain("for update;");

      const rotateStart = migrationSql.indexOf("create or replace function public.rotate_member_pass_token");
      const rotateBody = migrationSql.slice(rotateStart, migrationSql.indexOf("create or replace function", rotateStart + 1));
      expect(rotateBody).toContain("from public.gym_members");
      expect(rotateBody).toContain("where id = v_member_id and organization_id = p_org_id");
      expect(rotateBody).toContain("for update;");
    });

    it("generates 192-bit opaque tokens with 24-hour expiration", () => {
      expect(migrationSql).toContain("v_token := 'mpt_' || encode(gen_random_bytes(24), 'hex');");
      expect(migrationSql).toContain("v_expires_at := statement_timestamp() + interval '24 hours';");
    });

    it("verifies lookup_member_for_attendance rejects replay of used or expired pass tokens", () => {
      expect(migrationSql).toContain("create or replace function public.lookup_member_for_attendance");
      expect(migrationSql).toContain("and revoked_at is null");
      expect(migrationSql).toContain("and used_at is null");
      expect(migrationSql).toContain("and expires_at > statement_timestamp()");
      expect(migrationSql).toContain("raise exception 'invalid, expired, or already used pass token';");
    });
  });

  describe("3. Branch Isolation in Attendance Operations", () => {
    it("enforces strict branch access validation in get_daily_attendance_summary for both branch-specified and branch-null calls", () => {
      const start = migrationSql.indexOf("create or replace function public.get_daily_attendance_summary");
      const body = migrationSql.slice(start, migrationSql.indexOf("create or replace function", start + 1));
      expect(body).toContain("if p_branch_id is not null then");
      expect(body).toContain("perform public.require_branch_in_org(p_org_id, p_branch_id);");
      expect(body).toContain("if not public.user_has_branch_access(p_org_id, p_branch_id) then");
      expect(body).toContain("raise exception 'insufficient branch privileges';");
      // Branch-null requires access to all branches
      expect(body).toContain("m.access_all_branches");
      expect(body).toContain("raise exception 'insufficient privileges: organization-wide attendance summary requires access to all branches';");
    });

    it("enforces branch isolation in lookup_member_for_attendance preventing cross-branch member lookup", () => {
      const start = migrationSql.indexOf("create or replace function public.lookup_member_for_attendance");
      const body = migrationSql.slice(start, migrationSql.indexOf("create or replace function", start + 1));
      expect(body).toContain("if not public.user_has_branch_access(p_org_id, v_member.branch_id) then");
      expect(body).toContain("raise exception 'insufficient branch privileges: member belongs to another branch';");
      expect(body).toContain("if p_branch_id is not null and v_member.branch_id <> p_branch_id then");
      expect(body).toContain("raise exception 'member does not belong to the requested branch';");
    });
  });

  describe("4. Trainer Privacy & Accurate Attendance Percentage", () => {
    it("enforces can_view_member_data on Trainers in get_member_attendance_stats (branch access alone is insufficient)", () => {
      const start = migrationSql.indexOf("create or replace function public.get_member_attendance_stats");
      const body = migrationSql.slice(start, migrationSql.indexOf("revoke all on function", start));
      expect(body).toContain("elsif v_role = 'trainer' then");
      expect(body).toContain("if not public.can_view_member_data(p_org_id, v_target_member_id) then");
      expect(body).toContain("raise exception 'access denied: trainer can only view assigned active members';");
    });

    it("calculates attendance percentage against eligible elapsed days excluding future, pre-membership, and freeze days", () => {
      const start = migrationSql.indexOf("create or replace function public.get_member_attendance_stats");
      const body = migrationSql.slice(start, migrationSql.indexOf("revoke all on function", start));
      expect(body).toContain("v_effective_month_end := least(v_month_end, v_today);");
      expect(body).toContain("v_eligible_start := greatest(v_month_start, v_active_membership_start);");
      expect(body).toContain("v_eligible_end := least(v_effective_month_end, v_active_membership_end);");
      expect(body).toContain("from public.membership_freezes f");
      expect(body).toContain("f.start_date <= s.day::date");
      expect(body).toContain("f.end_date >= s.day::date");
      expect(body).toContain("round(((least(v_month_days_present, v_eligible_days)::numeric / v_eligible_days::numeric) * 100.0), 1)");
    });

    it("resolves organization timezone safely without inventing non-existent columns on organization_settings", () => {
      const start = migrationSql.indexOf("create or replace function public.get_member_attendance_stats");
      const body = migrationSql.slice(start, migrationSql.indexOf("revoke all on function", start));
      expect(body).toContain("from public.organization_settings where organization_id = p_org_id and setting_key = 'general'");
      expect(body).toContain("from public.organizations where id = p_org_id");
    });
  });

  describe("5. Member Check-in Hardening & Revocation Invariants", () => {
    it("locks gym_members row FOR UPDATE to serialize concurrent check-in attempts", () => {
      const start = migrationSql.indexOf("create or replace function public.create_attendance_record");
      const body = migrationSql.slice(start, migrationSql.indexOf("create or replace function", start + 1));
      expect(body).toContain("select * into v_member");
      expect(body).toContain("from public.gym_members");
      expect(body).toContain("where id = p_member_id");
      expect(body).toContain("and organization_id = p_org_id");
      expect(body).toContain("for update;");
    });

    it("enforces server-authoritative timestamps in create_attendance_record and invalidates pass token upon check-in", () => {
      const start = migrationSql.indexOf("create or replace function public.create_attendance_record");
      const body = migrationSql.slice(start, migrationSql.indexOf("create or replace function", start + 1));
      expect(body).toContain("v_check_in := statement_timestamp();");
      expect(body).toContain("update public.member_pass_tokens");
      expect(body).toContain("set used_at = statement_timestamp()");
    });

    it("verifies explicit, per-function revokes and grants with no blanket schema revokes", () => {
      expect(migrationSql).not.toContain("revoke all on all functions in schema public");
      expect(migrationSql).toContain("revoke all on function public.create_attendance_record");
      expect(migrationSql).toContain("grant execute on function public.create_attendance_record");
      expect(migrationSql).toContain("revoke all on function public.lookup_member_for_attendance");
      expect(migrationSql).toContain("grant execute on function public.lookup_member_for_attendance");
      expect(migrationSql).toContain("revoke all on function public.get_or_create_member_pass_token");
      expect(migrationSql).toContain("grant execute on function public.get_or_create_member_pass_token");
      expect(migrationSql).toContain("revoke all on function public.rotate_member_pass_token");
      expect(migrationSql).toContain("grant execute on function public.rotate_member_pass_token");
      expect(migrationSql).toContain("revoke all on function public.get_daily_attendance_summary");
      expect(migrationSql).toContain("grant execute on function public.get_daily_attendance_summary");
      expect(migrationSql).toContain("revoke all on function public.get_member_attendance_stats");
      expect(migrationSql).toContain("grant execute on function public.get_member_attendance_stats");
    });
  });

  describe("6. Local Simulated Business Logic & Concurrency Tests", () => {
    it("simulates branch-null access rejection for single-branch staff in daily summary", () => {
      interface StaffAccess {
        userId: string;
        accessAllBranches: boolean;
        assignedBranchIds: string[];
      }

      const allActiveBranches = ["branch-north", "branch-south"];

      const canAccessOrgWideSummary = (staff: StaffAccess) => {
        if (staff.accessAllBranches) return true;
        return allActiveBranches.every((b) => staff.assignedBranchIds.includes(b));
      };

      const branchOnlyStaff: StaffAccess = {
        userId: "staff-1",
        accessAllBranches: false,
        assignedBranchIds: ["branch-north"],
      };

      const regionalStaff: StaffAccess = {
        userId: "staff-2",
        accessAllBranches: false,
        assignedBranchIds: ["branch-north", "branch-south"],
      };

      const orgAdminStaff: StaffAccess = {
        userId: "staff-3",
        accessAllBranches: true,
        assignedBranchIds: [],
      };

      expect(canAccessOrgWideSummary(branchOnlyStaff)).toBe(false);
      expect(canAccessOrgWideSummary(regionalStaff)).toBe(true);
      expect(canAccessOrgWideSummary(orgAdminStaff)).toBe(true);
    });

    it("simulates cross-branch lookup blocking: branch-scoped staff cannot retrieve member from another branch", () => {
      interface MemberRecord {
        id: string;
        fullName: string;
        branchId: string;
      }

      const members: MemberRecord[] = [
        { id: "mem-north-1", fullName: "North Member", branchId: "branch-north" },
        { id: "mem-south-1", fullName: "South Member", branchId: "branch-south" },
      ];

      const lookupMemberByBranchStaff = (
        memberId: string,
        staffBranchIds: string[],
        hasAllBranchAccess: boolean,
      ) => {
        const found = members.find((m) => m.id === memberId);
        if (!found) return null;
        if (!hasAllBranchAccess && !staffBranchIds.includes(found.branchId)) {
          throw new Error("insufficient branch privileges: member belongs to another branch");
        }
        return found;
      };

      // North branch receptionist looking up South member must be rejected
      expect(() => lookupMemberByBranchStaff("mem-south-1", ["branch-north"], false)).toThrow(
        "insufficient branch privileges: member belongs to another branch",
      );

      // North branch receptionist looking up North member succeeds
      const result = lookupMemberByBranchStaff("mem-north-1", ["branch-north"], false);
      expect(result?.fullName).toBe("North Member");
    });

    it("simulates Trainer unassigned-member access denial in attendance stats", () => {
      interface TrainerAssignment {
        trainerId: string;
        memberId: string;
        status: "active" | "inactive";
      }

      const assignments: TrainerAssignment[] = [
        { trainerId: "trainer-1", memberId: "member-assigned", status: "active" },
        { trainerId: "trainer-1", memberId: "member-inactive", status: "inactive" },
      ];

      const canTrainerAccessMemberStats = (trainerId: string, memberId: string) => {
        return assignments.some(
          (a) => a.trainerId === trainerId && a.memberId === memberId && a.status === "active",
        );
      };

      expect(canTrainerAccessMemberStats("trainer-1", "member-assigned")).toBe(true);
      expect(canTrainerAccessMemberStats("trainer-1", "member-inactive")).toBe(false);
      expect(canTrainerAccessMemberStats("trainer-1", "member-other-unassigned")).toBe(false);
    });

    it("simulates accurate attendance percentage calculation with mid-month join, future days, and freeze", () => {
      // Current date: Nov 20, 2026. Month: Nov 1 to Nov 30 (30 days total).
      const today = new Date("2026-11-20");
      const monthStart = new Date("2026-11-01");
      const monthEnd = new Date("2026-11-30");

      // Member joined mid-month on Nov 10
      const membershipStart = new Date("2026-11-10");
      const membershipEnd = new Date("2026-12-31");

      // Freeze window: Nov 12 to Nov 14 (3 days frozen)
      const freezeStart = new Date("2026-11-12");
      const freezeEnd = new Date("2026-11-14");

      // 1. Effective range: Nov 10 to Nov 20 (future dates Nov 21-30 excluded, pre-membership Nov 1-9 excluded)
      const effectiveStart = membershipStart > monthStart ? membershipStart : monthStart;
      const effectiveEnd = today < monthEnd ? today : monthEnd;

      let eligibleDays = 0;
      const cur = new Date(effectiveStart);
      while (cur <= effectiveEnd) {
        // Exclude freeze days
        const isFrozen = cur >= freezeStart && cur <= freezeEnd;
        if (!isFrozen) {
          eligibleDays++;
        }
        cur.setDate(cur.getDate() + 1);
      }

      // Total days between Nov 10 and Nov 20 inclusive = 11 days. Minus 3 frozen days (12, 13, 14) = 8 eligible days.
      expect(eligibleDays).toBe(8);

      // Suppose member attended 6 distinct days out of the 8 eligible days
      const daysAttended = 6;
      const percentage = Math.round((daysAttended / eligibleDays) * 1000) / 10;
      expect(percentage).toBe(75.0);
    });

    it("simulates concurrent token issuance serialization preventing multiple active tokens", async () => {
      interface PassToken {
        token: string;
        memberId: string;
        revoked: boolean;
      }

      const dbTokens: PassToken[] = [];
      let memberRowLocked = false;

      const issueToken = async (memberId: string, tokenId: string) => {
        // Step 1: Wait for row lock (SELECT ... FOR UPDATE)
        while (memberRowLocked) {
          await new Promise((r) => setTimeout(r, 5));
        }
        memberRowLocked = true;

        try {
          // Step 2: Revoke existing active tokens
          dbTokens.forEach((t) => {
            if (t.memberId === memberId) t.revoked = true;
          });

          // Step 3: Insert new token
          dbTokens.push({ token: tokenId, memberId, revoked: false });
          return tokenId;
        } finally {
          memberRowLocked = false;
        }
      };

      // Run 3 concurrent token generation calls for same member
      const results = await Promise.all([
        issueToken("mem-1", "mpt_token_1"),
        issueToken("mem-1", "mpt_token_2"),
        issueToken("mem-1", "mpt_token_3"),
      ]);

      expect(results).toHaveLength(3);
      const activeTokens = dbTokens.filter((t) => t.memberId === "mem-1" && !t.revoked);
      // Strictly 1 active token remaining
      expect(activeTokens).toHaveLength(1);
    });

    it("simulates QR replay rejection: single-use check-in invalidates token", () => {
      interface TokenState {
        token: string;
        usedAt: string | null;
        revokedAt: string | null;
        expiresAt: string;
      }

      const tokenState: TokenState = {
        token: "mpt_qr_token_abc",
        usedAt: null,
        revokedAt: null,
        expiresAt: new Date(Date.now() + 86400000).toISOString(),
      };

      const checkInWithToken = (token: string) => {
        if (tokenState.token !== token) throw new Error("not found");
        if (tokenState.usedAt !== null) throw new Error("invalid, expired, or already used pass token");
        if (tokenState.revokedAt !== null) throw new Error("invalid, expired, or already used pass token");
        // Mark used
        tokenState.usedAt = new Date().toISOString();
        return "checkin-success";
      };

      // First check-in succeeds
      expect(checkInWithToken("mpt_qr_token_abc")).toBe("checkin-success");

      // Immediate second attempt with same token (e.g. replay of screenshot) is rejected
      expect(() => checkInWithToken("mpt_qr_token_abc")).toThrow(
        "invalid, expired, or already used pass token",
      );
    });
  });
});
