import { useMemo } from "react";
import { Vector3 } from "three";
import { create } from "zustand";

import type { Sketch } from "@/format";
import { fitting } from "@/model/fits";
import { hover, isOnlyCounted, useSelection } from "@/model/selection";
import { isMadeByCut } from "@/section/cut";
import { visibleSolids } from "@/section/shown";
import type { Edge } from "@/server/shapes";
import { useServer } from "@/server/store";
import { tryAdding } from "@/sketch/adding";
import { placeOf } from "@/sketch/built";
import { quartersCalled, whyNotAll, whyNotTie, wholeFrom } from "@/sketch/outside";
import { BUSY, askBefore, exactlyBefore, useBefore } from "@/sketch/partBefore";
import type { Plane } from "@/sketch/plane";
import { isProjected, projectedIn, withAll } from "@/sketch/projecting";
import { readQuarter, whichQuarters } from "@/sketch/quarters";
import { edgesOf } from "@/sketch/sides";
import { drawnNow, openSketch, useOpenSketch, useSketch } from "@/sketch/state";
import type { Spot } from "@/sketch/tools";
import { currentDocument } from "@/state/file";
import { say, useWindow } from "@/state/window";
import { lensOf, pixelIn } from "@/view/lens";
import { pickFace } from "@/view/pick";
import { WideLine } from "@/view/WideLine";

import { LitEdge } from "../constraints/picking";

/* Projects all edges around a face in one click. Each of them then follows its own edge. */

type Named = { part: string; name: string };

/** The face under the mouse, and why a click there brought in nothing. */
const useWhole = create<{ aimed?: Named; refused?: string }>(() => ({}));

const isSameFace = (one?: Named, other?: Named) =>
  one?.part === other?.part && one?.name === other?.name;

/** Forgets a refusal, once the mouse is somewhere else. */
function takeBack() {
  const { refused } = useWhole.getState();
  if (refused !== undefined && useWindow.getState().notice === refused) say("");
}

interface Around {
  edge: Edge;
  /** Why the sketch can't have it. */
  problem?: string;
  /** What isn't in the sketch yet: itself, or quarters of it if it is a tilted circle. */
  names: string[];
}

const CHANGED =
  "Later steps changed that face, so it can't be found as it was where this sketch is made. Click its edges instead.";

function around(sketch: Sketch, { part, name }: Named): Around[] | string | undefined {
  const now = useServer.getState().solids?.parts.find(({ id }) => id === part);
  if (now?.mesh) return "That is a mesh, so it has no edges to project.";
  const solids = exactlyBefore(sketch.id);
  const plane = placeOf(sketch)?.plane;
  if (typeof solids !== "object") return solids;
  if (!plane) return undefined;
  const document = currentDocument();
  const late = isOnlyCounted(name) ? undefined : whyNotTie(document, sketch, name);
  if (late) return late;
  const all = solids.flatMap((solid) => solid.faces.map((face) => ({ solid, face })));
  // A later step can have cut it in pieces since, or a combine can have put it on another part.
  const exact = all.filter(({ face }) => face.name === name);
  const like = solids.flatMap((solid) =>
    fitting(name, solid.faces, solid.faces).map((face) => ({ solid, face })),
  );
  const [found, ...others] = exact.length ? exact : like;
  if (!found || others.length) return CHANGED;
  const { solid, face } = found;
  const edges = edgesOf(solid, face);
  if (!edges.length) return "There are no edges around that face.";
  // The same edge can go by a longer or a shorter name since it was projected.
  const there = [...projectedIn(sketch).values()].flatMap((each) => {
    const quarter = readQuarter(each);
    return fitting(quarter?.edge ?? each, edges, solid.faces).map((edge) => ({ edge, quarter }));
  });
  return edges.map((edge) => {
    const problem = whyNotTie(document, sketch, edge.name) ?? whyNotAll(wholeFrom(plane, edge));
    const mine = there.filter((each) => each.edge === edge);
    const four = quartersCalled(sketch, edge.name);
    const quarters = four?.map(({ quarter }) => quarter) ?? [];
    const towards = mine.flatMap(({ quarter }) => quarter?.toward ?? []);
    const known = whichQuarters(quarters, towards);
    const missing = four?.filter(({ quarter }) => !known.includes(quarter));
    // What came in when it had another shape doesn't count, as that is lost.
    const isThere = mine.some(({ quarter }) => !quarter) || isProjected(sketch, edge.name);
    const names = missing?.map((each) => each.name) ?? (isThere ? [] : [edge.name]);
    return { edge, problem, names };
  });
}

/** What a click there would bring in, or why it brings in nothing. */
function toAdd(found: Around[]): string[] | string {
  const news = found.filter(({ names }) => names.length);
  if (!news.length) return "All edges of that face are in the sketch already.";
  const wrong = news.filter(({ problem }) => problem !== undefined);
  if (!wrong.length) return news.flatMap(({ names }) => names);
  const why = [...new Set(wrong.map(({ problem }) => problem))].join(" ");
  const many = wrong.length === found.length ? "any" : String(wrong.length);
  return `This sketch can't have ${many} of the ${found.length} edges of that face, so none came in. They are red. ${why}`;
}

function faceUnder({ event }: Spot): Named | undefined {
  const { element } = useSketch.getState();
  if (!element) return undefined;
  const { x, y } = pixelIn(element, event);
  const face = pickFace(visibleSolids(), lensOf(element), x, y);
  return face && !isMadeByCut(face) ? { part: face.part, name: face.name } : undefined;
}

export function move(spot: Spot) {
  const sketch = openSketch();
  const aimed = sketch && faceUnder(spot);
  const { element } = useSketch.getState();
  if (element) element.style.cursor = aimed ? "pointer" : "";
  if (sketch && aimed) void askBefore(sketch.id);
  const { aimed: before, refused } = useWhole.getState();
  const isSame = isSameFace(before, aimed);
  // The name of the face would hide why it was refused.
  if (!isSame || refused === undefined) hover(aimed ? { kind: "face", ...aimed } : null);
  if (isSame) return;
  takeBack();
  useWhole.setState({ aimed, refused: undefined });
}

export function leave() {
  takeBack();
  useWhole.setState({ aimed: undefined, refused: undefined });
  if (useSelection.getState().hovered) hover(null);
  const { element } = useSketch.getState();
  if (element) element.style.cursor = "";
}

export function press(spot: Spot) {
  const face = faceUnder(spot);
  if (!face) return false;
  void add(face);
  return true;
}

async function add(face: Named) {
  const id = openSketch()?.id;
  if (id === undefined) return;
  const solid = await askBefore(id);
  const sketch = openSketch();
  if (sketch?.id !== id) return;
  const found = typeof solid === "string" ? solid : around(sketch, face);
  if (found === undefined) return;
  const names = typeof found === "string" ? found : toAdd(found);
  if (typeof names === "string") {
    hover(null);
    useWhole.setState({ aimed: face, refused: names });
    say(names);
    return;
  }
  const { isConstruction } = useSketch.getState();
  let isLost = false;
  await tryAdding(
    (now, file) => {
      const next = withAll(file, now, names);
      isLost = !next;
      return next && next !== now ? drawnNow(now, next, isConstruction) : now;
    },
    { keepRepeats: true },
  );
  if (isLost) say(BUSY);
}

/** Where the edge is in space, by the x and y of the sketch and how high it is over that. */
function inSketch(plane: Plane, line: Float32Array) {
  const at = new Vector3();
  const points = new Float32Array(line.length);
  for (let from = 0; from < line.length; from += 3) {
    at.fromArray(line, from).sub(plane.at);
    points.set([at.dot(plane.x), at.dot(plane.y), at.dot(plane.out)], from);
  }
  return points;
}

/** The outline of the face, red where the sketch can't have it, and what would come in. */
export function Preview() {
  const aimed = useWhole((state) => state.aimed);
  const sketch = useOpenSketch();
  const isDashed = useSketch((state) => state.isConstruction);
  const known = useBefore();
  // What is known of the part comes later than the face, so this asks again then.
  const found = useMemo(
    () => (known && sketch && aimed ? around(sketch, aimed) : undefined),
    [known, sketch, aimed],
  );
  const plane = sketch && placeOf(sketch)?.plane;
  if (!found || typeof found === "string" || !plane) return null;
  const isAdding = typeof toAdd(found) !== "string";
  return found.map(({ edge, problem, names }) => (
    <group key={edge.name}>
      <WideLine
        points={inSketch(plane, edge.line)}
        color={problem !== undefined && names.length ? "error" : "hovered"}
        width={4}
        onTop
      />
      {isAdding && names.length > 0 && <LitEdge name={edge.name} isDashed={isDashed} />}
    </group>
  ));
}
