import { useServer } from "@/server/store";
import { useSketch } from "@/sketch/state";
import { say, sayExactly } from "@/state/window";

import { isOnlyCounted, type Picked, useSelection } from "./selection";

/*
 * Copies what Python calls the selected things. That is also what agents go by, so it can be pasted
 * into a chat or a script as it is.
 */

/** Puts text on the clipboard, and says so. `more` is a sentence to say after that. */
export async function copyText(text: string, said = text, more = "") {
  try {
    await navigator.clipboard.writeText(text);
    sayExactly(`Copied ${said}.${more && ` ${more}`}`);
  } catch {
    say("The browser didn't allow copying.");
  }
}

const COPYABLE = new Set<Picked["kind"]>(["part", "face", "edge", "corner"]);
/** A step can have the same id as a part, so a copied one wouldn't say which of them is meant. */
export const isCopyable = ({ kind }: Picked) => COPYABLE.has(kind);

/** A part goes by its id: two can have the same name, and a name can have quotes in it. */
const nameOf = ({ kind, part, name }: Picked) => (kind === "part" ? part : name);

/** Why the name of this can't be used later, or nothing if it can. */
function whyNoName({ kind, part, name }: Picked) {
  if (kind !== "face" && kind !== "edge" && kind !== "corner") return undefined;
  const solid = useServer.getState().solids?.parts.find(({ id }) => id === part);
  const list = { face: solid?.faces, edge: solid?.edges, corner: solid?.corners }[kind];
  const found = list?.find((each) => each.name === name);
  // It can be on what the open tool is only showing so far.
  if (!found) return "isn't in the file yet, as the open tool only shows it so far.";
  if (!isOnlyCounted(name)) return undefined;
  return `has no lasting name. Nothing tells it apart from the ${kind}s like it, so they are only counted.`;
}

export function whyNotCopyName() {
  if (useSketch.getState().open)
    return "This is for parts, faces, edges and corners. Leave the sketch first.";
  const { selected } = useSelection.getState();
  if (!selected.length) return "Select a part, face, edge or corner first.";
  if (!selected.every(isCopyable))
    return "Only parts, faces, edges and corners have a name to copy.";
  const wrong = selected.find(whyNoName);
  if (!wrong) return undefined;
  const which = selected.length > 1 ? `One ${wrong.kind} that is selected` : `This ${wrong.kind}`;
  return `${which} ${whyNoName(wrong)}`;
}

/** With several, each is on a line of its own, as the name of an edge has spaces in it. */
export function copyNames() {
  const names = useSelection.getState().selected.map(nameOf);
  void copyText(names.join("\n"), names.length > 1 ? `${names.length} names` : names[0]);
}
