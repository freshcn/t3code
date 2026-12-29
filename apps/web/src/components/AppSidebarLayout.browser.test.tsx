import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { BoardAccess } from "./BoardAccess";
const enable = vi.hoisted(() => vi.fn());
vi.mock(import("../state/session"), async (original) => {
  const actual = await original();
  const granted = (id: string | null) => id === "primary";
  return { ...actual, useEnvironmentScope: granted, readEnvironmentScope: granted };
});
vi.mock(import("../state/environments"), async (original) => {
  const actual = await original();
  const { EnvironmentId } = await import("@t3tools/contracts/baseSchemas");
  return {
    ...actual,
    useConnectedEnvironmentIds: () => [
      EnvironmentId.make("primary"),
      EnvironmentId.make("secondary"),
    ],
  };
});

import { act, render, stubGlobal } from "../../test/render";
import { SidebarFooter, SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "./ui/sidebar";
import { __setClientSettingsForTests } from "../hooks/useSettings";

vi.mock(import("../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const { compileResolvedKeybindingsConfig } = await import("@t3tools/shared/keybindings");
  const keybindings = compileResolvedKeybindingsConfig([
    { key: "mod+b", command: "sidebar.toggle", when: "!terminalFocus" },
  ]);
  const { Effect } = await import("effect");
  const disabled = Atom.make({ threadGroupsEnabled: false });

  return {
    ...actual,
    primaryServerKeybindingsAtom: Atom.make(keybindings),
    serverEnvironment: {
      ...actual.serverEnvironment,
      settingsValueAtom: (() => disabled) as never,
      updateSettings: {
        ...actual.serverEnvironment.updateSettings,

        run: ((_registry: unknown, input: unknown) => {
          return enable(input) === "fail" ? Effect.fail("denied") : Effect.void;
        }) as never,
      },
    },
  };
});
// The thread list needs live environments; the shortcut lives in the shell around it.
vi.mock(import("./Sidebar"), () => ({
  default: (({ onOpenBoard }: { onOpenBoard?: () => void }) =>
    onOpenBoard ? (
      <button type="button" onClick={onOpenBoard}>
        Task board
      </button>
    ) : null) as never,
}));

import { AppSidebarLayout } from "./AppSidebarLayout";

describe("sidebar toggle shortcut", () => {
  it("leaves the key to a focused terminal when its rule excludes terminalFocus", async () => {
    await page.viewport(1280, 800);
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    await using screen = await render(
      <AppSidebarLayout>
        <div data-terminal-owner="drawer">
          <textarea aria-label="Terminal input" />
        </div>
        <button type="button">Outside</button>
      </AppSidebarLayout>,
    );
    const wrapper = screen.container.querySelector('[data-slot="sidebar-wrapper"]')!;

    await userEvent.click(screen.getByRole("textbox", { name: "Terminal input" }));
    await userEvent.keyboard("{Control>}b{/Control}");
    expect(wrapper.getAttribute("data-sidebar-state")).toBe("expanded");

    await userEvent.click(screen.getByRole("button", { name: "Outside" }));
    await userEvent.keyboard("{Control>}b{/Control}");
    await vi.waitFor(() => expect(wrapper.getAttribute("data-sidebar-state")).toBe("collapsed"));
  });

  it("aligns the sidebar toggle icon with the sidebar icon column on Linux", async () => {
    await page.viewport(1280, 800);
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    document.documentElement.classList.add("wco");
    const previousFontSize = document.documentElement.style.fontSize;
    try {
      await using screen = await render(
        <AppSidebarLayout>
          <div className="fixed bottom-0 left-0 w-64">
            <SidebarFooter>
              <SidebarMenu className="flex-row items-center">
                <SidebarMenuItem>
                  <SidebarMenuButton aria-label="Settings" size="icon">
                    <svg className="size-4" data-testid="footer-icon" />
                  </SidebarMenuButton>
                </SidebarMenuItem>
              </SidebarMenu>
            </SidebarFooter>
          </div>
        </AppSidebarLayout>,
      );

      const triggerIcon = screen.container.querySelector<SVGElement>(
        '[data-sidebar="trigger"] svg',
      )!;
      const footerIcon = screen.container.querySelector<SVGElement>('[data-testid="footer-icon"]')!;

      for (const fontSize of [16, 18]) {
        document.documentElement.style.fontSize = `${fontSize}px`;
        await vi.waitFor(() => {
          const triggerRect = triggerIcon.getBoundingClientRect();
          const footerRect = footerIcon.getBoundingClientRect();
          expect(triggerRect.left + triggerRect.width / 2).toBeCloseTo(
            footerRect.left + footerRect.width / 2,
            1,
          );
        });
      }

      document.documentElement.style.fontSize = "16px";
      await page.viewport(375, 800);
      await vi.waitFor(() => {
        const mobileTriggerRect = triggerIcon.getBoundingClientRect();
        const mobileFooterRect = footerIcon.getBoundingClientRect();
        expect(mobileTriggerRect.left + mobileTriggerRect.width / 2).toBeCloseTo(
          mobileFooterRect.left + mobileFooterRect.width / 2,
          1,
        );
      });
    } finally {
      document.documentElement.classList.remove("wco");
      document.documentElement.style.fontSize = previousFontSize;
    }
  });
});

// regression: #19079
it("disables macOS window dragging in native fullscreen and restores it on exit", async () => {
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  let setFullscreen: (fullscreen: boolean) => void;
  using _bridge = stubGlobal("desktopBridge", {
    getWindowFullscreenState: () => true,
    onWindowFullscreenStateChange: (listener: (fullscreen: boolean) => void) => {
      setFullscreen = listener;
      return () => {};
    },
    onMenuAction: () => () => {},
  });
  await using screen = await render(
    <AppSidebarLayout>
      <header className="drag-region" />
    </AppSidebarLayout>,
  );
  const titlebar = screen.getByRole("banner").element();
  const region = () => getComputedStyle(titlebar).getPropertyValue("-webkit-app-region");
  expect(region()).not.toBe("drag");
  await act(() => setFullscreen(false));
  expect(region()).toBe("drag");
});

it("offers the board on desktop web and withdraws it in a phone viewport", async () => {
  await page.viewport(1280, 800);
  await using screen = await render(
    <AppSidebarLayout>
      <div />
    </AppSidebarLayout>,
  );
  const board = screen.getByRole("button", { name: "Task board" });
  await expect.element(board).toBeVisible();
  await page.viewport(390, 844);
  await expect.element(board).not.toBeInTheDocument();
});

it("confirms enabling groups once on the selected server and closes the dialog on switch", async () => {
  await page.viewport(1280, 800);
  const access = (id: string) => (
    <BoardAccess key={id} environmentId={EnvironmentId.make(id)} label={id} fallback={null}>
      {() => null}
    </BoardAccess>
  );
  await using screen = await render(access("primary"));
  const trigger = screen.getByRole("button", { name: "Enable thread groups" });
  await userEvent.click(trigger);
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByRole("button", { name: "Cancel" })).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
  expect(enable).not.toHaveBeenCalled();
  enable.mockReturnValueOnce("fail");
  await userEvent.click(trigger);
  await userEvent.click(dialog.getByRole("button", { name: "Enable thread groups" }));
  expect(enable).toHaveBeenCalledExactlyOnceWith({
    environmentId: "primary",
    input: { patch: { threadGroupsEnabled: true } },
  });
  await expect.element(dialog.getByRole("alert")).toBeVisible();
  await userEvent.click(dialog.getByRole("button", { name: "Enable thread groups" }));
  await expect.element(dialog.getByRole("button", { name: "Loading" })).toBeDisabled();
  expect(enable).toHaveBeenCalledTimes(2);
  await screen.rerender(access("secondary"));
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(trigger).not.toBeInTheDocument();
  await expect
    .element(screen.getByText("Ask a server administrator to enable thread groups."))
    .toBeVisible();
});
