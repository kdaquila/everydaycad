import { Operation } from "@/extrude/ExtrudeTool";
import { useWorth } from "@/model/worth";
import { CheckField, LabelledRow, NumberField } from "@/pieces/fields";
import { Outcome } from "@/pieces/Outcome";
import { ToolPanel } from "@/pieces/ToolPanel";
import { nameOf } from "@/plane/bases";
import { useServer } from "@/server/store";
import { useCurrentDocument } from "@/state/file";
import { say } from "@/state/window";

import { LOST, PICK_START, planeOn, problemsIn, SIZES } from "./choices";
import { problemAt, problemNow, useLook } from "./look";
import { cancelQuick, choose, chooseOperation, finishQuick, isTurned, whyNotDone } from "./mode";
import { type Kind, type Sizes, useQuick } from "./state";

const TITLES: Record<Kind, string> = { box: "Quick box", cylinder: "Quick cylinder" };
const LABELS: Record<keyof Sizes, string> = {
  width: "Width",
  depth: "Depth",
  diameter: "Diameter",
  height: "Height",
};

/** The panel of the box or cylinder that is being made. */
export function QuickTool() {
  const draft = useQuick((state) => state.draft);
  const document = useCurrentDocument();
  const state = useLook(); // What the engine found.
  useWorth(); // And what formulas come to.
  useServer(({ solids }) => solids); // The face can be gone.
  if (!draft || !document) return null;
  const { kind, spot } = draft;
  const isPlaced = spot && planeOn(spot);
  return (
    <ToolPanel
      title={TITLES[kind]}
      whyNotOk={whyNotDone(draft)}
      onOk={finishQuick}
      onCancel={() => {
        say("");
        cancelQuick();
      }}
      // The click in the view comes first, and then the sizes.
      keepsFocus={!isPlaced}
      scrolls
    >
      {isPlaced ? (
        <LabelledRow label="On">
          <span className="wrap-anywhere">
            {nameOf({ on: spot.on, part: spot.home }, document)}
          </span>
        </LabelledRow>
      ) : (
        <p className="text-muted">{spot ? LOST : PICK_START}</p>
      )}
      <Operation
        draft={{ ...draft, kind: "extrude" }}
        document={document}
        onChoose={chooseOperation}
        onPart={(part) => choose({ part })}
      />
      {SIZES[kind].map((name) => (
        <NumberField
          key={name}
          label={LABELS[name]}
          value={draft[name]}
          problem={problemsIn(draft)[name] ?? problemAt(name)}
          onChange={(typed) => choose({ [name]: typed })}
        />
      ))}
      <CheckField
        label="Go the opposite way"
        isOn={isTurned(draft)}
        onChange={() => choose({ reverse: !draft.reverse })}
      />
      <Outcome
        problem={state.look?.field ? undefined : problemNow(state)}
        breaks={state.look?.breaks}
      />
    </ToolPanel>
  );
}
