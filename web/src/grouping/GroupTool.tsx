import { listed, namesOf } from "@/deleting/words";
import type { EcadDocument } from "@/format";
import { Icon } from "@/pieces/Icon";
import { ToolPanel } from "@/pieces/ToolPanel";
import { useServer } from "@/server/store";
import { useBuilt } from "@/sketch/built";
import { areOne, groundedIn, stayingIn } from "@/state/bodies";
import { useCurrentDocument } from "@/state/file";
import { say } from "@/state/window";

import { cancelRigidGroup, finishRigidGroup, togglePart, whyNotDone } from "./mode";
import { type Draft, isGroupChanged, useGrouping } from "./state";

/** What holding these together means for what is there already. */
function meaningOf({ id, parts }: Draft, document: EcadDocument) {
  if (parts.length < 2) return [];
  const others = document.rigid_groups?.filter((group) => group.id !== id) ?? [];
  const after = { ...document, rigid_groups: [...others, { id: "", name: "", parts }] };
  const names = (ids: string[]) => listed(namesOf(ids, document.parts));
  const shared = others.filter((group) => group.parts.some((part) => parts.includes(part)));
  const grounded = groundedIn(document).filter((part) => parts.includes(part));
  const resting = document.joints.filter(
    (joint) => joint.parts.some((part) => parts.includes(part)) && areOne(after, joint.parts),
  );
  return [
    ...shared.map(
      (group) =>
        `${names(group.parts.filter((part) => parts.includes(part)))} is in ${group.name} too, so both hold together.`,
    ),
    grounded.length
      ? `${names(grounded)} ${grounded.length === 1 ? "is" : "are"} grounded, so all of them stay.`
      : stayingIn(after).has(parts[0]!) && "All of them stay, as something in it is grounded.",
    resting.length > 0 &&
      `${listed(resting.map(({ name }) => name))} can't move while they are together.`,
  ].filter((each): each is string => Boolean(each));
}

function Panel({ draft, document }: { draft: Draft; document: EcadDocument }) {
  const parts = document.parts.filter(({ id }) => draft.parts.includes(id));
  return (
    <>
      <p className="text-small text-muted">
        Click a part in the view to add it or leave it out. All of them move as one.
      </p>
      {parts.length > 0 && (
        <ul aria-label="Parts" className="-mx-1.5 flex flex-col">
          {parts.map(({ id, name }) => (
            <li key={id} className="flex h-control items-center gap-2 pl-1.5">
              <Icon name="part" />
              <span className="min-w-0 flex-1 truncate">{name}</span>
              <button
                type="button"
                aria-label={`Leave out ${name}`}
                title="Leave out"
                className="flex size-6 items-center justify-center rounded-control text-muted hover:bg-raised hover:text-text"
                onClick={() => togglePart(id)}
              >
                <Icon name="close" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <output className="flex flex-col gap-1.5 text-small wrap-anywhere text-muted empty:hidden">
        {meaningOf(draft, document).map((each) => (
          <p key={each}>{each}</p>
        ))}
      </output>
    </>
  );
}

/** The panel of the rigid group that is being made or changed. */
export function GroupTool() {
  const draft = useGrouping((state) => state.draft);
  const document = useCurrentDocument();
  useServer((state) => state.connection);
  useServer((state) => state.engine);
  useBuilt();
  if (!draft || !document) return null;
  const name = document.rigid_groups?.find(({ id }) => id === draft.id)?.name;
  return (
    <ToolPanel
      key={draft.id ?? "new"}
      title={name ?? "New rigid group"}
      whyNotOk={draft.id && !isGroupChanged(draft) ? undefined : whyNotDone(draft)}
      onOk={finishRigidGroup}
      onCancel={() => {
        say("");
        cancelRigidGroup();
      }}
      // Clicking the parts comes first, and Enter works from the view too.
      keepsFocus
      scrolls
    >
      <Panel draft={draft} document={document} />
    </ToolPanel>
  );
}
