import {
  boardDestination,
  type BoardSource,
  type BoardLane,
} from "@t3tools/client-runtime/thread-board";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { useState } from "react";
import { useGT } from "gt-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogPopup,
  DialogPanel,
} from "./ui/dialog";
import { EllipsisIcon, WorkflowIcon } from "lucide-react";
import { Menu, MenuTrigger, MenuPopup, MenuItem } from "./ui/menu";
import { Button } from "./ui/button";
import type { useSourceBoardMove } from "./BoardGroups";

export type BoardGesture = {
  source: BoardSource;
  thread: EnvironmentThreadShell;
  lanes: readonly BoardLane[];
};
export function boardTarget(lane: BoardLane) {
  return lane.key === JSON.stringify(["other"]) ? { kind: "leave" as const } : lane;
}
export function inspectDestination(
  gesture: BoardGesture,
  current: BoardSource | undefined,
  lane: BoardLane,
  gt: ReturnType<typeof useGT>,
) {
  const { source, thread } = gesture;
  const previous = gesture.lanes.find((l) => l.key === lane.key);
  if (
    !previous ||
    !current ||
    current.generation !== source.generation ||
    current.config.revision !== source.config.revision
  )
    return { reason: gt`Board change failed. Check the latest version and try again.` };
  if ("kind" in boardTarget(lane)) return { reason: thread.group ? null : gt`Already ungrouped` };
  const result = boardDestination(current, lane, thread, source.config.revision);
  const summary = ruleSummary(current, lane, gt);
  const reason = result.ok
    ? null
    : result.reason === "same"
      ? gt`Current column`
      : result.reason === "ambiguous"
        ? gt`Duplicate column. Select only this environment.`
        : result.reason === "missing"
          ? gt`Column missing on this server`
          : gt`Board unavailable. Check the server version and reconnect.`;
  return { reason, summary };
}

export function BoardMoveMenu({
  source,
  thread,
  lanes,
  label,
  move,
}: {
  source: BoardSource;
  thread: EnvironmentThreadShell;
  lanes: readonly BoardLane[];
  label: string;
  move: ReturnType<typeof useSourceBoardMove>;
}) {
  const gt = useGT();
  const [gesture, setGesture] = useState<BoardGesture | null>(null);
  return (
    <Menu onOpenChange={(open) => setGesture(open ? { source, thread, lanes } : null)}>
      <MenuTrigger
        render={<Button size="icon-xs" variant="ghost-muted" aria-label={gt`Move thread`} />}
      >
        <EllipsisIcon />
      </MenuTrigger>
      <MenuPopup align="end">
        <div className="max-w-72 truncate px-2 py-1 text-xs font-medium" dir="auto">
          {label}
        </div>
        {gesture &&
          lanes.map((lane) => {
            const { reason, summary } = inspectDestination(gesture, source, lane, gt);
            return (
              <MenuItem
                key={lane.key}
                disabled={!!reason}
                onClick={() => void move(gesture.source, gesture.thread, boardTarget(lane))}
              >
                <span className="grid max-w-72 gap-1 whitespace-pre-wrap wrap-anywhere">
                  <bdi>{"kind" in boardTarget(lane) ? gt`Remove from group` : lane.name}</bdi>
                  {summary && <bdi className="text-xs text-muted-foreground">{summary}</bdi>}
                  {reason && <span className="text-xs">{reason}</span>}
                </span>
              </MenuItem>
            );
          })}
      </MenuPopup>
    </Menu>
  );
}

function ruleSummary(current: BoardSource, lane: BoardLane, gt: ReturnType<typeof useGT>) {
  const rule = current.config.columns.find(
    (c) => c.group.id === lane.members.get(current.environmentId)?.id,
  )?.rule;
  const destination = (id: string | null) =>
    current.config.columns.find((c) => c.group.id === id)?.group.name ?? gt`Stay in this column`;
  return rule
    ? [
        rule.workflow,
        rule.prompt,
        rule.condition,
        rule.condition || rule.workflow
          ? gt`On success` +
            " → " +
            destination(rule.pass) +
            " · " +
            gt`On failure` +
            " → " +
            destination(rule.fail)
          : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : null;
}
export function BoardColumnRules({
  lane,
  sources,
  labels,
  only,
}: {
  lane: BoardLane;
  sources: readonly BoardSource[];
  labels: ReadonlyMap<EnvironmentId, string>;
  only: (id: EnvironmentId) => void;
}) {
  const gt = useGT();
  const rules = sources.flatMap((source) => {
    const summary = ruleSummary(source, lane, gt);
    return summary ? [{ id: source.environmentId, summary }] : [];
  });
  if (!rules.length) return null;
  return (
    <Dialog>
      <DialogTrigger
        render={
          <Button
            variant="ghost-muted"
            size="icon-xs"
            aria-label={gt`Column workflow` + " · " + lane.name}
          />
        }
      >
        <WorkflowIcon />
      </DialogTrigger>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            {gt`Column workflow`} · <bdi>{lane.name}</bdi>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          {rules.map(({ id, summary }) => (
            <section key={id} className="space-y-2 border-b py-3 text-sm last:border-0">
              <div className="flex items-center justify-between gap-2">
                <strong dir="auto" className="truncate">
                  {labels.get(id)}
                </strong>
                <Button
                  variant="outline"
                  size="compact"
                  onClick={() => only(id)}
                >{gt`Only this environment`}</Button>
              </div>
              <p dir="auto" className="whitespace-pre-wrap wrap-anywhere text-muted-foreground">
                {summary}
              </p>
            </section>
          ))}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
