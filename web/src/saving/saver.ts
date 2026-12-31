import type { StoreApi, UseBoundStore } from "zustand";

import { holdPreview } from "@/extrude/look";
import type { EcadFile } from "@/format";
import { isSame } from "@/isSame";
import { notePanel } from "@/model/before";
import { select } from "@/model/selection";
import { useServer } from "@/server/store";
import * as files from "@/state/file";
import { say } from "@/state/window";

import { followMadeIds, isTampered, type Made, madeNow, noteMade, setMade } from "./made";
import { addPanel } from "./panels";
import { forgetTyping, isHeld, typingLeft, whenFinished } from "./typing";

/*
 * Saves what is in the panel of a tool as it changes. There is no OK, so undo is what takes something
 * back. The rules:
 *
 * - The engine looks at it first. Something that can't work isn't saved, and the panel says why.
 * - What is typed waits for a short pause, and what is dragged until the mouse lets go.
 * - Leaving in any way saves the rest at once.
 * - Each time is one step to undo. After that, the panel shows what it had then. If that takes back
 *   the making of the step itself, there is nothing left to change, so the panel closes.
 */

interface Draft {
  /** The step, joint or group, if it was there already when the panel opened. */
  id?: string;
  /** Whether something was changed here that isn't saved yet. */
  isTouched: boolean;
}

interface Wanted {
  file: EcadFile;
  /** The id of what is made or changed. Without it, there is nothing to save yet. */
  step?: string;
}

interface Tool<Panel extends Draft> {
  /** What Esc does, if the panel doesn't close at once. */
  escape?: () => void;
  useDraft: UseBoundStore<StoreApi<{ draft?: Panel }>>;
  /**
   * Whether it has all it needs as soon as it opens. Then it waits for a choice, or for Enter, as
   * opening a panel shouldn't make anything.
   */
  waitsForChoice?: boolean;
  /** What the file has to be, from `withMade`. */
  want: () => Wanted | undefined;
  /** Whether the engine has looked at this version, and what it found wrong. */
  isChecked: (file: EcadFile) => boolean;
  problem: () => string | undefined;
  /** Why there is nothing to save yet, like a field without a number. */
  whyNotReady: (draft: Panel) => string | undefined;
  /** Calls this when the engine has looked, or when something changes that isn't in the draft. */
  watch: (check: () => void) => void;
  /** Remembers what the panel has outside of its draft, and gives back what brings that back. */
  remember?: () => () => void;
  /** Closes the panel, and does nothing else. */
  clear: () => void;
  /** Whether what was chosen can only be saved once the engine has said something about it. Then the
   * panel stays open until that is there. */
  isWaiting?: () => boolean;
  /** Called once a change is in the file. */
  saved?: () => void;
  /** Goes on with what was made as something that is there already, as someone else changed it too.
   * Without this, the panel closes. */
  settle?: (id: string) => void;
  /** Selects what was made or changed, when the panel closes. */
  pick?: (id: string) => void;
}

/** Whether something with this id is in the document that is shown. */
function isInDocument(id: string) {
  const { steps = [], joints = [], rigid_groups: groups = [] } = files.currentDocument() ?? {};
  return [...steps, ...joints, ...groups].some((each) => each.id === id);
}

const pickStep = (id: string) => {
  const step = files.currentDocument()?.steps.find((each) => each.id === id);
  const part = step && "part" in step ? step.part : undefined;
  if (step) select({ kind: "step", part: part ?? "", name: id });
};

/** Has to be made before the tool itself starts to follow the file, as undo is for this. */
export function makeSaver<Panel extends Draft>(tool: Tool<Panel>) {
  const { useDraft, want, isChecked, problem, clear, remember, pick = pickStep } = tool;

  /** What the panel had when the file was like this. */
  let shown = new WeakMap<EcadFile, { draft: Panel; bringBack?: () => void; made?: Made }>();
  /** Whether it didn't work when the panel opened. Then a part of the repair is worth saving too. */
  let wasBroken = false;
  let isSaving = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const draftNow = () => useDraft.getState().draft;

  const isUntouched = (draft: Panel) => Boolean(tool.waitsForChoice && !draft.id && !madeNow());

  /** What isn't saved yet. */
  function unsaved() {
    const draft = draftNow();
    if (!draft || ((draft.id || isUntouched(draft)) && !draft.isTouched)) return undefined;
    const next = want();
    if (!next?.step || isSame(next.file, files.openFile())) return undefined;
    return { file: next.file, step: next.step };
  }

  function note() {
    const [file, draft] = [files.openFile(), draftNow()];
    // Undoing the making of something closes the panel, so there is nothing to go back to.
    if (file && draft && (draft.id || madeNow()))
      shown.set(file, { draft, bringBack: remember?.(), made: madeNow() });
  }

  function save(next: { file: EcadFile; step: string }) {
    const before = madeNow();
    const file = holdPreview(next.file, next.step);
    isSaving = true;
    if (!draftNow()?.id) noteMade(next.file, file, next.step);
    files.saveExtrude(() => file);
    isSaving = false;
    if (files.openFile() !== file) {
      setMade(before); // It was refused.
      return;
    }
    const draft = draftNow();
    if (draft?.isTouched) useDraft.setState({ draft: { ...draft, isTouched: false } });
    tool.saved?.();
    note();
  }

  /** Whether it can't be saved like this. */
  const isWrong = (file: EcadFile) => isChecked(file) && !wasBroken && problem() !== undefined;

  /** What goes on once the engine has answered, such as closing the panel. */
  let afterwards: (() => void) | undefined;
  /** Whether that is going on now. Then it says what went wrong, as nobody could see it before. */
  let hasWaited = false;

  function waitsFor(then: () => void) {
    if (!draftNow() || !tool.isWaiting?.()) return false;
    afterwards = then;
    return true;
  }

  function goOn() {
    if (!afterwards || tool.isWaiting?.()) return;
    const then = afterwards;
    afterwards = undefined;
    hasWaited = true;
    then();
    hasWaited = false;
  }

  function check() {
    clearTimeout(timer);
    goOn();
    if (isSaving || isHeld() || !draftNow()) return;
    const next = unsaved();
    if (!next) return;
    const left = typingLeft();
    if (left) timer = setTimeout(check, left);
    else if (isChecked(next.file) && !isWrong(next.file)) save(next);
  }

  /** Saves the rest without waiting for anything. Gives back why that can't be, if it can't. */
  function flush() {
    clearTimeout(timer);
    if (isSaving) return undefined;
    const next = unsaved();
    if (!next) return undefined;
    if (isWrong(next.file)) return problem();
    save(next);
    return undefined;
  }

  function forget() {
    clearTimeout(timer);
    afterwards = undefined;
    forgetTyping();
    setMade(undefined);
    shown = new WeakMap();
    notePanel();
  }

  function close(isGivingWay = false) {
    const draft = draftNow();
    if (!draft || (!isGivingWay && waitsFor(() => close()))) return;
    const isThere = draft.id !== undefined || madeNow() !== undefined;
    const lost =
      flush() ?? ((isThere || hasWaited) && draft.isTouched ? tool.whyNotReady(draft) : undefined);
    const id = draft.id ?? madeNow()?.id;
    const file = files.openFile();
    if (file) holdPreview(file);
    clear();
    if (lost) say(`The last change wasn't kept. ${lost}`);
    if (!isGivingWay && id) pick(id);
  }

  /** Enter also closes it, but first says what is missing or wrong, so that it can be put right. */
  function enter() {
    const draft = draftNow();
    if (!draft) return;
    if (isUntouched(draft)) useDraft.setState({ draft: { ...draft, isTouched: true } });
    const next = unsaved();
    const isOpen = draft.isTouched || !(draft.id ?? madeNow());
    const reason =
      (next && isWrong(next.file) ? problem() : undefined) ??
      (isOpen ? tool.whyNotReady(draft) : undefined);
    if (reason) say(reason);
    else close();
  }

  useDraft.subscribe(({ draft }, { draft: before }) => {
    if (draft === before) return;
    if (!draft) {
      forget();
      return;
    }
    if (!before) {
      forget();
      const problems = useServer.getState().solids?.problems ?? [];
      notePanel(problems);
      const at = draft.id && `/${draft.id}/`;
      wasBroken = Boolean(at && problems.some(({ where }) => `${where}/`.includes(at)));
      note();
    }
    check();
  });
  tool.watch(check);
  whenFinished(check);
  files.finishFirst(() => void flush());

  /** What was chosen or typed and isn't in the file is what an undo takes back first. */
  files.takeBackFirst(() => {
    const [draft, file] = [draftNow(), files.openFile()];
    if (!draft?.isTouched || !file || !shown.has(file)) return false;
    const next = unsaved();
    const isKept = !tool.whyNotReady(draft) && !(next && isWrong(next.file)) && !tool.isWaiting?.();
    if (isKept) return false;
    afterwards = undefined;
    goBack(file, null);
    // The file stays the same, but someone else can have changed it since. So the tool looks again.
    files.useFile.setState({});
    return true;
  });

  /** After an undo or a redo, the panel has what it had then. */
  function goBack(file: EcadFile, before: EcadFile | null) {
    const then = shown.get(file);
    if (then) {
      setMade(then.made);
      then.bringBack?.();
      useDraft.setState({ draft: { ...then.draft, isTouched: false } });
    } else if (madeNow()) {
      clear();
    } else if (draftNow()?.id) {
      // It was opened later than that. What is in the file goes over what it had at the last save.
      const last = before && shown.get(before);
      const draft = last ? last.draft : draftNow();
      last?.bringBack?.();
      if (draft) useDraft.setState({ draft: { ...draft, isTouched: false } });
    }
  }

  useServer.subscribe((now, was) => {
    if (now.file === was.file || !now.file || isSaving || !draftNow()) return;
    if (now.name !== was.name) return; // The tool closes by itself.
    if (now.newIds && now.newIds !== was.newIds) {
      followMadeIds(now.newIds, now.file);
      return;
    }
    if (files.isGoingBack()) {
      goBack(now.file, was.file);
      return;
    }
    const [made, last] = [madeNow(), was.file && shown.get(was.file)];
    if (!made || !isTampered(now.file, made)) {
      // Going back to this version brings back the panel as it was saved the last time.
      if (last) shown.set(now.file, { ...last, made });
      return;
    }
    const { id } = made;
    setMade(undefined);
    const isThere = isInDocument(id);
    if (isThere && tool.settle) tool.settle(id);
    else clear();
  });

  addPanel({
    isOpen: () => draftNow() !== undefined,
    close,
    waitsFor,
    isWaiting: tool.isWaiting,
    enter,
    escape: tool.escape,
  });
  return { close, flush };
}
