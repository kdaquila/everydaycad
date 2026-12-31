import { cn } from "cn";
import { memo, type PointerEvent as ReactPointerEvent } from "react";

import type { Position, Sketch } from "@/format";
import { Tip } from "@/pieces/Tip";
import { useBuilt } from "@/sketch/built";
import { holdLook, type Look } from "@/sketch/holds";
import type { Pixel } from "@/sketch/iconPlaces";
import { useLost } from "@/sketch/lost";
import { passWheel } from "@/sketch/overlay";
import { meet, toPixel } from "@/sketch/plane";
import { useRattle } from "@/sketch/rattle";
import { useShown } from "@/sketch/SketchView";
import { useSolving } from "@/sketch/solving";
import { openSketch, useOpenSketch, useSketch } from "@/sketch/state";
import { hoverItem, selectItems, useEditing } from "@/sketch/tools/editing/editing";
import { lensOf } from "@/view/lens";
import { rayAt } from "@/view/pick";
import { IN_VIEW } from "@/view/useMouse";
import { useView } from "@/view/view";
import { useLengths } from "@/units/now";

import { arrowPoints, type Drawing, tidy } from "./geometry";
import { type Label, labelsOf, offsetTo } from "./labels";
import { askAgain, dropLabel, newDraft, useSizing } from "./sizing";

/* The dimensions of the open sketch, drawn over the view: lines with arrows, and a label to click or drag. */

const NEW = "new";
const CLASHES = "This clashes with others. Change or remove one of them.";

export function DimensionLabels() {
  const saved = useOpenSketch();
  return saved && <Labels saved={saved} />;
}

function useLabels(sketch: Sketch): Label[] {
  // The view moving is what moves these.
  useView();
  useBuilt();
  const place = useSketch((state) => state.open?.place);
  const element = useSketch((state) => state.element);
  const sizing = useSizing();
  useLengths();
  if (!place || !element) return [];
  const lens = lensOf(element);
  const { box, moving } = sizing;
  const draft = newDraft(sketch, sizing);
  const changed = sketch.dimensions.find(({ id }) => id === (moving?.id ?? box?.id));
  const extra = [
    ...(draft ? [{ id: NEW, draft }] : []),
    ...(changed && moving
      ? [{ id: changed.id, draft: { ...changed, label: moving.label }, value: changed.value }]
      : changed && box
        ? [{ id: changed.id, draft: box.draft, value: changed.value }]
        : []),
  ];
  return labelsOf(sketch, (at: Position) => toPixel(place.plane, at, lens), extra);
}

function Labels({ saved }: { saved: Sketch }) {
  const sketch = useShown(saved);
  const labels = useLabels(sketch);
  const tool = useSketch((state) => state.tool);
  const isPlacing = useSizing((state) => state.picks.length > 0);
  const boxId = useSizing((state) => state.box && (state.box.id ?? NEW));
  const isSwaying = useRattle((state) => state.freedoms !== undefined);
  const { selected, hovered, doomed, moving } = useEditing();
  const holding = useSolving((state) => state.holding);
  const clashing = useSolving((state) => state.clashing);
  const lost = useLost(saved);
  if (!labels.length) return null;

  // Another tool takes what is under the labels, and nothing should be in the way of a drag.
  const isBusy = tool !== undefined && tool !== "dimension";
  const isInert = isBusy || isPlacing || isSwaying || moving !== undefined;
  const lookOf = (id: string): Look => {
    if (doomed.includes(id) || lost.has(id) || clashing.includes(id)) return "wrong";
    if (id === NEW) return "plain";
    if (selected.includes(id) || holding.includes(id)) return "selected";
    return hovered === id ? "hovered" : "plain";
  };
  return (
    <fieldset ref={passWheel} aria-label="Dimensions" className="contents">
      <svg className="absolute size-full overflow-visible" aria-hidden="true">
        {labels.map(
          ({ id, drawing }) => drawing && <Lines key={id} drawing={drawing} look={lookOf(id)} />,
        )}
      </svg>
      {labels.map(({ id, text, pixel }) => {
        if (id === boxId) return null; // The box is there.
        const isNew = id === NEW;
        return (
          <LabelButton
            key={id}
            id={id}
            text={text}
            x={pixel.x}
            y={pixel.y}
            look={lookOf(id)}
            isLit={[...selected, ...holding, ...doomed, hovered].includes(id)}
            isSelected={selected.includes(id)}
            isInert={isInert || isNew}
            problem={lost.get(id) ?? (clashing.includes(id) ? CLASHES : undefined)}
          />
        );
      })}
    </fieldset>
  );
}

const LINES: Record<Look, string> = {
  plain: "stroke-hold-line fill-hold-line",
  hovered: "stroke-text fill-text",
  selected: "stroke-selected fill-selected",
  wrong: "stroke-error fill-error",
};

const RIM = 2; // pixels of dark around the lines, or they can't be seen on a part

function Lines({ drawing, look }: { drawing: Drawing; look: Look }) {
  const [main, ...leaders] = drawing.lines.toReversed();
  const width = look === "plain" ? 1.5 : 2.5;
  const arrows = drawing.arrows.map(arrowPoints);
  return (
    <>
      {/* None around the thin lines: they can run along the sketch, and it would hide that. */}
      <g className="stroke-hold" strokeLinejoin="round">
        {main && <Line points={main} width={width + RIM} />}
        {arrows.map((points) => (
          <polygon key={points} points={points} strokeWidth={RIM} />
        ))}
      </g>
      <g className={LINES[look]}>
        {leaders.map((points) => (
          <Line key={wordsOf(points)} points={points} width={1} />
        ))}
        {main && <Line points={main} width={width} />}
        {arrows.map((points) => (
          <polygon key={points} points={points} className="stroke-none" />
        ))}
      </g>
    </>
  );
}

const wordsOf = (points: Drawing["lines"][number]) =>
  points.map(({ x, y }) => `${x},${y}`).join(" ");

const Line = ({ points, width }: { points: Drawing["lines"][number]; width: number }) => (
  <polyline points={wordsOf(points)} strokeWidth={width} className="fill-none" />
);

/** Moving less than this while the button is down, in pixels, is still a click. */
const SLIP = 4;
let press: { x: number; y: number; from: Pixel; wasDragged: boolean } | undefined;

/** The label follows the mouse from where it was taken hold of. It is saved once it is let go. */
function onDrag(id: string, event: ReactPointerEvent) {
  const { open, element } = useSketch.getState();
  if (event.buttons === 0) press = undefined; // It was let go somewhere else.
  if (!press || !open || !element) return;
  const [x, y] = [event.clientX - press.x, event.clientY - press.y];
  if (!press.wasDragged && Math.hypot(x, y) < SLIP) return;
  press.wasDragged = true;
  const sketch = openSketch();
  const dimension = sketch?.dimensions.find((each) => each.id === id);
  const lens = lensOf(element);
  const hit = meet(open.place.plane, rayAt(lens, press.from.x + x, press.from.y + y));
  const label = sketch && dimension && hit && offsetTo(sketch, dimension, hit.at);
  if (label) useSizing.setState({ moving: { id, label: tidy(label) } });
}

/** `from` is where the middle of the label is in the view. */
function onPress(event: ReactPointerEvent<HTMLElement>, from: Pixel) {
  press = undefined;
  if (event.button !== 0) return;
  event.currentTarget.setPointerCapture(event.pointerId);
  press = { x: event.clientX, y: event.clientY, from, wasDragged: false };
}

function onClick(id: string, isAdded: boolean) {
  const wasDragged = press?.wasDragged;
  press = undefined;
  if (wasDragged) return;
  if (useSketch.getState().tool === "dimension") {
    askAgain(id);
    return;
  }
  const { selected } = useEditing.getState();
  const others = selected.filter((each) => each !== id);
  if (!isAdded) selectItems([id]);
  else selectItems(selected.includes(id) ? others : [...others, id]);
}

/** Only drawn again if something about it changed. */
const LabelButton = memo(function LabelButton(props: {
  id: string;
  text: string;
  x: number;
  y: number;
  look: Look;
  isLit: boolean;
  isSelected: boolean;
  isInert: boolean;
  problem?: string;
}) {
  const { id, text, x, y, look, isLit, isSelected, isInert, problem } = props;
  const button = (
    <button
      type="button"
      {...IN_VIEW}
      aria-label={`Dimension ${text}`}
      aria-pressed={isSelected}
      tabIndex={isInert ? -1 : undefined}
      className={cn(
        "absolute h-5.5 -translate-1/2 touch-none rounded-control px-1.5 text-small font-medium whitespace-nowrap",
        isInert ? "pointer-events-none" : "pointer-events-auto cursor-grab",
        holdLook(look, isLit),
      )}
      style={{ left: x, top: y }}
      onPointerDown={(event) => onPress(event, { x, y })}
      onPointerMove={(event) => onDrag(id, event)}
      onPointerUp={dropLabel}
      onPointerCancel={() => {
        press = undefined;
        useSizing.setState({ moving: undefined });
      }}
      // After letting go there is nothing left to stop.
      onLostPointerCapture={() => useSizing.setState({ moving: undefined })}
      onClick={({ shiftKey }) => onClick(id, shiftKey)}
      onDoubleClick={() => askAgain(id)}
      onKeyDown={(event) => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        askAgain(id);
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        selectItems([id]);
        const { clientX, clientY } = event;
        useEditing.setState({ menu: { x: clientX, y: clientY, id, along: 0 } });
      }}
      onPointerEnter={() => hoverItem(id)}
      onPointerLeave={() => hoverItem(undefined)}
      onFocus={() => hoverItem(id)}
      onBlur={() => hoverItem(undefined)}
    >
      {text}
    </button>
  );
  return problem ? (
    <Tip name={text} help={problem} side="bottom">
      {button}
    </Tip>
  ) : (
    button
  );
});
