import { Link } from "@tanstack/react-router";
import type { BoardSourceState } from "../state/boardSources";

import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import {
  useEnvironmentScope,
  useEnvironmentScopeDenied,
  readEnvironmentScope,
} from "../state/session";
import { useState, useRef, type ReactNode } from "react";
import { useGT } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BoardConfigV1, BoardSnapshot, BoardChange } from "@t3tools/contracts/threadBoard";
import {
  initialBoard,
  legacyBoardColumns,
  ThreadBoard,
} from "@t3tools/client-runtime/thread-board";
import { useConnectedEnvironmentIds } from "../state/environments";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { randomUUID } from "../lib/utils";
import { readLocalStorageValue } from "../hooks/useLocalStorage";
import { boardKey } from "./BoardGroups";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogPopup,
  DialogTitle,
  DialogHeader,
  DialogDescription,
  DialogFooter,
} from "./ui/dialog";
import { toastManager } from "./ui/toast";

export type SharedBoard = {
  environmentId: EnvironmentId;
  config: BoardConfigV1;
  apply: (change: BoardChange) => Promise<boolean>;
  busy: boolean;
  placementSupported: boolean;
  failures: NonNullable<BoardSnapshot["launchFailures"]>;
};
type Props = {
  environmentId: EnvironmentId;
  label: string;
  fallback: ReactNode;
  children: (shared: SharedBoard) => ReactNode;
};

export function BoardAccess(props: Props) {
  const { environmentId, label, fallback } = props;
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const connected = useConnectedEnvironmentIds().includes(environmentId);
  const allowed = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const denied = useEnvironmentScopeDenied(environmentId, AuthOrchestrationOperateScope);
  const operate = useAtomValue(serverEnvironment.boardApply.permissionAtom(environmentId));
  const gt = useGT();
  if (connected && settings?.threadGroupsEnabled && operate)
    return <BoardSubscription {...props} />;
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-4 text-center text-sm">
      {fallback}
      {!connected ? (
        <p role="status">{gt`Disconnected. Reconnect to use the board.`}</p>
      ) : !settings || (settings.threadGroupsEnabled && !operate && !denied) ? (
        <p role="status">{gt`Loading`}</p>
      ) : settings.threadGroupsEnabled ? (
        <p>{gt`Read only. View your threads in the sidebar.`}</p>
      ) : allowed ? (
        <EnableGroups environmentId={environmentId} label={label} />
      ) : (
        <p>{gt`Ask a server administrator to enable thread groups.`}</p>
      )}
    </div>
  );
}

function EnableGroups({ environmentId, label }: Pick<Props, "environmentId" | "label">) {
  const gt = useGT();
  const update = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const lock = useRef(false);
  const cancel = useRef<HTMLButtonElement>(null);
  async function confirm() {
    if (lock.current || !readEnvironmentScope(environmentId, AuthSettingsWriteScope)) return;
    lock.current = true;
    setPending(true);
    setFailed(false);
    const result = await update({ environmentId, input: { patch: { threadGroupsEnabled: true } } });
    if (result._tag === "Failure") {
      lock.current = false;
      setPending(false);
      setFailed(true);
    }
  }
  return (
    <>
      <Button onClick={() => setOpen(true)}>{gt`Enable thread groups`}</Button>
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!lock.current) setOpen(value);
        }}
      >
        <DialogPopup initialFocus={cancel}>
          <DialogHeader>
            <DialogTitle>{gt`Enable thread groups`}</DialogTitle>
            <DialogDescription>{gt`This enables thread groups for everyone on ${{ label }}. It will not import cards or send messages.`}</DialogDescription>
          </DialogHeader>
          {failed && <p role="alert">{gt`Unable to enable thread groups. Try again.`}</p>}
          <DialogFooter>
            <Button
              ref={cancel}
              variant="outline"
              disabled={pending}
              onClick={() => setOpen(false)}
            >{gt`Cancel`}</Button>
            <Button disabled={pending} onClick={() => void confirm()}>
              {pending ? gt`Loading` : gt`Enable thread groups`}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}

function BoardSubscription({ environmentId, children, fallback }: Props) {
  const gt = useGT();
  const snapshot = useAtomValue(serverEnvironment.boardWatch({ environmentId, input: {} }));
  const submit = useAtomCommand(serverEnvironment.boardApply);
  const [busy, setBusy] = useState(false);

  if (snapshot._tag !== "Success")
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 text-sm">
        {fallback}
        <p role="status">
          {snapshot._tag === "Failure"
            ? gt`Board unavailable. Check the server version and reconnect.`
            : gt`Loading`}
        </p>
      </div>
    );
  const config = snapshot.value.config;
  async function apply(change: BoardChange) {
    if (busy) return false;
    setBusy(true);
    const result = await submit({
      environmentId,
      input: { requestId: randomUUID(), expectedRevision: config?.revision ?? 0, change },
    }).finally(() => setBusy(false));
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Board change failed. Check the latest version and try again.`,
      });
      return false;
    }
    return true;
  }
  if (config)
    return children({
      environmentId,
      config,
      busy,
      apply,
      placementSupported: snapshot.value.boardPlacementSupported === true,
      failures: snapshot.value.launchFailures ?? [],
    });
  const legacy = readLocalStorageValue(boardKey, initialBoard, ThreadBoard);
  const columns = legacyBoardColumns(legacy, (i) => gt`Column ${{ number: i + 1 }}`);
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-4 text-sm">
      {fallback}
      <p>{gt`Create shared columns on this server. Review old card positions separately.`}</p>
      <p>{columns.map((c) => c.group.name).join(" · ")}</p>
      <Button
        disabled={busy}
        onClick={() => void apply({ type: "init", columns })}
      >{gt`Create shared board`}</Button>
    </div>
  );
}

export function BoardSourceNotice({
  source,
  label,
  only,
}: {
  source: BoardSourceState;
  label: string;
  only: () => void;
}) {
  const gt = useGT();
  if (source.status === "ready")
    return (
      <BoardLaunchFailures
        label={label}
        environmentId={source.environmentId}
        failures={source.failures}
      />
    );
  const reason = {
    offline: gt`Disconnected. Reconnect to use the board.`,
    loading: gt`Loading`,
    disabled: gt`Thread groups are disabled.`,
    readonly: gt`Read only. View your threads in the sidebar.`,
    uninitialized: gt`Shared board not created yet.`,
    error: gt`Board unavailable. Check the server version and reconnect.`,
  }[source.status];
  return (
    <div role="status" className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <bdi>{label}</bdi> · {reason}
      <Button variant="outline" size="compact" onClick={only}>{gt`Only this environment`}</Button>
    </div>
  );
}

export function BoardLaunchFailures({
  environmentId,
  failures,
  label,
}: Pick<SharedBoard, "environmentId" | "failures"> & { label: string }) {
  const gt = useGT();
  if (!failures.length) return null;
  return (
    <div role="alert" className="text-xs text-destructive">
      <bdi>{label}</bdi> · {gt`Thread moved, but the workflow did not start.`} (
      {new Set(failures.map((f) => f.commandId)).size}) ·{" "}
      <Link
        className="underline"
        to="/workflows"
        search={{ env: environmentId }}
      >{gt`View runs`}</Link>
    </div>
  );
}
