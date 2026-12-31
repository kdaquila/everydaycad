import { useEffect, useRef } from "react";

import type { EcadDocument } from "@/format";
import { asShown, inPanelWords } from "@/model/said";
import { hover, type Picked } from "@/model/selection";
import { useServer } from "@/server/store";
import { useCurrentDocument } from "@/state/file";
import { useLengths } from "@/units/now";
import { inUnit } from "@/units/said";

const NONE: EcadDocument[] = [];

/** What the panels call something. Pointing at it lights it up in the view. */
function Name({ thing, words }: { thing: Picked; words: string }) {
  const isLit = useRef(false);
  const light = (isOn: boolean) => {
    isLit.current = isOn;
    hover(isOn ? asShown(thing) : null);
  };
  // The message can go while the mouse is on it, such as when the size is right again.
  useEffect(
    () => () => {
      if (isLit.current) hover(null);
    },
    [],
  );
  return (
    <span
      className="hover:underline"
      onPointerEnter={() => light(true)}
      onPointerLeave={() => light(false)}
    >
      {words}
    </span>
  );
}

interface Props {
  text: string;
  /** Where it is about, if that isn't the open document. */
  document?: EcadDocument;
  /** Whether it is about the whole file, as in the history. */
  isAboutFile?: boolean;
}

/**
 * A message of the engine, with faces and edges called what the panels call them, and sizes in the
 * unit of the file. Every place that shows such a message uses this.
 */
export function Said({ text, document, isAboutFile }: Props) {
  const current = useCurrentDocument();
  const file = useServer((state) => state.file);
  const one = document ?? current;
  const lengths = useLengths();
  const documents = isAboutFile ? (file?.documents ?? NONE) : one ? [one] : NONE;
  // What is in another document isn't in the view.
  const isInView = documents.length === 1 && documents[0]?.id === current?.id;
  return inPanelWords(text, documents, file).map(({ text: words, thing }, at) =>
    thing && isInView ? (
      // Their order is all that tells them apart.
      // oxlint-disable-next-line react/no-array-index-key
      <Name key={`${at} ${thing.name}`} thing={thing} words={words} />
    ) : (
      inUnit(words, lengths)
    ),
  );
}
