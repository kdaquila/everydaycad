import { useEffect, useId, useRef } from "react";

import { NumberInput } from "@/pieces/NumberInput";
import { Tip } from "@/pieces/Tip";
import { useOpenSketch, useSketch } from "@/sketch/state";
import { useShown } from "@/sketch/SketchView";
import { keepClear, usePanelsIn } from "@/sketch/clear";
import { useBuilt } from "@/sketch/built";
import { toPixel } from "@/sketch/plane";
import type { Sketch } from "@/format";
import { asLength, inWords, useWorkedOut } from "@/state/workOut";
import { lensOf } from "@/view/lens";
import { useView } from "@/view/view";

import type { Pixel } from "@/sketch/iconPlaces";
import { Said } from "@/pieces/Said";
import { inchesIn } from "@/units/formula";
import { useLengths } from "@/units/now";
import { forFile, whyUnclear } from "@/units/typing";
import { toSize } from "@/state/edits";

import { labelsOf } from "./labels";
import { type Box, escapeBox, keepBox, switchBox, switchedIn, typeSize, useSizing } from "./sizing";

const WIDTH = 150;
/** With what is under it. */
const HEIGHT = 80;
/** From the top to the middle of the field. */
const UP = 16;

const clamp = (value: number, low: number, high: number) =>
  Math.max(low, Math.min(value, Math.max(low, high)));

/** The field for a size, right where its label goes. */
export function SizeBox() {
  const box = useSizing((state) => state.box);
  const sketch = useOpenSketch();
  return box && sketch && <Placed key={box.id ?? "new"} box={box} saved={sketch} />;
}

function Placed({ box, saved }: { box: Box; saved: Sketch }) {
  const spot = useSpot(saved, box);
  return spot && <Field box={box} saved={saved} spot={spot} />;
}

/** The corner of the box, with its field in the middle of the label if there is room for that. */
function useSpot(saved: Sketch, box: Box) {
  useView();
  useBuilt();
  const sketch = useShown(saved);
  const place = useSketch((state) => state.open?.place);
  const element = useSketch((state) => state.element);
  const panels = usePanelsIn(element);
  if (!place || !element) return undefined;
  const lens = lensOf(element);
  const id = box.id ?? "new";
  const labels = labelsOf(sketch, (at) => toPixel(place.plane, at, lens), [
    { id, draft: box.draft },
  ]);
  const pixel = labels.find((label) => label.id === id)?.pixel;
  if (!pixel) return undefined;
  const corner = {
    x: clamp(pixel.x, WIDTH / 2 + 8, lens.width - WIDTH / 2 - 40) - WIDTH / 2,
    y: clamp(pixel.y, 24, lens.height - HEIGHT) - UP,
  };
  return keepClear(corner, { width: WIDTH, height: HEIGHT }, panels, lens);
}

function Field({ box, saved, spot }: { box: Box; saved: Sketch; spot: Pixel }) {
  const { draft, typed, problem, refusals, isBusy } = box;
  const input = useRef<HTMLInputElement>(null);
  const problemId = useId();
  const lengths = useLengths();
  const isInches = draft.kind !== "angle" && lengths.isInches;
  const text = isInches ? forFile(typed) : typed;
  const isFormula = isInches
    ? typed.trim() !== "" && inchesIn(text) === undefined && toSize(text) !== 0
    : !/^\s*[-+]?[\d.]*\s*$/.test(typed);
  const unclear = whyUnclear(text);
  const [result] = useWorkedOut(isFormula && !unclear ? [text] : []);
  const canSwitch = switchedIn(saved, draft) !== undefined;
  const isDiameter = draft.kind === "diameter";

  // The size is there to be typed over.
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  // Leaving the field is how it was used, so what was wrong can only be put right by going back.
  useEffect(() => {
    if (refusals) input.current?.focus();
  }, [refusals]);

  const answer =
    unclear ?? (result && (result.problem ?? `= ${inWords(isInches ? asLength(result) : result)}`));
  return (
    <div
      className="pointer-events-auto absolute z-20 w-[150px]"
      style={{ left: spot.x, top: spot.y }}
      onBlur={(event) => {
        // Another window in front isn't leaving it.
        const isInside = event.currentTarget.contains(event.relatedTarget);
        if (!isInside && document.hasFocus()) void keepBox();
      }}
    >
      <div className="flex gap-1">
        <NumberInput
          ref={input}
          aria-label={box.id ? "Size" : "Size of the new dimension"}
          aria-invalid={Boolean(problem)}
          aria-describedby={problem && problemId}
          autoComplete="off"
          spellCheck={false}
          readOnly={isBusy}
          value={typed}
          className="border-2 border-accent bg-text text-bar aria-invalid:border-error"
          onChange={(event) => typeSize(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" && event.key !== "Escape") return;
            event.preventDefault();
            if (event.key === "Enter") void keepBox();
            else escapeBox();
          }}
        />
        {canSwitch && (
          <Tip
            name="Diameter"
            help={
              draft.items.length === 1
                ? "All the way across, instead of from the center."
                : "Twice the distance: all the way around the construction line."
            }
            side="bottom"
          >
            <button
              type="button"
              aria-label="Diameter"
              aria-pressed={isDiameter}
              className="size-control shrink-0 rounded-control bg-float text-large shadow-float hover:bg-raised aria-pressed:bg-accent aria-pressed:text-on-accent"
              // The keyboard stays in the field, as leaving that would use what is typed.
              onPointerDown={(event) => event.preventDefault()}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                switchBox();
                input.current?.focus();
              }}
            >
              ⌀
            </button>
          </Tip>
        )}
      </div>
      {(problem ?? answer) && (
        <p
          id={problemId}
          className={`mt-1 w-max max-w-64 rounded-control bg-float px-2 py-1 text-small shadow-float ${
            problem ? "text-error-text" : "text-muted"
          }`}
        >
          {problem ? <Said text={problem} /> : answer}
        </p>
      )}
    </div>
  );
}
