import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import type { BoardConfigV1 } from "@t3tools/contracts/threadBoard";
import * as Schema from "effect/Schema";
import { scopeThreadRef, scopedThreadKey } from "./environment/index.ts";
import type { EnvironmentThreadShell } from "./state/models.ts";
import type { ThreadBoard } from "./threadBoard.ts";

export const BoardScope = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("all") }),
  Schema.Struct({ kind: Schema.Literal("picked"), ids: Schema.Array(EnvironmentId) }),
]);
export type BoardScope = typeof BoardScope.Type;
export const BoardLayout = Schema.Struct({
  order: Schema.Array(Schema.String),
  collapsed: Schema.Array(Schema.String),
  vertical: Schema.Boolean,
});
export type BoardLayout = typeof BoardLayout.Type;
export type BoardSource = {
  readonly environmentId: EnvironmentId;
  readonly config: BoardConfigV1;
  readonly generation: number;
};
export type BoardLane = {
  readonly key: string;
  readonly name: string;
  readonly members: ReadonlyMap<EnvironmentId, ThreadGroup>;
  readonly ambiguous: boolean;
};
export type BoardProjection = {
  readonly lanes: readonly BoardLane[];
  readonly board: ThreadBoard;
  readonly threads: readonly EnvironmentThreadShell[];
};

export function resolveBoardScope(
  scope: BoardScope | null,
  visible: readonly EnvironmentId[],
  legacy: string,
): readonly EnvironmentId[] {
  const ids = [...new Set(visible)];
  if (!scope) return legacy ? ids.filter((id) => id === legacy) : ids.slice(0, 1);
  if (scope.kind === "all") return ids;
  const picked = new Set(scope.ids);
  return ids.filter((id) => picked.has(id));
}

function insertBeforeSuccessors(order: readonly string[], incoming: readonly string[]) {
  const known = new Set(order);
  const before = new Map<string, string[]>();
  let pending: string[] = [];
  for (const key of incoming) {
    if (!known.has(key)) pending.push(key);
    else if (pending.length) {
      before.set(key, pending);
      pending = [];
    }
  }
  return order.flatMap((key) => [...(before.get(key) ?? []), key]).concat(pending);
}

export function projectAggregateBoard(
  sources: readonly BoardSource[],
  threads: readonly EnvironmentThreadShell[],
  layout: BoardLayout,
  otherLabel: string,
): BoardProjection {
  const byKey = new Map<
    string,
    { key: string; name: string; members: Map<EnvironmentId, ThreadGroup>; ambiguous: boolean }
  >();
  const indices = new Map<EnvironmentId, Map<string, number>>();
  let order: string[] = [];
  for (const { environmentId, config } of sources) {
    indices.set(environmentId, new Map());
    const counts = new Map<string, number>();
    for (const { group } of config.columns)
      counts.set(group.name, (counts.get(group.name) ?? 0) + 1);
    const keys = config.columns.map(({ group }) => {
      const name = group.name;
      const ambiguous = counts.get(name)! > 1;
      const key = JSON.stringify(ambiguous ? ["group", environmentId, group.id] : ["name", name]);
      const lane = byKey.get(key) ?? {
        name,
        key,
        ambiguous,
        members: new Map<EnvironmentId, ThreadGroup>(),
      };
      lane.members.set(environmentId, group);
      byKey.set(key, lane);
      return key;
    });
    order = insertBeforeSuccessors(order, keys);
  }
  const saved = [...new Set(layout.order.filter((key) => byKey.has(key)))];
  order = insertBeforeSuccessors(saved, order);
  const collapsed = new Set(layout.collapsed);
  const lanes = order.map((key) => byKey.get(key)!);
  const other = lanes.length;
  lanes.push({
    key: JSON.stringify(["other"]),
    name: otherLabel,
    ambiguous: false,
    members: new Map(),
  });
  lanes.forEach((lane, index) => {
    for (const [id, group] of lane.members) indices.get(id)!.set(group.id, index);
  });
  const positions: Record<string, number> = {};
  const included: EnvironmentThreadShell[] = [];
  for (const thread of threads) {
    const groups = indices.get(thread.environmentId);
    if (!groups) continue;
    const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    if (Object.hasOwn(positions, key)) continue;
    positions[key] = groups.get(thread.group?.id ?? "") ?? other;
    included.push(thread);
  }
  return {
    lanes,
    threads: included,
    board: {
      positions,
      collapsed: lanes.flatMap((lane, index) => (collapsed.has(lane.key) ? [index] : [])),
      names: [lanes[0]!.name, ...lanes.slice(1).map((lane) => lane.name)],
      vertical: layout.vertical,
    },
  };
}

export type BoardDestination =
  | { readonly ok: true; readonly group: ThreadGroup | null }
  | {
      readonly ok: false;
      readonly reason: "missing" | "same" | "ambiguous" | "stale" | "unavailable";
    };
export function boardDestination(
  source: BoardSource | undefined,
  lane: BoardLane,
  thread: EnvironmentThreadShell,
  revision: number,
): BoardDestination {
  if (!source || source.environmentId !== thread.environmentId)
    return { ok: false, reason: "unavailable" };
  if (source.config.revision !== revision) return { ok: false, reason: "stale" };
  if (lane.key === JSON.stringify(["other"])) return { ok: false, reason: "missing" };
  if (lane.ambiguous) return { ok: false, reason: "ambiguous" };
  const member = lane.members.get(source.environmentId);
  const matches = source.config.columns.filter(({ group }) => group.name === lane.name);
  if (matches.length > 1) return { ok: false, reason: "ambiguous" };
  if (!member) return { ok: false, reason: "missing" };
  const group = matches[0]?.group;
  if (!group || group.id !== member.id || group.name !== member.name)
    return { ok: false, reason: "stale" };
  return group.id === thread.group?.id ? { ok: false, reason: "same" } : { ok: true, group };
}
