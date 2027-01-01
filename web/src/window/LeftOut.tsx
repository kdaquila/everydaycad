import { Button } from "@/components/ui/button";
import { useEarlierNow } from "@/hiding/leftOut";
import { showAllSteps } from "@/hiding/marker";
import { Icon } from "@/pieces/Icon";
import { useRender } from "@/render/state";
import { useCurrentDocument } from "@/state/file";

/** Says that the view is without the last steps, so that nobody takes that for all there is. */
export function LeftOut() {
  const document = useCurrentDocument();
  const earlier = useEarlierNow();
  const isRendering = useRender((state) => state.render !== undefined);
  if (!document || !earlier) return null;
  const last = document.steps.findLast(({ id }) => !earlier.leftOut.has(id));
  return (
    <div className="mb-1.5 flex w-fit max-w-full items-center gap-2 rounded-control border border-link bg-bar px-2.5 py-1.5">
      <Icon name="steps" />
      <span className="wrap-anywhere">
        {last ? `Steps after ${last.name} are left out.` : "All steps are left out."}
      </span>
      {!isRendering && (
        <Button variant="link" className="pointer-events-auto shrink-0 px-1" onClick={showAllSteps}>
          Show all steps
        </Button>
      )}
    </div>
  );
}
