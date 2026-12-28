import { expect, test } from "vite-plus/test";

import { useServer } from "@/server/store";

import { followAddress } from "./address";
import { openForTest } from "./openForTest";

const addressNow = () => window.location.href.slice(window.location.origin.length);

test("the address follows the open file, and forgets one that couldn't be opened", () => {
  const asked: string[] = [];
  useServer.setState({ open: (name) => asked.push(name) });
  const name = "missing.ecad.json";
  window.location.hash = `#file=${name}`;

  followAddress();
  expect(asked).toEqual([name]);
  // The folder is known before the file is there.
  useServer.setState({ folder: "1a2b", opening: name });
  expect(addressNow()).toBe(`/?folder=1a2b#file=${name}`);
  useServer.setState({ opening: null });
  useServer.setState({ notice: { kind: "failed", doing: "open", name, problems: [] } });
  expect(window.location.hash).toBe("");

  openForTest();
  expect(addressNow()).toBe("/?folder=folder#file=test.ecad.json");
});
