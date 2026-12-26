import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { onKeyDown } from "@/commands/shortcuts";
import type { EcadFile } from "@/format";
import { hover, type Picked, select, useSelection } from "@/model/selection";
import { solidForTest } from "@/model/solidForTest";
import { useServer } from "@/server/store";
import type { Solids } from "@/server/shapes";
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
  parts: [solidForTest()],
  problems: [
    { where: "documents/d/steps/arm", message: "This sketch isn't closed." },
    { where: "", message: "Something else." },
  ],
};
const selected = () => useSelection.getState().selected;
const row = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}`) });

beforeEach(() => {
  useServer.setState({ name: "a.ecad.json", file, solids, engine: "ready" });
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

test("a problem is shown on its own step, and the rest above the list", () => {
  render(<PartsList />);
  expect(row("Arm ?This").textContent).toContain("This sketch isn't closed.");
  expect(screen.getByRole("region", { name: "Other problems" }).textContent).toBe(
    "Something else.",
  );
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

test("the footer names the selection, and copies a number", async () => {
  const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue();
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  select(top);
  render(<Footer />);
  expect(screen.getByRole("status").textContent).toBe("Top of Slabplate/top");
  fireEvent.click(screen.getByRole("button", { name: /Area/ }));
  expect(writeText).toHaveBeenCalledWith("100");
  vi.unstubAllGlobals();
  await vi.waitFor(() => expect(useWindow.getState().notice).toBe("Copied 100."));
});
