import type { EcadDocument } from "@/format";
import { asShown, inPanelWords } from "@/model/said";
import { hover } from "@/model/selection";
import { useServer } from "@/server/store";
import { useCurrentDocument } from "@/state/file";

/**
 * A message of the engine, with faces and edges called what the panels call them. Pointing at one
 * lights it up in the view. Every place that shows such a message uses this.
 */
export function Said({ text, document }: { text: string; document?: EcadDocument }) {
  const current = useCurrentDocument();
  const file = useServer((state) => state.file);
  return inPanelWords(text, document ?? current, file).map(({ text: words, thing }, at) => {
    // What is in another document isn't in the view.
    if (!thing || (document && document.id !== current?.id)) return words;
    return (
      <span
        // Their order is all that tells them apart.
        // oxlint-disable-next-line react/no-array-index-key
        key={at}
        className="hover:underline"
        onPointerEnter={() => hover(asShown(thing))}
        onPointerLeave={() => hover(null)}
      >
        {words}
      </span>
    );
  });
}
