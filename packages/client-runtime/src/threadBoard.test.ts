import type { EnvironmentThreadShell } from "./state/models.ts";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";
import {
  boardDestination,
  boardColumns,
  projectAggregateBoard,
  resolveBoardScope,
  boardMigration,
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

const b = EnvironmentId.make("b");
const c = EnvironmentId.make("c");
function source(environmentId: EnvironmentId, ...names: string[]) {
  return {
    environmentId,
    generation: 1,
    config: {
      version: 1 as const,
      revision: 3,
      columns: names.map((name, index) => ({ group: { name, id: String(index) } })),
    },
  };
}
const aSource = source(environmentId, "Dev", "Done");
const bSource = source(b, "Dev", "QA", "Done");
const cSource = source(c, "Start", "Dev", "Review", "QA");
const layout = { order: [], collapsed: [], vertical: false };
function card(environmentId: EnvironmentId, group: typeof release | null) {
  return {
    environmentId,
    id: threadId,
    projectId: ProjectId.make("p"),
    title: "Same",
    archivedAt: null,
    runtime: null,
    latestRun: null,
    group,
  } as EnvironmentThreadShell;
}
it("projects repeated thread IDs across sources without moving a namesake ordinary group", () => {
  const cards = [
    card(environmentId, aSource.config.columns[0]!.group),
    card(b, bSource.config.columns[0]!.group),
    card(c, { id: "ordinary", name: "Dev" }),
  ];
  const { board, threads } = projectAggregateBoard(
    [aSource, bSource, cSource],
    [...cards, ...cards],
    layout,
    "Other",
  );
  expect(threads).toEqual(cards);
  expect(board.names).toEqual(["Start", "Dev", "Review", "QA", "Done", "Other"]);
  expect(board.positions).toEqual({ "a:t": 1, "b:t": 1, "c:t": 5 });
});
it("keeps unavailable explicit selections empty and follows new sources only for all", () => {
  const visible = [environmentId, b, c];
  expect(resolveBoardScope(null, visible, "")).toEqual([environmentId]);
  expect(resolveBoardScope(null, visible, "b")).toEqual([b]);
  expect(resolveBoardScope(null, [c], "b")).toEqual([]);
  expect(resolveBoardScope({ kind: "all" }, visible, "")).toEqual(visible);
  for (const ids of [[], [b]])
    expect(resolveBoardScope({ kind: "picked", ids }, [environmentId, c], "")).toEqual([]);
  expect(resolveBoardScope({ kind: "picked", ids: [c, b, b] }, visible, "")).toEqual([b, c]);
});
it("splits duplicates only on their own server and isolates the built-in other lane", () => {
  const duplicate = source(environmentId, "Dev", "Dev", "Other");
  const { lanes } = projectAggregateBoard([duplicate, bSource, cSource], [], layout, "Other");
  expect(lanes.filter((l) => l.ambiguous).map((l) => l.members.get(environmentId)?.id)).toEqual([
    "0",
    "1",
  ]);
  expect([...lanes.find((l) => l.name === "Dev" && !l.ambiguous)!.members.keys()]).toEqual([b, c]);
  expect(lanes.filter((l) => l.name === "Other").map((l) => l.members.size)).toEqual([1, 0]);
});
it("restores hidden lane preferences without changing the shared layout", () => {
  const keys = ["QA", "Done", "Dev"].map((name) => JSON.stringify(["name", name]));
  const prefs = { order: keys, collapsed: [keys[0]!], vertical: true };
  const hidden = projectAggregateBoard([aSource], [], prefs, "Other");
  expect(hidden.board.names).toEqual(["Done", "Dev", "Other"]);
  expect(hidden.board.collapsed).toEqual([]);
  const restored = projectAggregateBoard([aSource, bSource], [], prefs, "Other");
  expect(restored.board.names).toEqual(["QA", "Done", "Dev", "Other"]);
  expect(restored.board.collapsed).toEqual([0]);
  expect(restored.board.vertical).toBe(true);
  expect(restored.board.rules).toBeUndefined();
});
it("rejects stale and cross-source destinations even after recreating a name", () => {
  const thread = card(environmentId, aSource.config.columns[0]!.group);
  const [dev, qa, done, other] = projectAggregateBoard(
    [aSource, bSource],
    [thread],
    layout,
    "Other",
  ).lanes;
  expect(boardDestination(aSource, dev!, thread, 3)).toEqual({ ok: false, reason: "same" });
  expect(boardDestination(aSource, qa!, thread, 3)).toEqual({ ok: false, reason: "missing" });
  expect(boardDestination(bSource, qa!, thread, 3)).toEqual({ ok: false, reason: "unavailable" });
  expect(boardDestination(aSource, done!, thread, 3)).toEqual({
    ok: true,
    group: aSource.config.columns[1]!.group,
  });
  expect(boardDestination(aSource, other!, thread, 3)).toEqual({ ok: false, reason: "missing" });
  const renamed = source(environmentId, "Dev", "Renamed", "Done");
  expect(boardDestination(renamed, done!, thread, 3)).toEqual({ ok: false, reason: "stale" });
  expect(boardDestination(renamed, dev!, thread, 2)).toEqual({ ok: false, reason: "stale" });
  expect(boardDestination(source(environmentId, "Dev", "Done", "Done"), done!, thread, 3)).toEqual({
    ok: false,
    reason: "ambiguous",
  });
});
it("limits counts and cards to visible source, project and status while retaining empty lanes", () => {
  const thread = card(b, null);
  const projection = projectAggregateBoard(
    [aSource, bSource],
    [
      card(c, null),
      thread,
      { ...thread, id: ThreadId.make("archived"), archivedAt: "2026-12-01" },
      card(environmentId, null),
    ],
    layout,
    "Other",
  );
  expect(projection.threads.map((t) => t.environmentId)).toEqual([b, b, environmentId]);
  const display = (statuses: readonly ("ready" | "working")[]) =>
    boardColumns(
      projection.board,
      projection.threads,
      "Column",
      { environment: "", project: "match", statuses },
      new Map([
        ["b:p", "match"],
        ["c:p", "match"],
      ]),
      "2026-12-29T00:00:00Z",
      {},
    );
  expect(display(["ready"]).columns.map((column) => column.cards.length)).toEqual([0, 0, 0, 1]);
  expect(display(["ready"]).counts.get("ready")).toBe(1);
  expect(display(["working"]).columns.flatMap((column) => column.cards)).toEqual([]);
});
