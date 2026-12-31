/**
 * Whether this Node is new enough, which is asked before anything else is loaded. Otherwise an old
 * one stops with an error about whatever it doesn't know yet. So this file, and the two that use
 * it, have to stay plain JavaScript that an old Node can read too.
 */

import { readFileSync } from "node:fs";

/** Which one is needed is only in `package.json`, as `>=` and one number. If not, it says so. */
export function isNodeNewEnough(packageJson) {
  const needed = JSON.parse(readFileSync(packageJson, "utf8")).engines.node.replace(">=", "");
  if (parseInt(process.versions.node, 10) >= Number(needed)) return true;
  console.error(
    `EverydayCAD needs Node ${needed} or newer, and this is Node ${process.versions.node}.\n` +
      "Get a newer one at https://nodejs.org, then open a new terminal and start again.",
  );
  process.exitCode = 1;
  return false;
}
