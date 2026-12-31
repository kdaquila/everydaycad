import { cn } from "cn";
import { type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { Sketch } from "@/format";
import { isSame } from "@/isSame";
import { Icon } from "@/pieces/Icon";
import { Tip } from "@/pieces/Tip";
import { ToolButton, ToolGroup } from "@/pieces/ToolButton";
import { type Bounds, boundsOf, usePanelBounds, WIDTH } from "@/pieces/ToolPanel";
import { solvedIn, useBuilt } from "@/sketch/built";
import { runConstruction } from "@/sketch/construction";
import { askAgain, resetLabel, switchedIn, switchKind } from "@/sketch/dimensions/sizing";
import { typeOf } from "@/sketch/handles";
import { lostIn } from "@/sketch/lost";
import { asShown } from "@/sketch/mirroring";
import { movable } from "@/sketch/moving/pieces";
import { pickRuleAgain } from "@/sketch/pickRule";
import { KINDS, type Rule, rulesOf } from "@/sketch/rules";
import { whatLostBy } from "@/sketch/shown";
import { useOpenSketch, useSketch } from "@/sketch/state";
import { toolCalled } from "@/sketch/tools";
import { startAddingPoint, stopAddingPoint, useAddPoint } from "@/sketch/tools/editing/addPoint";
import {
  change,
  changeType,
  drawFrom,
  goingIn,
  letGoOf,
  lostWords,
  NAMES,
} from "@/sketch/tools/editing/changes";
import { selectItems, useEditing } from "@/sketch/tools/editing/editing";
import { separate, sharing, whyNotSeparate } from "@/sketch/tools/editing/joining";
import { dropPiece, usePiece } from "@/sketch/tools/editing/piece";
import {
  bendOrStraighten,
  dissolve,
  hasType,
  remove,
  TYPES,
  whyNotBend,
  whyNotSplit,
  whyNotType,
} from "@/sketch/tools/editing/reshape";
import { useCurrentDocument } from "@/state/file";
import { useNewVariable } from "@/variables/newVariable";

import { MoveRows } from "./MoveRows";
import { PanelAction, PanelGroup } from "./PanelAction";

/* What can be done with what is selected in the open sketch, in a panel under that of the sketch. */

type Shape = Sketch["shapes"][number];

/** What Delete does, also while a drag is still being saved, or a piece of a line is picked. */
const deleteSelected = (closeGap = false) => toolCalled()?.remove?.(closeGap);

/** A line that deletes. What would go lights up while the mouse is on it. */
function DeleteAction({
  sketch,
  next,
  asked,
  name = "Delete",
  help,
  closesGap = false,
}: {
  sketch: Sketch;
  /** The sketch without it, or why that can't be. */
  next: Sketch | string;
  asked: string[];
  name?: string;
  help: string;
  closesGap?: boolean;
}) {
  const document = useCurrentDocument();
  const [isAimedAt, setIsAimedAt] = useState(false);
  const helps = useMemo(() => {
    if (typeof next === "string") return help;
    const lost = lostWords(sketch, next, asked);
    const needs = whatLostBy(next, sketch, document);
    return [help, lost && `Takes ${lost} with it.`, needs].filter(Boolean).join(" ");
  }, [help, sketch, next, asked, document]);
  useEffect(() => {
    if (!isAimedAt || typeof next === "string") return undefined;
    useEditing.setState({ doomed: goingIn(sketch, next) });
    // Also when it goes away under the mouse, as nothing says that the mouse left it then.
    return () => useEditing.setState({ doomed: [] });
  }, [isAimedAt, sketch, next]);
  return (
    <div
      role="presentation"
      onPointerMove={({ movementX, movementY }) => {
        // Not while the panel only just opened under a mouse that stays still.
        if (movementX !== 0 || movementY !== 0) setIsAimedAt(true);
      }}
      onPointerLeave={() => setIsAimedAt(false)}
      onFocus={() => setIsAimedAt(true)}
      onBlur={() => setIsAimedAt(false)}
    >
      <PanelAction
        icon="delete"
        name={name}
        shortcut={closesGap ? "Shift+Del" : "Del"}
        help={helps}
        whyNot={typeof next === "string" ? next : undefined}
        onClick={() => deleteSelected(closesGap)}
      />
    </div>
  );
}

function DeleteAll({ sketch, ids, help }: { sketch: Sketch; ids: string[]; help: string }) {
  const next = useMemo(() => remove(sketch, ids), [sketch, ids]);
  const isPiece = usePiece(({ piece }) => piece?.cut !== undefined);
  // What goes with a piece is lit up already, for as long as it is picked.
  if (isPiece)
    return (
      <PanelAction
        icon="delete"
        name="Delete this piece"
        shortcut="Del"
        help="Takes out only the piece between the nearest crossings. Esc goes back to the whole line."
        onClick={() => deleteSelected()}
      />
    );
  return <DeleteAction sketch={sketch} next={next} asked={ids} help={help} />;
}

function PointTypes({ sketch, id }: { sketch: Sketch; id: string }) {
  const now = typeOf(sketch, id);
  return (
    <PanelGroup>
      <p className="px-1.5 text-muted">
        Type:{" "}
        <span className="text-text">{TYPES.find(({ type }) => type === now)?.name ?? now}</span>
      </p>
      <div className="mt-1 flex px-1.5">
        <ToolGroup label="Point type">
          {TYPES.map(({ type, name, help }) => {
            const whyNot = whyNotType(sketch, id, type);
            return (
              <ToolButton
                key={type}
                compact
                icon={type}
                name={name}
                help={help}
                whyNot={whyNot}
                isOn={type === now}
                onClick={() => {
                  if (!whyNot) void changeType(id, type);
                }}
              />
            );
          })}
        </ToolGroup>
      </div>
    </PanelGroup>
  );
}

function PointDeletes({ sketch, ids }: { sketch: Sketch; ids: string[] }) {
  useBuilt();
  const [id = ""] = ids;
  const { points } = solvedIn(sketch);
  const [without, joined] = useMemo(
    () => [remove(sketch, ids), dissolve(sketch, points, id)],
    [sketch, points, ids, id],
  );
  return (
    <>
      <DeleteAction
        sketch={sketch}
        next={without}
        asked={ids}
        name="Delete, leave a gap"
        help="Takes the lines at this point with it."
      />
      <DeleteAction
        sketch={sketch}
        next={joined}
        asked={ids}
        name="Delete, close the gap"
        help="Joins the lines on both sides into one."
        closesGap
      />
    </>
  );
}

function ConstructionAction({ shapes }: { shapes: Shape[] }) {
  return (
    <PanelAction
      icon="construction"
      name="Construction"
      shortcut="Q"
      help="Only guides other shapes. It never becomes part of a solid."
      isOn={shapes.every(({ construction }) => construction === true)}
      onClick={runConstruction}
    />
  );
}

/** What only one shape has. */
function ShapeActions({ sketch, shape }: { sketch: Sketch; shape: Shape }) {
  const { id, kind } = shape;
  const isAdding = useAddPoint((state) => state.id === id);
  return (
    <>
      {kind !== "circle" && (
        <PanelAction
          icon="point"
          name="Add a point"
          help="Click on the line afterwards, where the point should go."
          whyNot={whyNotSplit(sketch, id)}
          isOn={isAdding}
          onClick={() => {
            if (!stopAddingPoint()) startAddingPoint(id);
          }}
        />
      )}
      {(kind === "line" || kind === "curve") && (
        <PanelAction
          icon={kind === "line" ? "smooth" : "line"}
          name={kind === "line" ? "Make it a curve" : "Make it straight"}
          whyNot={whyNotBend(sketch, id)}
          onClick={() => {
            dropPiece();
            change((now) => bendOrStraighten(asShown(now), solvedIn(now).points, id));
          }}
        />
      )}
    </>
  );
}

/** For a drawing that is held as one piece, if that is what all of these belong to. */
function LetGoAction({ shapes }: { shapes: Shape[] }) {
  const drawing = shapes[0]?.drawing;
  if (drawing === undefined || shapes.some((shape) => shape.drawing !== drawing)) return null;
  return (
    <PanelAction
      icon="group"
      name={`Let go of ${drawing}`}
      help="It is held as one piece. This makes its lines loose, so that each can be changed and moved by itself."
      onClick={() => letGoOf(drawing)}
    />
  );
}

function RuleActions({ sketch, rule }: { sketch: Sketch; rule: Rule }) {
  const { id } = rule;
  const isLost = lostIn(sketch, rule) !== undefined;
  const isSize = "value" in rule;
  if (!isLost && !isSize) return null;
  return (
    <PanelGroup>
      {isLost && (
        <PanelAction
          icon="rename"
          name="Pick again"
          help="What this was tied to is gone. Ties it to something else."
          onClick={() => pickRuleAgain(id)}
        />
      )}
      {isSize && !isLost && (
        <PanelAction
          icon="dimension"
          name="Change the size"
          help="Double-click its label to do the same."
          onClick={() => askAgain(id)}
        />
      )}
      {isSize && !isLost && switchedIn(sketch, rule) && (
        <PanelAction
          icon="circle"
          name="Diameter"
          isOn={rule.kind === "diameter"}
          onClick={() => switchKind(id)}
        />
      )}
      {isSize && rule.label && (
        <PanelAction
          icon="undo"
          name="Put the label back"
          help="Lets the app find a place for it."
          onClick={() => resetLabel(id)}
        />
      )}
    </PanelGroup>
  );
}

const capital = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

/** What is selected, sorted, and what to call it. */
function sortOut(sketch: Sketch, ids: string[]) {
  const those = new Set(ids);
  const shapes = sketch.shapes.filter(({ id }) => those.has(id));
  const isOne = ids.length === 1;
  const shape = isOne ? shapes[0] : undefined;
  const rule = isOne ? rulesOf(sketch).find(({ id }) => those.has(id)) : undefined;
  const isPoint = isOne && !shape && !rule;
  const title = shape
    ? capital(NAMES[shape.kind])
    : rule
      ? "value" in rule
        ? "Dimension"
        : KINDS[rule.kind].name
      : isPoint
        ? "Point"
        : `${ids.length} things`;
  return { shapes, shape, rule, isPoint, title };
}

function Contents({ sketch, ids }: { sketch: Sketch; ids: string[] }) {
  const { shapes, shape, rule, isPoint } = sortOut(sketch, ids);
  const [id = ""] = ids;
  const items = movable(sketch, ids);
  return (
    <>
      {isPoint && hasType(sketch, id) && <PointTypes sketch={sketch} id={id} />}
      {isPoint && (
        <PanelGroup>
          <PanelAction
            icon="rename"
            name="Draw from here"
            help="Starts the pen at this point."
            onClick={() => drawFrom(id)}
          />
          {sharing(sketch, id) > 1 && (
            <PanelAction
              icon="separate"
              name="Separate"
              help="Gives each line here an end of its own, in the same spot. The one that was drawn first keeps the constraints and dimensions of this point."
              whyNot={whyNotSeparate(sketch, id)}
              onClick={() => void separate(id)}
            />
          )}
        </PanelGroup>
      )}
      {shapes.length > 0 && (
        <PanelGroup>
          <ConstructionAction shapes={shapes} />
          {shape && <ShapeActions sketch={sketch} shape={shape} />}
          <LetGoAction shapes={shapes} />
        </PanelGroup>
      )}
      {rule && <RuleActions sketch={sketch} rule={rule} />}
      {items.length > 0 && (
        <PanelGroup>
          <MoveRows key={items.join()} sketch={sketch} items={items} />
        </PanelGroup>
      )}
      <PanelGroup>
        {isPoint ? (
          <PointDeletes sketch={sketch} ids={ids} />
        ) : (
          <DeleteAll
            sketch={sketch}
            ids={ids}
            help={
              shape
                ? `Takes out the ${NAMES[shape.kind]}.`
                : rule
                  ? "Everything stays where it is, and can move again."
                  : "Takes out all that is selected."
            }
          />
        )}
      </PanelGroup>
    </>
  );
}

const GAP = 8; // pixels between the panels
const EDGE = 6; // pixels to the edge of the window
/** With less room than this under the sketch's panel, it goes beside that. */
const ENOUGH = 200;

/** Where it goes in the window. It never goes by what is in it, or it would jump with each selection. */
export function placeBy(panel: Bounds, view: { width: number; height: number }) {
  const under = panel.bottom + GAP;
  const [room, above] = [view.height - under - EDGE, panel.top - GAP - EDGE];
  const beside = [panel.left - GAP - WIDTH, panel.right + GAP].find(
    (left) => left >= EDGE && left + WIDTH + EDGE <= view.width,
  );
  if (room >= ENOUGH || (beside === undefined && room >= above))
    return { left: panel.left, top: under, maxHeight: room };
  if (beside === undefined)
    return { left: panel.left, bottom: view.height - panel.top + GAP, maxHeight: above };
  // As high as it takes to have enough room.
  const top = Math.max(EDGE, Math.min(panel.top, view.height - 2 * ENOUGH));
  return { left: beside, top, maxHeight: view.height - top - EDGE };
}

/** How far the mouse has to go for a click to be meant for the panel, in pixels. */
const AWAY = 8;

/**
 * Whether the mouse is still where it last pressed something else. The panel can open right under it,
 * and another click there, for a piece of the line or a double click, mustn't press Delete.
 */
function useStrayClicks() {
  const panel = useRef<HTMLElement>(null);
  const pressed = useRef<{ x: number; y: number }>(undefined);
  useEffect(() => {
    const listeners = new AbortController();
    const options = { signal: listeners.signal, capture: true };
    const onPress = ({ clientX: x, clientY: y, target }: PointerEvent) => {
      if (!(target instanceof Node && panel.current?.contains(target))) pressed.current = { x, y };
    };
    const onMove = ({ clientX, clientY }: PointerEvent) => {
      const from = pressed.current;
      if (from && Math.hypot(clientX - from.x, clientY - from.y) > AWAY)
        pressed.current = undefined;
    };
    window.addEventListener("pointerdown", onPress, options);
    window.addEventListener("pointermove", onMove, options);
    return () => listeners.abort();
  }, []);
  return { panel, isStray: () => pressed.current !== undefined };
}

/** The panel of what is selected in the open sketch. It is there while no tool is in use. */
export function SelectionPanel() {
  const sketch = useOpenSketch();
  const tool = useSketch((state) => state.tool);
  const selected = useEditing((state) => state.selected);
  const panel = usePanelBounds((state) => state.bounds);
  // From before it opens, as it opens because of a click.
  const stray = useStrayClicks();
  if (!sketch || !panel || tool !== undefined || !selected.length) return null;
  return (
    <Placed
      sketch={sketch}
      ids={selected}
      panel={panel}
      element={stray.panel}
      isStray={stray.isStray}
    />
  );
}

function measure(element: HTMLElement | null) {
  if (!element) return;
  const below = boundsOf(element);
  if (!isSame(below, usePanelBounds.getState().below)) usePanelBounds.setState({ below });
}

function Placed(props: {
  sketch: Sketch;
  ids: string[];
  panel: Bounds;
  element: RefObject<HTMLElement | null>;
  isStray: () => boolean;
}) {
  const { sketch, ids, panel, element, isStray } = props;
  const isDragged = useEditing((state) => state.moving !== undefined);
  // That one opens in the same place, for a moment. What is typed here stays meanwhile.
  const isCovered = useNewVariable((state) => state.draft !== undefined);
  const { title } = sortOut(sketch, ids);

  // Before it is drawn, so that what has to stay clear of it never jumps.
  useLayoutEffect(() => measure(element.current));
  useEffect(() => {
    const { current } = element;
    if (!current) return undefined;
    const size = new ResizeObserver(() => measure(current));
    size.observe(current);
    return () => {
      size.disconnect();
      usePanelBounds.setState({ below: undefined });
    };
  }, [element]);

  return (
    <section
      ref={element}
      aria-label="Selection"
      className={cn(
        "fixed z-20 flex flex-col overflow-hidden rounded-float bg-float shadow-float",
        isCovered && "hidden",
        // A drag goes on under it.
        isDragged && "pointer-events-none",
      )}
      onMouseDownCapture={(event) => {
        // Or what is under it would get the keyboard.
        if (isStray()) event.preventDefault();
      }}
      onClickCapture={(event) => {
        if (event.detail > 0 && isStray()) event.stopPropagation();
      }}
      style={{ width: WIDTH, ...placeBy(panel, { width: innerWidth, height: innerHeight }) }}
    >
      <header className="flex h-tool shrink-0 items-center bg-input pl-3 font-semibold">
        <span className="mr-auto truncate">{title}</span>
        <Tip name="Deselect" shortcut="Esc">
          <button
            type="button"
            aria-label="Deselect"
            className="flex h-full w-10 items-center justify-center text-muted hover:bg-raised hover:text-text"
            onClick={() => selectItems([])}
          >
            <Icon name="close" />
          </button>
        </Tip>
      </header>
      <div className="min-h-0 overflow-x-hidden overflow-y-auto px-1.5 py-2 [scrollbar-width:thin]">
        <Contents sketch={sketch} ids={ids} />
      </div>
    </section>
  );
}
