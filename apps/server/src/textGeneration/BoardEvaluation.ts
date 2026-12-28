import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { TextGenerationError } from "@t3tools/contracts/git";
import { resolveProjectProviderInstanceEnabled } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ProviderInstanceRegistry } from "../provider/ProviderInstanceRegistry.ts";
import { ServerSettingsService } from "../serverSettings.ts";

const isTextGenerationError = Schema.is(TextGenerationError);

export const makeBoardEvaluation = Effect.gen(function* () {
  const threadManagement = yield* ThreadManagementService;
  const serverSettings = yield* ServerSettingsService;
  const providerInstances = yield* ProviderInstanceRegistry;
  const projectService = yield* ProjectService;
  return Effect.fn("BoardEvaluation.evaluate")(
    function* (input: { threadId: ThreadId; runId: RunId; condition: string }) {
      const current = threadManagement
        .getThreadShell(input.threadId)
        .pipe(
          Effect.map((shell) =>
            shell &&
            !shell.archivedAt &&
            shell.latestRunId === input.runId &&
            (shell.status === "completed" || shell.status === "idle") &&
            !shell.activeRunId &&
            !shell.pendingRuntimeRequest &&
            !shell.pendingBackgroundTasks?.length &&
            !shell.runningSubagentCount &&
            shell.goal?.status !== "active" &&
            !shell.hasActionableProposedPlan
              ? shell
              : null,
          ),
        );
      const thread = yield* current;
      if (!thread) return null;
      const { modelSelection, projectId } = thread;
      const settings = yield* serverSettings.getSettings;
      const instance = yield* providerInstances.getInstance(modelSelection.instanceId);
      const project = yield* projectService.getById(projectId);
      if (
        !instance?.enabled ||
        Option.isNone(project) ||
        !resolveProjectProviderInstanceEnabled(settings, projectId, modelSelection.instanceId)
      ) {
        return yield* new TextGenerationError({
          operation: "evaluateBoard",
          detail: "Thread model unavailable.",
        });
      }
      const { projection } = yield* threadManagement.getThreadSnapshotWindow(input.threadId, {
        rowLimit: 120,
        pruneOffWindowMessages: true,
      });
      if (
        !projection.messages.some(
          (message) =>
            message.role === "assistant" && message.runId === input.runId && message.text.trim(),
        )
      )
        return null;
      const messages = projection.messages
        .filter((m) => m.role === "user" || m.role === "assistant")
        .slice(-16)
        .map(({ role, text }) => ({ role, text: text.slice(-2400) }));
      const result = yield* instance.textGeneration
        .evaluateBoard({
          cwd: thread.worktreePath ?? project.value.workspaceRoot,
          modelSelection,
          condition: input.condition,
          messages,
        })
        .pipe(Effect.timeout("90 seconds"));
      if (!result.reason.trim())
        return yield* new TextGenerationError({
          operation: "evaluateBoard",
          detail: "Missing evaluation reason.",
        });
      return (yield* current) ? { ...result, reason: result.reason.trim().slice(0, 400) } : null;
    },
    Effect.mapError((cause) =>
      isTextGenerationError(cause)
        ? cause
        : new TextGenerationError({
            operation: "evaluateBoard",
            detail: "Unable to evaluate this thread.",
            cause,
          }),
    ),
  );
});
