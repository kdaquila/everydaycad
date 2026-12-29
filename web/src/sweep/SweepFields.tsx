import { cn } from "cn";

import { pieceAt, problemsIn } from "@/extrude/choices";
import { problemNow, useLook } from "@/extrude/look";
import { choose, chooseFollows } from "@/extrude/mode";
import type { Draft, Follows, Measures, Piece } from "@/extrude/state";
import type { EcadDocument } from "@/format";
import { describeEdge } from "@/model/names";
import { hover } from "@/model/selection";
import { CheckField, NumberField, SelectField } from "@/pieces/fields";
import { ToolGroup } from "@/pieces/ToolButton";
import { itemIn, nameOf } from "@/plane/bases";
import { AxisRow } from "@/revolve/AxisRow";
import type { Thing } from "@/server/messages";
import { useServer } from "@/server/store";

import { chooseEdge, clearPath, type PathDraft, removePiece, showPiece } from "./pickPath";

const FOLLOWS: [Follows, string][] = [
  ["along", "Along lines"],
  ["helix", "Helix"],
];
export const CORNERS: [Draft["corners"], string][] = [
  ["sharp", "Cut at an angle"],
  ["round", "Rounded"],
];
const MEASURES: [Measures, string][] = [
  ["turns", "By turns"],
  ["height", "By height"],
];

const called = (on: string, document: EcadDocument) =>
  itemIn(on, document) ? nameOf({ on }, document) : describeEdge(on, document);

const NONE: Thing[] = [];

/** What the engine says about one piece of the path, now or in what is saved. */
function useTrouble(draft: Draft) {
  const state = useLook();
  const at = `documents/${draft.documentId}/steps/${draft.id}/path/items/`;
  const known = useServer(({ solids }) =>
    solids?.problems.find(({ where }) => where.startsWith(at)),
  );
  const looked = pieceAt(state.look?.at ?? "");
  if (looked !== undefined && problemNow(state))
    return { piece: looked, choices: state.look?.choices ?? NONE };
  // While it is being picked, the view has what was there before the step.
  if (state.look || !known || !draft.isPickingPath) return undefined;
  return { piece: pieceAt(known.where), choices: known.choices ?? NONE };
}

interface PieceProps extends Pick<PathRowProps, "onChoose"> {
  piece: Piece;
  draft: PathDraft;
  document: EcadDocument;
  /** What to pick from instead, if something is wrong with it. */
  choices?: Thing[];
}

/** One line, curve or edge of the path. A lost one can be picked again, in the view or from a list. */
function PieceRow({ piece: { id, on }, draft, document, choices, onChoose }: PieceProps) {
  const isReplacing = draft.replacing === id;
  return (
    <li className="flex flex-col gap-1">
      <div
        className={cn(
          "flex rounded-control bg-chosen py-1 pr-1 pl-2",
          choices && "bg-error text-on-accent",
        )}
        onPointerEnter={() => showPiece(on)}
        onPointerLeave={() => showPiece(undefined)}
      >
        <span className="min-w-0 flex-1 wrap-anywhere">
          {called(on, document)}
          <span className={cn("block text-small", !choices && "text-muted")}>{on}</span>
        </span>
        <button
          type="button"
          aria-label={`Remove ${on}`}
          title="Take this out of the path"
          className="self-start rounded-control px-1.5 hover:bg-raised"
          onClick={() => removePiece(id)}
        >
          ✕
        </button>
      </div>
      {choices && (
        <button
          type="button"
          aria-pressed={isReplacing}
          className="min-h-control rounded-control bg-well px-2 py-1 text-left hover:bg-raised aria-pressed:bg-accent aria-pressed:text-on-accent"
          onClick={() => onChoose({ isPickingPath: true, replacing: isReplacing ? undefined : id })}
        >
          {isReplacing ? "Click another one in the view" : "Pick again"}
        </button>
      )}
      {choices && isReplacing && choices.length > 0 && (
        <fieldset className="max-h-40 overflow-y-auto" aria-label="Edges to pick from">
          {choices.map((choice) => (
            <button
              key={choice.name}
              type="button"
              className="block w-full rounded-control px-1.5 py-1 text-left hover:bg-raised"
              onPointerEnter={() => hover(choice)}
              onPointerLeave={() => hover(null)}
              onFocus={() => hover(choice)}
              onBlur={() => hover(null)}
              onClick={() => chooseEdge(choice)}
            >
              {called(choice.name, document)}
              <span className="block text-small wrap-anywhere text-muted">{choice.name}</span>
            </button>
          ))}
        </fieldset>
      )}
    </li>
  );
}

interface PathRowProps {
  draft: PathDraft;
  document: EcadDocument;
  onChoose: (chosen: Pick<PathDraft, "isPickingPath" | "replacing">) => void;
  /** The piece that something is wrong with, and what to pick from instead. */
  trouble?: { piece?: string; choices: Thing[] };
}

/** The lines, curves and edges that it goes along. */
export function PathRow({ draft, document, onChoose, trouble }: PathRowProps) {
  const { path, isPickingPath, replacing } = draft;
  const isPicking = isPickingPath && replacing === undefined;
  return (
    <div className="grid grid-cols-[78px_minmax(0,1fr)] gap-2">
      <span className="pt-1 text-muted">Path</span>
      <div className="flex min-w-0 flex-col gap-1">
        {path.length > 0 && (
          <ul
            className="scrollbar-room flex max-h-56 flex-col gap-1 overflow-y-auto"
            aria-label="Path"
          >
            {path.map((piece) => (
              <PieceRow
                key={piece.id}
                piece={piece}
                draft={draft}
                document={document}
                onChoose={onChoose}
                choices={trouble?.piece === piece.id ? trouble.choices : undefined}
              />
            ))}
          </ul>
        )}
        <button
          type="button"
          aria-pressed={isPicking}
          className="rounded-control border border-dashed border-border px-2 py-1 text-left text-muted hover:bg-raised aria-pressed:border-focus aria-pressed:text-icon-line"
          onClick={() => onChoose({ isPickingPath: !isPicking, replacing: undefined })}
        >
          {path.length
            ? isPicking
              ? "Click more, or here when done"
              : "Change the path"
            : "Click lines or edges in the view"}
        </button>
        {isPicking && path.length > 1 && (
          <button
            type="button"
            title="Take all of it out, to pick another path"
            className="rounded-control px-2 py-1 text-left text-muted hover:bg-raised"
            onClick={clearPath}
          >
            Clear the path
          </button>
        )}
      </div>
    </div>
  );
}

function HelixFields({ draft, document }: { draft: Draft; document: EcadDocument }) {
  const { pitch, coils, height, measures, leftHanded, reverse } = draft;
  const problems = problemsIn(draft);
  return (
    <>
      <AxisRow draft={draft} document={document} />
      <NumberField
        label="Pitch"
        value={pitch}
        problem={problems.pitch}
        onChange={(typed) => choose({ pitch: typed })}
      />
      <SelectField
        label="Length"
        value={measures}
        options={MEASURES}
        onChange={(chosen) => {
          const found = MEASURES.find(([each]) => each === chosen);
          if (found) choose({ measures: found[0] });
        }}
      />
      {measures === "turns" ? (
        <NumberField
          label="Turns"
          unit=""
          value={coils}
          problem={problems.coils}
          onChange={(typed) => choose({ coils: typed })}
        />
      ) : (
        <NumberField
          label="Height"
          value={height}
          problem={problems.height}
          onChange={(typed) => choose({ height: typed })}
        />
      )}
      <CheckField
        label="Left-handed"
        isOn={leftHanded}
        onChange={() => choose({ leftHanded: !leftHanded })}
      />
      <CheckField
        label="Go the opposite way"
        isOn={reverse}
        onChange={() => choose({ reverse: !reverse })}
      />
    </>
  );
}

/** What a sweep goes along, and how. */
export function SweepFields({ draft, document }: { draft: Draft; document: EcadDocument }) {
  const { follows, corners, path } = draft;
  const trouble = useTrouble(draft);
  return (
    <>
      <ToolGroup label="What it goes along">
        {FOLLOWS.map(([each, name]) => (
          <button
            key={each}
            type="button"
            aria-pressed={follows === each}
            className="h-control flex-1 hover:bg-raised aria-pressed:bg-accent aria-pressed:text-on-accent"
            onClick={() => chooseFollows(each)}
          >
            {name}
          </button>
        ))}
      </ToolGroup>
      {follows === "helix" ? (
        <HelixFields draft={draft} document={document} />
      ) : (
        <>
          <PathRow draft={draft} document={document} onChoose={choose} trouble={trouble} />
          {(path.length > 1 || corners === "round") && (
            <SelectField
              label="Sharp turns"
              value={corners}
              options={CORNERS}
              onChange={(chosen) => {
                const found = CORNERS.find(([each]) => each === chosen);
                if (found) choose({ corners: found[0] });
              }}
            />
          )}
        </>
      )}
    </>
  );
}
