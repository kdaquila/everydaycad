import { create } from "zustand";
import { createStore, type StateCreator } from "zustand/vanilla";

import { version as pageRelease } from "../../../package.json";
import type { EcadFile } from "../format";
import { isSame } from "../isSame";
import { changeIds, makeRoom } from "../state/edits";
import { DRAFT, isDraft } from "./drafts";
import type {
  Author,
  Changed,
  Clash,
  Conflict,
  CopySaved,
  DraftSaved,
  Engine,
  Export,
  Exported,
  Failed,
  Measured,
  NewId,
  News,
  Open,
  Opened,
  PageMessage,
  Pictures,
  Failing,
  Previewed,
  Problem,
  Save,
  SaveCopy,
  SaveDraft,
  Saved,
  ServerMessage,
  StopExport,
  Thing,
  Versions,
  Working,
  StepAt,
} from "./messages";
import { readHead, readShapes, type Solids } from "./shapes";

/** Something the user should hear about. */
export type Notice =
  | OutsideNews
  /** The file couldn't be combined with yours, so your version is now in its own file, and open. */
  | { kind: "kept-copy"; original: string; copy: string }
  /** The file on disk can't be opened any more. The page still has the last good version. */
  | { kind: "broken"; problems: Problem[] }
  /** The file was deleted, or moved out of the folder. The next change makes it again. */
  | { kind: "removed" }
  /** The folder of the open file can't be found or read now, such as on a drive that is gone. */
  | { kind: "no-folder"; problem: string }
  /** The file is saved, but something about that needs attention. */
  | { kind: "warning"; text: string }
  /** Opening or saving the file with this name didn't work. */
  | {
      kind: "failed";
      doing: "open" | "save";
      name: string;
      problems: Problem[];
      /** Whether the page keeps trying by itself. */
      isRetried?: true;
    };

/** Someone else changed the open file, and the page shows that now. */
export interface OutsideNews {
  kind: "news";
  by: Author[];
  /** What they say they did. */
  note: string;
  /** In plain sentences. Empty when there was nothing to compare with. */
  changes: string[];
  /** The file without and with these changes, to undo them later. */
  before: EcadFile;
  after: EcadFile;
  /** How many changes came before this one, that the user hasn't dismissed. */
  earlier: number;
  /** The version that has these changes and the page's own, to look at. */
  combined?: string;
  warning?: string;
}

/** You and someone else changed the same thing. The file has their side of it. */
export interface OpenClash extends Clash {
  /** What the file held after that. */
  base: EcadFile;
  /** Whether undoing the change that it came with brings your side back. */
  isUndoable: boolean;
  combined?: string;
}

/** What the engine answers about a sketch, or about parts with joints, by the kind of question. */
const REPLIES = {
  look: "looked",
  reshape: "reshaped",
  grab: "grabbed",
  pull: "pulled",
  shift: "shifted",
  hold_turn: "turn_held",
  turn: "turned",
  rattle: "rattled",
  sway: "swayed",
  work_out: "worked_out",
  trim: "trimmed",
  join: "joined",
  separate: "separated",
  look_joints: "joints_looked",
  meet_joint: "joint_met",
  drive_joint: "joint_driven",
  hold_part: "part_held",
  pull_part: "part_pulled",
} as const;
type Reply<Kind extends keyof typeof REPLIES> = Extract<Answer, { kind: (typeof REPLIES)[Kind] }>;
type AskEngine = <Kind extends keyof typeof REPLIES>(
  kind: Kind,
  question: Omit<Extract<Question, { kind: Kind }>, "id" | "kind">,
) => Promise<Reply<Kind> | string>;

export interface ServerState {
  connection: "connecting" | "connected" | "lost";
  engine: Engine["status"];
  /** Why the engine didn't start. */
  engineProblem?: string;
  /**
   * Whether the server is from another EverydayCAD than this page, which was open before an update.
   * Then the page only saves what it still has, and takes in nothing that it may not know.
   */
  isOutdated: boolean;
  /** The files in the folder, once the server has said. */
  files: string[] | null;
  /** Stands for the folder that they are in. It stays the same for as long as the page lives. */
  folder: string | null;
  /** What the folder is called, and where it is. */
  folderName: string | null;
  folderPath: string | null;
  /** The open file's name. A draft has one too, that only `drafts.ts` knows about. */
  name: string | null;
  file: EcadFile | null;
  /** What doesn't make sense in the file, as of the last time it was opened or saved. */
  problems: Problem[];
  /** The solids of the open file, once built. They trail behind `file` while it changes. */
  solids: Solids | null;
  /** Whether newer solids are still to come. */
  isBuilding: boolean;
  /** Whether what the page has is on disk, or for a draft in the server's memory. */
  saved: boolean;
  /** Whether something is in the way of saving, such as a deleted file or a full disk. */
  stuck: boolean;
  /** Which contents of the open file are on disk, as far as the page knows. */
  revision: string | null;
  /** The file that opens next, once the current one is saved. */
  opening: string | null;
  /** Whether that one is in another folder. It can have the same name as the open one. */
  isLeaving: boolean;
  notice: Notice | null;
  /** What the server last said about scripts that work on a file, by the file's name. */
  working: Record<string, Working>;
  /** What still has to be settled, oldest first. */
  clashes: OpenClash[];
  /**
   * The last time that things in the page's version got other ids, as someone else had added
   * something with the same one. `file` has the new ids from that moment on.
   */
  newIds: NewId[] | null;
  /**
   * Asked when another file is ready to be shown. If it is held, the page stays with the open one,
   * and whoever holds it opens it again later.
   */
  isHeld: (name: string) => boolean;

  /** Connect, and keep reconnecting. Call once. Returns a way to stop. */
  connect: () => () => void;
  /** Open a file, after saving the current one, or throwing away its unsaved changes. */
  open: (name: string, options?: { discard: boolean }) => void;
  /**
   * Do this once the open file is saved, as it leaves the page. `name` is the file that opens then,
   * in another folder.
   */
  leave: (name: string, go: () => void) => void;
  /**
   * Give the open file another name. It stays open, with its history, and so it does for everyone
   * else who has it open. Gives back why that didn't work, if it didn't.
   */
  rename: (to: string) => Promise<string | undefined>;
  /**
   * Make a file of the open draft, in the folder with this path. The page goes on in it, with all
   * there is to undo. Gives back why that didn't work, if it didn't.
   */
  saveDraft: (path: string, to: string) => Promise<string | undefined>;
  /**
   * Make another file of what the page has open, in the folder with this path. The page goes on in
   * that one, as with a draft, and the open file stays as it is, also in other tabs. `also` names
   * pictures and imported files that only undoing needs. Gives back why it didn't work, if it didn't.
   */
  saveCopy: (path: string, to: string, also?: string[]) => Promise<string | undefined>;
  /**
   * Replace the open file's contents and save it. Call this when an action is finished, never
   * during a drag: each save is a version in the history. The note is for that.
   */
  change: (file: EcadFile, note?: string) => void;
  /**
   * Change only what is different between two versions, and leave the rest of the open file as it
   * is by then. This is how one older change is undone, and how a clash is settled. `others` are
   * who it could clash with, for when the page has shown their changes already.
   */
  apply: (difference: {
    before: EcadFile;
    after: EcadFile;
    note: string;
    others?: Author[];
  }) => void;
  dismissNotice: () => void;
  dismissClash: (clash: OpenClash) => void;
  /**
   * Measure between two things in `solids`. Null if that didn't work, or if the file has changed
   * since, as new solids are then on their way. `before` is for a document that shows up to a step.
   */
  measure: (items: [Thing, Thing], before?: StepAt) => Promise<Measured | null>;
  /** The newest versions of the open file. Null if that didn't work, as with the next ones. */
  listVersions: (count: number) => Promise<Versions | null>;
  /** A text says why it can't be read. */
  readVersion: (version: string) => Promise<{ file: EcadFile; leftOut?: string } | string | null>;
  /** Without a name, it loses the one it has. Gives back whether that worked. */
  nameVersion: (version: string, called: string) => Promise<boolean>;
  /** Pictures of both sides of a combined version, and of the two together. */
  showSides: (version: string) => Promise<Pictures | null>;
  /**
   * Build a version of the open file without saving it. Gives its solids, or why there are none in
   * plain words. Null if a newer one took over, or if there is no connection. Ask again for those.
   * `first` is a step that someone waits for. The answer can end there, if the rest takes long.
   * `onFailing` is called if that step doesn't work so far, as finding out why can take seconds.
   */
  showPreview: (
    file: EcadFile,
    first?: string,
    onFailing?: () => void,
  ) => Promise<Solids | string | null>;
  /**
   * The part of a step as it is right after that, of what is in `solids`. Gives why not in plain words, or
   * null if the file has changed since or there is no connection.
   */
  showAfter: (at: StepAt) => Promise<Solids | string | null>;
  /**
   * These parts as they are right before a step, in a document of `solids` that ends there. One that
   * isn't there yet is left out. Otherwise the same as `showAfter`.
   */
  showBefore: (at: StepAt, parts: string[]) => Promise<Solids | string | null>;
  /** Make a file for other programs from the open one, as the page has it: of parts, or of one outline. */
  exportParts: (what: Omit<Export, "id" | "kind" | "file">) => Promise<ExportedFile | Refusal>;
  /** Say that nobody waits for that file any more. */
  stopExport: () => void;
  /**
   * Ask the engine about a sketch, or about sizes, as they are on the page. Nothing about that is saved. If it can't
   * be answered, this gives the reason in plain words instead.
   */
  askSketch: AskEngine;
  /** The same about parts with joints: what is loose, and where they go in a drag. */
  askJoints: AskEngine;
}

/** A file for other programs. */
export interface ExportedFile {
  data: Uint8Array<ArrayBuffer>;
  /** How many there are, for STL, 3MF and glTF. */
  triangles?: number;
  /** How wide and high an SVG or DXF comes out, in mm. */
  size?: [number, number];
}
/** Why there is no such file. */
export interface Refusal {
  about: string;
  problems: Problem[];
}

/** The reply to a preview, with its solids if there are any. */
type Drawn = Previewed & { solids?: Solids };
/** The reply to an export, with the file itself. */
type Made = Exported & { data: ExportedFile["data"] };
type Answer =
  | Exclude<Extract<ServerMessage, { reply_to: number }>, Previewed | Exported | Failing>
  | Drawn
  | Made;
/** Only one of these is under way at a time. */
type Request = Open | Save | SaveDraft | SaveCopy;
type Question = Exclude<PageMessage, Request | StopExport>;
/** Without the id, for each kind by itself. */
type WithoutId<Message> = Message extends unknown ? Omit<Message, "id"> : never;

function withoutCombined<Told extends { combined?: string }>(news: Told) {
  const { combined: _, ...rest } = news;
  return rest;
}

const refuse = (about: string, problems: Problem[] = []): Refusal => ({ about, problems });

const RECONNECT_AFTER = 1000; // milliseconds
const SAVE_AGAIN_AFTER = 3000;
const BIGGEST_MESSAGE = 64 * 1024 * 1024; // bytes, the same as in server.py

/**
 * One open or save is under way at a time. Changes made meanwhile are saved together
 * afterwards, so quick changes never race each other. Questions, such as for a measurement, don't
 * wait for these, and have their own list of replies to come.
 *
 * Every save says what its changes were made to, so the server can combine them with whatever
 * someone else has saved since. docs/shared-file.md has the rules.
 */
function serverState(
  url: (folder?: string) => string,
  firstFolder: () => string | undefined = () => undefined,
  release = pageRelease,
): StateCreator<ServerState> {
  return (set, get) => {
    let socket: WebSocket | null = null;
    let lastId = 0;
    /** The request under way. Sent again after a lost connection. */
    let waiting: Request | null = null;
    /**
     * The file to open next. One in another folder comes with how to go there.
     */
    let wanted: {
      name: string;
      discard?: boolean;
      go?: () => void;
    } | null = null;
    /** Whether there are changes that still have to be sent. */
    let unsent = false;
    /** What to say about those. */
    let note = "";
    /** Differences that still have to be sent, once the page's own changes are saved. */
    let asides: { before: EcadFile; after: EcadFile; note: string }[] = [];
    /** Who those could clash with, by what they send. The server only knows who is new to the page. */
    const othersOf = new WeakMap<EcadFile, Author[]>();
    /**
     * Where to make a file of the draft, or a copy of the file, once the server has all of it, and who
     * waits for that.
     */
    let keeping: {
      path: string;
      to: string;
      done: (whyNot?: string) => void;
      /** Only for a copy. */
      also?: string[];
    } | null = null;
    /** Whether someone else did something to the file while a copy of it was made. */
    let missedNews = false;
    /** Whether there is no draft to be had, though nothing else is open. */
    let hasNoDraft = false;
    /** Connects again at once, to the folder that `folder` says now. */
    let reconnect: (() => void) | undefined;
    /**
     * What the page's changes are made to. All that is in it has to be in the file on disk as well,
     * or was undone there on purpose. Otherwise the next save would seem to undo it.
     */
    let base: EcadFile | null = null;
    /** The newest version on disk that the page has shown. */
    let seen: string | undefined;
    /** What is on disk, as an object. Null when that isn't what the page last saved or showed. */
    let onDisk: EcadFile | null = null;
    /** Whether the file is no longer on disk. */
    let isGone = false;
    /**
     * The folder to ask for when connecting. Without one, the server gives the one it was started
     * for. After that the page always asks for the same one, so nothing is saved anywhere else.
     */
    let folder: string | undefined;
    let saveAgain: ReturnType<typeof setTimeout> | undefined;
    /** The last preview, as most of its parts are in the next one too. */
    let previewed: Solids | undefined;
    const asked = new Map<number, (answer: Answer | Failed | null) => void>();
    /** Who wants to know that a preview doesn't work so far. */
    const failing = new Map<number, () => void>();

    function answer(id: number, message: Answer | Failed | null) {
      asked.get(id)?.(message);
      asked.delete(id);
      failing.delete(id);
    }

    /** Nobody answers what was asked before the connection went. */
    function dropAsked() {
      for (const id of asked.keys()) answer(id, null);
    }

    /** Null if there is no connection. */
    function askAnything(question: object, onFailing?: () => void) {
      return new Promise<Answer | Failed | null>((resolve) => {
        if (get().connection !== "connected") {
          resolve(null);
          return;
        }
        const id = ++lastId;
        asked.set(id, resolve);
        if (onFailing) failing.set(id, onFailing);
        socket?.send(JSON.stringify({ ...question, id }));
      });
    }

    /** Null if there is no connection, or the server can't answer. */
    async function ask<Kind extends Answer["kind"]>(kind: Kind, question: WithoutId<Question>) {
      const isWanted = (
        message: Answer | Failed | null,
      ): message is Extract<Answer, { kind: Kind }> => message?.kind === kind;
      const message = await askAnything(question);
      return isWanted(message) ? message : null;
    }

    /** The solids of a file that is no longer open came too late. */
    function receiveSolids(solids: Solids) {
      const { reply_to: id } = solids;
      if (id !== undefined) {
        answer(id, { kind: "previewed", reply_to: id, solids });
        previewed = solids;
        return;
      }
      const { name, solids: before, revision } = get();
      // The file can stay the same while one that it imports is taken away or put back.
      const isNews =
        solids.name !== before?.name ||
        solids.revision !== before.revision ||
        !isSame(solids.problems, before.problems) ||
        !isSame(solids.notes, before.notes) ||
        !isSame(
          solids.parts.map(({ key }) => key),
          before.parts.map(({ key }) => key),
        );
      if (solids.name !== name) return;
      if (isNews) set({ solids });
      set({ isBuilding: solids.revision !== revision });
    }

    function receiveBinary(data: ArrayBuffer) {
      if (get().isOutdated) return;
      const top = readHead(data);
      const { head } = top;
      if (head.kind === "exported") {
        answer(head.reply_to, { ...head, data: new Uint8Array(data, top.next) });
        return;
      }
      const known = [...(previewed?.parts ?? []), ...(get().solids?.parts ?? [])];
      receiveSolids(readShapes(data, known, top));
    }

    const isSaving = () => waiting?.kind === "save";
    const isCopying = () => waiting?.kind === "save_copy";

    function want(request: typeof wanted) {
      wanted = request;
      set({ opening: request?.name ?? null, isLeaving: request?.go !== undefined });
    }

    function send(message: Request) {
      const text = JSON.stringify(message);
      if (new Blob([text]).size > BIGGEST_MESSAGE) {
        const problems = [{ where: "", message: "The file is too big to save." }];
        receiveFailure({ kind: "failed", reason: "invalid", problems }, message);
      } else {
        socket?.send(text);
      }
    }

    const newSave = (name: string, file: EcadFile, from: EcadFile | null): Save => ({
      kind: "save",
      id: ++lastId,
      name,
      file,
      save_id: crypto.randomUUID(),
      ...(from && { base: from }),
      ...(seen && { seen }),
      ...(isGone && { make: true }),
    });

    /** Send the next request, if there is one. */
    function next() {
      const { name, file, connection, stuck } = get();
      if (waiting || connection !== "connected") return;
      if (!name && !wanted && !hasNoDraft) want({ name: DRAFT });
      const canSave = name && file && !wanted?.discard;
      const [aside] = asides;
      const isAllSent = !unsent && !aside;
      if (keeping?.also && name && file && !isDraft(name) && (isAllSent || stuck)) {
        // If something is in the way of saving, a copy somewhere else is the way out.
        const { path, to, also } = keeping;
        waiting = {
          kind: "save_copy",
          id: ++lastId,
          name,
          file,
          path,
          to,
          save_id: crypto.randomUUID(),
          also,
          ...(seen && { seen }),
        };
      } else if (canSave && unsent) {
        waiting = { ...newSave(name, file, base), ...(note && { note }) };
        unsent = false;
        note = "";
      } else if (canSave && aside) {
        // This isn't the whole file, so it can't make it again.
        const { make: _, ...save } = newSave(name, aside.after, aside.before);
        waiting = { ...save, note: aside.note, aside: true };
        asides = asides.slice(1);
      } else if (keeping && name && isDraft(name)) {
        const { path, to } = keeping;
        waiting = { kind: "save_draft", id: ++lastId, name, path, to };
      } else if (wanted?.go) {
        const { go } = wanted;
        want(null);
        go();
        return;
      } else if (wanted && !get().isOutdated) {
        const known = wanted.name === name && seen;
        waiting = {
          kind: "open",
          id: ++lastId,
          name: wanted.name,
          ...(known && { revision: known }),
        };
      }
      if (waiting) send(waiting);
    }

    /** The page now shows exactly what is on disk. */
    function settled(file: EcadFile | null, revision: string) {
      base = onDisk = file;
      seen = revision;
      isGone = false;
    }

    /** Send a difference again, before any others. */
    function again({ base: before, file: after, note: about = "" }: Save) {
      if (before) asides = [{ before, after, note: about }, ...asides];
    }

    /** Tells what someone else did, and how much of it was never dismissed. */
    function newsOf(
      before: EcadFile,
      after: EcadFile,
      news?: News,
      more: Pick<OutsideNews, "combined" | "warning"> = {},
    ): OutsideNews {
      const last = get().notice;
      return {
        kind: "news",
        by: news?.by ?? [],
        note: news?.note ?? "",
        changes: news?.changes ?? [],
        before,
        after,
        earlier: last?.kind === "news" ? last.earlier + 1 : 0,
        ...more,
      };
    }

    /** Take over what is on disk. Changes that weren't sent are gone after this. */
    function show({ name, file, problems, revision, news, left_out }: Opened | Changed) {
      const before = get();
      const untouched = name === before.name && !unsent;
      const warned: Notice | null = left_out ? { kind: "warning", text: left_out } : null;
      unsent = false;
      note = "";
      // Another program may only have changed the layout.
      if (untouched && (revision === seen || isSame(file, before.file))) {
        settled(before.file, revision);
        set({ revision, problems, saved: !asides.length, stuck: false });
        clearNotice();
        if (warned) set({ notice: warned });
        return;
      }
      settled(file, revision);
      const isOther = name !== before.name;
      // With nothing open before, there can be a file that couldn't be opened to tell about.
      const kept = warned ?? (before.file ? null : before.notice);
      const notice =
        untouched && before.file
          ? newsOf(before.file, file, news, left_out ? { warning: left_out } : {})
          : kept;
      const solids = isOther ? null : before.solids;
      const isBuilding = solids?.revision !== revision;
      if (isOther) asides = [];
      const clashes = isOther ? [] : before.clashes;
      const now = { name, file, revision, solids, isBuilding, problems, notice, clashes };
      set({ ...now, saved: !asides.length, stuck: false });
    }

    /** What the page has is no longer on disk. It isn't saved again until it changes. */
    function lost(notice: Notice) {
      onDisk = null;
      isGone = notice.kind === "removed";
      set({ saved: false, stuck: true, notice });
    }

    /** The problem is over. Other news stays until it is dismissed. */
    function clearNotice() {
      const kind = get().notice?.kind;
      const isOver = kind && ["broken", "removed", "failed", "no-folder"].includes(kind);
      if (isOver) set({ notice: null });
    }

    /** The first thing the server says. Only now it is safe to send it anything. */
    function start() {
      const { name, isOutdated, saved } = get();
      hasNoDraft = false;
      if (isOutdated && waiting?.kind === "open") waiting = null;
      // It was started again, so it has forgotten the draft. This page can't ask, but has it still.
      const isBack = isOutdated && isDraft(name);
      if (isBack) isGone = unsent = true;
      set({ connection: "connected", saved: saved && !isBack });
      if (get().notice?.kind === "no-folder") clearNotice();
      // The open file may have changed in the meantime.
      if (name && !wanted && !isOutdated) want({ name });
      if (waiting) send(waiting);
      else next();
    }

    /**
     * The draft is a file now, maybe in another folder. The page goes on in it as it is, so what can
     * be undone stays, and so does all that is open. What wasn't sent yet is saved there.
     */
    function goOnIn({ name: draft, to, folder: id, called, path, reply_to: ours }: DraftSaved) {
      const { name, solids } = get();
      const isOpen = name === draft;
      if (!isOpen && !(waiting?.kind === "open" && waiting.name === draft)) return;
      waiting = isOpen && waiting?.kind === "save" ? { ...waiting, name: to } : null;
      want(isOpen ? null : { name: to });
      folder = id;
      set({
        connection: "connecting",
        folder: id,
        folderName: called,
        folderPath: path,
        files: null,
        ...(isOpen
          ? { name: to, solids: solids && { ...solids, name: to } }
          : { name: null, file: null, solids: null }),
      });
      // Another tab can have saved it first, under a name of its own.
      const isAsked = ours !== undefined || keeping?.to === to;
      keeping?.done(isAsked ? undefined : `Another tab saved it first, as ${to} in ${path}.`);
      keeping = null;
      reconnect?.();
    }

    /**
     * The page goes on in the copy that it asked for. That holds what the page had when it asked. All
     * that was done since is saved there too, and not in the file from before.
     */
    function goOnInCopy({ to, revision, folder: id, called, path }: CopySaved, { file }: SaveCopy) {
      const { file: shown, solids, notice } = get();
      waiting = null;
      want(null);
      clearTimeout(saveAgain);
      clearNotice();
      settled(file, revision);
      unsent = shown !== file;
      missedNews = false;
      folder = id;
      set({
        connection: "connecting",
        folder: id,
        folderName: called,
        folderPath: path,
        files: null,
        name: to,
        revision,
        solids: solids && { ...solids, name: to },
        saved: !unsent && !asides.length,
        stuck: false,
        // The clashes stay the same objects, as undo looks for them.
        ...(notice?.kind === "news" && { notice: withoutCombined(notice) }),
        // That one is about two files of the folder from before.
        ...(notice?.kind === "kept-copy" && { notice: null }),
      });
      keeping?.done();
      keeping = null;
      reconnect?.();
    }

    /** The server was stopped, so it has forgotten this draft. The page still has it. */
    function bringBack() {
      isGone = true;
      unsent = true;
      set({ saved: false });
      next();
    }

    /**
     * Another tab changed the same thing in the draft, and this page is about to be loaded again.
     * A draft has no history to keep this side in, so it becomes a draft of its own.
     */
    function keepApart() {
      waiting = null;
      base = onDisk = null;
      seen = undefined;
      set({ name: `${DRAFT}${crypto.randomUUID().slice(-12)}` });
      bringBack();
    }

    function receive(message: ServerMessage) {
      switch (message.kind) {
        case "files":
          folder = message.folder;
          set({
            files: message.names,
            folder: message.folder,
            isOutdated: message.release !== release,
            folderName: message.called,
            folderPath: message.path,
          });
          if (get().connection !== "connected") start();
          return;
        case "no_folder":
          if (folder && !get().folder) {
            // The one in the address. Nothing is open yet, so go on with the server's own.
            folder = undefined;
            want(null);
            set({ notice: { kind: "warning", text: message.problem } });
          } else set({ notice: { kind: "no-folder", problem: message.problem } });
          return;
        case "engine":
          set({ engine: message.status, engineProblem: message.message });
          return;
        case "renamed":
          if (waiting?.name === message.name) waiting = { ...waiting, name: message.to };
          if (wanted && isWanted(message.name)) want({ ...wanted, name: message.to });
          if (message.name === get().name) set({ name: message.to });
          set(({ working: { [message.name]: script, ...others } }) => ({
            working: script ? { ...others, [message.to]: script } : others,
          }));
          return;
        case "working":
          set(({ working }) => ({ working: { ...working, [message.name]: message } }));
          return;
        case "draft_saved":
          goOnIn(message);
          return;
        case "copy_saved":
          if (waiting?.kind === "save_copy" && message.reply_to === waiting.id)
            goOnInCopy(message, waiting);
          return;
        case "changed":
          if (message.name !== get().name || get().isOutdated) return;
          if (isCopying()) {
            // The page goes on in the copy, which doesn't have this.
            missedNews = true;
            return;
          }
          // With changes of our own, the reply to the next save has both.
          if (isSaving() || unsent) onDisk = null;
          else if (isGone && get().file !== base) {
            // It is back, and what was changed before it went is still only here.
            isGone = false;
            unsent = true;
            next();
          } else show(message);
          return;
        case "broken":
          if (isCopying()) missedNews = true;
          else if (message.name === get().name)
            lost({ kind: "broken", problems: message.problems });
          return;
        case "removed":
          if (isCopying()) missedNews = true;
          else if (message.name === get().name) lost({ kind: "removed" });
          return;
        case "failed":
          if (message.reply_to !== undefined && asked.has(message.reply_to)) {
            answer(message.reply_to, message);
          } else if (waiting && (message.reply_to ?? waiting.id) === waiting.id) {
            receiveFailure(message, waiting);
            // Then the copy is made without saving here first.
            if (keeping?.also && get().stuck) next();
          }
          return;
        case "opened":
          if (message.reply_to !== waiting?.id) return;
          waiting = null;
          // If something was changed since asking, save that first and ask again.
          if ((!unsent && !asides.length) || wanted?.discard) {
            if (isHeldBack(message.name)) return;
            show(message);
            if (isWanted(message.name)) want(null);
          }
          next();
          return;
        case "saved":
        case "conflict":
          if (waiting?.kind === "save" && message.reply_to === waiting.id) {
            const { isOutdated } = get();
            if (isOutdated && message.kind === "saved") {
              // What others did could have something that this page doesn't know.
              const { file: _, news: _news, before: _before, shown: _shown, ...known } = message;
              if (message.clash && isDraft(message.name)) keepApart();
              else receiveSaved(known, waiting);
            } else receiveSaved(message, waiting);
          }
          return;
        case "shapes": // These two are only ever sent as a binary message.
        case "exported":
          return;
        case "failing":
          failing.get(message.reply_to)?.();
          break;
        default:
          answer(message.reply_to, message);
      }
    }

    /** Whether this file of this folder is to open next. One in another folder can have its name. */
    const isWanted = (name: string) => wanted?.name === name && !wanted.go;

    /** Whether the page isn't done with the open file yet, so that another has to wait. */
    function isHeldBack(name: string) {
      if (name === get().name || !get().file) return false;
      const { isHeld } = get();
      const last = isWanted(name) ? wanted : null;
      if (last) want(null);
      if (isHeld(name)) {
        next();
        return true;
      }
      if (last) want(last);
      return false;
    }

    function receiveSaved(reply: Saved | Conflict, request: Save) {
      waiting = null;
      const { revision, problems } = reply;
      const isBuilding = get().solids?.revision !== revision;
      set({ revision, problems, isBuilding, stuck: false });
      isGone = false;
      if (reply.kind === "conflict") {
        const { name: original, kept_as: copy } = reply;
        if (unsent) base = request.file;
        else settled(request.file, revision);
        const notice = { kind: "kept-copy", original, copy } as const;
        // Clashes and older news are about the other file.
        set({ name: copy, saved: !unsent && !asides.length, notice, clashes: [] });
        if (wanted && isWanted(original)) want({ ...wanted, name: copy });
      } else {
        clearNotice();
        receiveCombined(reply, request);
      }
      next();
    }

    /** What the server saved can have more in it than what it was sent. */
    function receiveCombined(reply: Saved, request: Save) {
      const { news, clash, combined, warning, revision, renamed } = reply;
      let sent = request.file;
      const current = get().file;
      if (renamed && !request.aside && current) {
        // Something that was added since the page sent this can have taken a new id already.
        const room = makeRoom(current, renamed);
        if (room.length) set({ file: changeIds(current, room), newIds: room });
        sent = changeIds(sent, renamed);
        const file = current === request.file ? sent : changeIds(get().file ?? current, renamed);
        set({ file, newIds: renamed });
      }
      const shown = get().file;
      const now = reply.file ?? sent;
      const more = { ...(combined && { combined }), ...(warning && { warning }) };
      const { clashes: known } = get();
      const isUndoable = !request.aside || (reply.before !== undefined && !reply.shown);
      const by = [...(clash?.by ?? []), ...(othersOf.get(request.file) ?? [])];
      const found = clash && { ...clash, by, base: now, isUndoable, ...(combined && { combined }) };
      const clashes = found ? [...known, found] : known;
      if (unsent) {
        set({ clashes });
        // The changes made since are still without what came in. The next save brings that.
        if (!request.aside) base = sent;
        onDisk = null;
        set({ saved: false });
        return;
      }
      settled(now, revision);
      let notice = get().notice;
      if (request.aside) {
        if (news && reply.before) {
          // First only what was asked for. What someone else did is a step of its own.
          const first = reply.shown ?? reply.before;
          if (!isSame(first, shown)) set({ file: first });
          notice = newsOf(reply.before, clash?.file ?? now, news, more);
        }
      } else if (news) {
        // Undoing it doesn't touch what clashed.
        notice = newsOf(sent, clash?.file ?? now, news, more);
      } else if (warning && !(notice?.kind === "warning" && notice.text === warning)) {
        notice = { kind: "warning", text: warning };
      }
      set({ saved: !asides.length, notice, clashes, ...(now !== shown && { file: now }) });
    }

    function receiveFailure({ reason, problems }: Failed, request: Request) {
      const isOurs = request.name === get().name;
      const failed = (doing: "open" | "save") =>
        ({ kind: "failed", doing, name: request.name, problems }) as const;
      waiting = null;
      if (isDraft(request.name) && reason === "missing") {
        if (isWanted(request.name)) want(null);
        if (!isOurs) next(); // Only the address had it. So it opens the one there is.
        else {
          if (request.kind === "save" && request.aside) again(request);
          bringBack();
        }
        return;
      }
      if (request.kind === "save_draft" || request.kind === "save_copy") {
        keeping?.done(problems.map((it) => it.message).join(" "));
        keeping = null;
        // The page is still in this file, so it has to know.
        if (missedNews && !wanted) want({ name: request.name });
        missedNews = false;
        next();
        return;
      }
      if (request.kind === "save") {
        onDisk = null; // Whatever is there now, it isn't known. Undoing has to save too.
        if (request.aside && (reason === "missing" || reason === "unreadable")) {
          // There is nothing to change it in. So save the whole file first.
          again(request);
          unsent = true;
          isGone = reason === "missing";
          next();
          return;
        }
        if (reason === "missing") {
          // Making it again is up to the user, unless there is more to save already.
          const goesOn = unsent;
          lost({ kind: "removed" });
          if (goesOn) next();
          else want(null);
          return;
        }
        if (request.aside) {
          if (reason === "disk") again(request);
        } else {
          unsent = true;
        }
        const isSaved = !unsent && !asides.length && get().file === base;
        const retried = reason === "disk" && ({ isRetried: true } as const);
        set({ saved: isSaved, stuck: !isSaved, notice: { ...failed("save"), ...retried } });
        if (reason === "disk") {
          clearTimeout(saveAgain);
          saveAgain = setTimeout(next, SAVE_AGAIN_AFTER);
        } else {
          want(null); // Trying again won't help. The next change or open does.
        }
        return;
      }
      if (isWanted(request.name)) want(null);
      if (request.name === DRAFT) hasNoDraft = true;
      if (!isOurs) set({ notice: failed("open") });
      // The open file, looked at again after a lost connection.
      else if (reason === "missing") lost({ kind: "removed" });
      else if (reason === "invalid") lost({ kind: "broken", problems });
      else set({ notice: failed("open") });
      next();
    }

    async function askEngine<Kind extends keyof typeof REPLIES>(
      kind: Kind,
      question: Omit<Extract<Question, { kind: Kind }>, "id" | "kind">,
    ) {
      const reply = await askAnything({ ...question, kind });
      if (!reply) return "There's no connection to the engine right now.";
      if (reply.kind === "failed") return reply.problems.map((it) => it.message).join(" ");
      const isIt = (message: Answer): message is Reply<Kind> => message.kind === REPLIES[kind];
      return isIt(reply) ? reply : "The engine gave an answer that doesn't fit.";
    }

    return {
      connection: "connecting",
      engine: "loading",
      isOutdated: false,
      files: null,
      folder: null,
      folderName: null,
      folderPath: null,
      name: null,
      file: null,
      solids: null,
      isBuilding: false,
      problems: [],
      saved: true,
      stuck: false,
      revision: null,
      opening: null,
      isLeaving: false,
      notice: null,
      working: {},
      clashes: [],
      newIds: null,
      isHeld: () => false,

      connect() {
        let retry: ReturnType<typeof setTimeout> | undefined;
        const hangUp = () => {
          clearTimeout(retry);
          const current = socket;
          socket = null;
          current?.close();
          dropAsked();
        };
        reconnect = () => {
          hangUp();
          begin();
        };
        folder = firstFolder();

        function begin() {
          set({ working: {} }); // The server says it again, if it still holds.
          const current = new WebSocket(url(folder));
          current.binaryType = "arraybuffer";
          socket = current;
          current.addEventListener("message", ({ data }) => {
            if (socket !== current) return;
            // The server and these types come from the same schema.
            if (data instanceof ArrayBuffer) {
              receiveBinary(data);
              return;
            }
            const message: ServerMessage = JSON.parse(data);
            receive(message);
          });
          current.addEventListener("close", () => {
            if (socket !== current) return;
            dropAsked();
            set({ connection: "lost", working: {} });
            retry = setTimeout(begin, RECONNECT_AFTER);
          });
        }

        begin();
        return () => {
          clearTimeout(saveAgain);
          reconnect = undefined;
          hangUp();
          set({ connection: "lost", working: {} });
        };
      },

      open(name, { discard } = { discard: false }) {
        want({ name, discard });
        if (discard) {
          asides = [];
          if (isSaving()) {
            // Its reply no longer matters.
            waiting = null;
            unsent = true;
          }
        }
        next();
      },

      leave(name, go) {
        // Without a connection it can still leave, if nothing is lost by that.
        if (get().connection !== "connected" && get().saved) {
          go();
          return;
        }
        want({ name, go });
        next();
      },

      async rename(to) {
        const { name } = get();
        if (!name) return "Open a file first.";
        // The new name comes as news, as it does when something else renames the file.
        const reply = await askAnything({ kind: "rename_file", name, to });
        if (!reply) return "There's no connection to EverydayCAD on this computer right now.";
        if (reply.kind !== "failed") return undefined;
        if (reply.reason === "missing") {
          return get().name === name
            ? "The file isn't there any more."
            : "This file was just given another name in another window.";
        }
        return reply.problems.map((it) => it.message).join(" ");
      },

      saveDraft(path, to) {
        if (!isDraft(get().name)) return Promise.resolve("This is a file already.");
        if (get().connection !== "connected")
          return Promise.resolve(
            "There's no connection to EverydayCAD on this computer right now.",
          );
        keeping?.done("It was saved again since.");
        return new Promise((resolve) => {
          keeping = { path, to, done: resolve };
          next();
        });
      },

      saveCopy(path, to, also = []) {
        const { name, file, connection } = get();
        if (!name || !file) return Promise.resolve("Open a file first.");
        if (connection !== "connected")
          return Promise.resolve(
            "There's no connection to EverydayCAD on this computer right now.",
          );
        if (keeping) return Promise.resolve("It is being saved already.");
        // Its answer would come first, and then the copy would be of that one.
        if (waiting?.kind === "open" && waiting.name !== name)
          return Promise.resolve("Another file is being opened. Wait until it is there.");
        return new Promise((resolve) => {
          keeping = { path, to, done: resolve, also };
          next();
        });
      },

      change(file, about = "") {
        if (!get().name) throw new Error("Open a file before changing it.");
        unsent = file !== onDisk || isSaving();
        note = about;
        set({ file, saved: !unsent && !asides.length });
        next();
      },

      apply({ others, ...difference }) {
        if (others) othersOf.set(difference.after, others);
        asides = [...asides, difference];
        set({ saved: false });
        next();
      },

      dismissNotice() {
        set({ notice: null });
      },

      dismissClash(clash) {
        set({ clashes: get().clashes.filter((each) => each !== clash) });
      },

      async measure(items, before) {
        const { solids } = get();
        if (!solids) return null;
        const { name, revision } = solids;
        return ask("measured", {
          kind: "measure",
          name,
          revision,
          items,
          ...(before && { before }),
        });
      },

      async listVersions(count) {
        const { name } = get();
        return name ? ask("versions", { kind: "list_versions", name, count }) : null;
      },

      async readVersion(version) {
        const { name } = get();
        const reply = name && (await askAnything({ kind: "get_version", name, version }));
        if (reply && reply.kind === "failed")
          return reply.problems.map((it) => it.message).join(" ");
        if (!reply || reply.kind !== "version_contents") return null;
        return { file: reply.file, ...(reply.left_out && { leftOut: reply.left_out }) };
      },

      async nameVersion(version, called) {
        const { name } = get();
        if (!name) return false;
        return Boolean(await ask("version_named", { kind: "name_version", name, version, called }));
      },

      async showSides(version) {
        const { name } = get();
        return name ? ask("pictures", { kind: "show_version", name, version }) : null;
      },

      async showPreview(file, first, onFailing) {
        const { name } = get();
        const question = { kind: "preview", name, file, ...(first && { first }) };
        return solidsIn(name ? await askAnything(question, onFailing) : null);
      },

      async showAfter(at) {
        const { solids } = get();
        if (!solids) return null;
        const { name, revision } = solids;
        return solidsIn(await askAnything({ kind: "show_after", name, revision, at }));
      },

      async showBefore(at, parts) {
        const { solids } = get();
        if (!solids) return null;
        const { name, revision } = solids;
        return solidsIn(await askAnything({ kind: "show_before", name, revision, at, parts }));
      },

      async exportParts(what) {
        const { file } = get();
        if (!file) return refuse("Open a file first.");
        const reply = await askAnything({ ...what, kind: "export", file });
        if (reply?.kind === "exported") return reply;
        if (reply?.kind === "not_exported") return reply;
        if (reply?.kind === "failed") return refuse("Nothing was exported.", reply.problems);
        return refuse("Nothing was exported, because there's no connection to the engine.");
      },

      stopExport() {
        const message: StopExport = { kind: "stop_export", id: ++lastId };
        if (get().connection === "connected") socket?.send(JSON.stringify(message));
      },

      askSketch: askEngine,
      askJoints: askEngine,
    };
  };
}

const withFolder = (url: string, folder?: string) => (folder ? `${url}?folder=${folder}` : url);

/** A separate store, for tests. */
export const createServerStore = (url: string, first?: string, release?: string) =>
  createStore(
    serverState(
      (folder) => withFolder(url, folder),
      () => first,
      release,
    ),
  );

/** The solids in an answer, or why there are none. */
function solidsIn(reply: Answer | Failed | null) {
  if (reply?.kind === "failed") return reply.problems.map((it) => it.message).join(" ");
  if (reply?.kind !== "previewed") return null;
  return reply.solids ?? reply.problem ?? null;
}

/** The page's connection to the local server, and the open file. */
export const useServer = create(
  serverState(
    (folder) => withFolder(`ws://${window.location.host}/ws`, folder),
    () => new URLSearchParams(window.location.search).get("folder") ?? undefined,
  ),
);
