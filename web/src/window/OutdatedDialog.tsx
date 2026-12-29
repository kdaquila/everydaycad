import { Button } from "@/components/ui/button";
import { AskDialog } from "@/components/ui/dialog";
import { useServer } from "@/server/store";

/** An open page stays as it was when EverydayCAD is updated, and may not know what files have now. */
export function OutdatedDialog() {
  const isOpen = useServer(({ isOutdated, saved }) => isOutdated && saved);
  const hasClash = useServer(({ clashes }) => clashes.length > 0);
  return (
    <AskDialog title="EverydayCAD was updated" open={isOpen}>
      <p>This page was open before that, so it has to be loaded again. Your work is saved.</p>
      {hasClash && (
        <p className="mt-2">
          You and someone else changed the same thing, and the file has their version. Yours is in
          the history.
        </p>
      )}
      <Button variant="main" className="mt-3" onClick={() => window.location.reload()}>
        Reload the page
      </Button>
    </AskDialog>
  );
}
