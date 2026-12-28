import { AskDialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useLook } from "@/extrude/look";
import { useAnswer } from "@/window/useCommandState";

import { goOn, goOnWithoutDraft, lostBy, stay, useLeaving } from "./leaving";

/** Asks what to do with something unfinished, before going to another document or file. */
export function LeavingDialog() {
  const asking = useLeaving((state) => state.asking);
  useLook(); // What the engine says about an extrude can come in meanwhile.
  const whyNot = useAnswer(() => asking && lostBy(asking)?.whyNot);
  return (
    <AskDialog
      title={`The ${asking?.what} isn't finished`}
      open={asking !== undefined}
      onOpenChange={(isOpen) => !isOpen && stay()}
    >
      <p>{asking?.doing} closes it, and what you did in it isn't saved yet.</p>
      {whyNot && (
        <p className="mt-1.5 text-small text-muted">It can't be finished as it is. {whyNot}</p>
      )}
      {/* The first one gets the keyboard, so Enter finishes it. */}
      <div className="mt-3 flex flex-wrap gap-1.5">
        <Button variant="main" aria-disabled={Boolean(whyNot)} onClick={() => goOn(true)}>
          Finish it first
        </Button>
        <Button onClick={() => goOn(false)}>Throw it away</Button>
        <Button onClick={stay}>Stay here</Button>
      </div>
    </AskDialog>
  );
}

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
