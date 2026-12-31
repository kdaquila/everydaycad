import type { Sketch } from "@/format";
import { watchOthers } from "@/sketch/afterwards";
import { solvedIn } from "@/sketch/built";
import { endsAt, type PointType } from "@/sketch/handles";
import { asShown, keepMirrored } from "@/sketch/mirroring";
import { bendBy } from "@/sketch/moving/state";
import { keepProjected } from "@/sketch/projecting";
import { KINDS, type Rule, rulesOf } from "@/sketch/rules";
import { sayWhatLost, whatIf, whoLost } from "@/sketch/shown";
import { openSketch, useSketch } from "@/sketch/state";
import { changeLines, currentDocument } from "@/state/file";
import { letGo } from "@/state/linework";
import { say } from "@/state/window";

import { selectItems } from "./editing";
import { hasTies, reshapedIn } from "./move";
import { forget, startFrom } from "./penPath";
import {
  aroundJoined,
  dissolve,
  joinedAt,
  remove,
  rulesLost,
  setType,
  whereShown,
} from "./reshape";

/* What can be done to things in the open sketch, with what has to go along, and what is said about it. */

const count = (many: number, one: string) => `${many} ${one}${many === 1 ? "" : "s"}`;

/** What has to go along with something, in words. `asked` is what was picked to go. */
export function lostWords(before: Sketch, after: Sketch, asked: string[] = []) {
  const lost = rulesLost(before, after);
  const constraints = lost.constraints.filter((id) => !asked.includes(id));
  const dimensions = lost.dimensions.filter((id) => !asked.includes(id));
  return [
    dimensions.length && count(dimensions.length, "dimension"),
    constraints.length && count(constraints.length, "constraint"),
  ]
    .filter(Boolean)
    .join(" and ");
}

/** Everything that wouldn't be there any more, to light it up. */
export function goingIn(before: Sketch, after: Sketch) {
  const left = new Set([...after.points, ...after.shapes].map(({ id }) => id));
  const things = [...before.points, ...before.shapes].map(({ id }) => id);
  const { constraints, dimensions } = rulesLost(before, after);
  return [...things.filter((id) => !left.has(id)), ...constraints, ...dimensions];
}

/** Makes a change. If a constraint or dimension can't stay, the rest stays where it is shown. */
function keepingPlaces(now: Sketch, edit: (now: Sketch) => Sketch) {
  const next = edit(now);
  const { constraints, dimensions } = rulesLost(now, next);
  const lost = [...constraints, ...dimensions];
  if (!lost.length) return next;
  const solved = solvedIn(now);
  return edit(keepMirrored(whereShown(now, solved, lost), solved.points));
}

/** What the areas that extrudes take are called afterwards. */
type Follow = (around: string[]) => string[];
const asIs: Follow = (around) => around;

function apply(
  edit: (now: Sketch) => Sketch | string,
  before: Sketch,
  what: string,
  asked: string[] = [],
  follow: Follow = asIs,
  remade?: ReturnType<typeof joinedAt>,
) {
  const next = edit(before);
  if (typeof next === "string") {
    say(next);
    return;
  }
  const lost = lostWords(before, next, asked);
  const document = currentDocument();
  watchOthers({ sketch: before.id, told: whoLost(before, whatIf(next, document)) });
  changeLines(
    before.id,
    () =>
      keepingPlaces(before, (now) => {
        const edited = edit(now);
        return typeof edited === "string" ? next : edited;
      }),
    follow,
    () => remade,
  );
  const needs = sayWhatLost(before, currentDocument());
  const said = `Deleted ${what}${lost ? `, with ${lost}` : ""}. Ctrl+Z brings it back.`;
  say([said, needs].filter(Boolean).join(" "));
}

const ruleWords = (rule: Rule) =>
  "value" in rule
    ? `the dimension ${rule.value}`
    : `the ${KINDS[rule.kind].name.toLowerCase()} constraint`;

export const NAMES = {
  line: "line",
  curve: "curve",
  arc: "arc",
  circle: "circle",
  conic: "conic curve",
};

/**
 * Deletes points and shapes, and says so. `kept` are points to leave even if nothing uses them, and
 * `also` is what else to do in the same step.
 */
export function deleteItems(
  ids: string[],
  closeGap: boolean,
  kept: string[] = [],
  also = (now: Sketch) => now,
) {
  const sketch = openSketch();
  if (!sketch || !ids.length) return;
  const isPoint = sketch.points.some(({ id }) => id === ids[0]);
  const kind = sketch.shapes.find(({ id }) => id === ids[0])?.kind;
  const rule = rulesOf(sketch).find(({ id }) => id === ids[0]);
  const what =
    ids.length > 1
      ? `${ids.length} things`
      : rule
        ? ruleWords(rule)
        : isPoint || !kind
          ? "the point"
          : `the ${NAMES[kind]}`;
  const isJoining = closeGap && isPoint && ids.length === 1;
  const edit = (now: Sketch) =>
    isJoining
      ? dissolve(asShown(now), solvedIn(now).points, ids[0]!)
      : // Without its constraint, what was projected keeps the shape that it had.
        also(remove(keepProjected(now, solvedIn(now).points), ids, kept));
  if (isJoining)
    apply(edit, sketch, what, ids, aroundJoined(sketch, ids[0]!), joinedAt(sketch, ids[0]!));
  else apply(edit, sketch, what, ids);
}

/** Changes the open sketch, and says so if a constraint can't stay. */
export function change(
  edit: Parameters<typeof changeLines>[1],
  follow: Follow = asIs,
  remade?: Parameters<typeof changeLines>[3],
) {
  const before = openSketch();
  if (!before) return;
  watchOthers({ sketch: before.id });
  changeLines(
    before.id,
    (sketch, file) => keepingPlaces(sketch, (now) => edit(now, file)),
    follow,
    remade,
  );
  const after = openSketch();
  const lost = after && lostWords(before, after);
  if (lost) say(`That took ${lost} with it. Ctrl+Z brings it back.`);
}

/** Gives a point another type. What is tied to a curve there comes along. Says whether it did. */
export async function changeType(id: string, type: PointType) {
  const edit = (now: Sketch) => {
    const { points } = solvedIn(now);
    const lead = endsAt(now, id).map(({ shape }) => shape.id);
    return keepMirrored(setType(asShown(now), points, id, type), points, lead);
  };
  const sketch = openSketch();
  if (sketch && hasTies(sketch, reshapedIn(sketch, edit(sketch))))
    return bendBy(sketch, edit, true);
  change(edit);
  return true;
}

/** Starts the pen at a point that is already there. */
export function drawFrom(id: string) {
  forget();
  selectItems([]);
  useSketch.setState({ tool: "pen" });
  startFrom(id);
}

/** Lets the lines of an imported drawing be changed one by one. */
export function letGoOf(drawing: string) {
  change((now) => letGo(now, drawing));
  say(`The lines of ${drawing} are loose now. Ctrl+Z makes them one piece again.`);
}
