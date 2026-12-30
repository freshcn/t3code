import { ThreadId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { type BoardRule, BoardColumn, boardWorkflowName } from "@t3tools/contracts/threadBoard";

import type { Workflows } from "../../workflows/Workflows.ts";
import { subjectReference } from "../../workflows/WorkflowForge.ts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { agent } from "../../workflows/workflowAgent.ts";
import {
  RunContext,
  invoke,
  step,
  stop,
  workflow,
  type WorkflowDefinition,
} from "../../workflows/workflow.ts";
import type { OrchestratorV2Shape } from "../../orchestration-v2/Orchestrator.ts";

const payload = Schema.Struct({
  threadId: ThreadId,
  token: Schema.String,
  groupId: Schema.String,
  revision: Schema.Number,
});
const decision = Schema.Struct({
  verdict: Schema.Literals(["PASS", "FAIL", "PENDING"]),
  reason: TrimmedNonEmptyString,
});

const childFor = (definitions: readonly WorkflowDefinition[], name: string) =>
  definitions
    .filter((d) => d.name === name && d.name !== boardWorkflowName)
    .toSorted((a, b) => b.version - a.version)[0];

function acceptsThread(child: WorkflowDefinition, threadId: ThreadId) {
  const accepts = Schema.is(child.payload);
  return accepts({ threadId }) && !accepts({});
}
export function compatibleRule(rule: BoardRule, definitions: readonly WorkflowDefinition[]) {
  const child = rule.workflow && childFor(definitions, rule.workflow);
  if (!child || !acceptsThread(child, ThreadId.make("00000000-0000-4000-8000-000000000000")))
    return false;
  if (!rule.pass && !rule.fail) return true;
  const returns = Schema.is(child.returns);
  return (
    ["PASS", "FAIL", "PENDING"].some(
      (verdict) => returns({ verdict, reason: "evidence" }) && !returns({ verdict }),
    ) && !returns({ verdict: "UNKNOWN", reason: "evidence" })
  );
}

export const connectBoard = (
  board: OrchestratorV2Shape["board"],
  workflows: Workflows["Service"],
  definitions: () => readonly WorkflowDefinition[],
) =>
  board.connect(
    (entry) =>
      workflows
        .start(boardWorkflowName, entry, {
          version: 1,
          idempotencyKey: entry.token,
          subject: subjectReference("board", { threadId: entry.threadId }),
        })
        .pipe(
          Effect.asVoid,
          Effect.mapError(() => "rejected" as const),
        ),
    (rule) => compatibleRule(rule, definitions()),
  );

export function boardWorkflow(
  board: OrchestratorV2Shape["board"],
  definitions: ReadonlyArray<WorkflowDefinition>,
) {
  return workflow(
    boardWorkflowName,
    { version: 1, payload, onEnd: (entry) => board.release(entry) },
    Effect.fn(function* (entry) {
      const seen = new Set<string>();
      let groupId = entry.groupId;
      while (!seen.has(groupId)) {
        seen.add(groupId);
        const stage = { ...entry, groupId };
        const id = String(seen.size);
        const column = yield* step(
          "column-" + id,
          { returns: Schema.NullOr(BoardColumn) },
          board.column(stage),
        );
        const rule = column?.rule;
        if (!rule) return;
        if (
          !(yield* board
            .active(entry)
            .pipe(Effect.catch(() => stop("Cannot verify board membership"))))
        ) {
          // Replay skips the superseded entry's wait. Close its journal step without stopping the turn.
          const { store, runId } = yield* RunContext;
          for (const pending of yield* store.steps(runId)) {
            if (pending.status === "running") {
              yield* store.stepEnded(runId, pending.name, "failed", "Board entry superseded");
            }
          }
          return;
        }
        const thread = { threadId: entry.threadId };
        let verdict;
        if (rule.workflow) {
          const child = childFor(definitions, rule.workflow);
          if (!child) return yield* stop("Workflow unavailable: " + rule.workflow);
          if (!acceptsThread(child, thread.threadId))
            return yield* stop("This workflow must accept { threadId }: " + rule.workflow);
          const result = yield* invoke(
            "workflow-" + id,
            child as WorkflowDefinition<typeof thread>,
            thread,
          );
          if (result.outcome !== "completed") return yield* stop(result.reason);
          if (!rule.pass && !rule.fail) return;
          if (!Schema.is(decision)(result.value))
            return yield* stop("Expected { verdict, reason } from " + rule.workflow);
          verdict = result.value.verdict;
        } else if (rule.condition) {
          const result = yield* agent("evaluate-" + id, {
            thread,
            brief: [
              rule.prompt,
              "Check the completed work against this condition:",
              rule.condition,
              "Report evidence in the user's language. Submit PASS only if satisfied, FAIL for a definite failure, PENDING if information is missing. Ask the user for required input before finishing.",
            ].join("\n\n"),
            returns: decision,
          });
          verdict = result.value.verdict;
        } else {
          if (rule.prompt) yield* agent("prompt-" + id, { thread, brief: rule.prompt });
          return;
        }
        const next = verdict === "PASS" ? rule.pass : verdict === "FAIL" ? rule.fail : null;
        if (!next || seen.has(next)) return;
        if (!(yield* step("move-" + id, { returns: Schema.Boolean }, board.advance(stage, next))))
          return;
        groupId = next;
      }
    }),
  );
}
