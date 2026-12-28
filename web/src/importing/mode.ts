import { isBlending, useBlend, whyNotBesideBlend } from "@/blend/state";
import { isDeleting, useDeleting, whyNotBesideDeleting } from "@/deleting/state";
import { useExport } from "@/export/state";
import { isExtruding, useExtrude, whyNotBesideExtrude } from "@/extrude/state";
import type { EcadDocument, Import } from "@/format";
import { isDrilling, useHole, whyNotBesideHole } from "@/hole/state";
import { cancelPickAgain, usePickAgain } from "@/model/pickAgain";
import { isNoting, useNotes } from "@/notes/state";
import { isPlacing, usePlane, whyNotBesidePlacing } from "@/plane/state";
import { isSectioning, useSection, whyNotBesideSection } from "@/section/state";
import { useServer } from "@/server/store";
import { stopPicking } from "@/sketch/mode";
import { isSketching, useSketch } from "@/sketch/state";
import { matchSolids } from "@/state/edits";
import { addImports, currentDocument, updateImports, useFile, whyNoDocument } from "@/state/file";
import { hasDraft, say, useWindow } from "@/state/window";

import { type Draft, type Found, isImporting, useImport } from "./state";

/*
 * Bringing in what another CAD program made. The server reads the file, keeps it in a folder called
 * `imports` beside ours, and says which solids are in it. Nothing changes here before OK.
 */

export const TAKES = ".step,.stp";

const { getState: get, setState: set } = useImport;
const patch = (more: Partial<Draft>) => {
  const { draft } = get();
  if (draft) set({ draft: { ...draft, ...more } });
};

export function whyNotImport() {
  if (whyNoDocument()) return whyNoDocument();
  if (useSketch.getState().open) return "Finish the sketch first.";
  if (isPlacing()) return whyNotBesidePlacing();
  if (isExtruding()) return whyNotBesideExtrude();
  if (isBlending()) return whyNotBesideBlend();
  if (isDrilling()) return whyNotBesideHole();
  if (isNoting()) return "Finish the note first.";
  if (isDeleting()) return whyNotBesideDeleting();
  if (isSectioning()) return whyNotBesideSection();
  if (hasDraft()) return "Finish the new variable first.";
  if (usePickAgain.getState().chosen) return "Finish picking the face first.";
  return undefined;
}

export const importsIn = (document: EcadDocument | undefined): Import[] =>
  document?.steps.filter((step) => step.kind === "import") ?? [];

/** `motor` for `motor-3f9a1c2b.step`. It stays when a newer version comes in. */
export const cameAs = (file: string) => file.replace(/-[0-9a-f]{8}\.[a-z]+$/, "");

/** What parts are called when the file has no name for them. */
export const stem = (called: string) =>
  called
    .replace(/(?!^)\.[^.]*$/, "")
    .split(/\s+/)
    .filter(Boolean)
    .join(" ") || "Import";

// Asking the server

async function ask(address: string, sent?: File): Promise<Found | string> {
  try {
    const reply = await fetch(address, sent && { method: "POST", body: sent });
    if (!reply.ok) return (await reply.text()) || "The server couldn't read that file.";
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The server says this.
    return (await reply.json()) as Found;
  } catch {
    return "The file didn't get to the server. Try it again.";
  }
}

const askAbout = (name: string) => ask(`/imports/${encodeURIComponent(name)}`);

/** Counts what was asked, so that only the last answer counts. */
let asked = 0;

async function read(called: string, asking: Promise<Found | string>) {
  asked += 1;
  const mine = asked;
  patch({ called, isReading: true, problem: undefined, found: undefined, picks: {} });
  const found = await asking;
  if (mine !== asked || !get().draft) return;
  patch({ isReading: false, ...(typeof found === "string" ? { problem: found } : { found }) });
  if (typeof found !== "string" && called && !get().draft?.step) guessReplaced(found);
}

/** A file with the same name as one in use is most likely a newer version of that. */
function guessReplaced(found: Found) {
  const same = importsIn(currentDocument()).find(({ file }) => cameAs(file) === cameAs(found.name));
  chooseReplaced(same?.file);
}

/** Reads a file from this computer, and opens the panel if it isn't yet. */
export async function putImport(file: File) {
  if (!get().draft) {
    const problem = whyNotImport();
    if (problem) {
      say(problem);
      return;
    }
    open({});
  }
  await read(file.name, ask(`/imports?name=${encodeURIComponent(file.name)}`, file));
}

/** Lets someone pick a file. Browsers only allow that right after a click or key. */
export function pickImport() {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = TAKES;
  input.addEventListener("change", () => {
    const [file] = input.files ?? [];
    if (file) void putImport(file);
  });
  input.click();
}

// The panel

function open(draft: Partial<Draft>) {
  cancelPickAgain();
  stopPicking();
  useWindow.setState({ draft: undefined });
  set({ draft: { called: "", isReading: false, picks: {}, ...draft } });
}

/** Shows what is in the file that a part came from, to pick another solid or a newer version. */
export function editImport(id: string) {
  const problem = whyNotImport();
  const step = importsIn(currentDocument()).find((each) => each.id === id);
  if (problem || !step) {
    if (problem) say(problem);
    return;
  }
  open({ step: id });
  chooseReplaced(step.file);
  void read("", askAbout(step.file));
}

/** Says which file in use this is a newer version of, or that it is something new. */
export function chooseReplaced(replaces: string | undefined) {
  patch({ replaces, known: undefined, picks: {} });
  if (!replaces) return;
  void askAbout(replaces).then((before) => {
    if (typeof before === "string" || get().draft?.replaces !== replaces) return;
    patch({ known: before.solids.map(({ solid }) => solid) });
  });
}

export const pickSolid = (step: string, solid: string) => {
  const { [step]: _, ...others } = get().draft?.picks ?? {};
  patch({ picks: solid ? { ...others, [step]: solid } : others });
};

/** What comes of the parts from the file that this replaces. */
export function planFor(document: EcadDocument | undefined, draft: Draft) {
  const { found, replaces, known, picks } = draft;
  const steps = importsIn(document).filter(({ file }) => file === replaces);
  if (!found || !replaces) return { steps, lost: [], added: found?.solids ?? [] };
  return { steps, ...matchSolids(steps, { solids: found.solids, known, picks }) };
}

export function whyNotReady(draft: Draft) {
  if (draft.isReading) return "The file is being read. This can take a moment.";
  if (!draft.found) return "Pick a STEP file.";
  return undefined;
}

/** Whether OK would change something. */
export const isTouched = ({ called, found, picks }: Draft) =>
  Boolean((called && found) || Object.keys(picks).length);

export const cancelImport = () => {
  if (isImporting()) set({ draft: undefined });
};

const count = (number: number, one: string) => `${number} ${one}${number === 1 ? "" : "s"}`;

export function finishImport() {
  const { draft } = get();
  const home = currentDocument();
  if (!draft || !home) return;
  const { called, found, replaces, known, picks } = draft;
  const problem = whyNotReady(draft);
  if (problem || !found) {
    say(problem ?? "");
    return;
  }
  const { steps, lost, added } = planFor(home, draft);
  set({ draft: undefined });
  if (!replaces) {
    addImports({ file: found.name, called: stem(called), solids: found.solids });
    say(`Imported ${count(added.length, "part")} from ${called}.`);
    return;
  }
  if (!called && !isTouched(draft)) return;
  updateImports({
    from: replaces,
    file: found.name,
    called: stem(called || cameAs(found.name)),
    solids: found.solids,
    known,
    picks,
  });
  const kept = steps.length - lost.filter(({ id }) => !picks[id]).length;
  const more = [
    ...(added.length ? [`${count(added.length, "part")} new`] : []),
    ...(kept < steps.length ? [`${steps.length - kept} not in it any more`] : []),
  ];
  say([`Updated ${count(kept, "part")}`, ...more].join(", ") + ".");
}

// Keeping up

useServer.subscribe((now, before) => {
  if (now.name !== before.name && now.file !== before.file) cancelImport();
});
useFile.subscribe((now, before) => {
  if (now.currentId !== before.currentId) cancelImport();
});

// One tool at a time.
useWindow.subscribe(({ draft }) => {
  if (draft) cancelImport();
});
useSketch.subscribe(() => {
  if (isSketching()) cancelImport();
});
usePlane.subscribe(() => {
  if (isPlacing()) cancelImport();
});
useNotes.subscribe(() => {
  if (isNoting()) cancelImport();
});
useExtrude.subscribe(() => {
  if (isExtruding()) cancelImport();
});
useBlend.subscribe(() => {
  if (isBlending()) cancelImport();
});
useHole.subscribe(() => {
  if (isDrilling()) cancelImport();
});
useDeleting.subscribe(() => {
  if (isDeleting()) cancelImport();
});
useSection.subscribe(() => {
  if (isSectioning()) cancelImport();
});
useExport.subscribe(({ draft }) => {
  if (draft) cancelImport();
});
usePickAgain.subscribe(({ where }) => {
  if (where) cancelImport();
});
