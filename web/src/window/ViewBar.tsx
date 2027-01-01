import { KEEP_CLEAR } from "@/material/placing";

import { DisplayMenu } from "./DisplayMenu";
import { ViewMenu } from "./ViewMenu";

export const ViewBar = () => (
  <div role="toolbar" aria-label="View" className="flex gap-2" {...KEEP_CLEAR}>
    <ViewMenu />
    <DisplayMenu />
  </div>
);
