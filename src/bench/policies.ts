// Scripted policies for the offline benchmark in CI. The oracle applies the reference fix through
// the same tools a real model uses, so a pass proves the harness end to end. The idle policy
// changes nothing, so a pass would mean the grader is broken.
import type { ScriptedPolicy } from "../models/scripted.ts";
import type { Task } from "../tasks/tasks.ts";

export function oraclePolicy(task: Task): ScriptedPolicy {
  const steps = [
    { text: "Looking at the repo.", toolCalls: [{ name: "list_files", input: {} }] },
    { toolCalls: task.touches.map((file) => ({ name: "read_file", input: { path: file } })) },
    {
      text: "Applying the fix.",
      toolCalls: Object.entries(task.solution).map(([file, content]) => ({
        name: "write_file",
        input: { path: file, content },
      })),
    },
    { toolCalls: [{ name: "run_tests", input: {} }] },
    { toolCalls: [{ name: "finish", input: { summary: `Applied the fix for ${task.id}.` } }] },
  ];
  return (_request, turn) => steps[Math.min(turn, steps.length - 1)] as (typeof steps)[number];
}

export const idlePolicy: ScriptedPolicy = () => ({
  toolCalls: [{ name: "finish", input: { summary: "No change." } }],
});
