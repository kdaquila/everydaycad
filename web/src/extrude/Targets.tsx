import type { EcadDocument } from "@/format";
import { describe } from "@/model/names";
import { hover } from "@/model/selection";
import type { Thing } from "@/server/messages";
import { useServer } from "@/server/store";

import { targetField } from "./choices";
import { useLook } from "./look";
import { chooseTarget } from "./mode";
import type { Draft } from "./state";

const NONE: Thing[] = [];

/** What there is at this step, when what was picked is lost or doesn't work. */
function useChoices({ kind, id, documentId }: Draft) {
  const looked = useLook(({ look }) => look?.choices ?? NONE);
  const where = `documents/${documentId}/steps/${id}/${targetField(kind)}`;
  const known = useServer(
    ({ solids }) => solids?.problems.find((each) => each.where === where)?.choices ?? NONE,
  );
  return looked.length ? looked : known;
}

/** Faces to go up to or edges to turn around, to pick from if that is hard to do in the view. */
export function Targets({
  draft,
  document,
  label,
  fits = () => true,
}: {
  draft: Draft;
  document: EcadDocument;
  label: string;
  fits?: (name: string) => boolean;
}) {
  const choices = useChoices(draft).filter(({ name }) => fits(name));
  if (!choices.length) return null;
  return (
    <fieldset className="-mx-1.5 max-h-40 overflow-y-auto" aria-label={label}>
      {choices.map((choice) => {
        const { part, name } = choice;
        return (
          <label
            key={`${part} ${name}`}
            className="block rounded-control px-1.5 py-1 hover:bg-raised has-checked:bg-selected-row has-focus-visible:outline-2 has-focus-visible:outline-focus"
            onPointerEnter={() => hover(choice)}
            onPointerLeave={() => hover(null)}
          >
            <input
              type="radio"
              name="target"
              className="sr-only"
              checked={name === draft.target}
              onChange={() => chooseTarget(name)}
            />
            {describe(choice, document)}
            <span className="block text-small wrap-anywhere text-muted">{name}</span>
          </label>
        );
      })}
    </fieldset>
  );
}
