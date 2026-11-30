-- Migration: 20261127000046_complete_attendance_management.sql
-- Description: Complete Production-Grade Member & Staff Attendance Management System with Hardened Security
-- =============================================================================
-- Features & Security Controls:
-- 1. Hardened Member Attendance:
--    - Enforces database row-level locking on gym_members to serialize concurrent check-ins.
--    - Rejects suspended or inactive member accounts.
--    - Rejects pending, cancelled, expired, or non-existent memberships.
--    - Rejects check-in during active membership freeze.
--    - Rejects duplicate active/open check-in (check_out_at IS NULL).
--    - Server-authoritative check-in and check-out timestamps (statement_timestamp()).
--    - New check_out_member_attendance RPC for front-desk and manager check-out.
-- 2. Member Pass Token (Cryptographic Opaque Token):
--    - Dedicated public.member_pass_tokens table with least-privilege RLS (direct SELECT restricted to linked member).
--    - get_or_create_member_pass_token & rotate_member_pass_token RPCs generating unguessable 192-bit tokens.
--    - Serialized token creation/rotation per member (row lock on gym_members FOR UPDATE) to prevent race conditions.
--    - lookup_member_for_attendance RPC: strictly permission-gated (attendance.create/manage), denies members.
--    - Branch isolation: prevents branch-scoped staff from retrieving other branches' member data.
--    - Single-use and replay prevention: pass tokens are marked used upon check-in and expire after 24 hours.
-- 3. Complete Staff Attendance System:
--    - Dedicated public.staff_attendance_records table.
--    - Scoped RLS: staff/trainers can view only their own attendance; managers with attendance.view OR attendance.manage can view authorized branch records.
--    - Self-service staff_clock_in and staff_clock_out RPCs with authoritative statement_timestamp().
--    - Concurrency safety: enforces partial unique index preventing duplicate open shifts per staff member.
--    - Authorized correct_staff_attendance RPC requiring mandatory reason, audit metadata and attendance.manage.
--    - admin_record_staff_attendance RPC for manual entry by authorized personnel with attendance.manage.
-- 4. Attendance Analytics & Aggregates:
--    - get_daily_attendance_summary: strictly requires attendance.view or attendance.manage, validates branch access, and denies members.
--      When p_branch_id is NULL, allows org-wide KPIs only if caller has access to all branches.
--    - get_member_attendance_stats:
--      * Members can only read their own linked stats.
--      * Trainers must satisfy can_view_member_data (active trainer_assignments); branch access alone does not grant access.
--      * Staff/managers require attendance.view/manage and branch access.
--      * Accurate attendance percentage: respects organization timezone, actual membership start/end dates,
--        excludes future dates and pre-membership days, and deducts membership freeze dates from eligible days.
--    - Explicit, per-function REVOKE and GRANT statements (no blanket schema revokes).
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Table: public.staff_attendance_records
-- ---------------------------------------------------------------------------

create table if not exists public.staff_attendance_records (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  branch_id uuid not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  org_member_id uuid references public.organization_members(id) on delete set null,
  trainer_id uuid references public.trainers(id) on delete set null,
  check_in_at timestamptz not null default statement_timestamp(),
  check_out_at timestamptz,
  status text not null default 'present'
    check (status in ('present', 'late', 'half_day', 'absent', 'on_leave')),
  method text not null default 'web'
    check (method in ('web', 'qr', 'manual', 'biometric', 'app')),
  working_hours numeric(6, 2),
  notes text,
  correction_reason text,
  corrected_by uuid references auth.users(id) on delete set null,
  corrected_at timestamptz,
  device_metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default statement_timestamp(),
  updated_at timestamptz not null default statement_timestamp(),
  check (check_out_at is null or check_out_at >= check_in_at)
);

-- Branch foreign key guaranteeing branch belongs to organization
alter table public.staff_attendance_records drop constraint if exists staff_attendance_branch_org_fkey;
alter table public.staff_attendance_records add constraint staff_attendance_branch_org_fkey
  foreign key (organization_id, branch_id) references public.branches(organization_id, id);

-- Indexes for staff attendance
create unique index if not exists staff_attendance_open_shift_idx
  on public.staff_attendance_records(organization_id, user_id)
  where check_out_at is null;

create index if not exists staff_attendance_org_idx
  on public.staff_attendance_records(organization_id, check_in_at desc);

create index if not exists staff_attendance_user_idx
  on public.staff_attendance_records(user_id, check_in_at desc);

create index if not exists staff_attendance_branch_idx
  on public.staff_attendance_records(organization_id, branch_id, check_in_at desc);

create index if not exists staff_attendance_date_idx
  on public.staff_attendance_records(organization_id, status, check_in_at desc);

-- Optimize member attendance active/open check-in checks
create index if not exists attendance_records_open_checkin_idx
  on public.attendance_records(organization_id, member_id)
  where check_out_at is null;

create index if not exists attendance_records_branch_date_idx
  on public.attendance_records(organization_id, branch_id, check_in_at desc);

-- ---------------------------------------------------------------------------
-- 2. RLS Policies on staff_attendance_records
-- ---------------------------------------------------------------------------

alter table public.staff_attendance_records enable row level security;

drop policy if exists "staff attendance select policy" on public.staff_attendance_records;
create policy "staff attendance select policy"
  on public.staff_attendance_records for select
  to authenticated
  using (
    public.is_org_member(organization_id)
    and (
      -- Privileged roles with attendance.view OR attendance.manage permission can view authorized branches
      (
        (
          public.user_has_permission(organization_id, 'attendance.view')
          or public.user_has_permission(organization_id, 'attendance.manage')
        )
        and public.user_has_branch_access(organization_id, branch_id)
      )
      -- Staff & Trainers can always view their own attendance records
      or (user_id = auth.uid())
    )
  );

-- ---------------------------------------------------------------------------
-- 3. Table: public.member_pass_tokens (Cryptographic Opaque Token Pass)
-- ---------------------------------------------------------------------------

create table if not exists public.member_pass_tokens (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  member_id uuid not null references public.gym_members(id) on delete cascade,
  token text not null unique,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default statement_timestamp(),
  revoked_at timestamptz,
  created_by uuid references auth.users(id) on delete set null
);

create index if not exists member_pass_tokens_lookup_idx
  on public.member_pass_tokens(token)
  where revoked_at is null and used_at is null;

create index if not exists member_pass_tokens_member_idx
  on public.member_pass_tokens(organization_id, member_id, created_at desc);

alter table public.member_pass_tokens enable row level security;

-- Least privilege: Direct table SELECT is restricted to the linked member only.
-- Reception/staff must use the SECURITY DEFINER lookup RPC, preventing direct table scraping.
drop policy if exists "members view own pass tokens" on public.member_pass_tokens;
create policy "members view own pass tokens"
  on public.member_pass_tokens for select
  to authenticated
  using (
    public.is_org_member(organization_id)
    and member_id = public.linked_gym_member_id(organization_id)
  );

-- ---------------------------------------------------------------------------
-- 4. RPC: get_or_create_member_pass_token (Member Pass Issuance)
-- ---------------------------------------------------------------------------

create or replace function public.get_or_create_member_pass_token(
  p_org_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid;
  v_member_id uuid;
  v_member_status text;
  v_token text;
  v_expires_at timestamptz;
  v_rec record;
begin
  v_user_id := auth.uid();
  if v_user_id is null then
    raise exception 'not authenticated';
  end if;

  if not public.is_org_member(p_org_id) then
    raise exception 'not an organization member';
  end if;

  v_member_id := public.linked_gym_member_id(p_org_id);
  if v_member_id is null then
    raise exception 'access denied: only linked gym members can generate a pass token';
  end if;

  -- 1. CONCURRENCY SERIALIZATION: Lock gym_members row FOR UPDATE
  -- Ensures concurrent requests for the same member serialize and cannot create multiple active tokens
  select status into v_member_status
  from public.gym_members
  where id = v_member_id and organization_id = p_org_id
  for update;

  if v_member_status is null then
    raise exception 'member record not found';
  elsif v_member_status = 'suspended' then
    raise exception 'member account is suspended';
  elsif v_member_status = 'inactive' then
    raise exception 'member account is inactive';
  elsif v_member_status <> 'active' then
    raise exception 'member account is not active';
  end if;

  -- 2. Check if an unexpired, unrevoked, unused token exists with at least 15 minutes validity remaining
  select token, expires_at into v_rec
  from public.member_pass_tokens
  where organization_id = p_org_id
    and member_id = v_member_id
    and revoked_at is null
    and used_at is null
    and expires_at > (statement_timestamp() + interval '15 minutes')
  order by created_at desc
  limit 1;

  if v_rec.token is not null then
    return jsonb_build_object(
      'token', v_rec.token,
      'expires_at', v_rec.expires_at
    );
  end if;

  -- 3. Revoke any previous active tokens for this member
  update public.member_pass_tokens
  set revoked_at = statement_timestamp()
  where organization_id = p_org_id
    and member_id = v_member_id
    and revoked_at is null
    and used_at is null;

  -- 4. Generate unguessable opaque cryptographic token (192-bit entropy)
  v_token := 'mpt_' || encode(gen_random_bytes(24), 'hex');
  v_expires_at := statement_timestamp() + interval '24 hours';

  insert into public.member_pass_tokens (
    organization_id, member_id, token, expires_at, created_at, created_by
  ) values (
    p_org_id, v_member_id, v_token, v_expires_at, statement_timestamp(), v_user_id
  );

  return jsonb_build_object(
    'token', v_token,
    'expires_at', v_expires_at
  );
end;
$$;

revoke all on function public.get_or_create_member_pass_token(uuid) from public, anon;
grant execute on function public.get_or_create_member_pass_token(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 5. RPC: rotate_member_pass_token (Member Pass Refresh/Rotation)
-- ---------------------------------------------------------------------------

create or replace function public.rotate_member_pass_token(
  p_org_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid;
  v_member_id uuid;
  v_member_status text;
  v_token text;
  v_expires_at timestamptz;
begin
  v_user_id := auth.uid();
  if v_user_id is null then
    raise exception 'not authenticated';
  end if;

  if not public.is_org_member(p_org_id) then
    raise exception 'not an organization member';
  end if;

  v_member_id := public.linked_gym_member_id(p_org_id);
  if v_member_id is null then
    raise exception 'access denied: only linked gym members can rotate a pass token';
  end if;

  -- 1. CONCURRENCY SERIALIZATION: Lock gym_members row FOR UPDATE
  select status into v_member_status
  from public.gym_members
  where id = v_member_id and organization_id = p_org_id
  for update;

  if v_member_status <> 'active' then
    raise exception 'member account is not active';
  end if;

  -- 2. Revoke all currently active tokens
  update public.member_pass_tokens
  set revoked_at = statement_timestamp()
  where organization_id = p_org_id
    and member_id = v_member_id
    and revoked_at is null
    and used_at is null;

  v_token := 'mpt_' || encode(gen_random_bytes(24), 'hex');
  v_expires_at := statement_timestamp() + interval '24 hours';

  insert into public.member_pass_tokens (
    organization_id, member_id, token, expires_at, created_at, created_by
  ) values (
    p_org_id, v_member_id, v_token, v_expires_at, statement_timestamp(), v_user_id
  );

  return jsonb_build_object(
    'token', v_token,
    'expires_at', v_expires_at
  );
end;
$$;

revoke all on function public.rotate_member_pass_token(uuid) from public, anon;
grant execute on function public.rotate_member_pass_token(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. RPC: lookup_member_for_attendance (Front-desk QR & Code Lookup)
-- ---------------------------------------------------------------------------

create or replace function public.lookup_member_for_attendance(
  p_org_id uuid,
  p_query text,
  p_branch_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_caller_role text;
  v_clean_q text;
  v_member_id uuid;
  v_member record;
  v_active_record record;
  v_membership record;
  v_freeze record;
  v_today date;
  v_can_check_in boolean := true;
  v_denial_reason text := null;
  v_is_frozen boolean := false;
  v_freeze_end date := null;
  v_has_all_branches boolean := false;
  v_org_tz text := 'Asia/Kolkata';
begin
  if auth.uid() is null then
    raise exception 'not authenticated';
  end if;

  if not public.is_org_member(p_org_id) then
    raise exception 'not an organization member';
  end if;

  v_caller_role := public.current_org_role_slug(p_org_id);
  if v_caller_role = 'member' then
    raise exception 'access denied: members cannot perform attendance lookup';
  end if;

  if not (
    public.user_has_permission(p_org_id, 'attendance.create')
    or public.user_has_permission(p_org_id, 'attendance.manage')
  ) then
    raise exception 'insufficient attendance privileges';
  end if;

  -- Branch Access Validation on caller
  if p_branch_id is not null then
    perform public.require_branch_in_org(p_org_id, p_branch_id);
    if not public.user_has_branch_access(p_org_id, p_branch_id) then
      raise exception 'insufficient branch privileges';
    end if;
  else
    -- Check if caller has access to all branches
    select exists (
      select 1
      from public.organization_members m
      where m.organization_id = p_org_id
        and m.user_id = auth.uid()
        and m.status = 'active'
        and (
          m.access_all_branches
          or not exists (
            select 1
            from public.branches b
            where b.organization_id = p_org_id
              and b.status = 'active'
              and not exists (
                select 1
                from public.member_branches mb
                where mb.member_id = m.id
                  and mb.branch_id = b.id
              )
          )
        )
    ) into v_has_all_branches;
  end if;

  v_clean_q := trim(p_query);
  if v_clean_q is null or v_clean_q = '' then
    return null;
  end if;

  -- 1. Check if query is an opaque Member Pass Token
  if v_clean_q like 'mpt_%' then
    select member_id into v_member_id
    from public.member_pass_tokens
    where organization_id = p_org_id
      and token = v_clean_q
      and revoked_at is null
      and used_at is null
      and expires_at > statement_timestamp()
    limit 1;

    if v_member_id is null then
      raise exception 'invalid, expired, or already used pass token';
    end if;
  -- 2. Check if query is UUID
  elsif v_clean_q ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    select id into v_member_id
    from public.gym_members
    where organization_id = p_org_id
      and id = v_clean_q::uuid
    limit 1;
  -- 3. Code, phone, or name search
  else
    select id into v_member_id
    from public.gym_members
    where organization_id = p_org_id
      and (
        p_branch_id is not null and branch_id = p_branch_id
        or p_branch_id is null and (v_has_all_branches or public.user_has_branch_access(p_org_id, branch_id))
      )
      and (
        code ilike v_clean_q
        or phone ilike v_clean_q
        or full_name ilike ('%' || v_clean_q || '%')
      )
    order by
      case when code ilike v_clean_q then 1
           when phone ilike v_clean_q then 2
           else 3 end asc
    limit 1;
  end if;

  if v_member_id is null then
    return null;
  end if;

  -- Fetch member record and branch name
  select m.*, b.name as branch_name into v_member
  from public.gym_members m
  left join public.branches b on b.id = m.branch_id
  where m.id = v_member_id and m.organization_id = p_org_id;

  if v_member.id is null then
    return null;
  end if;

  -- BRANCH ISOLATION: Caller MUST have access to the member's branch
  if not public.user_has_branch_access(p_org_id, v_member.branch_id) then
    raise exception 'insufficient branch privileges: member belongs to another branch';
  end if;

  -- If a specific branch was requested, member must belong to it
  if p_branch_id is not null and v_member.branch_id <> p_branch_id then
    raise exception 'member does not belong to the requested branch';
  end if;

  -- Resolve organization timezone safely without inventing non-existent columns
  select coalesce(
    (select setting_value ->> 'timezone' from public.organization_settings where organization_id = p_org_id and setting_key = 'general'),
    (select timezone from public.organizations where id = p_org_id),
    'Asia/Kolkata'
  ) into v_org_tz;

  v_today := (timezone(v_org_tz, statement_timestamp()))::date;

  -- Check open check-in
  select r.id, r.check_in_at, r.method, b.name as branch_name into v_active_record
  from public.attendance_records r
  left join public.branches b on b.id = r.branch_id
  where r.organization_id = p_org_id
    and r.member_id = v_member_id
    and r.check_out_at is null
  order by r.check_in_at desc
  limit 1;

  -- Fetch latest membership
  select m.id, m.status, m.start_date, m.end_date, p.name as plan_name into v_membership
  from public.memberships m
  left join public.membership_plans p on p.id = m.plan_id
  where m.organization_id = p_org_id
    and m.member_id = v_member_id
  order by
    case when m.status = 'active' and m.start_date <= v_today and m.end_date >= v_today then 1
         when m.status = 'active' then 2
         when m.status = 'pending' then 3
         when m.status = 'expired' then 4
         else 5 end asc,
    m.end_date desc
  limit 1;

  -- Check active freeze
  if v_membership.id is not null then
    select f.start_date, f.end_date into v_freeze
    from public.membership_freezes f
    where f.membership_id = v_membership.id
      and f.start_date <= v_today
      and f.end_date >= v_today
    order by f.end_date desc
    limit 1;

    if v_freeze.start_date is not null then
      v_is_frozen := true;
      v_freeze_end := v_freeze.end_date;
    end if;
  end if;

  -- Evaluate check-in eligibility
  if v_member.status = 'suspended' then
    v_can_check_in := false;
    v_denial_reason := 'Member account is suspended.';
  elsif v_member.status = 'inactive' then
    v_can_check_in := false;
    v_denial_reason := 'Member account is inactive.';
  elsif v_member.status <> 'active' then
    v_can_check_in := false;
    v_denial_reason := 'Member account is not active.';
  elsif v_active_record.id is not null then
    v_can_check_in := false;
    v_denial_reason := 'Member already has an open check-in in progress.';
  elsif v_membership.id is null then
    v_can_check_in := false;
    v_denial_reason := 'No membership found for member.';
  elsif v_membership.status = 'pending' then
    v_can_check_in := false;
    v_denial_reason := 'Membership is pending activation or payment.';
  elsif v_membership.status = 'cancelled' then
    v_can_check_in := false;
    v_denial_reason := 'Membership has been cancelled.';
  elsif v_membership.status = 'expired' or v_membership.end_date < v_today then
    v_can_check_in := false;
    v_denial_reason := 'Membership expired on ' || v_membership.end_date::text || '.';
  elsif v_membership.start_date > v_today then
    v_can_check_in := false;
    v_denial_reason := 'Membership starts on ' || v_membership.start_date::text || '.';
  elsif v_is_frozen then
    v_can_check_in := false;
    v_denial_reason := 'Membership is currently frozen until ' || v_freeze_end::text || '.';
  end if;

  return jsonb_build_object(
    'member', jsonb_build_object(
      'id', v_member.id,
      'code', v_member.code,
      'fullName', v_member.full_name,
      'firstName', v_member.first_name,
      'lastName', v_member.last_name,
      'phone', v_member.phone,
      'email', v_member.email,
      'status', v_member.status,
      'branchId', v_member.branch_id,
      'branchName', coalesce(v_member.branch_name, 'Main Branch')
    ),
    'membership', case when v_membership.id is not null then jsonb_build_object(
      'id', v_membership.id,
      'planName', coalesce(v_membership.plan_name, 'Standard Plan'),
      'status', v_membership.status,
      'startDate', v_membership.start_date,
      'endDate', v_membership.end_date,
      'isFrozen', v_is_frozen,
      'freezeEndDate', v_freeze_end
    ) else null end,
    'activeCheckIn', case when v_active_record.id is not null then jsonb_build_object(
      'recordId', v_active_record.id,
      'checkInAt', v_active_record.check_in_at,
      'branchName', coalesce(v_active_record.branch_name, 'Unknown branch'),
      'method', v_active_record.method
    ) else null end,
    'canCheckIn', v_can_check_in,
    'denialReason', v_denial_reason
  );
end;
$$;

revoke all on function public.lookup_member_for_attendance(uuid, text, uuid) from public, anon;
grant execute on function public.lookup_member_for_attendance(uuid, text, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 7. Hardened RPC: create_attendance_record (Member Check-in)
-- ---------------------------------------------------------------------------

create or replace function public.create_attendance_record(
  p_org_id uuid,
  p_branch_id uuid,
  p_member_id uuid,
  p_check_in_at timestamptz,
  p_method text,
  p_notes text
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_method text;
  v_check_in timestamptz;
  v_check_date date;
  v_member public.gym_members%rowtype;
  v_membership_status text;
  v_org_tz text := 'Asia/Kolkata';
begin
  if auth.uid() is null then
    raise exception 'not authenticated';
  end if;

  perform public.require_org_permission(p_org_id, 'attendance.create');
  perform public.require_branch_in_org(p_org_id, p_branch_id);

  if not public.user_has_branch_access(p_org_id, p_branch_id) then
    raise exception 'insufficient branch privileges';
  end if;

  -- 1. CONCURRENCY HARDENING: Lock member row exclusively
  select * into v_member
  from public.gym_members
  where id = p_member_id
    and organization_id = p_org_id
  for update;

  if v_member.id is null then
    raise exception 'member not found';
  end if;

  -- Branch Isolation: member must belong to the check-in branch
  if v_member.branch_id <> p_branch_id then
    raise exception 'member does not belong to this branch';
  end if;

  -- 2. Member status check
  if v_member.status = 'suspended' then
    raise exception 'member account is suspended';
  elsif v_member.status = 'inactive' then
    raise exception 'member account is inactive';
  elsif v_member.status <> 'active' then
    raise exception 'member is not active';
  end if;

  v_method := coalesce(nullif(lower(trim(p_method)), ''), 'manual');
  if v_method not in ('manual', 'qr', 'biometric', 'app') then
    raise exception 'method is invalid';
  end if;

  -- Resolve organization timezone safely
  select coalesce(
    (select setting_value ->> 'timezone' from public.organization_settings where organization_id = p_org_id and setting_key = 'general'),
    (select timezone from public.organizations where id = p_org_id),
    'Asia/Kolkata'
  ) into v_org_tz;

  -- Enforce server-side authoritative timestamp (rejecting client timestamp tampering)
  v_check_in := statement_timestamp();
  v_check_date := (timezone(v_org_tz, v_check_in))::date;

  -- 3. Check for open check-in
  if exists (
    select 1 from public.attendance_records r
    where r.member_id = p_member_id
      and r.organization_id = p_org_id
      and r.check_out_at is null
  ) then
    raise exception 'member already has an open check-in';
  end if;

  -- 4. Active Membership validation
  select m.status into v_membership_status
  from public.memberships m
  where m.member_id = p_member_id
    and m.organization_id = p_org_id
  order by
    case when m.status = 'active' and m.start_date <= v_check_date and m.end_date >= v_check_date then 1
         when m.status = 'active' then 2
         when m.status = 'pending' then 3
         when m.status = 'expired' then 4
         else 5 end asc,
    m.end_date desc
  limit 1;

  if v_membership_status is null then
    raise exception 'member does not have an active membership';
  elsif v_membership_status = 'pending' then
    raise exception 'membership is pending activation or payment';
  elsif v_membership_status = 'cancelled' then
    raise exception 'membership is cancelled';
  end if;

  -- Must have an active membership covering the check-in date
  if not exists (
    select 1 from public.memberships m
    where m.member_id = p_member_id
      and m.organization_id = p_org_id
      and m.status = 'active'
      and m.start_date <= v_check_date
      and m.end_date >= v_check_date
  ) then
    raise exception 'member does not have an active membership';
  end if;

  -- 5. Freeze validation
  if exists (
    select 1
    from public.membership_freezes f
    join public.memberships m on m.id = f.membership_id
    where m.member_id = p_member_id
      and m.organization_id = p_org_id
      and f.start_date <= v_check_date
      and f.end_date >= v_check_date
  ) then
    raise exception 'check-in is not allowed during a membership freeze';
  end if;

  -- 6. Insert attendance record
  insert into public.attendance_records (
    organization_id, branch_id, member_id, check_in_at, method, notes, created_by
  )
  values (
    p_org_id, p_branch_id, p_member_id,
    v_check_in,
    v_method, nullif(trim(p_notes), ''), auth.uid()
  )
  returning id into v_id;

  -- 7. Invalidate any active pass tokens for this member upon successful check-in (prevents replay/screenshot sharing)
  update public.member_pass_tokens
  set used_at = statement_timestamp()
  where organization_id = p_org_id
    and member_id = p_member_id
    and used_at is null
    and revoked_at is null;

  return v_id;
end;
$$;

revoke all on function public.create_attendance_record(uuid, uuid, uuid, timestamptz, text, text) from public, anon;
grant execute on function public.create_attendance_record(uuid, uuid, uuid, timestamptz, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 8. Hardened RPC: check_out_member_attendance
-- ---------------------------------------------------------------------------

create or replace function public.check_out_member_attendance(
  p_org_id uuid,
  p_record_id uuid,
  p_check_out_at timestamptz default null,
  p_notes text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rec public.attendance_records%rowtype;
  v_out timestamptz;
begin
  if auth.uid() is null then
    raise exception 'not authenticated';
  end if;

  if not (
    public.user_has_permission(p_org_id, 'attendance.create')
    or public.user_has_permission(p_org_id, 'attendance.manage')
  ) then
    raise exception 'insufficient attendance privileges';
  end if;

  select * into v_rec
  from public.attendance_records
  where id = p_record_id
    and organization_id = p_org_id
  for update;

  if v_rec.id is null then
    raise exception 'attendance record not found';
  end if;

  if not public.user_has_branch_access(p_org_id, v_rec.branch_id) then
    raise exception 'insufficient branch privileges';
  end if;

  if v_rec.check_out_at is not null then
    raise exception 'member has already checked out';
  end if;

  -- Server-authoritative check-out timestamp
  v_out := statement_timestamp();
  if v_out < v_rec.check_in_at then
    raise exception 'check-out cannot be before check-in';
  end if;

  update public.attendance_records
  set check_out_at = v_out,
      notes = coalesce(nullif(trim(p_notes), ''), notes)
  where id = p_record_id;
end;
$$;

revoke all on function public.check_out_member_attendance(uuid, uuid, timestamptz, text) from public, anon;
grant execute on function public.check_out_member_attendance(uuid, uuid, timestamptz, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 9. RPC: staff_clock_in (Self-Service Staff / Trainer Clock-In)
-- ---------------------------------------------------------------------------

create or replace function public.staff_clock_in(
  p_org_id uuid,
  p_branch_id uuid,
  p_method text default 'web',
  p_notes text default null,
  p_device_metadata jsonb default '{}'::jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid;
  v_member_id uuid;
  v_trainer_id uuid;
  v_role text;
  v_method text;
  v_record_id uuid;
  v_now timestamptz;
begin
  v_user_id := auth.uid();
  if v_user_id is null then
    raise exception 'not authenticated';
  end if;

  if p_org_id is null or p_branch_id is null then
    raise exception 'organization_id and branch_id are required';
  end if;

  perform public.require_branch_in_org(p_org_id, p_branch_id);

  if not public.user_has_branch_access(p_org_id, p_branch_id) then
    raise exception 'insufficient branch privileges';
  end if;

  -- Resolve organization_member
  select m.id into v_member_id
  from public.organization_members m
  where m.organization_id = p_org_id
    and m.user_id = v_user_id
    and m.status = 'active';

  if v_member_id is null then
    raise exception 'staff member not found in organization or inactive';
  end if;

  v_role := public.current_org_role_slug(p_org_id);
  if v_role = 'member' then
    raise exception 'gym members cannot use staff clock-in; use member check-in instead';
  end if;

  -- Resolve trainer if role is trainer
  if v_role = 'trainer' then
    v_trainer_id := public.linked_trainer_id(p_org_id);
  end if;

  -- Enforce duplicate open shift prevention
  if exists (
    select 1
    from public.staff_attendance_records
    where organization_id = p_org_id
      and user_id = v_user_id
      and check_out_at is null
  ) then
    raise exception 'staff member already has an open shift';
  end if;

  v_method := coalesce(nullif(lower(trim(p_method)), ''), 'web');
  if v_method not in ('web', 'qr', 'manual', 'biometric', 'app') then
    raise exception 'invalid attendance method';
  end if;

  v_now := statement_timestamp();

  insert into public.staff_attendance_records (
    organization_id,
    branch_id,
    user_id,
    org_member_id,
    trainer_id,
    check_in_at,
    status,
    method,
    notes,
    device_metadata,
    created_at,
    updated_at
  ) values (
    p_org_id,
    p_branch_id,
    v_user_id,
    v_member_id,
    v_trainer_id,
    v_now,
    'present',
    v_method,
    nullif(trim(p_notes), ''),
    coalesce(p_device_metadata, '{}'::jsonb),
    v_now,
    v_now
  )
  returning id into v_record_id;

  return v_record_id;
end;
$$;

revoke all on function public.staff_clock_in(uuid, uuid, text, text, jsonb) from public, anon;
grant execute on function public.staff_clock_in(uuid, uuid, text, text, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 10. RPC: staff_clock_out (Self-Service Staff / Trainer Clock-Out)
-- ---------------------------------------------------------------------------

create or replace function public.staff_clock_out(
  p_org_id uuid,
  p_record_id uuid default null,
  p_notes text default null,
  p_device_metadata jsonb default '{}'::jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid;
  v_record public.staff_attendance_records%rowtype;
  v_now timestamptz;
  v_hours numeric(6, 2);
begin
  v_user_id := auth.uid();
  if v_user_id is null then
    raise exception 'not authenticated';
  end if;

  if p_record_id is not null then
    select * into v_record
    from public.staff_attendance_records
    where id = p_record_id
      and organization_id = p_org_id
      and user_id = v_user_id
    for update;
  else
    select * into v_record
    from public.staff_attendance_records
    where organization_id = p_org_id
      and user_id = v_user_id
      and check_out_at is null
    order by check_in_at desc
    limit 1
    for update;
  end if;

  if v_record.id is null then
    raise exception 'no open staff shift found to clock out';
  end if;

  if v_record.check_out_at is not null then
    raise exception 'shift is already clocked out';
  end if;

  v_now := statement_timestamp();
  v_hours := round((extract(epoch from (v_now - v_record.check_in_at)) / 3600.0)::numeric, 2);

  update public.staff_attendance_records
  set check_out_at = v_now,
      working_hours = v_hours,
      notes = coalesce(nullif(trim(p_notes), ''), notes),
      device_metadata = coalesce(device_metadata, '{}'::jsonb) || coalesce(p_device_metadata, '{}'::jsonb),
      updated_at = v_now
  where id = v_record.id;
end;
$$;

revoke all on function public.staff_clock_out(uuid, uuid, text, jsonb) from public, anon;
grant execute on function public.staff_clock_out(uuid, uuid, text, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 11. RPC: correct_staff_attendance (Owner / Admin Attendance Correction)
-- ---------------------------------------------------------------------------

create or replace function public.correct_staff_attendance(
  p_org_id uuid,
  p_record_id uuid,
  p_check_in_at timestamptz,
  p_check_out_at timestamptz,
  p_status text,
  p_reason text,
  p_notes text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rec public.staff_attendance_records%rowtype;
  v_status text;
  v_hours numeric(6, 2);
  v_reason text;
begin
  if auth.uid() is null then
    raise exception 'not authenticated';
  end if;

  perform public.require_org_permission(p_org_id, 'attendance.manage');

  v_reason := nullif(trim(p_reason), '');
  if v_reason is null then
    raise exception 'correction reason is required';
  end if;

  select * into v_rec
  from public.staff_attendance_records
  where id = p_record_id
    and organization_id = p_org_id
  for update;

  if v_rec.id is null then
    raise exception 'staff attendance record not found';
  end if;

  if not public.user_has_branch_access(p_org_id, v_rec.branch_id) then
    raise exception 'insufficient branch privileges';
  end if;

  v_status := coalesce(nullif(lower(trim(p_status)), ''), v_rec.status);
  if v_status not in ('present', 'late', 'half_day', 'absent', 'on_leave') then
    raise exception 'invalid attendance status';
  end if;

  if p_check_in_at is null then
    raise exception 'check-in time is required';
  end if;

  if p_check_out_at is not null and p_check_out_at < p_check_in_at then
    raise exception 'check-out cannot be before check-in';
  end if;

  if p_check_out_at is not null then
    v_hours := round((extract(epoch from (p_check_out_at - p_check_in_at)) / 3600.0)::numeric, 2);
  else
    v_hours := null;
  end if;

  update public.staff_attendance_records
  set check_in_at = p_check_in_at,
      check_out_at = p_check_out_at,
      status = v_status,
      working_hours = v_hours,
      correction_reason = v_reason,
      corrected_by = auth.uid(),
      corrected_at = statement_timestamp(),
      notes = coalesce(nullif(trim(p_notes), ''), notes),
      updated_at = statement_timestamp()
  where id = p_record_id;
end;
$$;

revoke all on function public.correct_staff_attendance(uuid, uuid, timestamptz, timestamptz, text, text, text) from public, anon;
grant execute on function public.correct_staff_attendance(uuid, uuid, timestamptz, timestamptz, text, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 12. RPC: admin_record_staff_attendance (Manual Entry by Authorized Staff)
-- ---------------------------------------------------------------------------

create or replace function public.admin_record_staff_attendance(
  p_org_id uuid,
  p_branch_id uuid,
  p_user_id uuid,
  p_check_in_at timestamptz,
  p_check_out_at timestamptz default null,
  p_status text default 'present',
  p_notes text default null,
  p_reason text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_member_id uuid;
  v_trainer_id uuid;
  v_status text;
  v_hours numeric(6, 2);
  v_record_id uuid;
  v_now timestamptz;
begin
  if auth.uid() is null then
    raise exception 'not authenticated';
  end if;

  perform public.require_org_permission(p_org_id, 'attendance.manage');
  perform public.require_branch_in_org(p_org_id, p_branch_id);

  if not public.user_has_branch_access(p_org_id, p_branch_id) then
    raise exception 'insufficient branch privileges';
  end if;

  select m.id into v_member_id
  from public.organization_members m
  where m.organization_id = p_org_id
    and m.user_id = p_user_id
    and m.status = 'active';

  if v_member_id is null then
    raise exception 'staff member not found in organization';
  end if;

  select t.id into v_trainer_id
  from public.trainers t
  where t.organization_id = p_org_id
    and t.user_id = p_user_id
  limit 1;

  v_status := coalesce(nullif(lower(trim(p_status)), ''), 'present');
  if v_status not in ('present', 'late', 'half_day', 'absent', 'on_leave') then
    raise exception 'invalid attendance status';
  end if;

  if p_check_in_at is null then
    raise exception 'check-in time is required';
  end if;

  if p_check_out_at is not null and p_check_out_at < p_check_in_at then
    raise exception 'check-out cannot be before check-in';
  end if;

  if p_check_out_at is not null then
    v_hours := round((extract(epoch from (p_check_out_at - p_check_in_at)) / 3600.0)::numeric, 2);
  end if;

  v_now := statement_timestamp();

  insert into public.staff_attendance_records (
    organization_id,
    branch_id,
    user_id,
    org_member_id,
    trainer_id,
    check_in_at,
    check_out_at,
    status,
    method,
    working_hours,
    notes,
    correction_reason,
    corrected_by,
    corrected_at,
    created_at,
    updated_at
  ) values (
    p_org_id,
    p_branch_id,
    p_user_id,
    v_member_id,
    v_trainer_id,
    p_check_in_at,
    p_check_out_at,
    v_status,
    'manual',
    v_hours,
    nullif(trim(p_notes), ''),
    nullif(trim(p_reason), ''),
    case when p_reason is not null then auth.uid() else null end,
    case when p_reason is not null then v_now else null end,
    v_now,
    v_now
  )
  returning id into v_record_id;

  return v_record_id;
end;
$$;

revoke all on function public.admin_record_staff_attendance(uuid, uuid, uuid, timestamptz, timestamptz, text, text, text) from public, anon;
grant execute on function public.admin_record_staff_attendance(uuid, uuid, uuid, timestamptz, timestamptz, text, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 13. RPC: get_daily_attendance_summary (Real Database Analytics & Permission-Gated)
-- ---------------------------------------------------------------------------

create or replace function public.get_daily_attendance_summary(
  p_org_id uuid,
  p_branch_id uuid default null,
  p_date date default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_date date;
  v_start timestamptz;
  v_end timestamptz;
  v_members_today integer := 0;
  v_members_open integer := 0;
  v_staff_today integer := 0;
  v_staff_open integer := 0;
  v_staff_hours numeric(8, 2) := 0;
  v_org_tz text := 'Asia/Kolkata';
begin
  if auth.uid() is null then
    raise exception 'not authenticated';
  end if;

  if not public.is_org_member(p_org_id) then
    raise exception 'not an organization member';
  end if;

  -- Strictly reject member role: members must never access staff attendance KPIs
  if public.current_org_role_slug(p_org_id) = 'member' then
    raise exception 'access denied: members cannot view attendance summary KPIs';
  end if;

  -- Require attendance.view or attendance.manage permission
  if not (
    public.user_has_permission(p_org_id, 'attendance.view')
    or public.user_has_permission(p_org_id, 'attendance.manage')
  ) then
    raise exception 'insufficient attendance privileges';
  end if;

  -- Branch Isolation & Access Validation:
  if p_branch_id is not null then
    perform public.require_branch_in_org(p_org_id, p_branch_id);
    if not public.user_has_branch_access(p_org_id, p_branch_id) then
      raise exception 'insufficient branch privileges';
    end if;
  else
    -- When p_branch_id is NULL, allow organization-wide KPIs only if caller has
    -- explicit organization-wide authority or access to every relevant active branch
    if not exists (
      select 1
      from public.organization_members m
      where m.organization_id = p_org_id
        and m.user_id = auth.uid()
        and m.status = 'active'
        and (
          m.access_all_branches
          or not exists (
            select 1
            from public.branches b
            where b.organization_id = p_org_id
              and b.status = 'active'
              and not exists (
                select 1
                from public.member_branches mb
                where mb.member_id = m.id
                  and mb.branch_id = b.id
              )
          )
        )
    ) then
      raise exception 'insufficient privileges: organization-wide attendance summary requires access to all branches';
    end if;
  end if;

  -- Resolve organization timezone safely without inventing non-existent columns
  select coalesce(
    (select setting_value ->> 'timezone' from public.organization_settings where organization_id = p_org_id and setting_key = 'general'),
    (select timezone from public.organizations where id = p_org_id),
    'Asia/Kolkata'
  ) into v_org_tz;

  v_date := coalesce(p_date, (timezone(v_org_tz, statement_timestamp()))::date);
  v_start := timezone(v_org_tz, v_date::timestamp);
  v_end := timezone(v_org_tz, (v_date + 1)::timestamp);

  -- 1. Member check-ins count today
  select count(distinct member_id) into v_members_today
  from public.attendance_records
  where organization_id = p_org_id
    and check_in_at >= v_start
    and check_in_at < v_end
    and (p_branch_id is null or branch_id = p_branch_id);

  -- 2. Members currently in gym (open check-in)
  select count(*) into v_members_open
  from public.attendance_records
  where organization_id = p_org_id
    and check_out_at is null
    and (p_branch_id is null or branch_id = p_branch_id);

  -- 3. Staff count today
  select count(distinct user_id), coalesce(sum(working_hours), 0)
  into v_staff_today, v_staff_hours
  from public.staff_attendance_records
  where organization_id = p_org_id
    and check_in_at >= v_start
    and check_in_at < v_end
    and (p_branch_id is null or branch_id = p_branch_id);

  -- 4. Staff currently on duty (open shift)
  select count(*) into v_staff_open
  from public.staff_attendance_records
  where organization_id = p_org_id
    and check_out_at is null
    and (p_branch_id is null or branch_id = p_branch_id);

  return jsonb_build_object(
    'date', v_date,
    'members_today', v_members_today,
    'members_currently_in_gym', v_members_open,
    'staff_today', v_staff_today,
    'staff_on_duty', v_staff_open,
    'staff_total_hours', v_staff_hours
  );
end;
$$;

revoke all on function public.get_daily_attendance_summary(uuid, uuid, date) from public, anon;
grant execute on function public.get_daily_attendance_summary(uuid, uuid, date) to authenticated;

-- ---------------------------------------------------------------------------
-- 14. RPC: get_member_attendance_stats (Member Portal Streak & Rates with Row Isolation & Accurate Percentage)
-- ---------------------------------------------------------------------------

create or replace function public.get_member_attendance_stats(
  p_org_id uuid,
  p_member_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_target_member_id uuid;
  v_member_branch_id uuid;
  v_role text;
  v_month_start date;
  v_month_end date;
  v_effective_month_end date;
  v_total_visits integer := 0;
  v_month_visits integer := 0;
  v_month_days_present integer := 0;
  v_distinct_dates date[];
  v_current_streak integer := 0;
  v_prev_date date;
  v_d date;
  v_today date;
  v_attendance_pct numeric(5, 1) := 0;
  v_active_membership_start date;
  v_active_membership_end date;
  v_membership_id uuid;
  v_eligible_start date;
  v_eligible_end date;
  v_eligible_days integer := 0;
  v_days_in_month integer;
  v_org_tz text := 'Asia/Kolkata';
begin
  if auth.uid() is null then
    raise exception 'not authenticated';
  end if;

  if not public.is_org_member(p_org_id) then
    raise exception 'not an organization member';
  end if;

  v_role := public.current_org_role_slug(p_org_id);
  if v_role = 'member' then
    v_target_member_id := public.linked_gym_member_id(p_org_id);
    if v_target_member_id is null then
      raise exception 'no linked member profile found';
    end if;
    if p_member_id is not null and p_member_id <> v_target_member_id then
      raise exception 'access denied: members can only view their own attendance stats';
    end if;
  elsif v_role = 'trainer' then
    v_target_member_id := p_member_id;
    if v_target_member_id is null then
      raise exception 'member_id is required';
    end if;

    -- TRAINER PRIVACY: Trainer access must verify can_view_member_data (active trainer_assignments)
    -- Branch permission alone must not grant Trainers access to every member in that branch!
    if not public.can_view_member_data(p_org_id, v_target_member_id) then
      raise exception 'access denied: trainer can only view assigned active members';
    end if;

    select branch_id into v_member_branch_id
    from public.gym_members
    where id = v_target_member_id
      and organization_id = p_org_id;

    if v_member_branch_id is null then
      raise exception 'member not found in organization';
    end if;

    if not public.user_has_branch_access(p_org_id, v_member_branch_id) then
      raise exception 'insufficient branch privileges for member branch';
    end if;
  else
    -- Owner / Admin / Authorized Manager must have attendance.view or attendance.manage permission
    if not (
      public.user_has_permission(p_org_id, 'attendance.view')
      or public.user_has_permission(p_org_id, 'attendance.manage')
    ) then
      raise exception 'insufficient attendance privileges';
    end if;

    v_target_member_id := p_member_id;
    if v_target_member_id is null then
      raise exception 'member_id is required';
    end if;

    -- Validate member exists in org and caller has branch access
    select branch_id into v_member_branch_id
    from public.gym_members
    where id = v_target_member_id
      and organization_id = p_org_id;

    if v_member_branch_id is null then
      raise exception 'member not found in organization';
    end if;

    if not public.user_has_branch_access(p_org_id, v_member_branch_id) then
      raise exception 'insufficient branch privileges for member branch';
    end if;
  end if;

  -- Resolve organization timezone safely without inventing non-existent columns
  select coalesce(
    (select setting_value ->> 'timezone' from public.organization_settings where organization_id = p_org_id and setting_key = 'general'),
    (select timezone from public.organizations where id = p_org_id),
    'Asia/Kolkata'
  ) into v_org_tz;

  v_today := (timezone(v_org_tz, statement_timestamp()))::date;
  v_month_start := (date_trunc('month', v_today))::date;
  v_month_end := (date_trunc('month', v_today) + interval '1 month - 1 day')::date;
  v_days_in_month := extract(day from v_month_end)::integer;

  -- Exclude future dates from elapsed days in current month
  v_effective_month_end := least(v_month_end, v_today);

  -- Total visits all-time
  select count(*) into v_total_visits
  from public.attendance_records
  where organization_id = p_org_id
    and member_id = v_target_member_id;

  -- Month visits (count of visits and distinct days visited in the selected month up to today)
  select count(*), count(distinct (timezone(v_org_tz, check_in_at))::date)
  into v_month_visits, v_month_days_present
  from public.attendance_records
  where organization_id = p_org_id
    and member_id = v_target_member_id
    and (timezone(v_org_tz, check_in_at))::date >= v_month_start
    and (timezone(v_org_tz, check_in_at))::date <= v_effective_month_end;

  -- Current streak calculation
  select array_agg(d order by d desc) into v_distinct_dates
  from (
    select distinct (timezone(v_org_tz, check_in_at))::date as d
    from public.attendance_records
    where organization_id = p_org_id
      and member_id = v_target_member_id
      and (timezone(v_org_tz, check_in_at))::date <= v_today
  ) sub;

  if v_distinct_dates is not null and array_length(v_distinct_dates, 1) > 0 then
    if v_distinct_dates[1] = v_today or v_distinct_dates[1] = (v_today - 1) then
      v_current_streak := 1;
      v_prev_date := v_distinct_dates[1];

      for i in 2..array_length(v_distinct_dates, 1) loop
        v_d := v_distinct_dates[i];
        if v_prev_date - v_d = 1 then
          v_current_streak := v_current_streak + 1;
          v_prev_date := v_d;
        else
          exit;
        end if;
      end loop;
    end if;
  end if;

  -- Active membership duration for monthly attendance percentage:
  -- Respect actual membership start/end dates, exclude future and pre-membership days,
  -- and exclude freeze dates consistently.
  select m.id, m.start_date, m.end_date
  into v_membership_id, v_active_membership_start, v_active_membership_end
  from public.memberships m
  where m.member_id = v_target_member_id
    and m.organization_id = p_org_id
    and m.status in ('active', 'expired', 'completed')
    and m.start_date <= v_effective_month_end
    and m.end_date >= v_month_start
  order by case when m.status = 'active' then 1 else 2 end asc, m.end_date desc
  limit 1;

  if v_active_membership_start is not null and v_active_membership_end is not null then
    v_eligible_start := greatest(v_month_start, v_active_membership_start);
    v_eligible_end := least(v_effective_month_end, v_active_membership_end);

    if v_eligible_start <= v_eligible_end then
      -- Count eligible elapsed days excluding active membership freezes
      select count(*) into v_eligible_days
      from generate_series(v_eligible_start, v_eligible_end, interval '1 day') as s(day)
      where not exists (
        select 1
        from public.membership_freezes f
        where f.membership_id = v_membership_id
          and f.start_date <= s.day::date
          and f.end_date >= s.day::date
      );
    end if;
  end if;

  if v_eligible_days > 0 then
    v_attendance_pct := round(((least(v_month_days_present, v_eligible_days)::numeric / v_eligible_days::numeric) * 100.0), 1);
  else
    v_attendance_pct := 0;
  end if;

  return jsonb_build_object(
    'total_visits', v_total_visits,
    'month_visits', v_month_visits,
    'month_days_present', v_month_days_present,
    'current_streak', v_current_streak,
    'attendance_percentage', v_attendance_pct,
    'eligible_days', v_eligible_days,
    'days_in_month', v_days_in_month
  );
end;
$$;

revoke all on function public.get_member_attendance_stats(uuid, uuid) from public, anon;
grant execute on function public.get_member_attendance_stats(uuid, uuid) to authenticated;
