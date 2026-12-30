import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";
import { AuthOrchestrationOperateScope } from "./auth.ts";
import { CLIENT_GUARDED_RPC_SCOPES } from "./clientRpcPermissions.ts";
import { WS_METHODS, WsRpcGroup } from "./rpc.ts";
import { BoardApplyInput, BoardConfigV1, BoardSnapshot } from "./threadBoard.ts";

const column = (id: string, pass: string | null) => ({
  group: { id, name: id },
  rule: { prompt: "", condition: "", pass, fail: null },
});
const a = column("a", "b");
const b = column("b", "c");
const c = column("c", null);
const config = { version: 1, revision: 1, columns: [a, b, c] };
const encode = Schema.encodeSync(BoardConfigV1);
const apply = Schema.decodeUnknownSync(BoardApplyInput);
const decode = Schema.decodeUnknownSync(BoardConfigV1);
const decodeSnapshot = Schema.decodeUnknownSync(BoardSnapshot);

it("keeps targets through reorder and rename even with duplicate names", () => {
  const original = decode(config);
  const renamed = { ...b, group: { id: "b", name: "a" } };
  const result = decode(encode({ ...original, columns: [c, renamed, a] }));
  expect(result.columns.map((entry) => entry.rule?.pass)).toEqual([null, "c", "b"]);
});

it("rejects ambiguous columns, invalid targets and unknown versions", () => {
  for (const columns of [[], [a, b, b, c], [a], [column("a", "a")], [column(" ", "a")]]) {
    expect(() => decode({ ...config, columns })).toThrow();
  }
  expect(() => decode({ ...config, version: 2 })).toThrow();
});

it("rejects client execution metadata, paths and member lists", () => {
  const change = { type: "init", columns: config.columns };
  const input = { requestId: "one", expectedRevision: 0, change };
  expect(apply(input)).toEqual(input);
  expect(() => apply({ ...input, source: "manual" })).toThrow();
  expect(() => apply({ ...input, change: { ...change, members: ["t"] } })).toThrow();
  expect(() => apply({ ...input, filename: "foo" })).toThrow();
});

it("requires operate access for the snapshot, member count and edits", () => {
  for (const method of [
    WS_METHODS.boardWatch,
    WS_METHODS.boardInspect,
    WS_METHODS.boardApply,
  ] as const) {
    expect(WsRpcGroup.requests.has(method)).toBe(true);
    expect(CLIENT_GUARDED_RPC_SCOPES[method]).toBe(AuthOrchestrationOperateScope);
  }
});

it("preserves placement capability and launch failures at the same revision", () => {
  const snapshot = {
    config,
    boardPlacementSupported: true,
    launchFailures: [{ threadId: "thread", commandId: "move", reason: "rejected" }],
  };
  expect(decodeSnapshot(snapshot)).toEqual(snapshot);
});
