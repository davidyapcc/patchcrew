-- Crew runs: steps claimed with leases, shared artifacts with versions, and an append-only event log.

-- A run now ends with the crew's outcome; grading is recorded separately in `solved`.
alter table runs drop constraint runs_status_check;
update runs set status = case status when 'solved' then 'approved' when 'unsolved' then 'rejected' else status end;
alter table runs add constraint runs_status_check
  check (status in ('running', 'approved', 'rejected', 'out_of_budget', 'failed'));
alter table runs add column budget_usd numeric(12, 6) not null default 0.1 check (budget_usd > 0);
alter table runs add column max_rounds int not null default 3 check (max_rounds between 1 and 10);
alter table runs add column solved boolean;

-- One unit of work for one agent. The orchestrator creates steps; workers claim and complete them.
create table steps (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references runs (id),
  round int not null check (round >= 1),
  role text not null check (role in ('planner', 'coder', 'tester', 'reviewer')),
  subtask int not null default 0 check (subtask >= 0),
  input jsonb not null default '{}',
  output jsonb,
  status text not null default 'pending' check (status in ('pending', 'running', 'done', 'failed')),
  -- Incremented on every claim; a worker may only complete the attempt it claimed (fencing).
  attempt int not null default 0 check (attempt >= 0),
  max_attempts int not null default 3 check (max_attempts >= 1),
  lease_owner text,
  lease_expires_at timestamptz,
  cost_usd numeric(12, 6) not null default 0 check (cost_usd >= 0),
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- The orchestrator can never create the same step twice, even if two transitions race.
  constraint steps_one_per_slot unique (run_id, round, role, subtask),
  constraint steps_attempts_within_max check (attempt <= max_attempts),
  constraint steps_lease_matches_status
    check ((status = 'running') = (lease_owner is not null and lease_expires_at is not null)),
  constraint steps_output_when_done check ((status = 'done') = (output is not null))
);

create index steps_claimable_idx on steps (created_at, id) where status in ('pending', 'running');

-- State the agents share. Every write names the version it read; a stale write is rejected.
create table artifacts (
  run_id uuid not null references runs (id),
  key text not null check (key ~ '^(plan|review|patch:src/.+|test:test/.+)$'),
  value jsonb not null,
  version int not null check (version >= 1),
  updated_by uuid references steps (id),
  updated_at timestamptz not null default now(),
  primary key (run_id, key)
);

-- What happened, in order. Rows can be added, never changed or removed.
create table events (
  id bigint generated always as identity primary key,
  run_id uuid not null references runs (id),
  step_id uuid references steps (id),
  kind text not null check (kind ~ '^[a-z_]+$'),
  data jsonb not null default '{}',
  created_at timestamptz not null default now()
);

create index events_run_idx on events (run_id, id);

create function events_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'events are append-only';
end
$$;

create trigger events_no_update_or_delete
  before update or delete on events
  for each row execute function events_append_only();
