import { useState, useRef } from "react";
import { T, useGT } from "gt-react";
import {
  EllipsisIcon,
  PencilIcon,
  PanelLeftIcon,
  PlusIcon,
  Trash2Icon,
  ArrowRightLeftIcon,
} from "lucide-react";
import {
  ThreadBoard,
  boardColumns,
  initialBoard,
  moveCard,
  editColumn,
} from "@t3tools/client-runtime/thread-board";
import { useRouter } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { buildThreadRouteParams } from "../threadRoutes";
import { useProjects, useQuietThreadShells } from "../state/entities";
import { openCommandPalette } from "../commandPaletteBus";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { textDirection } from "../textDirection";
import { Button } from "./ui/button";

import { Input } from "./ui/input";
import { Menu, MenuTrigger, MenuPopup, MenuItem } from "./ui/menu";

export function DesktopThreadBoard({ onExit }: { onExit: () => void }) {
  const router = useRouter();
  const threads = useQuietThreadShells();
  const projects = useProjects();
  const names = new Map(
    projects.map((project) => [JSON.stringify([project.environmentId, project.id]), project.title]),
  );
  const gt = useGT();
  const [board, save] = useLocalStorage("t3:desktop:thread-board:v1", initialBoard, ThreadBoard);
  const columns = boardColumns(board, threads, gt`Column`);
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
              {cards.map(({ key, thread, running }) => (
                <article
                  key={key}
                  draggable
                  onDragStart={(e) => {
                    dragging.current = key;
                    e.dataTransfer.setData("application/x-t3-board", key);
                    e.dataTransfer.effectAllowed = "move";
                  }}
                  onDragEnd={() => {
                    dragging.current = null;
                    setOver(null);
                  }}
                  className={`flex items-start gap-1 rounded-lg border p-2 shadow-xs ${running ? "border-success/50 bg-success/10" : "bg-background"}`}
                >
                  <button
                    type="button"
                    className="min-w-0 flex-1 cursor-pointer space-y-2 p-1 text-start hover:text-primary"
                    onClick={() =>
                      router.navigate({
                        to: "/$environmentId/$threadId",
                        params: buildThreadRouteParams(
                          scopeThreadRef(thread.environmentId, thread.id),
                        ),
                      })
                    }
                  >
                    <span
                      className="line-clamp-2 text-sm font-medium"
                      dir={textDirection(thread.title)}
                    >
                      {thread.title}
                    </span>
                    <span className="flex items-center gap-2 text-xs text-muted-foreground">
                      {running && (
                        <span className="flex shrink-0 items-center gap-1 font-medium text-success">
                          <span className="size-1.5 rounded-full bg-success" />
                          {gt`Running`}
                        </span>
                      )}
                      <span className="truncate" dir="auto">
                        {names.get(JSON.stringify([thread.environmentId, thread.projectId])) ??
                          thread.branch}
                      </span>
                    </span>
                  </button>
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
                </article>
              ))}
            </div>
          </section>
        ))}
      </div>
    </main>
  );
}
