// @vitest-environment node

import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { messageForTest, solidForTest } from "@/model/solidForTest";

import { version } from "../../../package.json";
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

const file = { version: 2, variables: [], documents: [] } as const;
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
  const at = { folder: "home", called: "home", path: "/home" };
  socket().hear({ kind: "files", release: version, ...at, names: [] });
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

test("a problem that comes or goes is shown, even if the file is the same", () => {
  const solid = solidForTest();
  socket().hear(messageForTest(solid));
  const { solids } = store.getState();
  socket().hear(messageForTest(solid));
  expect(store.getState().solids).toBe(solids);
  const problem = { where: "documents/d/steps/motor/file", message: "It isn't there." };
  socket().hear(messageForTest(solid, [problem]));
  expect(store.getState().solids?.problems).toEqual([problem]);
  socket().hear(messageForTest(solid));
  expect(store.getState().solids?.problems).toEqual([]);
});

test("a version that isn't saved goes to whoever asked, and never to what is saved", async () => {
  socket().hear(messageForTest(solidForTest()));
  const saved = store.getState().solids;
  const first = store.getState().showPreview({ ...file, variables: [], documents: [] });
  expect(socket().sent.at(-1)).toMatchObject({ kind: "preview", name: "a.ecad.json" });
  socket().hear(messageForTest(solidForTest(), [], undefined, lastId()));
  const solids = await first;
  expect(solids).toMatchObject({ parts: [{ id: "plate" }] });
  expect(store.getState().solids).toBe(saved);

  const second = store.getState().showPreview({ ...file, variables: [], documents: [] });
  socket().hear({ kind: "previewed", reply_to: lastId(), problem: "It crashed." });
  expect(await second).toBe("It crashed.");
  const third = store.getState().showPreview({ ...file, variables: [], documents: [] });
  socket().close();
  expect(await third).toBeNull();
  expect(await store.getState().showPreview({ ...file, variables: [], documents: [] })).toBeNull();
});

test("a preview that fails says so before its answer is there", async () => {
  const onFailing = vi.fn<() => void>();
  const answer = store
    .getState()
    .showPreview({ ...file, variables: [], documents: [] }, "soft", onFailing);
  const id = lastId();
  socket().hear({ kind: "failing", reply_to: id + 1 });
  expect(onFailing).not.toHaveBeenCalled();
  socket().hear({ kind: "failing", reply_to: id });
  expect(onFailing).toHaveBeenCalledOnce();
  socket().hear(messageForTest(solidForTest(), [], undefined, id));
  expect(await answer).toMatchObject({ parts: [{ id: "plate" }] });
  socket().hear({ kind: "failing", reply_to: id });
  expect(onFailing).toHaveBeenCalledOnce();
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

const document = (id: string, name: string) => ({ id, name, parts: [], steps: [], joints: [] });

test("after an update, new ids are still taken over, so the next save is about the right things", () => {
  const saves = () => socket().sent.filter(({ kind }) => kind === "save");
  socket().hear({
    kind: "files",
    release: "99.0",
    folder: "home",
    called: "",
    path: "",
    names: [],
  });
  store.getState().change({ ...file, variables: [], documents: [document("lid", "Mine")] });
  store.getState().change({ ...file, variables: [], documents: [document("lid", "Newer")] });
  expect(saves()).toHaveLength(1);
  const renamed = [{ where: ["documents", "lid"], id: "lid-2" }];
  const theirs = { ...file, variables: [], documents: [document("lid", "Theirs")] };
  const reply = { name: "a.ecad.json", revision: "r2", problems: [], file: theirs, renamed };
  socket().hear({ kind: "saved", reply_to: lastId(), ...reply });

  expect(saves()).toHaveLength(2);
  expect(saves()[1]).toMatchObject({
    base: { documents: [{ id: "lid-2", name: "Mine" }] },
    file: { documents: [{ id: "lid-2", name: "Newer" }] },
  });
  socket().hear({ kind: "saved", reply_to: lastId(), ...reply, renamed: [] });
  expect(store.getState().file?.documents).toMatchObject([{ id: "lid-2", name: "Newer" }]);
});
