import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";

import { usePreview } from "@/model/preview";
import type { Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { openForTest } from "@/state/openForTest";

import { SketchView } from "./SketchView";
import { fileWith, line, sketchForTest } from "./tools/editing/sketchForTest";

const drawn = vi.hoisted((): number[][] => []);
vi.mock("@/view/WideLine", () => ({
  WideLine: ({ points }: { points: Iterable<number> }) => {
    drawn.push([...points]);
    return null;
  },
}));

afterEach(() => {
  act(() => usePreview.setState({ preview: undefined }));
  cleanup();
});

const sketch = sketchForTest({ p1: [0, 10], p2: [5, 10] }, [line("l1", "p1", "p2")]);
/** The line can be held to the edge of a part, and so go up and down with it. */
const solidsAt = (y: number): Solids => ({
  name: "test.ecad.json",
  revision: crypto.randomUUID(),
  parts: [],
  problems: [],
  sketches: [
    {
      id: sketch.id,
      plane: { at: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0] },
      outline: [],
      points: { p1: [0, y], p2: [5, y] },
      radii: {},
      outside: {},
      areas: [],
    },
  ],
});

test("the lines of a sketch go where a preview puts them, and back", () => {
  const file = fileWith(sketch);
  openForTest(file);
  act(() => useServer.setState({ solids: solidsAt(10) }));
  render(<SketchView />);
  expect(drawn.at(-1)).toEqual([0, 10, 0, 5, 10, 0]);
  act(() => usePreview.setState({ preview: { file: { ...file }, solids: solidsAt(20) } }));
  expect(drawn.at(-1)).toEqual([0, 20, 0, 5, 20, 0]);
  act(() => usePreview.setState({ preview: undefined }));
  expect(drawn.at(-1)).toEqual([0, 10, 0, 5, 10, 0]);
});
