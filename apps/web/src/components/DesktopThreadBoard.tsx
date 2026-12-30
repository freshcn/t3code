import { SidebarChromeFooter } from "./sidebar/SidebarChrome";
import { isElectron } from "../env";
import { resolveAdjacentThreadId } from "./Sidebar.logic";
import { SidebarDraftBlock } from "./sidebar/SidebarDraftBlock";
import { useComposerDraftStore } from "../composerDraftStore";
import { useState, useRef, type DragEvent, type ComponentProps } from "react";
import { T, useGT } from "gt-react";
import {
  ArrowUpIcon,
  ArrowDownIcon,
  PinIcon,
  PinOffIcon,
  Columns2Icon,
  Rows2Icon,
  GripVerticalIcon,
  WorkflowIcon,
  SearchIcon,
  XIcon,
  ListFilterIcon,
  ChevronDownIcon,
  FolderIcon,
  ServerIcon,
  EllipsisIcon,
  PencilIcon,
  PanelLeftIcon,
  PlusIcon,
  SquarePenIcon,
  Trash2Icon,
} from "lucide-react";
import {
  BoardScope,
  BoardLayout,
  type BoardSource,
  projectAggregateBoard,
  resolveBoardScope,
  emptyRule,
  projectThreadBoard,
  type ColumnRule,
  boardStatuses,
  defaultBoardStatuses,
  type BoardStatus,
  BoardFilters,
  allBoardThreads,
  ThreadBoard,
  boardColumns,
  initialBoard,
  boardMigration,
  legacyBoardColumns,
  legacyBoardId,
} from "@t3tools/client-runtime/thread-board";
import { contextMenuSourceOf } from "../contextMenuSource";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { openCommandPalette } from "../commandPaletteBus";
import { useLocalStorage, writeLocalStorageValue } from "../hooks/useLocalStorage";
import { textDirection } from "../textDirection";
import {
  BoardAccess,
  BoardSourceNotice,
  BoardLaunchFailures,
  type SharedBoard,
} from "./BoardAccess";
import { useAtomCommand } from "../state/use-atom-command";
import { boardWorkflowName } from "@t3tools/contracts/threadBoard";
import { useEnvironmentQuery } from "../state/query";
import { useWorkflowEnvironmentIds } from "./workflows/useWorkflowEnvironmentIds";
import { serverEnvironment } from "../state/server";
import { randomUUID } from "../lib/utils";
import * as Schema from "effect/Schema";
import * as Hash from "effect/Hash";
import type { BoardMembers } from "@t3tools/contracts/threadBoard";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  boardKey,
  readDraftTargets,
  useSourceBoardMove,
  useBoardMove,
  useDraftTargets,
} from "./BoardGroups";
import { Textarea } from "./ui/textarea";
import {
  Dialog,
  DialogPopup,
  DialogTitle,
  DialogHeader,
  DialogDescription,
  DialogPanel,
  DialogFooter,
} from "./ui/dialog";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { NewThreadHandler } from "../hooks/useHandleNewThread";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { InputGroup, InputGroupInput, InputGroupAddon } from "./ui/input-group";
import { useThreadSearch } from "../state/queries";
import {
  filterSearchableThreads,
  groupProjectIdsByEnvironment,
  threadSearchMatchKey,
} from "@t3tools/client-runtime/state/thread-search";
import { normalizeThreadSearchQuery } from "@t3tools/shared/String";
import { findForMessageMatch, openThreadFindOnQuery } from "./chat/threadFindStore";
import { ThreadSearchMatchExcerpt } from "./ThreadSearchMatch";
import {
  MenuCheckboxItem,
  MenuSeparator,
  Menu,
  MenuTrigger,
  MenuPopup,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
} from "./ui/menu";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { useEnvironmentCatalogReady } from "../state/environments";
import { useUiStateStore } from "../uiStateStore";
import type { useSidebarLookups } from "./Sidebar";
import { useSnoozeWakeClock } from "./Sidebar.logic";
import {
  searchThreadList,
  resolveOlderSettledScopes,
  THREAD_LIST_SETTLED_PAGE_COUNT,
} from "@t3tools/client-runtime/state/thread-list";
import { useOlderSettledShelf, useOlderSettledShelfGrowth } from "../state/olderSettledShelf";
import { resolveThreadStatusPresentation, SidebarThreadRow } from "./sidebar/SidebarThreadRow";

import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ReactNode } from "react";
import { useAllEnvironmentProjectSnapshotsReady } from "../state/entities";
import { boardSourcesAtom } from "../state/boardSources";
import { environmentIdsKey } from "../state/environmentAtomList";
import { BoardEnvironmentPicker } from "./BoardEnvironmentPicker";
import {
  BoardColumnRules,
  BoardMoveMenu,
  boardTarget,
  inspectDestination,
  type BoardGesture,
} from "./BoardColumns";
import { toastManager } from "./ui/toast";

function BoardFilter({
  value,
  options,
  all,
  onChange,
}: {
  value: string;
  options: readonly { id: string; label: string }[];
  all: string;
  onChange: (id: string) => void;
}) {
  const label = options.find((o) => o.id === value)?.label ?? (value || all);
  return (
    <Menu>
      <MenuTrigger render={<Button variant={value ? "secondary" : "outline"} size="compact" />}>
        <FolderIcon />
        <span dir="auto" className="max-w-44 truncate">
          {label}
        </span>
        <ChevronDownIcon />
      </MenuTrigger>
      <MenuPopup align="start">
        <MenuRadioGroup
          value={value}
          onValueChange={(next) => {
            if (typeof next === "string") onChange(next);
          }}
        >
          <MenuRadioItem closeOnClick value="">
            {all}
          </MenuRadioItem>
          {options.map((o) => (
            <MenuRadioItem closeOnClick key={o.id} value={o.id}>
              <span className="truncate" dir="auto">
                {o.label}
              </span>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

function statusPresentation(id: BoardStatus, gt: ReturnType<typeof useGT>) {
  const status =
    id === "goal"
      ? "working"
      : id === "done" || id === "woke" || id === "snoozed" || id === "settled"
        ? "ready"
        : id;
  const topStatus = resolveThreadStatusPresentation(gt, {
    status,
    goal: id === "goal",
    unread: id === "done",
    woke: id === "woke",
  });
  const label =
    topStatus?.label ??
    (id === "settled"
      ? gt({ context: "sidebar section" })`Settled`
      : id === "snoozed"
        ? gt({ context: "sidebar section" })`Snoozed`
        : id === "connecting"
          ? gt`Connecting`
          : id === "reconnecting"
            ? gt`Reconnecting`
            : id === "offline"
              ? gt`Offline`
              : gt`Idle`);
  return { status, topStatus, label };
}

export type BoardControls = {
  switcher: { pinned: boolean; setPinned: (value: boolean) => void } | null;
  scrollPositions: Map<string, { left: number; top: number }>;
  onExit: () => void;
  query: string;
  onQueryChange: (value: string) => void;
};

const workflowContract = "{ threadId } → { verdict: 'PASS' | 'FAIL' | 'PENDING', reason }";
const migrationKeys = Schema.Array(Schema.String);
const viewPreferences = Schema.Struct({
  vertical: Schema.optional(Schema.Boolean),
  collapsed: Schema.optional(migrationKeys),
});
type BoardProps = BoardControls & {
  activeKey: string | null;
  rowsRef: { current: readonly string[] };
  onJump: (key: string) => void;
  handleNewThread: NewThreadHandler;
  draftProps: ComponentProps<typeof SidebarDraftBlock>;
  lookups: ReturnType<typeof useSidebarLookups>;
  visible: readonly EnvironmentThreadShell[];
  getRowProps: (thread: EnvironmentThreadShell) => ComponentProps<typeof SidebarThreadRow>;
};
const scopeSchema = Schema.NullOr(BoardScope);
export function DesktopThreadBoard(props: BoardProps) {
  const gt = useGT();
  const [filters, setFilters] = useLocalStorage(
    "t3:desktop:board-filters:v1",
    allBoardThreads,
    BoardFilters,
  );
  const excluded = useUiStateStore((s) => s.sidebarExcludedEnvironmentIds);
  const ready = useEnvironmentCatalogReady();
  const projectsReady = useAllEnvironmentProjectSnapshotsReady();
  const entries = props.lookups.environments.filter((e) => !excluded.includes(e.environmentId));
  const byName = Map.groupBy(entries, (entry) => entry.label);
  const options = entries.map(({ environmentId: id, label }) => {
    const peers = byName.get(label)!;
    if (peers.length === 1) return { id, label };
    // Keep the distinguishing part visible even when a narrow card truncates the name.
    const ids = peers.map((peer) => peer.environmentId);
    const short = ids.every((other) => other === id || other.slice(0, 6) !== id.slice(0, 6))
      ? id.slice(0, 6)
      : "#" + (ids.toSorted().indexOf(id) + 1) + "-" + id.slice(-4);
    return { id, label: short + " · " + label };
  });
  const ids = options.map((o) => o.id);
  const storageKey = "t3:desktop:board-scope:v1";
  const [stored, saveScope] = useLocalStorage(storageKey, null, scopeSchema);
  const scope =
    stored ?? (hasScopeRecord(storageKey) ? { kind: "picked" as const, ids: [] } : null);
  const selected = resolveBoardScope(scope, ids, filters.environment);
  const aggregate =
    scope?.kind === "all" || (scope?.kind === "picked" && new Set(scope.ids).size > 1);
  const states = useAtomValue(
    boardSourcesAtom(environmentIdsKey(aggregate && ready ? selected : [])),
  );
  const sources = states.filter((s) => s.status === "ready");
  const labels = new Map(options.map((o) => [o.id, o.label]));
  function change(next: BoardScope) {
    const range = resolveBoardScope(next, ids, "");
    if (
      filters.project &&
      projectsReady &&
      (range.length !== selected.length || range.some((id) => !selected.includes(id))) &&
      props.lookups.projectGroups.some(
        (g) =>
          g.projectKey === filters.project &&
          !g.memberProjectRefs.some((r) => range.includes(r.environmentId)),
      )
    )
      setFilters({ ...filters, project: "" });
    saveScope(next);
  }
  const picker = (
    <BoardEnvironmentPicker
      options={options}
      selected={selected}
      all={scope?.kind === "all"}
      onApply={change}
    />
  );
  const notices = states.map((s) => (
    <BoardSourceNotice
      key={s.environmentId}
      source={s}
      label={labels.get(s.environmentId) ?? s.environmentId}
      only={() => change({ kind: "picked", ids: [s.environmentId] })}
    />
  ));
  const fallback = (
    <>
      <Button variant="outline" onClick={props.onExit}>{gt`Show sidebar`}</Button>
      {picker}
    </>
  );
  const id = selected[0];
  if (!ready || !id || (aggregate && !sources.length))
    return (
      <div className="flex min-w-0 flex-1 flex-col items-center justify-center gap-3 overflow-auto scrollbar-gutter-both p-3">
        {ready ? (
          <>
            {fallback}
            {!id && <p role="status">{gt`Choose environments`}</p>}
            {notices}
          </>
        ) : (
          gt`Loading`
        )}
      </div>
    );
  const controls = {
    ...props,
    picker,
    labels,
    only: (id: EnvironmentId) => change({ kind: "picked", ids: [id] }),
  };
  if (aggregate) return <BoardView {...controls} sources={sources} notices={notices} />;
  return (
    <BoardAccess key={id} environmentId={id} label={labels.get(id) ?? id} fallback={fallback}>
      {(shared) => <BoardSession {...controls} {...shared} />}
    </BoardAccess>
  );
}
function hasScopeRecord(key: string) {
  try {
    return window.localStorage.getItem(key) !== null;
  } catch {
    return true;
  }
}
type ViewProps = BoardProps & {
  only: (id: EnvironmentId) => void;
  picker: ReactNode;
  labels: ReadonlyMap<EnvironmentId, string>;
};
function BoardSession(props: ViewProps & SharedBoard) {
  const move = useBoardMove(props.environmentId);
  const drafts = useDraftTargets(props.environmentId);
  const [draftConfig, holdConfig] = useState<SharedBoard["config"] | null>(null);
  const config = draftConfig ?? props.config;
  return (
    <BoardView
      key={config.revision}
      {...props}
      single={{
        ...props,
        config,
        holdConfig,
        stale: config.revision !== props.config.revision,
        move,
        drafts,
      }}
      notices={
        <BoardLaunchFailures
          {...props}
          label={props.labels.get(props.environmentId) ?? props.environmentId}
        />
      }
    />
  );
}
const layoutKey = "t3:desktop:board-aggregate:v1";
const initialLayout: BoardLayout = { order: [], collapsed: [], vertical: false };
const encodeLayout = Schema.encodeSync(Schema.fromJsonString(BoardLayout));
function layoutStored(next: BoardLayout) {
  try {
    return window.localStorage.getItem(layoutKey) === encodeLayout(next);
  } catch {
    return false;
  }
}
function BoardView({
  single,
  only,
  sources,
  picker,
  notices,
  labels,
  onExit,
  activeKey,
  rowsRef,
  onJump,
  switcher,
  scrollPositions,
  query,
  onQueryChange,
  lookups,
  visible,
  getRowProps,
  handleNewThread,
  draftProps,
}: ViewProps & {
  notices: ReactNode;
  sources?: readonly BoardSource[];
  single?: SharedBoard & {
    move: ReturnType<typeof useBoardMove>;
    drafts: ReturnType<typeof useDraftTargets>;
    holdConfig: (config: SharedBoard["config"] | null) => void;
    stale: boolean;
  };
}) {
  const environment = single?.environmentId;
  const config = single?.config;
  const busy = single?.busy ?? false;
  const stale = single?.stale ?? false;
  const environmentIds = single
    ? [single.environmentId]
    : (sources?.map((s) => s.environmentId) ?? []);
  const byId = new Map(sources?.map((s) => [s.environmentId, s]));
  const apply = (change: Parameters<SharedBoard["apply"]>[0]) =>
    single?.apply(change) ?? Promise.resolve(false);
  const moveSource = useSourceBoardMove();
  const [layout] = useLocalStorage(layoutKey, initialLayout, BoardLayout);
  const inputRef = useRef<HTMLInputElement>(null);
  const searchQuery = normalizeThreadSearchQuery(query);
  const searching = searchQuery.length > 0;
  const scope = lookups.resolveProjectScope(
    useUiStateStore((store) => store.sidebarProjectScopeKeys),
  );
  const gt = useGT();
  const projection = sources
    ? projectAggregateBoard(sources, visible, layout, gt`Other threads`)
    : null;
  const scoped = projection?.threads ?? visible.filter((t) => t.environmentId === environment);
  const threads = searching ? filterSearchableThreads(scoped) : scoped;
  const { projects, projectGroups } = lookups;
  const [filters, setFilters] = useLocalStorage(
    "t3:desktop:board-filters:v1",
    allBoardThreads,
    BoardFilters,
  );
  const groups = (scope.scopedProjectKeys ? scope.projectGroups : projectGroups).filter((group) =>
    group.memberProjectRefs.some((ref) => environmentIds.includes(ref.environmentId)),
  );
  const projectOptions = projectGroups
    .filter((g) => groups.includes(g) || g.projectKey === filters.project)
    .map((group) => ({
      id: group.projectKey,
      label: group.displayName,
    }));
  const project = filters.project;
  const projectGroupByKey = new Map(
    groups.flatMap((group) =>
      group.memberProjectRefs.map(
        (ref) => [`${ref.environmentId}:${ref.projectId}`, group.projectKey] as const,
      ),
    ),
  );
  const [legacy] = useLocalStorage(boardKey, initialBoard, ThreadBoard);
  const oldColumns = legacyBoardColumns(legacy, (i) => gt`Column ${{ number: i + 1 }}`);
  const [resolved, resolve] = useLocalStorage(
    "t3:board:migration:" +
      environment +
      ":" +
      Hash.string(JSON.stringify([oldColumns, legacy.positions])),
    [] as readonly string[],
    migrationKeys,
  );
  const [review, setReview] = useState(false);
  const [localPreferences, saveLocal] = useLocalStorage(
    "t3:board:view:" + environment,
    {
      vertical: legacy.vertical,
      collapsed: legacy.collapsed
        ?.filter((index) => legacy.names[index] !== undefined)
        .map((index) => legacyBoardId(legacy, index)),
    },
    viewPreferences,
  );
  const preferences = projection ? layout : localPreferences;
  function saveLayout(next: BoardLayout) {
    writeLocalStorageValue(layoutKey, next, initialLayout, BoardLayout, { keepRejected: true });
    if (!layoutStored(next))
      toastManager.add({ type: "warning", title: gt`Layout changes only apply to this session.` });
  }
  const save = (update: (value: typeof localPreferences) => typeof localPreferences) => {
    if (!projection) {
      saveLocal(update);
      return;
    }
    const next = update(layout);
    saveLayout({ ...layout, vertical: !!next.vertical, collapsed: next.collapsed ?? [] });
  };
  const collapseKey = (index: number) =>
    projection?.lanes[index]?.key ?? config?.columns[index]?.group.id ?? "";
  const board = projection?.board ?? {
    ...projectThreadBoard(single!.config, threads, single!.environmentId, gt`Other threads`),
    vertical: preferences.vertical,
  };
  const inspect = useAtomCommand(serverEnvironment.boardInspect);
  const [remove, setRemove] = useState<{ index: number; members: BoardMembers } | null>(null);
  const groupId = (index: number) => single!.config.columns[index]!.group.id;
  const reorder = (source: number, target: number) => {
    if (source === target) return;
    if (projection) {
      const keys = projection.lanes.slice(0, -1).map((l) => l.key);
      if (!keys[source] || !keys[target]) return;
      const visibleKeys = new Set(keys);
      keys.splice(target, 0, ...keys.splice(source, 1));
      let slot = 0;
      const order = layout.order.map((key) => (visibleKeys.has(key) ? keys[slot++]! : key));
      saveLayout({ ...layout, order: [...order, ...keys.slice(slot)] });
      return;
    }
    if (!config?.columns[target]) return;
    const groupIds = config.columns.map((c) => c.group.id);
    groupIds.splice(target, 0, ...groupIds.splice(source, 1));
    void apply({ type: "reorder", groupIds });
  };
  const migration =
    !config || Object.keys(legacy.positions).length === 0
      ? []
      : visible.flatMap((thread) => {
          if (thread.environmentId !== environment) return [];
          const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
          if (resolved.includes(key)) return [];
          const item = boardMigration(legacy, config, key, thread.group ?? null);
          if (item.status === "none" || item.status === "matched") return [];
          return [{ key, thread, item }];
        });
  const differences =
    !!config &&
    JSON.stringify(oldColumns) !== JSON.stringify(config.columns) &&
    !resolved.includes("config") &&
    (legacy.names.some(Boolean) || !!legacy.rules || !!legacy.order);

  const addThread = (index: number) => {
    const onPickThreadProject = async (ref: ScopedProjectRef) => {
      if (ref.environmentId !== environment) return;
      const opened = await handleNewThread(ref);
      if (opened) single?.drafts[1]((b) => ({ ...b, [opened.draftId]: groupId(index) }));
    };
    const choices = groups
      .filter((group) => !project || group.projectKey === project)
      .flatMap((group) =>
        group.memberProjectRefs.filter((ref) => !environment || ref.environmentId === environment),
      );
    if (choices.length === 1) {
      void onPickThreadProject(choices[0]!);
      return;
    }
    openCommandPalette({
      open: projects.length ? "new-thread-in" : "add-project",
      onPickThreadProject,
    });
  };
  const visited = useUiStateStore((s) => s.threadLastVisitedAtById);
  const now = new Date(useSnoozeWakeClock(threads)).toISOString();
  const selected = new Set<BoardStatus>(filters.statuses ?? defaultBoardStatuses);
  const showSettled = selected.has("settled");
  const projectRefs = project
    ? (groups.find((group) => group.projectKey === project)?.memberProjectRefs ?? [])
    : scope.scopedProjectKeys
      ? scope.projectGroups.flatMap((group) => group.memberProjectRefs)
      : undefined;
  const search = useThreadSearch(
    environmentIds,
    searchQuery,
    projectRefs ? { projectIdsByEnvironment: groupProjectIdsByEnvironment(projectRefs) } : {},
  );
  const matches = new Map(
    (searching && search.query === searchQuery ? search.matches : []).map((m) => [
      threadSearchMatchKey(m),
      m,
    ]),
  );
  const results = searching
    ? searchThreadList(
        threads,
        searchQuery,
        new Map([...matches.keys()].map((key) => [key, { leads: false }])),
        undefined,
        {
          projectTitleOf: (t) =>
            lookups.projectDisplayNameByKey.get(`${t.environmentId}:${t.projectId}`) ?? null,
          environmentLabelOf: (t) => labels.get(t.environmentId) ?? null,
        },
      )
    : null;
  const contentMatches = new Set(results?.contentMatches);
  const [settledLimit, setSettledLimit] = useState(THREAD_LIST_SETTLED_PAGE_COUNT);
  const shelf = useOlderSettledShelf({
    scopes: resolveOlderSettledScopes({
      environmentIds,
      projectRefs,
    }),
    expanded: showSettled && !searching,
    visibleCount: settledLimit,
  });
  const { columns, counts, settled } = boardColumns(
    board,
    results?.results ?? threads,
    gt`Column`,
    { ...filters, environment: environment ?? "", project },
    projectGroupByKey,
    now,
    visited,
  );
  const sessions = useComposerDraftStore((store) => store.draftThreadsByThreadKey);
  const drafts = searching
    ? []
    : draftProps.draftIds.filter((id) => {
        const session = sessions[id];
        return (
          session &&
          environmentIds.includes(session.environmentId) &&
          (!project ||
            projectGroupByKey.get(`${session.environmentId}:${session.projectId}`) === project)
        );
      });
  const failed = useOlderSettledShelfGrowth(shelf, settled.filter(shelf.isListed));
  const unloaded = searching ? 0 : shelf.unloadedCount(threads);
  const updateStatuses = (statuses: readonly BoardStatus[]) => setFilters({ ...filters, statuses });
  const dragging = useRef<
    { thread: EnvironmentThreadShell; gesture?: BoardGesture } | string | null
  >(null);
  const [gesture, showGesture] = useState<BoardGesture | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const cardDrag = (thread: EnvironmentThreadShell, renaming: boolean) => ({
    draggable: !renaming && !busy,
    onDragStart: (event: DragEvent) => {
      const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
      const source = byId.get(thread.environmentId);
      if (source && projection) {
        const start = { source, thread, lanes: projection.lanes };
        dragging.current = { thread, gesture: start };
        showGesture(start);
      } else dragging.current = { thread };
      event.dataTransfer.setData("application/x-t3-board", key);
      event.dataTransfer.effectAllowed = "move";
    },
    onDragEnd: () => {
      dragging.current = null;
      showGesture(null);
      setOver(null);
    },
  });
  const columnDrop = (index: number) => ({
    onDragOver: (event: DragEvent) => {
      if (dragging.current === null) return;
      event.preventDefault();
      setOver(collapseKey(index));
    },
    onDragLeave: (event: DragEvent) => {
      if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))
        return;
      setOver((previous) => (previous === collapseKey(index) ? null : previous));
    },
    onDrop: (event: DragEvent) => {
      const key = dragging.current;
      if (key === null) return;
      event.preventDefault();
      dragging.current = null;
      showGesture(null);
      setOver(null);
      if (busy) return;
      if (typeof key === "string") {
        const origin = columns.find((c) => collapseKey(c.index) === key);
        if (origin) reorder(origin.index, index);
        return;
      }
      const lane = projection?.lanes[index];
      const start = key.gesture;
      if (start && lane) {
        const { reason } = inspectDestination(
          start,
          byId.get(start.source.environmentId),
          lane,
          gt,
        );
        if (reason) {
          toastManager.add({ type: "warning", title: reason });
          return;
        }
      }
      const request =
        start && lane
          ? moveSource(start.source, start.thread, boardTarget(lane))
          : single?.move(key.thread, config?.columns[index]?.group ?? null, true);
      void request?.then((ok) => {
        if (ok && (switcher || projection) && preferences.collapsed?.includes(collapseKey(index)))
          save((b) => ({ ...b, collapsed: b.collapsed?.filter((i) => i !== collapseKey(index)) }));
      });
    },
  });
  const [workflow, updateWorkflow] = useState<{ index: number; rule: ColumnRule } | null>(null);
  function setWorkflow(value: typeof workflow) {
    single?.holdConfig(value ? single.config : null);
    updateWorkflow(value);
  }
  const enabled = useWorkflowEnvironmentIds().some((id) => id === environment);
  const live = useEnvironmentQuery(
    workflow && environment && enabled
      ? serverEnvironment.workflowsLive({ environmentId: environment, input: {} })
      : null,
  );
  const workflowNames =
    live.data?.workflows.map((w) => w.name).filter((name) => name !== boardWorkflowName) ?? [];
  const workflowColumn = columns.find((c) => c.index === workflow?.index);
  const [editing, setEditing] = useState<number | null>(null);
  const searchField = (
    <InputGroup>
      <InputGroupAddon>
        <SearchIcon aria-hidden />
      </InputGroupAddon>
      <InputGroupInput
        ref={inputRef}
        type="search"
        nativeInput
        size="compact"
        placeholder={gt`Search threads`}
        aria-label={gt`Search threads`}
        value={query}
        onChange={(event) => onQueryChange(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape" && query) {
            event.preventDefault();
            event.stopPropagation();
            onQueryChange("");
          }
        }}
      />
      {query && (
        <InputGroupAddon align="inline-end">
          <Button
            size="icon-micro"
            variant="ghost-muted"
            aria-label={gt`Clear thread search`}
            onClick={() => {
              onQueryChange("");
              inputRef.current?.focus();
            }}
          >
            <XIcon />
          </Button>
        </InputGroupAddon>
      )}
    </InputGroup>
  );
  const addThreadButton = (index: number) => (
    <SharedTooltipTrigger
      label={gt`Add thread`}
      render={
        <Button
          size={switcher ? "icon-xs" : "icon-sm"}
          variant="ghost-muted"
          aria-label={gt`Add thread`}
          onClick={() => addThread(index)}
        />
      }
    >
      <PlusIcon />
    </SharedTooltipTrigger>
  );
  const targets = new Map(
    environmentIds.map((id) => [id, single?.drafts[0] ?? readDraftTargets(id)]),
  );
  const draftsByColumn = Map.groupBy(drafts, (id) => {
    const origin = sessions[id]!.environmentId;
    const target = targets.get(origin)?.[id];
    if (!projection)
      return Math.max(
        0,
        single!.config.columns.findIndex((c) => c.group.id === target),
      );
    const index = target
      ? projection.lanes.findIndex((l) => l.members.get(origin)?.id === target)
      : -1;
    return index < 0 ? projection.lanes.length - 1 : index;
  });
  const displayName = (index: number, name: string) => {
    const lane = projection?.lanes[index];
    if (lane?.ambiguous) {
      const entry = [...lane.members][0];
      if (entry) {
        const [id, group] = entry;
        const position = byId.get(id)?.config.columns.findIndex((c) => c.group.id === group.id);
        return name + " · " + labels.get(id) + " #" + ((position ?? 0) + 1);
      }
    }
    return !projection && config?.columns.some((c, i) => i !== index && c.group.name === name)
      ? name + " #" + (index + 1)
      : name;
  };
  const hint = (index: number) => {
    const lane = projection?.lanes[index];
    if (!gesture || !lane) return null;
    const id = gesture.source.environmentId;
    const source = byId.get(id);
    if (!source) return null;
    const { reason, summary } = inspectDestination(gesture, source, lane, gt);
    return (
      <p className="mb-1 max-h-32 overflow-auto text-xs wrap-anywhere text-muted-foreground">
        <bdi>{labels.get(id)}</bdi> · <bdi>{reason ?? summary ?? gt`Move thread`}</bdi>
      </p>
    );
  };
  const renderDraft = (id: (typeof drafts)[number]) => {
    const session = sessions[id]!;
    return (
      <div
        key={id}
        className={switcher ? "" : "min-w-0 rounded-lg border bg-background p-1 shadow-xs"}
      >
        {projection && (
          <p className="truncate px-1 text-xs text-muted-foreground" dir="auto">
            <bdi>{labels.get(session.environmentId)}</bdi> ·{" "}
            <bdi>
              {lookups.projectDisplayNameByKey.get(
                session.environmentId + ":" + session.projectId,
              ) ?? session.projectId}
            </bdi>
          </p>
        )}
        <ul>
          <SidebarDraftBlock {...draftProps} draftIds={[id]} hideDivider />
        </ul>
      </div>
    );
  };
  const sourceDetails = (thread: EnvironmentThreadShell) => {
    const source = byId.get(thread.environmentId);
    if (!source || !projection) return null;
    const label = labels.get(thread.environmentId) ?? thread.environmentId;
    const projectLabel =
      lookups.projectDisplayNameByKey.get(thread.environmentId + ":" + thread.projectId) ??
      thread.projectId;
    return (
      <div className="flex min-w-0 items-center gap-1 px-1 text-xs text-muted-foreground">
        <span
          className="max-w-1/2 truncate rounded bg-primary/10 px-1 font-medium text-primary"
          dir="auto"
        >
          {label}
        </span>{" "}
        ·{" "}
        <span className="min-w-0 flex-1 truncate" dir="auto">
          {projectLabel}
        </span>
        <BoardMoveMenu
          label={label}
          source={source}
          thread={thread}
          lanes={projection.lanes}
          move={moveSource}
        />
      </div>
    );
  };
  const collapsedAt = (index: number) => {
    if (searching || !preferences.collapsed?.includes(collapseKey(index))) return false;
    if (!switcher) return !!projection;
    const cards = columns[index]?.cards ?? [];
    const ids = draftsByColumn.get(index) ?? [];
    return (
      cards.length + ids.length > 0 &&
      !cards.some((c) => c.key === activeKey) &&
      !ids.some((id) => "draft:" + id === activeKey)
    );
  };
  const rowKeys = columns.flatMap(({ index, cards }) =>
    collapsedAt(index)
      ? []
      : [
          ...(draftsByColumn.get(index) ?? []).map((id) => `draft:${id}`),
          ...cards.map((card) => card.key),
        ],
  );
  const registerRows = () => {
    rowsRef.current = rowKeys;
    return () => {
      rowsRef.current = [];
    };
  };
  const [restoreScroll] = useState(() => (node: HTMLDivElement | null) => {
    if (!node) return;
    const index = node.dataset.scrollIndex!;
    const stored = scrollPositions.get(index);
    if (stored) node.scrollTo(stored.left, stored.top);
    const remember = () =>
      scrollPositions.set(index, { left: node.scrollLeft, top: node.scrollTop });
    node.addEventListener("scroll", remember);
    return () => node.removeEventListener("scroll", remember);
  });
  const scrollKey = (key?: string) =>
    JSON.stringify([environment ?? null, !!switcher, board.vertical, key]);
  if (switcher) {
    const pinLabel = switcher.pinned ? gt`Unpin sidebar` : gt`Pin sidebar`;
    return (
      <div ref={registerRows} className="flex min-h-0 flex-1 flex-col">
        <div className="drag-region flex h-(--workspace-topbar-height) shrink-0 items-center justify-end gap-0.5 pe-2 [&_button]:[-webkit-app-region:no-drag]">
          {(["previous", "next"] as const).map((direction) => {
            const target = resolveAdjacentThreadId({
              threadIds: rowKeys,
              currentThreadId: activeKey,
              direction,
            });
            const label = direction === "previous" ? gt`Previous thread` : gt`Next thread`;
            return (
              <Button
                key={direction}
                size="icon-xs"
                variant="ghost-muted"
                title={label}
                aria-label={label}
                disabled={!target}
                onClick={() => {
                  if (target) onJump(target);
                }}
              >
                {direction === "previous" ? <ArrowUpIcon /> : <ArrowDownIcon />}
              </Button>
            );
          })}
          <Button
            size="icon-xs"
            variant="ghost-muted"
            title={pinLabel}
            aria-label={pinLabel}
            aria-pressed={switcher.pinned}
            onClick={() => switcher.setPinned(!switcher.pinned)}
          >
            {switcher.pinned ? <PinOffIcon /> : <PinIcon />}
          </Button>
        </div>
        <div className="grid gap-2 px-2 pb-2">
          {picker}
          {searchField}
          {notices}
        </div>
        <div
          ref={restoreScroll}
          data-scroll-index={scrollKey()}
          className="min-h-0 flex-1 overflow-y-auto px-2 pb-3"
        >
          {searching && !rowKeys.length && (
            <p role="status" className="px-2 py-3 text-xs text-muted-foreground">
              {search.isPending
                ? gt`Searching thread messages…`
                : search.failed
                  ? gt`Couldn't search thread messages`
                  : gt`No threads found`}
            </p>
          )}
          {columns.map(({ index, name, cards }) => {
            const ids = draftsByColumn.get(index) ?? [];
            const count = cards.length + ids.length;

            const current =
              cards.some((c) => c.key === activeKey) ||
              ids.some((id) => `draft:${id}` === activeKey);
            const collapsed = collapsedAt(index);
            return (
              <section
                key={collapseKey(index)}
                {...columnDrop(index)}
                className={`mb-2 rounded-lg ${over === collapseKey(index) ? "bg-primary/10 ring-1 ring-primary/50" : ""}`}
              >
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    aria-expanded={!collapsed}
                    disabled={!count || current || searching}
                    className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 py-2 text-xs font-medium text-muted-foreground enabled:hover:bg-accent"
                    onClick={() =>
                      save((b) => ({
                        ...b,
                        collapsed: collapsed
                          ? b.collapsed?.filter((i) => i !== collapseKey(index))
                          : [...(b.collapsed ?? []), collapseKey(index)],
                      }))
                    }
                  >
                    <ChevronDownIcon className={collapsed ? "size-3 -rotate-90" : "size-3"} />
                    <span className="truncate" dir="auto">
                      {displayName(index, name)}
                    </span>
                    {board.rules?.[index] && (
                      <WorkflowIcon
                        className="size-3.5 shrink-0 text-primary"
                        aria-label={gt`Column workflow`}
                      />
                    )}
                    <span className="ms-auto tabular-nums">{count}</span>
                  </button>
                  {single?.placementSupported && config?.columns[index] && addThreadButton(index)}
                </div>
                {hint(index)}
                {!count ? (
                  <div className="rounded-md border border-dashed px-2 py-2 text-center text-xs text-muted-foreground">{gt`Drop a thread here`}</div>
                ) : (
                  !collapsed && (
                    <div className="space-y-1">
                      {ids.map(renderDraft)}
                      {cards.map(({ key, thread }) => {
                        const row = getRowProps(thread);
                        return (
                          <div key={key} {...cardDrag(thread, row.isRenaming)}>
                            {sourceDetails(thread)}
                            <ul>
                              <SidebarThreadRow
                                {...row}
                                environmentLabel={
                                  labels.get(thread.environmentId) ?? row.environmentLabel
                                }
                              />
                            </ul>
                          </div>
                        );
                      })}
                    </div>
                  )
                )}
              </section>
            );
          })}
        </div>
        <SidebarChromeFooter isElectron={isElectron} />
      </div>
    );
  }
  return (
    <main ref={registerRows} className="flex h-dvh min-w-0 flex-1 flex-col bg-background">
      {remove && (
        <Dialog
          open
          onOpenChange={(v) => {
            if (!v) setRemove(null);
          }}
        >
          <DialogPopup>
            <DialogHeader>
              <DialogTitle>
                {gt`Remove column`} · {board.names[remove.index]}
              </DialogTitle>
              <DialogDescription>{gt`Threads to ungroup: ${{ count: remove.members.count }}. Their history will be kept. The workflow and links to this column will be removed.`}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setRemove(null)}>{gt`Cancel`}</Button>
              <Button
                variant="destructive"
                disabled={busy}
                onClick={() =>
                  void apply({
                    type: "remove",
                    groupId: groupId(remove.index),
                    expectedMembers: remove.members,
                  }).then(() => setRemove(null))
                }
              >{gt`Remove column`}</Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      )}
      {review && (
        <Dialog open onOpenChange={setReview}>
          <DialogPopup>
            <DialogHeader>
              <DialogTitle>{gt`Review old board`}</DialogTitle>
              <DialogDescription>{gt`Only selected cards will move. Workflows will not run.`}</DialogDescription>
            </DialogHeader>
            <DialogPanel>
              {differences && (
                <div>
                  <p>{gt`Shared columns differ from your old board.`}</p>
                  {oldColumns.map((c) => (
                    <p key={c.group.id}>
                      {c.group.name} · {c.rule?.prompt} · {c.rule?.condition}
                    </p>
                  ))}
                  <Button
                    onClick={() => resolve((v) => [...v, "config"])}
                  >{gt`Keep shared columns`}</Button>
                </div>
              )}
              {migration.map(({ thread, item, key }) => {
                const done = () => resolve((v) => [...v, key]);
                return (
                  <div key={key} className="space-y-2 border-b py-3 text-sm">
                    <strong>{thread.title}</strong>
                    <p>
                      {thread.group?.name ?? gt`Ungrouped`} →{" "}
                      {legacy.names[legacy.positions[key]!] ||
                        gt`Column ${{ number: legacy.positions[key]! + 1 }}`}
                    </p>
                    <Button variant="outline" onClick={done}>{gt`Keep current group`}</Button>
                    {item.group && single?.placementSupported ? (
                      <Button
                        onClick={async () => {
                          if (await single?.move(thread, item.group, false)) done();
                        }}
                      >{gt`Use old column`}</Button>
                    ) : (
                      <p>{gt`Old column unavailable. Choose a column from the card menu.`}</p>
                    )}
                  </div>
                );
              })}
            </DialogPanel>
            <DialogFooter>
              <Button onClick={() => setReview(false)}>{gt`Close`}</Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      )}
      {workflow && workflowColumn && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setWorkflow(null);
          }}
        >
          <DialogPopup>
            <DialogHeader>
              <DialogTitle>
                {gt`Column workflow`} · {workflowColumn.name}
              </DialogTitle>
              <DialogDescription>
                {enabled
                  ? gt`Moving a thread here starts the workflow on the server.`
                  : gt`Enable Workflows in Settings → Labs to run column rules.`}
              </DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <div className="grid gap-4 text-sm">
                <label className="grid gap-2">
                  {gt`Workflows`}
                  <select
                    className="w-full rounded-md border bg-background p-2"
                    value={workflow.rule.workflow ?? ""}
                    onChange={(event) =>
                      setWorkflow({
                        ...workflow,
                        rule: { ...workflow.rule, workflow: event.target.value },
                      })
                    }
                  >
                    <option value="">{gt`Entry prompt`}</option>
                    {workflow.rule.workflow && !workflowNames.includes(workflow.rule.workflow) && (
                      <option value={workflow.rule.workflow}>{workflow.rule.workflow}</option>
                    )}
                    {workflowNames.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                {workflow.rule.workflow &&
                  enabled &&
                  !workflowNames.includes(workflow.rule.workflow) && (
                    <p role="alert">{gt`Workflow unavailable on this server. Choose another workflow.`}</p>
                  )}
                {workflow.rule.workflow ? (
                  <p className="text-xs text-muted-foreground">{workflowContract}</p>
                ) : (
                  (["prompt", "condition"] as const).map((field) => (
                    <label key={field} className="grid gap-2">
                      {field === "prompt" ? gt`Entry prompt` : gt`AI success condition`}
                      <Textarea
                        rows={3}
                        maxLength={16000}
                        value={workflow.rule[field]}
                        onChange={(e) =>
                          setWorkflow({
                            ...workflow,
                            rule: { ...workflow.rule, [field]: e.target.value },
                          })
                        }
                      />
                    </label>
                  ))
                )}
                <div className="grid grid-cols-2 gap-3">
                  {(["pass", "fail"] as const).map((field) => (
                    <label key={field} className="grid min-w-0 gap-2">
                      {field === "pass" ? gt`On success` : gt`On failure`}
                      <select
                        className="w-full rounded-md border bg-background p-2 disabled:opacity-50"
                        disabled={!workflow.rule.workflow && !workflow.rule.condition.trim()}
                        value={workflow.rule[field]}
                        onChange={(e) =>
                          setWorkflow({
                            ...workflow,
                            rule: { ...workflow.rule, [field]: Number(e.target.value) },
                          })
                        }
                      >
                        <option value={-1}>{gt`Stay in this column`}</option>
                        {columns
                          .filter((c) => c.index !== workflow.index && config?.columns[c.index])
                          .map((c) => (
                            <option key={c.index} value={c.index}>
                              {displayName(c.index, c.name)}
                            </option>
                          ))}
                      </select>
                    </label>
                  ))}
                </div>
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button variant="outline" onClick={() => setWorkflow(null)}>{gt`Cancel`}</Button>
              {stale && (
                <p role="alert">{gt`Board change failed. Check the latest version and try again.`}</p>
              )}
              <Button
                disabled={stale || busy}
                onClick={() => {
                  const { index, rule } = workflow;
                  const prompt = rule.prompt.trim(),
                    condition = rule.condition.trim();
                  void apply({
                    type: "rule",
                    groupId: groupId(index),
                    rule:
                      rule.workflow || prompt || condition
                        ? {
                            ...(rule.workflow ? { workflow: rule.workflow } : {}),
                            prompt: rule.workflow ? "" : prompt,
                            condition: rule.workflow ? "" : condition,
                            pass:
                              rule.workflow || condition
                                ? (config?.columns[rule.pass]?.group.id ?? null)
                                : null,
                            fail:
                              rule.workflow || condition
                                ? (config?.columns[rule.fail]?.group.id ?? null)
                                : null,
                          }
                        : null,
                  }).then((ok) => {
                    if (ok) setWorkflow(null);
                  });
                }}
              >{gt`Save`}</Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      )}
      <div className="flex min-h-(--workspace-topbar-height) flex-wrap items-center gap-3 border-b ps-(--workspace-controls-left) pe-5 py-2 [-webkit-app-region:drag] [&_button]:[-webkit-app-region:no-drag]">
        <Button
          variant="ghost-muted"
          size="icon-sm"
          title={gt`Show sidebar`}
          aria-label={gt`Show sidebar`}
          onClick={onExit}
        >
          <PanelLeftIcon />
        </Button>
        <h1 className="text-sm font-semibold">{gt`Task board`}</h1>
        <div className="flex-1" />
        {projection && (
          <Menu>
            <MenuTrigger render={<Button variant="outline" size="compact" />}>
              <ServerIcon />
              {gt`Manage one environment`}
            </MenuTrigger>
            <MenuPopup align="end">
              {[...labels].map(([id, label]) => (
                <MenuItem key={id} onClick={() => only(id)}>
                  <span className="max-w-60 truncate" dir="auto">
                    {label}
                  </span>
                </MenuItem>
              ))}
            </MenuPopup>
          </Menu>
        )}
        <div className="flex gap-0.5 rounded-lg border p-0.5">
          {([false, true] as const).map((vertical) => {
            const label = vertical ? gt`Vertical view` : gt`Horizontal view`;
            const active = Boolean(board.vertical) === vertical;
            return (
              <Button
                key={label}
                size="icon-sm"
                variant={active ? "default" : "ghost-muted"}
                title={label}
                aria-label={label}
                aria-pressed={active}
                onClick={() => save((b) => ({ ...b, vertical }))}
              >
                {vertical ? <Rows2Icon /> : <Columns2Icon />}
              </Button>
            );
          })}
        </div>
        {single && (
          <>
            <SharedTooltipTrigger
              label={gt`Add column`}
              side="bottom"
              render={
                <Button
                  size="icon-sm"
                  variant="ghost-muted"
                  disabled={busy}
                  aria-label={gt`Add column`}
                  onClick={() => {
                    void apply({
                      type: "add",
                      column: {
                        group: { id: randomUUID(), name: gt`Column ${{ number: columns.length }}` },
                      },
                    });
                  }}
                />
              }
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              >
                <path d="M10 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v5M9 3v18M15 3v7" />
                <path d="M14 18h8M18 14v8" strokeWidth="2.5" />
              </svg>
            </SharedTooltipTrigger>
            <Button
              size="compact"
              onClick={() =>
                openCommandPalette({ open: projects.length ? "new-thread-in" : "add-project" })
              }
            >
              <SquarePenIcon />
              {projects.length ? gt`New thread` : gt`Add project`}
            </Button>
          </>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2 px-4 pt-3">
        <div className="w-64 max-w-full">{searchField}</div>
        {single && !single.placementSupported && (
          <span
            role="status"
            className="text-xs"
          >{gt`Update this server to place drafts and migrate cards.`}</span>
        )}
        {(migration.length > 0 || differences) && (
          <Button
            size="compact"
            variant="outline"
            onClick={() => setReview(true)}
          >{gt`Review old board`}</Button>
        )}
        <BoardFilter
          value={project}
          options={projectOptions}
          all={gt`All projects`}
          onChange={(next) => setFilters({ ...filters, project: next })}
        />
        {picker}
        <Menu>
          <MenuTrigger render={<Button size="compact" variant="outline" />}>
            <ListFilterIcon />
            {gt`Status`} · {selected.size}/{boardStatuses.length}
            <ChevronDownIcon />
          </MenuTrigger>
          <MenuPopup align="start">
            <MenuItem
              closeOnClick={false}
              onClick={() => updateStatuses(boardStatuses)}
            >{gt`Select all`}</MenuItem>
            <MenuItem
              closeOnClick={false}
              onClick={() => updateStatuses([])}
            >{gt`Select none`}</MenuItem>
            <MenuItem closeOnClick={false} onClick={() => updateStatuses(defaultBoardStatuses)}>
              <T>Reset</T>
            </MenuItem>
            <MenuSeparator />
            {boardStatuses.map((id) => (
              <MenuCheckboxItem
                key={id}
                closeOnClick={false}
                checked={selected.has(id)}
                onCheckedChange={(checked) =>
                  updateStatuses(
                    boardStatuses.filter((s) => (s === id ? checked : selected.has(s))),
                  )
                }
              >
                <span className="flex justify-between gap-4">
                  <span>{statusPresentation(id, gt).label}</span>
                  <span className="text-muted-foreground tabular-nums">
                    {(counts.get(id) ?? 0) + (id === "settled" ? unloaded : 0)}
                  </span>
                </span>
              </MenuCheckboxItem>
            ))}
          </MenuPopup>
        </Menu>
        {projection && (
          <span className="text-xs text-muted-foreground tabular-nums">
            {gt`Threads`} · {columns.reduce((sum, c) => sum + c.cards.length, drafts.length)}
          </span>
        )}
        {showSettled && (unloaded > 0 || shelf.loading || failed) && (
          <Button
            size="compact"
            variant="ghost-muted"
            disabled={shelf.loading}
            onClick={() =>
              failed
                ? shelf.retry()
                : setSettledLimit(settled.length + THREAD_LIST_SETTLED_PAGE_COUNT)
            }
          >
            {shelf.loading
              ? gt`Loading`
              : failed
                ? gt`Could not load older threads. Retry`
                : gt`Load more`}
          </Button>
        )}
        {(!showSettled || !unloaded) && !drafts.length && columns.every((c) => !c.cards.length) && (
          <>
            <Button
              variant="outline"
              size="compact"
              onClick={() => {
                onQueryChange("");
                setFilters({ ...filters, project: "", statuses: boardStatuses });
              }}
            >{gt`Clear filters`}</Button>
            <span role="status" className="text-xs text-muted-foreground">
              {search.isPending
                ? gt`Searching thread messages…`
                : search.failed
                  ? gt`Couldn't search thread messages`
                  : gt`No threads found`}
            </span>
          </>
        )}
      </div>
      <div className="max-h-36 overflow-auto px-4 pt-1">{notices}</div>
      <div
        ref={restoreScroll}
        data-scroll-index={scrollKey()}
        className={`flex min-h-0 flex-1 gap-3 p-4 ${board.vertical ? "flex-col overflow-y-auto" : "overflow-x-auto"}`}
      >
        {columns.map(({ name, index, cards }, position) => (
          <section
            key={collapseKey(index)}
            className={`flex flex-col rounded-xl border p-2 ${board.vertical ? "min-w-0 shrink-0" : "min-w-60 flex-1"} ${over === collapseKey(index) ? "border-primary bg-primary/5" : "border-border bg-muted/50"}`}
            {...columnDrop(index)}
          >
            <div className="mb-2 flex items-center gap-2">
              <button
                type="button"
                className="cursor-grab rounded p-1 text-muted-foreground hover:bg-accent active:cursor-grabbing"
                draggable={!busy && index < columns.length - 1}
                disabled={busy || index === columns.length - 1}
                aria-label={gt`Drag to reorder columns`}
                onDragStart={(e) => {
                  dragging.current = collapseKey(index);
                  e.dataTransfer.setData("application/x-t3-board-column", String(index));
                  e.dataTransfer.effectAllowed = "move";
                }}
                onDragEnd={() => {
                  dragging.current = null;
                  showGesture(null);
                  setOver(null);
                }}
                onKeyDown={(e) => {
                  const previous = board.vertical ? "ArrowUp" : "ArrowLeft";
                  const next = board.vertical ? "ArrowDown" : "ArrowRight";
                  if (e.key !== previous && e.key !== next) return;
                  e.preventDefault();
                  const target = columns[position + (e.key === previous ? -1 : 1)];
                  if (target) reorder(index, target.index);
                }}
              >
                <GripVerticalIcon className="size-4 pointer-events-none" />
              </button>
              <div className="min-w-0 flex-1">
                {editing === index ? (
                  <Input
                    size="compact"
                    aria-label={gt`Column`}
                    defaultValue={board.names[index]}
                    placeholder={name}
                    autoFocus
                    onFocus={(e) => e.currentTarget.select()}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing) return;
                      if (e.key === "Escape") {
                        e.stopPropagation();
                        e.currentTarget.value = board.names[index] ?? "";
                        e.currentTarget.blur();
                      } else if (e.key === "Enter") e.currentTarget.blur();
                    }}
                    onBlur={(e) => {
                      const value = e.currentTarget.value.trim();
                      setEditing(null);
                      if (value && value !== board.names[index])
                        void apply({ type: "rename", groupId: groupId(index), name: value });
                    }}
                  />
                ) : (
                  <h2 className="truncate text-sm font-medium" dir={textDirection(name)}>
                    {displayName(index, name)}
                  </h2>
                )}
              </div>
              {projection && sources && (
                <BoardColumnRules
                  lane={projection.lanes[index]!}
                  sources={sources}
                  labels={labels}
                  only={only}
                />
              )}
              {board.rules?.[index] && (
                <WorkflowIcon className="size-4 text-primary" aria-label={gt`Column workflow`} />
              )}
              <span className="text-xs text-muted-foreground tabular-nums">
                {cards.length + (draftsByColumn.get(index)?.length ?? 0)}
              </span>
              {single?.placementSupported && config?.columns[index] && addThreadButton(index)}
              {projection && (
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  disabled={searching}
                  aria-label={displayName(index, name)}
                  aria-expanded={!collapsedAt(index)}
                  onClick={() =>
                    save((b) => ({
                      ...b,
                      collapsed: collapsedAt(index)
                        ? b.collapsed?.filter((key) => key !== collapseKey(index))
                        : [...(b.collapsed ?? []), collapseKey(index)],
                    }))
                  }
                >
                  <ChevronDownIcon className={collapsedAt(index) ? "-rotate-90" : ""} />
                </Button>
              )}
              {config?.columns[index] && (
                <Menu>
                  <MenuTrigger
                    render={<Button size="icon-sm" variant="ghost-muted" aria-label={gt`More`} />}
                  >
                    <EllipsisIcon />
                  </MenuTrigger>
                  <MenuPopup align="end" finalFocus={editing === index ? false : undefined}>
                    <MenuItem
                      onClick={() =>
                        setWorkflow({ index, rule: board.rules?.[index] ?? emptyRule })
                      }
                    >
                      <WorkflowIcon />
                      {gt`Column workflow`}
                    </MenuItem>
                    <MenuItem onClick={() => setEditing(index)}>
                      <PencilIcon />
                      <T>Edit</T>
                    </MenuItem>
                    <MenuItem
                      disabled={busy || config?.columns.length === 1}
                      variant="destructive"
                      aria-label={gt`Remove column`}
                      onClick={async () => {
                        const result = await inspect({
                          environmentId: single!.environmentId,
                          input: { groupId: groupId(index) },
                        });
                        if (result._tag === "Success") setRemove({ index, members: result.value });
                      }}
                    >
                      <Trash2Icon />
                      <T>Delete</T>
                    </MenuItem>
                  </MenuPopup>
                </Menu>
              )}
            </div>
            {hint(index)}
            {!collapsedAt(index) && (
              <div
                ref={restoreScroll}
                data-scroll-index={scrollKey(collapseKey(index))}
                className={
                  board.vertical
                    ? "grid grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] gap-2"
                    : "min-h-0 flex-1 space-y-2 overflow-y-auto"
                }
              >
                {draftsByColumn.get(index)?.map(renderDraft)}
                {cards.map(({ key, thread, running }) => {
                  const waiting = thread.hasPendingUserInput || thread.hasActionableProposedPlan;
                  const row = getRowProps(thread);
                  const threadRef = scopeThreadRef(thread.environmentId, thread.id);
                  const match = contentMatches.has(thread)
                    ? matches.get(
                        threadSearchMatchKey({
                          environmentId: thread.environmentId,
                          threadId: thread.id,
                        }),
                      )
                    : undefined;
                  return (
                    <article
                      key={key}
                      {...cardDrag(thread, row.isRenaming)}
                      onContextMenu={(event) => {
                        if (event.defaultPrevented || row.isRenaming) return;
                        event.preventDefault();
                        row.onContextMenu(
                          threadRef,
                          { x: event.clientX, y: event.clientY },
                          contextMenuSourceOf(event),
                        );
                      }}
                      className={`min-w-0 rounded-lg border p-1 shadow-xs ${running ? "border-success/50 bg-success/10" : "bg-background"}`}
                    >
                      <ul>
                        <SidebarThreadRow
                          {...row}
                          environmentLabel={
                            labels.get(thread.environmentId) ?? row.environmentLabel
                          }
                          onThreadClick={
                            match
                              ? (event, ref) => {
                                  row.onThreadClick(event, ref);
                                  if (!event.defaultPrevented)
                                    openThreadFindOnQuery(
                                      key,
                                      findForMessageMatch(match, searchQuery),
                                    );
                                }
                              : row.onThreadClick
                          }
                        />
                      </ul>
                      {sourceDetails(thread)}
                      <div className="flex items-center px-2 text-xs text-muted-foreground">
                        <span className="min-w-0 flex-1 truncate" dir="auto">
                          {thread.group?.name ?? gt`Ungrouped`}
                        </span>
                        {single && (
                          <Menu>
                            <MenuTrigger
                              render={
                                <Button
                                  size="icon-xs"
                                  variant="ghost-muted"
                                  disabled={busy}
                                  aria-label={gt`Move thread`}
                                />
                              }
                            >
                              <EllipsisIcon />
                            </MenuTrigger>
                            <MenuPopup>
                              {columns.map((c) => (
                                <MenuItem
                                  key={c.index}
                                  disabled={
                                    c.index === index && (!thread.group || !!config?.columns[index])
                                  }
                                  onClick={() =>
                                    void single?.move(
                                      thread,
                                      config?.columns[c.index]?.group ?? null,
                                      true,
                                    )
                                  }
                                >
                                  {config?.columns[c.index]
                                    ? displayName(c.index, c.name)
                                    : gt`Ungrouped`}
                                </MenuItem>
                              ))}
                            </MenuPopup>
                          </Menu>
                        )}
                      </div>
                      {waiting || thread.hasPendingApprovals ? (
                        <p className="px-2 pb-1 text-xs text-muted-foreground">
                          {thread.hasPendingApprovals
                            ? gt`Waiting for approval`
                            : gt`Waiting for your reply`}
                        </p>
                      ) : null}
                      {match && (
                        <button
                          type="button"
                          className="block w-full px-2 text-start"
                          onClick={() => {
                            row.onThreadActivate(threadRef);
                            openThreadFindOnQuery(key, findForMessageMatch(match, searchQuery));
                          }}
                        >
                          <ThreadSearchMatchExcerpt
                            match={{
                              source: match.source,
                              snippet: match.snippet,
                              query: searchQuery,
                            }}
                          />
                        </button>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        ))}
      </div>
    </main>
  );
}
