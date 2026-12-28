import { Button } from "@/components/ui/button";
import { AskDialog } from "@/components/ui/dialog";
import { useServer } from "@/server/store";

/** An open page stays as it was when EverydayCAD is updated, and may not know what files have now. */
export function OutdatedDialog() {
  const isOpen = useServer(({ isOutdated, saved }) => isOutdated && saved);
  return (
    <AskDialog title="EverydayCAD was updated" open={isOpen}>
      <p>This page was open before that, so it has to be loaded again. Your work is saved.</p>
      <Button variant="main" className="mt-3" onClick={() => window.location.reload()}>
        Reload the page
      </Button>
    </AskDialog>
  );
}
