/**
 * Gym members (customers) client service (Phase 3.1).
 *
 * Distinct from organization staff (`src/lib/org/members.ts`). Mutations go
 * through SECURITY DEFINER RPCs (`create_gym_member`, `update_gym_member`,
 * `set_gym_member_status`). organization_id is never the only gate: the RPCs
 * re-check membership, permission and branch access from auth.uid(). RLS
 * remains the boundary.
 */

import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { friendlyMessage } from "@/lib/errors";
import type { GymMemberGender, GymMemberStatus } from "@/lib/supabase/types";
import type { OrgResult } from "@/lib/org/members";

function clientOrNull() {
  return getSupabaseBrowserClient();
}

type AnyTable = "gym_members";

export interface GymMemberRow {
  id: string;
  organizationId: string;
  branchId: string;
  branchName: string;
  branchCode: string;
  code: string;
  firstName: string;
  lastName: string;
  fullName: string;
  email: string | null;
  phone: string;
  gender: GymMemberGender | null;
  dateOfBirth: string | null;
  photoUrl: string | null;
  emergencyContactName: string | null;
  emergencyContactPhone: string | null;
  notes: string | null;
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  country: string | null;
  assignedTrainerId: string | null;
  assignedTrainerName: string | null;
  userId: string | null;
  status: GymMemberStatus;
  joinedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface GymMemberListResult {
  rows: GymMemberRow[];
  total: number;
}

export interface GymMemberListFilters {
  organizationId: string;
  search?: string;
  status?: GymMemberStatus | "all";
  branchId?: string | "all";
  trainerId?: string | "all" | "unassigned";
  page?: number;
  pageSize?: number;
}

type GymMemberQueryRow = {
  id: string;
  organization_id: string;
  branch_id: string;
  code: string;
  first_name: string;
  last_name: string;
  full_name: string | null;
  email: string | null;
  phone: string;
  gender: GymMemberGender | null;
  date_of_birth: string | null;
  photo_url: string | null;
  emergency_contact_name: string | null;
  emergency_contact_phone: string | null;
  notes: string | null;
  address_line1: string | null;
  address_line2: string | null;
  city: string | null;
  state: string | null;
  postal_code: string | null;
  country: string | null;
  assigned_trainer_id: string | null;
  user_id: string | null;
  status: GymMemberStatus;
  joined_at: string;
  created_at: string;
  updated_at: string;
  branches: { id: string; name: string; code: string } | { id: string; name: string; code: string }[] | null;
  trainers:
    | { id: string; full_name: string | null; first_name: string; last_name: string }
    | { id: string; full_name: string | null; first_name: string; last_name: string }[]
    | null;
};

function mapRow(row: GymMemberQueryRow): GymMemberRow {
  const branch = Array.isArray(row.branches) ? row.branches[0] : row.branches;
  const trainer = Array.isArray(row.trainers) ? row.trainers[0] : row.trainers;
  const fullName =
    row.full_name?.trim() ||
    [row.first_name, row.last_name].filter(Boolean).join(" ").trim() ||
    row.code;
  const trainerName =
    trainer?.full_name?.trim() ||
    [trainer?.first_name, trainer?.last_name].filter(Boolean).join(" ").trim() ||
    null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    branchId: row.branch_id,
    branchName: branch?.name ?? "Unknown branch",
    branchCode: branch?.code ?? "",
    code: row.code,
    firstName: row.first_name,
    lastName: row.last_name,
    fullName,
    email: row.email,
    phone: row.phone,
    gender: row.gender,
    dateOfBirth: row.date_of_birth,
    photoUrl: row.photo_url,
    emergencyContactName: row.emergency_contact_name,
    emergencyContactPhone: row.emergency_contact_phone,
    notes: row.notes,
    addressLine1: row.address_line1,
    addressLine2: row.address_line2,
    city: row.city,
    state: row.state,
    postalCode: row.postal_code,
    country: row.country,
    assignedTrainerId: row.assigned_trainer_id,
    assignedTrainerName: trainerName,
    userId: row.user_id ?? null,
    status: row.status,
    joinedAt: row.joined_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const SELECT_COLUMNS =
  "id, organization_id, branch_id, code, first_name, last_name, full_name, email, phone, gender, date_of_birth, photo_url, emergency_contact_name, emergency_contact_phone, notes, address_line1, address_line2, city, state, postal_code, country, assigned_trainer_id, user_id, status, joined_at, created_at, updated_at, branches!gym_members_branch_id_fkey(id, name, code), trainers!gym_members_assigned_trainer_fkey(id, full_name, first_name, last_name)";

export async function fetchGymMembers(
  filters: GymMemberListFilters,
): Promise<OrgResult<GymMemberListResult>> {
  const supabase = clientOrNull();
  if (!supabase) return { data: null, error: { message: "Supabase is not configured." } };

  const page = Math.max(1, filters.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, filters.pageSize ?? 20));
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;

  let query = supabase
    .from("gym_members")
    .select(SELECT_COLUMNS, { count: "exact" })
    .eq("organization_id", filters.organizationId)
    .order("created_at", { ascending: false })
    .range(from, to);

  if (filters.status && filters.status !== "all") {
    query = query.eq("status", filters.status);
  }
  if (filters.branchId && filters.branchId !== "all") {
    query = query.eq("branch_id", filters.branchId);
  }
  if (filters.trainerId && filters.trainerId !== "all") {
    query =
      filters.trainerId === "unassigned"
        ? query.is("assigned_trainer_id", null)
        : query.eq("assigned_trainer_id", filters.trainerId);
  }
  const search = filters.search?.trim();
  if (search) {
    const escaped = search.replace(/[%_,]/g, " ");
    query = query.or(
      `full_name.ilike.%${escaped}%,code.ilike.%${escaped}%,phone.ilike.%${escaped}%,email.ilike.%${escaped}%`,
    );
  }

  const { data, error, count } = await query;
  if (error) return { data: null, error: { message: friendlyMessage(error) } };
  return {
    data: {
      rows: ((data ?? []) as unknown as GymMemberQueryRow[]).map(mapRow),
      total: count ?? 0,
    },
    error: null,
  };
}

export async function fetchGymMember(
  organizationId: string,
  memberId: string,
): Promise<OrgResult<GymMemberRow>> {
  const supabase = clientOrNull();
  if (!supabase) return { data: null, error: { message: "Supabase is not configured." } };

  const { data, error } = await supabase
    .from("gym_members")
    .select(SELECT_COLUMNS)
    .eq("organization_id", organizationId)
    .eq("id", memberId)
    .maybeSingle();
  if (error) return { data: null, error: { message: friendlyMessage(error) } };
  if (!data) return { data: null, error: { message: "That item could not be found." } };
  return { data: mapRow(data as unknown as GymMemberQueryRow), error: null };
}

export interface GymMemberWriteInput {
  organizationId: string;
  branchId: string;
  firstName: string;
  lastName: string;
  phone: string;
  email?: string | null;
  gender?: string | null;
  dateOfBirth?: string | null;
  photoUrl?: string | null;
  emergencyContactName?: string | null;
  emergencyContactPhone?: string | null;
  notes?: string | null;
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  state?: string | null;
  postalCode?: string | null;
  country?: string | null;
  joinedAt?: string | null;
}

function rpcPayload(input: GymMemberWriteInput) {
  return {
    p_branch_id: input.branchId,
    p_first_name: input.firstName,
    p_last_name: input.lastName,
    p_phone: input.phone,
    p_email: input.email || null,
    p_gender: input.gender || null,
    p_date_of_birth: input.dateOfBirth || null,
    p_photo_url: input.photoUrl || null,
    p_emergency_contact_name: input.emergencyContactName || null,
    p_emergency_contact_phone: input.emergencyContactPhone || null,
    p_notes: input.notes || null,
    p_address_line1: input.addressLine1 || null,
    p_address_line2: input.addressLine2 || null,
    p_city: input.city || null,
    p_state: input.state || null,
    p_postal_code: input.postalCode || null,
    p_country: input.country || null,
    p_joined_at: input.joinedAt || null,
  };
}

export async function createGymMember(
  input: GymMemberWriteInput,
): Promise<OrgResult<{ id: string }>> {
  const supabase = clientOrNull();
  if (!supabase) return { data: null, error: { message: "Supabase is not configured." } };

  const { data, error } = await supabase.rpc("create_gym_member", {
    p_org_id: input.organizationId,
    ...rpcPayload(input),
  });
  if (error) return { data: null, error: { message: friendlyMessage(error) } };
  return { data: { id: data as unknown as string }, error: null };
}

export async function updateGymMember(
  memberId: string,
  input: GymMemberWriteInput,
): Promise<OrgResult> {
  const supabase = clientOrNull();
  if (!supabase) return { data: null, error: { message: "Supabase is not configured." } };

  const { error } = await supabase.rpc("update_gym_member", {
    p_member_id: memberId,
    ...rpcPayload(input),
  });
  if (error) return { data: null, error: { message: friendlyMessage(error) } };
  return { data: undefined, error: null };
}

export async function setGymMemberStatus(
  memberId: string,
  status: GymMemberStatus,
): Promise<OrgResult> {
  const supabase = clientOrNull();
  if (!supabase) return { data: null, error: { message: "Supabase is not configured." } };

  const { error } = await supabase.rpc("set_gym_member_status", {
    p_member_id: memberId,
    p_status: status,
  });
  if (error) return { data: null, error: { message: friendlyMessage(error) } };
  return { data: undefined, error: null };
}

export interface MemberAttendanceRow {
  id: string;
  checkInAt: string;
  checkOutAt: string | null;
  method: string;
  branchName: string;
}

export interface MemberTrainerAssignmentRow {
  id: string;
  trainerName: string;
  assignedAt: string;
  status: string;
  notes: string | null;
}

export interface MemberWorkoutPlanRow {
  id: string;
  name: string;
  goal: string | null;
  startDate: string | null;
  endDate: string | null;
  trainerName: string | null;
  isActive: boolean;
}

export interface MemberDietPlanRow {
  id: string;
  name: string;
  startDate: string | null;
  endDate: string | null;
  trainerName: string | null;
  isActive: boolean;
}

export interface MemberMeasurementRow {
  id: string;
  measuredAt: string;
  weightKg: number | null;
  heightCm?: number | null;
  bodyFatPercent: number | null;
  chestCm?: number | null;
  waistCm: number | null;
  hipsCm?: number | null;
  armsCm?: number | null;
  thighsCm?: number | null;
  notes?: string | null;
}

export interface MemberProgressRow {
  id: string;
  entryDate: string;
  weightKg: number | null;
  photoUrl?: string | null;
  notes: string | null;
}

export interface MemberPtSessionRow {
  id: string;
  trainerName: string;
  scheduledAt: string;
  durationMinutes: number;
  status: string;
}

export interface MemberClassBookingRow {
  id: string;
  className: string;
  startsAt: string | null;
  status: string;
}

export interface MemberAuditRow {
  id: string;
  action: string;
  createdAt: string;
}

export interface TrainerAssignedMemberRow {
  id: string;
  memberId: string;
  memberName: string;
  memberCode?: string | null;
  memberStatus?: string | null;
  photoUrl?: string | null;
  assignedAt: string;
  status: string;
}

export interface TrainerSessionRow {
  id: string;
  memberId?: string;
  memberName?: string;
  memberCode?: string;
  className?: string;
  scheduledAt: string;
  durationMinutes?: number;
  status: string;
  href: string;
}

export interface TrainerRecentMeasurementRow {
  id: string;
  memberId: string;
  memberName: string;
  measuredAt: string;
  weightKg: number | null;
  bodyFatPercent: number | null;
  waistCm: number | null;
}

export interface TrainerOption {
  id: string;
  name: string;
}

function embedRecord(value: unknown): Record<string, unknown> | null {
  if (!value) return null;
  return (Array.isArray(value) ? value[0] : value) as Record<string, unknown> | null;
}

function embedLabel(value: unknown): string {
  const record = embedRecord(value);
  if (!record) return "—";
  if (record.full_name) return String(record.full_name);
  const joined = [record.first_name, record.last_name].filter(Boolean).join(" ").trim();
  if (joined) return joined;
  if (record.name && record.code) return `${String(record.name)} (${String(record.code)})`;
  return String(record.name ?? "—");
}

export async function fetchMemberAttendance(
  organizationId: string,
  memberId: string,
  limit = 8,
): Promise<OrgResult<MemberAttendanceRow[]>> {
  const supabase = clientOrNull();
  if (!supabase) return { data: null, error: { message: "Supabase is not configured." } };
  const { data, error } = await supabase
    .from("attendance_records" as AnyTable)
    .select("id, check_in_at, check_out_at, method, branches(name, code)")
    .eq("organization_id", organizationId)
    .eq("member_id" as "id", memberId)
    .order("check_in_at" as "created_at", { ascending: false })
    .limit(limit);
  if (error) return { data: null, error: { message: friendlyMessage(error) } };
  return {
    data: ((data ?? []) as unknown as Record<string, unknown>[]).map((row) => ({
      id: String(row.id),
      checkInAt: String(row.check_in_at ?? ""),
      checkOutAt: row.check_out_at ? String(row.check_out_at) : null,
      method: String(row.method || "manual"),
      branchName: embedLabel(row.branches),
    })),
    error: null,
  };
}

export async function fetchMemberTrainerAssignments(
  organizationId: string,
  memberId: string,
): Promise<OrgResult<MemberTrainerAssignmentRow[]>> {
  const supabase = clientOrNull();
  if (!supabase) return { data: null, error: { message: "Supabase is not configured." } };
  const { data, error } = await supabase
    .from("trainer_assignments" as AnyTable)
    .select("id, assigned_at, status, notes, trainers(full_name, first_name, last_name)")
    .eq("organization_id", organizationId)
    .eq("member_id" as "id", memberId)
    .order("assigned_at" as "created_at", { ascending: false })
    .limit(12);
  if (error) return { data: null, error: { message: friendlyMessage(error) } };
  return {
    data: ((data ?? []) as unknown as Record<string, unknown>[]).map((row) => ({
      id: String(row.id),
      trainerName: embedLabel(row.trainers),
      assignedAt: String(row.assigned_at ?? ""),
      status: String(row.status || "active"),
      notes: row.notes ? String(row.notes) : null,
    })),
    error: null,
  };
}

export async function fetchMemberClassBookings(
  organizationId: string,
  memberId: string,
): Promise<OrgResult<MemberClassBookingRow[]>> {
  const supabase = clientOrNull();
  if (!supabase) return { data: null, error: { message: "Supabase is not configured." } };
  const { data, error } = await supabase
    .from("class_bookings" as AnyTable)
    .select(
      "id, status, class_sessions(starts_at, class_templates(name))",
    )
    .eq("organization_id", organizationId)
    .eq("member_id" as "id", memberId)
    .order("created_at" as "created_at", { ascending: false })
    .limit(12);
  if (error) return { data: null, error: { message: friendlyMessage(error) } };
  return {
    data: ((data ?? []) as unknown as Record<string, unknown>[]).map((row) => {
      const session = embedRecord(row.class_sessions);
      const template = embedRecord(session?.class_templates);
      return {
        id: String(row.id),
        className: template?.name ? String(template.name) : "Class",
        startsAt: session?.starts_at ? String(session.starts_at) : null,
        status: String(row.status || "booked"),
      };
    }),
    error: null,
  };
}

export async function fetchTrainerAssignedMembers(
  organizationId: string,
  trainerId: string,
): Promise<OrgResult<TrainerAssignedMemberRow[]>> {
  const supabase = clientOrNull();
  if (!supabase) return { data: null, error: { message: "Supabase is not configured." } };
  const { data, error } = await supabase
    .from("trainer_assignments" as AnyTable)
    .select("id, member_id, assigned_at, status, gym_members(id, full_name, first_name, last_name, code, status, photo_url)")
    .eq("organization_id", organizationId)
    .eq("trainer_id" as "id", trainerId)
    .order("assigned_at" as "created_at", { ascending: false })
    .limit(20);
  if (error) return { data: null, error: { message: friendlyMessage(error) } };
  return {
    data: ((data ?? []) as unknown as Record<string, unknown>[]).map((row) => {
      const member = embedRecord(row.gym_members);
      return {
        id: String(row.id),
        memberId: String(row.member_id ?? ""),
        memberName: embedLabel(row.gym_members),
        memberCode: member?.code ? String(member.code) : null,
        memberStatus: member?.status ? String(member.status) : null,
        photoUrl: member?.photo_url ? String(member.photo_url) : null,
        assignedAt: String(row.assigned_at ?? ""),
        status: String(row.status || "active"),
      };
    }),
    error: null,
  };
}

export async function fetchTrainerPtSessions(
  organizationId: string,
  trainerId: string,
): Promise<OrgResult<TrainerSessionRow[]>> {
  const supabase = clientOrNull();
  if (!supabase) return { data: null, error: { message: "Supabase is not configured." } };
  const { data, error } = await supabase
    .from("pt_sessions" as AnyTable)
    .select("id, scheduled_at, duration_minutes, status, gym_members(id, full_name, first_name, last_name, code)")
    .eq("organization_id", organizationId)
    .eq("trainer_id" as "id", trainerId)
    .order("scheduled_at" as "created_at", { ascending: false })
    .limit(30);
  if (error) return { data: null, error: { message: friendlyMessage(error) } };
  return {
    data: ((data ?? []) as unknown as Record<string, unknown>[]).map((row) => {
      const member = embedRecord(row.gym_members);
      return {
        id: String(row.id),
        memberId: member?.id ? String(member.id) : undefined,
        memberName: embedLabel(row.gym_members),
        memberCode: member?.code ? String(member.code) : undefined,
        scheduledAt: String(row.scheduled_at ?? ""),
        durationMinutes: row.duration_minutes == null ? 60 : Number(row.duration_minutes),
        status: String(row.status || "scheduled"),
        href: `/trainers/pt-sessions/${String(row.id)}`,
      };
    }),
    error: null,
  };
}

export async function fetchTrainerRecentMeasurements(
  organizationId: string,
  memberIds: string[],
  limit = 5,
): Promise<OrgResult<TrainerRecentMeasurementRow[]>> {
  const supabase = clientOrNull();
  if (!supabase) return { data: null, error: { message: "Supabase is not configured." } };
  if (memberIds.length === 0) return { data: [], error: null };

  const { data, error } = await supabase
    .from("body_measurements" as AnyTable)
    .select(
      "id, member_id, measured_at, weight_kg, body_fat_percent, waist_cm, gym_members(full_name, first_name, last_name, code)",
    )
    .eq("organization_id", organizationId)
    .in("member_id" as "id", memberIds)
    .order("measured_at" as "created_at", { ascending: false })
    .limit(limit);

  if (error) return { data: null, error: { message: friendlyMessage(error) } };
  return {
    data: ((data ?? []) as unknown as Record<string, unknown>[]).map((row) => ({
      id: String(row.id),
      memberId: String(row.member_id ?? ""),
      memberName: embedLabel(row.gym_members),
      measuredAt: String(row.measured_at ?? ""),
      weightKg: row.weight_kg == null ? null : Number(row.weight_kg),
      bodyFatPercent: row.body_fat_percent == null ? null : Number(row.body_fat_percent),
      waistCm: row.waist_cm == null ? null : Number(row.waist_cm),
    })),
    error: null,
  };
}

export async function fetchTrainerClassSessions(
  organizationId: string,
  trainerId: string,
): Promise<OrgResult<TrainerSessionRow[]>> {
  const supabase = clientOrNull();
  if (!supabase) return { data: null, error: { message: "Supabase is not configured." } };
  const { data, error } = await supabase
    .from("class_sessions" as AnyTable)
    .select("id, starts_at, status, class_templates(name)")
    .eq("organization_id", organizationId)
    .eq("trainer_id" as "id", trainerId)
    .order("starts_at" as "created_at", { ascending: false })
    .limit(8);
  if (error) return { data: null, error: { message: friendlyMessage(error) } };
  return {
    data: ((data ?? []) as unknown as Record<string, unknown>[]).map((row) => ({
      id: String(row.id),
      className: embedLabel(row.class_templates),
      scheduledAt: String(row.starts_at ?? ""),
      status: String(row.status || "scheduled"),
      href: `/classes/schedule/${String(row.id)}`,
    })),
    error: null,
  };
}

export async function fetchMemberWorkoutPlans(
  organizationId: string,
  memberId: string,
): Promise<OrgResult<MemberWorkoutPlanRow[]>> {
  const supabase = clientOrNull();
  if (!supabase) return { data: null, error: { message: "Supabase is not configured." } };
  const { data, error } = await supabase
    .from("workout_plans" as AnyTable)
    .select("id, name, goal, start_date, end_date, is_active, trainers(full_name, first_name, last_name)")
    .eq("organization_id", organizationId)
    .eq("member_id" as "id", memberId)
    .order("start_date" as "created_at", { ascending: false })
    .limit(8);
  if (error) return { data: null, error: { message: friendlyMessage(error) } };
  return {
    data: ((data ?? []) as unknown as Record<string, unknown>[]).map((row) => ({
      id: String(row.id),
      name: String(row.name ?? "Plan"),
      goal: row.goal ? String(row.goal) : null,
      startDate: row.start_date ? String(row.start_date) : null,
      endDate: row.end_date ? String(row.end_date) : null,
      trainerName: (() => {
        const name = embedLabel(row.trainers);
        return name === "—" ? null : name;
      })(),
      isActive: row.is_active !== false,
    })),
    error: null,
  };
}

export async function fetchMemberDietPlans(
  organizationId: string,
  memberId: string,
): Promise<OrgResult<MemberDietPlanRow[]>> {
  const supabase = clientOrNull();
  if (!supabase) return { data: null, error: { message: "Supabase is not configured." } };
  const { data, error } = await supabase
    .from("diet_plans" as AnyTable)
    .select("id, name, start_date, end_date, is_active, trainers(full_name, first_name, last_name)")
    .eq("organization_id", organizationId)
    .eq("member_id" as "id", memberId)
    .order("start_date" as "created_at", { ascending: false })
    .limit(8);
  if (error) return { data: null, error: { message: friendlyMessage(error) } };
  return {
    data: ((data ?? []) as unknown as Record<string, unknown>[]).map((row) => ({
      id: String(row.id),
      name: String(row.name ?? "Plan"),
      startDate: row.start_date ? String(row.start_date) : null,
      endDate: row.end_date ? String(row.end_date) : null,
      trainerName: (() => {
        const name = embedLabel(row.trainers);
        return name === "—" ? null : name;
      })(),
      isActive: row.is_active !== false,
    })),
    error: null,
  };
}

export async function fetchMemberMeasurements(
  organizationId: string,
  memberId: string,
): Promise<OrgResult<MemberMeasurementRow[]>> {
  const supabase = clientOrNull();
  if (!supabase) return { data: null, error: { message: "Supabase is not configured." } };
  const { data, error } = await supabase
    .from("body_measurements" as AnyTable)
    .select(
      "id, measured_at, weight_kg, height_cm, body_fat_percent, chest_cm, waist_cm, hips_cm, arms_cm, thighs_cm, notes",
    )
    .eq("organization_id", organizationId)
    .eq("member_id" as "id", memberId)
    .order("measured_at" as "created_at", { ascending: false })
    .limit(50);
  if (error) return { data: null, error: { message: friendlyMessage(error) } };
  return {
    data: ((data ?? []) as unknown as Record<string, unknown>[]).map((row) => ({
      id: String(row.id),
      measuredAt: String(row.measured_at ?? ""),
      weightKg: row.weight_kg == null ? null : Number(row.weight_kg),
      heightCm: row.height_cm == null ? null : Number(row.height_cm),
      bodyFatPercent: row.body_fat_percent == null ? null : Number(row.body_fat_percent),
      chestCm: row.chest_cm == null ? null : Number(row.chest_cm),
      waistCm: row.waist_cm == null ? null : Number(row.waist_cm),
      hipsCm: row.hips_cm == null ? null : Number(row.hips_cm),
      armsCm: row.arms_cm == null ? null : Number(row.arms_cm),
      thighsCm: row.thighs_cm == null ? null : Number(row.thighs_cm),
      notes: row.notes ? String(row.notes) : null,
    })),
    error: null,
  };
}

export async function fetchMemberProgress(
  organizationId: string,
  memberId: string,
): Promise<OrgResult<MemberProgressRow[]>> {
  const supabase = clientOrNull();
  if (!supabase) return { data: null, error: { message: "Supabase is not configured." } };
  const { data, error } = await supabase
    .from("progress_entries" as AnyTable)
    .select("id, entry_date, weight_kg, photo_url, notes")
    .eq("organization_id", organizationId)
    .eq("member_id" as "id", memberId)
    .order("entry_date" as "created_at", { ascending: false })
    .limit(50);
  if (error) return { data: null, error: { message: friendlyMessage(error) } };
  return {
    data: ((data ?? []) as unknown as Record<string, unknown>[]).map((row) => ({
      id: String(row.id),
      entryDate: String(row.entry_date ?? ""),
      weightKg: row.weight_kg == null ? null : Number(row.weight_kg),
      photoUrl: row.photo_url ? String(row.photo_url) : null,
      notes: row.notes ? String(row.notes) : null,
    })),
    error: null,
  };
}

export async function fetchMemberPtSessions(
  organizationId: string,
  memberId: string,
): Promise<OrgResult<MemberPtSessionRow[]>> {
  const supabase = clientOrNull();
  if (!supabase) return { data: null, error: { message: "Supabase is not configured." } };
  const { data, error } = await supabase
    .from("pt_sessions" as AnyTable)
    .select("id, scheduled_at, duration_minutes, status, trainers(full_name, first_name, last_name)")
    .eq("organization_id", organizationId)
    .eq("member_id" as "id", memberId)
    .order("scheduled_at" as "created_at", { ascending: false })
    .limit(8);
  if (error) return { data: null, error: { message: friendlyMessage(error) } };
  return {
    data: ((data ?? []) as unknown as Record<string, unknown>[]).map((row) => ({
      id: String(row.id),
      trainerName: embedLabel(row.trainers),
      scheduledAt: String(row.scheduled_at ?? ""),
      durationMinutes: Number(row.duration_minutes ?? 0),
      status: String(row.status || "scheduled"),
    })),
    error: null,
  };
}

export async function fetchMemberActivity(
  organizationId: string,
  memberId: string,
): Promise<OrgResult<MemberAuditRow[]>> {
  const supabase = clientOrNull();
  if (!supabase) return { data: null, error: { message: "Supabase is not configured." } };
  const { data, error } = await supabase
    .from("audit_logs")
    .select("id, action, created_at")
    .eq("organization_id", organizationId)
    .eq("target_type", "gym_member")
    .eq("target_id", memberId)
    .order("created_at", { ascending: false })
    .limit(20);
  if (error) return { data: null, error: { message: friendlyMessage(error) } };
  return {
    data: ((data ?? []) as unknown as Record<string, unknown>[]).map((row) => ({
      id: String(row.id),
      action: String(row.action ?? ""),
      createdAt: String(row.created_at ?? ""),
    })),
    error: null,
  };
}

export async function linkTrainerUser(
  trainerId: string,
  userId: string,
): Promise<OrgResult> {
  const supabase = clientOrNull();
  if (!supabase) return { data: null, error: { message: "Supabase is not configured." } };
  const { error } = await supabase.rpc("link_trainer_user", {
    p_trainer_id: trainerId,
    p_user_id: userId,
  });
  if (error) return { data: null, error: { message: friendlyMessage(error) } };
  return { data: undefined, error: null };
}

export async function unlinkTrainerUser(trainerId: string): Promise<OrgResult> {
  const supabase = clientOrNull();
  if (!supabase) return { data: null, error: { message: "Supabase is not configured." } };
  const { error } = await supabase.rpc("unlink_trainer_user", {
    p_trainer_id: trainerId,
  });
  if (error) return { data: null, error: { message: friendlyMessage(error) } };
  return { data: undefined, error: null };
}

export async function linkGymMemberUser(
  memberId: string,
  userId: string,
): Promise<OrgResult> {
  const supabase = clientOrNull();
  if (!supabase) return { data: null, error: { message: "Supabase is not configured." } };
  const { error } = await supabase.rpc("link_gym_member_user", {
    p_member_id: memberId,
    p_user_id: userId,
  });
  if (error) return { data: null, error: { message: friendlyMessage(error) } };
  return { data: undefined, error: null };
}

export async function unlinkGymMemberUser(memberId: string): Promise<OrgResult> {
  const supabase = clientOrNull();
  if (!supabase) return { data: null, error: { message: "Supabase is not configured." } };
  const { error } = await supabase.rpc("unlink_gym_member_user", {
    p_member_id: memberId,
  });
  if (error) return { data: null, error: { message: friendlyMessage(error) } };
  return { data: undefined, error: null };
}

export async function provisionLinkedLogin(
  kind: "trainer" | "member",
  recordId: string,
  credentials?: { password: string; confirmPassword: string },
): Promise<OrgResult<{ loginId: string }>> {
  try {
    const response = await fetch("/api/org/provision-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind,
        recordId,
        ...(credentials
          ? { password: credentials.password, confirmPassword: credentials.confirmPassword }
          : {}),
      }),
    });
    const payload = (await response.json()) as { ok?: boolean; loginId?: string; error?: string };
    if (!response.ok || !payload.ok || !payload.loginId) {
      return {
        data: null,
        error: { message: payload.error || "Unable to create a login right now." },
      };
    }
    return { data: { loginId: payload.loginId }, error: null };
  } catch {
    return { data: null, error: { message: "Something went wrong. Please try again." } };
  }
}

export async function resetLinkedLoginPassword(
  kind: "trainer" | "member",
  recordId: string,
  password?: string,
  confirmPassword?: string,
): Promise<OrgResult> {
  try {
    const response = await fetch("/api/org/reset-login-password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind,
        recordId,
        ...(password ? { password, confirmPassword } : {}),
      }),
    });
    const payload = (await response.json()) as { ok?: boolean; error?: string };
    if (!response.ok || !payload.ok) {
      return {
        data: null,
        error: { message: payload.error || "Unable to update password right now." },
      };
    }
    return { data: undefined, error: null };
  } catch {
    return { data: null, error: { message: "Something went wrong. Please try again." } };
  }
}

export async function setPtSessionStatus(
  sessionId: string,
  status: string,
): Promise<OrgResult> {
  const supabase = clientOrNull();
  if (!supabase) return { data: null, error: { message: "Supabase is not configured." } };
  const { error } = await supabase.rpc("set_pt_session_status", {
    p_session_id: sessionId,
    p_status: status,
  });
  if (error) return { data: null, error: { message: friendlyMessage(error) } };
  return { data: undefined, error: null };
}

export async function fetchLinkedTrainerId(
  organizationId: string,
  userId: string,
): Promise<OrgResult<string | null>> {
  const supabase = clientOrNull();
  if (!supabase) return { data: null, error: { message: "Supabase is not configured." } };
  const { data, error } = await supabase
    .from("trainers" as AnyTable)
    .select("id")
    .eq("organization_id", organizationId)
    .eq("user_id" as "id", userId)
    .maybeSingle();
  if (error) return { data: null, error: { message: friendlyMessage(error) } };
  return { data: data?.id ? String(data.id) : null, error: null };
}

export interface LinkedTrainerProfile {
  id: string;
  code: string | null;
  branchName: string | null;
  specialization: string | null;
}

export async function fetchLinkedTrainerProfile(
  organizationId: string,
  userId: string,
): Promise<OrgResult<LinkedTrainerProfile | null>> {
  const supabase = clientOrNull();
  if (!supabase) return { data: null, error: { message: "Supabase is not configured." } };
  const { data, error } = await supabase
    .from("trainers" as AnyTable)
    .select("id, code, specialization, branches(name)")
    .eq("organization_id", organizationId)
    .eq("user_id" as "id", userId)
    .maybeSingle();
  if (error) return { data: null, error: { message: friendlyMessage(error) } };
  if (!data) return { data: null, error: null };
  const row = data as unknown as Record<string, unknown>;
  const branch = row.branches as Record<string, unknown> | null;
  return {
    data: {
      id: String(row.id),
      code: row.code ? String(row.code) : null,
      branchName: branch?.name ? String(branch.name) : null,
      specialization: row.specialization ? String(row.specialization) : null,
    },
    error: null,
  };
}

export async function fetchLinkedGymMemberId(
  organizationId: string,
  userId: string,
): Promise<OrgResult<string | null>> {
  const supabase = clientOrNull();
  if (!supabase) return { data: null, error: { message: "Supabase is not configured." } };
  const { data, error } = await supabase
    .from("gym_members")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("user_id" as "id", userId)
    .maybeSingle();
  if (error) return { data: null, error: { message: friendlyMessage(error) } };
  return { data: data?.id ? String(data.id) : null, error: null };
}

export async function fetchTrainerOptions(
  organizationId: string,
): Promise<OrgResult<TrainerOption[]>> {
  const supabase = clientOrNull();
  if (!supabase) return { data: null, error: { message: "Supabase is not configured." } };
  const { data, error } = await supabase
    .from("trainers" as AnyTable)
    .select("id, full_name, first_name, last_name, code, status")
    .eq("organization_id", organizationId)
    .eq("status", "active")
    .order("first_name" as "created_at", { ascending: true })
    .limit(200);
  if (error) return { data: null, error: { message: friendlyMessage(error) } };
  return {
    data: ((data ?? []) as unknown as Record<string, unknown>[]).map((row) => ({
      id: String(row.id),
      name:
        String(row.full_name ?? "").trim() ||
        [row.first_name, row.last_name].filter(Boolean).join(" ").trim() ||
        String(row.code ?? "Trainer"),
    })),
    error: null,
  };
}

export interface MemberActiveMembership {
  id: string;
  planName: string;
  planCode: string | null;
  status: string;
  startDate: string;
  endDate: string;
  price: number;
  discount: number;
  finalAmount: number;
  freezeDaysUsed: number;
  daysRemaining: number;
}

export interface MemberAttendanceHistoryItem {
  id: string;
  checkInAt: string;
  checkOutAt: string | null;
  method: string;
}

export interface MemberInvoiceSummary {
  id: string;
  invoiceNumber: string;
  invoiceDate: string;
  totalAmount: number;
  paidAmount: number;
  balanceAmount: number;
  status: string;
}

export async function fetchMemberActiveMembership(
  organizationId: string,
  memberId: string,
): Promise<OrgResult<MemberActiveMembership | null>> {
  const supabase = clientOrNull();
  if (!supabase) return { data: null, error: { message: "Supabase is not configured." } };

  const { data, error } = await supabase
    .from("memberships" as AnyTable)
    .select(
      "id, status, start_date, end_date, price, discount, final_amount, freeze_days_used, membership_plans(name, code)",
    )
    .eq("organization_id", organizationId)
    .eq("member_id" as "id", memberId)
    .order("end_date" as "created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) return { data: null, error: { message: friendlyMessage(error) } };
  if (!data) return { data: null, error: null };

  const raw = (data as unknown) as Record<string, unknown>;
  const plan = (Array.isArray(raw.membership_plans) ? raw.membership_plans[0] : raw.membership_plans) as
    | Record<string, unknown>
    | null;
  const endDate = String(raw.end_date || "");
  const today = new Date().toISOString().slice(0, 10);
  const diffDays = Math.ceil(
    (new Date(endDate).getTime() - new Date(today).getTime()) / (1000 * 60 * 60 * 24),
  );

  return {
    data: {
      id: String(raw.id),
      planName: String(plan?.name || "Membership Plan"),
      planCode: plan?.code ? String(plan.code) : null,
      status: String(raw.status || "active"),
      startDate: String(raw.start_date || ""),
      endDate,
      price: Number(raw.price || 0),
      discount: Number(raw.discount || 0),
      finalAmount: Number(raw.final_amount || 0),
      freezeDaysUsed: Number(raw.freeze_days_used || 0),
      daysRemaining: diffDays,
    },
    error: null,
  };
}

export async function fetchMemberAttendanceHistory(
  organizationId: string,
  memberId: string,
  limit = 5,
): Promise<OrgResult<MemberAttendanceHistoryItem[]>> {
  const supabase = clientOrNull();
  if (!supabase) return { data: null, error: { message: "Supabase is not configured." } };

  const { data, error } = await supabase
    .from("attendance_records" as AnyTable)
    .select("id, check_in_at, check_out_at, method")
    .eq("organization_id", organizationId)
    .eq("member_id" as "id", memberId)
    .order("check_in_at" as "created_at", { ascending: false })
    .limit(limit);

  if (error) return { data: null, error: { message: friendlyMessage(error) } };
  return {
    data: ((data ?? []) as unknown as Record<string, unknown>[]).map((row) => ({
      id: String(row.id),
      checkInAt: String(row.check_in_at || ""),
      checkOutAt: row.check_out_at ? String(row.check_out_at) : null,
      method: String(row.method || "manual"),
    })),
    error: null,
  };
}

export async function fetchMemberRecentInvoices(
  organizationId: string,
  memberId: string,
  limit = 5,
): Promise<OrgResult<MemberInvoiceSummary[]>> {
  const supabase = clientOrNull();
  if (!supabase) return { data: null, error: { message: "Supabase is not configured." } };

  const { data, error } = await supabase
    .from("invoices" as AnyTable)
    .select("id, invoice_number, invoice_date, total_amount, paid_amount, balance_amount, status")
    .eq("organization_id", organizationId)
    .eq("member_id" as "id", memberId)
    .order("invoice_date" as "created_at", { ascending: false })
    .limit(limit);

  if (error) return { data: null, error: { message: friendlyMessage(error) } };
  return {
    data: ((data ?? []) as unknown as Record<string, unknown>[]).map((row) => ({
      id: String(row.id),
      invoiceNumber: String(row.invoice_number || ""),
      invoiceDate: String(row.invoice_date || ""),
      totalAmount: Number(row.total_amount || 0),
      paidAmount: Number(row.paid_amount || 0),
      balanceAmount: Number(row.balance_amount || 0),
      status: String(row.status || "unpaid"),
    })),
    error: null,
  };
}

export interface MemberFreezeRecord {
  id: string;
  startDate: string;
  endDate: string;
  days: number;
  reason: string | null;
  createdAt: string;
}

export async function fetchMemberFreezeHistory(
  organizationId: string,
  membershipId: string,
): Promise<OrgResult<MemberFreezeRecord[]>> {
  const supabase = clientOrNull();
  if (!supabase) return { data: null, error: { message: "Supabase is not configured." } };

  const { data, error } = await supabase
    .from("membership_freezes" as AnyTable)
    .select("id, start_date, end_date, days, reason, created_at")
    .eq("organization_id", organizationId)
    .eq("membership_id" as "id", membershipId)
    .order("start_date" as "created_at", { ascending: false });

  if (error) return { data: null, error: { message: friendlyMessage(error) } };
  return {
    data: ((data ?? []) as unknown as Record<string, unknown>[]).map((row) => ({
      id: String(row.id),
      startDate: String(row.start_date || ""),
      endDate: String(row.end_date || ""),
      days: Number(row.days || 0),
      reason: row.reason ? String(row.reason) : null,
      createdAt: String(row.created_at || ""),
    })),
    error: null,
  };
}
