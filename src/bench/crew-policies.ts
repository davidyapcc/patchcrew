// Scripted crew roles for the offline benchmark and tests. The oracle crew applies each reference
// fix through the real roles: the planner spreads the touched files over at most MAX_SUBTASKS coders,
// coders write the reference content for the files they own, and the reviewer approves only a
// passing test run.
// A coder that needs a touched file nobody owns asks for it, so a short plan is re-planned.
import { MAX_SUBTASKS } from "../crew/roles.ts";
import type { Role } from "../crew/store.ts";
import {
  createScriptedModel,
  type ScriptedModelOptions,
  type ScriptedPolicy,
} from "../models/scripted.ts";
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

/** Files owned by the other coders, read back from the prompt. */
export function othersFiles(request: ModelRequest): string[] {
  const match = /^Files other coders own: (.+)$/m.exec(promptOf(request));
  return match?.[1] === "none" ? [] : (match?.[1]?.split(", ").filter(Boolean) ?? []);
}

/** True when the planner is re-planning after coders asked for files. */
export const isReplan = (request: ModelRequest) =>
  /^Coders asked for files they don't own:/m.test(promptOf(request));

/** Files dealt round-robin into at most `groups` non-empty groups. */
export function spread(files: readonly string[], groups: number): string[][] {
  const result: string[][] = [];
  files.forEach((file, i) => {
    const group = i % groups;
    result[group] = [...(result[group] ?? []), file];
  });
  return result;
}

export function oraclePlanner(task: Task): ScriptedPolicy {
  return at([
    { toolCalls: [{ name: "list_files", input: {} }] },
    {
      toolCalls: [
        {
          name: "submit_plan",
          input: {
            subtasks: spread(task.touches, MAX_SUBTASKS).map((files) => ({
              files,
              instructions: `Fix ${files.join(", ")}.`,
            })),
          },
        },
      ],
    },
  ]);
}

export function oracleCoder(task: Task): ScriptedPolicy {
  return (request, turn) => {
    const owned = ownedFiles(request);
    const taken = new Set([...owned, ...othersFiles(request)]);
    const unowned = task.touches.filter((file) => !taken.has(file));
    const steps = [
      { toolCalls: owned.map((path) => ({ name: "read_file", input: { path } })) },
      {
        toolCalls: owned
          .filter((path) => task.solution[path] !== undefined)
          .map((path) => ({ name: "write_file", input: { path, content: task.solution[path] } })),
      },
      { toolCalls: [{ name: "run_tests", input: {} }] },
      unowned.length > 0
        ? {
            toolCalls: [
              {
                name: "request_files",
                input: { files: unowned, reason: "The fix also needs these." },
              },
            ],
          }
        : { toolCalls: [{ name: "finish", input: { summary: `Fixed ${owned.join(", ")}.` } }] },
    ];
    return steps[Math.min(turn, steps.length - 1)] as ReturnType<ScriptedPolicy>;
  };
}

/**
 * Plans too narrowly at first: only the first touched file gets an owner. On a re-plan it gives
 * every touched file its own coder, like the oracle. Exercises file requests and re-planning.
 */
export function narrowPlanner(task: Task): ScriptedPolicy {
  const full = oraclePlanner(task);
  return (request, turn) => {
    if (isReplan(request) || turn === 0) return full(request, turn);
    const first = task.touches[0] as string;
    return {
      toolCalls: [
        {
          name: "submit_plan",
          input: { subtasks: [{ files: [first], instructions: `Fix ${first}.` }] },
        },
      ],
    };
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

/** The oracle crew with a planner that under-plans, so multi-file tasks need a re-plan. */
export const REPLAN_CREW: CrewPolicies = { ...ORACLE_CREW, planner: narrowPlanner };

export function scriptedCrew(
  name: string,
  policies: CrewPolicies,
  options: ScriptedModelOptions = {},
) {
  return (role: Role, task: Task): ChatModel =>
    createScriptedModel(`${name}-${role}`, policies[role](task), options);
}
