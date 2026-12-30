// oxlint-disable-next-line effecttsgo/node-builtin-import -- Membership and receipt keys are synchronous pure digests.
import * as NodeCrypto from "node:crypto";
import { CommandId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import {
  BoardApplyInput,
  BoardConfigV1,
  BoardError,
  type BoardInspectInput,
  type BoardSnapshot,
  type BoardRule,
  type BoardChange,
  type BoardColumn,
} from "@t3tools/contracts/threadBoard";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as Schema from "effect/Schema";
import { boardStorage, type BoardState, type StoredEntry } from "./BoardStorage.ts";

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
export type BoardEntry = { threadId: ThreadId; token: string; groupId: string; revision: number };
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
  receipt: (
    commandId: CommandId,
    threadId: ThreadId,
  ) => Effect.Effect<boolean | null, BoardError> = () => Effect.succeed(null),
  workflowsEnabled: Effect.Effect<boolean, BoardError> = Effect.succeed(true),
) {
  const storage = yield* boardStorage(dir);
  const locked = (yield* Semaphore.make(1)).withPermits(1);
  const changes = yield* PubSub.sliding<void>(1);
  const settle = Effect.fn("BoardService.settle")(function* (state: BoardState, accepted: boolean) {
    const intent = state.intent;
    if (!intent) return state;
    const active = accepted
      ? (state.active ?? []).filter((item) => item.threadId !== intent.threadId)
      : [...(state.active ?? [])];
    if (accepted && intent.next) active.push(intent.next);
    const failures = state.launchFailures ?? [];
    const launchFailures = accepted
      ? failures.filter((item) => item.threadId !== intent.threadId)
      : failures;
    const next = { ...state, active, intent: null, launchFailures };
    yield* storage.write(next);
    if (launchFailures.length !== failures.length) yield* PubSub.publish(changes, undefined);
    return next;
  });
  // A single outstanding command is enough because the board lock spans native dispatch.
  const read = Effect.gen(function* () {
    const state = yield* storage.read;
    if (!state?.intent) return state;
    const { commandId, threadId } = state.intent;
    return yield* settle(state, (yield* receipt(commandId, threadId)) === true);
  });
  const publish = (state: BoardState) =>
    Effect.uninterruptible(
      Effect.gen(function* () {
        yield* storage.write(state);
        yield* PubSub.publish(changes, undefined);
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
  type ValidateRule = (rule: BoardRule) => boolean;
  let validateRule: ValidateRule | undefined;
  const apply = Effect.fn("BoardService.apply")(function* (
    input: BoardApplyInput,
    access: Effect.Effect<void, BoardError> = Effect.void,
  ) {
    yield* check(access);
    const request = yield* decodeRequest(input).pipe(Effect.mapError(() => failure("invalid")));
    const { requestId, change, expectedRevision } = request;
    const state = yield* read;
    const revision = state?.config.revision ?? 0;
    const hash = digest(request);
    const receipt = state?.receipts.find((r) => r.requestId === requestId);
    if (state && receipt?.digest === hash) return state.config;
    if (receipt || revision !== expectedRevision) return yield* failure("conflict", revision);
    const rules =
      change.type === "rule"
        ? [change.rule]
        : change.type === "add"
          ? [change.column.rule]
          : change.type === "init"
            ? change.columns.map((c) => c.rule)
            : [];
    if (
      rules.some(
        (rule) =>
          rule?.workflow && (rule.prompt.trim() || rule.condition.trim() || !validateRule?.(rule)),
      )
    )
      return yield* failure("invalid", revision);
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
      ...state,
      active: (state?.active ?? []).filter((item) => {
        const rule = config.columns.find((c) => c.group.id === item.groupId)?.rule;
        return rule && digest(rule) === item.ruleHash;
      }),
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
        const snapshot = locked(
          Effect.gen(function* (): Effect.fn.Return<BoardSnapshot, BoardError> {
            yield* check(access);
            const state = yield* storage.read;
            return {
              config: state?.config ?? null,
              boardPlacementSupported: true,
              launchFailures: state?.launchFailures ?? [],
            };
          }),
        );
        return Stream.concat(Stream.make(undefined), Stream.fromSubscription(subscription)).pipe(
          Stream.mapEffect(() => snapshot),
          Stream.changesWith(
            (a, b) =>
              a.config?.revision === b.config?.revision &&
              digest(a.launchFailures) === digest(b.launchFailures),
          ),
        );
      }),
    );
  const current = Effect.fn("BoardService.current")(function* (entry: BoardEntry) {
    yield* enabled;
    const state = yield* read;
    const item = state?.active?.find(
      (e) => e.threadId === entry.threadId && e.token === entry.token,
    );
    if (!state || !item || item.groupId !== entry.groupId) return null;
    const from = state.config.columns.find((c) => c.group.id === entry.groupId);
    if (!from?.rule || digest(from.rule) !== item.ruleHash) return null;
    return { state, from };
  });
  // During replay the engine walks earlier completed steps before reaching the current group.
  const active = Effect.fn("BoardService.active")(function* (entry: BoardEntry) {
    yield* enabled;
    const state = yield* read;
    const item = state?.active?.find(
      (e) => e.threadId === entry.threadId && e.token === entry.token,
    );
    if (!item) return false;
    const rule = state?.config.columns.find((c) => c.group.id === item.groupId)?.rule;
    return (
      !!rule &&
      digest(rule) === item.ruleHash &&
      (yield* members(item.groupId)).some((row) => row.id === entry.threadId)
    );
  }, locked);
  const column = Effect.fn("BoardService.column")(function* (
    entry: BoardEntry,
  ): Effect.fn.Return<BoardColumn | null, BoardError> {
    const match = yield* current(entry);
    if (!match || !(yield* members(entry.groupId)).some((row) => row.id === entry.threadId))
      return null;
    return match.from;
  }, locked);
  const advance = Effect.fn("BoardService.advance")(function* (entry: BoardEntry, target: string) {
    const match = yield* current(entry);
    const commandId = CommandId.make("board-" + digest([entry.token, entry.groupId, target]));
    if (!match) {
      // The previous attempt may have committed both writes before the workflow saved its step.
      return (yield* receipt(commandId, entry.threadId)) === true;
    }
    const { state, from } = match;
    const to = state.config.columns.find((c) => c.group.id === target);
    if (!from.rule || !to || ![from.rule.pass, from.rule.fail].includes(target)) return false;
    const next = to.rule
      ? { ...entry, commandId, groupId: target, ruleHash: digest(to.rule), launching: false }
      : null;
    const staged = { ...state, intent: { commandId, threadId: entry.threadId, next } };
    yield* storage.write(staged);
    yield* dispatch({
      type: "thread.group.set",
      threadId: entry.threadId,
      expectedGroup: from.group,
      group: to.group,
      commandId,
    });
    yield* settle(staged, true);
    return true;
  }, locked);
  const release = Effect.fn("BoardService.release")(function* (entry: BoardEntry) {
    const state = yield* read;
    if (!state?.active?.some((e) => e.token === entry.token)) return;
    yield* storage.write({ ...state, active: state.active.filter((e) => e.token !== entry.token) });
  }, locked);
  type Launch = (entry: BoardEntry) => Effect.Effect<void, "rejected">;
  let start: Launch | undefined;
  const launch = Effect.fn("BoardService.launch")(
    function* (item: StoredEntry, run: Launch) {
      const { threadId, commandId, token, groupId, revision } = item;
      if (!(yield* column(item))) return;
      const result = yield* Effect.result(run({ threadId, token, groupId, revision }));
      yield* locked(
        Effect.gen(function* () {
          const state = yield* read;
          if (!state?.active?.some((e) => e.token === token && e.launching)) return;
          if (result._tag === "Failure") {
            const launchFailures = [
              ...(state.launchFailures ?? []).slice(-63),
              { threadId, commandId, reason: result.failure },
            ];
            yield* publish({
              ...state,
              active: state.active.filter((e) => e.token !== token),
              launchFailures,
            });
          } else {
            yield* storage.write({
              ...state,
              active: state.active.map((e) => (e.token === token ? { ...e, launching: false } : e)),
            });
          }
        }),
      );
    },
    Effect.catchCause((cause) => Effect.logWarning("Board launch pending confirmation", cause)),
  );
  const connect = (run: Launch, validate?: ValidateRule) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        start = run;
        validateRule = validate;
      }),
      () =>
        Effect.sync(() => {
          if (start === run) {
            start = undefined;
            validateRule = undefined;
          }
        }),
    ).pipe(
      Effect.andThen(
        Effect.gen(function* () {
          const state = yield* locked(read);
          for (const item of state?.active ?? []) if (item.launching) yield* launch(item, run);
        }).pipe(
          Effect.catchCause((cause) => Effect.logWarning("Board recovery unavailable", cause)),
        ),
      ),
    );
  const native = Effect.fn("BoardService.native")(function* <
    A extends { readonly replayed?: boolean },
    E,
  >(
    target: ThreadGroup | null,
    before: Effect.Effect<ThreadGroup | null, E>,
    run: Effect.Effect<A, E>,
    command: {
      type: "thread.create" | "thread.group.set";
      threadId: ThreadId;
      commandId: CommandId;
      boardPlacement?: "draft" | "migration";
      expectedGroup?: ThreadGroup | null | undefined;
    },
  ) {
    let pending: StoredEntry | null = null;
    const result = yield* locked(
      Effect.gen(function* () {
        const state = yield* read;
        const { threadId, commandId } = command;
        if (!state) return yield* run;
        if (command.type === "thread.group.set" && (yield* receipt(commandId, threadId)) !== null)
          return yield* run;
        const destination = state.config.columns.find((c) => c.group.id === target?.id);
        if (target && state.removed.includes(target.id)) return yield* failure("conflict");
        const prior = yield* before;
        if (
          command.boardPlacement &&
          (!target ||
            command.expectedGroup === undefined ||
            (command.boardPlacement === "draft" && (prior || command.expectedGroup)) ||
            (command.boardPlacement === "migration" && !destination))
        )
          return yield* failure("invalid");
        const renaming = target && prior?.id === target.id && prior.name !== target.name;
        if (destination && target) {
          if (
            state.pending &&
            "groupId" in state.pending.request.change &&
            state.pending.request.change.groupId === target.id
          )
            return yield* failure("pending");
          if (
            destination.group.name !== target.name &&
            (!renaming || prior?.name !== destination.group.name || state.pending)
          )
            return yield* failure("conflict");
          if (renaming && destination.group.name !== target.name) {
            const value = yield* run;
            if (!value.replayed)
              yield* publish({
                ...state,
                config: {
                  ...state.config,
                  revision: state.config.revision + 1,
                  columns: state.config.columns.map((c) =>
                    c.group.id === target.id
                      ? { ...c, group: { ...c.group, name: target.name } }
                      : c,
                  ),
                },
              });
            return value;
          }
        }
        if (command.type === "thread.create" || prior?.id === target?.id) return yield* run;
        const rule = destination?.rule;
        const next =
          start &&
          destination &&
          rule &&
          (rule.workflow || rule.prompt.trim() || rule.condition.trim()) &&
          !command.boardPlacement &&
          (yield* workflowsEnabled)
            ? {
                threadId,
                commandId,
                token: digest([threadId, commandId]),
                groupId: destination.group.id,
                revision: state.config.revision,
                ruleHash: digest(rule),
                launching: true,
              }
            : null;
        if (
          !next &&
          !state.active?.some((e) => e.threadId === threadId) &&
          !state.launchFailures?.some((e) => e.threadId === threadId)
        )
          return yield* run;
        const staged = { ...state, intent: { threadId, commandId, next } };
        yield* storage.write(staged);
        const value = yield* run.pipe(
          Effect.onError(() =>
            read.pipe(
              Effect.tap((recovered) =>
                Effect.sync(() => {
                  if (
                    next &&
                    recovered?.active?.some((item) => item.token === next.token && item.launching)
                  )
                    pending = next;
                }),
              ),
              Effect.ignore,
            ),
          ),
        );
        if (!value.replayed) pending = next;
        yield* settle(staged, !value.replayed).pipe(
          Effect.catch((cause) => Effect.logWarning("Board receipt pending confirmation", cause)),
        );
        return value;
      }),
    ).pipe(Effect.exit);
    if (pending && start) yield* launch(pending, start);
    return yield* result;
  });
  return {
    apply,
    inspect,
    observe,
    serializeFork: locked,
    native,
    connect,
    active,
    column,
    advance,
    release,
  };
});
