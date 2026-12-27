import * as Schema from "effect/Schema";
import { scopeThreadRef, scopedThreadKey } from "./environment/index.ts";
import type { EnvironmentThreadShell } from "./state/models.ts";
import { isThreadWorking } from "./state/threadInbox.ts";

export const ThreadBoard = Schema.Struct({
  names: Schema.NonEmptyArray(Schema.String),
  positions: Schema.Record(Schema.String, Schema.Number),
});
export type ThreadBoard = typeof ThreadBoard.Type;
export const initialBoard: ThreadBoard = { names: ["", "", ""], positions: {} };
export function boardColumns(
  board: ThreadBoard,
  threads: readonly EnvironmentThreadShell[],
  label: string,
) {
  const columns = board.names.map((name, index) => ({
    name: name || `${label} ${index + 1}`,
    index,
    cards: [] as { key: string; thread: EnvironmentThreadShell; running: boolean }[],
  }));
  for (const thread of threads) {
    if (thread.archivedAt !== null) continue;
    const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    const column = columns[board.positions[key] ?? 0] ?? columns[0]!;
    column.cards.push({ key, thread, running: isThreadWorking(thread) });
  }
  for (const column of columns) column.cards.sort((a, b) => Number(b.running) - Number(a.running));
  return columns;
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
