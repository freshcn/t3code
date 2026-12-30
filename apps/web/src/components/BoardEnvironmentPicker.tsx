import type { BoardScope } from "@t3tools/client-runtime/thread-board";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import { ChevronDownIcon, ServerIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import {
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogTitle,
  DialogFooter,
  DialogPopup,
  DialogTrigger,
} from "./ui/dialog";

type Props = {
  options: readonly { id: EnvironmentId; label: string }[];
  selected: readonly EnvironmentId[];
  all: boolean;
  onApply: (scope: BoardScope) => void;
};
export function BoardEnvironmentPicker({ options, selected, all, onApply }: Props) {
  const gt = useGT();
  const [draft, edit] = useState<BoardScope | null>(null);
  const checked = options
    .filter(({ id }) => draft?.kind === "all" || draft?.ids.includes(id))
    .map((o) => o.id);
  const label = all
    ? gt`All environments`
    : options
        .filter((o) => selected.includes(o.id))
        .map((o) => o.label)
        .join(", ") || gt`Choose environments`;
  function apply(next: BoardScope) {
    edit(null);
    onApply(next);
  }
  return (
    <Dialog
      open={draft !== null}
      onOpenChange={(open) =>
        edit(open ? (all ? { kind: "all" } : { kind: "picked", ids: selected }) : null)
      }
    >
      <DialogTrigger render={<Button variant="outline" size="compact" />}>
        <ServerIcon />
        <span dir="auto" className="max-w-44 truncate">
          {label}
        </span>
        <ChevronDownIcon />
      </DialogTrigger>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{gt`Choose environments`}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <label className="flex items-center gap-2 border-b py-3 text-sm font-medium">
            <Checkbox
              checked={draft?.kind === "all"}
              onCheckedChange={(value) =>
                edit(value ? { kind: "all" } : { kind: "picked", ids: [] })
              }
            />
            {gt`All environments`}
          </label>
          {options.map(({ id, label }) => (
            <div key={id} className="flex items-center gap-2 py-2">
              <label className="flex min-w-0 flex-1 items-center gap-2 text-sm">
                <Checkbox
                  checked={checked.includes(id)}
                  onCheckedChange={(value) =>
                    edit({
                      kind: "picked",
                      ids: value ? [...checked, id] : checked.filter((i) => i !== id),
                    })
                  }
                />
                <span className="truncate" dir="auto">
                  {label}
                </span>
              </label>
              <Button
                variant="ghost-muted"
                size="compact"
                onClick={() => apply({ kind: "picked", ids: [id] })}
              >{gt`Only this environment`}</Button>
            </div>
          ))}
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={() => edit(null)}>{gt`Cancel`}</Button>
          <Button
            disabled={!checked.length}
            onClick={() => apply(draft?.kind === "all" ? draft : { kind: "picked", ids: checked })}
          >{gt`Apply`}</Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
