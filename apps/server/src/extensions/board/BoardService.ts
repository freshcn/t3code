// oxlint-disable-next-line effecttsgo/node-builtin-import -- Membership and receipt keys are synchronous pure digests.
import * as NodeCrypto from "node:crypto";
import { CommandId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import {
  BoardApplyInput,
  BoardConfigV1,
  BoardError,
  type BoardInspectInput,
  type BoardChange,
} from "@t3tools/contracts/threadBoard";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as Schema from "effect/Schema";
import { boardStorage, type BoardState } from "./BoardStorage.ts";

const decodeRequest = Schema.decodeEffect(BoardApplyInput);
const decodeConfig = Schema.decodeUnknownEffect(BoardConfigV1);
const digest = (value: unknown) =>
  NodeCrypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
const failure = (code: BoardError["code"], revision?: number, remaining?: number) =>
  new BoardError({
    code,
    message: "Board operation failed: " + code,
    ...(revision === undefined ? {} : { revision }),
    ...(remaining === undefined ? {} : { remaining }),
  });
type Member = { id: ThreadId; group: ThreadGroup };
type Mutation = {
  type: "thread.group.set";
  commandId: CommandId;
  threadId: ThreadId;
  expectedGroup: ThreadGroup;
  group: ThreadGroup | null;
};
const membership = (members: readonly Member[]) => ({
  count: members.length,
  token: digest(members.map((t) => t.id).sort()),
});

function update(state: BoardState | null, change: BoardChange) {
  const columns = state?.config.columns ?? [];
  if ("groupId" in change && !columns.some((c) => c.group.id === change.groupId)) return;
  switch (change.type) {
    case "init":
      return state ? undefined : change.columns;
    case "add":
      return state?.removed.includes(change.column.group.id) || !state
        ? undefined
        : [...columns, change.column];
    case "rename":
      return columns.map((c) =>
        c.group.id === change.groupId ? { ...c, group: { ...c.group, name: change.name } } : c,
      );
    case "rule":
      return columns.map((c) =>
        c.group.id === change.groupId
          ? { group: c.group, ...(change.rule ? { rule: change.rule } : {}) }
          : c,
      );
    case "reorder": {
      const byId = new Map(columns.map((c) => [c.group.id, c]));
      return columns.length === change.groupIds.length
        ? change.groupIds.map((id) => byId.get(id))
        : undefined;
    }
    case "remove":
      return columns
        .filter((c) => c.group.id !== change.groupId)
        .map((c) =>
          c.rule
            ? {
                ...c,
                rule: {
                  ...c.rule,
                  pass: c.rule.pass === change.groupId ? null : c.rule.pass,
                  fail: c.rule.fail === change.groupId ? null : c.rule.fail,
                },
              }
            : c,
        );
  }
}

export const makeBoard = Effect.fn("BoardService.make")(function* (
  dir: string,
  enabled: Effect.Effect<void, BoardError>,
  members: (id: string) => Effect.Effect<readonly Member[], BoardError>,
  dispatch: (command: Mutation) => Effect.Effect<unknown, BoardError>,
) {
  const storage = yield* boardStorage(dir);
  const locked = (yield* Semaphore.make(1)).withPermits(1);
  const changes = yield* PubSub.sliding<BoardConfigV1>(1);
  const publish = (state: BoardState) =>
    Effect.uninterruptible(
      Effect.gen(function* () {
        yield* storage.write(state);
        yield* PubSub.publish(changes, state.config);
        return state.config;
      }),
    );
  const check = (access: Effect.Effect<void, BoardError>) => Effect.andThen(access, enabled);
  const inspect = Effect.fn("BoardService.inspect")(function* (
    { groupId }: BoardInspectInput,
    access: Effect.Effect<void, BoardError> = Effect.void,
  ) {
    yield* check(access);
    return membership(yield* members(groupId));
  }, locked);
  const apply = Effect.fn("BoardService.apply")(function* (
    input: BoardApplyInput,
    access: Effect.Effect<void, BoardError> = Effect.void,
  ) {
    yield* check(access);
    const request = yield* decodeRequest(input).pipe(Effect.mapError(() => failure("invalid")));
    const { requestId, change, expectedRevision } = request;
    const state = yield* storage.read;
    const revision = state?.config.revision ?? 0;
    const hash = digest(request);
    const receipt = state?.receipts.find((r) => r.requestId === requestId);
    if (state && receipt?.digest === hash) return state.config;
    if (receipt || revision !== expectedRevision) return yield* failure("conflict", revision);
    const columns = update(state, change);
    const config = yield* decodeConfig({
      version: 1,
      revision: revision + 1,
      columns,
    }).pipe(Effect.mapError(() => failure("invalid", revision)));
    const pending = state?.pending;
    if (pending) {
      const previous = pending.request.change;
      if (
        !(
          change.type === "remove" &&
          previous.type === "remove" &&
          previous.groupId === change.groupId
        ) &&
        digest(previous) !== digest(change)
      )
        return yield* failure("pending", revision);
    }
    if (state && (change.type === "remove" || change.type === "rename")) {
      const { groupId } = change;
      const outstanding = () =>
        members(groupId).pipe(
          Effect.map((rows) =>
            rows.filter((t) => change.type === "remove" || t.group.name !== change.name),
          ),
        );
      const rows = yield* outstanding();
      const approved = new Set(pending?.members);
      if (!pending || rows.some((row) => !approved.has(digest(row.id)))) {
        if (change.type === "remove") {
          const actual = membership(rows);
          if (
            actual.token !== change.expectedMembers.token ||
            actual.count !== change.expectedMembers.count
          )
            return yield* failure("membersChanged", revision);
        }
        yield* storage.write({
          ...state,
          pending: { request, members: rows.map((row) => digest(row.id)) },
        });
      }
      for (const row of rows) {
        yield* check(access);
        const ok = yield* Effect.isSuccess(
          dispatch({
            type: "thread.group.set",
            commandId: CommandId.make(
              "board-" + digest([revision, change.type, groupId, row.id, row.group]),
            ),
            threadId: row.id,
            expectedGroup: row.group,
            group: change.type === "remove" ? null : { ...row.group, name: change.name },
          }),
        );
        if (!ok) break;
      }
      const remaining = (yield* outstanding()).length;
      if (remaining) return yield* failure("pending", revision, remaining);
    }
    yield* check(access);
    return yield* publish({
      config,
      pending: null,
      removed: [...(state?.removed ?? []), ...(change.type === "remove" ? [change.groupId] : [])],
      receipts: [...(state?.receipts ?? []).slice(-63), { requestId, digest: hash }],
    });
  }, locked);
  const observe = (access: Effect.Effect<void, BoardError>) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(changes);
        yield* check(access);
        const config = (yield* storage.read)?.config ?? null;
        return Stream.concat(
          Stream.make({ config }),
          Stream.fromSubscription(subscription).pipe(
            Stream.filter((c) => c.revision > (config?.revision ?? 0)),
            Stream.mapEffect((c) => Effect.as(check(access), { config: c })),
          ),
        );
      }),
    );
  // Group writes and board edits take the same lock before the per-thread lock.
  // A board edit dispatches directly underneath it, so its own rename never echoes back.
  const native = <A extends { readonly replayed?: boolean }, E>(
    target: ThreadGroup | null,
    before: Effect.Effect<ThreadGroup | null, E>,
    run: Effect.Effect<A, E>,
  ) =>
    locked(
      Effect.gen(function* () {
        if (!target) return yield* run;
        const state = yield* storage.read;
        if (!state) return yield* run;
        const current = state.config.columns.find((c) => c.group.id === target.id)?.group;
        if (state.removed.includes(target.id)) return yield* failure("conflict");
        if (!current) return yield* run;
        const prior = yield* before;
        const renaming = prior?.id === target.id && prior.name !== target.name;
        if (
          state.pending &&
          "groupId" in state.pending.request.change &&
          state.pending.request.change.groupId === target.id
        )
          return yield* failure("pending");
        if (
          current.name !== target.name &&
          (!renaming || prior.name !== current.name || state.pending)
        )
          return yield* failure("conflict");
        const result = yield* run;
        if (renaming && !result.replayed && current.name !== target.name) {
          const config = {
            ...state.config,
            revision: state.config.revision + 1,
            columns: state.config.columns.map((c) =>
              c.group.id === target.id ? { ...c, group: { ...c.group, name: target.name } } : c,
            ),
          };
          yield* publish({ ...state, config });
        }
        return result;
      }),
    );
  return { apply, inspect, observe, serializeFork: locked, native };
});
