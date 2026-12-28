import { NumberField, SelectField } from "@/pieces/fields";
import { Icon } from "@/pieces/Icon";
import { Tip } from "@/pieces/Tip";
import { ToolGroup } from "@/pieces/ToolButton";
import { ToolPanel } from "@/pieces/ToolPanel";
import { useServer } from "@/server/store";
import { useCurrentDocument } from "@/state/file";
import { say } from "@/state/window";

import { problemsIn } from "./choices";
import { placeOn, problemAt, problemNow, useLook } from "./look";
import {
  cancelHole,
  choose,
  chooseFit,
  chooseKind,
  chooseScrew,
  chooseSize,
  finishHole,
  removeSpot,
  screwOptions,
  whyNotDone,
} from "./mode";
import { type Draft, type Fit, type Kind, type Sizes, useHole } from "./state";
import { useWorth } from "./worth";

const KINDS: [Kind, string, string][] = [
  ["plain", "Plain", "The same width all the way."],
  ["counterbore", "Counterbore", "A wider, flat step for the head of a screw."],
  ["countersink", "Countersink", "A cone for a screw with a flat head."],
];
const FITS: [Fit, string][] = [
  ["close", "Close"],
  ["normal", "Normal"],
  ["loose", "Loose"],
];

function Spots({ draft }: { draft: Draft }) {
  const { spots } = draft;
  const problem = problemsIn(draft).spots;
  useServer((state) => state.solids); // The face can be gone.
  const isLost = spots.length > 0 && !placeOn(draft);
  return (
    <div className="grid grid-cols-[78px_minmax(0,1fr)] gap-2">
      <span className="pt-1 text-muted">Spots</span>
      <div className="flex flex-col gap-1">
        {spots.length > 0 && (
          <ul aria-label="Spots" className="flex max-h-32 flex-col gap-1 overflow-y-auto">
            {spots.map((at, place) => (
              <li
                key={at.join()}
                className="flex shrink-0 items-center rounded-control bg-chosen py-1 pr-1 pl-2"
              >
                <span className="min-w-0 flex-1">
                  {at.map((each) => +each.toFixed(2)).join(", ")}
                </span>
                <button
                  type="button"
                  aria-label={`Remove spot ${place + 1}`}
                  title="Remove this spot"
                  className="rounded-control p-0.5 hover:bg-raised [&_svg]:size-3.5"
                  onClick={() => removeSpot(place)}
                >
                  <Icon name="close" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <span className="py-1 text-muted">
          {isLost
            ? "That face is gone. Click another one to start again."
            : spots.length
              ? "Click to add more"
              : "Click a flat face"}
        </span>
        {problem && <p className="text-small text-error-text">{problem}</p>}
      </div>
    </div>
  );
}

function SizeField({
  draft,
  name,
  label,
  unit,
}: {
  draft: Draft;
  name: keyof Sizes;
  label: string;
  unit?: string;
}) {
  return (
    <NumberField
      label={label}
      unit={unit}
      value={draft[name]}
      problem={problemsIn(draft)[name] ?? problemAt(name)}
      onChange={(typed) => chooseSize(name, typed)}
    />
  );
}

/** What the engine says that isn't about one of the sizes. */
function Outcome() {
  const state = useLook();
  const problem = state.look?.field ? undefined : problemNow(state);
  return (
    // Always here, because screen readers only notice changes to something that already was.
    <output className="flex flex-col gap-1.5 text-small wrap-anywhere empty:hidden">
      {problem && <p className="text-error-text">{problem}</p>}
      {state.look?.breaks.map(({ name, message }) => (
        <p key={name} className="text-warning">
          {name} won't work after this. {message}
        </p>
      ))}
    </output>
  );
}

/** The panel of the holes that are being made. */
export function HoleTool() {
  const draft = useHole((state) => state.draft);
  const document = useCurrentDocument();
  useLook(); // What the engine found.
  useWorth(); // And what formulas come to.
  if (!draft || !document) return null;
  const { kind, screw, fit, goes, distance } = draft;
  return (
    <ToolPanel
      title="Quick hole"
      whyNotOk={whyNotDone(draft)}
      onOk={finishHole}
      onCancel={() => {
        say("");
        cancelHole();
      }}
      // Clicking more spots comes first, and Enter works from the view too.
      keepsFocus
      scrolls
    >
      <Spots draft={draft} />
      <ToolGroup label="Kind">
        {KINDS.map(([each, name, help]) => (
          <Tip key={each} name={name} help={help} side="bottom">
            <button
              type="button"
              aria-pressed={kind === each}
              className="h-control flex-auto px-1 text-small hover:bg-raised aria-pressed:bg-accent aria-pressed:text-on-accent"
              onClick={() => chooseKind(each)}
            >
              {name}
            </button>
          </Tip>
        ))}
      </ToolGroup>
      <SelectField
        label="Screw"
        value={screw}
        options={screwOptions(draft)}
        onChange={chooseScrew}
      />
      {screw && (
        <SelectField
          label="Fit"
          value={fit}
          options={FITS}
          onChange={(chosen) => {
            const found = FITS.find(([each]) => each === chosen);
            if (found) chooseFit(found[0]);
          }}
        />
      )}
      <SizeField draft={draft} name="diameter" label="Diameter" />
      {kind !== "plain" && <SizeField draft={draft} name="headWidth" label="Head width" />}
      {kind === "counterbore" && <SizeField draft={draft} name="headDepth" label="Head depth" />}
      {kind === "countersink" && <SizeField draft={draft} name="angle" label="Angle" unit="°" />}
      <SelectField
        label="Goes"
        value={goes}
        options={[
          ["all", "Through all"],
          ["distance", "A distance"],
        ]}
        onChange={(chosen) => choose({ goes: chosen === "all" ? "all" : "distance" })}
      />
      {goes === "distance" && (
        <NumberField
          label="Distance"
          value={distance}
          problem={problemsIn(draft).distance}
          onChange={(typed) => choose({ distance: typed })}
        />
      )}
      <Outcome />
    </ToolPanel>
  );
}
