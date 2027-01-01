import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";

import { App } from "@/App";
import { commandOf, runCommand } from "@/commands/commands";
import type { Camera, EcadFile } from "@/format";
import { onKeyDown } from "@/commands/shortcuts";
import { select, useSelection } from "@/model/selection";
import { solidForTest } from "@/model/solidForTest";
import { closeRender } from "@/render/mode";
import { type Render, useRender, WHOLE } from "@/render/state";
import { useServer } from "@/server/store";
import { addDocument, newFile } from "@/state/edits";
import { currentDocument, openDocument, redo, undo } from "@/state/file";
import { lookOf } from "@/state/materials";
import { openForTest } from "@/state/openForTest";
import { showPanel, startingWindow, useWindow } from "@/state/window";
import { HOME, zoom } from "@/view/orbit";
import { slideView, turnView } from "@/view/pivot";
import {
  isOrthographic,
  leaveCamera,
  moveTo,
  useView,
  type View,
  wideOf,
  zoomAt,
} from "@/view/view";

import { poseOf } from "./pose";
import { useCameras } from "./state";

const user = userEvent.setup({ delay: null });
const cameras = () => currentDocument()?.cameras ?? [];
const names = () => cameras().map(({ name }) => name);
const view = useView.getState;
const label = () => screen.queryByRole("group", { name: "Looking through Hinge side" });
const escape = () => act(() => onKeyDown(new KeyboardEvent("keydown", { key: "Escape" })));
const edge = () => screen.queryByTestId("picture-edge");

const front: Camera = {
  id: "front",
  name: "Hinge side",
  at: [0, -100, 0],
  look_at: [0, 0, 0],
  lens: "orthographic",
  shape: [16, 9],
};
const file = newFile("Document 1");
const withFront: EcadFile = {
  ...file,
  documents: file.documents.map((document) => ({ ...document, cameras: [front] })),
};

beforeEach(() => {
  useCameras.setState(useCameras.getInitialState(), true);
  useSelection.setState({ selected: [] });
  useView.setState({ ...useView.getInitialState(), aspect: 1.5 });
  useWindow.setState(startingWindow(1366));
  useRender.setState(useRender.getInitialState(), true);
});
afterEach(cleanup);

function open(what: EcadFile = file) {
  openForTest(what);
  render(<App />);
  act(() => showPanel("cameras"));
  act(() => useView.setState({ aspect: 1.5 }));
}

async function choose(camera: string, line: string) {
  fireEvent.click(screen.getByRole("button", { name: `Options for ${camera}` }));
  fireEvent.click(await screen.findByRole("menuitem", { name: line }));
}

test("a view is saved with a name, and a click goes back to it", async () => {
  open();
  await user.click(screen.getByRole("button", { name: "Save this view" }));
  await user.keyboard("From the left{Enter}");
  expect(names()).toEqual(["From the left"]);
  expect(cameras()[0]?.shape).toEqual([3, 2]);

  act(() => moveTo({ ...HOME, yaw: 2, distance: 90 }));
  await user.click(screen.getByRole("button", { name: "From the left" }));
  expect(view().pose.distance).toBeCloseTo(HOME.distance, 3);
  expect(Math.sin(view().pose.yaw)).toBeCloseTo(Math.sin(HOME.yaw), 4);
});

test("going to a camera takes its lens along, and leaves the file alone", async () => {
  open(withFront);
  const before = useServer.getState().file;
  await user.click(screen.getByRole("button", { name: "Hinge side" }));
  expect(isOrthographic(view())).toBe(true);
  expect(view().pose.distance).toBe(100);
  expect(useServer.getState().file).toBe(before);

  await user.selectOptions(screen.getByLabelText("Lens"), "Perspective");
  expect(isOrthographic(view())).toBe(false);
  expect(cameras()[0]).not.toHaveProperty("lens");

  act(() => void undo());
  expect(isOrthographic(view())).toBe(true);
  act(redo);
  expect(isOrthographic(view())).toBe(false);
});

test("zooming out from a camera very far away doesn't go in", () => {
  const far = { ...HOME, distance: 30_000 };
  expect(zoom(far, 1.2).distance).toBe(30_000);
  expect(zoom(far, 0.9).distance).toBe(27_000);
});

test("move, duplicate, rename and delete, and undo takes each of them back", async () => {
  open(withFront);
  act(() => moveTo({ ...HOME, distance: 90 }));
  await choose("Hinge side", "Move camera here");
  expect(poseOf(cameras()[0]!).distance).toBeCloseTo(90, 3);
  expect(cameras()[0]).toMatchObject({ id: "front", name: "Hinge side", shape: [16, 9] });
  expect(cameras()[0]).not.toHaveProperty("lens");

  await choose("Hinge side", "Duplicate");
  await user.keyboard("Close{Enter}");
  expect(names()).toEqual(["Hinge side", "Close"]);

  await choose("Hinge side", "Rename");
  await user.keyboard("Wide{Enter}");
  expect(names()).toEqual(["Wide", "Close"]);

  await choose("Wide", "Delete");
  await choose("Close", "Delete");
  expect(currentDocument()).not.toHaveProperty("cameras");
  expect(screen.getByText("No cameras yet")).toBeDefined();

  for (let steps = 0; steps < 6; steps++) act(() => void undo());
  expect(cameras()).toEqual([front]);
  act(redo);
  expect(cameras()[0]?.at).not.toEqual(front.at);
});

test("the view makes room for all of the picture, until its edge is switched off", async () => {
  open(withFront);
  expect(edge()).toBeNull();
  expect(commandOf("pictureEdge").whyNot?.()).toBe("Save a camera or go to one first.");

  await user.click(screen.getByRole("button", { name: "Hinge side" }));
  // The picture is wider than the view, so that decides.
  const wide = (16 / 9 / 1.5) * 1.1;
  expect(view().pose.wide).toBeCloseTo(wide);
  expect(Number.parseFloat(edge()!.style.height)).toBeCloseTo(100 / wide);

  await user.selectOptions(screen.getByLabelText("Shape"), "1:1");
  expect(view().pose.wide).toBeCloseTo(1.1);
  act(() => useView.setState({ aspect: 0.5 }));
  expect(view().pose.wide).toBeCloseTo(2.2);
  // That leaves the camera where it is.
  expect(label()).not.toBeNull();

  act(() => runCommand(commandOf("pictureEdge")));
  expect(edge()).toBeNull();
  expect(view().pose.wide).toBeUndefined();
});

test("a shape from a script is one of the choices", async () => {
  const [document] = withFront.documents;
  open({
    ...withFront,
    documents: [{ ...document!, cameras: [{ ...document!.cameras![0]!, shape: [2.35, 1] }] }],
  });
  await user.click(screen.getByRole("button", { name: "Hinge side" }));
  expect(screen.getByLabelText("Shape")).toHaveProperty("value", "2.35:1");
});

test("the edge goes away with its camera and its document", async () => {
  open(addDocument(withFront, "Other"));
  await user.click(screen.getByRole("button", { name: "Hinge side" }));
  expect(edge()).not.toBeNull();
  act(() => openDocument("other"));
  expect(edge()).toBeNull();
  act(() => openDocument("document-1"));
  expect(edge()).toBeNull();

  await user.click(screen.getByRole("button", { name: "Hinge side" }));
  await choose("Hinge side", "Delete");
  expect(edge()).toBeNull();
  expect(view().frame).toBeUndefined();
});

test("a camera that gets another id is still the one that you look through", async () => {
  open(withFront);
  await user.click(screen.getByRole("button", { name: "Hinge side" }));
  const { file: now } = useServer.getState();
  act(() =>
    useServer.setState({
      file: {
        ...now!,
        documents: now!.documents.map((each) => ({
          ...each,
          // The other one was added by a script, under the same id.
          cameras: [
            { ...front, name: "Theirs" },
            { ...front, id: "front-2" },
          ],
        })),
      },
      newIds: [{ where: ["documents", "document-1", "cameras", "front"], id: "front-2" }],
    }),
  );
  expect(view().camera).toBe("front-2");
  act(() => void undo());
});

/** A finished render. */
function showRender(change: Partial<Render> = {}) {
  const picture = Object.assign(document.createElement("canvas"), { width: 1600, height: 900 });
  const done = { stage: "done", samples: 64, shown: 64, picture, parts: [] } as const;
  act(() => useRender.setState({ render: { ...done, parts: [] } }));
  // The view has no size in a test, so the shape of the picture is given here.
  const { render: started } = useRender.getState();
  act(() => useRender.setState({ render: { ...started!, ...change } }));
}
const isRendered = () => useRender.getState().render !== undefined;

test("a render keeps the edge on top, and the panel leaves its view alone", async () => {
  open(withFront);
  await user.click(screen.getByRole("button", { name: "Hinge side" }));
  showRender();
  const order = screen.getByTestId("render").compareDocumentPosition(edge()!);
  expect(order & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  // The render has only what is inside the edge, so that is where it is, also in another window.
  for (const aspect of [1.5, 0.8]) {
    act(() => useView.setState({ aspect }));
    const { height, aspectRatio } = screen.getByTestId("render-picture").style;
    expect(Number.parseFloat(height)).toBeCloseTo(100 / wideOf(view()));
    expect([height, aspectRatio]).toEqual([edge()!.style.height, edge()!.style.aspectRatio]);
  }

  const { pose } = view();
  const before = cameras();
  await user.click(screen.getByRole("button", { name: "Hinge side" }));
  expect(useWindow.getState().notice).toBe("Close the snapshot first.");
  const close = screen.getByRole("button", { name: "Leave this camera" });
  expect(close.ariaDisabled).toBe("true");
  await user.click(close);
  escape();
  await user.selectOptions(screen.getByLabelText("Lens"), "Perspective");
  await user.selectOptions(screen.getByLabelText("Shape"), "1:1");
  await user.click(screen.getByLabelText("Edge of the picture"));
  expect(view().pose).toBe(pose);
  expect(cameras()).toBe(before);
  expect(edge()).not.toBeNull();
  expect(isRendered()).toBe(true);

  // Without its camera the view is free, so a render would be of all of it.
  await choose("Hinge side", "Delete");
  expect(isRendered()).toBe(false);
});

const saveWithButton = () => user.click(screen.getByRole("button", { name: "Save this view" }));
const saveWithCommand = async () => act(() => runCommand(commandOf("saveCamera")));
const STAGES: [string, Partial<Render>, () => Promise<void>][] = [
  ["preparing", { stage: "preparing", samples: 0, shown: undefined }, saveWithButton],
  ["rendering", { stage: "rendering", samples: 20, shown: 16 }, saveWithCommand],
  ["done", {}, saveWithButton],
];
test.for(STAGES)(
  "a view is saved while a snapshot is %s, which stays as it is",
  async ([, now, save]) => {
    open(withFront);
    act(() => moveTo({ ...HOME, distance: 90, yaw: 2 }));
    showRender({ ratio: 1.4, ...now });
    act(() => useRender.setState({ zoom: { scale: 3, x: 0.3, y: 0.6 } }));
    const [before, { pose }] = [useRender.getState(), view()];
    await save();
    expect(useWindow.getState().notice).toBe("");
    await user.keyboard("The good one{Escape}");
    expect(names()).toEqual(["Hinge side", "The good one"]);
    expect(useRender.getState()).toEqual(before);
    expect(useRender.getState().render).toBe(before.render);
    expect(view().pose).toBe(pose);
    expectFree();

    // All of the picture is in it, as the next shape that is wide enough.
    expect(cameras()[1]?.shape).toEqual([3, 2]);
    act(closeRender);
    expect(view().pose).toBe(pose);
    expect(useRender.getState().zoom).toBe(WHOLE);
    await user.click(screen.getByRole("button", { name: "The good one" }));
    expect(view().pose.distance).toBeCloseTo(90, 3);
    expect(view().pose.target.distanceTo(pose.target)).toBeLessThan(1e-3);
  },
);

test("a camera from a snapshot goes by the shape of the picture, not of the view now", async () => {
  open();
  showRender({ ratio: 1.941 });
  act(() => useView.setState({ aspect: 3 }));
  await saveWithButton();
  // None of the usual shapes is wide enough, and moving back would change the perspective.
  expect(cameras()[0]?.shape).toEqual([1.95, 1]);
  expect(poseOf(cameras()[0]!).distance).toBeCloseTo(HOME.distance, 3);
});

test("saving during a snapshot through a camera gives the same picture again", async () => {
  open(withFront);
  await user.click(screen.getByRole("button", { name: "Hinge side" }));
  showRender({ ratio: 16 / 9 });
  await saveWithButton();
  const { at, look_at, lens, shape } = front;
  expect(cameras()[1]).toMatchObject({ at, look_at, lens, shape });
  expect(view().camera).toBe("front");
  expect(isRendered()).toBe(true);
});

test("with the edge off, a snapshot through a camera is of the whole view, and so is what it saves", async () => {
  open(withFront);
  await user.click(screen.getByRole("button", { name: "Hinge side" }));
  act(() => runCommand(commandOf("pictureEdge")));
  showRender({ ratio: 2.5 });
  await saveWithButton();
  expect(cameras()[1]?.shape).toEqual([2.5, 1]);
});

test("another camera can be moved to the view of a snapshot, but not the one that it's through", async () => {
  const back: Camera = { ...front, id: "back", name: "Back", at: [0, 50, 0], shape: [1, 1] };
  const [document] = file.documents;
  open({ ...file, documents: [{ ...document!, cameras: [front, back] }] });
  await user.click(screen.getByRole("button", { name: "Hinge side" }));
  showRender({ ratio: 16 / 9 });
  const { render: before } = useRender.getState();
  await choose("Back", "Move camera here");
  // It keeps its own shape, so it has to be farther away for all of the width.
  expect(cameras()[1]).toMatchObject({ look_at: [0, 0, 0], shape: [1, 1], lens: "orthographic" });
  expect(poseOf(cameras()[1]!).distance).toBeCloseTo((100 * 16) / 9, 2);
  await choose("Hinge side", "Move camera here");
  expect(cameras()[0]).toEqual(front);
  expect(useRender.getState().render).toBe(before);
  expect(view().camera).toBe("front");
});

const solidAt = (...positions: number[]) => ({
  ...solidForTest(),
  positions: new Float32Array(positions),
});
test("a camera moves back far enough for the ground under a part that is cut open", async () => {
  const post = solidAt(0, 0, 0, 10, 10, 100);
  const top = solidAt(0, 0, 95, 10, 10, 100);
  const narrow: Camera = { ...front, shape: [9, 16] };
  const distanceWith = async (solid: typeof post) => {
    open({ ...file, documents: [{ ...file.documents[0]!, cameras: [narrow] }] });
    act(() => moveTo({ ...HOME, distance: 150 }));
    const look = lookOf(null, "plain");
    const part = { solid, drawn: post, whole: post, look, outline: [], index: 0 };
    showRender({ ratio: 1.5, parts: [part] });
    await choose("Hinge side", "Move camera here");
    const { distance } = poseOf(cameras()[0]!);
    act(closeRender);
    cleanup();
    return distance;
  };
  expect(await distanceWith(top)).toBeCloseTo(await distanceWith(post), 3);
});

test("a draft that is saved under another name keeps the camera", async () => {
  open(withFront);
  await user.click(screen.getByRole("button", { name: "Hinge side" }));
  act(() => useServer.setState({ name: "Saved" }));
  expect(view().camera).toBe("front");
});

/** In the free view nothing says that there is a camera. */
function expectFree() {
  expect(label()).toBeNull();
  expect(edge()).toBeNull();
  expect(screen.queryByLabelText("Lens")).toBeNull();
  const row = screen.getByRole("button", { name: "Hinge side" });
  expect(row.ariaCurrent).not.toBe("true");
  expect(view()).toMatchObject({ camera: undefined, frame: undefined });
}

const LEAVING: [string, () => void][] = [
  ["a turn", () => turnView(0.1, 0)],
  ["a slide", () => slideView(0.1, 0)],
  ["the wheel", () => zoomAt(1.1, { right: 0, up: 0 })],
  ["a side of the cube", () => runCommand(commandOf("top"))],
  ["Zoom to fit", () => runCommand(commandOf("zoomToFit"))],
  ["Reset view", () => runCommand(commandOf("home"))],
  ["another lens", () => runCommand(commandOf("orthographic"))],
];
test.for(LEAVING)("%s leaves the camera", async ([, move]) => {
  open(withFront);
  await user.click(screen.getByRole("button", { name: "Hinge side" }));
  expect(label()).not.toBeNull();
  expect(screen.getByRole("button", { name: "Hinge side" }).ariaCurrent).toBe("true");
  expect(screen.getByLabelText("Lens")).toBeDefined();
  act(move);
  expectFree();
});

const clickClose = () => fireEvent.click(screen.getByRole("button", { name: "Leave this camera" }));
test("its button and Esc leave the camera, and the view stays exactly where it is", async () => {
  open(withFront);
  for (const out of [clickClose, escape]) {
    await user.click(screen.getByRole("button", { name: "Hinge side" }));
    const { pose, orthographic } = view();
    out();
    expectFree();
    expect(view()).toMatchObject({ pose, orthographic });
  }
  // Zoom to fit has no use for the room around the picture.
  expect(view().pose.wide).toBeGreaterThan(1);
  act(() => runCommand(commandOf("zoomToFit")));
  expect(view().pose.wide).toBeUndefined();
});

test("Esc first ends what else there is", async () => {
  open(withFront);
  await user.click(screen.getByRole("button", { name: "Hinge side" }));
  act(() => select({ kind: "origin", part: "", name: "xy" }));
  act(() => runCommand(commandOf("newVariable")));
  escape();
  expect(useSelection.getState().selected).toHaveLength(1);
  expect(label()).not.toBeNull();
  escape();
  expect(useSelection.getState().selected).toEqual([]);
  expect(label()).not.toBeNull();
  // After a click on this it has the keyboard, but nothing is typed in it.
  await user.click(screen.getByLabelText("Edge of the picture"));
  await user.keyboard("{Escape}");
  expectFree();
});

test("Esc in the name of a new camera only ends the typing", async () => {
  open();
  await user.click(screen.getByRole("button", { name: "Save this view" }));
  await user.keyboard("Hinge side{Escape}");
  expect(names()).toEqual(["Hinge side"]);
  expect(label()).not.toBeNull();
});

test("a camera that was left and moved a little keeps the size of its picture", async () => {
  open(withFront);
  await user.click(screen.getByRole("button", { name: "Hinge side" }));
  act(() => slideView(0.1, 0));
  const { pose } = view();
  await choose("Hinge side", "Move camera here");
  expect(label()).not.toBeNull();
  expect(view().pose.distance).toBeCloseTo(100);
  expect(view().pose.wide).toBeCloseTo(pose.wide!);
  expect(view().pose.target.distanceTo(pose.target)).toBeLessThan(1e-3);
});

test("undo takes the view along with the camera that you look through, but not a free one", async () => {
  open(withFront);
  act(() => moveTo({ ...HOME, distance: 90 }));
  await choose("Hinge side", "Move camera here");
  act(() => void undo());
  expect(view()).toMatchObject({ camera: "front", orthographic: true });
  expect(view().pose.distance).toBeCloseTo(100);
  act(redo);
  expect(view()).toMatchObject({ camera: "front", orthographic: false });
  expect(view().pose.distance).toBeCloseTo(90, 3);

  act(leaveCamera);
  const { pose } = view();
  act(() => void undo());
  expect(cameras()).toEqual([front]);
  expect(view().pose).toBe(pose);
  expectFree();
});

/** How much shows, as a distance. */
const seen = ({ pose }: View) => pose.distance * (pose.wide ?? 1);
test("a view that is saved after leaving a wide camera has all in its picture that you saw", async () => {
  open(withFront);
  act(() => useView.setState({ aspect: 0.75 }));
  await user.click(screen.getByRole("button", { name: "Hinge side" }));
  escape();
  const before = seen(view());
  await user.click(screen.getByRole("button", { name: "Save this view" }));
  expect(cameras()[1]?.shape).toEqual([3, 4]);
  expect(seen(view())).toBeCloseTo(before, 2);
  expect(view().camera).toBe(cameras()[1]?.id);
});

test("the camera that you look through can't be moved to where it is", async () => {
  open(withFront);
  await user.click(screen.getByRole("button", { name: "Hinge side" }));
  const before = useServer.getState().file;
  await choose("Hinge side", "Move camera here");
  expect(useServer.getState().file).toBe(before);
});
