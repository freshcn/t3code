import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { ThreadId, CommandId, NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ThreadGroup } from "./orchestrationV2.ts";

// RPC decoding normally drops unknown keys before checks can see them.
function strict<S extends Schema.ConstraintDecoder<unknown>>(schema: S) {
  const decode = Schema.decodeUnknownResult(schema, { onExcessProperty: "error" });
  return Schema.Unknown.check(Schema.makeFilter((value) => Result.isSuccess(decode(value)))).pipe(
    Schema.decodeTo(schema),
  );
}
const groupId = ThreadGroup.fields.id;
const text = Schema.String.check(Schema.isMaxLength(16000));
export const boardWorkflowName = "t3-board-entry";
export const BoardRule = Schema.Struct({
  workflow: Schema.optionalKey(TrimmedNonEmptyString),
  prompt: text,
  condition: text,
  pass: Schema.NullOr(groupId),
  fail: Schema.NullOr(groupId),
});
export type BoardRule = typeof BoardRule.Type;
export const BoardColumn = Schema.Struct({
  group: ThreadGroup,
  rule: Schema.optionalKey(BoardRule),
});
export type BoardColumn = typeof BoardColumn.Type;

const validTargets = (id: string, rule: BoardRule | undefined | null, ids?: ReadonlySet<string>) =>
  [rule?.pass, rule?.fail].every(
    (target) => target == null || (target !== id && (!ids || ids.has(target))),
  );
const columns = Schema.Array(BoardColumn).check(
  Schema.isMinLength(1),
  Schema.makeFilter((entries) => {
    const ids = new Set(entries.map((entry) => entry.group.id));
    return (
      ids.size === entries.length &&
      entries.every((entry) => validTargets(entry.group.id, entry.rule, ids))
    );
  }),
);
export const BoardConfigV1 = Schema.Struct({
  version: Schema.Literal(1),
  revision: NonNegativeInt,
  columns,
});
export type BoardConfigV1 = typeof BoardConfigV1.Type;
export const BoardSnapshot = Schema.Struct({
  config: Schema.NullOr(BoardConfigV1),
  boardPlacementSupported: Schema.optionalKey(Schema.Literal(true)),
  launchFailures: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        threadId: ThreadId,
        commandId: CommandId,
        reason: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
      }),
    ).check(Schema.isMaxLength(64)),
  ),
});
export type BoardSnapshot = typeof BoardSnapshot.Type;
export const BoardMembers = Schema.Struct({
  count: NonNegativeInt,
  token: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
});
export type BoardMembers = typeof BoardMembers.Type;
export const BoardInspectInput = Schema.Struct({ groupId }).pipe(strict);
export type BoardInspectInput = typeof BoardInspectInput.Type;

export const BoardChange = Schema.Union([
  Schema.Struct({ type: Schema.Literal("init"), columns }),
  Schema.Struct({ type: Schema.Literal("add"), column: BoardColumn }).check(
    Schema.makeFilter(({ column }) => validTargets(column.group.id, column.rule)),
  ),
  Schema.Struct({ type: Schema.Literal("rename"), groupId, name: ThreadGroup.fields.name }),
  Schema.Struct({
    type: Schema.Literal("reorder"),
    groupIds: Schema.Array(groupId).check(
      Schema.isMinLength(1),
      Schema.makeFilter((ids) => new Set(ids).size === ids.length),
    ),
  }),
  Schema.Struct({ type: Schema.Literal("rule"), groupId, rule: Schema.NullOr(BoardRule) }).check(
    Schema.makeFilter((change) => validTargets(change.groupId, change.rule)),
  ),
  Schema.Struct({ type: Schema.Literal("remove"), groupId, expectedMembers: BoardMembers }),
]);
export type BoardChange = typeof BoardChange.Type;
export const BoardApplyInput = Schema.Struct({
  requestId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  expectedRevision: NonNegativeInt,
  change: BoardChange,
}).pipe(strict);
export type BoardApplyInput = typeof BoardApplyInput.Type;
export class BoardError extends Schema.TaggedError<BoardError>()("BoardError", {
  code: Schema.Literals([
    "conflict",
    "invalid",
    "storage",
    "pending",
    "disabled",
    "membersChanged",
  ]),
  message: Schema.String,
  revision: Schema.optionalKey(NonNegativeInt),
  remaining: Schema.optionalKey(NonNegativeInt),
}) {}
