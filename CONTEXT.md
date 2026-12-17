# Glossary

- **Task:** one benchmark item in `tasks/NNN-name/`: a buggy repo (`repo/`), a bug report (`task.json` `issue`), hidden tests (`hidden/`) and a reference fix (`solution/`).
- **Patch:** the files an agent changed, as repo-relative path to full new content. Only `src/**/*.ts` counts at grading.
- **Grading:** applying a patch to a fresh copy of the task repo, restoring the visible tests, adding the hidden tests and running them all. Solved means every test passed.
- **Workspace:** an agent's private copy of the repo. Agents touch it only through tools, and every path is checked to stay inside it.
- **Sandbox:** the locked-down Node process that runs tests: no inherited environment, no child processes, file access only to its own copy, a timeout, and no network.
- **Agent loop:** ask the model, run the tools it calls, send the results back; stop on finish, budget, no progress or a provider error.
- **Budget:** turns, USD and max tokens per call for one loop; the benchmark adds a total USD cap for the run.
- **Single agent:** the baseline, one agent with every tool.
- **Crew:** planner, coders, tester and reviewer coordinated by the orchestrator (from day 2).
- **Orchestrator:** plain code, not a model. Assigns steps, holds leases, retries and resumes runs through Postgres.
- **Scripted model:** a deterministic stand-in for a real model. `oracle` applies the reference fix through the tools; `idle` changes nothing.
