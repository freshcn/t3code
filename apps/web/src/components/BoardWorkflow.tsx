import { useEffect } from "react";
import { useGT } from "gt-react";
import { CommandId } from "@t3tools/contracts/baseSchemas";
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import { useAtomValue } from "@effect/atom-react";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { readThreadShell, useThreadShell } from "../state/entities";
import {
  boardBlocked,
  boardEntryPrompt,
  finishBoardStep,
  placeBoardDraft,
  initialBoard,
  setBoardJob,
  ThreadBoard,
} from "@t3tools/client-runtime/thread-board";
import {
  getLocalStorageItem,
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "../hooks/useLocalStorage";
import { newMessageId, randomUUID } from "../lib/utils";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { toastManager } from "./ui/toast";

export const boardKey = "t3:desktop:thread-board:v1";

export function placeSentBoardDraft(draftId: string, key: string) {
  if (
    readLocalStorageValue(boardKey, initialBoard, ThreadBoard).draftColumns?.[draftId] === undefined
  )
    return;
  writeLocalStorageValue(
    boardKey,
    (b) => placeBoardDraft(b, draftId, key),
    initialBoard,
    ThreadBoard,
  );
}

export function BoardWorkflow() {
  const [board] = useLocalStorage(boardKey, initialBoard, ThreadBoard);
  return Object.keys(board.jobs ?? {}).map((key) => {
    const ref = parseScopedThreadKey(key);
    return ref && <BoardWorker key={key} card={key} threadRef={ref} />;
  });
}

function BoardWorker({
  card: key,
  threadRef,
}: {
  card: string;
  threadRef: NonNullable<ReturnType<typeof parseScopedThreadKey>>;
}) {
  const thread = useThreadShell(threadRef);
  const allowed = useAtomValue(
    serverEnvironment.evaluateBoard.permissionAtom(threadRef.environmentId),
  );
  const [board, save] = useLocalStorage(boardKey, initialBoard, ThreadBoard);
  const start = useOrchestrationCommand(threadEnvironment.startTurn);
  const evaluate = useAtomCommand(serverEnvironment.evaluateBoard);
  const gt = useGT();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Sync persisted board jobs with provider turn completions across navigation.
  useEffect(() => {
    const job = board.jobs?.[key];
    if (!job) return;
    const rule = board.rules?.[board.positions[key] ?? 0];
    if (!thread || !allowed || !rule || boardBlocked(thread)) return;
    const run = thread.latestRun;
    if (
      run &&
      !["completed", "failed", "cancelled", "interrupted", "rolled_back"].includes(run.status)
    )
      return;
    const launch = job.stage === "prompt" && !job.messageId;
    if (!launch && (!run || job.previousRun === run.runId)) return;
    const environmentId = thread.environmentId;
    const threadId = thread.id;
    const current = (b: ThreadBoard) => JSON.stringify(b.jobs?.[key]) === JSON.stringify(job);
    const stop = (messageId?: string) => {
      save((b) =>
        (messageId ? b.jobs?.[key]?.messageId === messageId : current(b)) ? setBoardJob(b, key) : b,
      );
      toastManager.add({ type: "error", title: gt`Workflow stopped`, description: thread.title });
    };
    void navigator.locks.request(boardKey + key, async () => {
      const stored = getLocalStorageItem(boardKey, ThreadBoard);
      if (!stored || !current(stored)) return;
      const latest = readThreadShell(threadRef);
      if (
        !latest ||
        boardBlocked(latest) ||
        latest.latestRun?.runId !== run?.runId ||
        latest.latestRun?.status !== run?.status
      )
        return;
      if (launch) {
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
              text: boardEntryPrompt(
                rule,
                gt`AI success condition`,
                gt`If you need more information, ask and wait for a reply. When finished, report the outcome and evidence.`,
              ),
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
        if (!rule.condition) {
          save((b) => (current(b) ? setBoardJob(b, key) : b));
          return;
        }
        if (run.status !== "completed") return;
        const result = await evaluate({
          environmentId,
          input: { threadId, runId: run.runId, condition: rule.condition },
        });
        const live = readThreadShell(threadRef);
        if (
          !live ||
          boardBlocked(live) ||
          live.latestRun?.runId !== run.runId ||
          live.latestRun.status !== "completed"
        )
          return;
        if (result._tag === "Failure") {
          const storedBoard = getLocalStorageItem(boardKey, ThreadBoard);
          if (!storedBoard || !current(storedBoard)) return;
          save((b) =>
            current(b)
              ? setBoardJob(b, key, { ...job, stage: "judge", previousRun: run.runId })
              : b,
          );
          toastManager.add({
            type: "error",
            title: gt`Could not check the success condition`,
            description: thread.title,
          });
          return;
        }
        if (!result.value) return;
        const check = { ...result.value, runId: run.runId };
        save((b) => (current(b) ? finishBoardStep(b, key, check) : b));
      }
    });
  }, [allowed, board, key, thread, threadRef, start, evaluate, gt, save]);
  return null;
}
