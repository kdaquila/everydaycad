import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vite-plus/test";

import type { EcadFile } from "@/format";
import { FRESH } from "@/joint/choice";
import { Slot } from "@/joint/Slot";
import type { Draft } from "@/joint/state";
import { hover, type Picked, useSelection } from "@/model/selection";
import { openForTest } from "@/state/openForTest";
import { useWindow } from "@/state/window";
import { Footer } from "@/window/Footer";

import { lit } from "./lit";

const edge: Picked = { kind: "edge", part: "plate", name: "plate/l1 & plate/top" };
const file: EcadFile = {
  version: 2,
  variables: [],
  documents: [
    {
      id: "d",
      name: "D",
      parts: [{ id: "plate", name: "Plate" }],
      steps: [
        {
          id: "plate",
          name: "Slab",
          kind: "extrude",
          part: "plate",
          sketch: "outline",
          operation: "new",
          extent: { kind: "distance", distance: 10 },
        },
      ],
      joints: [],
    },
  ],
};

afterEach(() => {
  cleanup();
  hover(null);
  useWindow.setState({ hovered: "" });
});

test("a row lights up what it is about, for the mouse and for the keyboard", () => {
  render(
    <button type="button" {...lit(edge)}>
      Top of Slab
    </button>,
  );
  const row = screen.getByRole("button");
  fireEvent.pointerEnter(row);
  expect(useSelection.getState().hovered).toEqual(edge);
  fireEvent.pointerLeave(row);
  expect(useSelection.getState().hovered).toBeNull();
  fireEvent.focus(row);
  expect(useSelection.getState().hovered).toEqual(edge);
  fireEvent.blur(row);
  expect(useSelection.getState().hovered).toBeNull();
});

test("a joint has only words for an edge without a part, and lights it up", () => {
  openForTest(file);
  const draft: Draft = { ...FRESH, documentId: "d", slot: 0, isTouched: false, start: FRESH };
  const pick = { as: "straight", on: edge.name } as const;
  render(<Slot draft={draft} slot="x" label="Red line" empty="" pick={pick} />);
  expect(document.body.textContent).toBe("Red lineTop of Slab");
  fireEvent.focus(screen.getByRole("button", { name: "Take out Top of Slab" }));
  expect(useSelection.getState().hovered).toMatchObject({ kind: "edge", name: edge.name });
});

test("long words of a tool are cut off, and a notice isn't", () => {
  render(<Footer />);
  act(() => useWindow.setState({ hovered: "Middle of the edge between Slab and Hole" }));
  expect(screen.getByText(/^Middle of/).className).toContain("truncate");
  act(() => useWindow.setState({ hovered: "", notice: "Saved." }));
  expect(screen.getByText("Saved.").className).not.toContain("truncate");
});
