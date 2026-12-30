-- RPA Agent platform schema. Idempotent: safe to run at every start.
create table if not exists users (
  id serial primary key,
  name text not null,
  email text not null unique,
  role text not null check (role in ('builder','approver','operator','auditor','admin'))
);

create table if not exists rpas (
  id serial primary key,
  name text not null,
  site text not null,
  destination text not null,
  schedule_label text not null,
  schedule_time text,                              -- HH:MM in APP_TIMEZONE, null = manual only
  schedule_hours numeric not null default 24,      -- expected interval, for the freshness rule
  owner_id int not null references users(id),
  paused_by int references users(id),
  paused_reason text,
  paused_at timestamptz,
  retired_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists rpa_versions (
  id serial primary key,
  rpa_id int not null references rpas(id),
  n int not null,
  kind text not null default 'spec' check (kind in ('spec','drift')),
  state text not null check (state in ('draft','verified','dry_run_passed','submitted','approved','rejected','retired')),
  spec jsonb not null,
  spec_hash text not null,
  impact_class text not null default 'low' check (impact_class in ('low','medium','high')),
  impact jsonb not null default '{}',
  sample jsonb not null default '[]',
  built_by int not null references users(id),
  submitted_at timestamptz,
  decided_by int references users(id),
  decided_at timestamptz,
  decision_reason text,
  unique (rpa_id, n)
);
-- the version a schedule runs
alter table rpas add column if not exists active_version_id int references rpa_versions(id);

create table if not exists runs (
  id serial primary key,
  rpa_id int not null references rpas(id),
  version_id int not null references rpa_versions(id),
  trigger text not null check (trigger in ('schedule','manual')),
  triggered_by int references users(id),
  path text not null check (path in ('replay','llm')),
  status text not null check (status in ('success','failed')),
  drift boolean not null default false,
  started_at timestamptz not null,
  duration_ms int not null,
  tokens int not null default 0,
  cost_usd numeric(10,4) not null default 0,
  rows int not null default 0,
  output_hash text,
  worker text,
  error text
);
create index if not exists runs_rpa_started on runs (rpa_id, started_at desc);

create table if not exists run_steps (
  run_id int not null references runs(id),
  n int not null,
  how text not null check (how in ('replay','llm')),
  call text not null,
  result text not null,
  status text not null check (status in ('ok','failed')),
  duration_ms int not null,
  primary key (run_id, n)
);

create table if not exists run_checks (
  run_id int not null references runs(id),
  n int not null,
  label text not null,
  passed boolean not null,
  primary key (run_id, n)
);

create table if not exists audit_events (
  seq bigserial primary key,
  ts timestamptz not null default now(),
  actor text not null,
  event_type text not null,
  rpa_id int,
  subject text not null,
  detail text not null default '',
  payload jsonb not null default '{}',
  prev_hash text not null,
  hash text not null unique
);
create index if not exists audit_rpa on audit_events (rpa_id, seq desc);

create or replace function audit_events_immutable() returns trigger language plpgsql as $$
begin
  raise exception 'audit_events is append-only';
end $$;
drop trigger if exists audit_no_change on audit_events;
create trigger audit_no_change before update or delete on audit_events
  for each row execute function audit_events_immutable();
drop trigger if exists audit_no_truncate on audit_events;
create trigger audit_no_truncate before truncate on audit_events
  for each statement execute function audit_events_immutable();

-- Phase 2: scheduling, queue and workers.
alter table rpa_versions add column if not exists trace jsonb;      -- recorded replay baseline (placeholders only, never secrets)
alter table runs add column if not exists job_id int;

create table if not exists run_jobs (
  id serial primary key,
  rpa_id int not null references rpas(id),
  version_id int not null references rpa_versions(id),
  trigger text not null check (trigger in ('schedule','manual')),
  triggered_by int references users(id),
  scheduled_for timestamptz,                        -- the nominal time, for schedule jobs
  status text not null default 'queued' check (status in ('queued','running','done','failed','missed')),
  attempts int not null default 0,
  run_after timestamptz not null default now(),
  locked_by text,
  heartbeat_at timestamptz,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  run_id int,
  error text
);
-- never two active jobs for one RPA, and one job per scheduled slot
create unique index if not exists run_jobs_one_active on run_jobs (rpa_id) where status in ('queued','running');
create unique index if not exists run_jobs_slot on run_jobs (rpa_id, scheduled_for) where scheduled_for is not null;

create table if not exists workers (
  id text primary key,
  started_at timestamptz not null default now(),
  heartbeat_at timestamptz not null default now(),
  current_job int,
  jobs_done int not null default 0
);

-- Phase 3: dry runs from the Designer.
alter table runs drop constraint if exists runs_trigger_check;
alter table runs add constraint runs_trigger_check check (trigger in ('schedule','manual','dry_run'));
alter table run_jobs drop constraint if exists run_jobs_trigger_check;
alter table run_jobs add constraint run_jobs_trigger_check check (trigger in ('schedule','manual','dry_run'));
