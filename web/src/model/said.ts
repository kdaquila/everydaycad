import type { EcadDocument, EcadFile } from "@/format";
import { itemIn, nameOf } from "@/plane/bases";
import { useServer } from "@/server/store";
import { onOriginal } from "@/state/copies";
import { offArrays } from "@/state/repeating";

import { fits } from "./fits";
import { describe, describeEdge, onOther, stepsIn } from "./names";
import { shownParts } from "./open";
import type { Picked } from "./selection";

/*
 * What the engine says names faces and edges like scripts do: `block/top`. A person sees "Top of
 * Block" in the panels, so the page says that in messages too.
 */

/** A piece of a message. One with a thing is what the panels call that. */
export interface Said {
  text: string;
  /** What it is about, by the engine's name. */
  thing?: Picked;
}

/** The step in front, with those of the original on a copy of a part: `crank-2/crank-bar/`. */
const STEPS = /(?<![\w./-])(?:[a-z0-9-]+\/)+/g;
/** What steps call a face or an edge themselves. The rest is after sketch items, such as l1. */
const ITEM =
  /(?:(?:top|bottom|start|end|ledge|tip|side|corner|inside|outside|from)(?![\w-])|[a-z]+\d+(?:-[a-z]+\d+)*(?![\w-])|\d+(?=\())/y;
/** What is on an imported part: `flat z 4`, `edge at 0 0 4 size 20`. */
const IMPORTED =
  /(?:flat|hole|round|(?:inner )?(?:cone|ball|ring)|curved|edge)(?: (?:-?[xyz](?!\w)|-?\d+(?:\.\d+)?|(?:at|size|[ad])(?= -?\d)))+/y;
const COUNTED = / \(\d+ of \d+\)/y;

function matchAt(pattern: RegExp, text: string, at: number) {
  pattern.lastIndex = at;
  return pattern.exec(text)?.[0];
}

/** Where the bracket that opens here closes again, or nothing if it doesn't. */
function closing(text: string, start: number) {
  let depth = 0;
  for (let at = start; at < text.length; at++) {
    if ("([".includes(text[at]!)) depth++;
    else if (")]".includes(text[at]!) && --depth === 0) return at + 1;
  }
  return undefined;
}

/** All that people called lines in this file, as a face can have that in its name. Longest first. */
const lineNames = (file: EcadFile | null, documents: EcadDocument[]) =>
  [...new Set([...documents, ...(file?.documents ?? [])])]
    .flatMap(({ steps }) => steps)
    .flatMap((step) => (step.kind === "sketch" ? step.shapes : []))
    .flatMap(({ name }) => name ?? [])
    .toSorted((a, b) => b.length - a.length);

/** Where the name of one face ends that starts here, or nothing if this isn't one. */
function endOfFace(text: string, start: number, lines: string[]) {
  const steps = matchAt(new RegExp(STEPS, "y"), text, start);
  if (!steps) return undefined;
  const from = start + steps.length;
  const line = lines.find(
    (each) => text.startsWith(each, from) && !/\w/.test(text[from + each.length] ?? ""),
  );
  const item = line ?? matchAt(IMPORTED, text, from) ?? matchAt(ITEM, text, from);
  if (item === undefined) return undefined;
  const end = from + item.length;
  return text[end] === "(" ? closing(text, end) : end;
}

/** Where the name of a face, an edge or a corner ends that starts here. */
function endOfName(text: string, start: number, lines: string[]) {
  let end = endOfFace(text, start, lines);
  while (end !== undefined && text.startsWith(" & ", end)) end = endOfFace(text, end + 3, lines);
  if (end !== undefined && /^\[(?:near|from) /.test(text.slice(end, end + 6)))
    end = closing(text, end);
  if (end === undefined) return undefined;
  end += matchAt(COUNTED, text, end)?.length ?? 0;
  // More of it means that this is something else, such as a place in a folder.
  return /^(?:[\w/|[(-]|\.\w)/.test(text.slice(end, end + 2)) ? undefined : end;
}

/** What a shell calls the other side of a wall, such as `hollow/inside(plate/l1)`. */
const BEHIND = /^[a-z0-9-]+\/(?:inside|outside)\((.+)\)/;

function kindOf(
  name: string,
  before: string,
  document: EcadDocument,
  file: EcadFile | null,
): "face" | "edge" | "corner" {
  const said = /\b(face|edge|corner) "?$/.exec(before)?.[1];
  if (said === "face" || said === "edge" || said === "corner") return said;
  // Those in brackets say what is next to it, or where it comes from.
  let base = name;
  for (let less = ""; less !== base;) {
    less = base;
    base = base.replace(/[([][^()[\]]*[)\]]/g, "");
  }
  const faces = base.split(" & ").length;
  if (faces > 1) return faces > 2 ? "corner" : "edge";
  let own = offArrays(onOther(onOriginal(file, document, name).name)).name;
  // The other side of a wall is the same sort of thing as the side that it is named after.
  for (let behind = BEHIND.exec(own); behind; behind = BEHIND.exec(own)) own = behind[1] ?? "";
  // The edge that a point of the sketch made, or one of an imported part.
  return /^[a-z0-9-]+\/(?:p\d+(?![\w-])|edge at )/.test(own) ? "edge" : "face";
}

/** Messages that say how to write a name. The words of the panels are no use there. */
const HOW_TO_WRITE = /\b(?:such as|write) "/;

const GONE = /There is no (face|edge|corner) "([^"]+\/[^"]+)" at this point\./;

/** What the engine says about a tie to a line or point that was deleted. It lists the ids there are. */
const GONE_FROM = /Sketch "([^"]+)" has no point or shape "[^"]+"\.(?: There is: [^.]*\.)?/;

/** The same in the words of the panels, if every document has that sketch by the same name. */
function goneFrom(message: string, documents: EcadDocument[]) {
  const id = GONE_FROM.exec(message)?.[1];
  const names = documents.map(({ steps }) => steps.find((step) => step.id === id)?.name);
  const [name] = names;
  if (id === undefined || !name || names.some((each) => each !== name)) return message;
  return message.replace(GONE_FROM, () => `What this was tied to in ${name} isn't there any more.`);
}

/** What the panels call this, or nothing if it isn't all known in this document. */
function called(name: string, before: string, document: EcadDocument, file: EcadFile | null) {
  const steps = stepsIn(name).map((id) => document.steps.find((step) => step.id === id));
  // On a plane or a UCS, the name says which of its own planes or axes it is.
  if (!steps.length || steps.some((step) => !step || "place" in step)) return undefined;
  const [first] = steps;
  if (first?.kind === "sketch")
    return itemIn(name, document) ? { words: nameOf({ on: name }, document) } : undefined;
  const kind = kindOf(name, before, document, file);
  const part = (first && "part" in first && first.part) || "";
  const thing: Picked = { kind, part, name };
  return {
    words: kind === "edge" ? describeEdge(name, document) : describe(thing, document),
    thing: part ? thing : undefined,
  };
}

/** A name in a message, and all that is in front of it since the last one. */
interface Found {
  before: string;
  name: string;
  words: string;
  thing?: Picked;
  /** How many names in a row are called this. */
  count: number;
}

/**
 * What the engine says, with the words of the panels for each face and edge that is known in this
 * document. All else stays as it is. Different ones can have the same words, and then it says so.
 * With more documents, a name that means something else in each of them stays as well.
 */
export function inPanelWords(
  engineSaid: string,
  documents: EcadDocument[],
  file = useServer.getState().file,
): Said[] {
  const message = goneFrom(engineSaid, documents);
  if (!message.includes("/") || HOW_TO_WRITE.test(message)) return [{ text: message }];
  const calledIn = (name: string, before: string) => {
    const [first, ...others] = documents.flatMap((each) => called(name, before, each, file) ?? []);
    return others.every(({ words }) => words === first?.words) ? first : undefined;
  };
  // Others can have the same words, so what is gone is this one.
  const [, , gone] = GONE.exec(message) ?? [];
  const text =
    gone && calledIn(gone, "")
      ? message.replace(GONE, 'The $1 "$2" isn\'t there at this point.')
      : message;
  const lines = lineNames(file, documents);
  const found: Found[] = [];
  let last = 0;
  for (const { index } of text.matchAll(STEPS)) {
    if (index < last) continue;
    const end = endOfName(text, index, lines);
    if (end === undefined) continue;
    const name = text.slice(index, end);
    const before = text.slice(last, index);
    const it = calledIn(name, before);
    if (!it) continue;
    last = end;
    found.push({ before, name, count: 1, ...it });
  }

  // In a list, those with the same words are counted.
  const listed: Found[] = [];
  let row: Found[] = [];
  for (const each of found) {
    if (each.before !== ", " && each.before !== '", "') row = [];
    const same = row.find(({ words }) => words === each.words);
    if (same) {
      same.count++;
      same.thing = undefined;
      continue;
    }
    row.push(each);
    listed.push(each);
  }

  const said: Said[] = [];
  const known = new Map<string, string>();
  for (const { before, name, words, thing, count } of listed) {
    const isOther = (known.get(words) ?? name) !== name;
    if (!known.has(words)) known.set(words, name);
    const lead = count > 1 ? `${count} × ` : isOther ? "another " : "";
    // Outside the quotes, if there are any.
    const isQuoted = before.endsWith('"');
    said.push({ text: isQuoted ? `${before.slice(0, -1)}${lead}"` : before + lead });
    said.push({ text: words, ...(thing && { thing }) });
  }
  said.push({ text: text.slice(last) });
  return said.filter((each) => each.text);
}

/** The same thing as the view has it now, where it can go by another name, or have moved on. */
export function asShown(thing: Picked): Picked {
  const { kind } = thing;
  if (kind !== "face" && kind !== "edge" && kind !== "corner") return thing;
  for (const { solid } of shownParts()) {
    const { faces, edges, corners } = solid;
    const things = { face: faces, edge: edges, corner: corners }[kind];
    const [only, ...others] = things.filter((each) => fits(thing.name, each, faces));
    if (only && !others.length) return { ...thing, part: solid.id, name: only.name };
  }
  return thing;
}
