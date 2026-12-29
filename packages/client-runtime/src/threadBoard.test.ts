import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";
import {
  finishBoardStep,
  boardMigration,
  boardStepCurrent,
  commitBoardMove,
  legacyBoardColumns,
  projectThreadBoard,
  type ThreadBoard,
} from "./threadBoard.ts";

const old: ThreadBoard = {
  names: ["Review", "Release"],
  order: [1, 0],
  positions: { "a:t": 0 },
  rules: { 0: { prompt: "", condition: "ready", pass: 1, fail: -1 } },
};
const config = () => ({
  version: 1 as const,
  revision: 3,
  columns: legacyBoardColumns(old, String),
});
const environmentId = EnvironmentId.make("a");
const threadId = ThreadId.make("t");
const release = { id: "other", name: "Release" };

it("TC01 consumes a manual move once after commit and stops stale continuations", async () => {
  const board = config();
  const group = board.columns[0]!.group;
  const move = { threadId, expectedGroup: release, group, manual: true, operationId: "one" };
  const ack = Promise.withResolvers<void>();
  const events: string[] = [];
  const pending = commitBoardMove(move, async (input) => {
    expect(input.expectedGroup).toEqual(release);
    events.push("optimistic");
    await ack.promise;
  }).then((take) => {
    events.push("committed");
    return take;
  });
  expect(events).toEqual(["optimistic"]);
  await Promise.resolve();
  expect(events).toEqual(["optimistic"]);
  ack.resolve();
  const take = await pending;
  expect([take(), take()]).toEqual(["one", null]);
  expect(events).toEqual(["optimistic", "committed"]);
  await expect(
    commitBoardMove(move, async () => {
      throw new Error("offline");
    }),
  ).rejects.toThrow("offline");
  await expect(
    commitBoardMove(move, async () => AsyncResult.failure(Cause.fail(new Error("rejected")))),
  ).rejects.toThrow("rejected");
  expect((await commitBoardMove({ ...move, manual: false }, async () => {}))()).toBeNull();
  expect(
    (
      await commitBoardMove({ ...move, expectedGroup: group }, async () => {
        throw new Error("same");
      })
    )(),
  ).toBeNull();
  expect(boardStepCurrent(board, 3, group, group.id)).toBe(true);
  expect(boardStepCurrent(board, 3, release, group.id)).toBe(false);
  expect(boardStepCurrent(board, 2, group, group.id)).toBe(false);
});
it("TC02 defers conflicts without overwriting the existing group", () => {
  const board = config();
  const conflict = boardMigration(old, board, "a:t", release);
  expect(conflict).toEqual({ status: "conflict", group: board.columns[1]!.group });
  expect(boardMigration(old, board, "a:t", release)).toEqual(conflict);
  expect(boardMigration(old, board, "a:t", conflict.group).status).toBe("matched");
});
it("TC03 migrates explicit positions with stable jumps and rejects another device's unrelated columns", () => {
  const board = config();
  expect(board.columns[1]?.rule?.pass).toBe(board.columns[0]?.group.id);
  expect(boardMigration(old, board, "b:t", null).status).toBe("none");
  expect(boardMigration(old, board, "a:t", undefined).status).toBe("pending");
  expect(boardMigration(old, board, "a:t", null).status).toBe("move");
  expect(boardMigration({ ...old, names: ["Else"] }, board, "a:t", null).status).toBe("pending");
});
it("TC04 projects by scoped identity even with old group names and unrelated namesakes", () => {
  const board = config();
  const group = board.columns[0]!.group;
  const view = projectThreadBoard(
    board,
    [
      { environmentId, id: threadId, group: { ...group, name: "Old" } },
      { environmentId, id: ThreadId.make("u"), group: release },
      { environmentId: EnvironmentId.make("b"), id: threadId, group },
    ],
    environmentId,
    "Inbox",
  );
  expect(view.names).toEqual(["Release", "Review", "Inbox"]);
  expect(view.positions).toEqual({ "a:t": 0, "a:u": 2 });
  expect(view.rules?.[1]?.pass).toBe(0);
});

it("only pending judgments wait for another turn", () => {
  const board: ThreadBoard = { ...old, jobs: { t: { stage: "judge", path: [0, 1] } } };
  const check = { runId: "r", reason: "test" };
  for (const verdict of ["FAIL", "PASS"] as const) {
    const ended = finishBoardStep(board, "t", { ...check, verdict });
    expect(ended.jobs?.t).toBeUndefined();
    expect(finishBoardStep(ended, "t", { ...check, verdict: "PASS" })).toBe(ended);
  }
  expect(finishBoardStep(board, "t", { ...check, verdict: "PENDING" }).jobs?.t?.previousRun).toBe(
    "r",
  );
});
