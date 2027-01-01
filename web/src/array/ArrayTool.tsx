import type { EcadDocument } from "@/format";
import { describe } from "@/model/names";
import { hover } from "@/model/selection";
import { Choices } from "@/pieces/Choices";
import { CheckField, NumberField, SelectField } from "@/pieces/fields";
import { Icon } from "@/pieces/Icon";
import { Outcome } from "@/pieces/picked";
import { iconOf } from "@/pieces/stepIcon";
import { lit } from "@/pieces/lit";
import { ToolGroup } from "@/pieces/ToolButton";
import { ToolPanel } from "@/pieces/ToolPanel";
import { isLine, itemIn, nameOf, ORIGIN_AXES, pickOrigin, thingOf } from "@/plane/bases";
import { useBaseDocument } from "@/saving/made";
import { useServer } from "@/server/store";
import { useBuilt } from "@/sketch/built";
import { sketchIn } from "@/state/file";
import { PathRow } from "@/sweep/SweepFields";
import { arrayAs } from "@/sweep/pickPath";
import { Said } from "@/pieces/Said";

import {
  canGoBothWays,
  goesBothWays,
  inWays,
  isEmpty,
  SHAPES,
  sizeProblem,
  whyNotReady,
} from "./choices";
import { type Trouble, type TroubleField, useLook } from "./look";
import {
  choose,
  chooseAxis,
  chooseKind,
  chooseOf,
  closeArray,
  leaveOut,
  pickFor,
  toggleCopy,
} from "./mode";
import { aimAt } from "./pick";
import { type Draft, useArray } from "./state";

export const row = "grid grid-cols-[78px_minmax(0,1fr)] gap-2";
const part = "h-control flex-1 hover:bg-raised aria-pressed:bg-accent aria-pressed:text-on-accent";
export const picker =
  "min-h-control rounded-control bg-well px-2 py-1 text-left wrap-anywhere hover:bg-raised aria-pressed:bg-accent aria-pressed:text-on-accent";

const OF: [Draft["of"], string][] = [
  ["steps", "Features"],
  ["parts", "Parts"],
];

export const Problem = ({ text }: { text?: string }) =>
  text && (
    <p className="text-small wrap-anywhere text-error-text">
      <Said text={text} />
    </p>
  );

/** What it repeats. A click in the view or in the list adds to it. */
function What({
  draft,
  document,
  trouble,
}: {
  draft: Draft;
  document: EcadDocument;
  trouble?: string;
}) {
  const { of, repeats, parts, picking } = draft;
  const steps = repeats.flatMap((id) => document.steps.find((step) => step.id === id) ?? []);
  const things = [
    ...steps.map((step) => ({ id: step.id, name: step.name, icon: iconOf(step), isStep: true })),
    ...parts.map((id) => ({
      id,
      name: document.parts.find((each) => each.id === id)?.name ?? id,
      icon: "part" as const,
      isStep: false,
    })),
  ];
  const isPicking = picking === "what";
  return (
    <section aria-label="What to repeat" className={row}>
      <span className="pt-1 text-muted">Repeat</span>
      <div className="flex min-w-0 flex-col gap-1">
        {things.length > 0 && (
          <ul className="scrollbar-room flex max-h-48 flex-col overflow-y-auto">
            {things.map(({ id, name, icon, isStep }) => (
              <li
                key={id}
                className="flex h-control shrink-0 items-center gap-2 rounded-control pl-1.5"
                onPointerEnter={() =>
                  hover(
                    isStep
                      ? { kind: "step", part: draft.part ?? "", name: id }
                      : { kind: "part", part: id, name: "" },
                  )
                }
                onPointerLeave={() => hover(null)}
              >
                <Icon name={icon} />
                <span className="min-w-0 flex-1 truncate">{name}</span>
                <button
                  type="button"
                  aria-label={`Leave out ${name}`}
                  title="Leave out"
                  className="flex size-6 items-center justify-center rounded-control hover:bg-raised"
                  onClick={() => leaveOut(id)}
                >
                  <Icon name="close" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <button
          type="button"
          aria-pressed={isPicking}
          className="rounded-control border border-dashed border-border px-2 py-1 text-left text-muted hover:bg-raised aria-pressed:border-focus aria-pressed:text-icon-line"
          onClick={() => pickFor("what")}
        >
          {isEmpty(draft)
            ? of === "steps"
              ? "Click features in the model"
              : "Click parts in the model"
            : isPicking
              ? "Click more, or here when done"
              : "Change what it repeats"}
        </button>
        <Problem text={trouble} />
      </div>
    </section>
  );
}

/** What to call something straight or round. */
const called = (on: string, document: EcadDocument) =>
  !on.includes("/") || itemIn(on, document) || !isLine(on)
    ? nameOf({ as: "round", on }, document)
    : describe({ kind: "edge", part: "", name: on }, document);

/** What it goes along or around. */
function AxisRow({
  draft,
  document,
  trouble,
  isOptional = false,
}: {
  draft: Draft;
  document: EcadDocument;
  trouble?: Trouble;
  isOptional?: boolean;
}) {
  const { axis, picking, kind } = draft;
  const isPicking = picking === "axis";
  const label = kind === "line" ? "Along" : "Around";
  return (
    <div className={row}>
      <span id="array-axis" className="pt-1 text-muted">
        {label}
      </span>
      <div className="flex min-w-0 flex-col gap-1">
        <button
          type="button"
          id="array-axis-button"
          aria-labelledby="array-axis array-axis-button"
          aria-pressed={isPicking}
          className={picker}
          onClick={() => pickFor("axis")}
          {...lit(
            axis === undefined
              ? undefined
              : thingOf({ as: isLine(axis) ? "straight" : "round", on: axis }, document),
          )}
        >
          {isPicking
            ? kind === "line"
              ? "Click an edge or an axis"
              : "Click a round face or an axis"
            : axis
              ? called(axis, document)
              : isOptional
                ? "Nothing, only move"
                : "Pick an axis"}
        </button>
        {isPicking && (
          <ToolGroup label="Axes of the document">
            {Object.keys(ORIGIN_AXES).map((on) => (
              <button
                key={on}
                type="button"
                aria-label={`${on} axis`}
                aria-pressed={axis === on}
                className={part}
                onClick={() => {
                  aimAt({});
                  chooseAxis(on);
                }}
                onFocus={() => aimAt({ axis: pickOrigin("axis", on) })}
                onBlur={() => aimAt({})}
                onPointerEnter={() => aimAt({ axis: pickOrigin("axis", on) })}
                onPointerLeave={() => aimAt({})}
              >
                {on}
              </button>
            ))}
          </ToolGroup>
        )}
        {isOptional && axis !== undefined && (
          <button
            type="button"
            className="self-start text-small text-muted hover:text-text"
            onClick={() => chooseAxis(undefined)}
          >
            Don't turn them
          </button>
        )}
        <Problem text={trouble?.message} />
        {trouble && trouble.choices.length > 0 && (
          <fieldset className="max-h-40 overflow-y-auto" aria-label="What to pick instead">
            {trouble.choices.map((choice) => (
              <button
                key={`${choice.part} ${choice.name}`}
                type="button"
                className="block w-full rounded-control px-1.5 py-1 text-left hover:bg-raised"
                onPointerEnter={() => hover(choice)}
                onPointerLeave={() => hover(null)}
                onFocus={() => hover(choice)}
                onBlur={() => hover(null)}
                onClick={() => chooseAxis(choice.name)}
              >
                {describe(choice, document)}
              </button>
            ))}
          </fieldset>
        )}
      </div>
    </div>
  );
}

const GOES_BY = [
  ["count", "By count"],
  ["distance", "By distance"],
] as const;
const WAYS = [
  ["axis", "Along"],
  ["by", "X, Y and Z"],
] as const;
const GO = [
  ["one", "One way"],
  ["both", "Both ways"],
] as const;

interface FieldsProps {
  draft: Draft;
  document: EcadDocument;
  troubles: Trouble[];
}

/** All that is about the shape that is chosen. */
function ShapeFields({ draft, document, troubles }: FieldsProps) {
  const { kind, way, goesBy, count, distance, angle, turn, by, toLast, reverse, align } = draft;
  const troubleOf = (field: TroubleField) => troubles.find((each) => each.field === field);
  const messageOf = (field: TroubleField) => troubleOf(field)?.message;
  const counted = (
    <NumberField
      label="Count"
      unit=""
      value={count}
      problem={sizeProblem(draft, "count") ?? messageOf("count")}
      onChange={(typed) => choose({ count: typed })}
    />
  );
  const spaced = (label: string) => (
    <NumberField
      label={label}
      value={distance}
      problem={sizeProblem(draft, "distance") ?? messageOf("distance")}
      onChange={(typed) => choose({ distance: typed })}
    />
  );
  const isBoth = goesBothWays(draft);
  const ways = canGoBothWays(draft) && (
    <div className={`${row} items-center`}>
      <span className="text-muted">Copies go</span>
      <Choices
        label="Copies go"
        value={isBoth ? "both" : "one"}
        options={GO}
        onChange={(chosen) => choose(inWays(draft, chosen === "both"))}
      />
    </div>
  );
  // Both ways, this would change nothing.
  const backwards = !isBoth && (
    <CheckField
      label="Go the opposite way"
      isOn={reverse}
      onChange={() => choose({ reverse: !reverse })}
    />
  );
  const moved = (
    <>
      {(["x", "y", "z"] as const).map((each, at) => (
        <NumberField
          key={each}
          label={each.toUpperCase()}
          value={by[at]!}
          problem={sizeProblem(draft, each)}
          onChange={(typed) => {
            const next: Draft["by"] = [...by];
            next[at] = typed;
            choose({ by: next });
          }}
        />
      ))}
      <Problem text={messageOf("by")} />
    </>
  );
  const spacing = (
    <SelectField
      label="Spacing"
      value={goesBy}
      options={[...GOES_BY]}
      onChange={(chosen) => choose({ goesBy: chosen === "distance" ? "distance" : "count" })}
    />
  );
  if (kind === "line")
    return (
      <>
        <Choices
          label="Which way"
          value={way}
          options={WAYS}
          onChange={(chosen) => choose({ way: chosen, picking: undefined })}
        />
        {way === "axis" && (
          <AxisRow draft={draft} document={document} trouble={troubleOf("axis")} />
        )}
        {counted}
        {way === "axis"
          ? spaced(!toLast ? "Distance" : isBoth ? "End to end" : "To the last")
          : moved}
        {ways}
        <CheckField
          label={isBoth ? "Measure from end to end" : "Measure to the last copy"}
          isOn={toLast}
          onChange={() => choose({ toLast: !toLast })}
        />
        {way === "axis" && backwards}
      </>
    );
  if (kind === "circle")
    return (
      <>
        <AxisRow draft={draft} document={document} trouble={troubleOf("axis")} />
        {spacing}
        {goesBy === "count" ? counted : spaced("Distance")}
        <NumberField
          label="Angle"
          unit="°"
          placeholder="All around"
          value={angle}
          problem={sizeProblem(draft, "angle") ?? messageOf("angle")}
          onChange={(typed) => choose({ angle: typed })}
        />
        {ways}
        {backwards}
      </>
    );
  if (kind === "curve") {
    const lost = troubleOf("path");
    return (
      <>
        <PathRow
          draft={arrayAs(draft)}
          document={document}
          onChoose={({ isPickingPath }) => {
            if (isPickingPath !== (draft.picking === "path")) pickFor("path");
          }}
        />
        <Problem text={lost?.message} />
        {spacing}
        {goesBy === "count" ? counted : spaced("Distance")}
        <CheckField
          label="Turn along with it"
          isOn={align}
          onChange={() => choose({ align: !align })}
        />
        {backwards}
      </>
    );
  }
  if (kind === "transform")
    return (
      <>
        {counted}
        {moved}
        <AxisRow draft={draft} document={document} trouble={troubleOf("axis")} isOptional />
        {draft.axis !== undefined && (
          <NumberField
            label="Angle"
            unit="°"
            value={turn}
            problem={sizeProblem(draft, "turn") ?? messageOf("angle")}
            onChange={(typed) => choose({ turn: typed })}
          />
        )}
      </>
    );
  const sketch = sketchIn(document, draft.sketch);
  return (
    <div className={row}>
      <span className="pt-1 text-muted">Original at</span>
      <div className="flex min-w-0 flex-col gap-1">
        <button
          type="button"
          aria-pressed={draft.picking === "point"}
          className={picker}
          onClick={() => pickFor("point")}
        >
          {draft.picking === "point"
            ? "Click the point where the original is"
            : sketch
              ? `A point of ${sketch.name}`
              : "Pick a point"}
        </button>
        <p className="text-small text-muted">
          A copy goes to each other point of the sketch that nothing is drawn with.
        </p>
        <Problem text={messageOf("point")} />
      </div>
    </div>
  );
}

/** The copies that are left out. */
function Skipped({ skip }: Pick<Draft, "skip">) {
  return (
    <section aria-label="Skipped copies" className="flex flex-col gap-1 text-small">
      {skip.length ? (
        <>
          <div className="flex flex-wrap items-center gap-1">
            <span className="mr-1 text-muted">Skipped</span>
            {skip.map((copy) => (
              <button
                key={copy}
                type="button"
                title={`Bring copy ${copy} back`}
                aria-label={`Bring copy ${copy} back`}
                className="rounded-control bg-well px-1.5 py-0.5 hover:bg-raised"
                onClick={() => toggleCopy(copy)}
                onPointerEnter={() => aimAt({ copy })}
                onPointerLeave={() => aimAt({})}
              >
                {copy} ✕
              </button>
            ))}
          </div>
          <button
            type="button"
            className="self-start text-muted hover:text-text"
            onClick={() => choose({ skip: [] })}
          >
            Bring all back
          </button>
        </>
      ) : (
        <p className="text-muted">Click a copy in the view to skip it.</p>
      )}
    </section>
  );
}

const NONE: Trouble[] = [];

/** The panel that repeats features of a part, or whole parts. */
export function ArrayTool() {
  const draft = useArray((state) => state.draft);
  const document = useBaseDocument();
  const { look, wanted } = useLook();
  // All that the panel says goes by these.
  useServer((state) => state.solids);
  useBuilt();
  if (!draft || !document) return null;
  const { of, kind, id } = draft;
  const name = document.steps.find((step) => step.id === id)?.name;
  const troubles = look && look.file === wanted?.file ? look.troubles : NONE;
  return (
    <ToolPanel
      key={id ?? ""}
      title={name ?? "Array"}
      onClose={closeArray}
      needs={whyNotReady(draft)}
      scrolls
      keepsFocus
    >
      {id === undefined ? (
        <Choices label="What it repeats" value={of} options={OF} onChange={chooseOf} />
      ) : null}
      <What
        draft={draft}
        document={document}
        trouble={troubles.find(({ field }) => field === "what")?.message}
      />
      <SelectField
        label="Shape"
        value={kind}
        options={SHAPES.map((each) => [each.id, each.name] as const)}
        onChange={(chosen) => {
          const shape = SHAPES.find((each) => each.id === chosen);
          if (shape) chooseKind(shape.id);
        }}
      />
      <p className="-mt-1.5 ml-21.5 text-small text-muted">
        {SHAPES.find((each) => each.id === kind)?.does}
      </p>
      <ShapeFields draft={draft} document={document} troubles={troubles} />
      {!isEmpty(draft) && <Skipped skip={draft.skip} />}
      {!isEmpty(draft) && (
        <p className="text-small text-muted">
          {of === "steps"
            ? "Add a fillet or chamfer after this. On the original, it goes on every copy."
            : "Each copy is a linked part, and changes along with its original."}
        </p>
      )}
      <Outcome {...{ look, wanted }} />
    </ToolPanel>
  );
}
