import { cn } from "cn";

import { areasOf } from "@/area/areas";
import { linesOf, partOfFirst } from "@/sketch/lines";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { Sketch } from "@/format";
import { Icon } from "@/pieces/Icon";
import { MenuAction } from "@/pieces/MenuAction";
import { watchOthers } from "@/sketch/afterwards";
import { solvedIn } from "@/sketch/built";
import { endsAt, type PointType, typeOf } from "@/sketch/handles";
import { toPixel } from "@/sketch/plane";
import { askAgain, resetLabel, switchedIn, switchKind } from "@/sketch/dimensions/sizing";
import { lostIn } from "@/sketch/lost";
import { asShown, keepMirrored } from "@/sketch/mirroring";
import { bendBy } from "@/sketch/moving/state";
import { pickRuleAgain } from "@/sketch/pickRule";
import { keepProjected } from "@/sketch/projecting";
import { KINDS, type Rule, rulesOf } from "@/sketch/rules";
import { openSketch, useOpenSketch, useSketch } from "@/sketch/state";
import { usePixel } from "@/sketch/usePixel";
import { sayWhatLost, whatIf, whatLostBy, whoLost } from "@/sketch/shown";
import { changeLines, currentDocument, useCurrentDocument } from "@/state/file";
import { letGo } from "@/state/linework";
import { say } from "@/state/window";
import { lensOf } from "@/view/lens";

import { aroundSplit } from "./aroundSplit";
import { closeMenu, handlesShown, type MenuAt, selectItems, useEditing } from "./editing";
import { hasTies, reshapedIn } from "./move";
import { forget, startFrom } from "./penPath";
import {
  aroundJoined,
  joinedAt,
  bendOrStraighten,
  dissolve,
  hasType,
  remove,
  rulesLost,
  setType,
  split,
  switchConstruction,
  TYPES,
  whereShown,
  whyNotBend,
  whyNotSplit,
  whyNotType,
} from "./reshape";

/** The menus of points and lines, and the small list of point types. */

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

function TypeActions({ sketch, id }: { sketch: Sketch; id: string }) {
  const now = typeOf(sketch, id);
  return TYPES.map(({ type, name, help }) => (
    <MenuAction
      key={type}
      icon={type}
      name={name}
      help={help}
      isOn={type === now}
      whyNot={whyNotType(sketch, id, type)}
      onClick={() => void changeType(id, type)}
    />
  ));
}

const ASIDE = 16; // pixels from the point
/** About as big as the list gets, with room for the mouse around a handle. */
const [WIDTH, HEIGHT] = [150, 44];
const AROUND = [
  { right: true, below: true },
  { right: true, below: false },
  { right: false, below: true },
  { right: false, below: false },
];

/** The type of the one point that is selected, beside it, and not on its handles. */
export function TypeList({ sketch, id }: { sketch: Sketch; id: string }) {
  const at = solvedIn(sketch).points.get(id);
  const pixel = usePixel(at ?? [0, 0]);
  const open = useSketch((state) => state.open);
  const element = useSketch((state) => state.element);
  if (!at || !pixel || !open || !element || !hasType(sketch, id)) return null;
  const type = typeOf(sketch, id);
  const lens = lensOf(element);
  const tips = handlesShown(sketch, [id]).map(({ to }) => toPixel(open.place.plane, to, lens));
  const isFree = ({ right, below }: (typeof AROUND)[number]) =>
    !tips.some(({ x, y }) => {
      const [across, down] = [(x - pixel.x) * (right ? 1 : -1), (y - pixel.y) * (below ? 1 : -1)];
      return across > 6 && across < ASIDE + WIDTH && down > 6 && down < ASIDE + HEIGHT;
    });
  const { right, below } = AROUND.find(isFree) ?? AROUND[0]!;
  return (
    <div
      className={cn("absolute", !right && "-translate-x-full", !below && "-translate-y-full")}
      style={{
        left: pixel.x + (right ? ASIDE : -ASIDE),
        top: pixel.y + (below ? ASIDE : -ASIDE),
      }}
    >
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger
          aria-label="Point type"
          className="flex h-control items-center gap-1.5 rounded-control bg-float pr-1.5 pl-2 whitespace-nowrap shadow-float hover:bg-raised aria-expanded:bg-raised"
        >
          <Icon name={type} />
          {TYPES.find((each) => each.type === type)?.name}
          <Icon name="down" />
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <TypeActions sketch={sketch} id={id} />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** Starts the pen at a point that is already there. */
function drawFrom(id: string) {
  forget();
  selectItems([]);
  useSketch.setState({ tool: "pen" });
  startFrom(id);
}

const hide = () => useEditing.setState({ doomed: [] });

/** A line in the menu that deletes. What would go lights up while the mouse is on it. */
function DeleteAction({
  sketch,
  next,
  name,
  shortcut,
  help,
  asked,
  onClick,
}: {
  sketch: Sketch;
  next: Sketch | string;
  asked?: string[];
  name: string;
  shortcut: string;
  help: string;
  onClick: () => void;
}) {
  const isPossible = typeof next !== "string";
  const lost = isPossible ? lostWords(sketch, next, asked) : "";
  const document = useCurrentDocument();
  const needs = isPossible ? whatLostBy(next, sketch, document) : "";
  const helps = [help, lost && `Takes ${lost} with it.`, needs].filter(Boolean).join(" ");
  const show = () => useEditing.setState({ doomed: isPossible ? goingIn(sketch, next) : [] });
  return (
    <div
      role="presentation"
      onPointerEnter={show}
      onPointerLeave={hide}
      onFocus={show}
      onBlur={hide}
    >
      <MenuAction
        icon="delete"
        name={name}
        shortcut={shortcut}
        help={helps}
        whyNot={isPossible ? undefined : next}
        onClick={onClick}
      />
    </div>
  );
}

function PointMenu({ sketch, id }: { sketch: Sketch; id: string }) {
  const places = solvedIn(sketch).points;
  return (
    <>
      <MenuAction icon="rename" name="Draw from here" onClick={() => drawFrom(id)} />
      <DropdownMenuSeparator />
      <DeleteAction
        sketch={sketch}
        next={remove(sketch, [id])}
        name="Delete, leave a gap"
        shortcut="Del"
        help="Takes the lines at this point with it."
        onClick={() => deleteItems([id], false)}
      />
      <DeleteAction
        sketch={sketch}
        next={dissolve(sketch, places, id)}
        name="Delete, close the gap"
        shortcut="Shift+Del"
        help="Joins the lines on both sides into one."
        onClick={() => deleteItems([id], true)}
      />
      {hasType(sketch, id) && (
        <>
          <DropdownMenuSeparator />
          <TypeActions sketch={sketch} id={id} />
        </>
      )}
    </>
  );
}

/** Lets the lines of an imported drawing be changed one by one. */
export function letGoOf(drawing: string) {
  change((now) => letGo(now, drawing));
  say(`The lines of ${drawing} are loose now. Ctrl+Z makes them one piece again.`);
}

function ShapeMenu({ sketch, menu: { id, along } }: { sketch: Sketch; menu: MenuAt }) {
  const shape = sketch.shapes.find((each) => each.id === id);
  if (!shape) return null;
  const { drawing } = shape;
  function addPoint() {
    const [areas, lines] = [areasOf(sketch.id), linesOf(sketch)];
    let halves: ReturnType<typeof split>;
    change(
      (now, file) => {
        const { points, rhos } = solvedIn(now);
        halves = split(file, asShown(now), points, id, along, rhos);
        return halves?.sketch ?? now;
      },
      (around) => (halves ? aroundSplit(id, halves.second, along, areas, lines)(around) : around),
      () => {
        if (!halves) return undefined;
        const { sketch: next, point, second } = halves;
        return { split: [id, second], cut: { point, part: partOfFirst(next, id, second) } };
      },
    );
    if (halves) selectItems([halves.point]);
  }
  return (
    <>
      {shape.kind !== "circle" && (
        <MenuAction
          icon="point"
          name="Add a point"
          whyNot={whyNotSplit(sketch, id)}
          onClick={addPoint}
        />
      )}
      {(shape.kind === "line" || shape.kind === "curve") && (
        <MenuAction
          icon={shape.kind === "line" ? "smooth" : "line"}
          name={shape.kind === "line" ? "Make it a curve" : "Make it straight"}
          whyNot={whyNotBend(sketch, id)}
          onClick={() => {
            change((now) => bendOrStraighten(asShown(now), solvedIn(now).points, id));
            selectItems([id]);
          }}
        />
      )}
      <MenuAction
        icon="construction"
        name="Construction"
        shortcut="Q"
        help="Only guides other shapes. It never becomes part of a solid."
        isOn={shape.construction === true}
        onClick={() => change((now) => switchConstruction(now, [id]))}
      />
      {drawing !== undefined && (
        <MenuAction
          icon="group"
          name={`Let go of ${drawing}`}
          help="It is held as one piece. This makes its lines loose, so that each can be changed and moved by itself."
          onClick={() => letGoOf(drawing)}
        />
      )}
      <DropdownMenuSeparator />
      <DeleteAction
        sketch={sketch}
        next={remove(sketch, [id])}
        name="Delete"
        shortcut="Del"
        help={`Takes out the ${NAMES[shape.kind]}.`}
        onClick={() => deleteItems([id], false)}
      />
    </>
  );
}

function RuleMenu({ sketch, id }: { sketch: Sketch; id: string }) {
  const rule = rulesOf(sketch).find((each) => each.id === id);
  const dimension = sketch.dimensions.find((each) => each.id === id);
  const other = dimension && switchedIn(sketch, dimension);
  const isLost = rule && lostIn(sketch, rule) !== undefined;
  return (
    <>
      {isLost && (
        <MenuAction
          icon="rename"
          name="Pick again"
          help="What this was tied to is gone. Ties it to something else."
          onClick={() => pickRuleAgain(id)}
        />
      )}
      {dimension && !isLost && (
        <MenuAction icon="dimension" name="Change the size" onClick={() => askAgain(id)} />
      )}
      {other && !isLost && (
        <MenuAction
          icon="circle"
          name="Diameter"
          isOn={dimension.kind === "diameter"}
          onClick={() => switchKind(id)}
        />
      )}
      {dimension?.label && (
        <MenuAction
          icon="undo"
          name="Put the label back"
          help="Lets the app find a place for it."
          onClick={() => resetLabel(id)}
        />
      )}
      {rule && (isLost || dimension) && <DropdownMenuSeparator />}
      <DeleteAction
        sketch={sketch}
        next={remove(sketch, [id])}
        asked={[id]}
        name="Delete"
        shortcut="Del"
        help="Everything stays where it is, and can move again."
        onClick={() => deleteItems([id], false)}
      />
    </>
  );
}

/** The menu of the point, line or constraint that was right-clicked, at the mouse. */
export function ItemMenu() {
  const menu = useEditing((state) => state.menu);
  const sketch = useOpenSketch();
  if (!menu || !sketch) return null;
  const { x, y, id } = menu;
  const anchor = { getBoundingClientRect: () => new DOMRect(x, y, 0, 0) };
  const isPoint = sketch.points.some((point) => point.id === id);
  return (
    <DropdownMenu
      key={`${id} ${x} ${y}`}
      defaultOpen
      onOpenChange={(isOpen) => {
        if (!isOpen) closeMenu();
      }}
    >
      <DropdownMenuContent anchor={anchor}>
        {rulesOf(sketch).some((rule) => rule.id === id) ? (
          <RuleMenu sketch={sketch} id={id} />
        ) : isPoint ? (
          <PointMenu sketch={sketch} id={id} />
        ) : (
          <ShapeMenu sketch={sketch} menu={menu} />
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
