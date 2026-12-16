# ADR 0002: Sandbox isolation for model-written code

Date: 2026-12-16 · Status: accepted

## Context

Agents write code and run tests. That code is untrusted. It must not read secrets, touch files outside its copy, spawn programs, call the network, or run forever. Containers per test run would be heavy for a laptop and CI, and Node 24's permission model has no network switch (`--allow-net` arrived in Node 25).

## Decision

`src/sandbox/runner.ts` runs `node --test` on a throwaway copy of the repo with:

- **No inherited environment:** the child gets only `NODE_ENV` and `NO_COLOR`, so API keys never reach it.
- **Node permission model:** `--permission` with read and write allowed only inside the copy; child processes and worker threads stay forbidden. Tests run with `--test-isolation=none` because the default runner spawns a process per file.
- **Network:** where `unshare -rn` works (an unprivileged user and network namespace on Linux), the process starts with no network interfaces. Everywhere, a preloaded guard (`src/sandbox/guard.mjs`) blocks `fetch`, TCP/TLS sockets, UDP and DNS. Each result records which isolation applied (`netns` or `guard`).
- **Timeout:** the process group is killed after 20 seconds by default. Output is capped to its last 8,000 characters.

## Consequences

- On hosts without user namespaces (macOS, some Ubuntu 24.04 runners), only the guard blocks the network. The guard stops accidents, not a determined attacker, so live runs should stay on code from benchmark tasks, and CI only executes code from the scripted model (reference fixes written for this repo).
- When the project moves to Node 25 or later, add `--allow-net` denial and keep the guard as a second layer.
