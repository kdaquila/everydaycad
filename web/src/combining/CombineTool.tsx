import { cn } from "cn";

import { listed, namesOf } from "@/deleting/words";
import type { EcadDocument } from "@/format";
import { hover } from "@/model/selection";
import { CheckField, LabelledRow, SelectField } from "@/pieces/fields";
import { Icon } from "@/pieces/Icon";
import { ToolGroup } from "@/pieces/ToolButton";
import { ToolPanel } from "@/pieces/ToolPanel";
import { useServer } from "@/server/store";
import { useBuilt } from "@/sketch/built";
import { useCurrentDocument } from "@/state/file";

import { movedSince, OPERATIONS, partsFor, type Resting, restingWith } from "./choices";
import { lookNow, useLook } from "./look";
import {
  cancelCombine,
  chooseOperation,
  choosePart,
  finishCombine,
  leaveOut,
  placeAgain,
  switchKeep,
  switchKeepLines,
  whyNotReady,
} from "./mode";
import { type Draft, useCombine } from "./state";

function Operations({ operation }: Pick<Draft, "operation">) {
  return (
    <>
      <ToolGroup label="What it does">
        {OPERATIONS.map(({ id, name }) => (
          <button
            key={id}
            type="button"
            aria-pressed={operation === id}
            className="h-control flex-1 hover:bg-raised aria-pressed:bg-accent aria-pressed:text-on-accent"
            onClick={() => chooseOperation(id)}
          >
            {name}
          </button>
        ))}
      </ToolGroup>
      <p className="text-small text-muted">{OPERATIONS.find(({ id }) => id === operation)?.does}</p>
    </>
  );
}

/** The part that stays. A step that is there already only shows which one it is. */
function StaysRow({ draft, document }: { draft: Draft; document: EcadDocument }) {
  const { id, part } = draft;
  if (id !== undefined)
    return (
      <LabelledRow label="Stays">
        <span className="wrap-anywhere">{namesOf([part ?? ""], document.parts)[0]}</span>
      </LabelledRow>
    );
  return (
    <SelectField
      label="Stays"
      value={part ?? ""}
      options={[
        ...(part === undefined ? [["", "Click a part"] as const] : []),
        ...partsFor(document).map((each) => [each.id, each.name] as const),
      ]}
      onChange={(chosen) => chosen && choosePart(chosen)}
    />
  );
}

/** The parts that are used on it, each with what is wrong with it. */
function Others({ draft, document }: { draft: Draft; document: EcadDocument }) {
  const look = lookNow(useLook());
  const names = namesOf(
    draft.others.map(({ part }) => part),
    document.parts,
  );
  return (
    <section aria-label="With">
      <h3 className="mb-1 text-small text-muted">With</h3>
      {names.length > 0 && (
        <ul className="-mx-1.5 mb-1 flex flex-col">
          {draft.others.map(({ part }, at) => (
            <li key={part}>
              <div
                className={cn(
                  "flex h-control items-center gap-2 rounded-control pl-1.5",
                  look?.other === at && "bg-error text-on-accent",
                )}
                onPointerEnter={() => hover({ kind: "part", part, name: "" })}
                onPointerLeave={() => hover(null)}
              >
                <Icon name="part" />
                <span className="min-w-0 flex-1 truncate">{names[at]}</span>
                <button
                  type="button"
                  aria-label={`Leave out ${names[at]}`}
                  title="Leave out"
                  className="flex size-6 items-center justify-center rounded-control hover:bg-raised"
                  onClick={() => leaveOut(part)}
                >
                  <Icon name="close" />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className="text-small text-muted">
        {names.length ? "Click another part to add it." : "Click the parts to use on it."}
      </p>
    </section>
  );
}

const count = (many: number, one: string) => `${many} ${one}${many === 1 ? "" : "s"}`;

/** What becomes of all that is about the parts that go into the other one. */
function WhatRests({ draft, document }: { draft: Draft; document: EcadDocument }) {
  const file = useServer((state) => state.file);
  if (!file || draft.keep || !draft.others.length) return null;
  const rests: Resting = restingWith(draft, file, document);
  const { joints, links, groups, smaller, notes, repainted } = rests;
  const things = [
    ...joints.map((name) => ({ icon: "joint" as const, name })),
    ...links.map((name) => ({ icon: "link" as const, name })),
    ...groups.map((name) => ({ icon: "rigidGroup" as const, name })),
  ];
  const [stays] = namesOf([draft.part ?? ""], document.parts);
  const used = namesOf(
    draft.others.map(({ part }) => part),
    document.parts,
  );
  const isOne = used.length === 1;
  return (
    <section aria-label="What happens to them" className="flex flex-col gap-1 text-small">
      <p className="text-muted">
        {listed(used)} {isOne ? "is no part of its own" : "are no parts of their own"} after this.
        Deleting this step brings {isOne ? "it" : "them"} back.
      </p>
      {things.length + notes.length > 0 && (
        <>
          <h3 className="text-muted">Off until then</h3>
          <ul>
            {things.map(({ icon, name }) => (
              <li key={`${icon} ${name}`} className="flex gap-2 py-0.5">
                <Icon name={icon} /> <span className="min-w-0 wrap-anywhere">{name}</span>
              </li>
            ))}
            {notes.length > 0 && (
              <li className="flex gap-2 py-0.5">
                <Icon name="note" /> {count(notes.length, "note")}
              </li>
            )}
          </ul>
        </>
      )}
      {smaller.length > 0 && (
        <p className="text-muted">
          {listed(smaller)} {smaller.length === 1 ? "goes" : "go"} on with the other parts.
        </p>
      )}
      {repainted.length > 0 && draft.operation !== "cut" && stays && (
        <p className="text-muted">
          {listed(repainted)} {repainted.length === 1 ? "gets" : "get"} the material and color of{" "}
          {stays}.
        </p>
      )}
    </section>
  );
}

/** For kept parts that went somewhere else after they were used. */
function MovedSince({ draft, document }: { draft: Draft; document: EcadDocument }) {
  const { file, solids } = useServer();
  const moved = file ? movedSince(draft, file, solids?.placed ?? []) : [];
  if (!moved.length) return null;
  return (
    <div className="flex flex-col items-start gap-1 text-small text-muted">
      <p>
        {listed(namesOf(moved, document.parts))} moved since, which doesn't change this by itself.
      </p>
      <button
        type="button"
        className="min-h-control rounded-control bg-well px-2 py-1 text-text hover:bg-raised"
        onClick={() => placeAgain(moved)}
      >
        Use {moved.length === 1 ? "it" : "them"} where {moved.length === 1 ? "it is" : "they are"}{" "}
        now
      </button>
    </div>
  );
}

function Panel({ draft, document }: { draft: Draft; document: EcadDocument }) {
  const look = lookNow(useLook());
  return (
    <>
      <Operations operation={draft.operation} />
      <StaysRow draft={draft} document={document} />
      <Others draft={draft} document={document} />
      <CheckField label="Keep the used parts too" isOn={draft.keep} onChange={switchKeep} />
      {draft.operation === "join" && (
        <CheckField
          label="Keep lines where they meet"
          isOn={draft.keepLines}
          onChange={switchKeepLines}
        />
      )}
      <MovedSince draft={draft} document={document} />
      <WhatRests draft={draft} document={document} />
      <output className="flex flex-col gap-1.5 text-small wrap-anywhere empty:hidden">
        {look?.problem && <p className="text-error-text">{look.problem}</p>}
        {look?.breaks.map(({ name, message }) => (
          <p key={`${name ?? ""} ${message}`} className="text-warning">
            {name && `${name}: `}
            {message}
          </p>
        ))}
      </output>
    </>
  );
}

/** The panel that joins whole parts, cuts one with others, or keeps what they share. */
export function CombineTool() {
  const { draft } = useCombine();
  // All that OK goes by.
  useServer((state) => state.connection);
  useServer((state) => state.engine);
  useBuilt();
  useLook();
  const document = useCurrentDocument();
  if (!draft || !document) return null;
  const isIdle = draft.before !== undefined && !draft.isTouched;
  return (
    <ToolPanel
      title={draft.before?.name ?? "Combine"}
      whyNotOk={isIdle ? undefined : whyNotReady(draft)}
      onOk={finishCombine}
      onCancel={cancelCombine}
      keepsFocus
      scrolls
    >
      <Panel draft={draft} document={document} />
    </ToolPanel>
  );
}
