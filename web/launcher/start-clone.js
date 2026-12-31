/** What `npm start` runs. Plain JavaScript, for the reason in `check-node.js`. */

import { isNodeNewEnough } from "./check-node.js";

if (isNodeNewEnough(new URL("../../package.json", import.meta.url))) void import("../start.ts");
