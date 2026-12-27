import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { ResizableHandle, ResizablePanel } from "@/components/ui/resizable";
import { LAST, restoreLayouts, saveLayout, showLayout } from "@/state/layouts";
import { setPanel, useWindow } from "@/state/window";

import { PanelGroup, VIEW_WIDTH } from "./PanelGroup";
import { SidePanel } from "./SidePanel";

let room = 1200;
let observers: (() => void)[] = [];
/** What the browser does when someone makes the window larger or smaller. */
const resizeTo = (width: number) =>
  act(() => {
    room = width;
    for (const observer of observers) observer();
  });

/** Lays panels out the way a browser does: each gets its share of the room. */
function widthOf(element: HTMLElement) {
  if (element.matches("[data-group]")) return room;
  if (!element.matches("[data-panel]")) return 0;
  const shares = [...element.parentElement!.children].map((each) =>
    each instanceof HTMLElement && each.matches("[data-panel]") ? Number(each.style.flexGrow) : 0,
  );
  const total = shares.reduce((sum, share) => sum + share, 0);
  return Math.round((Number(element.style.flexGrow) / total) * room);
}

function Page() {
  return (
    <PanelGroup>
      <SidePanel name="tools" title="Tools">
        tools
      </SidePanel>
      <ResizableHandle />
      <ResizablePanel minSize={VIEW_WIDTH}>view</ResizablePanel>
      <ResizableHandle />
      <SidePanel name="model" title="Model">
        model
      </SidePanel>
    </PanelGroup>
  );
}

beforeEach(() => {
  room = 1200;
  observers = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(onResize: () => void) {
        // The library has observers too, which want to know what changed.
        if (onResize.length === 0) observers.push(onResize);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("innerWidth", 1200);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function width(
    this: HTMLElement,
  ) {
    return widthOf(this);
  });
  // The library looks at where things are to find the panels beside an edge.
  vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function left(
    this: HTMLElement,
  ) {
    let sum = 0;
    for (let each = this.previousElementSibling; each; each = each.previousElementSibling)
      if (each instanceof HTMLElement) sum += widthOf(each) + 1;
    return sum;
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function box(
    this: HTMLElement,
  ) {
    return new DOMRect(this.offsetLeft, 0, widthOf(this), 600);
  });
  localStorage.clear();
  restoreLayouts();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const widths = () =>
  ["tools-panel", "model-panel"].map((id) => document.getElementById(id)!.offsetWidth);

test("panels take the sizes of the layout, and fold and unfold to them", () => {
  render(<Page />);
  expect(widths()).toEqual([176, 250]);

  act(() => useWindow.setState({ sizes: { tools: 200, model: 400 } }));
  act(() => saveLayout("Wide"));
  act(() => showLayout("Model"));
  expect(widths()).toEqual([176, 250]);
  act(() => showLayout("Wide"));
  expect(widths()).toEqual([200, 400]);

  act(() => setPanel("model", false));
  expect(widths()).toEqual([200, 36]);
  act(() => setPanel("model", true));
  expect(widths()).toEqual([200, 400]);
});

test("the page opens with the sizes that were left", () => {
  useWindow.setState({ sizes: { model: 420 } });
  setPanel("tools", false);
  restoreLayouts();
  render(<Page />);

  expect(widths()).toEqual([36, 420]);
});

test("a small window gets smaller panels, but what is kept stays the same", () => {
  useWindow.setState({ sizes: { tools: 200, model: 500 } });
  const kept = localStorage.getItem(LAST);
  room = 700;
  render(<Page />);

  const [tools = 0, model = 0] = widths();
  expect(tools).toBeGreaterThanOrEqual(150);
  expect(model).toBeGreaterThanOrEqual(180);
  expect(700 - tools - model).toBeGreaterThanOrEqual(355);
  expect(localStorage.getItem(LAST)).toBe(kept);
});

test("resizing with the keyboard is kept, up to the last key press", () => {
  render(<Page />);
  const edge = screen.getAllByRole("separator")[0]!;
  fireEvent.focus(edge);
  fireEvent.keyDown(edge, { key: "ArrowRight" });
  fireEvent.keyDown(edge, { key: "ArrowRight" });

  expect(widths()[0]).toBeGreaterThan(200);
  expect(useWindow.getState().sizes.tools).toBe(widths()[0]);
  expect(localStorage.getItem(LAST)).toContain(`"tools":${widths()[0]}`);
});

test("panels that got smaller or folded for lack of room come back, and are kept as they were", () => {
  useWindow.setState({ sizes: { tools: 300, model: 500 } });
  render(<Page />);
  expect(widths()).toEqual([300, 500]);

  resizeTo(700);
  expect(widths()[1]).toBeLessThan(300);
  resizeTo(500);
  expect(widths()[0]).toBe(36);

  act(() => setPanel("variables", true));
  expect(localStorage.getItem(LAST)).toContain('"tools":true');
  resizeTo(1200);
  expect(widths()).toEqual([300, 500]);
});

test("the panel that someone opens stays, and the other one folds", () => {
  room = 500;
  render(<Page />);
  expect(widths()[0]).toBe(36);

  act(() => setPanel("tools", true));
  expect(widths()[0]).toBeGreaterThanOrEqual(150);
  expect(widths()[1]).toBe(36);
});

test("resizing one panel in a small window leaves what was asked of the other", () => {
  useWindow.setState({ sizes: { tools: 300, model: 500 } });
  room = 800;
  render(<Page />);
  const edge = screen.getAllByRole("separator")[0]!;
  fireEvent.focus(edge);
  fireEvent.keyDown(edge, { key: "ArrowRight" });

  expect(useWindow.getState().sizes.tools).toBe(widths()[0]);
  expect(useWindow.getState().sizes.model).toBe(500);
});

test("panels get their sizes back after the column that they are in was folded away", () => {
  useWindow.setState({ sizes: { tools: 300, model: 400 } });
  render(<Page />);
  resizeTo(0);
  resizeTo(1200);
  expect(widths()).toEqual([300, 400]);
});

test("a panel that folds for lack of room is known to be out of sight", () => {
  render(<Page />);
  resizeTo(400);
  const { open, squeezed } = useWindow.getState();
  expect(open).toMatchObject({ tools: true, model: true });
  expect([squeezed.tools, squeezed.model]).toContain(true);
  resizeTo(1200);
  expect(Object.values(useWindow.getState().squeezed)).not.toContain(true);
});
