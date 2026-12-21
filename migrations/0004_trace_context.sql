-- The W3C traceparent of the span that created the run. A worker in any process continues the
-- run's trace from it, so one trace shows every step of a run, wherever it ran.
alter table runs add column trace_parent text
  check (trace_parent ~ '^[0-9a-f]{2}-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$');
