import { create } from "zustand";
import { createStore, type StateCreator } from "zustand/vanilla";

import type { EcadFile } from "../format";
import type { Engine, Open, PageMessage, Problem, Save, ServerMessage } from "./messages";

/** Something the user should hear about. */
export type Notice =
  /** Something else changed the file, so your version is now in its own file, and open. */
  | { kind: "kept-copy"; original: string; copy: string }
  /** The file on disk can't be opened any more. The page still has the last good version. */
  | { kind: "broken"; problems: Problem[] }
  /** The file was deleted or renamed. The next change saves it again. */
  | { kind: "removed" }
  /** Opening or saving didn't work. */
  | { kind: "failed"; problems: Problem[] };

export interface ServerState {
  connection: "connecting" | "connected" | "lost";
  engine: Engine["status"];
  /** The files in the folder. */
  files: string[];
  /** The open file's name. */
  name: string | null;
  file: EcadFile | null;
  /** What doesn't make sense in the file, as of the last time it was opened or saved. */
  problems: Problem[];
  /** Whether everything is on disk. */
  saved: boolean;
  notice: Notice | null;

  /** Connect, and keep reconnecting. Call once. Returns a way to stop. */
  connect: () => () => void;
  /** Open a file, after saving the current one. */
  open: (name: string) => void;
  /** Replace the open file's contents and save it. */
  change: (file: EcadFile) => void;
  dismissNotice: () => void;
}

const RETRY_AFTER = 1000; // milliseconds

/**
 * One request is under way at a time. Changes made meanwhile are saved together
 * afterwards, so quick changes never race each other.
 */
function serverState(url: () => string): StateCreator<ServerState> {
  return (set, get) => {
    let socket: WebSocket | null = null;
    let lastId = 0;
    /** The request under way. Sent again after a lost connection. */
    let waiting: Open | Save | null = null;
    /** The file to open next. */
    let wanted: string | null = null;
    /** What the server last said is on disk, and the contents that go with it. */
    let revision: string | undefined;
    let onDisk: EcadFile | null = null;

    function send(message: PageMessage) {
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
    }

    /** Send the next request, if there is one. */
    function next() {
      const { name, file, connection } = get();
      if (waiting || connection !== "connected") return;
      if (name && file && file !== onDisk) {
        waiting = { kind: "save", id: ++lastId, name, file, ...(revision && { revision }) };
      } else if (wanted) {
        waiting = { kind: "open", id: ++lastId, name: wanted };
      }
      if (waiting) send(waiting);
    }

    function show(contents: { revision: string; file: EcadFile; problems: Problem[] }) {
      revision = contents.revision;
      onDisk = contents.file;
      set({ file: onDisk, problems: contents.problems, saved: true });
    }

    /** The problem is over. A kept copy stays news until it is dismissed. */
    function clearNotice() {
      if (get().notice?.kind !== "kept-copy") set({ notice: null });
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
          // With changes of our own, the next save finds out and keeps both.
          if (message.name === get().name && get().saved) {
            show(message);
            clearNotice();
          }
          return;
        case "broken":
          if (message.name === get().name) {
            set({ notice: { kind: "broken", problems: message.problems } });
          }
          return;
        case "removed":
          if (message.name === get().name) set({ notice: { kind: "removed" } });
          return;
        default:
          if (!waiting || message.reply_to !== waiting.id) return;
          receiveReply(message, waiting);
      }
    }

    function receiveReply(
      reply: Extract<ServerMessage, { reply_to?: number }>,
      request: Open | Save,
    ) {
      waiting = null;
      if (reply.kind === "failed") {
        // Not tried again by itself. The next change or open does that.
        wanted = null;
        set({ notice: { kind: "failed", problems: reply.problems } });
        return;
      }
      if (reply.kind === "opened") {
        // If something was changed since asking, save that first and ask again.
        if (get().saved) {
          const same = reply.name === get().name && reply.revision === revision;
          if (!same) {
            set({ name: reply.name, notice: null });
            show(reply);
          }
          if (wanted === reply.name) wanted = null;
        }
      } else if (request.kind === "save") {
        revision = reply.revision;
        onDisk = request.file;
        set({ problems: reply.problems, saved: get().file === onDisk });
        if (reply.kind === "conflict") {
          const notice = { kind: "kept-copy", original: reply.name, copy: reply.kept_as } as const;
          set({ name: reply.kept_as, notice });
          if (wanted === reply.name) wanted = reply.kept_as;
        } else {
          clearNotice();
        }
      }
      next();
    }

    return {
      connection: "connecting",
      engine: "loading",
      files: [],
      name: null,
      file: null,
      problems: [],
      saved: true,
      notice: null,

      connect() {
        let retry: ReturnType<typeof setTimeout> | undefined;

        function start() {
          const current = new WebSocket(url());
          current.binaryType = "arraybuffer"; // For large shapes, later.
          socket = current;
          current.addEventListener("open", () => {
            set({ connection: "connected" });
            // The open file may have changed in the meantime.
            wanted ??= get().name;
            if (waiting) send(waiting);
            else next();
          });
          current.addEventListener("message", ({ data }) => {
            // The server and these types come from the same schema.
            if (typeof data !== "string") return;
            const message: ServerMessage = JSON.parse(data);
            receive(message);
          });
          current.addEventListener("close", () => {
            if (socket !== current) return;
            set({ connection: "lost" });
            retry = setTimeout(start, RETRY_AFTER);
          });
        }

        start();
        return () => {
          clearTimeout(retry);
          const current = socket;
          socket = null;
          current?.close();
          set({ connection: "lost" });
        };
      },

      open(name) {
        wanted = name;
        next();
      },

      change(file) {
        if (!get().name) throw new Error("Open a file before changing it.");
        set({ file, saved: file === onDisk && waiting?.kind !== "save" });
        next();
      },

      dismissNotice() {
        set({ notice: null });
      },
    };
  };
}

/** A separate store, for tests. */
export const createServerStore = (url: string) => createStore(serverState(() => url));

/** The page's connection to the local server, and the open file. */
export const useServer = create(serverState(() => `ws://${window.location.host}/ws`));
