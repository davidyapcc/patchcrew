// Scripted crew roles for the offline benchmark and tests. The oracle crew applies each reference
// fix through the real roles: the planner gives every touched file its own coder, coders write the
// reference content for the files they own, and the reviewer approves only a passing test run.
import type { Role } from "../crew/store.ts";
import { createScriptedModel, type ScriptedPolicy } from "../models/scripted.ts";
import type { ChatModel, ModelRequest } from "../models/types.ts";
import type { Task } from "../tasks/tasks.ts";

/** The first user message: the role's prompt. */
export function promptOf(request: ModelRequest): string {
  const first = request.messages[0];
  return typeof first?.content === "string" ? first.content : "";
}

/** The files a coder owns, read back from its prompt. */
export function ownedFiles(request: ModelRequest): string[] {
  const match = /^Files you own: (.+)$/m.exec(promptOf(request));
  return match?.[1]?.split(", ").filter(Boolean) ?? [];
}

const at =
  (steps: ReturnType<ScriptedPolicy>[]): ScriptedPolicy =>
  (_request, turn) =>
    steps[Math.min(turn, steps.length - 1)] as ReturnType<ScriptedPolicy>;

export function oraclePlanner(task: Task): ScriptedPolicy {
  return at([
    { toolCalls: [{ name: "list_files", input: {} }] },
    {
      toolCalls: [
        {
          name: "submit_plan",
          input: {
            subtasks: task.touches.map((file) => ({ files: [file], instructions: `Fix ${file}.` })),
          },
        },
      ],
    },
  ]);
}

export function oracleCoder(task: Task): ScriptedPolicy {
  return (request, turn) => {
    const owned = ownedFiles(request);
    const steps = [
      { toolCalls: owned.map((path) => ({ name: "read_file", input: { path } })) },
      {
        toolCalls: owned
          .filter((path) => task.solution[path] !== undefined)
          .map((path) => ({ name: "write_file", input: { path, content: task.solution[path] } })),
      },
      { toolCalls: [{ name: "run_tests", input: {} }] },
      { toolCalls: [{ name: "finish", input: { summary: `Fixed ${owned.join(", ")}.` } }] },
    ];
    return steps[Math.min(turn, steps.length - 1)] as ReturnType<ScriptedPolicy>;
  };
}

export const idleCoder: ScriptedPolicy = () => ({
  toolCalls: [{ name: "finish", input: { summary: "No change." } }],
});

export const quietTester: ScriptedPolicy = () => ({
  toolCalls: [{ name: "finish", input: { summary: "The existing tests cover it." } }],
});

/** Approves a passing test run and sends anything else back. */
export const testGateReviewer: ScriptedPolicy = (request) => {
  const passed = /^Test run: passed/m.test(promptOf(request));
  return {
    toolCalls: [
      {
        name: "submit_review",
        input: passed
          ? { approve: true, feedback: "Tests pass and the change matches the report." }
          : { approve: false, feedback: "The tests fail. Fix the bug described in the report." },
      },
    ],
  };
};

export type CrewPolicies = Record<Role, (task: Task) => ScriptedPolicy>;

export const ORACLE_CREW: CrewPolicies = {
  planner: oraclePlanner,
  coder: oracleCoder,
  tester: () => quietTester,
  reviewer: () => testGateReviewer,
};

export const IDLE_CREW: CrewPolicies = { ...ORACLE_CREW, coder: () => idleCoder };

export function scriptedCrew(name: string, policies: CrewPolicies) {
  return (role: Role, task: Task): ChatModel =>
    createScriptedModel(`${name}-${role}`, policies[role](task));
}
