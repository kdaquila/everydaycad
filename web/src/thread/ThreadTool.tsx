import type { ThreadSize } from "@/format";
import { describe } from "@/model/names";
import { NumberField, SelectField } from "@/pieces/fields";
import { Outcome, PickedRow } from "@/pieces/picked";
import { Said } from "@/pieces/Said";
import { ToolGroup } from "@/pieces/ToolButton";
import { ToolPanel } from "@/pieces/ToolPanel";
import { useServer } from "@/server/store";
import { sizeProblem } from "@/shell/choices";
import { useCurrentDocument } from "@/state/file";
import { say } from "@/state/window";

import { isRound } from "./ends";
import { faceCalled, type Trouble, useLook } from "./look";
import {
  cancelThread,
  chooseDistance,
  chooseHand,
  choosePitch,
  chooseRound,
  chooseSize,
  chooseStart,
  chooseWhole,
  endsNow,
  finishThread,
  pickRoundAgain,
  removeRound,
  whyNotDone,
} from "./mode";
import { pitchOf, sizesFor } from "./sizes";
import { useThread } from "./state";

const HANDS = [
  [false, "Right-handed", "The usual one. Turned clockwise, a screw goes away from you."],
  [true, "Left-handed", "Turned clockwise, a screw comes toward you."],
] as const;

const REACHES = [
  [true, "All of it", "Along the whole round face."],
  [false, "Part of it", "From one end, as far as you say."],
] as const;

const NONE: Trouble[] = [];
const OWN = "own";

/** The two sides of a switch. */
function Switch<Value>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly (readonly [Value, string, string])[];
  value: Value;
  onChange: (value: Value) => void;
}) {
  return (
    <ToolGroup label={label}>
      {options.map(([each, name, help]) => (
        <button
          key={name}
          type="button"
          title={help}
          aria-pressed={each === value}
          className="h-control flex-1 hover:bg-raised aria-pressed:bg-accent aria-pressed:text-on-accent"
          onClick={() => onChange(each)}
        >
          {name}
        </button>
      ))}
    </ToolGroup>
  );
}

const Problem = ({ text }: { text: string | undefined }) =>
  text && (
    <p className="text-small wrap-anywhere text-error-text">
      <Said text={text} />
    </p>
  );

/** The panel of the thread that is being made or changed. */
export function ThreadTool() {
  const draft = useThread((state) => state.draft);
  const document = useCurrentDocument();
  const { look, wanted } = useLook();
  useServer((state) => state.solids);
  if (!draft || !document) return null;
  const { id, part = "", face: name, size, pitch, isWhole, start, distance, isLeft } = draft;
  const title = document.steps.find((step) => step.id === id)?.name;
  const troubles = look && look.file === wanted?.file ? look.troubles : NONE;
  const troubleWith = (field: Trouble["field"]) => troubles.find((each) => each.field === field);
  const face = name ? faceCalled(name, part) : undefined;
  const fitting = isRound(face) ? sizesFor(face) : [];
  // One that doesn't fit any more stays in the list, as it is what the file says.
  const sizes = size && !fitting.includes(size) ? [size, ...fitting] : fitting;
  const ends = endsNow(draft).map((end) => end.name);
  const starts = start && !ends.includes(start) ? [start, ...ends] : ends;
  const describeFace = (each: string) => describe({ kind: "face", part, name: each }, document);
  return (
    <ToolPanel
      key={id ?? ""}
      title={title ?? "Thread"}
      whyNotOk={whyNotDone(draft)}
      onOk={finishThread}
      onCancel={() => {
        say("");
        cancelThread();
      }}
      scrolls
      keepsFocus={!name || draft.isReplacing}
    >
      {name ? (
        <ul aria-label="Round face">
          <PickedRow
            thing={{ kind: "face", part, name }}
            describe={describeFace}
            trouble={troubleWith("face")}
            isReplacing={draft.isReplacing}
            onRemove={removeRound}
            onPickAgain={pickRoundAgain}
            onChoose={chooseRound}
          />
        </ul>
      ) : (
        <p className="text-muted">Click the side of a rod or a hole in the model.</p>
      )}
      {name && (
        <>
          <SelectField
            label="Size"
            value={size ?? OWN}
            options={[
              ...sizes.map((each): [string, string] => [each, `${each} × ${pitchOf(each)}`]),
              [OWN, "Own pitch"],
            ]}
            onChange={(value) =>
              chooseSize(sizes.find((each): each is ThreadSize => each === value))
            }
          />
          <Problem text={troubleWith("size")?.message} />
          {!size && (
            <NumberField
              label="Pitch"
              value={pitch}
              problem={sizeProblem(pitch) ?? troubleWith("pitch")?.message}
              onChange={choosePitch}
            />
          )}
          {isRound(face) && !fitting.length && (
            <p className="text-small text-muted">
              No common size fits {Number((2 * (face.radius ?? 0)).toFixed(3))} mm, so give the
              pitch: how far one turn goes.
            </p>
          )}
          <Switch label="Which way it winds" options={HANDS} value={isLeft} onChange={chooseHand} />
          <Switch
            label="How far it goes"
            options={REACHES}
            value={isWhole}
            onChange={chooseWhole}
          />
          {!isWhole && (
            <>
              <SelectField
                label="Starts at"
                value={start ?? ""}
                options={[
                  ...(start ? [] : [["", "Choose…"] as const]),
                  ...starts.map((each) => [each, describeFace(each)] as const),
                ]}
                onChange={chooseStart}
              />
              <Problem text={troubleWith("start")?.message} />
              <NumberField
                label="Length"
                value={distance}
                problem={sizeProblem(distance) ?? troubleWith("distance")?.message}
                onChange={chooseDistance}
              />
            </>
          )}
          <p className="text-small text-muted">
            The shape stays smooth. The thread shows on it in Realistic.
          </p>
        </>
      )}
      <Outcome {...{ look, wanted }} />
    </ToolPanel>
  );
}
