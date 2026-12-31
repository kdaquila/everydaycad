import { rememberClick } from "@/model/lastClick";
import { refreshSelection } from "@/model/selection";
import type { StepAt } from "@/server/messages";
import type { Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { currentDocument, useFile } from "@/state/file";
import { say } from "@/state/window";

import { type Earlier, needsAll, onNeedsAll, useEarlier } from "./leftOut";
import { useHiding } from "./state";
import { lastShown, stillLeftOut } from "./steps";

/* Gets the parts without their last steps from the engine, whenever that or the file changes. */

/** What was asked for each part, and of which solids. */
const asked = new Map<string, { solids: Solids; at: StepAt }>();

const isAt = (a: StepAt | undefined, b: StepAt | undefined) =>
  a?.document === b?.document && a?.step === b?.step;

function put(part: string, earlier: Earlier) {
  useEarlier.setState(({ parts }) => ({ parts: new Map(parts).set(part, earlier) }));
}

async function ask(part: string, at: StepAt, solids: Solids) {
  const before = asked.get(part);
  if (before?.solids === solids && isAt(before.at, at)) return;
  const mine = { solids, at };
  asked.set(part, mine);
  const answer = await useServer.getState().showAfter(at);
  if (asked.get(part) !== mine) return;
  if (answer === null) {
    // The file has changed since, or the connection is gone. What comes of that asks again.
    asked.delete(part);
  } else if (typeof answer === "string") {
    say(answer);
    const until = new Map(useHiding.getState().until);
    until.delete(part);
    useHiding.setState({ until });
  } else put(part, { at, solid: answer.parts.find(({ id }) => id === part) });
}

function keepUp() {
  const { until } = useHiding.getState();
  const { parts } = useEarlier.getState();
  const document = currentDocument();
  const wanted = new Map([...until].filter(([, { documentId }]) => documentId === document?.id));
  for (const part of asked.keys()) if (!wanted.has(part)) asked.delete(part);
  const left = [...parts].filter(([part]) => wanted.has(part));
  if (left.length < parts.size) useEarlier.setState({ parts: new Map(left) });
  const { solids, connection } = useServer.getState();
  // Nobody sees them while a tool is open.
  if (!document || !wanted.size || needsAll()) return;
  for (const [part, out] of wanted) {
    const step = lastShown(document, part, out);
    if (step === undefined) {
      asked.delete(part);
      const now = useEarlier.getState().parts.get(part);
      if (!now || now.at) put(part, {});
    } else if (solids && connection === "connected")
      void ask(part, { document: document.id, step }, solids);
  }
}

/** With a new step, or without the one that was left out first. */
function settle() {
  const { file } = useServer.getState();
  const { until } = useHiding.getState();
  if (!file || !until.size || needsAll()) return;
  const left = stillLeftOut(file, until);
  if (left !== until) useHiding.setState({ until: left });
}

/** Called once, when the app starts. */
export function keepUpWithLeftOut() {
  useHiding.subscribe((now, before) => {
    if (now.until !== before.until) keepUp();
  });
  useServer.subscribe((now, before) => {
    if (now.file !== before.file) settle();
    if (
      now.solids !== before.solids ||
      now.file !== before.file ||
      now.connection !== before.connection
    )
      keepUp();
  });
  useFile.subscribe((now, before) => {
    if (now.currentId !== before.currentId) keepUp();
  });
  useEarlier.subscribe(() => {
    if (needsAll()) return;
    refreshSelection();
    // It can be on what has just gone.
    rememberClick(null);
  });
  onNeedsAll(() => {
    if (!useHiding.getState().until.size) return;
    refreshSelection();
    // A tool that gives up what it made does that right after it closes.
    queueMicrotask(() => {
      settle();
      keepUp();
    });
  });
}
