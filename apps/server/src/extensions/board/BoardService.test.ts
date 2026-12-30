import { AuthOrchestrationReadScope, AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { WS_METHODS, WsRpcGroup } from "@t3tools/contracts/rpc";
import * as RpcTest from "effect/rpc/RpcTest";
import * as Layer from "effect/Layer";
import * as RpcAuthorization from "../../auth/RpcAuthorization.ts";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { BoardError } from "@t3tools/contracts/threadBoard";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { it, expect } from "@effect/vitest";
import { makeBoard, type BoardEntry } from "./BoardService.ts";

const group = { id: "a", name: "A" };
const other = { id: "b", name: "B" };
const init = {
  requestId: "start",
  expectedRevision: 0,
  change: {
    type: "init",
    columns: [
      { group },
      { group: other, rule: { prompt: "p", condition: "c", pass: "a", fail: null } },
    ],
  },
} as const;

it.effect("serializes revisions, survives restart and fails closed on corruption", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    const open = makeBoard(
      dir,
      Effect.void,
      () => Effect.succeed([]),
      () => Effect.void,
    );
    const board = yield* open;
    yield* board.apply(init);
    const rename = (name: string) =>
      board.apply({
        requestId: name,
        expectedRevision: 1,
        change: { type: "rename", groupId: "a", name },
      });
    const results = yield* Effect.forEach(
      [rename("first"), rename("second")],
      (e) => Effect.result(e),
      { concurrency: "unbounded" },
    );
    expect(results.map((r) => r._tag).sort()).toEqual(["Failure", "Success"]);
    const next = yield* open;
    expect(yield* next.observe(Effect.void).pipe(Stream.take(1), Stream.runCollect)).toMatchObject([
      { config: { revision: 2 } },
    ]);
    yield* fs.writeFileString((yield* Path.Path).join(dir, "board-v1.json"), "{");
    expect((yield* Effect.flip((yield* open).apply(init))).code).toBe("storage");
  }).pipe(Effect.provide(NodeServices.layer)),
);
it.effect(
  "reconfirms equal-count replacements and resumes interrupted removal without reclaiming transfers",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      const members = new Set(["1", "2", "3"]);
      const open = makeBoard(
        dir,
        Effect.void,
        () => Effect.sync(() => Array.from(members, (id) => ({ id: ThreadId.make(id), group }))),
        (command) =>
          Effect.gen(function* () {
            if (command.threadId === "2")
              return yield* new BoardError({ code: "storage", message: "offline" });
            members.delete(command.threadId);
          }),
      );
      const board = yield* open;
      yield* board.apply(init);
      const remove = (expectedMembers: { count: number; token: string }) =>
        ({
          requestId: "remove",
          expectedRevision: 1,
          change: { type: "remove", groupId: "a", expectedMembers },
        }) as const;
      const stale = remove(yield* board.inspect({ groupId: "a" }));
      members.delete("3");
      members.add("4");
      expect((yield* Effect.flip(board.apply(stale))).code).toBe("membersChanged");
      const request = remove(yield* board.inspect({ groupId: "a" }));
      expect(yield* Effect.flip(board.apply(request))).toMatchObject({
        code: "pending",
        remaining: 2,
      });
      members.delete("2");
      const reopened = yield* open;
      members.add("5");
      expect((yield* Effect.flip(reopened.apply(request))).code).toBe("membersChanged");
      expect(members.size).toBe(2);
      members.delete("5");
      expect((yield* reopened.apply(request)).columns).toMatchObject([{ rule: { pass: null } }]);
      expect(members.size).toBe(0);
      expect((yield* reopened.apply(request)).revision).toBe(2);
      expect(
        (yield* Effect.flip(
          reopened.apply({
            requestId: "last",
            expectedRevision: 2,
            change: {
              type: "remove",
              groupId: "b",
              expectedMembers: yield* reopened.inspect({ groupId: "b" }),
            },
          }),
        )).code,
      ).toBe("invalid");
      expect(
        (yield* Effect.flip(
          reopened.apply({
            requestId: "add",
            expectedRevision: 2,
            change: { type: "add", column: { group } },
          }),
        )).code,
      ).toBe("invalid");
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "board RPC hides configuration from readers and checks an active session on each write",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      const members = new Set(["one", "two"]);
      let revoked = false;
      const service = yield* makeBoard(
        dir,
        Effect.void,
        () => Effect.sync(() => Array.from(members, (id) => ({ id: ThreadId.make(id), group }))),
        (command) =>
          Effect.sync(() => {
            members.delete(command.threadId);
            revoked = true;
          }),
      );
      const access = Effect.suspend(() =>
        revoked
          ? Effect.fail(new BoardError({ code: "disabled", message: "Session expired." }))
          : Effect.void,
      );
      const methods = [
        WS_METHODS.boardWatch,
        WS_METHODS.boardApply,
        WS_METHODS.boardInspect,
      ] as const;
      const rpc = WsRpcGroup.omit(
        ...[...WsRpcGroup.requests.keys()].filter(
          (
            tag,
          ): tag is Exclude<
            keyof typeof RpcAuthorization.RPC_REQUIRED_SCOPES,
            (typeof methods)[number]
          > => !methods.some((m) => m === tag),
        ),
      );
      const handlers = rpc.toLayer({
        [WS_METHODS.boardWatch]: () => service.observe(access),
        [WS_METHODS.boardApply]: (input) => service.apply(input, access),
        [WS_METHODS.boardInspect]: (input) => service.inspect(input, access),
      });
      const client = (...scopes: Parameters<typeof RpcAuthorization.layer>[0]) =>
        RpcTest.makeClient(rpc).pipe(
          Effect.provide(Layer.merge(handlers, RpcAuthorization.layer(scopes))),
        );
      const reader = yield* client(AuthOrchestrationReadScope);
      const operator = yield* client(AuthOrchestrationOperateScope);
      yield* operator[WS_METHODS.boardApply](init);
      for (const error of [
        yield* Effect.flip(reader[WS_METHODS.boardApply](init)),
        yield* Effect.flip(reader[WS_METHODS.boardInspect]({ groupId: "a" })),
        yield* Effect.flip(
          reader[WS_METHODS.boardWatch]({}).pipe(Stream.take(1), Stream.runCollect),
        ),
      ])
        expect(error).toMatchObject({ requiredPermission: AuthOrchestrationOperateScope });
      const expectedMembers = yield* operator[WS_METHODS.boardInspect]({ groupId: "a" });
      const request = {
        requestId: "cleanup",
        expectedRevision: 1,
        change: { type: "remove", groupId: "a", expectedMembers },
      } as const;
      expect(yield* Effect.flip(operator[WS_METHODS.boardApply](request))).toMatchObject({
        code: "disabled",
      });
      expect(members.size).toBe(1);
      expect(
        yield* Effect.flip(
          operator[WS_METHODS.boardWatch]({}).pipe(Stream.take(1), Stream.runCollect),
        ),
      ).toMatchObject({ code: "disabled" });
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "only the latest native entry may advance, even after leaving and returning across a restart",
  () =>
    Effect.gen(function* () {
      const dir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      const threadId = ThreadId.make("task");
      const entries: BoardEntry[] = [];
      const moves: string[] = [];
      const open = makeBoard(
        dir,
        Effect.void,
        () => Effect.succeed([{ id: threadId, group: other }]),
        (cmd) =>
          Effect.sync(() => {
            moves.push(cmd.group!.id);
          }),
      );
      const board = yield* open;
      yield* board.apply(init);
      const enter = (key: string, replayed = false) =>
        board.native(other, Effect.succeed(group), Effect.succeed({ replayed }), {
          threadId,
          type: "thread.group.set",
          commandId: CommandId.make(key),
        });
      yield* enter("disabled");
      yield* board.connect((entry) =>
        Effect.sync(() => {
          entries.push(entry);
        }),
      );

      yield* enter("one");
      yield* enter("one", true);
      yield* board.native(null, Effect.succeed(other), Effect.succeed({}), {
        threadId,
        type: "thread.group.set",
        commandId: CommandId.make("leave"),
      });
      yield* enter("two");
      expect(entries).toHaveLength(2);
      const after = yield* open;
      expect(yield* after.advance(entries[0]!, group.id)).toBe(false);
      yield* after.release(entries[0]!);
      expect((yield* after.column(entries[1]!))?.group).toEqual(other);
      expect(yield* after.advance(entries[1]!, group.id)).toBe(true);
      yield* after.release(entries[1]!);
      expect(yield* after.advance(entries[1]!, group.id)).toBe(false);
      expect(moves).toEqual(["a"]);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect.each(["placement", "rename", "restart", "rejection"])("native entry %s", (scenario) =>
  Effect.gen(function* () {
    const dir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    const threadId = ThreadId.make("task");
    const open = makeBoard(
      dir,
      Effect.void,
      (id) => Effect.succeed(id === other.id ? [{ id: threadId, group: other }] : []),
      () => Effect.void,
    );
    const board = yield* open;
    yield* board.apply(init);
    const entries: BoardEntry[] = [];
    yield* board.connect((entry) =>
      Effect.gen(function* () {
        entries.push(entry);
        if (scenario === "restart") return yield* Effect.die("lost acknowledgement");
        if (scenario === "rejection") return yield* Effect.fail("rejected" as const);
      }),
    );
    const move = (key: string, boardPlacement?: "draft" | "migration") =>
      board.native(other, Effect.succeed(null), Effect.succeed({ replayed: false }), {
        type: key === "create" ? "thread.create" : "thread.group.set",
        threadId,
        commandId: CommandId.make(key),
        expectedGroup: null,
        ...(boardPlacement ? { boardPlacement } : {}),
      });
    if (scenario === "placement") {
      yield* move("create");
      yield* move("draft", "draft");
      yield* move("migration", "migration");
      expect(entries).toHaveLength(0);
      yield* move("board-migrate-forged");
      expect(entries).toHaveLength(1);
      return;
    }
    yield* move("move");
    expect(entries).toHaveLength(1);
    if (scenario === "rename") {
      yield* board.apply({
        requestId: "rename",
        expectedRevision: 1,
        change: { type: "rename", groupId: "a", name: "new" },
      });
      expect((yield* board.column(entries[0]!))?.group).toEqual(other);
    } else {
      const reopened = yield* open;
      yield* reopened.connect((entry) =>
        Effect.sync(() => {
          entries.push(entry);
        }),
      );
      if (scenario === "restart") {
        expect(entries).toEqual([entries[0], entries[0]]);
      } else {
        expect(entries).toHaveLength(1);
        yield* Effect.flip(
          reopened.native(null, Effect.succeed(other), Effect.fail("conflict"), {
            type: "thread.group.set",
            threadId,
            commandId: CommandId.make("rejected-leave"),
          }),
        );
        expect(
          yield* reopened.observe(Effect.void).pipe(Stream.take(1), Stream.runCollect),
        ).toMatchObject([
          {
            config: { revision: 1 },
            launchFailures: [{ threadId, commandId: "move", reason: "rejected" }],
          },
        ]);
        yield* reopened.native(null, Effect.succeed(other), Effect.succeed({ replayed: false }), {
          type: "thread.group.set",
          threadId,
          commandId: CommandId.make("leave"),
        });
        expect(
          yield* reopened.observe(Effect.void).pipe(Stream.take(1), Stream.runCollect),
        ).toMatchObject([{ launchFailures: [] }]);
      }
    }
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect.each([true, false, null])(
  "staged entry recovers only from an accepted native receipt (%s)",
  (accepted) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      const path = (yield* Path.Path).join(dir, "board-v1.json");
      const threadId = ThreadId.make("task");
      const commandId = CommandId.make("move");
      let restarted = false;
      const entries: BoardEntry[] = [];
      const open = makeBoard(
        dir,
        Effect.void,
        () => Effect.succeed([{ id: threadId, group: other }]),
        () => Effect.die("recovery must never dispatch a group change"),
        (cmd, thread) =>
          Effect.succeed(restarted && cmd === commandId && thread === threadId ? accepted : null),
      );
      const board = yield* open;
      yield* board.apply(init);
      const connect = (service: typeof board) =>
        service.connect((entry) =>
          Effect.sync(() => {
            entries.push(entry);
          }),
        );
      yield* connect(board);
      const staged = yield* board.native(
        other,
        Effect.succeed(group),
        fs.readFileString(path).pipe(Effect.map((contents) => ({ replayed: false, contents }))),
        { type: "thread.group.set", threadId, commandId },
      );
      expect(entries).toHaveLength(1);
      restarted = true;
      const initial = entries[0]!;
      entries.length = 0;
      yield* fs.writeFileString(path, staged.contents);
      yield* connect(yield* open);
      yield* connect(yield* open);
      expect(entries).toEqual(accepted ? [initial] : []);
    }).pipe(Effect.provide(NodeServices.layer)),
);
