import { useEffect } from "react";
import { useGT } from "gt-react";
import { CommandId } from "@t3tools/contracts/baseSchemas";
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import { useThreadShell } from "../state/entities";
import {
  boardCheckPrompt,
  finishBoardStep,
  initialBoard,
  setBoardJob,
  ThreadBoard,
} from "@t3tools/client-runtime/thread-board";
import { getLocalStorageItem, useLocalStorage } from "../hooks/useLocalStorage";
import { newMessageId, randomUUID } from "../lib/utils";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { toastManager } from "./ui/toast";

export const boardKey = "t3:desktop:thread-board:v1";

export function BoardWorkflow() {
  const [board] = useLocalStorage(boardKey, initialBoard, ThreadBoard);
  return Object.keys(board.jobs ?? {}).map((key) => <BoardWorker key={key} card={key} />);
}

function BoardWorker({ card: key }: { card: string }) {
  const thread = useThreadShell(parseScopedThreadKey(key));
  const [board, save] = useLocalStorage(boardKey, initialBoard, ThreadBoard);
  const start = useOrchestrationCommand(threadEnvironment.startTurn);
  const answer = useOrchestrationCommand(threadEnvironment.readBoardAnswer);
  const gt = useGT();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Sync persisted board jobs with provider turn completions across navigation.
  useEffect(() => {
    const job = board.jobs?.[key];
    if (!job) return;
    const rule = board.rules?.[board.positions[key] ?? 0];
    if (
      !thread ||
      !rule ||
      thread.archivedAt ||
      thread.hasPendingApprovals ||
      thread.hasPendingUserInput ||
      thread.remoteWorking
    )
      return;
    const run = thread.latestRun;
    if (
      run &&
      !["completed", "failed", "cancelled", "interrupted", "rolled_back"].includes(run.status)
    )
      return;
    if (job.messageId && (!run || job.previousRun === run.runId)) return;
    const environmentId = thread.environmentId;
    const threadId = thread.id;
    const current = (b: ThreadBoard) => JSON.stringify(b.jobs?.[key]) === JSON.stringify(job);
    const stop = (messageId: string) => {
      save((b) => (b.jobs?.[key]?.messageId === messageId ? setBoardJob(b, key) : b));
      toastManager.add({ type: "error", title: gt`Workflow stopped`, description: thread.title });
    };
    void navigator.locks.request(boardKey + key, async () => {
      const stored = getLocalStorageItem(boardKey, ThreadBoard);
      if (!stored || !current(stored)) return;
      if (!job.messageId) {
        const messageId = newMessageId();
        save((b) =>
          current(b) ? setBoardJob(b, key, { ...job, messageId, previousRun: run?.runId }) : b,
        );
        if (getLocalStorageItem(boardKey, ThreadBoard)?.jobs?.[key]?.messageId !== messageId)
          return;
        const result = await start({
          environmentId,
          input: {
            commandId: CommandId.make(randomUUID()),
            threadId,
            message: {
              messageId,
              role: "user",
              text: job.stage === "prompt" ? rule.prompt : boardCheckPrompt(rule.condition),
              attachments: [],
            },
            runtimeMode: thread.runtimeMode,
            interactionMode: thread.interactionMode,
            dispatchMode: "start",
            createdAt: new Date().toISOString(),
            resendAfterSocketLoss: false,
          },
        });
        if (result._tag === "Failure") stop(messageId);
      } else if (run) {
        if (run.status !== "completed") return stop(job.messageId);
        if (job.stage === "prompt" && !rule.condition) {
          save((b) => (current(b) ? setBoardJob(b, key) : b));
          return;
        }
        const result = await answer({
          environmentId,
          input: {
            threadId,
            runId: run.runId,
            messageId: job.messageId,
            answerId: run.assistantMessageId,
            judge: job.stage === "judge",
          },
        });
        if (
          result._tag === "Failure" ||
          result.value === null ||
          (job.stage === "judge" && !["PASS", "FAIL"].includes(result.value))
        )
          return stop(job.messageId);
        const verdict = result.value;
        save((b) => (current(b) ? finishBoardStep(b, key, verdict) : b));
      }
    });
  }, [board, key, thread, start, answer, gt, save]);
  return null;
}
