import type { BoardSource } from "@t3tools/client-runtime/thread-board";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BoardSnapshot } from "@t3tools/contracts/threadBoard";
import * as Atom from "effect/reactivity/Atom";
import { environmentCatalog } from "../connection/catalog";
import { environmentAtomList } from "./environmentAtomList";
import { serverEnvironment } from "./server";
import { environmentSession } from "./session";

export type BoardSourceState =
  | ({ status: "ready"; failures: NonNullable<BoardSnapshot["launchFailures"]> } & BoardSource)
  | {
      environmentId: EnvironmentId;
      status: "offline" | "disabled" | "readonly" | "loading" | "error" | "uninitialized";
    };

export const boardSourceAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): BoardSourceState => {
    const connection = get(environmentCatalog.stateAtom(environmentId));
    if (connection._tag === "Initial") return { environmentId, status: "loading" };
    if (connection._tag !== "Success" || connection.value.phase !== "connected")
      return { environmentId, status: "offline" };
    const session = get(environmentSession.sessionStateAtom(environmentId));
    if (session._tag !== "Success")
      return { environmentId, status: session._tag === "Initial" ? "loading" : "error" };
    if (!get(serverEnvironment.boardApply.permissionAtom(environmentId)))
      return { environmentId, status: "readonly" };
    const settings = get(serverEnvironment.settingsValueAtom(environmentId));
    if (!settings) return { environmentId, status: "loading" };
    if (!settings.threadGroupsEnabled) return { environmentId, status: "disabled" };
    const snapshot = get(serverEnvironment.boardWatch({ environmentId, input: {} }));
    if (snapshot._tag !== "Success")
      return { environmentId, status: snapshot._tag === "Failure" ? "error" : "loading" };
    if (!snapshot.value.config) return { environmentId, status: "uninitialized" };
    return {
      environmentId,
      status: "ready",
      generation: connection.value.generation,
      config: snapshot.value.config,
      failures: snapshot.value.launchFailures ?? [],
    };
  }).pipe(Atom.setIdleTTL(0)),
);
export const boardSourcesAtom = environmentAtomList("web-board-sources", boardSourceAtom);
