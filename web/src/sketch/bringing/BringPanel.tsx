import { Button } from "@/components/ui/button";
import { pickImport } from "@/importing/mode";
import { SelectField } from "@/pieces/fields";
import { aboveZero, PlainNumber } from "@/pieces/PlainNumber";
import { ToolPanel } from "@/pieces/ToolPanel";
import { type FoundShape, sizeOf, type Unit, UNITS } from "@/state/linework";
import { say } from "@/state/window";
import { Said } from "@/pieces/Said";

import {
  cancelBringing,
  finishBringing,
  patchBringing,
  resize,
  resizeBetween,
  setInPlace,
  whyNotBring,
} from "./bringing";
import { useBringing } from "./state";

const CALLED: Record<Unit, string> = {
  mm: "Millimeters",
  cm: "Centimeters",
  m: "Meters",
  in: "Inches",
  ft: "Feet",
  px: "Pixels, 96 to the inch",
  pt: "Points, 72 to the inch",
};
const BY_HAND = "by hand";
const KINDS: FoundShape["kind"][] = ["line", "arc", "circle", "curve", "conic"];

/** Such as "4 lines, 1 circle". */
const inWords = (shapes: FoundShape[]) =>
  KINDS.flatMap((kind) => {
    const count = shapes.filter((shape) => shape.kind === kind).length;
    return count ? [`${count} ${kind}${count === 1 ? "" : "s"}`] : [];
  }).join(", ");

/** Enter in a field only finishes that field. A size that can't be used doesn't go unnoticed. */
function onImport() {
  const field = document.activeElement;
  const wrong = document.querySelector("form input[aria-invalid=true]");
  if (field instanceof HTMLInputElement) {
    field.blur();
  } else if (wrong) {
    say("Fix the size first.");
    // Along with what is wrong, which is under it.
    wrong.closest("label")?.parentElement?.scrollIntoView?.({ block: "nearest" });
  } else {
    finishBringing();
  }
}

/** The panel that says how big a drawing is and where it goes, before it is in the sketch. */
export function BringPanel() {
  const draft = useBringing((state) => state.draft);
  if (!draft) return null;
  const { called, lines, scale, unit, isInPlace, ends } = draft;
  const [wide, high] = sizeOf(lines);
  const [a, b] = ends ?? [];
  const problem = whyNotBring(draft);
  return (
    <ToolPanel
      title="Import"
      action={{ name: "Import", run: onImport, whyNot: problem }}
      onClose={cancelBringing}
      keepsFocus
      scrolls
    >
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 wrap-anywhere">{called}</span>
        <Button variant="link" className="shrink-0" onClick={pickImport}>
          Other file…
        </Button>
      </div>
      <p className="text-small text-muted">{inWords(lines.shapes)}</p>
      {!lines.unit && (
        <p className="text-small text-warning">
          The file doesn't say how big this is. Check the size, or set it from a length you know.
        </p>
      )}
      <SelectField
        label="Drawn in"
        value={unit ?? BY_HAND}
        options={[...Object.entries(CALLED), ...(unit ? [] : [[BY_HAND, "Another size"] as const])]}
        onChange={(chosen) => {
          const [now] = Object.keys(CALLED).filter((each): each is Unit => each === chosen);
          if (now) resize(UNITS[now], now);
        }}
      />
      {wide > 0 && (
        <PlainNumber
          label="Width"
          unit="mm"
          value={wide * scale}
          problemWith={aboveZero}
          onDone={(size) => resize(size / wide)}
        />
      )}
      {high > 0 && (
        <PlainNumber
          label="Height"
          unit="mm"
          value={high * scale}
          problemWith={aboveZero}
          onDone={(size) => resize(size / high)}
        />
      )}
      {a && b && (
        <PlainNumber
          key={[...a, ...b].join()}
          label="Distance"
          unit="mm"
          isFirst
          problemWith={aboveZero}
          onDone={(distance) => resizeBetween([a, b], distance)}
        />
      )}
      <Button
        aria-pressed={ends !== undefined}
        className="self-start aria-pressed:bg-raised aria-pressed:text-text"
        onClick={() => patchBringing({ ends: ends ? undefined : [] })}
      >
        Set from a known length
      </Button>
      <SelectField
        label="Place"
        value={isInPlace ? "file" : "middle"}
        options={[
          ["file", "Where the file has it"],
          ["middle", "Middle on 0, 0"],
        ]}
        onChange={(chosen) => setInPlace(chosen === "file")}
      />
      {/* Always here, because screen readers only notice changes to something that already was. */}
      <output className="flex flex-col gap-1.5 text-small wrap-anywhere empty:hidden">
        {problem && (
          <p className="text-error-text">
            <Said text={problem} />
          </p>
        )}
        {lines.warnings.map((warning) => (
          <p key={warning}>
            <Said text={warning} />
          </p>
        ))}
      </output>
    </ToolPanel>
  );
}
