import { cn } from "cn";

import { Icon } from "@/pieces/Icon";
import { lit } from "@/pieces/lit";
import { hover } from "@/model/selection";
import { Tip } from "@/pieces/Tip";
import { nameOf, thingOf } from "@/plane/bases";
import type { Taken } from "@/plane/state";
import { useCurrentDocument } from "@/state/file";

import { change, isLost, unpick } from "./mode";
import type { Draft } from "./state";

/** One thing that has to be picked. The next click is for the one that is lit up. */
export function Slot({
  draft,
  slot,
  label,
  empty,
  pick,
  part,
  onCenter,
}: {
  draft: Draft;
  slot: Draft["slot"];
  label: string;
  empty: string;
  pick?: Taken;
  /** Where it is. Shown by itself if only the part counts. */
  part?: string;
  /** Asks for another face, to go halfway between the two. Only if this one is flat. */
  onCenter?: () => void;
}) {
  const document = useCurrentDocument();
  const isNext = draft.slot === slot;
  const home = document?.parts.find(({ id }) => id === part)?.name;
  const name = pick ? nameOf(pick, document) : home;
  return (
    <div className={cn("rounded-control px-1.5 py-1", isNext && "bg-selected-row")}>
      <div className="grid grid-cols-[72px_minmax(0,1fr)] items-start gap-2">
        <button
          type="button"
          aria-label={`Pick ${label.toLowerCase()}`}
          aria-pressed={isNext}
          className="flex h-control items-center rounded-control text-left text-muted hover:text-text"
          onClick={() => change({ slot })}
        >
          {label}
        </button>
        {name === undefined ? (
          <span className="flex min-h-control items-center text-muted">{empty}</span>
        ) : (
          <div className="flex items-start gap-1.5" {...lit(thingOf(pick, document))}>
            <p className="min-w-0 flex-1 wrap-anywhere">
              {name}
              {pick && isLost(pick) ? (
                <span className="block text-small text-error-text">Gone. Pick something else.</span>
              ) : (
                (home || !pick) && (
                  <span className="block text-small text-muted">
                    {pick ? `On ${home}` : "The whole part"}
                  </span>
                )
              )}
              {onCenter && (
                <Tip name="Center" help="Puts it halfway between this face and another one.">
                  <button
                    type="button"
                    aria-label={`Center ${label.toLowerCase()}`}
                    className="rounded-control text-small text-link hover:underline"
                    onClick={onCenter}
                  >
                    Center
                  </button>
                </Tip>
              )}
            </p>
            <button
              type="button"
              aria-label={`Take out ${name}`}
              className="flex size-control shrink-0 items-center justify-center rounded-control text-muted hover:bg-raised hover:text-text"
              onClick={() => {
                hover(null);
                unpick(slot);
              }}
            >
              <Icon name="close" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
