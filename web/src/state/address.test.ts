import { expect, test } from "vite-plus/test";

import { useServer } from "@/server/store";

import { followAddress } from "./address";
import { openForTest } from "./openForTest";

test("the address follows the open file, and forgets one that couldn't be opened", () => {
  const asked: string[] = [];
  useServer.setState({ open: (name) => asked.push(name) });
  const name = "missing.ecad.json";
  window.location.hash = `#file=${name}`;

  followAddress();
  expect(asked).toEqual([name]);
  useServer.setState({ notice: { kind: "failed", doing: "open", name, problems: [] } });
  expect(window.location.hash).toBe("");

  openForTest();
  expect(window.location.hash).toBe("#file=test.ecad.json");
});
