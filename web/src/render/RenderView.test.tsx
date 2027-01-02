import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import { commandOf, runCommand, whyNotRun } from "@/commands/commands";
import { searchCommands } from "@/commands/search";
import { onKeyDown } from "@/commands/shortcuts";
import { startDuplicating } from "@/duplicating/mode";
import { isDuplicating } from "@/duplicating/state";
import { solidForTest } from "@/model/solidForTest";
import { useServer } from "@/server/store";
import { newFile } from "@/state/edits";
import { openForTest } from "@/state/openForTest";
import { useBrowsing } from "@/leaving/browsing";
import { startingWindow, useWindow } from "@/state/window";
import { goTo, switchEdge } from "@/cameras/mode";
import { poseOf } from "@/cameras/pose";
import { slideView } from "@/view/pivot";
import { useCameras } from "@/cameras/state";
import type { Camera } from "@/format";
import { useView } from "@/view/view";

import type { Finish } from "./compose";
import type { Subject } from "./scene";
import { openRender } from "./mode";
import { SNAPSHOT, useRender } from "./state";
import type { Listener, Tracing, Wanted } from "./tracer";

/* All but the tracing itself, which needs a graphics chip. */

const tracing = {
  aim: vi.fn<Tracing["aim"]>(),
  paint: vi.fn<Tracing["paint"]>(),
  end: vi.fn<Tracing["end"]>(),
};
const startTracing =
  vi.fn<
    (subject: Subject, first: Wanted & { finish: Finish }, listener: Listener) => Promise<Tracing>
  >();
vi.mock("./tracer", () => ({
  startTracing: (...given: Parameters<typeof startTracing>) => startTracing(...given),
}));

const requestAdapter = vi.fn<() => Promise<unknown>>();

beforeEach(() => {
  vi.clearAllMocks();
  startTracing.mockResolvedValue(tracing);
  requestAdapter.mockResolvedValue({ info: { isFallbackAdapter: false } });
  vi.stubGlobal("navigator", Object.assign(navigator, { gpu: { requestAdapter } }));
  const file = newFile("Hinge");
  file.documents[0]!.parts.push({ id: "plate", name: "Plate" });
  openForTest(file);
  useServer.setState(({ solids }) => ({ solids: { ...solids!, parts: [solidForTest()] } }));
  useRender.setState(useRender.getInitialState(), true);
  localStorage.clear();
  useCameras.setState(useCameras.getInitialState(), true);
  useWindow.setState(startingWindow(1366));
  useView.setState({ ...useView.getInitialState(), shading: "realistic" });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const open = async () => act(async () => void render(<App />));
const bar = () => within(screen.getByRole("toolbar", { name: "Snapshot" }));
async function openDisplay() {
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Display" })));
  return within(await screen.findByRole("dialog", { name: "Display" }));
}
/** As a real press does before it opens another menu. A bare click does both at once, and then
 * Display takes the focus back, which closes the other one again. */
async function closeDisplay() {
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Display" })));
  await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
}
async function take() {
  const button = (await openDisplay()).getByRole("button", { name: "Take snapshot" });
  await act(async () => void fireEvent.click(button));
}
const press = (name: string) =>
  act(async () => void fireEvent.click(bar().getByRole("button", { name })));
const start = async () => {
  await open();
  await take();
  await press("Start");
  await vi.waitFor(() => expect(startTracing).toHaveBeenCalled());
  return startTracing.mock.calls[0]![2];
};
async function inMenu() {
  act(() => screen.getByRole("menuitem", { name: "View" }).focus());
  await act(async () => void fireEvent.click(screen.getByRole("menuitem", { name: "View" })));
  const menu = within(await screen.findByRole("menu"));
  expect(menu.getByRole("menuitem", { name: /^Realistic/ })).toBeTruthy();
  return menu.queryByRole("menuitem", { name: /^Take snapshot/ });
}
const canvas = document.createElement("canvas");
const status = () => bar().getByRole("status").textContent;
const isSeen = () => !document.querySelector("[data-testid=render] > .invisible");
const picture = () => screen.queryByRole("img", { name: "Snapshot" });

test.each([
  ["has no WebGPU", () => vi.stubGlobal("navigator", Object.assign(navigator, { gpu: undefined }))],
  ["has WebGPU without a chip for it", () => requestAdapter.mockResolvedValue(null)],
  [
    "only imitates a chip",
    () => requestAdapter.mockResolvedValue({ info: { isFallbackAdapter: true } }),
  ],
  ["fails when it is asked", () => requestAdapter.mockRejectedValue(new Error("no"))],
])("a browser that %s takes no snapshots, and nothing offers them", async (_, set) => {
  set();
  await open();
  const display = await openDisplay();
  expect(display.getByRole("button", { name: "Realistic" })).toBeTruthy();
  expect(display.queryByRole("button", { name: "Take snapshot" })).toBeNull();
  expect(searchCommands("render").map(({ id }) => id)).not.toContain("snapshot");
  await closeDisplay();
  expect(await inMenu()).toBeNull();
});

test("from Simple it goes to Realistic first, and the menu makes room for the picture", async () => {
  useView.setState({ shading: "simple", transparency: 0.5, lightAngle: 90 });
  await start();
  expect(useView.getState().shading).toBe("realistic");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(startTracing.mock.calls[0]![0].parts[0]!.look.opacity).toBe(0.5);
  expect(startTracing.mock.calls[0]![0].lightAngle).toBe(90);
  // The command doesn't close it again. That is only for its own button.
  expect(whyNotRun(commandOf("snapshot"))).toBe("Close the snapshot first.");
});

test("Alt+Z works beside the open menu, and other keys stay with it", async () => {
  await open();
  const display = await openDisplay();
  const slider = display.getByRole("slider", { name: "Transparency" });
  fireEvent.keyDown(slider, { key: "z", code: "KeyZ", altKey: true });
  expect(useView.getState().transparency).toBe(0.58);
  fireEvent.keyDown(slider, { key: "Home", code: "Home" });
  expect(useView.getState().transparency).toBe(0.58);
});

test("it is in the menu and the search, and says so when it would be empty", async () => {
  await open();
  for (const word of ["snapshot", "render"])
    expect(searchCommands(word).map(({ id }) => id)).toContain("snapshot");
  expect(await inMenu()).toBeTruthy();
  act(() => useView.setState({ transparency: 1 }));
  expect(whyNotRun(commandOf("snapshot"))).toBe(
    "At 100% transparency there's nothing in a snapshot.",
  );
});

const key = (name: string) =>
  act(async () => onKeyDown(new KeyboardEvent("keydown", { key: name })));
const isSettingUp = () => useRender.getState().isSettingUp;

test("the settings come first, and the view is free until Start", async () => {
  useView.setState({ shading: "simple" });
  await open();
  await take();
  expect(useView.getState().shading).toBe("realistic");
  const startButton = bar().getByRole("button", { name: "Start" });
  await vi.waitFor(() => expect(document.activeElement).toBe(startButton));
  expect(bar().queryByRole("button", { name: "Save picture…" })).toBeNull();
  expect(screen.getByRole("region", { name: "View cube" })).toBeTruthy();

  for (const id of ["top", "zoomToFit", "section", "saveCamera", "extrude"] as const)
    expect(whyNotRun(commandOf(id))).not.toBe("Close the snapshot first.");
  act(() => useView.setState({ lightAngle: 30 }));
  act(() => runCommand(commandOf("saveCamera")));
  // That goes to the camera, which changes the edge of its picture.
  expect(useView.getState().camera).toBeDefined();
  fireEvent.change(bar().getByLabelText("Samples"), { target: { value: "16" } });
  fireEvent.click(bar().getByLabelText("Denoise"));
  expect(isSettingUp()).toBe(true);
  expect(startTracing).not.toHaveBeenCalled();

  await key("Enter");
  await vi.waitFor(() => expect(startTracing).toHaveBeenCalledOnce());
  expect(startTracing.mock.calls[0]!.slice(0, 2)).toMatchObject([
    { lightAngle: 30 },
    { samples: 16, denoise: false },
  ]);
  expect(isSettingUp()).toBe(false);
  expect(screen.queryByRole("region", { name: "View cube" })).toBeNull();
  expect(whyNotRun(commandOf("top"))).toBe("Close the snapshot first.");
});

const CLOSING: [string, () => Promise<unknown>][] = [
  ["Esc", () => key("Escape")],
  ["its button", () => press("Close snapshot")],
  ["a tool", () => act(async () => startDuplicating())],
  ["a sketch", () => act(async () => runCommand(commandOf("sketch")))],
  [
    "another file",
    () => act(async () => useServer.setState({ name: "other", file: newFile("Other") })),
  ],
];
test.for(CLOSING)("%s closes the settings before Start", async ([, close]) => {
  await open();
  await take();
  expect(isSettingUp()).toBe(true);
  await close();
  expect(isSettingUp()).toBe(false);
  expect(screen.queryByRole("toolbar", { name: "Snapshot" })).toBeNull();
  expect(startTracing).not.toHaveBeenCalled();
});

test("Esc in a field is about that field, and the settings stay", async () => {
  await open();
  await take();
  const field = document.body.appendChild(document.createElement("input"));
  fireEvent.keyDown(field, { key: "Escape" });
  field.remove();
  expect(isSettingUp()).toBe(true);
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(isSettingUp()).toBe(false);
});

test.each(["Samples", "Denoise"])("Enter starts it from %s too", async (name) => {
  await open();
  await take();
  const field = bar().getByLabelText(name);
  await act(async () => void fireEvent.keyDown(field, { key: "Enter" }));
  await vi.waitFor(() => expect(startTracing).toHaveBeenCalledOnce());
});

test("Start waits while the picture would be empty, also with Enter", async () => {
  await open();
  await take();
  act(() => useView.setState({ transparency: 1 }));
  expect(bar().getByRole("button", { name: "Start" }).ariaDisabled).toBe("true");
  await press("Start");
  await key("Enter");
  expect(useWindow.getState().notice).toBe("At 100% transparency there's nothing in a snapshot.");
  expect(useRender.getState()).toMatchObject({ isSettingUp: true, render: undefined });
});

/** What the page starts with after a reload. */
const loaded = async () => {
  vi.resetModules();
  const { useRender: again } = await import("./state");
  return again.getInitialState();
};
test("the settings stay as they were chosen last, unless what was kept makes no sense", async () => {
  await open();
  await take();
  fireEvent.change(bar().getByLabelText("Samples"), { target: { value: "256" } });
  fireEvent.click(bar().getByLabelText("Denoise"));
  expect(await loaded()).toMatchObject({ samples: 256, denoise: false });
  localStorage.setItem(SNAPSHOT, '{"samples":7,"denoise":"no"}');
  expect(await loaded()).toMatchObject({ samples: 64, denoise: true });
});

/** The gray of the 3D view, which a test has no stylesheet for. */
const GRAY = "#3b4045";
const color = () => bar().getByLabelText<HTMLInputElement>("Background");
const pick = (value: string) => fireEvent.change(color(), { target: { value } });

test("a color chosen before Start is behind the parts, and stays for the next one", async () => {
  await open();
  await take();
  pick("#2050c0");
  await press("Start");
  await vi.waitFor(() => expect(startTracing).toHaveBeenCalled());
  expect(startTracing.mock.calls[0]![1].finish.background).toBe("#2050c0");
  expect(await loaded()).toMatchObject({ background: "#2050c0" });
  localStorage.setItem(SNAPSHOT, '{"background":"red"}');
  expect((await loaded()).background).toBeUndefined();
});

test("another color after the picture is done renders nothing again", async () => {
  document.documentElement.style.setProperty("--color-view", GRAY);
  const tell = await start();
  expect(startTracing.mock.calls[0]![1].finish).toEqual({ background: GRAY, exposure: 0 });
  expect(color().value).toBe(GRAY);
  act(() => {
    tell.onPicture(canvas, 64, false);
    tell.onDone();
  });
  pick("#ffffff");
  expect(tracing.paint).toHaveBeenLastCalledWith({ background: "#ffffff", exposure: 0 });
  await press("Gray background");
  expect(tracing.paint).toHaveBeenLastCalledWith({ background: GRAY, exposure: 0 });
  expect(bar().queryByRole("button", { name: "Gray background" })).toBeNull();
  expect(startTracing).toHaveBeenCalledOnce();
  expect(tracing.aim).not.toHaveBeenCalled();
  expect(status()).toBe("Done, 64 samples");
  document.documentElement.style.removeProperty("--color-view");
});

const light = () => bar().getByRole<HTMLInputElement>("slider", { name: "Exposure" });
const expose = (value: number) => fireEvent.change(light(), { target: { value } });

test("another exposure after the picture is done renders nothing again, and 0 is one click away", async () => {
  const tell = await start();
  act(() => {
    tell.onPicture(canvas, 64, false);
    tell.onDone();
  });
  expect(bar().queryByRole("button", { name: "Normal exposure" })).toBeNull();
  expose(-1.5);
  expect(tracing.paint).toHaveBeenLastCalledWith(expect.objectContaining({ exposure: -1.5 }));
  expect(light().getAttribute("aria-valuetext")).toBe("-1.5 stops");
  await press("Normal exposure");
  expect(tracing.paint).toHaveBeenLastCalledWith(expect.objectContaining({ exposure: 0 }));
  expect(startTracing).toHaveBeenCalledOnce();
  expect(tracing.aim).not.toHaveBeenCalled();
});

test("an exposure chosen before Start counts, and stays for the next one", async () => {
  await open();
  await take();
  expose(0.75);
  await press("Start");
  await vi.waitFor(() => expect(startTracing).toHaveBeenCalled());
  expect(startTracing.mock.calls[0]![1].finish.exposure).toBe(0.75);
  expect(await loaded()).toMatchObject({ exposure: 0.75 });
  localStorage.setItem(SNAPSHOT, '{"exposure":40}');
  expect(await loaded()).toMatchObject({ exposure: 0 });
});

test("the 3D view shows until the first picture is there", async () => {
  const tell = await start();
  expect(startTracing.mock.calls[0]![1]).toMatchObject({ samples: 64, denoise: true });
  expect(startTracing.mock.calls[0]![0].isOrthographic).toBe(false);
  expect(status()).toBe("Getting ready…");
  act(() => tell.onProgress("rendering", 5));
  expect(status()).toBe("5 of 64 samples");
  expect(isSeen()).toBe(false);
  expect(bar().getByRole("button", { name: "Save picture…" }).ariaDisabled).toBe("true");
  act(() => tell.onPicture(canvas, 8, false));
  expect(isSeen()).toBe(true);
  act(() => {
    tell.onPicture(canvas, 64, false);
    tell.onDone();
  });
  expect(status()).toBe("Done, 64 samples");
  expect(bar().queryByRole("button", { name: "Stop" })).toBeNull();
});

const upright: Camera = {
  id: "upright",
  name: "Upright",
  at: [0, -100, 0],
  look_at: [0, 0, 0],
  lens: "orthographic",
  shape: [9, 16],
};
/** Goes to a camera in a view of 1200 × 800 pixels, and gives back what a render is of. */
async function renderFrom(before: () => void = () => {}) {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 1200, 800),
  );
  const file = newFile("Hinge");
  file.documents[0]!.parts.push({ id: "plate", name: "Plate" });
  file.documents[0]!.cameras = [upright];
  openForTest(file);
  useServer.setState(({ solids }) => ({ solids: { ...solids!, parts: [solidForTest()] } }));
  await open();
  await act(async () => useView.setState({ aspect: 1.5 }));
  await act(async () => goTo("upright"));
  await act(async () => before());
  await take();
  await press("Start");
  await vi.waitFor(() => expect(startTracing).toHaveBeenCalled());
  return startTracing.mock.calls[0]![0];
}

test("a render from a camera is only of its picture, also while the view is on its way", async () => {
  const subject = await renderFrom();
  expect(subject).toMatchObject({ width: 735, height: 1306, isOrthographic: true });
  expect(subject.pose).toEqual(poseOf(upright));
});

test("a render is of the whole view after leaving the camera, or without the edge", async () => {
  const subject = await renderFrom(() => slideView(0.1, 0));
  expect(subject).toMatchObject({ width: 1200, height: 800 });
  // Leaving it didn't change how much shows, so the render has all of that too.
  expect(subject.pose).toEqual(useView.getState().pose);
  expect(subject.pose.wide).toBeCloseTo(1.1);
  expect(useRender.getState().render?.ratio).toBe(1.5);
  cleanup();
  startTracing.mockClear();
  useRender.setState({ render: undefined });
  expect(await renderFrom(switchEdge)).toMatchObject({ width: 1200, height: 800 });
});

test("the view is locked meanwhile, and free again afterwards", async () => {
  await start();
  for (const id of ["top", "zoomToFit", "transparency", "section", "sketch", "extrude"] as const)
    expect(whyNotRun(commandOf(id))).toBeTruthy();
  expect(whyNotRun(commandOf("top"))).toBe("Close the snapshot first.");
  // It has a panel of its own, which would close the render.
  expect(whyNotRun(commandOf("newVariable"))).toBe("Close the snapshot first.");
  expect(whyNotRun(commandOf("history"))).toBeUndefined();
  expect(whyNotRun(commandOf("saveCamera"))).toBeUndefined();
  await press("Close snapshot");
  expect(tracing.end).toHaveBeenCalled();
  expect(picture()).toBeNull();
  expect(whyNotRun(commandOf("top"))).toBeUndefined();
});

test("without Denoise, Stop shows all the samples that are there, and Go on makes it better", async () => {
  useRender.setState({ denoise: false });
  const tell = await start();
  act(() => {
    tell.onPicture(canvas, 8, false);
    tell.onProgress("rendering", 20);
  });
  await press("Stop");
  expect(tracing.aim).toHaveBeenLastCalledWith({ samples: 20, denoise: false });
  act(() => {
    tell.onPicture(canvas, 20, false);
    tell.onDone();
  });
  expect(status()).toBe("Stopped at 20 samples");
  await press("Go on");
  expect(tracing.aim).toHaveBeenLastCalledWith(expect.objectContaining({ samples: 64 }));
});

test("with Denoise, Stop removes the grain from what there is, and shows it until then", async () => {
  const tell = await start();
  act(() => {
    tell.onPicture(canvas, 8, false);
    tell.onProgress("rendering", 20);
  });
  expect(isSeen()).toBe(true);
  await press("Stop");
  expect(tracing.aim).toHaveBeenLastCalledWith({ samples: 20, denoise: true });
  act(() => {
    tell.onPicture(canvas, 20, false);
    tell.onProgress("denoising", 20);
  });
  expect(status()).toBe("Removing the grain…");
  expect(isSeen()).toBe(true);
  // That is the last thing it does, so there is nothing to stop or to go on with.
  for (const name of ["Stop", "Go on"]) expect(bar().queryByRole("button", { name })).toBeNull();
  await key("Escape");
  expect(tracing.aim).toHaveBeenCalledOnce();
  act(() => {
    tell.onPicture(canvas, 20, false);
    tell.onDone();
  });
  expect(status()).toBe("Stopped at 20 samples");

  // Denoise can be switched, and it stays stopped. More samples wait for "Go on".
  fireEvent.click(bar().getByLabelText("Denoise"));
  expect(tracing.aim).toHaveBeenLastCalledWith({ samples: 20, denoise: false });
  fireEvent.change(bar().getByLabelText("Samples"), { target: { value: "256" } });
  expect(tracing.aim).toHaveBeenCalledTimes(2);
  await press("Go on");
  expect(tracing.aim).toHaveBeenLastCalledWith(
    expect.objectContaining({ samples: 256, denoise: false }),
  );
});

test("Esc before the first picture makes one of what there is", async () => {
  const tell = await start();
  act(() => tell.onProgress("rendering", 5));
  await act(async () => onKeyDown(new KeyboardEvent("keydown", { key: "Escape" })));
  expect(tracing.aim).toHaveBeenLastCalledWith({ samples: 5, denoise: true });
  act(() => tell.onProgress("rendering", 5));
  expect(status()).toBe("Stopping…");
  // Once more changes nothing, and doesn't start the wait again.
  await act(async () => onKeyDown(new KeyboardEvent("keydown", { key: "Escape" })));
  expect(tracing.aim).toHaveBeenCalledOnce();
  act(() => {
    tell.onPicture(canvas, 5, false);
    tell.onDone();
  });
  expect(status()).toBe("Stopped at 5 samples");
});

test("Stop with nothing to show yet gives up", async () => {
  await start();
  await press("Stop");
  expect(useRender.getState().render).toBeUndefined();
  expect(tracing.end).toHaveBeenCalled();
});

test("samples and Denoise can change while it runs, and the picture stays", async () => {
  const tell = await start();
  fireEvent.change(bar().getByLabelText("Samples"), { target: { value: "256" } });
  expect(tracing.aim).toHaveBeenLastCalledWith(
    expect.objectContaining({ samples: 256, denoise: true }),
  );
  fireEvent.click(bar().getByLabelText("Denoise"));
  expect(tracing.aim).toHaveBeenLastCalledWith(expect.objectContaining({ denoise: false }));
  act(() => tell.onPicture(canvas, 3, false));
  expect(useRender.getState().render?.shown).toBe(3);
  fireEvent.click(bar().getByLabelText("Denoise"));
  expect(isSeen()).toBe(true);
});

test("Save picture asks where, for what shows now", async () => {
  const tell = await start();
  act(() => tell.onPicture(canvas, 8, false));
  const shown = useRender.getState().render!.picture;
  await press("Save picture…");
  expect(useWindow.getState().fileDialog).toBe("picture");
  // It is a copy, as the snapshot goes on getting better behind the window.
  const { toSave } = useBrowsing.getState();
  expect(toSave?.own).toBe("test");
  expect(toSave?.picture).not.toBe(shown);
  expect([toSave?.picture.width, toSave?.picture.height]).toEqual([shown.width, shown.height]);
  expect(useRender.getState().render?.stage).toBe("preparing");
  act(() => useWindow.setState({ fileDialog: undefined }));
  expect(useBrowsing.getState().toSave).toBeUndefined();
});

test("when the parts change, it says so and can be made again", async () => {
  const tell = await start();
  act(() => {
    tell.onPicture(canvas, 64, false);
    tell.onDone();
  });
  // Another message from the engine about the same shapes changes nothing.
  act(() =>
    useServer.setState(({ solids }) => ({
      solids: { ...solids!, parts: solids!.parts.map((part) => ({ ...part })) },
    })),
  );
  expect(bar().queryByRole("button", { name: "Take again" })).toBeNull();
  act(() =>
    useServer.setState(({ solids }) => ({ solids: { ...solids!, parts: [solidForTest()] } })),
  );
  await press("Take again");
  expect(tracing.end).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(startTracing).toHaveBeenCalledTimes(2));
  expect(picture()).toBeTruthy();
});

test("a graphics chip that gives up says so, and the app goes on", async () => {
  const told = vi.spyOn(console, "error").mockImplementation(() => {});
  const tell = await start();
  act(() => tell.onProblem("lost"));
  expect(told).toHaveBeenCalledWith("lost");
  expect(status()).toBe("The graphics chip gave up.");
  expect(bar().getByRole("button", { name: "Take again" })).toBeTruthy();
  await press("Close snapshot");
  expect(whyNotRun(commandOf("top"))).toBeUndefined();
});

test("with no part left, it closes in place of making an empty picture", async () => {
  await start();
  act(() => useServer.setState(({ solids }) => ({ solids: { ...solids!, parts: [] } })));
  await press("Take again");
  expect(useRender.getState().render).toBeUndefined();
  expect(useWindow.getState().notice).toBe("There's no part to take a snapshot of yet.");
});

test("a tool that is opened from the Outline closes it", async () => {
  await start();
  await act(async () => startDuplicating());
  expect(isDuplicating()).toBe(true);
  expect(useRender.getState().render).toBeUndefined();
});

test("another file closes it", async () => {
  await start();
  await act(async () => useServer.setState({ name: "other.ecad.json", file: newFile("Other") }));
  expect(useRender.getState().render).toBeUndefined();
});

/** A render with a picture of 1200 × 800 pixels, in a view of that size. */
async function startLarge() {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 1200, 800),
  );
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
  HTMLElement.prototype.setPointerCapture = () => {};
  const tell = await start();
  act(() => useView.setState({ aspect: 1.5 }));
  act(() => tell.onPicture(large(1200, 800), 64, false));
  return tell;
}
function large(width: number, height: number) {
  const made = document.createElement("canvas");
  Object.assign(made, { width, height });
  return made;
}
const edge = () => {
  const { height, translate, aspectRatio } = screen.getByTestId("picture-edge").style;
  return { height, translate, aspectRatio };
};
const view = () => screen.getByTestId("render");
const box = () => screen.getByTestId("render-picture");
const scroll = (deltaY: number, clientX = 600, clientY = 400) =>
  fireEvent.wheel(view(), { deltaY, clientX, clientY });
const placed = () => [box().style.height, box().style.translate];
function drag(how: { button: number; altKey?: boolean; shiftKey?: boolean }, dx: number, dy = 0) {
  const at = { ...how, buttons: 1, pointerId: 1 };
  fireEvent.pointerDown(view(), { ...at, clientX: 500, clientY: 400 });
  fireEvent.pointerMove(view(), { ...at, clientX: 500 + dx, clientY: 400 + dy });
  fireEvent.pointerUp(view(), at);
}
const WHOLE_PLACE = ["100%", "-50% -50%"];
const run = (id: "zoomIn" | "zoomOut" | "zoomToFit") => act(() => runCommand(commandOf(id)));

test("scrolling zooms the picture towards the mouse, and never past the whole of it", async () => {
  await startLarge();
  const { pose } = useView.getState();
  expect(placed()).toEqual(WHOLE_PLACE);
  expect(screen.queryByTestId("zoom")).toBeNull();
  // The top left corner stays where it is.
  for (let i = 0; i < 5; i++) scroll(-120, 0, 0);
  const { scale, x, y } = useRender.getState().zoom;
  expect(scale).toBeCloseTo(Math.exp(5 * 120 * 0.0013));
  expect([x, y]).toEqual([expect.closeTo(0.5 / scale), expect.closeTo(0.5 / scale)]);
  expect(screen.getByTestId("zoom").textContent).toBe("2.2×");
  for (let i = 0; i < 100; i++) scroll(-120, 300, 300);
  // Few enough pixels to see each.
  expect(useRender.getState().zoom.scale).toBeCloseTo(800 / 48);
  for (let i = 0; i < 100; i++) scroll(120, 900, 100);
  expect(placed()).toEqual(WHOLE_PLACE);
  expect(useView.getState().pose).toEqual(pose);
  // No tiny rest is left either, in steps of another size.
  for (const step of [-100, 100]) for (let i = 0; i < 5; i++) scroll(step, 300, 200);
  expect(screen.queryByTestId("zoom")).toBeNull();
});

test("what slides the view moves the picture, a plain drag too, and what turns it does nothing", async () => {
  await startLarge();
  run("zoomToFit");
  drag({ button: 0 }, 100);
  expect(placed()).toEqual(WHOLE_PLACE);
  for (let i = 0; i < 5; i++) run("zoomIn");
  const { scale } = useRender.getState().zoom;
  for (const how of [
    { button: 0 },
    { button: 2 },
    { button: 0, altKey: true, shiftKey: true },
    { button: 1, shiftKey: true },
  ]) {
    act(() => useRender.setState({ zoom: { scale, x: 0.5, y: 0.5 } }));
    drag(how, 120, -80);
    const { x, y } = useRender.getState().zoom;
    expect([x, y]).toEqual([expect.closeTo(0.5 - 0.1 / scale), expect.closeTo(0.5 + 0.1 / scale)]);
  }
  const before = placed();
  drag({ button: 1 }, 100);
  drag({ button: 0, altKey: true }, 100);
  expect(placed()).toEqual(before);
  // It stops at the edge of the picture.
  drag({ button: 0 }, 1e5, 1e5);
  expect(useRender.getState().zoom.x).toBeCloseTo(0.5 / scale);
});

test("the display and the key that fits everything show the whole picture again", async () => {
  await startLarge();
  run("zoomIn");
  await act(
    async () => void fireEvent.click(screen.getByRole("button", { name: "Whole picture" })),
  );
  expect(placed()).toEqual(WHOLE_PLACE);
  run("zoomIn");
  expect(screen.getByTestId("zoom").textContent).toBe("1.3×");
  await act(async () => onKeyDown(new KeyboardEvent("keydown", { key: "Home" })));
  expect(placed()).toEqual(WHOLE_PLACE);
});

test("the zoom stays when a render goes on or is made again, but not in another size", async () => {
  const tell = await startLarge();
  run("zoomIn");
  const zoomed = placed();
  act(() => tell.onPicture(large(1200, 800), 128, false));
  expect(placed()).toEqual(zoomed);
  // The 3D view shows until there is a picture, and that isn't zoomed.
  act(() => openRender());
  expect(placed()).toEqual(WHOLE_PLACE);
  expect(whyNotRun(commandOf("zoomIn"))).toBe("There's no picture yet.");
  scroll(-120);
  await vi.waitFor(() => expect(startTracing).toHaveBeenCalledTimes(2));
  const again = startTracing.mock.calls[1]![2];
  act(() => again.onPicture(large(1200, 800), 8, false));
  expect(placed()).toEqual(zoomed);
  act(() => again.onPicture(large(900, 600), 8, false));
  expect(placed()).toEqual(WHOLE_PLACE);
  run("zoomIn");
  await press("Close snapshot");
  expect(useRender.getState().zoom.scale).toBe(1);
});

/** Which part of a picture of 9:16, 409 pixels wide at first, is 700 pixels from the left. */
const under = () => {
  const { scale, x } = useRender.getState().zoom;
  return x + (700 - 600) / (((800 / 1.1) * 9 * scale) / 16);
};

test("the edge of a camera's picture stays around it when it is zoomed", async () => {
  await renderFrom();
  const tell = startTracing.mock.calls[0]![2];
  act(() => tell.onPicture(large(735, 1306), 64, false));
  const whole = edge();
  expect(parseFloat(whole.height)).toBeCloseTo(100 / 1.1);
  // What is under the mouse stays there from the start.
  const first = under();
  for (let i = 0; i < 6; i++) {
    scroll(-120, 700, 200);
    expect(under()).toBeCloseTo(first);
  }
  expect(parseFloat(edge().height)).toBeGreaterThan(150);
  expect(box().style).toMatchObject(edge());
  // Or the browser could scroll the whole view sideways.
  for (const zoomed of [box(), screen.getByTestId("picture-edge")])
    expect(zoomed.parentElement!.className).toContain("overflow-clip");
  run("zoomToFit");
  expect(edge()).toEqual(whole);
});
