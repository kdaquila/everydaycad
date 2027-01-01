import { Button } from "@/components/ui/button";
import { commandOf, runCommand } from "@/commands/commands";
import { Icon } from "@/pieces/Icon";
import { useVisibleParts } from "@/section/shown";
import { useView } from "@/view/view";

/** Says why the view looks empty, when the way the parts are drawn leaves nothing of them. */
export function NothingShows() {
  const isNothing = useView((view) => view.transparency === 1 && !view.edges);
  const hasParts = useVisibleParts().length > 0;
  if (!isNothing || !hasParts) return null;
  return (
    <div className="mt-1.5 flex w-fit max-w-full items-center gap-2 rounded-control border border-link bg-bar px-2.5 py-1.5">
      <Icon name="hidden" />
      <span className="wrap-anywhere">
        The parts can't be seen, as Transparency is at 100% and Edges are off.
      </span>
      <Button
        variant="link"
        className="pointer-events-auto shrink-0 px-1"
        onClick={() => runCommand(commandOf("edges"))}
      >
        Turn on Edges
      </Button>
    </div>
  );
}
