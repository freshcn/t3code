import * as Schema from "effect/Schema";
import { scopeThreadRef, scopedThreadKey } from "./environment/index.ts";
import type { EnvironmentThreadShell } from "./state/models.ts";
import { effectiveSnoozed, threadWokeAt } from "./state/threadSettled.ts";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
  type ThreadListStatus,
} from "./state/threadStatus.ts";

export const ThreadBoard = Schema.Struct({
  names: Schema.NonEmptyArray(Schema.String),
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

export function boardStatus(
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
  return { columns, counts, settled };
}
export function moveCard(board: ThreadBoard, key: string, index: number): ThreadBoard {
  const positions = { ...board.positions };
  if (index === 0) delete positions[key];
  else positions[key] = index;
  return { ...board, positions };
}
export function editColumn(board: ThreadBoard, index: number, name: string | null): ThreadBoard {
  const names = [...board.names];
  if (name !== null) {
    names[index] = name.trim();
    return { ...board, names: [names[0]!, ...names.slice(1)] };
  }
  if (names.length === 1) return board;
  names.splice(index, 1);
  const positions: Record<string, number> = {};
  for (const [key, i] of Object.entries(board.positions)) {
    const next = i === index ? 0 : i > index ? i - 1 : i;
    if (next) positions[key] = next;
  }
  return { names: [names[0]!, ...names.slice(1)], positions };
}
