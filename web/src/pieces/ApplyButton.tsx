import { Button } from "@/components/ui/button";

import { Tip } from "./Tip";

/** The button of a small form that is used right away, such as the one that moves things. */
export function ApplyButton({ whyNot }: { whyNot?: string }) {
  return (
    <Tip
      name="Apply"
      shortcut="Enter"
      help="Uses what you typed. Pressing Enter does the same."
      whyNot={whyNot}
    >
      <Button
        type="submit"
        variant="main"
        className="h-7 px-2"
        // The field keeps the keyboard, so nothing in it is lost, and it can be put right after a problem.
        onMouseDown={(event) => event.preventDefault()}
      >
        Apply
      </Button>
    </Tip>
  );
}
