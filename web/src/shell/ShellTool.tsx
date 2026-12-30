import type { EcadDocument } from "@/format";
import { describe } from "@/model/names";
import { meshesNow } from "@/model/works";
import { NumberField, SelectField } from "@/pieces/fields";
import { Outcome, PickedRow } from "@/pieces/picked";
import { ToolGroup } from "@/pieces/ToolButton";
import { ToolPanel } from "@/pieces/ToolPanel";
import { useServer } from "@/server/store";
import { useCurrentDocument } from "@/state/file";
import { say } from "@/state/window";
import { Said } from "@/pieces/Said";

import { facesIn, hasFaces, sizeProblem } from "./choices";
import { solidsBefore, type Trouble, useLook } from "./look";
import {
  addWall,
  cancelShell,
  chooseFace,
  choosePart,
  chooseThickness,
  chooseWay,
  finishShell,
  pickAgain,
  pickFor,
  removeFace,
  removeWall,
  whyNotDone,
} from "./mode";
import { type Draft, type List, useShell } from "./state";

interface FacesProps {
  draft: Draft;
  document: EcadDocument;
  list: List;
  label: string;
  troubles: Trouble[];
}

/** The faces of one list, and the button that lets the next clicks add to it. */
function Faces({ draft, document, list, label, troubles }: FacesProps) {
  const faces = facesIn(draft, list);
  const part = draft.part ?? "";
  const isActive = draft.active === list && !draft.replacing;
  const own = troubles.find((each) => !each.isSize && each.place === undefined)?.message;
  return (
    <div className="grid grid-cols-[78px_minmax(0,1fr)] gap-2">
      <span className="pt-1 text-muted">{label}</span>
      <div className="flex flex-col gap-1">
        {faces.length > 0 && (
          <ul className="flex flex-col gap-1" aria-label={label}>
            {faces.map((name, place) => (
              <PickedRow
                key={name}
                thing={{ kind: "face", part, name }}
                describe={(each) => describe({ kind: "face", part, name: each }, document)}
                trouble={troubles.find((each) => each.place === place)}
                isReplacing={draft.replacing?.list === list && draft.replacing.place === place}
                onRemove={() => removeFace(list, place)}
                onPickAgain={() => pickAgain(list, place)}
                onChoose={chooseFace}
              />
            ))}
          </ul>
        )}
        <button
          type="button"
          aria-pressed={isActive}
          className="rounded-control border border-dashed border-border px-2 py-1 text-left text-muted hover:bg-raised aria-pressed:border-focus aria-pressed:text-icon-line"
          onClick={() => pickFor(list)}
        >
          {faces.length ? "Click to add more" : "Click faces in the model"}
        </button>
        {own && (
          <p className="text-small wrap-anywhere text-error-text">
            <Said text={own} />
          </p>
        )}
      </div>
    </div>
  );
}

/** Which part, for a new one. Clicking one of its faces does the same. */
function PartField({ draft, document }: { draft: Draft; document: EcadDocument }) {
  const there = new Set(solidsBefore().map(({ id }) => id));
  const meshes = meshesNow();
  const parts = document.parts.filter(({ id }) => there.has(id) && !meshes.has(id));
  if (draft.id || parts.length < 2) return null;
  return (
    <SelectField
      label="Part"
      value={draft.part ?? ""}
      options={[
        ...(draft.part ? [] : [["", "Choose…"] as const]),
        ...parts.map(({ id, name }) => [id, name] as const),
      ]}
      onChange={choosePart}
    />
  );
}

const WAYS = [
  [false, "Inward", "The outside stays as it is."],
  [true, "Outward", "The part as it was is the hollow."],
] as const;

const NONE: Trouble[] = [];

/** The panel of the shell that is being made or changed. */
export function ShellTool() {
  const draft = useShell((state) => state.draft);
  const document = useCurrentDocument();
  const { look, wanted } = useLook();
  useServer((state) => state.solids);
  if (!draft || !document) return null;
  const name = document.steps.find(({ id }) => id === draft.id)?.name;
  const troubles = look && look.file === wanted?.file ? look.troubles : NONE;
  const sizeTrouble = (list?: List) =>
    troubles.find((each) => each.isSize && each.list === list)?.message;
  return (
    <ToolPanel
      key={draft.id ?? ""}
      title={name ?? "Shell"}
      whyNotOk={whyNotDone(draft)}
      onOk={finishShell}
      onCancel={() => {
        say("");
        cancelShell();
      }}
      scrolls
      keepsFocus={!hasFaces(draft) || draft.replacing !== undefined}
    >
      <PartField draft={draft} document={document} />
      <Faces
        draft={draft}
        document={document}
        list="open"
        label="Open faces"
        troubles={troubles.filter((each) => each.list === "open")}
      />
      {draft.part && !draft.open.length && (
        <p className="text-small text-muted">Without an open face, it is hollow and closed.</p>
      )}
      <NumberField
        label="Thickness"
        value={draft.thickness}
        problem={sizeProblem(draft.thickness) ?? sizeTrouble()}
        onChange={(typed) => chooseThickness(undefined, typed)}
      />
      <ToolGroup label="Which way the walls go">
        {WAYS.map(([isOutward, way, help]) => (
          <button
            key={way}
            type="button"
            title={help}
            aria-pressed={draft.isOutward === isOutward}
            className="h-control flex-1 hover:bg-raised aria-pressed:bg-accent aria-pressed:text-on-accent"
            onClick={() => chooseWay(isOutward)}
          >
            {way}
          </button>
        ))}
      </ToolGroup>
      {draft.walls.map((wall, at) => (
        <fieldset
          // Their order is all that tells them apart.
          // oxlint-disable-next-line react/no-array-index-key
          key={at}
          aria-label={`Other walls ${at + 1}`}
          className="flex flex-col gap-2.5 border-t border-border pt-2.5"
        >
          <Faces
            draft={draft}
            document={document}
            list={at}
            label="Walls at"
            troubles={troubles.filter((each) => each.list === at)}
          />
          <NumberField
            label="Thickness"
            value={wall.thickness}
            problem={sizeProblem(wall.thickness) ?? sizeTrouble(at)}
            onChange={(typed) => chooseThickness(at, typed)}
          />
          <button
            type="button"
            className="-mx-1 self-start rounded-control px-1 text-small text-muted hover:text-text"
            onClick={() => removeWall(at)}
          >
            Remove this thickness
          </button>
        </fieldset>
      ))}
      <button
        type="button"
        className="-mx-1 self-start rounded-control px-1 text-muted hover:text-text"
        onClick={addWall}
      >
        + Another thickness
      </button>
      <Outcome {...{ look, wanted }} />
    </ToolPanel>
  );
}
