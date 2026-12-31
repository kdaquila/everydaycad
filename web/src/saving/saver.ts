import { create, type StoreApi, type UseBoundStore } from "zustand";

import { holdPreview } from "@/extrude/look";
import type { EcadFile } from "@/format";
import { isSame } from "@/isSame";
import { notePanel } from "@/model/before";
import { select } from "@/model/selection";
import { useServer } from "@/server/store";
import * as files from "@/state/file";
import { say } from "@/state/window";

import { addPanel } from "./panels";
import { forgetTyping, isHeld, typingLeft, whenFinished } from "./typing";

/*
 * What every panel has in common that makes or changes something.
 *
 * Something new is only shown until OK or Enter, which put it in the file as one step to undo and close
 * the panel. Closing it in any other way gives it up, also when another tool takes over.
 *
 * Something that is there already has no OK. Each change is saved as it is made:
 *
 * - The engine looks at it first. Something that can't work isn't saved, and the panel says why.
 * - What is typed waits for a short pause, and what is dragged until the mouse lets go.
 * - Leaving in any way saves the rest at once.
 * - Each time is one step to undo. After that, the panel shows what it had then.
 */

interface Draft {
  /** The step, joint or group that is changed. Something new has none. */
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
  /** What the file has to be. */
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
  /** Selects what was made or changed, when the panel closes. */
  pick?: (id: string, wasNew: boolean) => void;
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
  let shown = new WeakMap<EcadFile, { draft: Panel; bringBack?: () => void }>();
  /** Whether it didn't work when the panel opened. Then a part of the repair is worth saving too. */
  let wasBroken = false;
  let isSaving = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const draftNow = () => useDraft.getState().draft;

  const isNew = (draft = draftNow()) => draft !== undefined && !draft.id;

  /** Why OK can't make something new, if it can't. */
  const useRefusal = create<{ whyNot?: string }>(() => ({}));
  function whyNotMade(draft: Panel) {
    const reason = tool.whyNotReady(draft);
    const next = reason ? undefined : want();
    return reason ?? (next && isWrong(next.file) ? problem() : undefined);
  }
  function noteRefusal() {
    const draft = draftNow();
    const whyNot = draft && isNew(draft) ? whyNotMade(draft) : undefined;
    if (whyNot !== useRefusal.getState().whyNot) useRefusal.setState({ whyNot });
  }

  /** What was changed about something that is there, and isn't saved yet. */
  function unsaved() {
    if (!draftNow()?.id || !draftNow()?.isTouched) return undefined;
    const next = want();
    if (!next?.step || isSame(next.file, files.openFile())) return undefined;
    return { file: next.file, step: next.step };
  }

  function note() {
    const [file, draft] = [files.openFile(), draftNow()];
    if (file && draft?.id) shown.set(file, { draft, bringBack: remember?.() });
  }

  function save(next: { file: EcadFile; step: string }) {
    const file = holdPreview(next.file, next.step);
    isSaving = true;
    files.saveExtrude(() => file);
    isSaving = false;
    if (files.openFile() !== file) return; // It was refused.
    const draft = draftNow();
    if (draft?.isTouched) useDraft.setState({ draft: { ...draft, isTouched: false } });
    tool.saved?.();
    note();
  }

  /** Whether it can't be saved like this. */
  const isWrong = (file: EcadFile) => isChecked(file) && !wasBroken && problem() !== undefined;

  /** What goes on once the engine has answered, such as closing the panel. */
  let afterwards: (() => void) | undefined;

  function waitsFor(then: () => void) {
    // Something new is given up, so there is nothing to wait for.
    if (isNew() || !draftNow() || !tool.isWaiting?.()) return false;
    afterwards = then;
    return true;
  }

  function goOn() {
    if (!afterwards || tool.isWaiting?.()) return;
    const then = afterwards;
    afterwards = undefined;
    then();
  }

  function check() {
    clearTimeout(timer);
    noteRefusal();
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
    shown = new WeakMap();
    notePanel();
  }

  /** The view keeps showing the file as it is, without what was tried. */
  function closePanel() {
    const file = files.openFile();
    if (file) holdPreview(file);
    clear();
  }

  function close(isGivingWay = false) {
    const draft = draftNow();
    if (!draft) return;
    if (isNew(draft)) {
      clear();
      return;
    }
    if (!isGivingWay && waitsFor(() => close())) return;
    const lost = flush() ?? (draft.isTouched ? tool.whyNotReady(draft) : undefined);
    closePanel();
    if (lost) say(`The last change wasn't kept. ${lost}`);
    if (!isGivingWay && draft.id) pick(draft.id, false);
  }

  /** Puts something new in the file, or says why that can't be. */
  function finish() {
    const draft = draftNow();
    if (!draft || !isNew(draft)) return;
    const reason = whyNotMade(draft);
    if (reason) {
      say(reason);
      return;
    }
    // What it starts with is as good as chosen now.
    if (!draft.isTouched) useDraft.setState({ draft: { ...draft, isTouched: true } });
    if (tool.isWaiting?.()) {
      afterwards = finish;
      return;
    }
    const next = want();
    if (!next?.step) return;
    const file = holdPreview(next.file);
    clear(); // First, or it would follow its own change.
    files.saveExtrude(() => file);
    if (files.openFile() === file) pick(next.step, true);
  }

  /** Enter does what OK does. Without one it closes the panel, but first says what is wrong. */
  function enter() {
    const draft = draftNow();
    if (!draft) return;
    if (isNew(draft)) {
      finish();
      return;
    }
    const next = unsaved();
    const reason =
      (next && isWrong(next.file) ? problem() : undefined) ??
      (draft.isTouched ? tool.whyNotReady(draft) : undefined);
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
    return true;
  });

  /** After an undo or a redo, the panel has what it had then. */
  function goBack(file: EcadFile, before: EcadFile | null) {
    const then = shown.get(file);
    if (then) {
      then.bringBack?.();
      useDraft.setState({ draft: { ...then.draft, isTouched: false } });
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
    if (now.newIds && now.newIds !== was.newIds) return;
    if (files.isGoingBack()) {
      goBack(now.file, was.file);
      return;
    }
    // Going back to this version brings back the panel as it was saved the last time.
    const last = was.file && shown.get(was.file);
    if (last) shown.set(now.file, last);
  });
  // Whether it can be made can change with the file, and with what the engine says about that.
  useServer.subscribe(noteRefusal);

  addPanel({
    isOpen: () => draftNow() !== undefined,
    close,
    waitsFor,
    isUnsaved: () => Boolean(isNew() ? draftNow()?.isTouched : tool.isWaiting?.()),
    enter,
    escape: tool.escape,
  });
  /** What the panel's OK does with something new. What is there already has no OK. */
  function useOk() {
    const isShown = useDraft(({ draft }) => isNew(draft));
    const { whyNot } = useRefusal();
    return isShown ? { run: finish, whyNot } : undefined;
  }
  return { close, finish, useOk };
}
