import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vite-plus/test";

import { App } from "@/App";
import { commandOf, runCommand } from "@/commands/commands";
import type { EcadFile, Joint, MotionLink } from "@/format";
import { editJoint, whyNotDone as whyNotJoined } from "@/joint/mode";
import { isLooked as isJointLooked } from "@/joint/look";
import { slideTo } from "@/joint/slide";
import { joinedPlaces, useJoint } from "@/joint/state";
import { places } from "@/model/open";
import { select, useSelection } from "@/model/selection";
import { boxForTest } from "@/section/solidsForTest";
import type { SketchPlane } from "@/server/messages";
import type { Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { settled, stopEngine, useEngine } from "@/sketch/engineForTest";
import { currentDocument, openFile, undo, useFile } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";

import { isLooked } from "./look";
import { choosePart, editLink, whyNotDone } from "./mode";
import { useLinking } from "./state";

/* The panel of a Motion Link, with the real engine behind it. */

const PARTS = ["base", "small", "big", "rack"];
const AT: Record<string, SketchPlane> = {
  pin: { at: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0] },
  axle: { at: [60, 0, 0], x: [1, 0, 0], y: [0, 1, 0] },
  rail: { at: [0, 50, 0], x: [0, 1, 0], y: [0, 0, 1] },
};
const joint = (
  id: string,
  name: string,
  part: string,
  kind: "revolute" | "slider" | "cylindrical",
): Joint => ({
  id,
  name,
  kind,
  parts: ["base", part],
  places: [
    { at: { kind: "center", on: "base/s1" }, z: "base/s1" },
    { at: { kind: "center", on: `${part}/s1` }, z: `${part}/s1` },
  ],
});
const file: EcadFile = {
  version: 1,
  variables: [{ name: "teeth", value: 20 }],
  documents: [
    {
      id: "d",
      name: "D",
      parts: PARTS.map((id) => ({ id, name: id })),
      steps: PARTS.map((id) => ({
        id,
        name: id,
        kind: "import",
        part: id,
        file: "box.step",
        solid: id,
      })),
      joints: [
        joint("pin", "Pin", "small", "revolute"),
        joint("axle", "Axle", "big", "revolute"),
        joint("rail", "Rail", "rack", "slider"),
      ],
    },
  ],
};
const rateOf = ({ ratio, reverse }: MotionLink) =>
  (typeof ratio === "number" ? ratio : 0.5) * (reverse ? -1 : 1);

/** Finds where the joints are, and works out the ratios. The only formula here is teeth / 40. */
const build = (built: EcadFile): Solids => ({
  name: "test.ecad.json",
  revision: "1",
  parts: PARTS.map((id) => boxForTest(id, [0, 0, 0], [20, 20, 5])),
  sketches: [],
  problems: [],
  joints: built.documents[0]!.joints.map(({ id }) => ({ id, on: [AT[id]!, AT[id]!] })),
  links: (built.documents[0]!.links ?? []).map((link) => ({ id: link.id, rate: rateOf(link) })),
});

beforeAll(useEngine);
afterAll(stopEngine);
beforeEach(() => {
  useLinking.setState(useLinking.getInitialState(), true);
  useJoint.setState(useJoint.getInitialState(), true);
  useWindow.setState(startingWindow(1366));
  openForTest(file);
  useServer.setState({
    solids: build(file),
    showPreview: (asked) => Promise.resolve(build(asked)),
  });
  select(null);
  render(<App />);
});
afterEach(cleanup);

const links = () => currentDocument()!.links ?? [];
const isWaiting = () => {
  const { draft: joining, look: found } = useJoint.getState();
  if (joining && !isJointLooked(found)) return true;
  const { draft, look } = useLinking.getState();
  return draft !== undefined && !whyNotDone(draft) && !isLooked(look);
};
/** The page builds what is in the file by now, and the engine answers the panel. */
const answered = () =>
  act(async () => {
    useServer.setState({ solids: build(openFile()!), saved: true, isBuilding: false });
    let tries = 0;
    do await settled();
    while (isWaiting() && ++tries < 100);
    const { draft } = useJoint.getState();
    if (isWaiting()) throw new Error((draft && whyNotJoined(draft)) ?? "No answer came.");
  });
const press = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await answered();
};
const panel = () => within(screen.getByRole("form"));
const pick = (name: string) => act(() => select({ kind: "joint", part: "", name }));
const setRatio = async (value: string) => {
  fireEvent.change(panel().getByRole("textbox", { name: /^Ratio/ }), { target: { value } });
  await answered();
};
async function makeGears() {
  act(() => runCommand(commandOf("motionLink")));
  pick("pin");
  pick("axle");
  await answered();
  await setRatio("teeth / 40");
  fireEvent.click(panel().getByRole("checkbox", { name: "Opposite way" }));
  await answered();
  await press("OK");
}
/** How far a part is turned around z, in degrees. */
const turned = (place: ReturnType<ReturnType<typeof places>>) =>
  (place?.turned?.angle ?? 0) * Math.sign(place?.turned?.around[2] ?? 1);

test("a link is made, changed, named and deleted, each as one step to undo", async () => {
  await makeGears();
  expect(links()).toEqual([
    {
      id: "motion-link-1",
      name: "Motion link 1",
      joints: ["pin", "axle"],
      moves: ["turn", "turn"],
      ratio: "teeth / 40",
      reverse: true,
    },
  ]);
  expect(useFile.getState().past).toHaveLength(1);
  expect(useSelection.getState().selected).toMatchObject([{ kind: "link" }]);
  const list = within(screen.getByRole("region", { name: "Motion links" }));
  expect(list.getByText("Pin and Axle · teeth / 40, opposite")).toBeDefined();

  act(() => editLink("motion-link-1"));
  await answered();
  await setRatio("3");
  await press("OK");
  expect(links()).toMatchObject([{ ratio: 3, reverse: true }]);

  act(() => runCommand(commandOf("delete")));
  await answered();
  expect(links()).toEqual([]);
  act(() => void undo());
  act(() => void undo());
  expect(links()).toMatchObject([{ ratio: "teeth / 40" }]);
  act(() => void undo());
  expect(openFile()).toEqual(file);
});

test("clicking a part takes the joint that it moves by", async () => {
  act(() => runCommand(commandOf("motionLink")));
  act(() => choosePart("rack"));
  act(() => choosePart("small"));
  await answered();
  expect(useLinking.getState().draft?.ends).toEqual([
    { joint: "rail", move: "slide" },
    { joint: "pin", move: "turn" },
  ]);
  expect(panel().getByText("How far Rail slides while Pin turns once.")).toBeDefined();
  act(() => choosePart("base"));
  expect(useWindow.getState().notice).toContain("several joints");
});

test("a link that contradicts the others says so, and OK keeps it out", async () => {
  await makeGears();
  act(() => runCommand(commandOf("motionLink")));
  pick("axle");
  pick("pin");
  await answered();
  expect(panel().getByRole("status").textContent).toContain("two ways at once");
  await press("OK");
  expect(links()).toHaveLength(1);
  await setRatio("-2"); // The same as the first one says.
  await press("OK");
  expect(links()).toHaveLength(2);
});

test("playing turns both, and puts them back", async () => {
  await makeGears();
  act(() => editLink("motion-link-1"));
  await answered();
  fireEvent.click(panel().getByRole("button", { name: "Play" }));
  await act(async () => {
    while (Math.abs(turned(places()("small"))) < 5) await settled();
  });
  expect(turned(places()("big"))).toBeCloseTo(-turned(places()("small")) / 2);
  fireEvent.click(panel().getByRole("button", { name: "Stop" }));
  expect(places()("small")).toBeUndefined();
  expect(useFile.getState().past).toHaveLength(1);
});

test("the slider of one joint moves the other one, from one end to the other", async () => {
  await makeGears();
  act(() => editJoint("pin"));
  await answered();
  for (const [value, big] of [
    [100, -50],
    [179, -89.5],
    [-170, 85], // Back the way it came, as each spot of the slider is one place.
  ] as const) {
    act(() => slideTo("angle", value));
    const isThere = () => Math.abs(turned(joinedPlaces(useJoint.getState())?.big) - big) < 0.01;
    // oxlint-disable-next-line no-await-in-loop -- Each one starts from the one before.
    await act(async () => {
      for (let tries = 0; !isThere() && tries < 200; tries++) await settled();
    });
    const now = joinedPlaces(useJoint.getState());
    expect(turned(now?.small)).toBeCloseTo(value);
    expect(turned(now?.big)).toBeCloseTo(big);
  }
});

test("play goes back from where a joint stops", async () => {
  const stopped = structuredClone(file);
  const [home] = stopped.documents;
  home!.links = [
    { id: "l", name: "L", joints: ["pin", "rail"], moves: ["turn", "slide"], ratio: 40 },
  ];
  openForTest(stopped);
  const solids = build(stopped);
  // It is at 0, and can't go on from there.
  const joints = solids.joints!.map((seat) =>
    seat.id === "rail" ? { ...seat, slides: { max: 0 } } : seat,
  );
  const atStop = { ...solids, joints };
  useServer.setState({ solids: atStop, showPreview: () => Promise.resolve(atStop) });
  act(() => editLink("l"));
  await act(async () => {
    for (let tries = 0; isWaiting() && tries < 100; tries++) await settled();
  });
  fireEvent.click(panel().getByRole("button", { name: "Play" }));
  await act(async () => {
    for (let tries = 0; turned(places()("small")) > -5 && tries < 500; tries++) await settled();
  });
  expect(turned(places()("small"))).toBeLessThan(-5);
  fireEvent.click(panel().getByRole("button", { name: "Stop" }));
});

const slidBy = () => useJoint.getState().slid?.at?.distance ?? 0;
/** Moves a slider of the joint, until it has slid by this. Gives back how far it came. */
const slideThere = async (way: "angle" | "distance", value: number, distance: number) => {
  act(() => slideTo(way, value));
  await act(async () => {
    for (let tries = 0; Math.abs(slidBy() - distance) > 0.01 && tries < 200; tries++)
      await settled();
  });
  return slidBy();
};

test("the angle slider of a screw keeps the full turns that it was slid by", async () => {
  const threaded = structuredClone(file);
  const [home] = threaded.documents;
  home!.joints[0] = joint("pin", "Pin", "small", "cylindrical");
  home!.links = [
    { id: "l", name: "L", joints: ["pin", "pin"], moves: ["turn", "slide"], ratio: 5 },
  ];
  openForTest(threaded);
  const solids = { ...build(threaded), links: [{ id: "l", rate: 5 }] };
  useServer.setState({ solids, showPreview: () => Promise.resolve(solids) });
  act(() => editJoint("pin"));
  await act(async () => {
    for (let tries = 0; isWaiting() && tries < 100; tries++) await settled();
  });
  expect(await slideThere("distance", 21, 21)).toBeCloseTo(21); // 4 turns and 72 degrees.
  expect(await slideThere("angle", 90, 21.25)).toBeCloseTo(21.25);
  expect(await slideThere("angle", -90, 18.75)).toBeCloseTo(18.75);
});

test("a joint takes its links with it, and says so first", async () => {
  await makeGears();
  pick("pin");
  act(() => runCommand(commandOf("delete")));
  await answered();
  expect(links()).toHaveLength(1);
  expect(panel().getByText("Motion link 1")).toBeDefined();
  await press("OK");
  expect(links()).toEqual([]);
  expect(currentDocument()!.joints).toHaveLength(2);
  expect(openFile()!.documents[0]).not.toHaveProperty("links");
});
