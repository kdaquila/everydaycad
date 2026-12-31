import type { Problem } from "@/server/messages";
import { useServer } from "@/server/store";

/* What was wrong already when a panel opened. Whatever comes to that since is because of the panel. */

let known: ReadonlySet<string> | undefined;

const placesOf = (problems: Problem[] = []) => new Set(problems.map(({ where }) => where));

/** Called when a panel opens, and without any problems when it closes. */
export const notePanel = (problems?: Problem[]) => {
  known = problems && placesOf(problems);
};

/** Where those are. */
export const knownBefore = () => known ?? placesOf(useServer.getState().solids?.problems);
