import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";

import { App } from "@/App";
import { commandOf, runCommand } from "@/commands/commands";
import type { Camera, EcadFile } from "@/format";
import { useRender } from "@/render/state";
import { useServer } from "@/server/store";
import { addDocument, newFile } from "@/state/edits";
import { currentDocument, openDocument, redo, undo } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { showPanel, startingWindow, useWindow } from "@/state/window";
import { HOME, zoom } from "@/view/orbit";
import { goHome, isOrthographic, moveTo, useView, wideOf } from "@/view/view";

import { poseOf } from "./pose";
import { useCameras } from "./state";

const user = userEvent.setup({ delay: null });
const cameras = () => currentDocument()?.cameras ?? [];
const names = () => cameras().map(({ name }) => name);
const view = useView.getState;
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
  useView.setState({ pose: HOME, orthographic: false, facing: false, aspect: 1.5 });
  useWindow.setState(startingWindow(1366));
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

test("update, duplicate, rename and delete, and undo takes each of them back", async () => {
  open(withFront);
  act(() => moveTo({ ...HOME, distance: 90 }));
  await choose("Hinge side", "Update from this view");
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
  act(goHome);
  expect(view().pose.wide).toBeCloseTo(wideOf(view()));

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

test("a camera that gets another id is still the one that you went to", async () => {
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
  expect(useCameras.getState().active).toBe("front-2");
  act(() => void undo());
});

/** A finished render. */
function showRender() {
  const picture = Object.assign(document.createElement("canvas"), { width: 1600, height: 900 });
  const done = { stage: "done", samples: 64, shown: 64, picture, parts: [] } as const;
  act(() => useRender.setState({ render: { ...done, parts: [] } }));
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
  for (const name of ["Hinge side", "Save this view", "Update from this view"]) {
    await user.click(screen.getByRole("button", { name }));
    expect(useWindow.getState().notice).toBe("Close the snapshot first.");
  }
  await user.selectOptions(screen.getByLabelText("Lens"), "Perspective");
  await user.selectOptions(screen.getByLabelText("Shape"), "1:1");
  await user.click(screen.getByLabelText("Edge of the picture"));
  expect(view().pose).toBe(pose);
  expect(cameras()).toBe(before);
  expect(edge()).not.toBeNull();
  expect(isRendered()).toBe(true);

  // Without its camera the view shows less around it, so it isn't the view of the render any more.
  await choose("Hinge side", "Delete");
  expect(isRendered()).toBe(false);
});

test("a draft that is saved under another name keeps the camera", async () => {
  open(withFront);
  await user.click(screen.getByRole("button", { name: "Hinge side" }));
  act(() => useServer.setState({ name: "Saved" }));
  expect(useCameras.getState().active).toBe("front");
});
