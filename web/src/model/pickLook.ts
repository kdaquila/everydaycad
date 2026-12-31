import { create, type StoreApi, type UseBoundStore } from "zustand";

import { before, circleIn, isHolding, judge, stopHolding } from "@/extrude/look";
import type { EcadDocument, EcadFile } from "@/format";
import { isSame } from "@/isSame";
import type { Problem, Thing } from "@/server/messages";
import type { Edge, Face, Solid, Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { baseDocument, baseFile, changeMade, lastSaved, madeNow, withMade } from "@/saving/made";
import { openFile, useFile } from "@/state/file";
import { withSynced } from "@/state/repeating";

import { makeAsker } from "./asking";
import { builtNow } from "./early";
import { fits } from "./fits";
import { isSameShape } from "./isSameShape";
import { usePreview } from "./preview";

/*
 * Lets the engine build a step that is in a panel, so that the view shows it before it is saved, and
 * says what is wrong with it. What was picked can be gone then, as an edge that is rounded is. So this
 * also keeps the solids from right before the step, and those are what a click picks from.
 */

/** What a panel has to say about its step. */
interface Draft {
  /** The step, if it is there already. */
  id?: string;
  /** The document it goes in. */
  documentId: string;
}

interface Look<Trouble> {
  /** What it is about. By now something else may have been chosen. */
  file: EcadFile;
  /** What is wrong with something that the panel shows. */
  troubles: Trouble[];
  /** What is wrong with the step otherwise. */
  problem?: string;
  /** Other steps that would no longer work, each with its name and why. */
  breaks: { name: string; message: string }[];
}

export interface LookState<Trouble> {
  /** The version that has to be built. Without a step, that is the one from before the step. */
  wanted?: { file: EcadFile; step?: string };
  look?: Look<Trouble>;
  /** What the engine said doesn't work so far. It still looks for the reason. */
  failing?: EcadFile;
  /** What there was before a step that is in the file already. */
  base?: { file: EcadFile; solids: Solids };
}

/** A problem of the step, by its place in the step, such as `open/item 1`. */
export interface Found {
  at: string[];
  message: string;
  /** The place of what it is about, if `at` is only what to change. */
  about?: string[];
  /** What to pick from instead, if something is lost. */
  choices: Thing[];
}

function foundIn(problems: Problem[], documentId: string, step: string): Found[] {
  const at = `documents/${documentId}/steps/${step}/`;
  const placeOf = (where: string) => where.slice(at.length).split("/");
  return problems.flatMap(({ where, message, about, choices }) =>
    where.startsWith(at)
      ? [
          {
            at: placeOf(where),
            message,
            ...(about && { about: placeOf(about) }),
            choices: choices ?? [],
          },
        ]
      : [],
  );
}

export function makePickLook<Panel extends Draft, Trouble extends { message: string }>({
  useDraft,
  fileWith,
  troubleOf,
  changesOthers,
  patience,
}: {
  useDraft: UseBoundStore<StoreApi<{ draft?: Panel }>>;
  /** What the file would be with the panel, and which step it is there. Nothing while it isn't ready. */
  fileWith: (
    draft: Panel,
    file: EcadFile,
    document: EcadDocument,
  ) => { file: EcadFile; step: string } | undefined;
  /** Where the panel says it, or nothing if it has no place for that. */
  troubleOf: (found: Found, draft: Panel) => Trouble | undefined;
  /** Whether it makes or changes other parts too. Then showing only its own part isn't enough. */
  changesOthers?: (draft: Panel) => boolean;
  /** How long a version may take before a newer one goes first, in milliseconds. */
  patience?: number;
}) {
  const useLook = create<LookState<Trouble>>(() => ({}));
  const { getState: get, setState: set } = useLook;

  /** The file as it was before the step, or nothing for a new one, as that is what is saved. */
  function fileBefore({ id, documentId }: Panel, file: EcadFile) {
    if (!id && !madeNow()) return undefined;
    const next = id ? before(file, documentId, id) : file;
    const known = get().base?.file ?? get().wanted?.file;
    return known && isSameShape(known, next) ? known : next;
  }

  /** Copies of whole parts that the engine asked for, in the version that this makes of another. */
  let synced: { from: EcadFile; to: EcadFile } | undefined;

  /** What the file has to be with the panel as it is now. */
  function wantSaved() {
    const { draft } = useDraft.getState();
    const [file, document] = [baseFile(), baseDocument()];
    if (!draft || !file || !document || document.id !== draft.documentId) return undefined;
    const made = fileWith(draft, file, document);
    const next = made ? withMade(made) : lastSaved(draft.id);
    if (next && synced && isSame(next.file, synced.from)) return { ...next, file: synced.to };
    return next;
  }

  function want(): LookState<Trouble>["wanted"] {
    const { draft } = useDraft.getState();
    const file = baseFile();
    if (!draft || !file || baseDocument()?.id !== draft.documentId) return undefined;
    const from = fileBefore(draft, file);
    // First what there is to pick from.
    if (from && from !== get().base?.file) return { file: from };
    return wantSaved() ?? (from && { file: from });
  }

  const { ask, forget } = makeAsker(
    () => get().wanted?.file,
    (file, solids) => {
      const { wanted } = get();
      const { draft } = useDraft.getState();
      if (!wanted || !draft) return;
      if (typeof solids === "string") {
        set({ look: { file, troubles: [], problem: solids, breaks: [] } });
        return;
      }
      if (!wanted.step) {
        if (file !== wanted.file) return;
        set({ base: { file, solids } });
        const next = want();
        if (next?.file === file) usePreview.setState({ preview: { file, solids } });
        else keepUp();
        return;
      }
      if (solids.synced?.length) {
        const news = solids.synced;
        const to = changeMade(file, (each) => withSynced(each, news));
        // An answer can be about something older.
        if (file === wanted.file && !isSame(to, file)) {
          synced = { from: file, to };
          set({ wanted: { ...wanted, file: to } });
          return;
        }
      }
      usePreview.setState({ preview: { file, solids, step: wanted.step } });
      // What is typed since then can have other rows.
      if (file !== wanted.file) return;
      const { problem, breaks } = judge(file, solids.problems, wanted.step);
      const found = circleIn(file) ? [] : foundIn(solids.problems, draft.documentId, wanted.step);
      const troubles = found.flatMap((each) => troubleOf(each, draft) ?? []);
      set({ look: { file, troubles, problem: troubles.length ? undefined : problem, breaks } });
    },
    () => {
      const { draft } = useDraft.getState();
      return draft && changesOthers?.(draft) ? undefined : get().wanted?.step;
    },
    patience,
    (failing) => set({ failing }),
  );

  /** What there is to pick from once a new step is saved is what there is now. */
  function keepBase() {
    const { draft } = useDraft.getState();
    const file = openFile();
    if (!draft || draft.id || madeNow() || !file || get().base?.file === file) return;
    const solids = builtNow(file);
    if (solids) set({ base: { file, solids } });
  }

  function keepUp() {
    keepBase();
    const { wanted, look, base } = get();
    const next = want();
    if (!next) {
      if (!wanted && !look && !base) return;
      forget();
      const isOpen = useDraft.getState().draft !== undefined;
      set({ wanted: undefined, look: undefined, ...(!isOpen && { base: undefined }) });
      if (!isHolding()) usePreview.setState({ preview: undefined });
      return;
    }
    stopHolding();
    if (wanted && next.step === wanted.step && isSameShape(next.file, wanted.file)) {
      ask();
      return;
    }
    set({ wanted: next });
    if (!next.step) {
      set({ look: undefined });
      // Nothing is picked any more, and this is known already.
      if (base?.file === next.file) {
        forget();
        usePreview.setState({ preview: base });
        return;
      }
    }
    ask();
  }

  useDraft.subscribe(keepUp);
  useFile.subscribe(keepUp);
  useServer.subscribe((now, was) => {
    if (now.connection !== was.connection) {
      forget(); // An answer that was on its way is lost.
      ask();
    }
    if (now.file !== was.file || now.solids !== was.solids) keepUp();
  });

  /** What is wrong with it as it is now, once the engine has looked. */
  function problemNow({ wanted, look }: LookState<Trouble> = get()) {
    if (!look || look.file !== wanted?.file) return undefined;
    return look.troubles[0]?.message ?? look.problem;
  }

  /** Whether it doesn't work so far as it is now, and the engine still looks for the reason. */
  const isFailing = ({ wanted, look, failing }: LookState<Trouble> = get()) =>
    failing !== undefined && failing === wanted?.file && look?.file !== failing;

  /** The solids to pick from. */
  function solidsBefore(): Solid[] {
    const { draft } = useDraft.getState();
    const isSaved = draft?.id ?? madeNow();
    const solids = isSaved ? get().base?.solids : useServer.getState().solids;
    const ids = new Set(baseDocument()?.parts.map(({ id }) => id));
    return solids?.parts.filter(({ id }) => ids.has(id)) ?? [];
  }

  const solidOf = (part: string | undefined) => solidsBefore().find(({ id }) => id === part);

  /** The edge that a name is for, unless it is gone or there are more of them by now. */
  function edgeCalled(name: string, part: string | undefined): Edge | undefined {
    const solid = solidOf(part);
    const [edge, ...others] = solid?.edges.filter((each) => fits(name, each, solid.faces)) ?? [];
    return others.length ? undefined : edge;
  }

  /** The face that a name is for, in the same way. */
  function faceCalled(name: string, part: string | undefined): Face | undefined {
    const solid = solidOf(part);
    const [face, ...others] = solid?.faces.filter((each) => fits(name, each, solid.faces)) ?? [];
    return others.length ? undefined : face;
  }

  /** Whether the engine has looked at this. */
  function isChecked(file: EcadFile) {
    const { wanted, look } = get();
    return look !== undefined && look.file === wanted?.file && isSameShape(wanted.file, file);
  }

  /** What `makeSaver` has to know of it. */
  const saving = {
    want: wantSaved,
    isChecked,
    problem: () => problemNow(),
    watch: useLook.subscribe,
  };

  return {
    useLook,
    want,
    saving,
    problemNow,
    isFailing,
    solidsBefore,
    solidOf,
    edgeCalled,
    faceCalled,
  };
}
