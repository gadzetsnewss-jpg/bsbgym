-- =============================================================================
-- 20261201000048_qr_attendance_systems.sql
-- Additive migration for:
--   1. Smart Member Self Check-in (short-lived 30s single-use Reception Kiosk QR)
--   2. Receptionist Digital Member Pass Scanner (atomic mpt_ verification + audit)
-- Both methods write to the existing authoritative public.attendance_records table
-- and enforce identical membership, freeze, branch, and duplicate rules.
-- =============================================================================

create table if not exists public.qr_kiosk_challenges (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  nonce_hash text not null,
  created_by uuid not null references auth.users(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default statement_timestamp()
);

create unique index if not exists idx_qr_kiosk_challenges_nonce_hash
  on public.qr_kiosk_challenges (nonce_hash);

create index if not exists idx_qr_kiosk_challenges_org_branch_exp
  on public.qr_kiosk_challenges (organization_id, branch_id, expires_at desc);

alter table public.qr_kiosk_challenges enable row level security;

revoke all on table public.qr_kiosk_challenges from public, anon, authenticated;

-- Per-member redemption table: allows multiple different members to scan the same
-- active 30-second reception QR while preventing any single member from replaying it.
create table if not exists public.qr_kiosk_redemptions (
  id uuid primary key default gen_random_uuid(),
  challenge_id uuid not null references public.qr_kiosk_challenges(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  member_id uuid not null references public.gym_members(id) on delete cascade,
  attendance_record_id uuid not null references public.attendance_records(id) on delete cascade,
  redeemed_at timestamptz not null default statement_timestamp(),
  constraint uq_qr_kiosk_redemption_per_user unique (challenge_id, user_id)
);

create index if not exists idx_qr_kiosk_redemptions_org_member
  on public.qr_kiosk_redemptions (organization_id, member_id, redeemed_at desc);

alter table public.qr_kiosk_redemptions enable row level security;

revoke all on table public.qr_kiosk_redemptions from public, anon, authenticated;

-- =============================================================================
-- 1. RPC: issue_qr_kiosk_challenge (Authorized Staff / Owner / Reception)
-- =============================================================================
create or replace function public.issue_qr_kiosk_challenge(
  p_org_id uuid,
  p_branch_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_caller_role text;
  v_now timestamptz := statement_timestamp();
  v_expires_at timestamptz := v_now + interval '30 seconds';
  v_token text;
  v_nonce_hash text;
  v_challenge_id uuid;
  v_branch_name text;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;

  if not public.is_org_member(p_org_id) then
    raise exception 'not an organization member' using errcode = '42501';
  end if;

  v_caller_role := public.current_org_role_slug(p_org_id);
  if v_caller_role = 'member' then
    raise exception 'access denied: members cannot issue kiosk QR challenges' using errcode = '42501';
  end if;

  if not (
    public.user_has_permission(p_org_id, 'attendance.create')
    or public.user_has_permission(p_org_id, 'attendance.manage')
  ) then
    raise exception 'insufficient attendance privileges' using errcode = '42501';
  end if;

  perform public.require_branch_in_org(p_org_id, p_branch_id);
  if not public.user_has_branch_access(p_org_id, p_branch_id) then
    raise exception 'insufficient branch privileges' using errcode = '42501';
  end if;

  select name into v_branch_name
  from public.branches
  where id = p_branch_id and organization_id = p_org_id;

  -- Prune stale expired challenges older than 5 minutes (only if no redemptions reference them)
  delete from public.qr_kiosk_challenges c
  where c.organization_id = p_org_id
    and c.branch_id = p_branch_id
    and c.expires_at < (v_now - interval '5 minutes')
    and not exists (
      select 1 from public.qr_kiosk_redemptions r where r.challenge_id = c.id
    );

  v_token := 'qkc_' || encode(extensions.gen_random_bytes(24), 'hex');
  v_nonce_hash := encode(extensions.digest(v_token, 'sha256'), 'hex');

  insert into public.qr_kiosk_challenges (
    organization_id, branch_id, nonce_hash, created_by, expires_at
  ) values (
    p_org_id, p_branch_id, v_nonce_hash, v_uid, v_expires_at
  )
  returning id into v_challenge_id;

  return jsonb_build_object(
    'challengeId', v_challenge_id,
    'token', v_token,
    'expiresAt', v_expires_at,
    'ttlSeconds', 30,
    'branchId', p_branch_id,
    'branchName', coalesce(v_branch_name, 'Branch')
  );
end;
$$;

revoke all on function public.issue_qr_kiosk_challenge(uuid, uuid) from public, anon;
grant execute on function public.issue_qr_kiosk_challenge(uuid, uuid) to authenticated;

-- =============================================================================
-- 2. RPC: member_self_checkin_with_qr (Authenticated Member Self Check-in)
-- =============================================================================
create or replace function public.member_self_checkin_with_qr(
  p_token text,
  p_latitude double precision default null,
  p_longitude double precision default null,
  p_accuracy_m double precision default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_clean_token text := trim(coalesce(p_token, ''));
  v_now timestamptz := statement_timestamp();
  v_nonce_hash text;
  v_challenge public.qr_kiosk_challenges%rowtype;
  v_member public.gym_members%rowtype;
  v_branch_name text;
  v_org_tz text := 'Asia/Kolkata';
  v_check_date date;
  v_membership_status text;
  v_record_id uuid;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;

  if v_clean_token like 'mpt_%' then
    raise exception 'Wrong QR type: this is a Member Digital Pass. Please scan the gym Reception QR.' using errcode = '22023';
  end if;

  if v_clean_token = '' or v_clean_token not like 'qkc_%' then
    raise exception 'Invalid gym QR code' using errcode = '22023';
  end if;

  v_nonce_hash := encode(extensions.digest(v_clean_token, 'sha256'), 'hex');

  -- Look up shared reception kiosk challenge (do NOT globally consume or lock exclusively
  -- so multiple distinct members can redeem the same active 30s QR concurrently)
  select * into v_challenge
  from public.qr_kiosk_challenges
  where nonce_hash = v_nonce_hash;

  if not found then
    raise exception 'Invalid gym QR code' using errcode = '22023';
  end if;

  if v_challenge.expires_at <= v_now then
    raise exception 'QR code expired. Please scan the latest QR on the reception screen.' using errcode = '22023';
  end if;

  if not public.is_org_member(v_challenge.organization_id) then
    raise exception 'Not an active member of this gym organization' using errcode = '42501';
  end if;

  -- Resolve member strictly from authenticated auth.uid() and lock row to prevent concurrent duplicate check-in
  select * into v_member
  from public.gym_members
  where organization_id = v_challenge.organization_id
    and user_id = v_uid
  for update;

  if v_member.id is null then
    raise exception 'No gym member profile linked to your account' using errcode = '42501';
  end if;

  -- Per-member replay guard (backed by uq_qr_kiosk_redemption_per_user unique constraint)
  if exists (
    select 1 from public.qr_kiosk_redemptions r
    where r.challenge_id = v_challenge.id
      and r.user_id = v_uid
  ) then
    raise exception 'This QR code has already been used by your account.' using errcode = '22023';
  end if;

  if v_member.branch_id <> v_challenge.branch_id then
    raise exception 'Cross-branch QR rejected: this QR belongs to another branch' using errcode = '42501';
  end if;

  if v_member.status = 'suspended' then
    raise exception 'member account is suspended' using errcode = '42501';
  elsif v_member.status = 'inactive' then
    raise exception 'member account is inactive' using errcode = '42501';
  elsif v_member.status <> 'active' then
    raise exception 'member is not active' using errcode = '42501';
  end if;

  select coalesce(
    (select setting_value ->> 'timezone' from public.organization_settings where organization_id = v_challenge.organization_id and setting_key = 'general'),
    (select timezone from public.organizations where id = v_challenge.organization_id),
    'Asia/Kolkata'
  ) into v_org_tz;

  v_check_date := (timezone(v_org_tz, v_now))::date;

  -- Prevent duplicate open check-in
  if exists (
    select 1 from public.attendance_records r
    where r.member_id = v_member.id
      and r.organization_id = v_challenge.organization_id
      and r.check_out_at is null
  ) then
    raise exception 'member already has an open check-in' using errcode = '22023';
  end if;

  -- Active membership validation (same rules as create_attendance_record)
  select m.status into v_membership_status
  from public.memberships m
  where m.member_id = v_member.id
    and m.organization_id = v_challenge.organization_id
  order by
    case when m.status = 'active' and m.start_date <= v_check_date and m.end_date >= v_check_date then 1
         when m.status = 'active' then 2
         when m.status = 'pending' then 3
         when m.status = 'expired' then 4
         else 5 end asc,
    m.end_date desc
  limit 1;

  if v_membership_status is null then
    raise exception 'member does not have an active membership' using errcode = '42501';
  elsif v_membership_status = 'pending' then
    raise exception 'membership is pending activation or payment' using errcode = '42501';
  elsif v_membership_status = 'cancelled' then
    raise exception 'membership is cancelled' using errcode = '42501';
  end if;

  if not exists (
    select 1 from public.memberships m
    where m.member_id = v_member.id
      and m.organization_id = v_challenge.organization_id
      and m.status = 'active'
      and m.start_date <= v_check_date
      and m.end_date >= v_check_date
  ) then
    raise exception 'member does not have an active membership' using errcode = '42501';
  end if;

  -- Freeze validation
  if exists (
    select 1
    from public.membership_freezes f
    join public.memberships m on m.id = f.membership_id
    where m.member_id = v_member.id
      and m.organization_id = v_challenge.organization_id
      and f.start_date <= v_check_date
      and f.end_date >= v_check_date
  ) then
    raise exception 'check-in is not allowed during a membership freeze' using errcode = '42501';
  end if;

  -- Insert authoritative attendance record
  insert into public.attendance_records (
    organization_id, branch_id, member_id, check_in_at, method, notes, created_by
  ) values (
    v_challenge.organization_id,
    v_challenge.branch_id,
    v_member.id,
    v_now,
    'qr',
    'Smart QR Self Check-in',
    v_uid
  )
  returning id into v_record_id;

  -- Record per-member redemption atomically (unique (challenge_id, user_id));
  -- never globally consume the kiosk challenge for other members
  begin
    insert into public.qr_kiosk_redemptions (
      challenge_id, organization_id, branch_id, user_id, member_id, attendance_record_id
    ) values (
      v_challenge.id, v_challenge.organization_id, v_challenge.branch_id, v_uid, v_member.id, v_record_id
    );
  exception when unique_violation then
    raise exception 'This QR code has already been used by your account.' using errcode = '22023';
  end;

  -- Invalidate any active member pass tokens on check-in
  update public.member_pass_tokens
  set used_at = v_now
  where organization_id = v_challenge.organization_id
    and member_id = v_member.id
    and used_at is null
    and revoked_at is null;

  insert into public.audit_logs (
    organization_id, actor_id, action, target_type, target_id, metadata
  ) values (
    v_challenge.organization_id,
    v_uid,
    'attendance.qr_self_checkin',
    'attendance_record',
    v_record_id,
    jsonb_build_object(
      'member_id', v_member.id,
      'branch_id', v_challenge.branch_id,
      'challenge_id', v_challenge.id,
      'has_gps_signal', (p_latitude is not null and p_longitude is not null),
      'gps_accuracy_m', p_accuracy_m
    )
  );

  select name into v_branch_name
  from public.branches
  where id = v_challenge.branch_id and organization_id = v_challenge.organization_id;

  return jsonb_build_object(
    'status', 'checked_in',
    'attendanceId', v_record_id,
    'branchId', v_challenge.branch_id,
    'branchName', coalesce(v_branch_name, 'Branch'),
    'checkInAt', v_now,
    'method', 'qr',
    'memberName', v_member.full_name
  );
end;
$$;

revoke all on function public.member_self_checkin_with_qr(text, double precision, double precision, double precision) from public, anon;
grant execute on function public.member_self_checkin_with_qr(text, double precision, double precision, double precision) to authenticated;

-- =============================================================================
-- 3. RPC: staff_checkin_member_pass (Receptionist Digital Member Pass Scanner)
-- =============================================================================
create or replace function public.staff_checkin_member_pass(
  p_org_id uuid,
  p_branch_id uuid,
  p_pass_token text,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_caller_role text;
  v_clean_token text := trim(coalesce(p_pass_token, ''));
  v_now timestamptz := statement_timestamp();
  v_member_id uuid;
  v_locked_member public.gym_members%rowtype;
  v_pass public.member_pass_tokens%rowtype;
  v_record_id uuid;
  v_member record;
  v_membership record;
  v_branch_name text;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;

  if not public.is_org_member(p_org_id) then
    raise exception 'not an organization member' using errcode = '42501';
  end if;

  v_caller_role := public.current_org_role_slug(p_org_id);
  if v_caller_role = 'member' then
    raise exception 'access denied: members cannot use the receptionist scanner' using errcode = '42501';
  end if;

  -- Reconciled with delegated create_attendance_record(): require attendance.create
  -- (all authorized Receptionist/Manager/Owner roles hold attendance.create).
  perform public.require_org_permission(p_org_id, 'attendance.create');

  perform public.require_branch_in_org(p_org_id, p_branch_id);
  if not public.user_has_branch_access(p_org_id, p_branch_id) then
    raise exception 'insufficient branch privileges' using errcode = '42501';
  end if;

  if v_clean_token like 'qkc_%' then
    raise exception 'Wrong QR type: this is a Reception Kiosk QR. Please scan the Member Digital Pass.' using errcode = '22023';
  end if;

  if v_clean_token = '' or v_clean_token not like 'mpt_%' then
    raise exception 'Invalid Member Digital Pass token' using errcode = '22023';
  end if;

  -- Step 1: Resolve member_id from token WITHOUT locking (prevents lock-order inversion)
  select member_id into v_member_id
  from public.member_pass_tokens
  where organization_id = p_org_id
    and token = v_clean_token;

  if v_member_id is null then
    raise exception 'Invalid, expired, or already used Member Digital Pass' using errcode = '22023';
  end if;

  -- Step 2: Lock gym_members FIRST (matches member_self_checkin_with_qr & create_attendance_record)
  select * into v_locked_member
  from public.gym_members
  where id = v_member_id
    and organization_id = p_org_id
  for update;

  if v_locked_member.id is null then
    raise exception 'member not found' using errcode = '42501';
  end if;

  -- Explicit branch isolation check before token consumption / attendance creation
  if v_locked_member.branch_id <> p_branch_id then
    raise exception 'Cross-branch Member Pass rejected: member does not belong to this branch' using errcode = '42501';
  end if;

  -- Step 3: Lock and revalidate member_pass_tokens SECOND
  select * into v_pass
  from public.member_pass_tokens
  where organization_id = p_org_id
    and token = v_clean_token
    and member_id = v_locked_member.id
  for update;

  if not found or v_pass.revoked_at is not null or v_pass.used_at is not null or v_pass.expires_at <= v_now then
    raise exception 'Invalid, expired, or already used Member Digital Pass' using errcode = '22023';
  end if;

  -- Delegate to existing authoritative create_attendance_record RPC
  v_record_id := public.create_attendance_record(
    p_org_id,
    p_branch_id,
    v_locked_member.id,
    null,
    'qr',
    coalesce(nullif(trim(p_notes), ''), 'Receptionist Digital Pass Scan')
  );

  insert into public.audit_logs (
    organization_id, actor_id, action, target_type, target_id, metadata
  ) values (
    p_org_id,
    v_uid,
    'attendance.member_pass_checkin',
    'attendance_record',
    v_record_id,
    jsonb_build_object(
      'member_id', v_pass.member_id,
      'branch_id', p_branch_id,
      'pass_token_id', v_pass.id
    )
  );

  select id, code, full_name, photo_url, status
  into v_member
  from public.gym_members
  where id = v_pass.member_id and organization_id = p_org_id;

  select mp.name as plan_name, m.status, m.end_date
  into v_membership
  from public.memberships m
  left join public.membership_plans mp on mp.id = m.plan_id
  where m.member_id = v_pass.member_id
    and m.organization_id = p_org_id
  order by m.end_date desc
  limit 1;

  select name into v_branch_name
  from public.branches
  where id = p_branch_id and organization_id = p_org_id;

  return jsonb_build_object(
    'status', 'checked_in',
    'attendanceId', v_record_id,
    'checkInAt', v_now,
    'branchId', p_branch_id,
    'branchName', coalesce(v_branch_name, 'Branch'),
    'member', jsonb_build_object(
      'id', v_member.id,
      'code', v_member.code,
      'fullName', v_member.full_name,
      'photoUrl', v_member.photo_url,
      'status', v_member.status
    ),
    'membership', jsonb_build_object(
      'planName', v_membership.plan_name,
      'status', v_membership.status,
      'endDate', v_membership.end_date
    )
  );
end;
$$;

revoke all on function public.staff_checkin_member_pass(uuid, uuid, text, text) from public, anon;
grant execute on function public.staff_checkin_member_pass(uuid, uuid, text, text) to authenticated;
