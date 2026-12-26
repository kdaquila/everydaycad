import { create } from "zustand";
import { createStore, type StateCreator } from "zustand/vanilla";

import type { EcadFile } from "../format";
import { isSame } from "../isSame";
import type {
  Changed,
  Engine,
  Failed,
  Measure,
  Measured,
  Open,
  Opened,
  Problem,
  Save,
  Saved,
  Conflict,
  ServerMessage,
  Thing,
} from "./messages";
import { readShapes, type Solids } from "./shapes";

/** Something the user should hear about. */
export type Notice =
  /** Something else changed the file, so your version is now in its own file, and open. */
  | { kind: "kept-copy"; original: string; copy: string }
  /** The file on disk can't be opened any more. The page still has the last good version. */
  | { kind: "broken"; problems: Problem[] }
  /** The file was deleted or renamed. The next change saves it again. */
  | { kind: "removed" }
  /** Something else replaced the open file. */
  | { kind: "replaced" }
  /** Opening, saving or creating the file with this name didn't work. */
  | { kind: "failed"; doing: "open" | "save" | "create"; name: string; problems: Problem[] };

export interface ServerState {
  connection: "connecting" | "connected" | "lost";
  engine: Engine["status"];
  /** The files in the folder, once the server has said. */
  files: string[] | null;
  /** The open file's name. */
  name: string | null;
  file: EcadFile | null;
  /** What doesn't make sense in the file, as of the last time it was opened or saved. */
  problems: Problem[];
  /** The solids of the open file, once built. They trail behind `file` while it changes. */
  solids: Solids | null;
  /** Whether newer solids are still to come. */
  isBuilding: boolean;
  /** Whether what the page has is on disk. */
  saved: boolean;
  /** Whether something is in the way of saving, such as a deleted file or a full disk. */
  stuck: boolean;
  /** The file that opens next, once the current one is saved. */
  opening: string | null;
  notice: Notice | null;

  /** Connect, and keep reconnecting. Call once. Returns a way to stop. */
  connect: () => () => void;
  /** Open a file, after saving the current one, or throwing away its unsaved changes. */
  open: (name: string, options?: { discard: boolean }) => void;
  /** Save a new file and open it, after saving the current one. */
  create: (name: string, file: EcadFile) => void;
  /**
   * Replace the open file's contents and save it. Call this when an action is finished,
   * never during a drag: each save leaves another program's change a tiny chance to be lost.
   */
  change: (file: EcadFile) => void;
  dismissNotice: () => void;
  /**
   * Measure between two things in `solids`. Null if that didn't work, or if the file has changed
   * since, as new solids are then on their way.
   */
  measure: (items: [Thing, Thing]) => Promise<Measured | null>;
}

const RECONNECT_AFTER = 1000; // milliseconds
const SAVE_AGAIN_AFTER = 3000;
const BIGGEST_MESSAGE = 64 * 1024 * 1024; // bytes, the same as in server.py

/**
 * One open or save is under way at a time. Changes made meanwhile are saved together
 * afterwards, so quick changes never race each other. Measuring doesn't wait for these, and has its
 * own list of replies to come.
 */
function serverState(url: () => string): StateCreator<ServerState> {
  return (set, get) => {
    let socket: WebSocket | null = null;
    let lastId = 0;
    /** The open or save under way. Sent again after a lost connection. */
    let waiting: Open | Save | null = null;
    /** The file to open next. A new one comes with its contents, and has to be saved first. */
    let wanted: { name: string; discard?: boolean; contents?: EcadFile } | null = null;
    /** Whether there are changes that still have to be sent. */
    let unsent = false;
    /** The request under way that makes a new file. Its name can be the same as the open one's. */
    let creating: Save | null = null;
    /** What the page last knew to be on disk. */
    let revision: string | undefined;
    /** The same as an object, or null when the disk holds something else. */
    let onDisk: EcadFile | null = null;
    let saveAgain: ReturnType<typeof setTimeout> | undefined;
    const measuring = new Map<number, (measured: Measured | null) => void>();

    function finishMeasuring(id: number, measured: Measured | null) {
      measuring.get(id)?.(measured);
      measuring.delete(id);
    }

    /** The solids of a file that is no longer open came too late. */
    function receiveSolids(solids: Solids) {
      const { name, solids: before } = get();
      const isNews = solids.name !== before?.name || solids.revision !== before.revision;
      if (solids.name !== name) return;
      if (isNews) set({ solids });
      set({ isBuilding: solids.revision !== revision });
    }

    /** Whether the open file is being saved right now, rather than a new one. */
    const isSaving = () => waiting?.kind === "save" && waiting !== creating;

    function want(request: typeof wanted) {
      wanted = request;
      set({ opening: request?.name ?? null });
    }

    function send(message: Open | Save) {
      const text = JSON.stringify(message);
      if (new Blob([text]).size > BIGGEST_MESSAGE) {
        const problems = [{ where: "", message: "The file is too big to save." }];
        receiveFailure({ kind: "failed", reason: "invalid", problems }, message);
      } else {
        socket?.send(text);
      }
    }

    /** Send the next request, if there is one. */
    function next() {
      const { name, file, connection } = get();
      if (waiting || connection !== "connected") return;
      if (name && file && unsent && !wanted?.discard) {
        waiting = { kind: "save", id: ++lastId, name, file, ...(revision && { revision }) };
        unsent = false;
      } else if (wanted?.contents) {
        creating = { kind: "save", id: ++lastId, name: wanted.name, file: wanted.contents };
        waiting = creating;
      } else if (wanted) {
        waiting = { kind: "open", id: ++lastId, name: wanted.name };
      }
      if (waiting) send(waiting);
    }

    /** Take over what is on disk. Changes that weren't sent are gone after this. */
    function show({
      name,
      file,
      problems,
      revision: found,
    }: Pick<Opened | Changed, "name" | "file" | "problems" | "revision">) {
      const before = get();
      const untouched = name === before.name && !unsent;
      unsent = false;
      // Another program may only have changed the layout.
      if (untouched && (found === revision || isSame(file, before.file))) {
        revision = found;
        onDisk = before.file;
        set({ problems, saved: true, stuck: false });
        clearNotice();
        return;
      }
      revision = found;
      onDisk = file;
      const notice = untouched && before.file ? ({ kind: "replaced" } as const) : null;
      const solids = name === before.name ? before.solids : null;
      const isBuilding = solids?.revision !== found;
      set({ name, file, solids, isBuilding, problems, saved: true, stuck: false, notice });
    }

    /** What the page has is no longer on disk. It isn't saved again until it changes. */
    function lost(notice: Notice) {
      onDisk = null;
      set({ saved: false, stuck: true, notice });
    }

    /** The problem is over. Other news stays until it is dismissed. */
    function clearNotice() {
      const kind = get().notice?.kind;
      if (kind === "broken" || kind === "removed" || kind === "failed") set({ notice: null });
    }

    function receive(message: ServerMessage) {
      switch (message.kind) {
        case "files":
          set({ files: message.names });
          return;
        case "engine":
          set({ engine: message.status });
          return;
        case "changed":
          if (message.name !== get().name) return;
          // With changes of our own, the next save finds out and keeps both.
          if (unsent || isSaving()) onDisk = null;
          else show(message);
          return;
        case "broken":
          if (message.name === get().name) lost({ kind: "broken", problems: message.problems });
          return;
        case "removed":
          if (message.name === get().name) lost({ kind: "removed" });
          return;
        case "measured":
          finishMeasuring(message.reply_to, message);
          return;
        case "failed":
          if (message.reply_to !== undefined && measuring.has(message.reply_to)) {
            finishMeasuring(message.reply_to, null);
          } else if (waiting && (message.reply_to ?? waiting.id) === waiting.id) {
            receiveFailure(message, waiting);
          }
          return;
        case "opened":
          if (message.reply_to !== waiting?.id) return;
          waiting = null;
          // If something was changed since asking, save that first and ask again.
          if (!unsent || wanted?.discard) {
            show(message);
            if (wanted?.name === message.name) want(null);
          }
          next();
          return;
        case "saved":
        case "conflict":
          if (waiting?.kind === "save" && message.reply_to === waiting.id) {
            receiveSaved(message, waiting);
          }
          return;
        case "shapes": // Only ever sent as a binary message.
      }
    }

    /** A new file is on disk. If that name was just taken, it has another one. */
    function receiveCreated(reply: Saved | Conflict, { file }: Save) {
      waiting = null;
      const name = reply.kind === "conflict" ? reply.kept_as : reply.name;
      // If the open file was changed since asking, save that first. The new one can be opened after.
      const isWanted = wanted?.contents === file;
      if (isWanted) want(unsent ? { name } : null);
      if (!unsent) show({ name, file, revision: reply.revision, problems: reply.problems });
      next();
    }

    function receiveSaved(reply: Saved | Conflict, request: Save) {
      if (request === creating) {
        receiveCreated(reply, request);
        return;
      }
      waiting = null;
      revision = reply.revision;
      onDisk = request.file;
      const isBuilding = get().solids?.revision !== revision;
      set({ problems: reply.problems, isBuilding, saved: !unsent, stuck: false });
      if (reply.kind === "conflict") {
        const { name: original, kept_as: copy } = reply;
        set({ name: copy, notice: { kind: "kept-copy", original, copy } });
        if (wanted?.name === original && !wanted.contents) want({ ...wanted, name: copy });
      } else {
        clearNotice();
      }
      next();
    }

    function receiveFailure({ reason, problems }: Failed, request: Open | Save) {
      const isOurs = request.name === get().name;
      const failed = (doing: "open" | "save" | "create") =>
        ({ kind: "failed", doing, name: request.name, problems }) as const;
      waiting = null;
      if (request === creating) {
        if (wanted?.contents === creating?.file) want(null);
        set({ notice: failed("create") });
        next();
        return;
      }
      if (request.kind === "save") {
        unsent = true;
        onDisk = null; // Whatever is there now, it isn't known. Undoing has to save too.
        set({ saved: false, stuck: true, notice: failed("save") });
        if (reason === "disk") {
          clearTimeout(saveAgain);
          saveAgain = setTimeout(next, SAVE_AGAIN_AFTER);
        } else {
          want(null); // Trying again won't help. The next change or open does.
        }
        return;
      }
      if (wanted?.name === request.name) want(null);
      if (!isOurs) set({ notice: failed("open") });
      // The open file, looked at again after a lost connection.
      else if (reason === "missing") lost({ kind: "removed" });
      else if (reason === "invalid") lost({ kind: "broken", problems });
      else set({ notice: failed("open") });
      next();
    }

    return {
      connection: "connecting",
      engine: "loading",
      files: null,
      name: null,
      file: null,
      solids: null,
      isBuilding: false,
      problems: [],
      saved: true,
      stuck: false,
      opening: null,
      notice: null,

      connect() {
        let retry: ReturnType<typeof setTimeout> | undefined;

        function start() {
          const current = new WebSocket(url());
          current.binaryType = "arraybuffer";
          socket = current;
          current.addEventListener("open", () => {
            set({ connection: "connected" });
            // The open file may have changed in the meantime.
            const { name } = get();
            if (name && !wanted) want({ name });
            if (waiting) send(waiting);
            else next();
          });
          current.addEventListener("message", ({ data }) => {
            // The server and these types come from the same schema.
            if (data instanceof ArrayBuffer) {
              receiveSolids(readShapes(data));
              return;
            }
            const message: ServerMessage = JSON.parse(data);
            receive(message);
          });
          current.addEventListener("close", () => {
            for (const id of measuring.keys()) finishMeasuring(id, null);
            if (socket !== current) return;
            set({ connection: "lost" });
            retry = setTimeout(start, RECONNECT_AFTER);
          });
        }

        start();
        return () => {
          clearTimeout(retry);
          clearTimeout(saveAgain);
          const current = socket;
          socket = null;
          current?.close();
          set({ connection: "lost" });
        };
      },

      open(name, { discard } = { discard: false }) {
        want({ name, discard });
        if (discard && isSaving()) {
          // Its reply no longer matters.
          waiting = null;
          unsent = true;
        }
        next();
      },

      create(name, contents) {
        want({ name, contents });
        next();
      },

      change(file) {
        if (!get().name) throw new Error("Open a file before changing it.");
        unsent = file !== onDisk || isSaving();
        set({ file, saved: !unsent });
        next();
      },

      dismissNotice() {
        set({ notice: null });
      },

      measure(items) {
        const { solids, connection } = get();
        if (!solids || connection !== "connected") return Promise.resolve(null);
        const { name, revision: built } = solids;
        const message: Measure = { kind: "measure", id: ++lastId, name, revision: built, items };
        socket?.send(JSON.stringify(message));
        return new Promise((resolve) => {
          measuring.set(message.id, resolve);
        });
      },
    };
  };
}

/** A separate store, for tests. */
export const createServerStore = (url: string) => createStore(serverState(() => url));

/** The page's connection to the local server, and the open file. */
export const useServer = create(serverState(() => `ws://${window.location.host}/ws`));
