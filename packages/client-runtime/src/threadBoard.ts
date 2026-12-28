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
  prompt: Schema.String,
  condition: Schema.String,
  pass: Schema.Number,
  fail: Schema.Number,
});
export type ColumnRule = typeof ColumnRule.Type;
export const emptyRule: ColumnRule = { prompt: "", condition: "", pass: -1, fail: -1 };

const BoardJob = Schema.Struct({
  entryId: Schema.optional(Schema.Number),
  path: Schema.Array(Schema.Number),
  stage: Schema.Literals(["prompt", "judge"]),
  messageId: Schema.optional(Schema.String),
  previousRun: Schema.optional(Schema.String),
});
export type BoardJob = typeof BoardJob.Type;

export const ThreadBoard = Schema.Struct({
  entrySequence: Schema.optional(Schema.Number),
  checks: Schema.optional(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        runId: Schema.String,
        verdict: Schema.Literals(["PASS", "FAIL", "PENDING"]),
        reason: Schema.String,
      }),
    ),
  ),
  rules: Schema.optional(Schema.Record(Schema.String, ColumnRule)),
  jobs: Schema.optional(Schema.Record(Schema.String, BoardJob)),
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

export function reorderColumn(board: ThreadBoard, source: number, target: number): ThreadBoard {
  const order = columnOrder(board);
  const from = order.indexOf(source);
  const to = order.indexOf(target);
  if (from < 0 || to < 0 || from === to) return board;
  order.splice(from, 1);
  order.splice(to, 0, source);
  return { ...board, order };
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
export function setBoardJob(board: ThreadBoard, key: string, job?: BoardJob): ThreadBoard {
  const jobs = { ...board.jobs };
  if (job) jobs[key] = job;
  else delete jobs[key];
  return { ...board, jobs };
}

export function setColumnRule(board: ThreadBoard, index: number, rule: ColumnRule): ThreadBoard {
  const rules = { ...board.rules };
  if (rule.prompt || rule.condition) rules[index] = rule;
  else delete rules[index];
  const jobs = Object.fromEntries(
    Object.entries(board.jobs ?? {}).filter(([key]) => (board.positions[key] ?? 0) !== index),
  );
  const checks = Object.fromEntries(
    Object.entries(board.checks ?? {}).filter(([key]) => (board.positions[key] ?? 0) !== index),
  );
  return { ...board, rules, jobs, checks };
}

export function boardEntryPrompt(rule: ColumnRule, label: string, guidance: string) {
  return rule.condition
    ? `${rule.prompt}\n\n${label}\n${rule.condition}\n\n${guidance}`
    : rule.prompt;
}

export function boardBlocked(thread: EnvironmentThreadShell) {
  return Boolean(
    thread.archivedAt ||
    thread.hasPendingApprovals ||
    thread.hasPendingUserInput ||
    thread.remoteWorking ||
    thread.pendingBackgroundTasks.length ||
    thread.runningSubagentCount ||
    thread.hasActionableProposedPlan ||
    thread.goal?.status === "active",
  );
}

export function moveCard(
  board: ThreadBoard,
  key: string,
  index: number,
  path: readonly number[] = [],
): ThreadBoard {
  if ((board.positions[key] ?? 0) === index) return board;
  return enterColumn(board, key, index, path);
}

export function placeBoardDraft(board: ThreadBoard, draftId: string, key: string): ThreadBoard {
  const index = board.draftColumns?.[draftId];
  if (index === undefined) return board;
  const draftColumns = { ...board.draftColumns };
  delete draftColumns[draftId];
  return enterColumn({ ...board, draftColumns }, key, index, []);
}

function enterColumn(
  board: ThreadBoard,
  key: string,
  index: number,
  path: readonly number[],
): ThreadBoard {
  if (board.names[index] === undefined) return board;
  const positions = { ...board.positions };
  if (index === 0) delete positions[key];
  else positions[key] = index;
  const checks = { ...board.checks };
  delete checks[key];
  const rule = board.rules?.[index];
  return setBoardJob(
    { ...board, positions, checks, entrySequence: (board.entrySequence ?? 0) + 1 },
    key,
    rule && !path.includes(index)
      ? {
          entryId: (board.entrySequence ?? 0) + 1,
          path: [...path, index],
          stage: rule.prompt ? "prompt" : "judge",
        }
      : undefined,
  );
}

export function finishBoardStep(
  board: ThreadBoard,
  key: string,
  check: NonNullable<ThreadBoard["checks"]>[string],
): ThreadBoard {
  const job = board.jobs?.[key];
  const rule = board.rules?.[board.positions[key] ?? 0];
  if (!job || !rule) return board;
  const target = check.verdict === "PASS" ? rule.pass : check.verdict === "FAIL" ? rule.fail : -1;
  const next =
    target < 0 || job.path.includes(target)
      ? setBoardJob(board, key, { ...job, stage: "judge", previousRun: check.runId })
      : moveCard(board, key, target, job.path);
  return { ...next, checks: { ...next.checks, [key]: check } };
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
  const remap = (i: number) => (i === index ? -1 : i > index ? i - 1 : i);
  const rules: Record<string, ColumnRule> = {};
  for (const [id, rule] of Object.entries(board.rules ?? {})) {
    if (+id !== index)
      rules[remap(+id)] = { ...rule, pass: remap(rule.pass), fail: remap(rule.fail) };
  }
  const jobs: Record<string, BoardJob> = {};
  for (const [key, job] of Object.entries(board.jobs ?? {})) {
    if ((board.positions[key] ?? 0) !== index) jobs[key] = { ...job, path: job.path.map(remap) };
  }
  const order = columnOrder(board)
    .filter((id) => id !== index)
    .map(remap);
  const draftColumns = Object.fromEntries(
    Object.entries(board.draftColumns ?? {})
      .filter(([, i]) => i !== index)
      .map(([id, i]) => [id, remap(i)]),
  );
  return {
    ...board,
    names: [names[0]!, ...names.slice(1)],
    checks: Object.fromEntries(
      Object.entries(board.checks ?? {}).filter(([key]) => (board.positions[key] ?? 0) !== index),
    ),
    positions,
    rules,
    jobs,
    order,
    collapsed: board.collapsed?.filter((id) => id !== index).map(remap),
    draftColumns,
  };
}
