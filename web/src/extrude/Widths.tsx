import { cn } from "cn";
import type { ReactNode } from "react";

import { Icon } from "@/pieces/Icon";
import { LabelledRow, NumberField } from "@/pieces/fields";
import { Tip } from "@/pieces/Tip";
import { ToolGroup } from "@/pieces/ToolButton";
import { newWidthId, toSize } from "@/state/edits";
import { baseDocument, baseFile } from "@/saving/made";
import { inWords, useWorkedOut } from "@/state/workOut";
import { Said } from "@/pieces/Said";
import { plainSize } from "@/units/formula";
import { lengthsNow } from "@/units/now";

import { problemAt, useLook } from "./look";
import { choose, chooseNarrowing } from "./mode";
import { nameOfPoint } from "./pickAbout";
import { type Draft, type Goes, type NarrowsBy, type TypedWidth, useExtrude } from "./state";
import { byOf, depthLeft, narrowingProblem, problemsOf, roundness, sizesOf } from "./tapering";

/** What a new one starts with in mm, so that it shows at once. */
const DEPTH = 3;
const OUT = 2;
/** In mm. With less than this left, there is nothing after the widths. `tapering.py` has the same. */
const SHORT = 1e-5;

/** Adds one after the others. */
function addWidth() {
  const { draft } = useExtrude.getState();
  const [file, document] = [baseFile(), baseDocument()];
  if (!draft || !file || !document) return;
  const across = roundness();
  const taken = draft.widths.map(({ id }) => id);
  const lengths = lengthsNow();
  const [depth, out] = [lengths.usual(DEPTH), lengths.usual(OUT)];
  const wide = (across?.widest ?? 0) + 2 * (plainSize(out) ?? OUT);
  const diameter = lengths.isInches ? lengths.dragged(wide, true) : Number(wide.toFixed(1));
  const size = across === undefined ? { out } : { diameter: String(diameter) };
  const added = { id: newWidthId(file, document, taken), depth, taper: "", ...size };
  choose({ widths: [...draft.widths, added] });
}

function changeWidth(id: string, change: Partial<TypedWidth>) {
  const { draft } = useExtrude.getState();
  if (draft)
    choose({
      widths: draft.widths.map((width) => (width.id === id ? { ...width, ...change } : width)),
    });
}

function removeWidth(id: string) {
  const { draft } = useExtrude.getState();
  if (draft) choose({ widths: draft.widths.filter((width) => width.id !== id) });
}

const SMALL_BUTTON = "self-start rounded-control px-1 -mx-1 text-muted hover:text-text";

/** One piece of the extrude. All of them look the same. */
function Piece({
  name,
  onRemove,
  children,
}: {
  name: string;
  onRemove?: () => void;
  children: ReactNode;
}) {
  const remove = `Remove ${name.toLowerCase()}`;
  return (
    <fieldset className="flex flex-col gap-2 border-l-2 border-border pl-2">
      <legend className="sr-only">{name}</legend>
      <div className="flex items-center justify-between">
        <span aria-hidden>{name}</span>
        {onRemove && (
          <Tip name={remove}>
            <button
              type="button"
              aria-label={remove}
              className="rounded-control p-0.5 text-muted hover:text-text [&_svg]:size-3.5"
              onClick={onRemove}
            >
              <Icon name="close" />
            </button>
          </Tip>
        )}
      </div>
      {children}
    </fieldset>
  );
}

/** One width, with what the engine says about it at the field that it is about. */
function WidthFields({ width, number }: { width: TypedWidth; number: number }) {
  const { id, depth, out = "", diameter = "", taper } = width;
  const by = byOf(width);
  const across = roundness();
  const typed = problemsOf(width);
  const found = (field: string) => problemAt(`widths/${id}/${field}`);
  const change = (next: Partial<TypedWidth>) => changeWidth(id, next);
  return (
    <Piece name={`Width ${number}`} onRemove={() => removeWidth(id)}>
      {by === "diameter" ? (
        <NumberField
          label="Diameter"
          value={diameter}
          problem={typed.diameter ?? found("diameter")}
          onChange={(value) => change({ diameter: value })}
        />
      ) : (
        <NumberField
          label="Out by"
          placeholder="0"
          value={out}
          problem={found("out")}
          onChange={(value) => change({ out: value })}
        />
      )}
      {/* Other areas can have been picked since. */}
      {by === "diameter" && across === undefined && (
        <button
          type="button"
          className={cn(SMALL_BUTTON, "text-small")}
          onClick={() => change({ diameter: undefined, out: "" })}
        >
          Say how far out instead
        </button>
      )}
      <NumberField
        label="Depth"
        placeholder={taper.trim() ? "as needed" : ""}
        value={depth}
        problem={typed.depth ?? found("depth")}
        onChange={(value) => change({ depth: value })}
      />
      <NumberField
        label="Taper"
        unit="°"
        placeholder="0"
        value={taper}
        problem={typed.taper ?? found("taper")}
        onChange={(value) => change({ taper: value })}
      />
    </Piece>
  );
}

const NARROWINGS: [NarrowsBy, string][] = [
  ["taper", "Taper"],
  ["size", "End size"],
];

/** The point of the sketch that stays where it is, to click in the view, or else the middle. */
function AboutRow({ about, isPickingAbout }: Draft) {
  const problem = problemAt("about");
  return (
    <div>
      <div className="grid grid-cols-[78px_minmax(0,1fr)] items-center gap-2">
        <span id="scales-about" className="text-muted">
          About
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            id="scales-about-button"
            aria-labelledby="scales-about scales-about-button"
            aria-pressed={isPickingAbout}
            className="min-h-control min-w-0 flex-1 rounded-control bg-well px-2 py-1 text-left wrap-anywhere hover:bg-raised aria-pressed:bg-accent aria-pressed:text-on-accent"
            onClick={() => choose({ isPickingAbout: !isPickingAbout })}
          >
            {isPickingAbout ? "Click a point" : about ? nameOfPoint(about) : "The middle"}
            {about && !isPickingAbout && (
              <span className="block text-small text-muted">{about}</span>
            )}
          </button>
          {about && (
            <Tip name="Back to the middle">
              <button
                type="button"
                aria-label="Back to the middle"
                className="rounded-control p-0.5 text-muted hover:text-text [&_svg]:size-3.5"
                onClick={() => choose({ about: undefined, isPickingAbout: false })}
              >
                <Icon name="close" />
              </button>
            </Tip>
          )}
        </div>
      </div>
      {problem && (
        <p className="mt-1 ml-21.5 text-small text-error-text">
          <Said text={problem} />
        </p>
      )}
    </div>
  );
}

/** Where it has its end size, if that isn't plain. */
function whereItEnds({ goes, back }: Draft) {
  if (goes === "all") return "It has this size where it comes out of the part.";
  if (goes !== "distance") return "It has this size at the farthest place of its end.";
  return back.trim() ? "Both ends have this size." : "";
}

/** How what is as drawn gets narrower or wider, which is all of it when there are no widths. */
function Narrowing({ draft }: { draft: Draft }) {
  const { narrowsBy, taper, endSize } = draft;
  const field = narrowsBy === "taper" ? "taper" : "end_size";
  const problem = narrowingProblem(draft) ?? problemAt(field);
  return (
    <>
      <ToolGroup label="How it gets narrower or wider">
        {NARROWINGS.map(([each, name]) => (
          <button
            key={each}
            type="button"
            aria-pressed={narrowsBy === each}
            className="h-control flex-1 hover:bg-raised aria-pressed:bg-accent aria-pressed:text-on-accent"
            onClick={() => chooseNarrowing(each)}
          >
            {name}
          </button>
        ))}
      </ToolGroup>
      {narrowsBy === "taper" ? (
        <NumberField
          label="Taper"
          unit="°"
          placeholder="0"
          value={taper}
          problem={problem}
          onChange={(typed) => choose({ taper: typed })}
        />
      ) : (
        <>
          <NumberField
            label="End size"
            unit="%"
            placeholder="100"
            value={endSize}
            problem={problem}
            onChange={(typed) => choose({ endSize: typed })}
          />
          <AboutRow {...draft} />
          <p className="text-small text-muted">
            It keeps its proportions on the way, and holes in it get smaller or bigger along with
            it. {whereItEnds(draft)}
          </p>
        </>
      )}
    </>
  );
}

/** How deep it is where that isn't a number. */
const ENDS: Record<Exclude<Goes, "distance">, string> = {
  face: "Up to the face",
  next: "Up to the next face",
  all: "Through all",
};

/** How deep what comes after the widths is. */
function useDepthLeft(draft: Draft) {
  const { goes } = draft;
  const sizes = goes === "distance" ? sizesOf(draft).map(toSize) : [];
  const formulas = [...new Set(sizes.flatMap((size) => (typeof size === "string" && size) || []))];
  const found = useWorkedOut(formulas);
  if (goes !== "distance") return ENDS[goes];
  const left = depthLeft(draft, (typed) => {
    return plainSize(typed) ?? found[formulas.indexOf(typed.trim())]?.value;
  });
  if (left === undefined) return "What is left";
  return left < SHORT ? "Nothing left" : inWords({ value: left, length: 1 });
}

/** What comes after the widths. */
function AsDrawn({ draft }: { draft: Draft }) {
  const depth = useDepthLeft(draft);
  return (
    <Piece name="As drawn">
      <LabelledRow label="Depth">
        <span className="wrap-anywhere">{depth}</span>
      </LabelledRow>
      <Narrowing draft={draft} />
      {draft.narrowsBy === "taper" && draft.goes === "distance" && draft.back.trim() && (
        <p className="text-small text-muted">This taper is on the back too.</p>
      )}
    </Piece>
  );
}

/** How the width of an extrude changes along the way. */
export function Widths({ draft }: { draft: Draft }) {
  useLook(); // What the engine found.
  const { narrowsBy, taper, widths } = draft;
  const hasWidths = widths.length > 0;
  const isAnyOut = widths.some((width) => byOf(width) === "out");
  const own = narrowsBy === "taper" ? taper : "";
  const isAnyTaper = [own, ...widths.map((width) => width.taper)].some((each) => each.trim());
  const whole = problemAt("widths");
  const aboutTaper = isAnyTaper && (
    <p className="text-small text-muted">
      {hasWidths ? "With a taper, it" : "It"} gets narrower on the way from the sketch, or wider
      with less than 0.{!isAnyOut && " Holes in it do the opposite."}
    </p>
  );
  return (
    <>
      {!hasWidths && (
        <>
          <Narrowing draft={draft} />
          {aboutTaper}
        </>
      )}
      {widths.map((width, index) => (
        <WidthFields key={width.id} width={width} number={index + 1} />
      ))}
      {whole && (
        <p className="text-small text-error-text">
          <Said text={whole} />
        </p>
      )}
      <button
        type="button"
        className={cn(SMALL_BUTTON, "flex items-center gap-1 [&_svg]:size-3.5")}
        onClick={addWidth}
      >
        <Icon name="plus" />
        Add a width
      </button>
      {hasWidths && (
        <>
          <AsDrawn draft={draft} />
          <p className="text-small text-muted">
            {isAnyOut &&
              "Out by is how far the outline moves out on every side, or in with less than 0. Holes in it do the opposite. "}
            Width 1 starts at the sketch, and each piece after it starts where the one before ends.
          </p>
          {aboutTaper}
        </>
      )}
    </>
  );
}
