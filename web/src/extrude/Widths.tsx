import { cn } from "cn";

import { Icon } from "@/pieces/Icon";
import { NumberField } from "@/pieces/fields";
import { Tip } from "@/pieces/Tip";
import { newWidthId } from "@/state/edits";
import { currentDocument, openFile } from "@/state/file";

import { problemAt, useLook } from "./look";
import { choose } from "./mode";
import { type Draft, type TypedWidth, useExtrude } from "./state";
import { byOf, problemsOf, roundness, taperProblem } from "./tapering";

/** What a new one starts with, so that it shows at once. */
const DEPTH = "3";
const OUT = 2;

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
      : { diameter: String(Number((across + 2 * OUT).toFixed(1))) };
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

/** One width, with what the engine says about it at the field that it is about. */
function WidthFields({ width, number }: { width: TypedWidth; number: number }) {
  const { id, depth, out = "", diameter = "", taper } = width;
  const by = byOf(width);
  const across = roundness();
  const typed = problemsOf(width);
  const found = (field: string) => problemAt(`widths/${id}/${field}`);
  const change = (next: Partial<TypedWidth>) => changeWidth(id, next);
  return (
    <fieldset className="flex flex-col gap-2 border-l-2 border-border pl-2">
      <legend className="sr-only">Width {number}</legend>
      <div className="flex items-center justify-between">
        <span aria-hidden>Width {number}</span>
        <Tip name={`Remove width ${number}`}>
          <button
            type="button"
            aria-label={`Remove width ${number}`}
            className="rounded-control p-0.5 text-muted hover:text-text [&_svg]:size-3.5"
            onClick={() => removeWidth(id)}
          >
            <Icon name="close" />
          </button>
        </Tip>
      </div>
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
    </fieldset>
  );
}

/** How the width of an extrude changes along the way. */
export function Widths({ draft: { taper, widths } }: { draft: Draft }) {
  useLook(); // What the engine found.
  const isAnyOut = widths.some((width) => byOf(width) === "out");
  const isAnyTaper = [taper, ...widths.map((width) => width.taper)].some((each) => each.trim());
  const whole = problemAt("widths");
  return (
    <>
      <NumberField
        label="Taper"
        unit="°"
        placeholder="0"
        value={taper}
        problem={taperProblem(taper) ?? problemAt("taper")}
        onChange={(typed) => choose({ taper: typed })}
      />
      {isAnyTaper && (
        <p className="text-small text-muted">
          It gets narrower on the way from the sketch, or wider with less than 0.
        </p>
      )}
      {widths.map((width, index) => (
        <WidthFields key={width.id} width={width} number={index + 1} />
      ))}
      {whole && <p className="text-small text-error-text">{whole}</p>}
      {widths.length > 0 && (
        <p className="text-small text-muted">
          {isAnyOut &&
            "Out by is how far the outline moves out on every side, or in with less than 0. Holes in it do the opposite. "}
          {widths.length > 1
            ? "Width 1 starts at the sketch, and each one starts where the one before ends. "
            : "It starts at the sketch. "}
          After that, it goes on as drawn.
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
    </>
  );
}
