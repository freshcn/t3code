import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { BoardApplyInput, BoardConfigV1, BoardError } from "@t3tools/contracts/threadBoard";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const stateSchema = Schema.Struct({
  config: BoardConfigV1,
  pending: Schema.NullOr(
    Schema.Struct({ request: BoardApplyInput, members: Schema.Array(Schema.String) }),
  ),
  removed: Schema.Array(Schema.String),
  receipts: Schema.Array(Schema.Struct({ requestId: Schema.String, digest: Schema.String })),
});
export type BoardState = typeof stateSchema.Type;
const storageError = () =>
  new BoardError({ code: "storage", message: "Board storage unavailable." });
const codec = Schema.fromJsonString(stateSchema);
const decode = Schema.decodeEffect(codec, { onExcessProperty: "error" });
const encode = Schema.encodeEffect(codec);
export const boardStorage = Effect.fn("BoardStorage.make")(function* (dir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const filePath = path.join(dir, "board-v1.json");
  const read = fs.readFileString(filePath).pipe(
    Effect.catchIf(
      (e) => e.reason._tag === "NotFound",
      () => Effect.succeed(null),
    ),
    Effect.flatMap((raw) => (raw === null ? Effect.succeed(null) : decode(raw))),
    Effect.mapError(storageError),
  );
  const write = Effect.fn("BoardStorage.write")(function* (state: BoardState) {
    const contents = yield* encode(state).pipe(Effect.mapError(storageError));
    yield* writeFileStringAtomically({ filePath, contents }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.mapError(storageError),
      Effect.uninterruptible,
    );
  });
  return { read, write };
});
