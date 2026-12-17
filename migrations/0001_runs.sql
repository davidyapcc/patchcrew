-- One row per agent run on a benchmark task. Day 2 adds steps, leases and the event log.
create table runs (
  id uuid primary key default gen_random_uuid(),
  task_id text not null check (task_id ~ '^\d{3}-[a-z0-9-]+$'),
  mode text not null check (mode in ('single', 'crew')),
  model text not null check (model <> ''),
  status text not null default 'running'
    check (status in ('running', 'solved', 'unsolved', 'failed')),
  cost_usd numeric(12, 6) not null default 0 check (cost_usd >= 0),
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  -- A finished run has a finish time and a running one does not.
  constraint runs_finished_at_matches_status
    check ((status = 'running') = (finished_at is null))
);

create index runs_task_id_idx on runs (task_id, created_at desc);
