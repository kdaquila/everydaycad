import { cn } from "cn";
import type { ReactNode } from "react";

import { Icon } from "@/pieces/Icon";
import { LabelledRow, NumberField } from "@/pieces/fields";
import { Tip } from "@/pieces/Tip";
import { newWidthId, toSize } from "@/state/edits";
import { currentDocument, openFile } from "@/state/file";
import { inWords, useWorkedOut } from "@/state/workOut";

import { problemAt, useLook } from "./look";
import { choose } from "./mode";
import { type Draft, type Goes, type TypedWidth, useExtrude } from "./state";
import { byOf, depthLeft, problemsOf, roundness, sizesOf, taperProblem } from "./tapering";

/** What a new one starts with, so that it shows at once. */
const DEPTH = "3";
const OUT = 2;
/** In mm. With less than this left, there is nothing after the widths. `tapering.py` has the same. */
const SHORT = 1e-5;

/** Adds one after the others. */
function addWidth() {
  const { draft } = useExtrude.getState();
  const [file, document] = [openFile(), currentDocument()];
  if (!draft || !file || !document) return;
  const across = roundness();
  const taken = draft.widths.map(({ id }) => id);
  const size =
    across === undefined
      ? { out: String(OUT) }
      : { diameter: String(Number((across.widest + 2 * OUT).toFixed(1))) };
  const added = { id: newWidthId(file, document, taken), depth: DEPTH, taper: "", ...size };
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

/** The taper of what is as drawn, which is all of it when there are no widths. */
const Taper = ({ taper }: { taper: string }) => (
  <NumberField
    label="Taper"
    unit="°"
    placeholder="0"
    value={taper}
    problem={taperProblem(taper) ?? problemAt("taper")}
    onChange={(typed) => choose({ taper: typed })}
  />
);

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
    const size = toSize(typed);
    return typeof size === "number" ? size : found[formulas.indexOf(size)]?.value;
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
      <Taper taper={draft.taper} />
      {draft.goes === "distance" && draft.back.trim() && (
        <p className="text-small text-muted">This taper is on the back too.</p>
      )}
    </Piece>
  );
}

/** How the width of an extrude changes along the way. */
export function Widths({ draft }: { draft: Draft }) {
  useLook(); // What the engine found.
  const { taper, widths } = draft;
  const hasWidths = widths.length > 0;
  const isAnyOut = widths.some((width) => byOf(width) === "out");
  const isAnyTaper = [taper, ...widths.map((width) => width.taper)].some((each) => each.trim());
  const whole = problemAt("widths");
  const aboutTaper = isAnyTaper && (
    <p className="text-small text-muted">
      {hasWidths ? "With a taper, it" : "It"} gets narrower on the way from the sketch, or wider
      with less than 0.
    </p>
  );
  return (
    <>
      {!hasWidths && (
        <>
          <Taper taper={taper} />
          {aboutTaper}
        </>
      )}
      {widths.map((width, index) => (
        <WidthFields key={width.id} width={width} number={index + 1} />
      ))}
      {whole && <p className="text-small text-error-text">{whole}</p>}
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
