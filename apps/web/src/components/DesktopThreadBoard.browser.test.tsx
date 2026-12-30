import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";
import { render } from "../../test/render";
import { DesktopThreadBoard } from "./DesktopThreadBoard";

import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { RegistryContext } from "@effect/atom-react";
import { environmentCatalog } from "../connection/catalog";
import { boardSourceAtom } from "../state/boardSources";
import * as Atom from "effect/reactivity/Atom";

it("keeps a picked board scope until an explicit change and never expands on cancellation", async () => {
  const environments = ["Linux", "MacBook", "Windows"].map((label) => ({
    label,
    environmentId: EnvironmentId.make(label),
  }));
  const key = "t3:desktop:board-scope:v1";
  const layoutKey = "t3:desktop:board-aggregate:v1";
  localStorage.removeItem(layoutKey);
  localStorage.removeItem(key);
  const columns = [
    ["To do", "Development", "Review", "Done"],
    ["To do", "Development", "Testing", "Done"],
    ["Development", "Testing"],
  ];
  const initialValues = [
    Atom.initialValue(environmentCatalog.catalogValueAtom, { isReady: true, entries: new Map() }),
    ...environments.map(({ environmentId }, index) =>
      Atom.initialValue(boardSourceAtom(environmentId), {
        environmentId,
        status: "ready",
        generation: 1,
        failures: [],
        config: {
          version: 1,
          revision: 1,
          columns: columns[index]!.map((name) => ({
            group: { id: name, name },
            ...(name === "Development"
              ? {
                  rule: {
                    prompt: environmentId + " instructions",
                    condition: "",
                    pass: null,
                    fail: null,
                  },
                }
              : {}),
          })),
        },
      }),
    ),
  ];
  // Empty lanes don't construct thread rows or draft controls.
  const props = {
    lookups: { environments, projectGroups: [], projects: [], resolveProjectScope: () => ({}) },
    visible: [],
    query: "",
    scrollPositions: new Map(),
    draftProps: { draftIds: [] },
    rowsRef: { current: [] },
    onExit: vi.fn(),
  } as unknown as ComponentProps<typeof DesktopThreadBoard>;
  using stack = new DisposableStack();
  const registry = AtomRegistry.make({ initialValues });
  stack.defer(() => registry.dispose());
  for (const [atom] of initialValues) registry.mount<unknown>(atom);
  await using screen = await render(
    <RegistryContext value={registry}>
      <DesktopThreadBoard {...props} />
    </RegistryContext>,
  );
  await page.viewport(1024, 768);
  await screen.getByRole("button", { name: "Linux" }).click();
  const all = page.getByRole("checkbox", { name: "All environments" });
  await expect.element(all).toBeVisible();
  await all.click();
  await page.getByRole("button", { name: "Apply" }).click();
  await expect.element(screen.getByRole("heading", { level: 2 })).toHaveLength(6);
  await expect.element(screen.getByRole("button", { name: "Add column" })).not.toBeInTheDocument();
  const workflow = screen.getByRole("button", { name: "Column workflow · Development" });
  await workflow.click();
  await expect.element(page.getByText("Linux instructions")).toBeVisible();
  await expect.element(page.getByText("MacBook instructions")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  const grip = screen.getByRole("button", { name: "Drag to reorder columns" }).first();
  await grip.click();
  await userEvent.keyboard("{ArrowRight}");
  await expect
    .element(screen.getByRole("heading", { level: 2 }).first())
    .toHaveTextContent("Development");
  const collapse = screen.getByRole("button", { name: "Development", exact: true });
  await collapse.click();
  await expect.element(collapse).toHaveAttribute("aria-expanded", "false");
  const picker = screen.getByRole("button", { name: "All environments" });
  await picker.click();
  await page.getByRole("checkbox", { name: "Linux" }).click();
  await userEvent.keyboard("{Escape}");
  await expect.element(picker).toHaveFocus();
  await picker.click();
  await expect.element(page.getByRole("checkbox", { name: "Linux" })).toBeChecked();
  await all.click();
  await expect.element(page.getByRole("button", { name: "Apply" })).toBeDisabled();
  await userEvent.keyboard("{Escape}");
  await picker.click();
  await page.getByRole("checkbox", { name: "Linux" }).click();
  await page.getByRole("button", { name: "Apply" }).click();
  await expect.element(screen.getByRole("heading", { level: 2 })).toHaveLength(5);
  await expect.element(screen.getByRole("heading", { name: "Review" })).not.toBeInTheDocument();
  await expect.element(collapse).toHaveAttribute("aria-expanded", "false");
  await workflow.click();
  await expect.element(page.getByText("MacBook instructions")).toBeVisible();
  await expect.element(page.getByText("Linux instructions")).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  const repeated = "Identical server on a private network";
  const renamed = ["cluster-east-abc123", "cluster-west-def456", "cluster-north-abc123"].map(
    (id) => ({ label: repeated, environmentId: EnvironmentId.make(id) }),
  );
  await screen.rerender(
    <RegistryContext value={registry}>
      <DesktopThreadBoard
        {...props}
        lookups={{ ...props.lookups, environments: [...renamed, ...environments] }}
      />
    </RegistryContext>,
  );
  await screen.getByRole("button", { name: "MacBook, Windows" }).click();
  const options = page.getByRole("checkbox", { name: new RegExp(repeated) });
  await expect.element(options).toHaveLength(3);
  const prefixes = options.elements().map((o) => o.closest("label")?.textContent?.slice(0, 8));
  expect(new Set(prefixes).size).toBe(3);
  await expect.element(page.getByRole("checkbox", { name: "Linux", exact: true })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  localStorage.removeItem(layoutKey);
  localStorage.removeItem(key);
});
