import { DisplayMenu } from "./DisplayMenu";
import { ViewMenu } from "./ViewMenu";

export const ViewBar = () => (
  <div role="toolbar" aria-label="View" className="flex gap-2">
    <ViewMenu />
    <DisplayMenu />
  </div>
);
