-- ============================================================================
-- Migration 00047: Automatic Gym Gate Attendance (Geofencing + BLE + Shifts)
--
-- Forward-only, additive migration building on 00046_complete_attendance_management.
-- Preserves all existing Member/Trainer PWA flows, QR check-in, and RPCs.
--
-- Security & Logic Guarantees:
--   1. Verified public.membership_freezes joined through public.memberships.
--   2. Explicit REVOKE ALL FROM PUBLIC, anon on every function; minimal GRANTs.
--   3. Per-event HMAC-SHA256 gateway proof (timestamp ±120s + one-time nonce +
--      canonical payload binding) OR user-bound single-use server challenge
--      issued strictly by an active gate gateway. Static secrets cannot be
--      replayed. Unsupported eddystone_eid is disabled.
--   4. Column-level SELECT on branch_gate_gateways so gateway_signing_secret
--      is never readable by any client SELECT.
--   5. Trainer branch isolation: open shift branch_id must match p_branch_id;
--      cross-branch entry/exit/return is rejected. Return without open shift
--      is rejected. Dwell thresholds are enforced.
--   6. Payroll & interval safety: trainers can self-classify only their own
--      OPEN interval; closed intervals require attendance.manage + reason;
--      finalized payroll shifts cannot be altered; unclassified long absences
--      are deducted and flagged needs_manager_review = true.
--   7. Concurrent cron safety: FOR UPDATE OF tsi SKIP LOCKED prevents duplicate
--      escalation notifications across overlapping cron workers.
--
-- DO NOT EXECUTE AUTOMATICALLY IN PRODUCTION.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Table: public.branch_gate_configs
-- ---------------------------------------------------------------------------

create table if not exists public.branch_gate_configs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  branch_id uuid not null,
  auto_attendance_enabled boolean not null default false,
  gate_label text not null default 'Main Entrance',
  latitude numeric(10, 7),
  longitude numeric(10, 7),
  geofence_radius_m integer not null default 100
    check (geofence_radius_m between 25 and 1000),
  entry_dwell_seconds integer not null default 15
    check (entry_dwell_seconds between 0 and 300),
  exit_dwell_seconds integer not null default 45
    check (exit_dwell_seconds between 0 and 600),
  max_accuracy_m integer not null default 50
    check (max_accuracy_m between 5 and 250),
  require_ble_for_entry boolean not null default true,
  require_ble_or_direction_for_exit boolean not null default true,
  test_mode boolean not null default false,
  trainer_short_exit_grace_minutes integer not null default 15
    check (trainer_short_exit_grace_minutes between 1 and 120),
  trainer_long_exit_alert_minutes integer not null default 30
    check (trainer_long_exit_alert_minutes between 5 and 480),
  trainer_deduct_break_from_hours boolean not null default true,
  trainer_count_official_work_in_hours boolean not null default true,
  trainer_escalate_to_manager boolean not null default true,
  trainer_allow_self_classification boolean not null default true,
  last_detection_at timestamptz,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default statement_timestamp(),
  updated_at timestamptz not null default statement_timestamp(),
  unique (organization_id, branch_id)
);

alter table public.branch_gate_configs drop constraint if exists branch_gate_configs_branch_org_fkey;
alter table public.branch_gate_configs add constraint branch_gate_configs_branch_org_fkey
  foreign key (organization_id, branch_id) references public.branches(organization_id, id) on delete cascade;

create index if not exists branch_gate_configs_org_idx
  on public.branch_gate_configs(organization_id, branch_id);

alter table public.branch_gate_configs enable row level security;

drop policy if exists "branch gate configs select policy" on public.branch_gate_configs;
create policy "branch gate configs select policy"
  on public.branch_gate_configs for select
  to authenticated
  using (
    public.is_org_member(organization_id)
    and public.user_has_branch_access(organization_id, branch_id)
  );

-- ---------------------------------------------------------------------------
-- 2. Table: public.branch_gate_beacons
-- ---------------------------------------------------------------------------

create table if not exists public.branch_gate_beacons (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  branch_id uuid not null,
  gate_config_id uuid not null references public.branch_gate_configs(id) on delete cascade,
  label text not null,
  zone text not null default 'gate'
    check (zone in ('outside', 'gate', 'inside')),
  protocol text not null default 'ibeacon'
    check (protocol in ('ibeacon', 'eddystone_uid', 'altbeacon')),
  beacon_uuid text not null,
  major integer check (major is null or (major between 0 and 65535)),
  minor integer check (minor is null or (minor between 0 and 65535)),
  rssi_threshold integer not null default -78
    check (rssi_threshold between -110 and -20),
  is_rotating_eid boolean not null default false
    check (is_rotating_eid = false),
  is_active boolean not null default true,
  last_seen_at timestamptz,
  last_rssi integer,
  created_at timestamptz not null default statement_timestamp(),
  updated_at timestamptz not null default statement_timestamp()
);

alter table public.branch_gate_beacons drop constraint if exists branch_gate_beacons_branch_org_fkey;
alter table public.branch_gate_beacons add constraint branch_gate_beacons_branch_org_fkey
  foreign key (organization_id, branch_id) references public.branches(organization_id, id) on delete cascade;

create unique index if not exists branch_gate_beacons_unique_hw_idx
  on public.branch_gate_beacons(
    organization_id,
    branch_id,
    lower(beacon_uuid),
    coalesce(major, -1),
    coalesce(minor, -1)
  );

create index if not exists branch_gate_beacons_gate_idx
  on public.branch_gate_beacons(gate_config_id, is_active);

alter table public.branch_gate_beacons enable row level security;

drop policy if exists "branch gate beacons select policy" on public.branch_gate_beacons;
create policy "branch gate beacons select policy"
  on public.branch_gate_beacons for select
  to authenticated
  using (
    public.is_org_member(organization_id)
    and public.user_has_branch_access(organization_id, branch_id)
  );

-- ---------------------------------------------------------------------------
-- 3. Gate Hardware Gateways, Replay Nonces & User-Bound Challenges
-- ---------------------------------------------------------------------------

create table if not exists public.branch_gate_gateways (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  branch_id uuid not null,
  label text not null,
  gateway_key_prefix text not null,
  gateway_signing_secret text not null,
  is_active boolean not null default true,
  last_seen_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default statement_timestamp(),
  updated_at timestamptz not null default statement_timestamp()
);

alter table public.branch_gate_gateways drop constraint if exists branch_gate_gateways_branch_org_fkey;
alter table public.branch_gate_gateways add constraint branch_gate_gateways_branch_org_fkey
  foreign key (organization_id, branch_id) references public.branches(organization_id, id) on delete cascade;

create index if not exists branch_gate_gateways_org_idx
  on public.branch_gate_gateways(organization_id, branch_id, is_active);

alter table public.branch_gate_gateways enable row level security;

-- Column-level privilege: never allow authenticated SELECT of gateway_signing_secret
revoke all on public.branch_gate_gateways from public, anon, authenticated;
grant select (
  id, organization_id, branch_id, label, gateway_key_prefix,
  is_active, last_seen_at, created_by, created_at, updated_at
) on public.branch_gate_gateways to authenticated;

drop policy if exists "branch gate gateways manage select policy" on public.branch_gate_gateways;
create policy "branch gate gateways manage select policy"
  on public.branch_gate_gateways for select
  to authenticated
  using (
    public.is_org_member(organization_id)
    and (
      public.user_has_permission(organization_id, 'attendance.manage')
      or public.user_has_permission(organization_id, 'branches.manage')
      or public.user_has_permission(organization_id, 'settings.manage')
    )
    and public.user_has_branch_access(organization_id, branch_id)
  );

create table if not exists public.gate_gateway_nonces (
  gateway_id uuid not null references public.branch_gate_gateways(id) on delete cascade,
  nonce text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default statement_timestamp(),
  primary key (gateway_id, nonce)
);

create index if not exists gate_gateway_nonces_exp_idx
  on public.gate_gateway_nonces(expires_at);

alter table public.gate_gateway_nonces enable row level security;
revoke all on public.gate_gateway_nonces from public, anon, authenticated;

create table if not exists public.gate_presence_challenges (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  branch_id uuid not null,
  beacon_id uuid not null references public.branch_gate_beacons(id) on delete cascade,
  gateway_id uuid not null references public.branch_gate_gateways(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  challenge_token_hash text not null unique,
  expected_direction text not null check (expected_direction in ('entry', 'exit', 'return')),
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default statement_timestamp()
);

alter table public.gate_presence_challenges drop constraint if exists gate_presence_challenges_branch_org_fkey;
alter table public.gate_presence_challenges add constraint gate_presence_challenges_branch_org_fkey
  foreign key (organization_id, branch_id) references public.branches(organization_id, id) on delete cascade;

create index if not exists gate_presence_challenges_lookup_idx
  on public.gate_presence_challenges(organization_id, branch_id, user_id, expires_at)
  where consumed_at is null;

alter table public.gate_presence_challenges enable row level security;
revoke all on public.gate_presence_challenges from public, anon, authenticated;

-- Persistent, atomic rate-limit store (shared across all serverless instances & direct RPCs)
create table if not exists public.gate_rate_limits (
  scope_key text primary key,
  window_start timestamptz not null,
  request_count integer not null default 1,
  updated_at timestamptz not null default statement_timestamp()
);

create index if not exists gate_rate_limits_updated_idx
  on public.gate_rate_limits(updated_at);

alter table public.gate_rate_limits enable row level security;
revoke all on public.gate_rate_limits from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Table: public.gate_attendance_events
-- ---------------------------------------------------------------------------

create table if not exists public.gate_attendance_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  branch_id uuid not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  actor_role text not null check (actor_role in ('member', 'trainer')),
  member_id uuid references public.gym_members(id) on delete set null,
  trainer_id uuid references public.trainers(id) on delete set null,
  beacon_id uuid references public.branch_gate_beacons(id) on delete set null,
  gateway_id uuid references public.branch_gate_gateways(id) on delete set null,
  challenge_id uuid references public.gate_presence_challenges(id) on delete set null,
  idempotency_key text not null,
  event_type text not null check (event_type in ('entry', 'exit', 'return', 'test_ping')),
  source text not null default 'native_geofence_ble'
    check (source in ('native_geofence_ble', 'hardware_gateway', 'manual_override', 'test_simulation')),
  gps_accuracy_m numeric(8, 2),
  distance_from_gate_m numeric(8, 2),
  ble_rssi integer,
  dwell_seconds integer,
  device_id text,
  is_test_mode boolean not null default false,
  status text not null check (status in ('accepted', 'rejected', 'duplicate', 'test_only')),
  rejection_reason text,
  attendance_record_id uuid references public.attendance_records(id) on delete set null,
  staff_attendance_record_id uuid references public.staff_attendance_records(id) on delete set null,
  event_occurred_at timestamptz,
  recorded_at timestamptz not null default statement_timestamp(),
  unique (organization_id, user_id, idempotency_key)
);

alter table public.gate_attendance_events drop constraint if exists gate_attendance_events_branch_org_fkey;
alter table public.gate_attendance_events add constraint gate_attendance_events_branch_org_fkey
  foreign key (organization_id, branch_id) references public.branches(organization_id, id) on delete cascade;

create index if not exists gate_attendance_events_user_idx
  on public.gate_attendance_events(organization_id, user_id, recorded_at desc);

create index if not exists gate_attendance_events_branch_idx
  on public.gate_attendance_events(organization_id, branch_id, recorded_at desc);

alter table public.gate_attendance_events enable row level security;

drop policy if exists "gate attendance events select policy" on public.gate_attendance_events;
create policy "gate attendance events select policy"
  on public.gate_attendance_events for select
  to authenticated
  using (
    public.is_org_member(organization_id)
    and (
      user_id = auth.uid()
      or (
        (
          public.user_has_permission(organization_id, 'attendance.view')
          or public.user_has_permission(organization_id, 'attendance.manage')
        )
        and public.user_has_branch_access(organization_id, branch_id)
      )
    )
  );

-- ---------------------------------------------------------------------------
-- 5. Additive Columns on public.staff_attendance_records
-- ---------------------------------------------------------------------------

alter table public.staff_attendance_records
  add column if not exists shift_state text not null default 'on_duty_inside'
    check (shift_state in (
      'on_duty_inside',
      'temporarily_outside',
      'on_break',
      'official_work_outside',
      'shift_ended'
    ));

alter table public.staff_attendance_records
  add column if not exists break_minutes integer not null default 0;

alter table public.staff_attendance_records
  add column if not exists official_work_outside_minutes integer not null default 0;

alter table public.staff_attendance_records
  add column if not exists needs_manager_review boolean not null default false;

alter table public.staff_attendance_records
  add column if not exists is_payroll_finalized boolean not null default false;

-- ---------------------------------------------------------------------------
-- 6. Table: public.trainer_shift_intervals
-- ---------------------------------------------------------------------------

create table if not exists public.trainer_shift_intervals (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  branch_id uuid not null,
  staff_attendance_id uuid not null references public.staff_attendance_records(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  trainer_id uuid references public.trainers(id) on delete set null,
  interval_type text not null default 'unclassified_exit'
    check (interval_type in (
      'short_personal_exit',
      'break',
      'official_gym_work',
      'unclassified_exit'
    )),
  status text not null default 'open'
    check (status in ('open', 'closed')),
  started_at timestamptz not null default statement_timestamp(),
  ended_at timestamptz,
  duration_minutes integer,
  deduct_from_shift boolean not null default false,
  notes text,
  classified_by uuid references auth.users(id) on delete set null,
  classified_at timestamptz,
  escalated_at timestamptz,
  created_at timestamptz not null default statement_timestamp(),
  updated_at timestamptz not null default statement_timestamp(),
  check (ended_at is null or ended_at >= started_at)
);

alter table public.trainer_shift_intervals drop constraint if exists trainer_shift_intervals_branch_org_fkey;
alter table public.trainer_shift_intervals add constraint trainer_shift_intervals_branch_org_fkey
  foreign key (organization_id, branch_id) references public.branches(organization_id, id) on delete cascade;

create unique index if not exists trainer_shift_intervals_one_open_idx
  on public.trainer_shift_intervals(staff_attendance_id)
  where status = 'open';

create index if not exists trainer_shift_intervals_shift_idx
  on public.trainer_shift_intervals(staff_attendance_id, started_at desc);

create index if not exists trainer_shift_intervals_user_idx
  on public.trainer_shift_intervals(organization_id, user_id, started_at desc);

alter table public.trainer_shift_intervals enable row level security;

drop policy if exists "trainer shift intervals select policy" on public.trainer_shift_intervals;
create policy "trainer shift intervals select policy"
  on public.trainer_shift_intervals for select
  to authenticated
  using (
    public.is_org_member(organization_id)
    and (
      user_id = auth.uid()
      or (
        (
          public.user_has_permission(organization_id, 'attendance.view')
          or public.user_has_permission(organization_id, 'attendance.manage')
        )
        and public.user_has_branch_access(organization_id, branch_id)
      )
    )
  );

-- ---------------------------------------------------------------------------
-- 7. Helper: Haversine Distance & Internal Proof Verifier
-- ---------------------------------------------------------------------------

create or replace function public.calculate_haversine_distance_m(
  p_lat1 double precision,
  p_lon1 double precision,
  p_lat2 double precision,
  p_lon2 double precision
)
returns double precision
language sql
immutable
as $$
  select 6371000.0 * 2.0 * asin(
    sqrt(
      power(sin(radians((p_lat2 - p_lat1) / 2.0)), 2) +
      cos(radians(p_lat1)) * cos(radians(p_lat2)) *
      power(sin(radians((p_lon2 - p_lon1) / 2.0)), 2)
    )
  );
$$;

revoke all on function public.calculate_haversine_distance_m(
  double precision, double precision, double precision, double precision
) from public, anon;
grant execute on function public.calculate_haversine_distance_m(
  double precision, double precision, double precision, double precision
) to authenticated;

-- Atomic DB rate limiter (shared across serverless instances & direct RPC calls)
create or replace function public._consume_gate_rate_limit(
  p_scope_key text,
  p_window_seconds integer default 60,
  p_max_requests integer default 20
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := statement_timestamp();
  v_count integer;
begin
  -- Bounded retention cleanup of stale windows (>1 hour old, max 200 rows per call)
  delete from public.gate_rate_limits
  where scope_key in (
    select scope_key
    from public.gate_rate_limits
    where updated_at < v_now - interval '1 hour'
    limit 200
  );

  insert into public.gate_rate_limits (scope_key, window_start, request_count, updated_at)
  values (p_scope_key, v_now, 1, v_now)
  on conflict (scope_key) do update set
    request_count = case
      when gate_rate_limits.window_start <= v_now - make_interval(secs => p_window_seconds)
        then 1
      else gate_rate_limits.request_count + 1
    end,
    window_start = case
      when gate_rate_limits.window_start <= v_now - make_interval(secs => p_window_seconds)
        then v_now
      else gate_rate_limits.window_start
    end,
    updated_at = v_now
  returning request_count into v_count;

  return v_count <= p_max_requests;
end;
$$;

revoke all on function public._consume_gate_rate_limit(text, integer, integer) from public, anon, authenticated;

-- Internal helper: verifies per-event HMAC gateway signature OR user-bound challenge.
-- Validates timestamp, nonce format, signature format, and HMAC BEFORE consuming nonce.
create or replace function public._verify_gate_proof(
  p_org_id uuid,
  p_branch_id uuid,
  p_uid uuid,
  p_event_type text,
  p_idempotency_key text,
  p_beacon_id uuid,
  p_latitude double precision,
  p_longitude double precision,
  p_gps_accuracy_m double precision,
  p_dwell_seconds integer,
  p_ble_rssi integer,
  p_challenge_token text,
  p_gateway_id uuid,
  p_gateway_timestamp timestamptz,
  p_gateway_nonce text,
  p_gateway_signature text
)
returns table (
  verified boolean,
  source text,
  gateway_id uuid,
  challenge_id uuid,
  failure_reason text
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_gateway public.branch_gate_gateways;
  v_challenge public.gate_presence_challenges;
  v_clean_nonce text;
  v_clean_sig text;
  v_canonical text;
  v_expected_sig text;
  v_now timestamptz := statement_timestamp();
begin
  -- Fail-closed NULL validation on all mandatory proof inputs
  if p_org_id is null or p_branch_id is null or p_uid is null
     or p_event_type is null or p_event_type not in ('entry', 'exit', 'return')
     or nullif(trim(coalesce(p_idempotency_key, '')), '') is null then
    return query select false, 'native_geofence_ble'::text, null::uuid, null::uuid,
      'Invalid or NULL gate proof parameters'::text;
    return;
  end if;

  -- Path 1: Per-event Gateway HMAC-SHA256 verification (timestamp ±120s + complete telemetry + nonce)
  if p_gateway_id is not null
     and nullif(trim(coalesce(p_gateway_nonce, '')), '') is not null
     and nullif(trim(coalesce(p_gateway_signature, '')), '') is not null
     and p_gateway_timestamp is not null then

    if p_latitude is null or p_longitude is null or p_gps_accuracy_m is null then
      return query select false, 'hardware_gateway'::text, null::uuid, null::uuid,
        'Mandatory telemetry fields cannot be NULL'::text;
      return;
    end if;

    v_clean_nonce := trim(p_gateway_nonce);
    v_clean_sig := trim(p_gateway_signature);

    if abs(extract(epoch from (v_now - p_gateway_timestamp))) > 120 then
      return query select false, 'hardware_gateway'::text, null::uuid, null::uuid,
        'Gateway proof timestamp expired or outside ±120s clock drift window'::text;
      return;
    end if;

    if length(v_clean_nonce) < 8 or length(v_clean_nonce) > 128 or v_clean_nonce !~ '^[A-Za-z0-9._-]+$' then
      return query select false, 'hardware_gateway'::text, null::uuid, null::uuid,
        'Invalid gateway nonce format'::text;
      return;
    end if;

    if v_clean_sig !~ '^[0-9a-fA-F]{64}$' then
      return query select false, 'hardware_gateway'::text, null::uuid, null::uuid,
        'Invalid gateway HMAC signature format'::text;
      return;
    end if;

    select * into v_gateway
    from public.branch_gate_gateways
    where id = p_gateway_id
      and organization_id = p_org_id
      and branch_id = p_branch_id
      and is_active = true
    for update;

    if not found then
      return query select false, 'hardware_gateway'::text, null::uuid, null::uuid,
        'Active gate gateway not found for branch'::text;
      return;
    end if;

    v_canonical := p_org_id::text || ':' || p_branch_id::text || ':' || p_uid::text || ':' ||
      p_event_type || ':' || p_idempotency_key || ':' ||
      floor(extract(epoch from p_gateway_timestamp))::bigint::text || ':' ||
      v_clean_nonce || ':' || coalesce(p_beacon_id::text, '') || ':' ||
      round(p_latitude::numeric, 6)::text || ':' ||
      round(p_longitude::numeric, 6)::text || ':' ||
      round(p_gps_accuracy_m::numeric, 2)::text || ':' ||
      coalesce(p_dwell_seconds, 0)::text || ':' ||
      coalesce(p_ble_rssi, 0)::text;

    v_expected_sig := encode(
      extensions.hmac(
        convert_to(v_canonical, 'utf8'),
        convert_to(v_gateway.gateway_signing_secret, 'utf8'),
        'sha256'
      ),
      'hex'
    );

    -- Validate HMAC signature BEFORE consuming nonce (IS DISTINCT FROM prevents NULL bypass)
    if v_canonical is null or v_expected_sig is null or lower(v_clean_sig) is distinct from v_expected_sig then
      return query select false, 'hardware_gateway'::text, v_gateway.id, null::uuid,
        'Invalid gateway HMAC signature'::text;
      return;
    end if;

    delete from public.gate_gateway_nonces
    where gateway_id = v_gateway.id and expires_at < v_now;

    begin
      insert into public.gate_gateway_nonces (gateway_id, nonce, expires_at)
      values (v_gateway.id, v_clean_nonce, v_now + interval '5 minutes');
    exception when unique_violation then
      return query select false, 'hardware_gateway'::text, v_gateway.id, null::uuid,
        'Replay detected: gateway nonce already used'::text;
      return;
    end;

    update public.branch_gate_gateways
    set last_seen_at = v_now, updated_at = v_now
    where id = v_gateway.id;

    return query select true, 'hardware_gateway'::text, v_gateway.id, null::uuid, null::text;
    return;
  end if;

  -- Path 2: Single-use, user-bound, gateway-issued presence challenge
  if nullif(trim(coalesce(p_challenge_token, '')), '') is not null then
    select * into v_challenge
    from public.gate_presence_challenges
    where organization_id = p_org_id
      and branch_id = p_branch_id
      and user_id = p_uid
      and challenge_token_hash = encode(extensions.digest(trim(p_challenge_token), 'sha256'), 'hex')
      and expected_direction = p_event_type
      and consumed_at is null
      and expires_at > v_now
      and (p_beacon_id is null or beacon_id = p_beacon_id)
    for update;

    if found then
      update public.gate_presence_challenges
      set consumed_at = v_now
      where id = v_challenge.id;

      return query select true, 'native_geofence_ble'::text, v_challenge.gateway_id, v_challenge.id, null::text;
      return;
    end if;

    return query select false, 'native_geofence_ble'::text, null::uuid, null::uuid,
      'Invalid, expired, already-consumed, or user-mismatched gate challenge token'::text;
    return;
  end if;

  return query select false, 'native_geofence_ble'::text, null::uuid, null::uuid,
    'Untrusted client-only gate event: valid gateway HMAC proof or user-bound challenge is required'::text;
end;
$$;

revoke all on function public._verify_gate_proof(
  uuid, uuid, uuid, text, text, uuid, double precision, double precision,
  double precision, integer, integer, text, uuid, timestamptz, text, text
) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 8. RPC: upsert_branch_gate_config
-- ---------------------------------------------------------------------------

create or replace function public.upsert_branch_gate_config(
  p_org_id uuid,
  p_branch_id uuid,
  p_auto_attendance_enabled boolean default false,
  p_gate_label text default 'Main Entrance',
  p_latitude numeric default null,
  p_longitude numeric default null,
  p_geofence_radius_m integer default 100,
  p_entry_dwell_seconds integer default 15,
  p_exit_dwell_seconds integer default 45,
  p_max_accuracy_m integer default 50,
  p_require_ble_for_entry boolean default true,
  p_require_ble_or_direction_for_exit boolean default true,
  p_test_mode boolean default false,
  p_trainer_short_exit_grace_minutes integer default 15,
  p_trainer_long_exit_alert_minutes integer default 30,
  p_trainer_deduct_break_from_hours boolean default true,
  p_trainer_count_official_work_in_hours boolean default true,
  p_trainer_escalate_to_manager boolean default true,
  p_trainer_allow_self_classification boolean default true
)
returns public.branch_gate_configs
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.branch_gate_configs;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  if not public.is_org_member(p_org_id) then
    raise exception 'Not a member of organization' using errcode = '42501';
  end if;

  if not (
    public.user_has_permission(p_org_id, 'attendance.manage')
    or public.user_has_permission(p_org_id, 'branches.manage')
    or public.user_has_permission(p_org_id, 'settings.manage')
  ) then
    raise exception 'Insufficient permissions to configure gate attendance' using errcode = '42501';
  end if;

  if not public.user_has_branch_access(p_org_id, p_branch_id) then
    raise exception 'No access to target branch' using errcode = '42501';
  end if;

  if p_auto_attendance_enabled and (p_latitude is null or p_longitude is null) then
    raise exception 'Gate latitude and longitude are required when enabling automatic attendance'
      using errcode = '22023';
  end if;

  insert into public.branch_gate_configs (
    organization_id, branch_id, auto_attendance_enabled, gate_label,
    latitude, longitude, geofence_radius_m, entry_dwell_seconds, exit_dwell_seconds,
    max_accuracy_m, require_ble_for_entry, require_ble_or_direction_for_exit,
    test_mode, trainer_short_exit_grace_minutes, trainer_long_exit_alert_minutes,
    trainer_deduct_break_from_hours, trainer_count_official_work_in_hours,
    trainer_escalate_to_manager, trainer_allow_self_classification,
    updated_by, updated_at
  )
  values (
    p_org_id, p_branch_id, p_auto_attendance_enabled, coalesce(nullif(trim(p_gate_label), ''), 'Main Entrance'),
    p_latitude, p_longitude, p_geofence_radius_m, p_entry_dwell_seconds, p_exit_dwell_seconds,
    p_max_accuracy_m, p_require_ble_for_entry, p_require_ble_or_direction_for_exit,
    p_test_mode, p_trainer_short_exit_grace_minutes, p_trainer_long_exit_alert_minutes,
    p_trainer_deduct_break_from_hours, p_trainer_count_official_work_in_hours,
    p_trainer_escalate_to_manager, p_trainer_allow_self_classification,
    auth.uid(), statement_timestamp()
  )
  on conflict (organization_id, branch_id) do update set
    auto_attendance_enabled = excluded.auto_attendance_enabled,
    gate_label = excluded.gate_label,
    latitude = excluded.latitude,
    longitude = excluded.longitude,
    geofence_radius_m = excluded.geofence_radius_m,
    entry_dwell_seconds = excluded.entry_dwell_seconds,
    exit_dwell_seconds = excluded.exit_dwell_seconds,
    max_accuracy_m = excluded.max_accuracy_m,
    require_ble_for_entry = excluded.require_ble_for_entry,
    require_ble_or_direction_for_exit = excluded.require_ble_or_direction_for_exit,
    test_mode = excluded.test_mode,
    trainer_short_exit_grace_minutes = excluded.trainer_short_exit_grace_minutes,
    trainer_long_exit_alert_minutes = excluded.trainer_long_exit_alert_minutes,
    trainer_deduct_break_from_hours = excluded.trainer_deduct_break_from_hours,
    trainer_count_official_work_in_hours = excluded.trainer_count_official_work_in_hours,
    trainer_escalate_to_manager = excluded.trainer_escalate_to_manager,
    trainer_allow_self_classification = excluded.trainer_allow_self_classification,
    updated_by = auth.uid(),
    updated_at = statement_timestamp()
  returning * into v_row;

  perform public.record_audit_event(
    p_org_id,
    'attendance.gate_config_updated',
    'branch_gate_config',
    v_row.id,
    jsonb_build_object(
      'branch_id', p_branch_id,
      'auto_attendance_enabled', p_auto_attendance_enabled,
      'geofence_radius_m', p_geofence_radius_m,
      'test_mode', p_test_mode
    )
  );

  return v_row;
end;
$$;

revoke all on function public.upsert_branch_gate_config(
  uuid, uuid, boolean, text, numeric, numeric, integer, integer, integer, integer,
  boolean, boolean, boolean, integer, integer, boolean, boolean, boolean, boolean
) from public, anon;
grant execute on function public.upsert_branch_gate_config(
  uuid, uuid, boolean, text, numeric, numeric, integer, integer, integer, integer,
  boolean, boolean, boolean, integer, integer, boolean, boolean, boolean, boolean
) to authenticated;

-- ---------------------------------------------------------------------------
-- 9. RPCs: upsert_branch_gate_beacon & delete_branch_gate_beacon
-- ---------------------------------------------------------------------------

create or replace function public.upsert_branch_gate_beacon(
  p_org_id uuid,
  p_branch_id uuid,
  p_label text,
  p_zone text default 'gate',
  p_protocol text default 'ibeacon',
  p_beacon_uuid text default '',
  p_major integer default null,
  p_minor integer default null,
  p_rssi_threshold integer default -78,
  p_is_rotating_eid boolean default false,
  p_is_active boolean default true,
  p_beacon_id uuid default null
)
returns public.branch_gate_beacons
language plpgsql
security definer
set search_path = public
as $$
declare
  v_gate_id uuid;
  v_clean_uuid text;
  v_row public.branch_gate_beacons;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  if not public.is_org_member(p_org_id) then
    raise exception 'Not a member of organization' using errcode = '42501';
  end if;

  if not (
    public.user_has_permission(p_org_id, 'attendance.manage')
    or public.user_has_permission(p_org_id, 'branches.manage')
    or public.user_has_permission(p_org_id, 'settings.manage')
  ) then
    raise exception 'Insufficient permissions to manage gate beacons' using errcode = '42501';
  end if;

  if not public.user_has_branch_access(p_org_id, p_branch_id) then
    raise exception 'No access to target branch' using errcode = '42501';
  end if;

  if p_protocol = 'eddystone_eid' or coalesce(p_is_rotating_eid, false) then
    raise exception 'Eddystone-EID is disabled because end-to-end EID key resolution is not configured'
      using errcode = '22023';
  end if;

  v_clean_uuid := lower(trim(coalesce(p_beacon_uuid, '')));
  if v_clean_uuid = '' then
    raise exception 'Beacon UUID / Namespace is required' using errcode = '22023';
  end if;

  insert into public.branch_gate_configs (organization_id, branch_id, updated_by)
  values (p_org_id, p_branch_id, auth.uid())
  on conflict (organization_id, branch_id) do nothing;

  select id into v_gate_id
  from public.branch_gate_configs
  where organization_id = p_org_id and branch_id = p_branch_id;

  if p_beacon_id is not null then
    update public.branch_gate_beacons set
      label = coalesce(nullif(trim(p_label), ''), label),
      zone = p_zone,
      protocol = p_protocol,
      beacon_uuid = v_clean_uuid,
      major = p_major,
      minor = p_minor,
      rssi_threshold = p_rssi_threshold,
      is_rotating_eid = false,
      is_active = p_is_active,
      updated_at = statement_timestamp()
    where id = p_beacon_id
      and organization_id = p_org_id
      and branch_id = p_branch_id
    returning * into v_row;

    if not found then
      raise exception 'Beacon not found for this organization and branch' using errcode = 'P0002';
    end if;
  else
    insert into public.branch_gate_beacons (
      organization_id, branch_id, gate_config_id, label, zone, protocol,
      beacon_uuid, major, minor, rssi_threshold, is_rotating_eid, is_active
    )
    values (
      p_org_id, p_branch_id, v_gate_id,
      coalesce(nullif(trim(p_label), ''), 'Entrance Beacon'),
      p_zone, p_protocol, v_clean_uuid, p_major, p_minor,
      p_rssi_threshold, false, p_is_active
    )
    returning * into v_row;
  end if;

  perform public.record_audit_event(
    p_org_id,
    'attendance.gate_beacon_upserted',
    'branch_gate_beacon',
    v_row.id,
    jsonb_build_object(
      'branch_id', p_branch_id,
      'zone', p_zone,
      'protocol', p_protocol,
      'is_active', p_is_active
    )
  );

  return v_row;
end;
$$;

revoke all on function public.upsert_branch_gate_beacon(
  uuid, uuid, text, text, text, text, integer, integer, integer, boolean, boolean, uuid
) from public, anon;
grant execute on function public.upsert_branch_gate_beacon(
  uuid, uuid, text, text, text, text, integer, integer, integer, boolean, boolean, uuid
) to authenticated;

create or replace function public.delete_branch_gate_beacon(
  p_org_id uuid,
  p_beacon_id uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_branch_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  if not (
    public.user_has_permission(p_org_id, 'attendance.manage')
    or public.user_has_permission(p_org_id, 'branches.manage')
    or public.user_has_permission(p_org_id, 'settings.manage')
  ) then
    raise exception 'Insufficient permissions to delete gate beacon' using errcode = '42501';
  end if;

  select branch_id into v_branch_id
  from public.branch_gate_beacons
  where id = p_beacon_id and organization_id = p_org_id;

  if v_branch_id is null then
    raise exception 'Beacon not found' using errcode = 'P0002';
  end if;

  if not public.user_has_branch_access(p_org_id, v_branch_id) then
    raise exception 'No access to target branch' using errcode = '42501';
  end if;

  delete from public.branch_gate_beacons
  where id = p_beacon_id and organization_id = p_org_id;

  perform public.record_audit_event(
    p_org_id,
    'attendance.gate_beacon_deleted',
    'branch_gate_beacon',
    p_beacon_id,
    jsonb_build_object('branch_id', v_branch_id)
  );
end;
$$;

revoke all on function public.delete_branch_gate_beacon(uuid, uuid) from public, anon;
grant execute on function public.delete_branch_gate_beacon(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 10. RPCs: Gate Hardware Gateway Registration & User-Bound Challenge Issuance
-- ---------------------------------------------------------------------------

create or replace function public.register_branch_gate_gateway(
  p_org_id uuid,
  p_branch_id uuid,
  p_label text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_secret text;
  v_prefix text;
  v_row public.branch_gate_gateways;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  if not public.is_org_member(p_org_id) then
    raise exception 'Not a member of organization' using errcode = '42501';
  end if;

  if not (
    public.user_has_permission(p_org_id, 'attendance.manage')
    or public.user_has_permission(p_org_id, 'branches.manage')
    or public.user_has_permission(p_org_id, 'settings.manage')
  ) then
    raise exception 'Insufficient permissions to register gate gateway' using errcode = '42501';
  end if;

  if not public.user_has_branch_access(p_org_id, p_branch_id) then
    raise exception 'No access to target branch' using errcode = '42501';
  end if;

  v_secret := 'gw_' || encode(extensions.gen_random_bytes(32), 'hex');
  v_prefix := substr(v_secret, 1, 11);

  insert into public.branch_gate_gateways (
    organization_id, branch_id, label, gateway_key_prefix, gateway_signing_secret, created_by
  ) values (
    p_org_id, p_branch_id, coalesce(nullif(trim(p_label), ''), 'Main Gate Gateway'),
    v_prefix, v_secret, auth.uid()
  ) returning * into v_row;

  perform public.record_audit_event(
    p_org_id,
    'attendance.gate_gateway_registered',
    'branch_gate_gateway',
    v_row.id,
    jsonb_build_object('branch_id', p_branch_id, 'gateway_key_prefix', v_prefix)
  );

  return jsonb_build_object(
    'gatewayId', v_row.id,
    'label', v_row.label,
    'gatewayKeyPrefix', v_prefix,
    'gatewaySigningSecret', v_secret
  );
end;
$$;

revoke all on function public.register_branch_gate_gateway(uuid, uuid, text) from public, anon;
grant execute on function public.register_branch_gate_gateway(uuid, uuid, text) to authenticated;

create or replace function public.revoke_branch_gate_gateway(
  p_org_id uuid,
  p_gateway_id uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_branch_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  if not (
    public.user_has_permission(p_org_id, 'attendance.manage')
    or public.user_has_permission(p_org_id, 'branches.manage')
    or public.user_has_permission(p_org_id, 'settings.manage')
  ) then
    raise exception 'Insufficient permissions to revoke gate gateway' using errcode = '42501';
  end if;

  select branch_id into v_branch_id
  from public.branch_gate_gateways
  where id = p_gateway_id and organization_id = p_org_id;

  if v_branch_id is null then
    raise exception 'Gateway not found' using errcode = 'P0002';
  end if;

  if not public.user_has_branch_access(p_org_id, v_branch_id) then
    raise exception 'No access to target branch' using errcode = '42501';
  end if;

  update public.branch_gate_gateways
  set is_active = false, updated_at = statement_timestamp()
  where id = p_gateway_id and organization_id = p_org_id;

  perform public.record_audit_event(
    p_org_id,
    'attendance.gate_gateway_revoked',
    'branch_gate_gateway',
    p_gateway_id,
    jsonb_build_object('branch_id', v_branch_id)
  );
end;
$$;

revoke all on function public.revoke_branch_gate_gateway(uuid, uuid) from public, anon;
grant execute on function public.revoke_branch_gate_gateway(uuid, uuid) to authenticated;

-- Only an authenticated Gate Hardware Gateway (via HMAC) can issue user-bound presence challenges.
-- Managers cannot create generic challenges to impersonate physical presence.
create or replace function public.issue_gate_presence_challenge(
  p_org_id uuid,
  p_branch_id uuid,
  p_beacon_id uuid,
  p_expected_direction text,
  p_target_user_id uuid,
  p_gateway_id uuid,
  p_gateway_timestamp timestamptz,
  p_gateway_nonce text,
  p_gateway_signature text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_gateway public.branch_gate_gateways;
  v_beacon public.branch_gate_beacons;
  v_now timestamptz := statement_timestamp();
  v_canonical text;
  v_expected_sig text;
  v_token text;
  v_clean_nonce text;
  v_clean_sig text;
  v_expires_at timestamptz := v_now + interval '90 seconds';
begin
  if p_org_id is null or p_branch_id is null or p_beacon_id is null or p_target_user_id is null then
    raise exception 'Organization, branch, beacon, and target user_id are required; generic challenges are prohibited' using errcode = '22023';
  end if;

  if p_expected_direction is null or p_expected_direction not in ('entry', 'exit', 'return') then
    raise exception 'Invalid or NULL expected direction' using errcode = '22023';
  end if;

  if p_gateway_id is null or p_gateway_timestamp is null
     or nullif(trim(coalesce(p_gateway_nonce, '')), '') is null
     or nullif(trim(coalesce(p_gateway_signature, '')), '') is null then
    raise exception 'Valid gate gateway HMAC proof is required to issue presence challenge' using errcode = '42501';
  end if;

  -- Validate caller & tenant BEFORE creating any rate-limit bucket
  -- Never use SECURITY DEFINER current_user as assumed invoker identity
  if v_uid is not null then
    if not public.is_org_member(p_org_id) then
      raise exception 'Not a member of organization' using errcode = '42501';
    end if;
    if not public.user_has_branch_access(p_org_id, p_branch_id) then
      raise exception 'No access to target branch' using errcode = '42501';
    end if;
  elsif coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role'
        and session_user not in ('postgres', 'service_role') then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  -- Verify organization/branch/active gateway relationship BEFORE creating any limiter row
  select * into v_gateway
  from public.branch_gate_gateways
  where id = p_gateway_id
    and organization_id = p_org_id
    and branch_id = p_branch_id
    and is_active = true
  for update;

  if not found then
    return jsonb_build_object('status', 'rejected', 'reason', 'Active gate gateway not found');
  end if;

  v_clean_nonce := trim(p_gateway_nonce);
  v_clean_sig := trim(p_gateway_signature);

  -- Aggregate per-org/per-caller limit derived from verified gateway tenant context
  if not public._consume_gate_rate_limit(
    'challenge_org:' || v_gateway.organization_id::text || ':' || coalesce(v_uid::text, 'service_role'),
    60,
    60
  ) then
    return jsonb_build_object(
      'status', 'rate_limited',
      'reason', 'RATE_LIMIT_EXCEEDED: Too many challenge requests'
    );
  end if;

  -- Per-gateway limit charged ONLY against the verified active gateway
  if not public._consume_gate_rate_limit(
    'challenge_gw:' || v_gateway.id::text,
    60,
    60
  ) then
    return jsonb_build_object(
      'status', 'rate_limited',
      'reason', 'RATE_LIMIT_EXCEEDED: Gateway challenge rate limit exceeded'
    );
  end if;

  if abs(extract(epoch from (v_now - p_gateway_timestamp))) > 120 then
    return jsonb_build_object('status', 'rejected', 'reason', 'Gateway challenge timestamp expired');
  end if;

  if length(v_clean_nonce) < 8 or length(v_clean_nonce) > 128 or v_clean_nonce !~ '^[A-Za-z0-9._-]+$' then
    return jsonb_build_object('status', 'rejected', 'reason', 'Invalid gateway nonce format');
  end if;

  if v_clean_sig !~ '^[0-9a-fA-F]{64}$' then
    return jsonb_build_object('status', 'rejected', 'reason', 'Invalid gateway HMAC signature format');
  end if;

  v_canonical := 'challenge:' || p_org_id::text || ':' || p_branch_id::text || ':' ||
    p_target_user_id::text || ':' || p_expected_direction || ':' ||
    floor(extract(epoch from p_gateway_timestamp))::bigint::text || ':' ||
    v_clean_nonce || ':' || p_beacon_id::text;

  v_expected_sig := encode(
    extensions.hmac(
      convert_to(v_canonical, 'utf8'),
      convert_to(v_gateway.gateway_signing_secret, 'utf8'),
      'sha256'
    ),
    'hex'
  );

  -- Validate HMAC signature BEFORE consuming nonce (IS DISTINCT FROM prevents NULL bypass)
  if v_canonical is null or v_expected_sig is null or lower(v_clean_sig) is distinct from v_expected_sig then
    return jsonb_build_object('status', 'rejected', 'reason', 'Invalid gateway HMAC signature');
  end if;

  delete from public.gate_gateway_nonces
  where gateway_id = v_gateway.id and expires_at < v_now;

  begin
    insert into public.gate_gateway_nonces (gateway_id, nonce, expires_at)
    values (v_gateway.id, v_clean_nonce, v_now + interval '5 minutes');
  exception when unique_violation then
    return jsonb_build_object('status', 'rejected', 'reason', 'Replay detected: gateway nonce already used');
  end;

  -- Verify target user is an active member of this organization
  if not exists (
    select 1 from public.organization_members
    where organization_id = p_org_id and user_id = p_target_user_id and status = 'active'
  ) then
    return jsonb_build_object('status', 'rejected', 'reason', 'Target user is not an active member of this organization');
  end if;

  select * into v_beacon
  from public.branch_gate_beacons
  where id = p_beacon_id
    and organization_id = p_org_id
    and branch_id = p_branch_id
    and is_active = true;

  if not found then
    return jsonb_build_object('status', 'rejected', 'reason', 'Active beacon not found for branch');
  end if;

  if (p_expected_direction in ('entry', 'return') and v_beacon.zone = 'outside')
     or (p_expected_direction = 'exit' and v_beacon.zone = 'inside') then
    return jsonb_build_object(
      'status', 'rejected',
      'reason', 'Beacon zone (' || v_beacon.zone || ') is incompatible with direction (' || p_expected_direction || ')'
    );
  end if;

  update public.branch_gate_gateways
  set last_seen_at = v_now, updated_at = v_now
  where id = v_gateway.id;

  v_token := 'gch_' || encode(extensions.gen_random_bytes(24), 'hex');

  insert into public.gate_presence_challenges (
    organization_id, branch_id, beacon_id, gateway_id, user_id,
    challenge_token_hash, expected_direction, expires_at
  ) values (
    p_org_id, p_branch_id, v_beacon.id, v_gateway.id, p_target_user_id,
    encode(extensions.digest(v_token, 'sha256'), 'hex'), p_expected_direction, v_expires_at
  );

  return jsonb_build_object(
    'challengeToken', v_token,
    'expiresAt', v_expires_at,
    'beaconId', v_beacon.id,
    'userId', p_target_user_id,
    'direction', p_expected_direction
  );
end;
$$;

revoke all on function public.issue_gate_presence_challenge(
  uuid, uuid, uuid, text, uuid, uuid, timestamptz, text, text
) from public, anon;
grant execute on function public.issue_gate_presence_challenge(
  uuid, uuid, uuid, text, uuid, uuid, timestamptz, text, text
) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 11. RPC: process_member_gate_event
-- ---------------------------------------------------------------------------

create or replace function public.process_member_gate_event(
  p_org_id uuid,
  p_branch_id uuid,
  p_event_type text,
  p_idempotency_key text,
  p_latitude double precision,
  p_longitude double precision,
  p_gps_accuracy_m double precision,
  p_dwell_seconds integer default 0,
  p_beacon_uuid text default null,
  p_beacon_major integer default null,
  p_beacon_minor integer default null,
  p_ble_rssi integer default null,
  p_device_id text default null,
  p_is_test boolean default false,
  p_event_occurred_at timestamptz default null,
  p_challenge_token text default null,
  p_gateway_id uuid default null,
  p_gateway_timestamp timestamptz default null,
  p_gateway_nonce text default null,
  p_gateway_signature text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_member_id uuid;
  v_member record;
  v_gate public.branch_gate_configs;
  v_beacon public.branch_gate_beacons;
  v_proof record;
  v_existing_event public.gate_attendance_events;
  v_distance_m double precision;
  v_org_tz text;
  v_local_today date;
  v_active_membership record;
  v_frozen boolean := false;
  v_open_record record;
  v_new_record_id uuid;
  v_event_id uuid;
  v_can_test boolean := false;
  v_effective_test boolean := false;
  v_recent_other_branch uuid;
begin
  if v_uid is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  if p_event_type is null or p_event_type not in ('entry', 'exit', 'test_ping') then
    raise exception 'Invalid or NULL member gate event type' using errcode = '22023';
  end if;

  if nullif(trim(coalesce(p_idempotency_key, '')), '') is null or length(trim(p_idempotency_key)) < 8 then
    raise exception 'Valid idempotency key is required' using errcode = '22023';
  end if;

  if p_org_id is null or p_branch_id is null then
    raise exception 'Organization and branch IDs are required' using errcode = '22023';
  end if;

  if p_latitude is null or p_latitude < -90 or p_latitude > 90
     or p_longitude is null or p_longitude < -180 or p_longitude > 180 then
    raise exception 'Valid latitude (-90..90) and longitude (-180..180) are required' using errcode = '22023';
  end if;

  if p_gps_accuracy_m is null or p_gps_accuracy_m < 0 or p_gps_accuracy_m > 5000 then
    raise exception 'Valid GPS accuracy (0..5000m) is required' using errcode = '22023';
  end if;

  if p_dwell_seconds is not null and (p_dwell_seconds < 0 or p_dwell_seconds > 86400) then
    raise exception 'Invalid dwell_seconds range' using errcode = '22023';
  end if;

  if p_ble_rssi is not null and (p_ble_rssi < -120 or p_ble_rssi > 0) then
    raise exception 'Invalid ble_rssi range (-120..0)' using errcode = '22023';
  end if;

  if not public.is_org_member(p_org_id) then
    raise exception 'Not a member of organization' using errcode = '42501';
  end if;

  -- Serialize concurrent calls for the same (org, user, idempotency_key)
  perform pg_advisory_xact_lock(
    hashtextextended(p_org_id::text || ':' || v_uid::text || ':' || trim(p_idempotency_key), 0)
  );

  -- Idempotency check BEFORE charging rate-limit quota so duplicate retries are free
  select * into v_existing_event
  from public.gate_attendance_events
  where organization_id = p_org_id
    and user_id = v_uid
    and idempotency_key = p_idempotency_key;

  if found then
    return jsonb_build_object(
      'status', 'duplicate',
      'eventId', v_existing_event.id,
      'originalStatus', v_existing_event.status,
      'attendanceRecordId', v_existing_event.attendance_record_id,
      'rejectionReason', v_existing_event.rejection_reason
    );
  end if;

  -- Aggregate per-user/per-org rate limit independent of client-supplied p_branch_id
  -- Returns structured JSON (never uncaught RAISE EXCEPTION) so counter commits on failures
  if not public._consume_gate_rate_limit(
    'member_org:' || p_org_id::text || ':' || v_uid::text,
    60,
    20
  ) then
    return jsonb_build_object(
      'status', 'rate_limited',
      'reason', 'RATE_LIMIT_EXCEEDED: Too many gate event requests'
    );
  end if;

  v_member_id := public.linked_gym_member_id(p_org_id);
  if v_member_id is null then
    return jsonb_build_object('status', 'rejected', 'reason', 'Authenticated user is not linked to a gym member profile');
  end if;

  select id, organization_id, branch_id, status
  into v_member
  from public.gym_members
  where id = v_member_id and organization_id = p_org_id
  for update;

  if not found then
    return jsonb_build_object('status', 'rejected', 'reason', 'Member record not found');
  end if;

  if v_member.branch_id <> p_branch_id then
    insert into public.gate_attendance_events (
      organization_id, branch_id, user_id, actor_role, member_id, idempotency_key,
      event_type, gps_accuracy_m, ble_rssi, dwell_seconds, device_id,
      is_test_mode, status, rejection_reason, event_occurred_at
    ) values (
      p_org_id, p_branch_id, v_uid, 'member', v_member_id, p_idempotency_key,
      p_event_type, p_gps_accuracy_m, p_ble_rssi, p_dwell_seconds, p_device_id,
      p_is_test, 'rejected', 'Member does not belong to this branch', p_event_occurred_at
    ) returning id into v_event_id;

    return jsonb_build_object('status', 'rejected', 'eventId', v_event_id, 'reason', 'Member does not belong to this branch');
  end if;

  select * into v_gate
  from public.branch_gate_configs
  where organization_id = p_org_id and branch_id = p_branch_id;

  if not found then
    return jsonb_build_object('status', 'rejected', 'reason', 'Gate configuration not found for branch');
  end if;

  -- Server-derived test mode: normal members cannot enable test mode via client payload
  v_can_test := public.user_has_permission(p_org_id, 'attendance.manage')
    or public.user_has_permission(p_org_id, 'branches.manage')
    or public.user_has_permission(p_org_id, 'settings.manage');

  if (p_is_test or p_event_type = 'test_ping') and not v_gate.test_mode and not v_can_test then
    return jsonb_build_object('status', 'rejected', 'reason', 'Test mode requires branch test_mode enabled or attendance.manage permission');
  end if;

  v_effective_test := v_gate.test_mode or ((p_is_test or p_event_type = 'test_ping') and v_can_test);

  if not v_gate.auto_attendance_enabled and not v_effective_test then
    insert into public.gate_attendance_events (
      organization_id, branch_id, user_id, actor_role, member_id, idempotency_key,
      event_type, gps_accuracy_m, ble_rssi, dwell_seconds, device_id,
      is_test_mode, status, rejection_reason, event_occurred_at
    ) values (
      p_org_id, p_branch_id, v_uid, 'member', v_member_id, p_idempotency_key,
      p_event_type, p_gps_accuracy_m, p_ble_rssi, p_dwell_seconds, p_device_id,
      false, 'rejected', 'Automatic gate attendance is disabled for this branch', p_event_occurred_at
    ) returning id into v_event_id;

    return jsonb_build_object('status', 'rejected', 'eventId', v_event_id, 'reason', 'Automatic gate attendance is disabled for this branch');
  end if;

  if v_gate.latitude is null or v_gate.longitude is null then
    return jsonb_build_object('status', 'rejected', 'reason', 'Branch gate coordinates are not configured');
  end if;

  -- Rapid branch switching guard (within 5 minutes)
  select branch_id into v_recent_other_branch
  from public.gate_attendance_events
  where organization_id = p_org_id
    and user_id = v_uid
    and branch_id <> p_branch_id
    and status = 'accepted'
    and recorded_at > statement_timestamp() - interval '5 minutes'
  limit 1;

  if v_recent_other_branch is not null then
    insert into public.gate_attendance_events (
      organization_id, branch_id, user_id, actor_role, member_id, idempotency_key,
      event_type, gps_accuracy_m, ble_rssi, dwell_seconds, device_id,
      is_test_mode, status, rejection_reason, event_occurred_at
    ) values (
      p_org_id, p_branch_id, v_uid, 'member', v_member_id, p_idempotency_key,
      p_event_type, p_gps_accuracy_m, p_ble_rssi, p_dwell_seconds, p_device_id,
      v_effective_test, 'rejected', 'Rapid branch switching detected; rejected by security guard', p_event_occurred_at
    ) returning id into v_event_id;

    return jsonb_build_object('status', 'rejected', 'eventId', v_event_id, 'reason', 'Rapid branch switching detected; rejected by security guard');
  end if;

  if p_gps_accuracy_m is null or p_gps_accuracy_m > v_gate.max_accuracy_m then
    insert into public.gate_attendance_events (
      organization_id, branch_id, user_id, actor_role, member_id, idempotency_key,
      event_type, gps_accuracy_m, ble_rssi, dwell_seconds, device_id,
      is_test_mode, status, rejection_reason, event_occurred_at
    ) values (
      p_org_id, p_branch_id, v_uid, 'member', v_member_id, p_idempotency_key,
      p_event_type, p_gps_accuracy_m, p_ble_rssi, p_dwell_seconds, p_device_id,
      v_effective_test, 'rejected', 'GPS accuracy exceeds threshold', p_event_occurred_at
    ) returning id into v_event_id;

    return jsonb_build_object('status', 'rejected', 'eventId', v_event_id, 'reason', 'GPS accuracy exceeds threshold');
  end if;

  v_distance_m := public.calculate_haversine_distance_m(
    v_gate.latitude::double precision,
    v_gate.longitude::double precision,
    p_latitude,
    p_longitude
  );

  if p_event_type in ('entry', 'test_ping') and v_distance_m > v_gate.geofence_radius_m then
    insert into public.gate_attendance_events (
      organization_id, branch_id, user_id, actor_role, member_id, idempotency_key,
      event_type, gps_accuracy_m, distance_from_gate_m, ble_rssi, dwell_seconds, device_id,
      is_test_mode, status, rejection_reason, event_occurred_at
    ) values (
      p_org_id, p_branch_id, v_uid, 'member', v_member_id, p_idempotency_key,
      p_event_type, p_gps_accuracy_m, round(v_distance_m::numeric, 2), p_ble_rssi, p_dwell_seconds, p_device_id,
      v_effective_test, 'rejected', 'Outside configured branch geofence radius', p_event_occurred_at
    ) returning id into v_event_id;

    return jsonb_build_object('status', 'rejected', 'eventId', v_event_id, 'reason', 'Outside configured branch geofence radius');
  end if;

  if (p_event_type = 'entry' and coalesce(p_dwell_seconds, 0) < v_gate.entry_dwell_seconds)
     or (p_event_type = 'exit' and coalesce(p_dwell_seconds, 0) < v_gate.exit_dwell_seconds) then
    insert into public.gate_attendance_events (
      organization_id, branch_id, user_id, actor_role, member_id, idempotency_key,
      event_type, gps_accuracy_m, distance_from_gate_m, ble_rssi, dwell_seconds, device_id,
      is_test_mode, status, rejection_reason, event_occurred_at
    ) values (
      p_org_id, p_branch_id, v_uid, 'member', v_member_id, p_idempotency_key,
      p_event_type, p_gps_accuracy_m, round(v_distance_m::numeric, 2), p_ble_rssi, p_dwell_seconds, p_device_id,
      v_effective_test, 'rejected', 'Dwell duration threshold not met', p_event_occurred_at
    ) returning id into v_event_id;

    return jsonb_build_object('status', 'rejected', 'eventId', v_event_id, 'reason', 'Dwell duration threshold not met');
  end if;

  if nullif(trim(coalesce(p_beacon_uuid, '')), '') is not null then
    select * into v_beacon
    from public.branch_gate_beacons
    where organization_id = p_org_id
      and branch_id = p_branch_id
      and is_active = true
      and lower(beacon_uuid) = lower(trim(p_beacon_uuid))
      and (major is null or major = p_beacon_major)
      and (minor is null or minor = p_beacon_minor)
    limit 1;
  end if;

  if (p_event_type = 'entry' and v_gate.require_ble_for_entry)
     or (p_event_type = 'exit' and v_gate.require_ble_or_direction_for_exit) then
    if v_beacon.id is null then
      insert into public.gate_attendance_events (
        organization_id, branch_id, user_id, actor_role, member_id, idempotency_key,
        event_type, gps_accuracy_m, distance_from_gate_m, ble_rssi, dwell_seconds, device_id,
        is_test_mode, status, rejection_reason, event_occurred_at
      ) values (
        p_org_id, p_branch_id, v_uid, 'member', v_member_id, p_idempotency_key,
        p_event_type, p_gps_accuracy_m, round(v_distance_m::numeric, 2), p_ble_rssi, p_dwell_seconds, p_device_id,
        v_effective_test, 'rejected', 'Registered gate BLE beacon not detected', p_event_occurred_at
      ) returning id into v_event_id;

      return jsonb_build_object('status', 'rejected', 'eventId', v_event_id, 'reason', 'Registered gate BLE beacon not detected');
    end if;

    if (p_event_type = 'entry' and v_beacon.zone = 'outside')
       or (p_event_type = 'exit' and v_beacon.zone = 'inside') then
      insert into public.gate_attendance_events (
        organization_id, branch_id, user_id, actor_role, member_id, beacon_id, idempotency_key,
        event_type, gps_accuracy_m, distance_from_gate_m, ble_rssi, dwell_seconds, device_id,
        is_test_mode, status, rejection_reason, event_occurred_at
      ) values (
        p_org_id, p_branch_id, v_uid, 'member', v_member_id, v_beacon.id, p_idempotency_key,
        p_event_type, p_gps_accuracy_m, round(v_distance_m::numeric, 2), p_ble_rssi, p_dwell_seconds, p_device_id,
        v_effective_test, 'rejected', 'Beacon zone mismatch for requested event direction', p_event_occurred_at
      ) returning id into v_event_id;

      return jsonb_build_object('status', 'rejected', 'eventId', v_event_id, 'reason', 'Beacon zone mismatch for requested event direction');
    end if;

    if p_ble_rssi is null or p_ble_rssi < v_beacon.rssi_threshold then
      insert into public.gate_attendance_events (
        organization_id, branch_id, user_id, actor_role, member_id, beacon_id, idempotency_key,
        event_type, gps_accuracy_m, distance_from_gate_m, ble_rssi, dwell_seconds, device_id,
        is_test_mode, status, rejection_reason, event_occurred_at
      ) values (
        p_org_id, p_branch_id, v_uid, 'member', v_member_id, v_beacon.id, p_idempotency_key,
        p_event_type, p_gps_accuracy_m, round(v_distance_m::numeric, 2), p_ble_rssi, p_dwell_seconds, p_device_id,
        v_effective_test, 'rejected', 'BLE signal below gate proximity threshold', p_event_occurred_at
      ) returning id into v_event_id;

      return jsonb_build_object('status', 'rejected', 'eventId', v_event_id, 'reason', 'BLE signal below gate proximity threshold');
    end if;
  end if;

  if not v_effective_test then
    select * into v_proof
    from public._verify_gate_proof(
      p_org_id, p_branch_id, v_uid, p_event_type, p_idempotency_key, v_beacon.id,
      p_latitude, p_longitude, p_gps_accuracy_m, p_dwell_seconds, p_ble_rssi,
      p_challenge_token, p_gateway_id, p_gateway_timestamp, p_gateway_nonce, p_gateway_signature
    );

    if not coalesce(v_proof.verified, false) then
      insert into public.gate_attendance_events (
        organization_id, branch_id, user_id, actor_role, member_id, beacon_id, idempotency_key,
        event_type, gps_accuracy_m, distance_from_gate_m, ble_rssi, dwell_seconds, device_id,
        is_test_mode, status, rejection_reason, event_occurred_at
      ) values (
        p_org_id, p_branch_id, v_uid, 'member', v_member_id, v_beacon.id, p_idempotency_key,
        p_event_type, p_gps_accuracy_m, round(v_distance_m::numeric, 2), p_ble_rssi, p_dwell_seconds, p_device_id,
        false, 'rejected', coalesce(v_proof.failure_reason, 'Gate proof verification failed'), p_event_occurred_at
      ) returning id into v_event_id;

      return jsonb_build_object(
        'status', 'rejected',
        'eventId', v_event_id,
        'reason', coalesce(v_proof.failure_reason, 'Gate proof verification failed')
      );
    end if;

    -- Update operational gate-health telemetry ONLY for verified non-test events
    update public.branch_gate_configs
    set last_detection_at = statement_timestamp()
    where id = v_gate.id;

    if v_beacon.id is not null then
      update public.branch_gate_beacons
      set last_seen_at = statement_timestamp(),
          last_rssi = p_ble_rssi
      where id = v_beacon.id;
    end if;
  end if;

  if v_effective_test then
    insert into public.gate_attendance_events (
      organization_id, branch_id, user_id, actor_role, member_id, beacon_id, idempotency_key,
      event_type, source, gps_accuracy_m, distance_from_gate_m, ble_rssi, dwell_seconds, device_id,
      is_test_mode, status, event_occurred_at
    ) values (
      p_org_id, p_branch_id, v_uid, 'member', v_member_id, v_beacon.id, p_idempotency_key,
      p_event_type, 'test_simulation', p_gps_accuracy_m, round(v_distance_m::numeric, 2), p_ble_rssi, p_dwell_seconds, p_device_id,
      true, 'test_only', p_event_occurred_at
    ) returning id into v_event_id;

    return jsonb_build_object(
      'status', 'test_only',
      'eventId', v_event_id,
      'distanceMeters', round(v_distance_m::numeric, 2),
      'beaconId', v_beacon.id
    );
  end if;

  if p_event_type = 'entry' then
    if v_member.status <> 'active' then
      insert into public.gate_attendance_events (
        organization_id, branch_id, user_id, actor_role, member_id, beacon_id, gateway_id, challenge_id, idempotency_key,
        event_type, source, gps_accuracy_m, distance_from_gate_m, ble_rssi, dwell_seconds, device_id,
        is_test_mode, status, rejection_reason, event_occurred_at
      ) values (
        p_org_id, p_branch_id, v_uid, 'member', v_member_id, v_beacon.id, v_proof.gateway_id, v_proof.challenge_id, p_idempotency_key,
        p_event_type, v_proof.source, p_gps_accuracy_m, round(v_distance_m::numeric, 2), p_ble_rssi, p_dwell_seconds, p_device_id,
        false, 'rejected', 'Member status is not active', p_event_occurred_at
      ) returning id into v_event_id;

      return jsonb_build_object('status', 'rejected', 'eventId', v_event_id, 'reason', 'Member status is not active');
    end if;

    select coalesce(
      (select setting_value ->> 'timezone' from public.organization_settings where organization_id = p_org_id and setting_key = 'general'),
      (select timezone from public.organizations where id = p_org_id),
      'Asia/Kolkata'
    ) into v_org_tz;
    v_local_today := (statement_timestamp() at time zone v_org_tz)::date;

    select id, status, start_date, end_date
    into v_active_membership
    from public.memberships
    where organization_id = p_org_id
      and member_id = v_member_id
      and status = 'active'
      and start_date <= v_local_today
      and end_date >= v_local_today
    order by end_date desc
    limit 1;

    if not found then
      insert into public.gate_attendance_events (
        organization_id, branch_id, user_id, actor_role, member_id, beacon_id, gateway_id, challenge_id, idempotency_key,
        event_type, source, gps_accuracy_m, distance_from_gate_m, ble_rssi, dwell_seconds, device_id,
        is_test_mode, status, rejection_reason, event_occurred_at
      ) values (
        p_org_id, p_branch_id, v_uid, 'member', v_member_id, v_beacon.id, v_proof.gateway_id, v_proof.challenge_id, p_idempotency_key,
        p_event_type, v_proof.source, p_gps_accuracy_m, round(v_distance_m::numeric, 2), p_ble_rssi, p_dwell_seconds, p_device_id,
        false, 'rejected', 'No active membership covering today', p_event_occurred_at
      ) returning id into v_event_id;

      return jsonb_build_object('status', 'rejected', 'eventId', v_event_id, 'reason', 'No active membership covering today');
    end if;

    select exists (
      select 1
      from public.membership_freezes f
      join public.memberships m on m.id = f.membership_id
      where m.member_id = v_member_id
        and m.organization_id = p_org_id
        and f.start_date <= v_local_today
        and f.end_date >= v_local_today
    ) into v_frozen;

    if v_frozen then
      insert into public.gate_attendance_events (
        organization_id, branch_id, user_id, actor_role, member_id, beacon_id, gateway_id, challenge_id, idempotency_key,
        event_type, source, gps_accuracy_m, distance_from_gate_m, ble_rssi, dwell_seconds, device_id,
        is_test_mode, status, rejection_reason, event_occurred_at
      ) values (
        p_org_id, p_branch_id, v_uid, 'member', v_member_id, v_beacon.id, v_proof.gateway_id, v_proof.challenge_id, p_idempotency_key,
        p_event_type, v_proof.source, p_gps_accuracy_m, round(v_distance_m::numeric, 2), p_ble_rssi, p_dwell_seconds, p_device_id,
        false, 'rejected', 'Membership is currently frozen', p_event_occurred_at
      ) returning id into v_event_id;

      return jsonb_build_object('status', 'rejected', 'eventId', v_event_id, 'reason', 'Membership is currently frozen');
    end if;

    select id into v_open_record
    from public.attendance_records
    where organization_id = p_org_id
      and member_id = v_member_id
      and check_out_at is null
    limit 1;

    if found then
      insert into public.gate_attendance_events (
        organization_id, branch_id, user_id, actor_role, member_id, beacon_id, gateway_id, challenge_id, idempotency_key,
        event_type, source, gps_accuracy_m, distance_from_gate_m, ble_rssi, dwell_seconds, device_id,
        is_test_mode, status, rejection_reason, attendance_record_id, event_occurred_at
      ) values (
        p_org_id, p_branch_id, v_uid, 'member', v_member_id, v_beacon.id, v_proof.gateway_id, v_proof.challenge_id, p_idempotency_key,
        p_event_type, v_proof.source, p_gps_accuracy_m, round(v_distance_m::numeric, 2), p_ble_rssi, p_dwell_seconds, p_device_id,
        false, 'rejected', 'Member already has an open check-in session', v_open_record.id, p_event_occurred_at
      ) returning id into v_event_id;

      return jsonb_build_object('status', 'rejected', 'eventId', v_event_id, 'reason', 'Member already has an open check-in session');
    end if;

    insert into public.attendance_records (
      organization_id, branch_id, member_id, check_in_at, method, notes, created_by
    ) values (
      p_org_id, p_branch_id, v_member_id, statement_timestamp(), 'app',
      'Auto gate check-in (Verified Gate)', v_uid
    ) returning id into v_new_record_id;

    insert into public.gate_attendance_events (
      organization_id, branch_id, user_id, actor_role, member_id, beacon_id, gateway_id, challenge_id, idempotency_key,
      event_type, source, gps_accuracy_m, distance_from_gate_m, ble_rssi, dwell_seconds, device_id,
      is_test_mode, status, attendance_record_id, event_occurred_at
    ) values (
      p_org_id, p_branch_id, v_uid, 'member', v_member_id, v_beacon.id, v_proof.gateway_id, v_proof.challenge_id, p_idempotency_key,
      p_event_type, v_proof.source, p_gps_accuracy_m, round(v_distance_m::numeric, 2), p_ble_rssi, p_dwell_seconds, p_device_id,
      false, 'accepted', v_new_record_id, p_event_occurred_at
    ) returning id into v_event_id;

    return jsonb_build_object(
      'status', 'accepted',
      'action', 'checked_in',
      'eventId', v_event_id,
      'attendanceRecordId', v_new_record_id,
      'recordedAt', statement_timestamp()
    );
  else
    select id into v_open_record
    from public.attendance_records
    where organization_id = p_org_id
      and member_id = v_member_id
      and branch_id = p_branch_id
      and check_out_at is null
    order by check_in_at desc
    limit 1
    for update;

    if not found then
      insert into public.gate_attendance_events (
        organization_id, branch_id, user_id, actor_role, member_id, beacon_id, gateway_id, challenge_id, idempotency_key,
        event_type, source, gps_accuracy_m, distance_from_gate_m, ble_rssi, dwell_seconds, device_id,
        is_test_mode, status, rejection_reason, event_occurred_at
      ) values (
        p_org_id, p_branch_id, v_uid, 'member', v_member_id, v_beacon.id, v_proof.gateway_id, v_proof.challenge_id, p_idempotency_key,
        p_event_type, v_proof.source, p_gps_accuracy_m, round(v_distance_m::numeric, 2), p_ble_rssi, p_dwell_seconds, p_device_id,
        false, 'rejected', 'No open attendance session found to check out', p_event_occurred_at
      ) returning id into v_event_id;

      return jsonb_build_object('status', 'rejected', 'eventId', v_event_id, 'reason', 'No open attendance session found to check out');
    end if;

    update public.attendance_records
    set check_out_at = statement_timestamp()
    where id = v_open_record.id;

    insert into public.gate_attendance_events (
      organization_id, branch_id, user_id, actor_role, member_id, beacon_id, gateway_id, challenge_id, idempotency_key,
      event_type, source, gps_accuracy_m, distance_from_gate_m, ble_rssi, dwell_seconds, device_id,
      is_test_mode, status, attendance_record_id, event_occurred_at
    ) values (
      p_org_id, p_branch_id, v_uid, 'member', v_member_id, v_beacon.id, v_proof.gateway_id, v_proof.challenge_id, p_idempotency_key,
      p_event_type, v_proof.source, p_gps_accuracy_m, round(v_distance_m::numeric, 2), p_ble_rssi, p_dwell_seconds, p_device_id,
      false, 'accepted', v_open_record.id, p_event_occurred_at
    ) returning id into v_event_id;

    return jsonb_build_object(
      'status', 'accepted',
      'action', 'checked_out',
      'eventId', v_event_id,
      'attendanceRecordId', v_open_record.id,
      'recordedAt', statement_timestamp()
    );
  end if;
end;
$$;

revoke all on function public.process_member_gate_event(
  uuid, uuid, text, text, double precision, double precision, double precision,
  integer, text, integer, integer, integer, text, boolean, timestamptz,
  text, uuid, timestamptz, text, text
) from public, anon;
grant execute on function public.process_member_gate_event(
  uuid, uuid, text, text, double precision, double precision, double precision,
  integer, text, integer, integer, integer, text, boolean, timestamptz,
  text, uuid, timestamptz, text, text
) to authenticated;

-- ---------------------------------------------------------------------------
-- 12. RPC: process_trainer_gate_event (Branch-Isolated Continuous Shift)
-- ---------------------------------------------------------------------------

create or replace function public.process_trainer_gate_event(
  p_org_id uuid,
  p_branch_id uuid,
  p_event_type text,
  p_idempotency_key text,
  p_latitude double precision,
  p_longitude double precision,
  p_gps_accuracy_m double precision,
  p_dwell_seconds integer default 0,
  p_beacon_uuid text default null,
  p_beacon_major integer default null,
  p_beacon_minor integer default null,
  p_ble_rssi integer default null,
  p_device_id text default null,
  p_is_test boolean default false,
  p_event_occurred_at timestamptz default null,
  p_challenge_token text default null,
  p_gateway_id uuid default null,
  p_gateway_timestamp timestamptz default null,
  p_gateway_nonce text default null,
  p_gateway_signature text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_trainer_id uuid;
  v_org_member_id uuid;
  v_gate public.branch_gate_configs;
  v_beacon public.branch_gate_beacons;
  v_proof record;
  v_existing_event public.gate_attendance_events;
  v_distance_m double precision;
  v_can_test boolean := false;
  v_effective_test boolean := false;
  v_open_shift public.staff_attendance_records;
  v_open_interval public.trainer_shift_intervals;
  v_new_shift_id uuid;
  v_new_interval_id uuid;
  v_event_id uuid;
  v_duration_min integer;
  v_final_type text;
  v_deduct boolean;
begin
  if v_uid is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  if p_event_type is null or p_event_type not in ('entry', 'exit', 'return', 'test_ping') then
    raise exception 'Invalid or NULL trainer gate event type' using errcode = '22023';
  end if;

  if nullif(trim(coalesce(p_idempotency_key, '')), '') is null or length(trim(p_idempotency_key)) < 8 then
    raise exception 'Valid idempotency key is required' using errcode = '22023';
  end if;

  if p_org_id is null or p_branch_id is null then
    raise exception 'Organization and branch IDs are required' using errcode = '22023';
  end if;

  if p_latitude is null or p_latitude < -90 or p_latitude > 90
     or p_longitude is null or p_longitude < -180 or p_longitude > 180 then
    raise exception 'Valid latitude (-90..90) and longitude (-180..180) are required' using errcode = '22023';
  end if;

  if p_gps_accuracy_m is null or p_gps_accuracy_m < 0 or p_gps_accuracy_m > 5000 then
    raise exception 'Valid GPS accuracy (0..5000m) is required' using errcode = '22023';
  end if;

  if p_dwell_seconds is not null and (p_dwell_seconds < 0 or p_dwell_seconds > 86400) then
    raise exception 'Invalid dwell_seconds range' using errcode = '22023';
  end if;

  if p_ble_rssi is not null and (p_ble_rssi < -120 or p_ble_rssi > 0) then
    raise exception 'Invalid ble_rssi range (-120..0)' using errcode = '22023';
  end if;

  if not public.is_org_member(p_org_id) then
    raise exception 'Not a member of organization' using errcode = '42501';
  end if;

  -- Serialize concurrent calls for the same (org, user, idempotency_key)
  perform pg_advisory_xact_lock(
    hashtextextended(p_org_id::text || ':' || v_uid::text || ':' || trim(p_idempotency_key), 0)
  );

  -- Idempotency check BEFORE charging rate-limit quota so duplicate retries are free
  select * into v_existing_event
  from public.gate_attendance_events
  where organization_id = p_org_id
    and user_id = v_uid
    and idempotency_key = p_idempotency_key;

  if found then
    return jsonb_build_object(
      'status', 'duplicate',
      'eventId', v_existing_event.id,
      'originalStatus', v_existing_event.status,
      'staffAttendanceRecordId', v_existing_event.staff_attendance_record_id,
      'rejectionReason', v_existing_event.rejection_reason
    );
  end if;

  -- Aggregate per-user/per-org rate limit independent of client-supplied p_branch_id
  -- Returns structured JSON (never uncaught RAISE EXCEPTION) so counter commits on failures
  if not public._consume_gate_rate_limit(
    'trainer_org:' || p_org_id::text || ':' || v_uid::text,
    60,
    20
  ) then
    return jsonb_build_object(
      'status', 'rate_limited',
      'reason', 'RATE_LIMIT_EXCEEDED: Too many gate event requests'
    );
  end if;

  v_trainer_id := public.linked_trainer_id(p_org_id);
  if v_trainer_id is null then
    return jsonb_build_object('status', 'rejected', 'reason', 'Authenticated user is not linked to a trainer profile');
  end if;

  if not public.user_has_branch_access(p_org_id, p_branch_id) then
    return jsonb_build_object('status', 'rejected', 'reason', 'Trainer does not have access to this branch');
  end if;

  select id into v_org_member_id
  from public.organization_members
  where organization_id = p_org_id and user_id = v_uid and status = 'active'
  limit 1;

  select * into v_gate
  from public.branch_gate_configs
  where organization_id = p_org_id and branch_id = p_branch_id;

  if not found then
    return jsonb_build_object('status', 'rejected', 'reason', 'Gate configuration not found for branch');
  end if;

  -- Server-derived test mode: normal members cannot enable test mode via client payload
  v_can_test := public.user_has_permission(p_org_id, 'attendance.manage')
    or public.user_has_permission(p_org_id, 'branches.manage')
    or public.user_has_permission(p_org_id, 'settings.manage');

  if (p_is_test or p_event_type = 'test_ping') and not v_gate.test_mode and not v_can_test then
    return jsonb_build_object('status', 'rejected', 'reason', 'Test mode requires branch test_mode enabled or attendance.manage permission');
  end if;

  v_effective_test := v_gate.test_mode or ((p_is_test or p_event_type = 'test_ping') and v_can_test);

  if not v_gate.auto_attendance_enabled and not v_effective_test then
    insert into public.gate_attendance_events (
      organization_id, branch_id, user_id, actor_role, trainer_id, idempotency_key,
      event_type, gps_accuracy_m, ble_rssi, dwell_seconds, device_id,
      is_test_mode, status, rejection_reason, event_occurred_at
    ) values (
      p_org_id, p_branch_id, v_uid, 'trainer', v_trainer_id, p_idempotency_key,
      p_event_type, p_gps_accuracy_m, p_ble_rssi, p_dwell_seconds, p_device_id,
      false, 'rejected', 'Automatic gate attendance is disabled for this branch', p_event_occurred_at
    ) returning id into v_event_id;

    return jsonb_build_object('status', 'rejected', 'eventId', v_event_id, 'reason', 'Automatic gate attendance is disabled for this branch');
  end if;

  if v_gate.latitude is null or v_gate.longitude is null then
    return jsonb_build_object('status', 'rejected', 'reason', 'Branch gate coordinates are not configured');
  end if;

  if p_gps_accuracy_m is null or p_gps_accuracy_m > v_gate.max_accuracy_m then
    insert into public.gate_attendance_events (
      organization_id, branch_id, user_id, actor_role, trainer_id, idempotency_key,
      event_type, gps_accuracy_m, ble_rssi, dwell_seconds, device_id,
      is_test_mode, status, rejection_reason, event_occurred_at
    ) values (
      p_org_id, p_branch_id, v_uid, 'trainer', v_trainer_id, p_idempotency_key,
      p_event_type, p_gps_accuracy_m, p_ble_rssi, p_dwell_seconds, p_device_id,
      v_effective_test, 'rejected', 'GPS accuracy exceeds threshold', p_event_occurred_at
    ) returning id into v_event_id;

    return jsonb_build_object('status', 'rejected', 'eventId', v_event_id, 'reason', 'GPS accuracy exceeds threshold');
  end if;

  v_distance_m := public.calculate_haversine_distance_m(
    v_gate.latitude::double precision,
    v_gate.longitude::double precision,
    p_latitude,
    p_longitude
  );

  if p_event_type in ('entry', 'return', 'test_ping') and v_distance_m > v_gate.geofence_radius_m then
    insert into public.gate_attendance_events (
      organization_id, branch_id, user_id, actor_role, trainer_id, idempotency_key,
      event_type, gps_accuracy_m, distance_from_gate_m, ble_rssi, dwell_seconds, device_id,
      is_test_mode, status, rejection_reason, event_occurred_at
    ) values (
      p_org_id, p_branch_id, v_uid, 'trainer', v_trainer_id, p_idempotency_key,
      p_event_type, p_gps_accuracy_m, round(v_distance_m::numeric, 2), p_ble_rssi, p_dwell_seconds, p_device_id,
      v_effective_test, 'rejected', 'Outside configured branch geofence radius', p_event_occurred_at
    ) returning id into v_event_id;

    return jsonb_build_object('status', 'rejected', 'eventId', v_event_id, 'reason', 'Outside configured branch geofence radius');
  end if;

  if (p_event_type in ('entry', 'return') and coalesce(p_dwell_seconds, 0) < v_gate.entry_dwell_seconds)
     or (p_event_type = 'exit' and coalesce(p_dwell_seconds, 0) < v_gate.exit_dwell_seconds) then
    insert into public.gate_attendance_events (
      organization_id, branch_id, user_id, actor_role, trainer_id, idempotency_key,
      event_type, gps_accuracy_m, distance_from_gate_m, ble_rssi, dwell_seconds, device_id,
      is_test_mode, status, rejection_reason, event_occurred_at
    ) values (
      p_org_id, p_branch_id, v_uid, 'trainer', v_trainer_id, p_idempotency_key,
      p_event_type, p_gps_accuracy_m, round(v_distance_m::numeric, 2), p_ble_rssi, p_dwell_seconds, p_device_id,
      v_effective_test, 'rejected', 'Dwell duration threshold not met', p_event_occurred_at
    ) returning id into v_event_id;

    return jsonb_build_object('status', 'rejected', 'eventId', v_event_id, 'reason', 'Dwell duration threshold not met');
  end if;

  if nullif(trim(coalesce(p_beacon_uuid, '')), '') is not null then
    select * into v_beacon
    from public.branch_gate_beacons
    where organization_id = p_org_id
      and branch_id = p_branch_id
      and is_active = true
      and lower(beacon_uuid) = lower(trim(p_beacon_uuid))
      and (major is null or major = p_beacon_major)
      and (minor is null or minor = p_beacon_minor)
    limit 1;
  end if;

  if (p_event_type in ('entry', 'return') and v_gate.require_ble_for_entry)
     or (p_event_type = 'exit' and v_gate.require_ble_or_direction_for_exit) then
    if v_beacon.id is null or p_ble_rssi is null or p_ble_rssi < v_beacon.rssi_threshold then
      insert into public.gate_attendance_events (
        organization_id, branch_id, user_id, actor_role, trainer_id, beacon_id, idempotency_key,
        event_type, gps_accuracy_m, distance_from_gate_m, ble_rssi, dwell_seconds, device_id,
        is_test_mode, status, rejection_reason, event_occurred_at
      ) values (
        p_org_id, p_branch_id, v_uid, 'trainer', v_trainer_id, v_beacon.id, p_idempotency_key,
        p_event_type, p_gps_accuracy_m, round(v_distance_m::numeric, 2), p_ble_rssi, p_dwell_seconds, p_device_id,
        v_effective_test, 'rejected', 'Registered gate BLE beacon proximity not verified', p_event_occurred_at
      ) returning id into v_event_id;

      return jsonb_build_object('status', 'rejected', 'eventId', v_event_id, 'reason', 'Registered gate BLE beacon proximity not verified');
    end if;

    if (p_event_type in ('entry', 'return') and v_beacon.zone = 'outside')
       or (p_event_type = 'exit' and v_beacon.zone = 'inside') then
      insert into public.gate_attendance_events (
        organization_id, branch_id, user_id, actor_role, trainer_id, beacon_id, idempotency_key,
        event_type, gps_accuracy_m, distance_from_gate_m, ble_rssi, dwell_seconds, device_id,
        is_test_mode, status, rejection_reason, event_occurred_at
      ) values (
        p_org_id, p_branch_id, v_uid, 'trainer', v_trainer_id, v_beacon.id, p_idempotency_key,
        p_event_type, p_gps_accuracy_m, round(v_distance_m::numeric, 2), p_ble_rssi, p_dwell_seconds, p_device_id,
        v_effective_test, 'rejected', 'Beacon zone mismatch for requested event direction', p_event_occurred_at
      ) returning id into v_event_id;

      return jsonb_build_object('status', 'rejected', 'eventId', v_event_id, 'reason', 'Beacon zone mismatch for requested event direction');
    end if;
  end if;

  if not v_effective_test then
    select * into v_proof
    from public._verify_gate_proof(
      p_org_id, p_branch_id, v_uid, p_event_type, p_idempotency_key, v_beacon.id,
      p_latitude, p_longitude, p_gps_accuracy_m, p_dwell_seconds, p_ble_rssi,
      p_challenge_token, p_gateway_id, p_gateway_timestamp, p_gateway_nonce, p_gateway_signature
    );

    if not coalesce(v_proof.verified, false) then
      insert into public.gate_attendance_events (
        organization_id, branch_id, user_id, actor_role, trainer_id, beacon_id, idempotency_key,
        event_type, gps_accuracy_m, distance_from_gate_m, ble_rssi, dwell_seconds, device_id,
        is_test_mode, status, rejection_reason, event_occurred_at
      ) values (
        p_org_id, p_branch_id, v_uid, 'trainer', v_trainer_id, v_beacon.id, p_idempotency_key,
        p_event_type, p_gps_accuracy_m, round(v_distance_m::numeric, 2), p_ble_rssi, p_dwell_seconds, p_device_id,
        false, 'rejected', coalesce(v_proof.failure_reason, 'Gate proof verification failed'), p_event_occurred_at
      ) returning id into v_event_id;

      return jsonb_build_object(
        'status', 'rejected',
        'eventId', v_event_id,
        'reason', coalesce(v_proof.failure_reason, 'Gate proof verification failed')
      );
    end if;

    -- Update operational gate-health telemetry ONLY for verified non-test events
    update public.branch_gate_configs
    set last_detection_at = statement_timestamp()
    where id = v_gate.id;

    if v_beacon.id is not null then
      update public.branch_gate_beacons
      set last_seen_at = statement_timestamp(),
          last_rssi = p_ble_rssi
      where id = v_beacon.id;
    end if;
  end if;

  if v_effective_test then
    insert into public.gate_attendance_events (
      organization_id, branch_id, user_id, actor_role, trainer_id, beacon_id, idempotency_key,
      event_type, source, gps_accuracy_m, distance_from_gate_m, ble_rssi, dwell_seconds, device_id,
      is_test_mode, status, event_occurred_at
    ) values (
      p_org_id, p_branch_id, v_uid, 'trainer', v_trainer_id, v_beacon.id, p_idempotency_key,
      p_event_type, 'test_simulation', p_gps_accuracy_m, round(v_distance_m::numeric, 2), p_ble_rssi, p_dwell_seconds, p_device_id,
      true, 'test_only', p_event_occurred_at
    ) returning id into v_event_id;

    return jsonb_build_object(
      'status', 'test_only',
      'eventId', v_event_id,
      'distanceMeters', round(v_distance_m::numeric, 2)
    );
  end if;

  select * into v_open_shift
  from public.staff_attendance_records
  where organization_id = p_org_id
    and user_id = v_uid
    and check_out_at is null
  for update;

  -- Critical branch-isolation guard: open shift at Branch A cannot be touched from Branch B
  if v_open_shift.id is not null and v_open_shift.branch_id <> p_branch_id then
    insert into public.gate_attendance_events (
      organization_id, branch_id, user_id, actor_role, trainer_id, beacon_id, gateway_id, challenge_id, idempotency_key,
      event_type, source, gps_accuracy_m, distance_from_gate_m, ble_rssi, dwell_seconds, device_id,
      is_test_mode, status, rejection_reason, staff_attendance_record_id, event_occurred_at
    ) values (
      p_org_id, p_branch_id, v_uid, 'trainer', v_trainer_id, v_beacon.id, v_proof.gateway_id, v_proof.challenge_id, p_idempotency_key,
      p_event_type, v_proof.source, p_gps_accuracy_m, round(v_distance_m::numeric, 2), p_ble_rssi, p_dwell_seconds, p_device_id,
      false, 'rejected', 'Trainer already has an open shift at another branch; cross-branch entry/exit/return is not allowed',
      v_open_shift.id, p_event_occurred_at
    ) returning id into v_event_id;

    return jsonb_build_object(
      'status', 'rejected',
      'eventId', v_event_id,
      'reason', 'Trainer already has an open shift at another branch; cross-branch entry/exit/return is not allowed'
    );
  end if;

  -- Strict Trainer Shift State Machine:
  --   * entry:  allowed ONLY when no open shift exists
  --   * return: requires BOTH an open shift AND an open exit interval
  --   * exit:   requires an open shift currently on_duty_inside with NO open exit interval
  if p_event_type = 'entry' then
    if v_open_shift.id is not null then
      insert into public.gate_attendance_events (
        organization_id, branch_id, user_id, actor_role, trainer_id, beacon_id, gateway_id, challenge_id, idempotency_key,
        event_type, source, gps_accuracy_m, distance_from_gate_m, ble_rssi, dwell_seconds, device_id,
        is_test_mode, status, rejection_reason, staff_attendance_record_id, event_occurred_at
      ) values (
        p_org_id, p_branch_id, v_uid, 'trainer', v_trainer_id, v_beacon.id, v_proof.gateway_id, v_proof.challenge_id, p_idempotency_key,
        'entry', v_proof.source, p_gps_accuracy_m, round(v_distance_m::numeric, 2), p_ble_rssi, p_dwell_seconds, p_device_id,
        false, 'rejected', 'Trainer already has an open shift; cannot start a new shift with entry',
        v_open_shift.id, p_event_occurred_at
      ) returning id into v_event_id;

      return jsonb_build_object(
        'status', 'rejected',
        'eventId', v_event_id,
        'reason', 'Trainer already has an open shift; cannot start a new shift with entry'
      );
    end if;

    insert into public.staff_attendance_records (
      organization_id, branch_id, user_id, org_member_id, trainer_id,
      check_in_at, status, method, shift_state, device_metadata
    ) values (
      p_org_id, p_branch_id, v_uid, v_org_member_id, v_trainer_id,
      statement_timestamp(), 'present', 'app', 'on_duty_inside',
      jsonb_build_object('source', v_proof.source, 'beacon_id', v_beacon.id, 'gateway_id', v_proof.gateway_id)
    ) returning id into v_new_shift_id;

    insert into public.gate_attendance_events (
      organization_id, branch_id, user_id, actor_role, trainer_id, beacon_id, gateway_id, challenge_id, idempotency_key,
      event_type, source, gps_accuracy_m, distance_from_gate_m, ble_rssi, dwell_seconds, device_id,
      is_test_mode, status, staff_attendance_record_id, event_occurred_at
    ) values (
      p_org_id, p_branch_id, v_uid, 'trainer', v_trainer_id, v_beacon.id, v_proof.gateway_id, v_proof.challenge_id, p_idempotency_key,
      'entry', v_proof.source, p_gps_accuracy_m, round(v_distance_m::numeric, 2), p_ble_rssi, p_dwell_seconds, p_device_id,
      false, 'accepted', v_new_shift_id, p_event_occurred_at
    ) returning id into v_event_id;

    return jsonb_build_object(
      'status', 'accepted',
      'action', 'shift_started',
      'shiftId', v_new_shift_id,
      'shiftState', 'on_duty_inside',
      'eventId', v_event_id
    );

  elsif p_event_type = 'return' then
    if v_open_shift.id is null then
      insert into public.gate_attendance_events (
        organization_id, branch_id, user_id, actor_role, trainer_id, beacon_id, gateway_id, challenge_id, idempotency_key,
        event_type, source, gps_accuracy_m, distance_from_gate_m, ble_rssi, dwell_seconds, device_id,
        is_test_mode, status, rejection_reason, event_occurred_at
      ) values (
        p_org_id, p_branch_id, v_uid, 'trainer', v_trainer_id, v_beacon.id, v_proof.gateway_id, v_proof.challenge_id, p_idempotency_key,
        'return', v_proof.source, p_gps_accuracy_m, round(v_distance_m::numeric, 2), p_ble_rssi, p_dwell_seconds, p_device_id,
        false, 'rejected', 'No open shift exists to return to', p_event_occurred_at
      ) returning id into v_event_id;

      return jsonb_build_object('status', 'rejected', 'eventId', v_event_id, 'reason', 'No open shift exists to return to');
    end if;

    select * into v_open_interval
    from public.trainer_shift_intervals
    where staff_attendance_id = v_open_shift.id
      and status = 'open'
    for update;

    if not found then
      insert into public.gate_attendance_events (
        organization_id, branch_id, user_id, actor_role, trainer_id, beacon_id, gateway_id, challenge_id, idempotency_key,
        event_type, source, gps_accuracy_m, distance_from_gate_m, ble_rssi, dwell_seconds, device_id,
        is_test_mode, status, rejection_reason, staff_attendance_record_id, event_occurred_at
      ) values (
        p_org_id, p_branch_id, v_uid, 'trainer', v_trainer_id, v_beacon.id, v_proof.gateway_id, v_proof.challenge_id, p_idempotency_key,
        'return', v_proof.source, p_gps_accuracy_m, round(v_distance_m::numeric, 2), p_ble_rssi, p_dwell_seconds, p_device_id,
        false, 'rejected', 'Trainer has no open exit interval to return from', v_open_shift.id, p_event_occurred_at
      ) returning id into v_event_id;

      return jsonb_build_object('status', 'rejected', 'eventId', v_event_id, 'reason', 'Trainer has no open exit interval to return from');
    end if;

    -- Mutual consistency check between locked open shift_state and locked open interval_type
    if (v_open_interval.interval_type in ('short_personal_exit', 'unclassified_exit') and v_open_shift.shift_state <> 'temporarily_outside')
       or (v_open_interval.interval_type = 'break' and v_open_shift.shift_state <> 'on_break')
       or (v_open_interval.interval_type = 'official_gym_work' and v_open_shift.shift_state <> 'official_work_outside') then
      insert into public.gate_attendance_events (
        organization_id, branch_id, user_id, actor_role, trainer_id, beacon_id, gateway_id, challenge_id, idempotency_key,
        event_type, source, gps_accuracy_m, distance_from_gate_m, ble_rssi, dwell_seconds, device_id,
        is_test_mode, status, rejection_reason, staff_attendance_record_id, event_occurred_at
      ) values (
        p_org_id, p_branch_id, v_uid, 'trainer', v_trainer_id, v_beacon.id, v_proof.gateway_id, v_proof.challenge_id, p_idempotency_key,
        'return', v_proof.source, p_gps_accuracy_m, round(v_distance_m::numeric, 2), p_ble_rssi, p_dwell_seconds, p_device_id,
        false, 'rejected', 'Trainer shift_state and open interval_type are inconsistent', v_open_shift.id, p_event_occurred_at
      ) returning id into v_event_id;

      return jsonb_build_object(
        'status', 'rejected',
        'eventId', v_event_id,
        'reason', 'Trainer shift_state and open interval_type are inconsistent'
      );
    end if;

    v_duration_min := greatest(0, round(extract(epoch from (statement_timestamp() - v_open_interval.started_at)) / 60.0)::integer);
    v_final_type := v_open_interval.interval_type;
    if v_final_type = 'unclassified_exit' and v_duration_min <= v_gate.trainer_short_exit_grace_minutes then
      v_final_type := 'short_personal_exit';
    end if;
    v_deduct := (v_final_type = 'break' and v_gate.trainer_deduct_break_from_hours)
                or (v_final_type = 'unclassified_exit' and v_duration_min > v_gate.trainer_short_exit_grace_minutes);

    update public.trainer_shift_intervals set
      status = 'closed',
      ended_at = statement_timestamp(),
      duration_minutes = v_duration_min,
      interval_type = v_final_type,
      deduct_from_shift = v_deduct,
      updated_at = statement_timestamp()
    where id = v_open_interval.id;

    if v_final_type = 'break' and v_gate.trainer_deduct_break_from_hours then
      update public.staff_attendance_records
      set break_minutes = break_minutes + v_duration_min
      where id = v_open_shift.id;
    elsif v_final_type = 'official_gym_work' then
      update public.staff_attendance_records
      set official_work_outside_minutes = official_work_outside_minutes + v_duration_min
      where id = v_open_shift.id;
    elsif v_final_type = 'unclassified_exit' and v_duration_min > v_gate.trainer_short_exit_grace_minutes then
      update public.staff_attendance_records
      set needs_manager_review = true
      where id = v_open_shift.id;
    end if;

    update public.staff_attendance_records
    set shift_state = 'on_duty_inside',
        updated_at = statement_timestamp()
    where id = v_open_shift.id;

    insert into public.gate_attendance_events (
      organization_id, branch_id, user_id, actor_role, trainer_id, beacon_id, gateway_id, challenge_id, idempotency_key,
      event_type, source, gps_accuracy_m, distance_from_gate_m, ble_rssi, dwell_seconds, device_id,
      is_test_mode, status, staff_attendance_record_id, event_occurred_at
    ) values (
      p_org_id, p_branch_id, v_uid, 'trainer', v_trainer_id, v_beacon.id, v_proof.gateway_id, v_proof.challenge_id, p_idempotency_key,
      'return', v_proof.source, p_gps_accuracy_m, round(v_distance_m::numeric, 2), p_ble_rssi, p_dwell_seconds, p_device_id,
      false, 'accepted', v_open_shift.id, p_event_occurred_at
    ) returning id into v_event_id;

    return jsonb_build_object(
      'status', 'accepted',
      'action', 'shift_resumed',
      'shiftId', v_open_shift.id,
      'shiftState', 'on_duty_inside',
      'eventId', v_event_id
    );

  else
    -- exit
    if v_open_shift.id is null then
      insert into public.gate_attendance_events (
        organization_id, branch_id, user_id, actor_role, trainer_id, beacon_id, gateway_id, challenge_id, idempotency_key,
        event_type, source, gps_accuracy_m, distance_from_gate_m, ble_rssi, dwell_seconds, device_id,
        is_test_mode, status, rejection_reason, event_occurred_at
      ) values (
        p_org_id, p_branch_id, v_uid, 'trainer', v_trainer_id, v_beacon.id, v_proof.gateway_id, v_proof.challenge_id, p_idempotency_key,
        'exit', v_proof.source, p_gps_accuracy_m, round(v_distance_m::numeric, 2), p_ble_rssi, p_dwell_seconds, p_device_id,
        false, 'rejected', 'No open shift exists to record temporary exit', p_event_occurred_at
      ) returning id into v_event_id;

      return jsonb_build_object('status', 'rejected', 'eventId', v_event_id, 'reason', 'No open shift exists to record temporary exit');
    end if;

    select * into v_open_interval
    from public.trainer_shift_intervals
    where staff_attendance_id = v_open_shift.id
      and status = 'open'
    for update;

    if found or v_open_shift.shift_state <> 'on_duty_inside' then
      insert into public.gate_attendance_events (
        organization_id, branch_id, user_id, actor_role, trainer_id, beacon_id, gateway_id, challenge_id, idempotency_key,
        event_type, source, gps_accuracy_m, distance_from_gate_m, ble_rssi, dwell_seconds, device_id,
        is_test_mode, status, rejection_reason, staff_attendance_record_id, event_occurred_at
      ) values (
        p_org_id, p_branch_id, v_uid, 'trainer', v_trainer_id, v_beacon.id, v_proof.gateway_id, v_proof.challenge_id, p_idempotency_key,
        'exit', v_proof.source, p_gps_accuracy_m, round(v_distance_m::numeric, 2), p_ble_rssi, p_dwell_seconds, p_device_id,
        false, 'rejected', 'Trainer is already outside on an open exit interval', v_open_shift.id, p_event_occurred_at
      ) returning id into v_event_id;

      return jsonb_build_object('status', 'rejected', 'eventId', v_event_id, 'reason', 'Trainer is already outside on an open exit interval');
    end if;

    insert into public.trainer_shift_intervals (
      organization_id, branch_id, staff_attendance_id, user_id, trainer_id,
      interval_type, status, started_at
    ) values (
      p_org_id, p_branch_id, v_open_shift.id, v_uid, v_trainer_id,
      'unclassified_exit', 'open', statement_timestamp()
    ) returning id into v_new_interval_id;

    update public.staff_attendance_records
    set shift_state = 'temporarily_outside',
        updated_at = statement_timestamp()
    where id = v_open_shift.id;

    insert into public.gate_attendance_events (
      organization_id, branch_id, user_id, actor_role, trainer_id, beacon_id, gateway_id, challenge_id, idempotency_key,
      event_type, source, gps_accuracy_m, distance_from_gate_m, ble_rssi, dwell_seconds, device_id,
      is_test_mode, status, staff_attendance_record_id, event_occurred_at
    ) values (
      p_org_id, p_branch_id, v_uid, 'trainer', v_trainer_id, v_beacon.id, v_proof.gateway_id, v_proof.challenge_id, p_idempotency_key,
      'exit', v_proof.source, p_gps_accuracy_m, round(v_distance_m::numeric, 2), p_ble_rssi, p_dwell_seconds, p_device_id,
      false, 'accepted', v_open_shift.id, p_event_occurred_at
    ) returning id into v_event_id;

    return jsonb_build_object(
      'status', 'accepted',
      'action', 'temporary_exit_recorded',
      'shiftId', v_open_shift.id,
      'intervalId', v_new_interval_id,
      'shiftState', 'temporarily_outside',
      'eventId', v_event_id
    );
  end if;
end;
$$;

revoke all on function public.process_trainer_gate_event(
  uuid, uuid, text, text, double precision, double precision, double precision,
  integer, text, integer, integer, integer, text, boolean, timestamptz,
  text, uuid, timestamptz, text, text
) from public, anon;
grant execute on function public.process_trainer_gate_event(
  uuid, uuid, text, text, double precision, double precision, double precision,
  integer, text, integer, integer, integer, text, boolean, timestamptz,
  text, uuid, timestamptz, text, text
) to authenticated;

-- ---------------------------------------------------------------------------
-- 13. RPCs: classify_trainer_exit_interval & correct_trainer_shift_interval
-- ---------------------------------------------------------------------------

create or replace function public.classify_trainer_exit_interval(
  p_org_id uuid,
  p_interval_id uuid,
  p_interval_type text,
  p_notes text default null
)
returns public.trainer_shift_intervals
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_interval public.trainer_shift_intervals;
  v_shift public.staff_attendance_records;
  v_gate public.branch_gate_configs;
  v_is_manager boolean;
  v_deduct boolean := false;
  v_new_shift_state text;
begin
  if v_uid is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  if p_interval_type not in ('short_personal_exit', 'break', 'official_gym_work') then
    raise exception 'Invalid interval classification: %', p_interval_type using errcode = '22023';
  end if;

  select * into v_interval
  from public.trainer_shift_intervals
  where id = p_interval_id and organization_id = p_org_id
  for update;

  if not found then
    raise exception 'Trainer shift interval not found' using errcode = 'P0002';
  end if;

  select * into v_shift
  from public.staff_attendance_records
  where id = v_interval.staff_attendance_id and organization_id = p_org_id
  for update;

  if v_shift.is_payroll_finalized then
    raise exception 'Cannot alter finalized payroll attendance record' using errcode = '42501';
  end if;

  v_is_manager := public.user_has_permission(p_org_id, 'attendance.manage')
    and public.user_has_branch_access(p_org_id, v_interval.branch_id);

  select * into v_gate
  from public.branch_gate_configs
  where organization_id = p_org_id and branch_id = v_interval.branch_id;

  if not v_is_manager then
    if v_interval.user_id <> v_uid then
      raise exception 'Not authorized to classify another trainer exit interval' using errcode = '42501';
    end if;
    if v_interval.status <> 'open' or v_shift.check_out_at is not null then
      raise exception 'Closed intervals can only be corrected by an authorized manager with a mandatory reason' using errcode = '42501';
    end if;
    if coalesce(v_gate.trainer_allow_self_classification, true) = false then
      raise exception 'Self-classification is disabled; manager approval required' using errcode = '42501';
    end if;
  elsif (v_interval.status <> 'open' or v_interval.user_id <> v_uid)
        and nullif(trim(coalesce(p_notes, '')), '') is null then
    raise exception 'Manager classification override on closed/other trainer intervals requires a mandatory reason' using errcode = '22023';
  end if;

  v_deduct := (p_interval_type = 'break' and coalesce(v_gate.trainer_deduct_break_from_hours, true));

  update public.trainer_shift_intervals set
    interval_type = p_interval_type,
    deduct_from_shift = v_deduct,
    notes = coalesce(nullif(trim(p_notes), ''), notes),
    classified_by = v_uid,
    classified_at = statement_timestamp(),
    updated_at = statement_timestamp()
  where id = v_interval.id
  returning * into v_interval;

  if v_interval.status = 'open' and v_shift.check_out_at is null then
    v_new_shift_state := case p_interval_type
      when 'break' then 'on_break'
      when 'official_gym_work' then 'official_work_outside'
      else 'temporarily_outside'
    end;
    update public.staff_attendance_records
    set shift_state = v_new_shift_state,
        updated_at = statement_timestamp()
    where id = v_interval.staff_attendance_id;
  elsif v_shift.check_out_at is not null then
    -- Recalculate closed shift totals after authorized manager correction
    perform public._recalculate_trainer_shift_hours(v_shift.id);
  end if;

  perform public.record_audit_event(
    p_org_id,
    'attendance.trainer_interval_classified',
    'trainer_shift_interval',
    v_interval.id,
    jsonb_build_object(
      'interval_type', p_interval_type,
      'deduct_from_shift', v_deduct,
      'is_manager_override', v_is_manager and (v_interval.user_id <> v_uid or v_interval.status = 'closed'),
      'notes', p_notes
    )
  );

  return v_interval;
end;
$$;

revoke all on function public.classify_trainer_exit_interval(uuid, uuid, text, text) from public, anon;
grant execute on function public.classify_trainer_exit_interval(uuid, uuid, text, text) to authenticated;

-- Internal recalculation helper used by end_trainer_shift and manager corrections
create or replace function public._recalculate_trainer_shift_hours(p_shift_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_shift public.staff_attendance_records;
  v_gate public.branch_gate_configs;
  v_deduct_break boolean;
  v_count_official boolean;
  v_grace_min integer;
  v_break_min integer := 0;
  v_official_min integer := 0;
  v_unclassified_long_min integer := 0;
  v_deducted_min integer := 0;
  v_net_sec numeric;
  v_net_hours numeric(6, 2);
begin
  select * into v_shift
  from public.staff_attendance_records
  where id = p_shift_id
  for update;

  if not found or v_shift.check_out_at is null or v_shift.is_payroll_finalized then
    return;
  end if;

  select * into v_gate
  from public.branch_gate_configs
  where organization_id = v_shift.organization_id and branch_id = v_shift.branch_id;

  v_deduct_break := coalesce(v_gate.trainer_deduct_break_from_hours, true);
  v_count_official := coalesce(v_gate.trainer_count_official_work_in_hours, true);
  v_grace_min := coalesce(v_gate.trainer_short_exit_grace_minutes, 15);

  select
    coalesce(sum(duration_minutes) filter (where interval_type = 'break'), 0),
    coalesce(sum(duration_minutes) filter (where interval_type = 'official_gym_work'), 0),
    coalesce(sum(duration_minutes) filter (where interval_type = 'unclassified_exit' and duration_minutes > v_grace_min), 0)
  into v_break_min, v_official_min, v_unclassified_long_min
  from public.trainer_shift_intervals
  where staff_attendance_id = p_shift_id;

  v_deducted_min :=
    (case when v_deduct_break then v_break_min else 0 end) +
    (case when v_count_official then 0 else v_official_min end) +
    v_unclassified_long_min;

  v_net_sec := greatest(0, extract(epoch from (v_shift.check_out_at - v_shift.check_in_at)) - (v_deducted_min * 60.0));
  v_net_hours := round((v_net_sec / 3600.0)::numeric, 2);

  update public.staff_attendance_records set
    break_minutes = v_break_min,
    official_work_outside_minutes = v_official_min,
    working_hours = v_net_hours,
    needs_manager_review = (v_unclassified_long_min > 0),
    updated_at = statement_timestamp()
  where id = p_shift_id;
end;
$$;

revoke all on function public._recalculate_trainer_shift_hours(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 14. RPC: end_trainer_shift
-- ---------------------------------------------------------------------------

create or replace function public.end_trainer_shift(
  p_org_id uuid,
  p_shift_id uuid,
  p_reason text default null
)
returns public.staff_attendance_records
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_shift public.staff_attendance_records;
  v_gate public.branch_gate_configs;
  v_is_manager boolean;
  v_open_interval public.trainer_shift_intervals;
  v_now timestamptz := statement_timestamp();
  v_open_min integer := 0;
  v_grace_min integer;
  v_final_type text;
  v_deduct_break boolean;
  v_count_official boolean;
  v_break_min integer := 0;
  v_official_min integer := 0;
  v_unclassified_long_min integer := 0;
  v_deducted_min integer := 0;
  v_net_sec numeric;
  v_net_hours numeric(6, 2);
begin
  if v_uid is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  select * into v_shift
  from public.staff_attendance_records
  where id = p_shift_id and organization_id = p_org_id
  for update;

  if not found then
    raise exception 'Shift record not found' using errcode = 'P0002';
  end if;

  if v_shift.check_out_at is not null then
    raise exception 'Shift is already ended' using errcode = '22023';
  end if;

  if v_shift.is_payroll_finalized then
    raise exception 'Cannot alter finalized payroll attendance record' using errcode = '42501';
  end if;

  v_is_manager := public.user_has_permission(p_org_id, 'attendance.manage')
    and public.user_has_branch_access(p_org_id, v_shift.branch_id);

  if v_shift.user_id <> v_uid then
    if not v_is_manager then
      raise exception 'Insufficient permissions to end another trainer shift' using errcode = '42501';
    end if;
    if nullif(trim(coalesce(p_reason, '')), '') is null then
      raise exception 'A mandatory audit reason is required when a manager ends a trainer shift' using errcode = '22023';
    end if;
  end if;

  select * into v_gate
  from public.branch_gate_configs
  where organization_id = p_org_id and branch_id = v_shift.branch_id;

  v_deduct_break := coalesce(v_gate.trainer_deduct_break_from_hours, true);
  v_count_official := coalesce(v_gate.trainer_count_official_work_in_hours, true);
  v_grace_min := coalesce(v_gate.trainer_short_exit_grace_minutes, 15);

  select * into v_open_interval
  from public.trainer_shift_intervals
  where staff_attendance_id = v_shift.id and status = 'open'
  for update;

  if found then
    v_open_min := greatest(0, round(extract(epoch from (v_now - v_open_interval.started_at)) / 60.0)::integer);
    v_final_type := v_open_interval.interval_type;
    if v_final_type = 'unclassified_exit' and v_open_min <= v_grace_min then
      v_final_type := 'short_personal_exit';
    end if;

    update public.trainer_shift_intervals set
      status = 'closed',
      ended_at = v_now,
      duration_minutes = v_open_min,
      interval_type = v_final_type,
      deduct_from_shift = (v_final_type = 'break' and v_deduct_break)
                          or (v_final_type = 'unclassified_exit' and v_open_min > v_grace_min),
      updated_at = v_now
    where id = v_open_interval.id;
  end if;

  select
    coalesce(sum(duration_minutes) filter (where interval_type = 'break'), 0),
    coalesce(sum(duration_minutes) filter (where interval_type = 'official_gym_work'), 0),
    coalesce(sum(duration_minutes) filter (where interval_type = 'unclassified_exit' and duration_minutes > v_grace_min), 0)
  into v_break_min, v_official_min, v_unclassified_long_min
  from public.trainer_shift_intervals
  where staff_attendance_id = v_shift.id;

  v_deducted_min :=
    (case when v_deduct_break then v_break_min else 0 end) +
    (case when v_count_official then 0 else v_official_min end) +
    v_unclassified_long_min;

  v_net_sec := greatest(0, extract(epoch from (v_now - v_shift.check_in_at)) - (v_deducted_min * 60.0));
  v_net_hours := round((v_net_sec / 3600.0)::numeric, 2);

  update public.staff_attendance_records set
    check_out_at = v_now,
    shift_state = 'shift_ended',
    break_minutes = v_break_min,
    official_work_outside_minutes = v_official_min,
    working_hours = v_net_hours,
    needs_manager_review = (v_unclassified_long_min > 0),
    correction_reason = case when v_shift.user_id <> v_uid then trim(p_reason) else correction_reason end,
    corrected_by = case when v_shift.user_id <> v_uid then v_uid else corrected_by end,
    corrected_at = case when v_shift.user_id <> v_uid then v_now else corrected_at end,
    updated_at = v_now
  where id = v_shift.id
  returning * into v_shift;

  perform public.record_audit_event(
    p_org_id,
    'attendance.trainer_shift_ended',
    'staff_attendance_record',
    v_shift.id,
    jsonb_build_object(
      'ended_by_manager', v_shift.user_id <> v_uid,
      'reason', p_reason,
      'break_minutes', v_break_min,
      'official_work_outside_minutes', v_official_min,
      'unclassified_long_minutes', v_unclassified_long_min,
      'deducted_minutes', v_deducted_min,
      'count_official_work_in_hours', v_count_official,
      'working_hours', v_net_hours,
      'needs_manager_review', (v_unclassified_long_min > 0)
    )
  );

  return v_shift;
end;
$$;

revoke all on function public.end_trainer_shift(uuid, uuid, text) from public, anon;
grant execute on function public.end_trainer_shift(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 15. RPCs: check_trainer_long_exits & run_scheduled_trainer_long_exit_check
--     Uses FOR UPDATE OF tsi SKIP LOCKED so overlapping cron runs never emit
--     duplicate escalation notifications.
-- ---------------------------------------------------------------------------

create or replace function public.check_trainer_long_exits(
  p_org_id uuid,
  p_branch_id uuid default null
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_count integer := 0;
  v_row record;
  v_mgr record;
begin
  if v_uid is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  if not public.is_org_member(p_org_id) then
    raise exception 'Not a member of organization' using errcode = '42501';
  end if;

  for v_row in
    select
      tsi.id as interval_id,
      tsi.branch_id,
      tsi.user_id as trainer_user_id,
      bgc.trainer_long_exit_alert_minutes,
      bgc.trainer_escalate_to_manager
    from public.trainer_shift_intervals tsi
    join public.branch_gate_configs bgc
      on bgc.organization_id = tsi.organization_id and bgc.branch_id = tsi.branch_id
    where tsi.organization_id = p_org_id
      and (p_branch_id is null or tsi.branch_id = p_branch_id)
      and tsi.status = 'open'
      and tsi.interval_type = 'unclassified_exit'
      and tsi.escalated_at is null
      and (
        tsi.user_id = v_uid
        or (
          (public.user_has_permission(p_org_id, 'attendance.view') or public.user_has_permission(p_org_id, 'attendance.manage'))
          and public.user_has_branch_access(p_org_id, tsi.branch_id)
        )
      )
      and tsi.started_at <= statement_timestamp() - make_interval(mins => bgc.trainer_long_exit_alert_minutes)
    for update of tsi skip locked
  loop
    insert into public.notifications (
      organization_id, recipient_id, title, body, type, link
    ) values (
      p_org_id,
      v_row.trainer_user_id,
      'Shift Exit Classification Needed',
      'You have been outside the gym gate for over ' || v_row.trainer_long_exit_alert_minutes || ' minutes. Please classify your status (Break, Official Work, or End Shift).',
      'warning',
      '/attendance'
    );

    if v_row.trainer_escalate_to_manager then
      for v_mgr in
        select om.user_id
        from public.organization_members om
        join public.roles r on r.id = om.role_id
        where om.organization_id = p_org_id
          and om.status = 'active'
          and om.user_id <> v_row.trainer_user_id
          and r.slug in ('owner', 'admin', 'manager')
          and (
            om.access_all_branches = true
            or exists (
              select 1 from public.member_branches mb
              where mb.member_id = om.id and mb.branch_id = v_row.branch_id
            )
          )
      loop
        insert into public.notifications (
          organization_id, recipient_id, title, body, type, link
        ) values (
          p_org_id,
          v_mgr.user_id,
          'Trainer Long Gate Exit Alert',
          'A trainer has been outside the branch gate for over ' || v_row.trainer_long_exit_alert_minutes || ' minutes with an open shift.',
          'warning',
          '/attendance'
        );
      end loop;
    end if;

    update public.trainer_shift_intervals
    set escalated_at = statement_timestamp(),
        updated_at = statement_timestamp()
    where id = v_row.interval_id;

    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$$;

revoke all on function public.check_trainer_long_exits(uuid, uuid) from public, anon;
grant execute on function public.check_trainer_long_exits(uuid, uuid) to authenticated;

create or replace function public.run_scheduled_trainer_long_exit_check()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer := 0;
  v_row record;
  v_mgr record;
begin
  for v_row in
    select
      tsi.id as interval_id,
      tsi.organization_id,
      tsi.branch_id,
      tsi.user_id as trainer_user_id,
      bgc.trainer_long_exit_alert_minutes,
      bgc.trainer_escalate_to_manager
    from public.trainer_shift_intervals tsi
    join public.branch_gate_configs bgc
      on bgc.organization_id = tsi.organization_id and bgc.branch_id = tsi.branch_id
    where tsi.status = 'open'
      and tsi.interval_type = 'unclassified_exit'
      and tsi.escalated_at is null
      and tsi.started_at <= statement_timestamp() - make_interval(mins => bgc.trainer_long_exit_alert_minutes)
    for update of tsi skip locked
  loop
    insert into public.notifications (
      organization_id, recipient_id, title, body, type, link
    ) values (
      v_row.organization_id,
      v_row.trainer_user_id,
      'Shift Exit Classification Needed',
      'You have been outside the gym gate for over ' || v_row.trainer_long_exit_alert_minutes || ' minutes. Please classify your status (Break, Official Work, or End Shift).',
      'warning',
      '/attendance'
    );

    if v_row.trainer_escalate_to_manager then
      for v_mgr in
        select om.user_id
        from public.organization_members om
        join public.roles r on r.id = om.role_id
        where om.organization_id = v_row.organization_id
          and om.status = 'active'
          and om.user_id <> v_row.trainer_user_id
          and r.slug in ('owner', 'admin', 'manager')
          and (
            om.access_all_branches = true
            or exists (
              select 1 from public.member_branches mb
              where mb.member_id = om.id and mb.branch_id = v_row.branch_id
            )
          )
      loop
        insert into public.notifications (
          organization_id, recipient_id, title, body, type, link
        ) values (
          v_row.organization_id,
          v_mgr.user_id,
          'Trainer Long Gate Exit Alert',
          'A trainer has been outside the branch gate for over ' || v_row.trainer_long_exit_alert_minutes || ' minutes with an open shift.',
          'warning',
          '/attendance'
        );
      end loop;
    end if;

    update public.trainer_shift_intervals
    set escalated_at = statement_timestamp(),
        updated_at = statement_timestamp()
    where id = v_row.interval_id;

    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$$;

revoke all on function public.run_scheduled_trainer_long_exit_check() from public, anon, authenticated;
grant execute on function public.run_scheduled_trainer_long_exit_check() to service_role;
