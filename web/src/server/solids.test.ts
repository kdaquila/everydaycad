import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { messageForTest, solidForTest } from "@/model/solidForTest";

import type { ServerMessage, Thing } from "./messages";
import { createServerStore } from "./store";

/** Stands in for the server, whose own tests cover building and measuring. */
class FakeSocket extends EventTarget {
  static last: FakeSocket;
  sent: { kind: string; id: number }[] = [];
  constructor() {
    super();
    FakeSocket.last = this;
  }
  send(text: string) {
    this.sent.push(JSON.parse(text));
  }
  close() {
    this.dispatchEvent(new Event("close"));
  }
  hear(data: ServerMessage | ArrayBuffer) {
    const isBinary = data instanceof ArrayBuffer;
    this.dispatchEvent(
      new MessageEvent("message", { data: isBinary ? data : JSON.stringify(data) }),
    );
  }
}

const file = { version: 1, variables: [], documents: [] } as const;
const things: [Thing, Thing] = [
  { kind: "face", part: "plate", name: "plate/top" },
  { kind: "face", part: "plate", name: "plate/bottom" },
];
let store: ReturnType<typeof createServerStore>;
let disconnect: () => void;
const socket = () => FakeSocket.last;
const lastId = () => socket().sent.at(-1)!.id;

function openFile(name: string) {
  store.getState().open(name);
  const opened = { file: { ...file, variables: [], documents: [] }, problems: [], revision: "r1" };
  socket().hear({ kind: "opened", reply_to: lastId(), name, ...opened });
}

beforeEach(() => {
  vi.stubGlobal("WebSocket", FakeSocket);
  store = createServerStore("ws://test");
  disconnect = store.getState().connect();
  socket().dispatchEvent(new Event("open"));
  socket().hear({ kind: "files", folder: "home", names: [] });
  openFile("a.ecad.json");
});
afterEach(() => {
  disconnect();
  vi.unstubAllGlobals();
});

test("solids are shown until another file is opened, and late ones are ignored", () => {
  const message = messageForTest(solidForTest());
  expect(store.getState().isBuilding).toBe(true);
  socket().hear(message);
  expect(store.getState().solids?.parts[0]?.id).toBe("plate");
  expect(store.getState().isBuilding).toBe(false);
  openFile("b.ecad.json");
  expect(store.getState().solids).toBeNull();
  socket().hear(message);
  expect(store.getState().solids).toBeNull();
});

test("a measurement goes to whoever asked for it, and is given up when the connection is lost", async () => {
  socket().hear(messageForTest(solidForTest()));
  const first = store.getState().measure(things);
  const firstId = lastId();
  const second = store.getState().measure(things);
  socket().hear({ kind: "measured", reply_to: lastId(), distance: 2 });
  socket().hear({ kind: "measured", reply_to: firstId, distance: 1 });
  expect([(await first)?.distance, (await second)?.distance]).toEqual([1, 2]);

  const third = store.getState().measure(things);
  socket().close();
  expect(await third).toBeNull();
});
