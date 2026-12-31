import { AskDialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

import { goOnWithoutDraft, stay, useLeaving } from "./leaving";

/** Asks what to do with a draft that isn't saved, before something else opens in its place. */
export function DraftDialog() {
  const losing = useLeaving((state) => state.losing);
  return (
    <AskDialog
      title="The draft isn't saved"
      open={losing !== undefined}
      onOpenChange={(isOpen) => !isOpen && stay()}
    >
      <p>{losing?.doing} closes it, and it isn't on the disk yet.</p>
      <div className="mt-3 flex flex-wrap gap-1.5">
        <Button variant="main" onClick={() => void goOnWithoutDraft(true)}>
          Save it first
        </Button>
        <Button onClick={() => void goOnWithoutDraft(false)}>Throw it away</Button>
        <Button onClick={stay}>Stay here</Button>
      </div>
    </AskDialog>
  );
}
