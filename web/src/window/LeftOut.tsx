import { Button } from "@/components/ui/button";
import { useHidden } from "@/hiding/look";
import { useEarlierNow } from "@/hiding/leftOut";
import { showAllSteps } from "@/hiding/mode";
import { useHiding } from "@/hiding/state";
import { shapingIn } from "@/hiding/steps";
import type { EcadDocument } from "@/format";
import { Icon } from "@/pieces/Icon";
import { useRender } from "@/render/state";
import { useCurrentDocument } from "@/state/file";

function wordsOf(document: EcadDocument, part: string, step: string) {
  const steps = shapingIn(document, part);
  const at = steps.indexOf(step);
  const name = document.steps.find(({ id }) => id === step)?.name ?? step;
  const of = document.parts.find(({ id }) => id === part)?.name ?? part;
  const later = at < steps.length - 1 ? " and later" : "";
  return `${of} is shown without ${name}${later}${at ? "" : ", so nothing of it is left"}.`;
}

/** Says which parts show without their last steps, so that nobody takes that for all there is. */
export function LeftOut() {
  const document = useCurrentDocument();
  const until = useHiding((state) => state.until);
  const earlier = useEarlierNow();
  const hidden = useHidden();
  const isRendering = useRender((state) => state.render !== undefined);
  const parts = [...earlier.keys()].flatMap((part) => {
    const out = until.get(part);
    return out && !hidden.has(part) ? [{ part, step: out.step }] : [];
  });
  const [first, ...others] = parts;
  if (!document || !first) return null;
  const nameOf = (id: string) => document.parts.find((part) => part.id === id)?.name ?? id;
  return (
    <div className="pointer-events-auto mb-1.5 flex w-fit max-w-full items-center gap-2 rounded-control border border-link bg-bar px-2.5 py-1.5">
      <Icon name="hidden" />
      <span className="wrap-anywhere">
        {others.length
          ? `${parts.map(({ part }) => nameOf(part)).join(", ")} are shown without their last steps.`
          : wordsOf(document, first.part, first.step)}
      </span>
      {!isRendering && (
        <Button variant="link" className="shrink-0 px-1" onClick={showAllSteps}>
          Show all steps
        </Button>
      )}
    </div>
  );
}
