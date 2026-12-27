import { useState, useRef, type ComponentProps } from "react";
import { T, useGT } from "gt-react";
import {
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
  Trash2Icon,
  ArrowRightLeftIcon,
} from "lucide-react";
import {
  boardStatuses,
  defaultBoardStatuses,
  type BoardStatus,
  BoardFilters,
  allBoardThreads,
  ThreadBoard,
  boardColumns,
  initialBoard,
  moveCard,
  editColumn,
} from "@t3tools/client-runtime/thread-board";
import { contextMenuSourceOf } from "../contextMenuSource";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { openCommandPalette } from "../commandPaletteBus";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { textDirection } from "../textDirection";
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
import { useConnectedEnvironmentIds } from "../state/environments";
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

function BoardFilter({
  value,
  options,
  all,
  onChange,
  project,
}: {
  value: string;
  options: readonly { id: string; label: string }[];
  all: string;
  onChange: (id: string) => void;
  project?: boolean;
}) {
  const label = options.find((o) => o.id === value)?.label ?? all;
  return (
    <Menu>
      <MenuTrigger render={<Button variant={value ? "secondary" : "outline"} size="compact" />}>
        {project ? <FolderIcon /> : <ServerIcon />}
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
  onExit: () => void;
  query: string;
  onQueryChange: (value: string) => void;
};

export function DesktopThreadBoard({
  onExit,
  query,
  onQueryChange,
  lookups,
  visible,
  getRowProps,
}: BoardControls & {
  lookups: ReturnType<typeof useSidebarLookups>;
  visible: readonly EnvironmentThreadShell[];
  getRowProps: (thread: EnvironmentThreadShell) => ComponentProps<typeof SidebarThreadRow>;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const searchQuery = normalizeThreadSearchQuery(query);
  const searching = searchQuery.length > 0;
  const excludedIds = useUiStateStore((store) => store.sidebarExcludedEnvironmentIds);
  const excluded = new Set(excludedIds);
  const scope = lookups.resolveProjectScope(
    useUiStateStore((store) => store.sidebarProjectScopeKeys),
  );
  const threads = searching ? filterSearchableThreads(visible) : visible;
  const { projects, projectGroups, environments } = lookups;
  const [filters, setFilters] = useLocalStorage(
    "t3:desktop:board-filters:v1",
    allBoardThreads,
    BoardFilters,
  );
  const environmentOptions = environments
    .filter((e) => !excluded.has(e.environmentId))
    .map((e) => ({ id: e.environmentId, label: e.label }));
  const environment = environmentOptions.some((e) => e.id === filters.environment)
    ? filters.environment
    : "";
  const groups = (scope.scopedProjectKeys ? scope.projectGroups : projectGroups).filter(
    (group) =>
      !environment || group.memberProjectRefs.some((ref) => ref.environmentId === environment),
  );
  const projectOptions = groups.map((group) => ({
    id: group.projectKey,
    label: group.displayName,
  }));
  const project = projectOptions.some((o) => o.id === filters.project) ? filters.project : "";
  const projectGroupByKey = new Map(
    groups.flatMap((group) =>
      group.memberProjectRefs.map(
        (ref) => [`${ref.environmentId}:${ref.projectId}`, group.projectKey] as const,
      ),
    ),
  );
  const gt = useGT();
  const [board, save] = useLocalStorage("t3:desktop:thread-board:v1", initialBoard, ThreadBoard);
  const visited = useUiStateStore((s) => s.threadLastVisitedAtById);
  const now = new Date(useSnoozeWakeClock(threads)).toISOString();
  const selected = new Set<BoardStatus>(filters.statuses ?? defaultBoardStatuses);
  const showSettled = selected.has("settled");
  const environmentIds = useConnectedEnvironmentIds().filter(
    (id) => !excluded.has(id) && (!environment || id === environment),
  );
  const projectRefs =
    groups.find((group) => group.projectKey === project)?.memberProjectRefs ??
    (scope.scopedProjectKeys
      ? scope.projectGroups.flatMap((group) => group.memberProjectRefs)
      : undefined);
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
          environmentLabelOf: (t) => lookups.environmentLabelById.get(t.environmentId) ?? null,
        },
      )
    : null;
  const contentMatches = new Set(results?.contentMatches);
  const [settledLimit, setSettledLimit] = useState(THREAD_LIST_SETTLED_PAGE_COUNT);
  const shelf = useOlderSettledShelf({
    scopes: resolveOlderSettledScopes({
      environmentIds: [...lookups.serverConfigs].filter((id) => !environment || id === environment),
      projectRefs,
    }),
    expanded: showSettled && !searching,
    visibleCount: settledLimit,
  });
  const { columns, counts, settled } = boardColumns(
    board,
    results?.results ?? threads,
    gt`Column`,
    { ...filters, environment, project },
    projectGroupByKey,
    now,
    visited,
  );
  const failed = useOlderSettledShelfGrowth(shelf, settled.filter(shelf.isListed));
  const unloaded = searching ? 0 : shelf.unloadedCount(threads);
  const updateStatuses = (statuses: readonly BoardStatus[]) => setFilters({ ...filters, statuses });
  const dragging = useRef<string | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  return (
    <main className="flex h-dvh min-w-0 flex-1 flex-col bg-background">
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
        <Button
          size="compact"
          onClick={() =>
            openCommandPalette({ open: projects.length ? "new-thread-in" : "add-project" })
          }
        >
          {projects.length ? gt`New thread` : gt`Add project`}
        </Button>
        <Button
          size="compact"
          variant="outline"
          onClick={() => {
            setEditing(columns.length);
            save((b) => editColumn(b, b.names.length, ""));
          }}
        >
          <PlusIcon />
          {gt`Add column`}
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2 px-4 pt-3">
        <div className="w-64 max-w-full">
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
        </div>
        <BoardFilter
          project
          value={project}
          options={projectOptions}
          all={gt`All projects`}
          onChange={(next) => setFilters({ ...filters, project: next })}
        />
        <BoardFilter
          value={environment}
          options={environmentOptions}
          all={gt`All environments`}
          onChange={(next) =>
            setFilters({
              ...filters,
              environment: next,
              project:
                !next ||
                groups.some(
                  (group) =>
                    group.projectKey === project &&
                    group.memberProjectRefs.some((ref) => ref.environmentId === next),
                )
                  ? project
                  : "",
            })
          }
        />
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
        {(!showSettled || !unloaded) && columns.every((c) => !c.cards.length) && (
          <span role="status" className="text-xs text-muted-foreground">
            {search.isPending
              ? gt`Searching thread messages…`
              : search.failed
                ? gt`Couldn't search thread messages`
                : gt`No threads found`}
          </span>
        )}
      </div>
      <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto p-4">
        {columns.map(({ name, index, cards }) => (
          <section
            key={index}
            className={`flex min-w-60 flex-1 flex-col rounded-xl border p-2 ${over === index ? "border-primary bg-primary/5" : "border-border bg-muted/50"}`}
            onDragOver={(e) => {
              if (dragging.current) {
                e.preventDefault();
                setOver(index);
              }
            }}
            onDrop={(e) => {
              const key = dragging.current;
              if (key) {
                e.preventDefault();
                save((b) => moveCard(b, key, index));
              }
              setOver(null);
            }}
          >
            <div className="mb-2 flex items-center gap-2">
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
                      if (value !== board.names[index]) save((b) => editColumn(b, index, value));
                    }}
                  />
                ) : (
                  <h2 className="truncate ps-2 text-sm font-medium" dir={textDirection(name)}>
                    {name}
                  </h2>
                )}
              </div>
              <span className="text-xs text-muted-foreground tabular-nums">{cards.length}</span>
              <Menu>
                <MenuTrigger
                  render={<Button size="icon-sm" variant="ghost-muted" aria-label={gt`More`} />}
                >
                  <EllipsisIcon />
                </MenuTrigger>
                <MenuPopup align="end" finalFocus={editing === index ? false : undefined}>
                  <MenuItem onClick={() => setEditing(index)}>
                    <PencilIcon />
                    <T>Edit</T>
                  </MenuItem>
                  <MenuItem
                    disabled={columns.length === 1}
                    variant="destructive"
                    aria-label={gt`Remove column`}
                    onClick={() => save((b) => editColumn(b, index, null))}
                  >
                    <Trash2Icon />
                    <T>Delete</T>
                  </MenuItem>
                </MenuPopup>
              </Menu>
            </div>
            <div className="min-h-0 flex-1 space-y-2 overflow-y-auto">
              {cards.map(({ key, thread, running }) => {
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
                    draggable={!row.isRenaming}
                    onContextMenu={(event) => {
                      if (event.defaultPrevented || row.isRenaming) return;
                      event.preventDefault();
                      row.onContextMenu(
                        threadRef,
                        { x: event.clientX, y: event.clientY },
                        contextMenuSourceOf(event),
                      );
                    }}
                    onDragStart={(e) => {
                      dragging.current = key;
                      e.dataTransfer.setData("application/x-t3-board", key);
                      e.dataTransfer.effectAllowed = "move";
                    }}
                    onDragEnd={() => {
                      dragging.current = null;
                      setOver(null);
                    }}
                    className={`flex items-start gap-1 rounded-lg border p-1 shadow-xs ${running ? "border-success/50 bg-success/10" : "bg-background"}`}
                  >
                    <div className="min-w-0 flex-1">
                      <ul>
                        <SidebarThreadRow
                          {...row}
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
                    </div>
                    <div className="shrink-0">
                      {columns.length > 1 && (
                        <Menu>
                          <MenuTrigger
                            render={
                              <Button
                                variant="ghost-muted"
                                size="icon-sm"
                                aria-label={gt`Move to column`}
                                title={gt`Move to column`}
                              />
                            }
                          >
                            <ArrowRightLeftIcon />
                          </MenuTrigger>
                          <MenuPopup>
                            {columns.map(
                              (target) =>
                                target.index !== index && (
                                  <MenuItem
                                    key={target.index}
                                    onClick={() => save((b) => moveCard(b, key, target.index))}
                                  >
                                    {target.name}
                                  </MenuItem>
                                ),
                            )}
                          </MenuPopup>
                        </Menu>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </main>
  );
}
