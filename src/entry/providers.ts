// Builds models for the CLIs from flags: scripted crews for CI, Claude or Ollama for live runs.
// Live models are wrapped to retry transient errors and, if a fallback is given, to fall back.
import { IDLE_CREW, ORACLE_CREW, REPLAN_CREW, scriptedCrew } from "../bench/crew-policies.ts";
import { idlePolicy, oraclePolicy } from "../bench/policies.ts";
import type { Role } from "../crew/store.ts";
import { createAnthropicModel, type Effort } from "../models/anthropic.ts";
import { createOllamaModel } from "../models/ollama.ts";
import { createResilientModel, DEFAULT_RETRY, type ModelEvent } from "../models/resilient.ts";
import { createScriptedModel, type ScriptedModelOptions } from "../models/scripted.ts";
import type { ChatModel } from "../models/types.ts";
import type { Task } from "../tasks/tasks.ts";

export const SCRIPTED_PROVIDERS = ["scripted-oracle", "scripted-idle", "scripted-replan"];

export interface ProviderFlags {
  readonly provider: string;
  readonly model?: string | undefined;
  readonly effort?: string | undefined;
  readonly fallbackProvider?: string | undefined;
  readonly fallbackModel?: string | undefined;
}

/** A live model without retries of its own: the resilient wrapper owns retrying. */
export function liveModel(provider: string, model?: string, effort?: string): ChatModel {
  if (provider === "anthropic") {
    return createAnthropicModel({
      ...(model ? { model } : {}),
      effort: (effort ?? "medium") as Effort,
      maxRetries: 0,
    });
  }
  if (provider === "ollama") {
    return createOllamaModel({
      ...(model ? { model } : {}),
      ...(process.env.OLLAMA_BASE_URL ? { baseUrl: process.env.OLLAMA_BASE_URL } : {}),
    });
  }
  throw new Error(`Unknown provider: ${provider}`);
}

/** The fallback model named by the flags, if any. */
export function fallbackModel(flags: ProviderFlags): ChatModel | undefined {
  if (!flags.fallbackProvider) return undefined;
  return liveModel(flags.fallbackProvider, flags.fallbackModel, flags.effort);
}

const logModelEvent = (event: ModelEvent) => console.error(`[model] ${JSON.stringify(event)}`);

export function singleModelFor(flags: ProviderFlags): (task: Task) => ChatModel {
  if (flags.provider === "scripted-oracle" || flags.provider === "scripted-replan") {
    return (task) => createScriptedModel("oracle", oraclePolicy(task));
  }
  if (flags.provider === "scripted-idle") return () => createScriptedModel("idle", idlePolicy);
  const primary = liveModel(flags.provider, flags.model, flags.effort);
  const fallback = fallbackModel(flags);
  return () =>
    createResilientModel({
      primary,
      ...(fallback ? { fallback } : {}),
      retry: DEFAULT_RETRY,
      onEvent: logModelEvent,
    });
}

/** The crew's models. Live models are wrapped by the orchestrator, which logs retries per step. */
export function crewModelFor(
  flags: ProviderFlags,
  scripted: ScriptedModelOptions = {},
): (role: Role, task: Task) => ChatModel {
  if (flags.provider === "scripted-oracle") return scriptedCrew("oracle", ORACLE_CREW, scripted);
  if (flags.provider === "scripted-idle") return scriptedCrew("idle", IDLE_CREW, scripted);
  if (flags.provider === "scripted-replan") return scriptedCrew("replan", REPLAN_CREW, scripted);
  const model = liveModel(flags.provider, flags.model, flags.effort);
  return () => model;
}
