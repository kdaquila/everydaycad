import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { onKeyDown } from "@/commands/shortcuts";
import type { EcadFile } from "@/format";
import { hover, type Picked, select, useSelection } from "@/model/selection";
import { solidForTest } from "@/model/solidForTest";
import { useServer } from "@/server/store";
import type { Solid, Solids } from "@/server/shapes";
import { currentDocument, openDocument } from "@/state/file";
import { useWindow } from "@/state/window";

import { Footer } from "./Footer";
import { PartsList } from "./PartsList";

const extrude = {
  kind: "extrude",
  sketch: "s",
  operation: "add",
  extent: { kind: "distance", distance: 10 },
} as const;
const file: EcadFile = {
  version: 1,
  variables: [],
  documents: [
    {
      id: "d",
      name: "D",
      parts: [
        { id: "plate", name: "Plate part" },
        { id: "arm", name: "Arm part" },
      ],
      steps: [
        { ...extrude, id: "plate", name: "Slab", part: "plate" },
        { ...extrude, id: "arm", name: "Arm", part: "arm" },
      ],
      joints: [],
    },
  ],
};
const top: Picked = { kind: "face", part: "plate", name: "plate/top" };
const edge: Picked = { kind: "edge", part: "plate", name: "plate/l1 & plate/top" };
const solids: Solids = {
  name: "a.ecad.json",
  revision: "r1",
  sketches: [],
  parts: [solidForTest()],
  problems: [
    { where: "documents/d/steps/arm", message: "This sketch isn't closed." },
    { where: "documents/d/steps/arm/distance", message: "No size." },
    { where: "", message: "Something else." },
  ],
};
const selected = () => useSelection.getState().selected;
const row = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}`) });

beforeEach(() => {
  useServer.setState({ name: "a.ecad.json", file, solids, engine: "ready", isBuilding: false });
  select(null);
  hover(null);
});
afterEach(cleanup);

test("a row selects its part or step, and Shift adds", () => {
  render(<PartsList />);
  fireEvent.click(row("Plate part"));
  expect(selected()).toEqual([{ kind: "part", part: "plate", name: "" }]);
  fireEvent.click(row("Slab"), { shiftKey: true });
  expect(selected()).toHaveLength(2);
  expect(row("Slab").getAttribute("aria-current")).toBe("true");
});

test("every problem of a step is shown on it, and the rest above the list", () => {
  render(<PartsList />);
  expect(row("Arm ?This").textContent).toBe("Arm!This sketch isn't closed.No size.");
  expect(screen.getByRole("region", { name: "Other problems" }).textContent).toBe(
    "Something else.",
  );
});

test("a problem of a joint has the name of the joint", () => {
  const [document] = file.documents;
  const pin = { id: "pin-2", name: "Crank pin", kind: "ball" as const, parts: ["a", "b"] };
  const joints = [
    { ...pin, places: [] as never },
  ] as unknown as (typeof file)["documents"][0]["joints"];
  const problems = [
    { where: `documents/${document!.id}/joints/pin-2`, message: "It can't be met." },
  ];
  useServer.setState({
    file: { ...file, documents: [{ ...document!, joints }] },
    solids: { ...solids, problems },
  });
  render(<PartsList />);
  expect(otherProblems()).toEqual([["Crank pin", "It can't be met."]]);
});

/** Each one above the list, line by line. */
const otherProblems = () =>
  [...screen.getByRole("region", { name: "Other problems" }).children].map((each) =>
    [...each.children].map(({ textContent }) => textContent),
  );

test("a problem in another document says where it is, and a click goes there", () => {
  const lid = {
    ...file.documents[0]!,
    id: "lid",
    name: "Lid",
    steps: [],
    parts: [
      {
        id: "disc",
        name: "Disc",
      },
    ],
  };
  const empty = { id: "new", name: "New", parts: [], steps: [], joints: [] };
  const problems = [
    ...solids.problems,
    { where: "documents/d/steps/arm/start", message: "No size." }, // said once for each step
    { where: "parts/disc", message: "This part can't be drawn." },
    { where: "documents/gone/steps/old", message: "Of a document that was just deleted." },
  ];
  useServer.setState({
    file: { ...file, documents: [...file.documents, lid, empty] },
    solids: { ...solids, problems },
  });
  openDocument("new");
  render(<PartsList />);
  expect(otherProblems()).toEqual([
    ["Something else."],
    ["In D", "Arm: This sketch isn't closed.", "Arm: No size."],
    ["In Lid", "Disc: This part can't be drawn."],
  ]);

  fireEvent.click(screen.getByRole("button", { name: /^In D/ }));
  expect(currentDocument()?.id).toBe("d");
  expect(row("Arm ?This").textContent).toBe("Arm!This sketch isn't closed.No size.");
  expect(otherProblems()).toEqual([
    ["Something else."],
    ["In Lid", "Disc: This part can't be drawn."],
  ]);
});

test("Esc clears the selection", () => {
  select(top);
  onKeyDown(new KeyboardEvent("keydown", { key: "Escape" }));
  expect(selected()).toEqual([]);
});

test("a rebuild keeps what still has its name, and drops the rest", () => {
  select(top);
  select(edge, true);
  const solid = solidForTest();
  // The top was joined to an older face, and the edge is gone.
  solid.faces[0] = { ...solid.faces[0]!, name: "older/top", names: ["older/top", "plate/top"] };
  solid.edges = [];
  useServer.setState({ solids: { ...solids, revision: "r2", parts: [solid] } });
  expect(selected()).toEqual([{ ...top, name: "older/top" }]);
});

const rebuild = (solid: Solid, revision: string) =>
  useServer.setState({ solids: { ...solids, revision, parts: [solid] } });

test("the selection keeps a name while it is still true", () => {
  const near = { ...top, name: "plate/top[near plate/l1]" };
  select(near);
  rebuild(solidForTest(), "r2");
  expect(selected()).toEqual([top]);

  // Now it isn't next to that side any more.
  select(near);
  const solid = solidForTest();
  solid.faces[0]!.beside = [3];
  rebuild(solid, "r3");
  expect(selected()).toEqual([]);
});

test("the selection is named beside its numbers, and the mouse has its own label", () => {
  select(top);
  hover(edge);
  render(<Footer />);
  const measured = screen.getByRole("region", { name: "Measurements" });
  expect(measured.textContent).toMatch(/^Top of Slabplate\/topArea 100 mm²/);
  expect(screen.getByRole("status").textContent).toBe("Edge of Plate partplate/l1 & plate/top");
  act(() => hover(null));
  expect(screen.getByRole("status").textContent).toBe("");
});

const said = () => screen.getByRole("status").textContent;

test("a build that takes long says so, and stops saying so when it is done", async () => {
  vi.useFakeTimers();
  render(<Footer />);
  act(() => useServer.setState({ isBuilding: true }));
  expect(said()).toBe("");
  act(() => void vi.advanceTimersByTime(1100));
  expect(said()).toBe("Still building the last change…");
  act(() => useServer.setState({ isBuilding: false }));
  expect(said()).toBe("");
  vi.useRealTimers();
});

test("clicking a number copies it", async () => {
  const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue();
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  select(top);
  render(<Footer />);
  fireEvent.click(screen.getByRole("button", { name: /Area/ }));
  expect(writeText).toHaveBeenCalledWith("100");
  vi.unstubAllGlobals();
  await vi.waitFor(() => expect(useWindow.getState().notice).toBe("Copied 100."));
});
