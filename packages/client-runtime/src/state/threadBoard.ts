import * as Cause from "effect/Cause";
import type { AtomCommandResult } from "./runtime.ts";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import type { BoardConfigV1 } from "@t3tools/contracts/threadBoard";

interface GroupMove {
  readonly threadId: ThreadId;
  readonly expectedGroup: ThreadGroup | null;
  readonly group: ThreadGroup | null;
}

export async function commitBoardMove(
  move: GroupMove & { readonly manual: boolean; readonly operationId: string },
  setGroup: (input: GroupMove) => Promise<void | AtomCommandResult<unknown, unknown>>,
) {
  const { threadId, expectedGroup, group } = move;
  if (expectedGroup?.id === group?.id) return () => null;
  const result = await setGroup({ threadId, expectedGroup, group });
  if (result?._tag === "Failure") throw Cause.squash(result.cause);
  let entry = move.manual && group ? move.operationId : null;
  return () => {
    const id = entry;
    entry = null;
    return id;
  };
}

export function boardStepCurrent(
  config: BoardConfigV1,
  revision: number,
  current: ThreadGroup | null,
  expectedId: string,
) {
  return (
    config.revision === revision &&
    current?.id === expectedId &&
    config.columns.some(({ group }) => group.id === expectedId)
  );
}
