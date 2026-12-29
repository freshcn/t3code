import { create } from "zustand";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import type { BoardConfigV1 } from "@t3tools/contracts/threadBoard";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useConnectedEnvironmentIds } from "../state/environments";
import { useEffect } from "react";
import { useGT } from "gt-react";
import { CommandId } from "@t3tools/contracts/baseSchemas";
import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { useAtomValue } from "@effect/atom-react";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { readThreadShell, useThreadShell } from "../state/entities";
import {
  boardBlocked,
  boardEntryPrompt,
  finishBoardStep,
  commitBoardMove,
  boardStepCurrent,
  projectThreadBoard,
  moveCard,
  type BoardJob,
  type ThreadBoard,
} from "@t3tools/client-runtime/thread-board";
import {
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "../hooks/useLocalStorage";
import { newMessageId, randomUUID } from "../lib/utils";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { toastManager } from "./ui/toast";

export const boardKey = "t3:desktop:thread-board:v1";

const DraftTargets = Schema.Record(Schema.String, Schema.String);
const draftKey = (id: EnvironmentId) => "t3:board:drafts:" + id;
export function useDraftTargets(id: EnvironmentId) {
  return useLocalStorage(draftKey(id), {}, DraftTargets);
}

export function usePlaceSentBoardDraft() {
  const setGroup = useOrchestrationCommand(threadEnvironment.setGroup, { reportFailure: false });
  const gt = useGT();
  return async (draftId: string, environmentId: EnvironmentId, threadId: ThreadId) => {
    const key = draftKey(environmentId);
    const id = readLocalStorageValue(key, {}, DraftTargets)[draftId];
    if (!id) return;
    writeLocalStorageValue(
      key,
      (targets) => {
        const next = { ...targets };
        delete next[draftId];
        return next;
      },
      {},
      DraftTargets,
    );
    try {
      const { config } = await Effect.runPromise(
        AtomRegistry.getResult(
          appAtomRegistry,
          serverEnvironment.boardWatch({ environmentId, input: {} }),
        ).pipe(Effect.timeout("10 seconds")),
      );
      const group = config?.columns.find((c) => c.group.id === id)?.group;
      if (group) {
        const result = await setGroup({
          environmentId,
          input: { threadId, expectedGroup: null, group },
        });
        if (result._tag === "Success") return;
      }
    } catch {
      // The turn has already started. Never retry the message when grouping fails.
    }
    toastManager.add({
      type: "warning",
      title: gt`Thread created. Choose a new column on the board.`,
    });
  };
}

type Job = BoardJob & { moving?: boolean; revision: number; groupId: string; operationId: string };
export const useBoardJobs = create<{
  jobs: Record<string, Job>;
  checks: NonNullable<ThreadBoard["checks"]>;
}>(() => ({ jobs: {}, checks: {} }));
function replaceJob(key: string, job?: Job, check?: NonNullable<ThreadBoard["checks"]>[string]) {
  useBoardJobs.setState((state) => {
    const jobs = { ...state.jobs },
      checks = { ...state.checks };
    if (job) jobs[key] = job;
    else delete jobs[key];
    if (check) checks[key] = check;
    else delete checks[key];
    return { jobs, checks };
  });
}
const movingCards = new Set<string>();
export function useBoardMove(environmentId: EnvironmentId, config: BoardConfigV1) {
  const setGroup = useOrchestrationCommand(threadEnvironment.setGroup, { reportFailure: false });
  const gt = useGT();
  return async (thread: EnvironmentThreadShell, group: ThreadGroup | null, manual: boolean) => {
    const key = scopedThreadKey(scopeThreadRef(environmentId, thread.id));
    if (thread.environmentId !== environmentId || movingCards.has(key)) return false;
    if (thread.group?.id === group?.id) return true;
    movingCards.add(key);
    try {
      const consume = await commitBoardMove(
        {
          threadId: thread.id,
          group,
          expectedGroup: thread.group ?? null,
          manual,
          operationId: randomUUID(),
        },
        (input) => setGroup({ environmentId, input }),
      );
      const operationId = consume();
      const target = config.columns.findIndex((c) => c.group.id === group?.id);
      const job =
        operationId && target >= 0
          ? moveCard(projectThreadBoard(config, [thread], environmentId, ""), key, target).jobs?.[
              key
            ]
          : undefined;
      replaceJob(
        key,
        job && group && operationId
          ? { ...job, operationId, groupId: group.id, revision: config.revision }
          : undefined,
      );
      movingCards.delete(key);
      return true;
    } catch {
      movingCards.delete(key);
      toastManager.add({
        type: "error",
        title: gt`Move failed. Check the current group and try again.`,
      });
      return false;
    }
  };
}

export function BoardWorkflow() {
  const board = useBoardJobs();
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
  const { environmentId } = threadRef;
  const state = useBoardJobs();
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const connected = useConnectedEnvironmentIds().includes(environmentId);
  const snapshot = useAtomValue(serverEnvironment.boardWatch({ environmentId, input: {} }));
  const setGroup = useOrchestrationCommand(threadEnvironment.setGroup, { reportFailure: false });
  const start = useOrchestrationCommand(threadEnvironment.startTurn);
  const evaluate = useAtomCommand(serverEnvironment.evaluateBoard);
  const gt = useGT();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Sync local board jobs with provider turn completions across navigation.
  useEffect(() => {
    const job = state.jobs[key];
    if (!job) return;
    const current = () => useBoardJobs.getState().jobs[key] === job;
    const stop = () => {
      if (current()) {
        replaceJob(key);
        toastManager.add({
          type: "error",
          title: gt`Workflow stopped`,
          description: thread?.title,
        });
      }
    };
    if (!connected || !allowed || !settings?.threadGroupsEnabled || snapshot._tag === "Failure") {
      stop();
      return;
    }
    if (job.moving || snapshot._tag !== "Success") return;
    const config = snapshot.value.config;
    if (
      !config ||
      !thread ||
      !boardStepCurrent(config, job.revision, thread.group ?? null, job.groupId)
    ) {
      stop();
      return;
    }
    const board = { ...projectThreadBoard(config, [thread], environmentId, ""), ...state };
    const rule = board.rules?.[board.positions[key] ?? 0];
    if (!rule) {
      stop();
      return;
    }
    if (boardBlocked(thread)) return;
    const run = thread.latestRun;
    if (
      run &&
      !["completed", "failed", "cancelled", "interrupted", "rolled_back"].includes(run.status)
    )
      return;
    const launch = job.stage === "prompt" && !job.messageId;
    if (!launch && (!run || job.previousRun === run.runId)) return;
    const threadId = thread.id;
    const valid = () => {
      const live = appAtomRegistry.get(serverEnvironment.boardWatch({ environmentId, input: {} }));
      return (
        current() &&
        live._tag === "Success" &&
        live.value.config?.revision === job.revision &&
        appAtomRegistry.get(serverEnvironment.settingsValueAtom(environmentId))
          ?.threadGroupsEnabled &&
        readThreadShell(threadRef)?.group?.id === job.groupId
      );
    };
    const runStep = async () => {
      if (!valid()) {
        stop();
        return;
      }
      const latest = readThreadShell(threadRef);
      if (
        !latest ||
        boardBlocked(latest) ||
        latest.latestRun?.runId !== run?.runId ||
        latest.latestRun?.status !== run?.status
      )
        return;
      if (launch) {
        const receipt = "t3:board:sent:" + key;
        const step = job.operationId + ":" + job.groupId;
        if (sessionStorage.getItem(receipt)?.startsWith(step + "|")) {
          stop();
          return;
        }
        const messageId = newMessageId();
        sessionStorage.setItem(receipt, step + "|" + messageId);
        const launched = { ...job, messageId, previousRun: run?.runId };
        replaceJob(key, launched);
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
        if (result._tag === "Failure" && useBoardJobs.getState().jobs[key] === launched) {
          replaceJob(key);
          toastManager.add({
            type: "error",
            title: gt`Workflow stopped`,
            description: thread.title,
          });
        }
      } else if (run) {
        if (!rule.condition) {
          replaceJob(key);
          return;
        }
        if (run.status !== "completed") {
          stop();
          return;
        }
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
        if (!valid()) {
          stop();
          return;
        }
        if (result._tag === "Failure" || !result.value) {
          stop();
          return;
        }
        const check = { ...result.value, runId: run.runId };
        const next = finishBoardStep(board, key, check);
        const nextJob = next.jobs?.[key];
        const target = config.columns[next.positions[key] ?? 0]?.group;
        if (!target || target.id === job.groupId) {
          replaceJob(key, nextJob ? { ...job, ...nextJob } : undefined, check);
          return;
        }
        const moving = { ...job, moving: true };
        replaceJob(key, moving);
        const moved = await setGroup({
          environmentId,
          input: { threadId, expectedGroup: live.group ?? null, group: target },
        });
        if (useBoardJobs.getState().jobs[key] !== moving) return;
        if (moved._tag === "Failure") {
          replaceJob(key);
          toastManager.add({
            type: "error",
            title: gt`Workflow stopped`,
            description: thread.title,
          });
          return;
        }
        replaceJob(
          key,
          nextJob
            ? {
                ...nextJob,
                groupId: target.id,
                revision: job.revision,
                operationId: job.operationId,
              }
            : undefined,
          check,
        );
      }
    };
    if (navigator.locks) void navigator.locks.request(boardKey + key, runStep).catch(stop);
    else void runStep().catch(stop);
  }, [
    allowed,
    connected,
    settings,
    snapshot,
    state,
    key,
    thread,
    threadRef,
    start,
    evaluate,
    gt,
    setGroup,
    environmentId,
  ]);
  return null;
}
