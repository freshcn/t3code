import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import type { BoardColumn, BoardConfigV1 } from "@t3tools/contracts/threadBoard";
import * as Hash from "effect/Hash";

import * as Schema from "effect/Schema";
import { scopeThreadRef, scopedThreadKey } from "./environment/index.ts";
import type { EnvironmentThreadShell } from "./state/models.ts";
import { effectiveSnoozed, threadWokeAt } from "./state/threadSettled.ts";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
  type ThreadListStatus,
} from "./state/threadStatus.ts";

const ColumnRule = Schema.Struct({
  workflow: Schema.optionalKey(Schema.String),
  prompt: Schema.String,
  condition: Schema.String,
  pass: Schema.Number,
  fail: Schema.Number,
});
export type ColumnRule = typeof ColumnRule.Type;
export const emptyRule: ColumnRule = { prompt: "", condition: "", pass: -1, fail: -1 };

export const ThreadBoard = Schema.Struct({
  rules: Schema.optional(Schema.Record(Schema.String, ColumnRule)),

  collapsed: Schema.optional(Schema.Array(Schema.Number)),
  vertical: Schema.optional(Schema.Boolean),
  order: Schema.optional(Schema.Array(Schema.Number)),
  names: Schema.NonEmptyArray(Schema.String),
  draftColumns: Schema.optional(Schema.Record(Schema.String, Schema.Number)),
  positions: Schema.Record(Schema.String, Schema.Number),
});
export type ThreadBoard = typeof ThreadBoard.Type;
export const initialBoard: ThreadBoard = { names: ["", "", ""], positions: {} };
export const boardStatuses = [
  "working",
  "preparing",
  "goal",
  "waiting",
  "approval",
  "input",
  "action",
  "request",
  "failed",
  "limited",
  "connecting",
  "reconnecting",
  "offline",
  "ready",
  "done",
  "woke",
  "snoozed",
  "settled",
] as const satisfies readonly (
  | ThreadListStatus
  | "goal"
  | "done"
  | "woke"
  | "snoozed"
  | "settled"
)[];
export type BoardStatus = (typeof boardStatuses)[number];
export const defaultBoardStatuses = boardStatuses.filter((status) => status !== "settled");
export const BoardFilters = Schema.Struct({
  environment: Schema.String,
  project: Schema.String,
  statuses: Schema.optional(Schema.Array(Schema.Literals(boardStatuses))),
});
export const allBoardThreads: typeof BoardFilters.Type = { environment: "", project: "" };

function boardStatus(
  thread: EnvironmentThreadShell,
  lastVisitedAt: string | undefined,
  now: string,
): BoardStatus {
  if (thread.settledOverride === "settled") return "settled";
  if (effectiveSnoozed(thread, { now })) return "snoozed";
  const row = { ...thread, lastVisitedAt };
  const status = resolveThreadListRowStatus(row);
  if (status === "working" && thread.goal?.status === "active") return "goal";
  if (status !== "ready") return status;
  const woke = threadWokeAt(thread, { now });
  if (woke && (!lastVisitedAt || Date.parse(woke) > Date.parse(lastVisitedAt))) return "woke";
  return hasUnseenCompletion(row) ? "done" : "ready";
}

function columnOrder(board: ThreadBoard) {
  const indices = board.names.map((_, index) => index);
  return [...new Set([...(board.order ?? []), ...indices])].filter(
    (index) => board.names[index] !== undefined,
  );
}

export function boardColumns(
  board: ThreadBoard,
  threads: readonly EnvironmentThreadShell[],
  label: string,
  filters: typeof BoardFilters.Type,
  projectGroupByKey: ReadonlyMap<string, string>,
  now: string,
  visited: Readonly<Record<string, string>>,
) {
  const selected = new Set<BoardStatus>(filters.statuses ?? defaultBoardStatuses);
  const counts = new Map<BoardStatus, number>();
  const settled: EnvironmentThreadShell[] = [];
  const columns = board.names.map((name, index) => ({
    name: name || `${label} ${index + 1}`,
    index,
    cards: [] as {
      key: string;
      thread: EnvironmentThreadShell;
      running: boolean;
      status: BoardStatus;
    }[],
  }));
  for (const thread of threads) {
    if (thread.archivedAt !== null) continue;
    if (filters.environment && filters.environment !== thread.environmentId) continue;
    if (
      filters.project &&
      projectGroupByKey.get(`${thread.environmentId}:${thread.projectId}`) !== filters.project
    )
      continue;
    const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    const status = boardStatus(
      thread,
      thread.lastVisitedAt === undefined ? visited[key] : (thread.lastVisitedAt ?? undefined),
      now,
    );
    if (status === "settled") settled.push(thread);
    counts.set(status, (counts.get(status) ?? 0) + 1);
    if (!selected.has(status)) continue;
    const running = status === "working" || status === "preparing" || status === "goal";
    const column = columns[board.positions[key] ?? 0] ?? columns[0]!;
    column.cards.push({ key, thread, running, status });
  }
  for (const column of columns) column.cards.sort((a, b) => Number(b.running) - Number(a.running));
  return { columns: columnOrder(board).map((index) => columns[index]!), counts, settled };
}

export function legacyBoardId(board: ThreadBoard, index: number) {
  return `legacy_${index}_${Hash.string(board.names[index]!.trim()).toString(36)}`;
}

export function legacyBoardColumns(
  board: ThreadBoard,
  fallback: (index: number) => string,
): readonly BoardColumn[] {
  return columnOrder(board).map((index) => {
    const group = {
      id: legacyBoardId(board, index),
      name: board.names[index]!.trim() || fallback(index),
    };
    const rule = board.rules?.[index];
    if (!rule) return { group };
    const target = (to: number) =>
      to !== index && board.names[to] !== undefined ? legacyBoardId(board, to) : null;
    return { group, rule: { ...rule, pass: target(rule.pass), fail: target(rule.fail) } };
  });
}

export function boardMigration(
  board: ThreadBoard,
  config: BoardConfigV1,
  key: string,
  current: ThreadGroup | null | undefined,
) {
  const index = board.positions[key];
  if (index === undefined) return { status: "none", group: null } as const;
  if (current === undefined || board.names[index] === undefined)
    return { status: "pending", group: null } as const;
  const id = legacyBoardId(board, index);
  const group = config.columns.find((column) => column.group.id === id)?.group;
  if (!group) return { status: "pending", group: null } as const;
  return {
    status: current === null ? "move" : current.id === id ? "matched" : "conflict",
    group,
  } as const;
}

export function projectThreadBoard(
  config: BoardConfigV1,
  threads: readonly Pick<EnvironmentThreadShell, "environmentId" | "id" | "group">[],
  environmentId: EnvironmentId,
  inboxLabel: string,
): ThreadBoard {
  const ids = new Map(config.columns.map(({ group }, index) => [group.id, index]));
  const target = (id: string | null) => (id === null ? -1 : (ids.get(id) ?? -1));
  const positions: Record<string, number> = {};
  for (const thread of threads) {
    if (thread.environmentId !== environmentId) continue;
    positions[scopedThreadKey(scopeThreadRef(environmentId, thread.id))] =
      ids.get(thread.group?.id ?? "") ?? config.columns.length;
  }
  const rules: Record<string, ColumnRule> = {};
  config.columns.forEach(({ rule }, index) => {
    if (rule) rules[index] = { ...rule, pass: target(rule.pass), fail: target(rule.fail) };
  });
  return {
    names: [
      config.columns[0]!.group.name,
      ...config.columns.slice(1).map(({ group }) => group.name),
      inboxLabel,
    ],
    rules,
    positions,
    order: Array.from({ length: config.columns.length + 1 }, (_, index) => index),
  };
}
export {
  boardDestination,
  type BoardDestination,
  BoardScope,
  BoardLayout,
  type BoardLane,
  type BoardProjection,
  type BoardSource,
  projectAggregateBoard,
  resolveBoardScope,
} from "./aggregateBoard.ts";
