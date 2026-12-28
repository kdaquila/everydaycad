import type { ReactNode } from "react";

import { listed } from "@/deleting/words";
import { isRelationship } from "@/joint/relating";
import { usePlaces } from "@/model/open";
import { NumberField } from "@/pieces/fields";
import { Icon } from "@/pieces/Icon";
import { ToolPanel } from "@/pieces/ToolPanel";
import { useServer } from "@/server/store";
import { useBuilt } from "@/sketch/built";
import { useCurrentDocument } from "@/state/file";

import type { Plan } from "./choices";
import { lookNow, useLook } from "./look";
import {
  cancelDuplicate,
  finishDuplicate,
  planNow,
  switchGroup,
  switchOutside,
  typeFar,
  whyNotReady,
} from "./mode";
import { AXES, type Draft, useDuplicate } from "./state";

const Small = ({ children }: { children: ReactNode }) => (
  <p className="text-small text-muted">{children}</p>
);

/** Parts that the same happens to, and what that is. */
function PartsWhich({
  title,
  says,
  parts,
}: {
  title: string;
  says: string;
  parts: { id: string; name: string; of?: string }[];
}) {
  if (!parts.length) return null;
  return (
    <section aria-label={title}>
      <h3 className="text-small text-muted">{title}</h3>
      <ul className="my-1 flex max-h-32 flex-col gap-0.5 overflow-y-auto">
        {parts.map(({ id, name, of }) => (
          <li key={id} className="flex items-center gap-2">
            <Icon name="part" />
            <span className="min-w-0 wrap-anywhere">
              {name}
              {of && <span className="text-muted"> of {of}</span>}
            </span>
          </li>
        ))}
      </ul>
      <Small>{says}</Small>
    </section>
  );
}

/** A joint to a part that isn't copied, or a rigid group with one. */
function OutsideBox({
  name,
  to,
  isOn,
  whyNot,
  onSwitch,
}: {
  name: string;
  to: string;
  isOn: boolean;
  whyNot?: string;
  onSwitch: (isOn: boolean) => void;
}) {
  return (
    <div>
      <label className="flex items-start gap-2 has-disabled:text-muted">
        <input
          type="checkbox"
          className="mt-0.5 accent-accent"
          checked={isOn}
          disabled={whyNot !== undefined}
          onChange={() => onSwitch(!isOn)}
        />
        <span className="min-w-0 wrap-anywhere">
          {name} <span className="text-muted">to {to}</span>
        </span>
      </label>
      {whyNot && <Small>{whyNot}</Small>}
    </div>
  );
}

const counted = (many: number, what: string) => `${many} ${what}${many === 1 ? "" : "s"}`;

function comesAlong({ inside, links, groups, outsideGroups }: Plan) {
  const related = inside.filter(isRelationship).length;
  const joints = inside.length - related;
  const what = [
    ...(joints ? [counted(joints, "joint")] : []),
    ...(related ? [counted(related, "relationship")] : []),
    ...(links.length ? [counted(links.length, "motion link")] : []),
    ...(groups.length ? [counted(groups.length, "rigid group")] : []),
  ];
  const isOne = inside.length + links.length + groups.length === 1;
  if (what.length) return `${listed(what)} between them ${isOne ? "comes" : "come"} along.`;
  // One that is ticked holds them as well.
  return outsideGroups.some(({ isOn }) => isOn)
    ? ""
    : "There are no joints or relationships between them.";
}

function Panel({ draft, plan }: { draft: Draft; plan: Plan }) {
  const look = lookNow(useLook());
  const { drawn, followers, by, inside, links, outside, outsideGroups, leftBehind } = plan;
  const names = leftBehind.map(({ name }) => name);
  return (
    <>
      <Small>Click a part in the view to add it or leave it out.</Small>
      {AXES.map((axis, index) => (
        <NumberField
          key={axis}
          label={`Move ${axis}`}
          value={draft.far?.[axis].typed ?? String(by?.[index] ?? 0)}
          problem={draft.far?.[axis].problem}
          onChange={(typed) => typeFar(axis, typed)}
        />
      ))}
      <PartsWhich
        title="Separate copies"
        says="They get steps of their own. Changing the original doesn't change them."
        parts={drawn}
      />
      <PartsWhich
        title="Copies that follow"
        says="Each is one more copy of the same original, and changes with that."
        parts={followers.map(({ part: { id, name }, original }) => ({ id, name, of: original }))}
      />
      {(drawn.length + followers.length > 1 || inside.length + links.length > 0) && (
        <Small>{comesAlong(plan)}</Small>
      )}
      {outside.length + outsideGroups.length > 0 && (
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1 text-small text-muted">Join the copies as well with</legend>
          {outsideGroups.map(({ group, to, isOn }) => (
            <OutsideBox
              key={`group ${group.id}`}
              name={group.name}
              to={listed(to)}
              isOn={isOn}
              onSwitch={(next) => switchGroup(group.id, next)}
            />
          ))}
          {outside.map(({ joint, to, isOn, whyNot }) => (
            <OutsideBox
              key={`joint ${joint.id}`}
              name={joint.name}
              to={to}
              isOn={isOn}
              whyNot={whyNot}
              onSwitch={(next) => switchOutside(joint.id, next)}
            />
          ))}
        </fieldset>
      )}
      {names.length > 0 && (
        <Small>
          {listed(names)} {names.length === 1 ? "stays" : "stay"} with the originals only, as not
          all joints of {names.length === 1 ? "it" : "them"} are copied.
        </Small>
      )}
      <output className="flex flex-col gap-1.5 text-small wrap-anywhere empty:hidden">
        {look?.problem && <p className="text-error-text">{look.problem}</p>}
        {look?.breaks.map((message) => (
          <p key={message} className="text-warning">
            {message}
          </p>
        ))}
      </output>
    </>
  );
}

/** The panel that copies parts together with the joints between them. */
export function DuplicateTool() {
  const { draft } = useDuplicate();
  // All that the plan and OK go by.
  useServer((state) => state.file);
  useServer((state) => state.solids);
  useBuilt();
  usePlaces();
  useLook();
  const document = useCurrentDocument();
  if (!draft || !document) return null;
  const plan = planNow();
  return (
    <ToolPanel
      title="Duplicate with joints"
      whyNotOk={whyNotReady(draft)}
      onOk={finishDuplicate}
      onCancel={cancelDuplicate}
      keepsFocus={!draft.hadParts}
      scrolls
    >
      {plan ? (
        <Panel draft={draft} plan={plan} />
      ) : (
        <Small>Select the parts to copy, in the view or in the list.</Small>
      )}
    </ToolPanel>
  );
}
