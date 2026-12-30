import { type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";

import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { RegistryContext } from "@effect/atom-react";
import { useContext } from "react";
import { useGT } from "gt-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { serverEnvironment } from "../state/server";
import {
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "../hooks/useLocalStorage";
import { boardSourceAtom } from "../state/boardSources";
import {
  boardDestination,
  type BoardSource,
  type BoardLane,
} from "@t3tools/client-runtime/thread-board";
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
  const registry = useContext(RegistryContext);
  return async (draftId: string, environmentId: EnvironmentId, threadId: ThreadId) => {
    const key = draftKey(environmentId);
    const id = readDraftTargets(environmentId)[draftId];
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
      const { config, boardPlacementSupported } = await Effect.runPromise(
        AtomRegistry.getResult(
          registry,
          serverEnvironment.boardWatch({ environmentId, input: {} }),
        ).pipe(Effect.timeout("10 seconds")),
      );
      const group = config?.columns.find((c) => c.group.id === id)?.group;
      if (group && boardPlacementSupported) {
        const result = await setGroup({
          environmentId,
          input: { threadId, expectedGroup: null, group, boardPlacement: "draft" },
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

const movingCards = new Set<string>();
function useSubmitBoardMove() {
  const setGroup = useOrchestrationCommand(threadEnvironment.setGroup, { reportFailure: false });
  const gt = useGT();
  const registry = useContext(RegistryContext);
  return async (
    environmentId: EnvironmentId,
    thread: EnvironmentThreadShell,
    group: ThreadGroup | null,
    manual: boolean,
  ) => {
    const key = scopedThreadKey(scopeThreadRef(environmentId, thread.id));
    if (thread.environmentId !== environmentId || movingCards.has(key)) return false;
    if (thread.group?.id === group?.id) return false;
    if (!manual) {
      const snapshot = registry.get(serverEnvironment.boardWatch({ environmentId, input: {} }));
      if (snapshot._tag !== "Success" || !snapshot.value.boardPlacementSupported || !group)
        return false;
    }
    movingCards.add(key);
    let moved = false;
    try {
      const result = await setGroup({
        environmentId,
        input: {
          threadId: thread.id,
          expectedGroup: thread.group ?? null,
          group,
          ...(!manual ? { boardPlacement: "migration" as const } : {}),
        },
      });
      moved = result._tag === "Success";
    } catch {
      moved = false;
    }
    movingCards.delete(key);
    if (!moved) {
      toastManager.add({
        type: "error",
        title: gt`Move failed. Check the current group and try again.`,
      });
    }
    return moved;
  };
}

export function useBoardMove(environmentId: EnvironmentId) {
  const submit = useSubmitBoardMove();
  return (thread: EnvironmentThreadShell, group: ThreadGroup | null, manual: boolean) =>
    submit(environmentId, thread, group, manual);
}

export function useSourceBoardMove() {
  const submit = useSubmitBoardMove();
  const gt = useGT();
  const registry = useContext(RegistryContext);
  return async (
    source: BoardSource,
    thread: EnvironmentThreadShell,
    target: BoardLane | { kind: "leave" },
  ) => {
    const { environmentId, generation, config } = source;
    const latest = registry.get(boardSourceAtom(environmentId));
    if (
      latest.status === "ready" &&
      latest.generation === generation &&
      latest.config.revision === config.revision &&
      thread.environmentId === environmentId
    ) {
      if ("kind" in target) return submit(environmentId, thread, null, true);
      const destination = boardDestination(latest, target, thread, config.revision);
      if (destination.ok && destination.group)
        return submit(environmentId, thread, destination.group, true);
    }
    toastManager.add({
      type: "error",
      title: gt`Move failed. Check the current group and try again.`,
    });
    return false;
  };
}

export function readDraftTargets(environmentId: EnvironmentId) {
  return readLocalStorageValue(draftKey(environmentId), {}, DraftTargets);
}
