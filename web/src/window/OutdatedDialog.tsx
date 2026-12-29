import { Button } from "@/components/ui/button";
import { AskDialog } from "@/components/ui/dialog";
import { browser } from "@/leaving/folders";
import { isDraft } from "@/server/drafts";
import { useServer } from "@/server/store";

/** An open page stays as it was when EverydayCAD is updated, and may not know what files have now. */
export function OutdatedDialog() {
  const isUnsaved = useServer(({ name }) => isDraft(name));
  // A draft is only in the server's memory. Without a connection, this page may be all there is.
  const isOpen = useServer(
    ({ isOutdated, saved, name, connection }) =>
      isOutdated && saved && (!isDraft(name) || connection === "connected"),
  );
  const hasClash = useServer(({ clashes }) => clashes.length > 0);
  return (
    <AskDialog title="EverydayCAD was updated" open={isOpen}>
      <p>
        This page was open before that, so it has to be loaded again.{" "}
        {isUnsaved ? "Your draft will still be here." : "Your work is saved."}
      </p>
      {hasClash && (
        <p className="mt-2">
          You and someone else changed the same thing, and the file has their version. Yours is in
          the history.
        </p>
      )}
      <Button variant="main" className="mt-3" onClick={() => browser.reload()}>
        Reload the page
      </Button>
    </AskDialog>
  );
}
