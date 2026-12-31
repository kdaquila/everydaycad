#!/usr/bin/env node
/** What `npx everydaycad` runs. Plain JavaScript, for the reason in `check-node.js`. */

import { isNodeNewEnough } from "./check-node.js";

// From `dist`, where this ends up in the package.
if (isNodeNewEnough(new URL("../package.json", import.meta.url))) void import("./main.ts");
