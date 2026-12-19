-- Recovery: spend is recorded per model call, so a worker that dies mid-step still pays into the run
-- budget, and a completion that is retried after a lost acknowledgement is applied once.

-- One row per model call. The primary key is the idempotency key: recording the same call twice
-- (a retried write) adds nothing.
create table spend (
  step_id uuid not null references steps (id),
  attempt int not null check (attempt >= 1),
  turn int not null check (turn >= 1),
  run_id uuid not null references runs (id),
  model text not null,
  cost_usd numeric(12, 6) not null check (cost_usd >= 0),
  created_at timestamptz not null default now(),
  primary key (step_id, attempt, turn)
);

create index spend_run_idx on spend (run_id);

-- Who completed a step, and with which attempt: a repeated completion from the same worker and
-- attempt is recognised and acknowledged instead of being refused or applied twice.
alter table steps add column completed_by text;
alter table steps add constraint steps_completed_by_when_done
  check (completed_by is null or status = 'done');
