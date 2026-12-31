import { rememberClick } from "@/model/lastClick";
import { refreshSelection, useSelection } from "@/model/selection";
import type { StepAt } from "@/server/messages";
import type { Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { currentDocument, useFile } from "@/state/file";
import { say } from "@/state/window";

import { type Earlier, needsAll, onNeedsAll, useEarlier } from "./leftOut";
import { useHiding } from "./state";
import { isShaping, lastShown, leftOutIn, shapingIn, stillLeftOut } from "./steps";

/*
 * Gets the parts without their last steps from the engine, whenever that or the file changes. The engine
 * still has the solids, but drawing one with hundreds of faces takes it most of a second. So this asks
 * ahead for the steps that someone is likely to go to, and keeps what it got.
 */

/** How many of the nearest steps are asked for ahead. */
const NEAREST = 8;
/** An answer that takes longer than this, in milliseconds, says that the engine has no time to spare. */
const SLOW = 1500;
/** How long the mouse stays on a row before that counts, in milliseconds. */
const REST = 60;

type Answer = Awaited<ReturnType<ReturnType<typeof useServer.getState>["showAfter"]>>;

/** What the engine said about these solids, or is about to say, by document and step. */
let known: {
  solids?: Solids;
  answers: Map<string, { now?: Answer; coming: Promise<Answer> }>;
  /** Then nothing more is asked ahead, as whatever someone does next would have to wait for it. */
  isSlow?: boolean;
} = { answers: new Map() };

function answerTo({ document, step }: StepAt, solids: Solids) {
  if (known.solids !== solids) known = { solids, answers: new Map() };
  const { answers } = known;
  const key = `${document}/${step}`;
  const there = answers.get(key);
  if (there) return there;
  const started = performance.now();
  const coming = useServer.getState().showAfter({ document, step });
  const mine = known;
  const answer: { now?: Answer; coming: Promise<Answer> } = { coming };
  answers.set(key, answer);
  void coming.then((now) => {
    if (performance.now() - started > SLOW) mine.isSlow = true;
    // The file has changed since, or the connection is gone. What comes of that asks again.
    if (now === null) answers.delete(key);
    else answer.now = now;
  });
  return answer;
}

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
  const { now, coming } = answerTo(at, solids);
  const answer = now ?? (await coming);
  if (asked.get(part) !== mine) return;
  if (answer === null) asked.delete(part);
  else if (typeof answer === "string") {
    say(answer);
    const until = new Map(useHiding.getState().until);
    until.delete(part);
    useHiding.setState({ until });
  } else {
    put(part, { at, solid: answer.parts.find(({ id }) => id === part) });
    void askNearest(part, at, solids);
  }
}

/** Asks for the nearest steps, one by one, as long as nothing else happens. */
async function askNearest(part: string, at: StepAt, solids: Solids) {
  const document = currentDocument();
  if (document?.id !== at.document) return;
  const steps = shapingIn(document, part);
  const here = steps.indexOf(at.step);
  const nearest = Array.from({ length: NEAREST }, (_, index) =>
    index % 2 ? here - (index + 1) / 2 : here + index / 2 + 1,
  );
  for (const place of nearest) {
    const step = steps[place];
    const isStill = isAt(useEarlier.getState().parts.get(part)?.at, at);
    const now = useServer.getState();
    if (!isStill || now.solids !== solids || now.isBuilding || needsAll()) return;
    if (known.isSlow) return;
    // All of its steps are what there is already.
    if (step !== undefined && place < steps.length - 1)
      // oxlint-disable-next-line no-await-in-loop -- What someone does meanwhile goes first.
      await answerTo({ document: at.document, step }, solids).coming;
  }
}

/** Asks for what the eye of a step would show. */
function askAhead(id: string) {
  const document = currentDocument();
  const { solids, connection, isBuilding } = useServer.getState();
  const step = document?.steps.find((each) => each.id === id);
  if (!document || !solids || connection !== "connected" || isBuilding || needsAll()) return;
  if (!isShaping(step) || step?.part === undefined) return;
  if (known.solids === solids && known.isSlow) return;
  const steps = shapingIn(document, step.part);
  const isOut = leftOutIn(document, useHiding.getState().until).has(id);
  const place = steps.indexOf(id) - (isOut ? 0 : 1);
  const at = steps[place];
  if (at !== undefined && place < steps.length - 1)
    answerTo({ document: document.id, step: at }, solids);
}

let resting: ReturnType<typeof setTimeout> | undefined;

/** The mouse is on the row of this step, or has left it. */
export function restOn(id: string | undefined) {
  clearTimeout(resting);
  if (id !== undefined) resting = setTimeout(() => askAhead(id), REST);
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
  useSelection.subscribe(({ selected }, before) => {
    const [only, ...others] = selected;
    if (selected !== before.selected && only?.kind === "step" && !others.length)
      askAhead(only.name);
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
