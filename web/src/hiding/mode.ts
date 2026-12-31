import { baseDocument } from "@/saving/made";
import { isPanelOpen, mustWait } from "@/saving/panels";
import { listed, namesOf } from "@/deleting/words";
import { rememberClick, useLastClick } from "@/model/lastClick";
import { AXIS_NAMES, isOrigin, ORIGIN_NAMES, originName, originThing } from "@/model/origin";
import { hover, isIn, isSame, type Picked, useSelection } from "@/model/selection";
import { whyNotWhileRendering } from "@/render/state";
import { usedUp, wholeOf } from "@/state/combining";
import * as files from "@/state/file";
import { say } from "@/state/window";

import {
  type Eyes,
  eyesNow,
  hasEye,
  hidesAlone,
  homeOfThing,
  isGone,
  isOff,
  switchOf,
  turnOn,
  whyNotStep,
} from "./eyes";
import { needsAll } from "./leftOut";
import { partsAtWork } from "./look";
import { pointAt } from "./pointed";
import { type Eye, eyeKey, type Kind, useHiding } from "./state";
import { isShaping, shapingIn } from "./steps";

/*
 * Hiding parts, sketches, planes, axes, points and coordinate systems, to get at what is behind them. And
 * leaving out a step of a part with all later ones, to see the part as it was before that.
 * Nothing here ever changes the file.
 */

const partsNow = () => files.currentDocument()?.parts ?? [];
const stepsNow = () => files.currentDocument()?.steps ?? [];
const partThing = (part: string): Picked => ({ kind: "part", part, name: "" });
/** All in the open document that can be hidden alone, apart from the parts. */
const stepThings = () =>
  stepsNow().flatMap((step): Picked[] =>
    hidesAlone(step) ? [{ kind: "step", part: step.part ?? "", name: step.id }] : [],
  );

const isShapingStep = ({ kind, name }: Picked) =>
  kind === "step" && isShaping(stepsNow().find(({ id }) => id === name));

/** What has an eye of its own. Anything else, such as a face, goes by its part. */
function withEye(things: Picked[]) {
  const steps = new Map(stepsNow().map((step) => [step.id, step]));
  const found: Picked[] = [];
  for (const thing of things) {
    const isOwn = isOrigin(thing) || (thing.kind === "step" && hasEye(steps.get(thing.name)));
    const own = isOwn ? thing : thing.part ? partThing(thing.part) : undefined;
    if (own && !isIn(found, own)) found.push(own);
  }
  return found;
}
const chosen = () => withEye(useSelection.getState().selected);

function names(things: Picked[]) {
  const document = files.currentDocument();
  return listed(
    things.map((thing) =>
      isOrigin(thing)
        ? originName(thing.name)
        : thing.kind === "part"
          ? namesOf([thing.part], document?.parts ?? [])[0]!
          : namesOf([thing.name], document?.steps ?? [])[0]!,
    ),
  );
}

// Changing it

/** What is hidden, the eyes and the switches, while they are being changed. */
class Change {
  readonly hidden = new Set(useHiding.getState().hidden);
  readonly eyes = new Map(useHiding.getState().eyes);
  readonly off = new Set(useHiding.getState().off);
  readonly until = new Map(useHiding.getState().until);
  readonly now = eyesNow();
  readonly documentId = files.currentDocument()?.id ?? "";

  private put(key: string, eye: Eye | undefined) {
    if (eye) this.eyes.set(key, eye);
    else this.eyes.delete(key);
  }

  /** Opens or closes the eye of one thing. One that is as it is at first has nothing noted down. */
  turn(thing: Picked, isOn: boolean) {
    const { kind, part, name } = thing;
    if (kind === "part") this.turnPart(part, isOn);
    else if (kind === "origin") {
      const isAsAtFirst = AXIS_NAMES.includes(name) === isOn;
      this.put(name, isAsAtFirst ? undefined : isOn ? "shown" : "hidden");
    } else if (isShapingStep(thing)) this.turnStep(part, name, isOn);
    else {
      const isAsAtFirst = this.now.atFirst.has(name) !== isOn;
      const isAlone = isOn && this.isGone(homeOfThing(thing, this.now));
      const eye = isAlone ? "alone" : isAsAtFirst ? undefined : isOn ? "shown" : "hidden";
      this.put(eyeKey(this.documentId, name), eye);
    }
  }

  /** Shows a part up to this step, or only up to the one before it. */
  private turnStep(part: string, id: string, isOn: boolean) {
    const document = files.currentDocument();
    if (!document) return;
    const steps = shapingIn(document, part);
    const out = this.until.get(part);
    const now = out ? steps.indexOf(out.step) : steps.length;
    const at = steps.indexOf(id);
    const next = isOn ? Math.max(now, at + 1) : Math.min(now, at);
    const step = steps[next];
    // What the open tool has made so far still counts as new once that is closed.
    const known = shapingIn(baseDocument() ?? document, part);
    if (step === undefined) this.until.delete(part);
    else this.until.set(part, { documentId: this.documentId, step, known });
  }

  private isGone(part: string) {
    const document = files.currentDocument();
    return part !== "" && document !== undefined && this.hidden.has(wholeOf(document, part));
  }

  private turnPart(id: string, isOn: boolean) {
    if (isOn) this.hidden.delete(id);
    else this.hidden.add(id);
    this.settle(id);
  }

  /** What showed alone goes along with its part from now on. */
  private settle(id: string) {
    const document = files.currentDocument();
    for (const thing of stepThings()) {
      const { name } = thing;
      const [key, part] = [eyeKey(this.documentId, name), homeOfThing(thing, this.now)];
      if (!document || !part || wholeOf(document, part) !== id) continue;
      if (this.eyes.get(key) === "alone")
        this.put(key, this.now.atFirst.has(name) ? "shown" : undefined);
    }
  }

  showSteps() {
    for (const [part, { documentId }] of this.until)
      if (documentId === this.documentId) this.until.delete(part);
  }

  /** Whether it comes to something else than there is. */
  isNew() {
    const { hidden, eyes } = useHiding.getState();
    return (
      hidden.size !== this.hidden.size ||
      eyes.size !== this.eyes.size ||
      [...this.hidden].some((id) => !hidden.has(id)) ||
      [...this.eyes].some(([key, eye]) => eyes.get(key) !== eye)
    );
  }

  /** `asked` is what someone wants gone, also if some of it was hidden and only showed as it is selected. */
  keep(asked: Picked[] = []) {
    const was = eyesNow();
    useHiding.setState({
      hidden: this.hidden,
      eyes: this.eyes,
      off: this.off,
      until: this.until,
    });
    // The mouse can still be on the row, and would keep it in the view.
    pointAt(undefined);
    letGo(was, eyesNow(), asked);
  }
}

/** What is selected and can't be seen any more would only get in the way of the next tool. */
function letGo(was: Eyes, now: Eyes, asked: Picked[]) {
  const steps = new Map(stepsNow().map((step) => [step.id, step]));
  const atWork = partsAtWork();
  /** With all bodies switched off, what a tool works on still shows. */
  const isBodyOut = (part: string, { hidden, off }: Eyes) =>
    hidden.has(part) || (off.has("bodies") && !atWork.has(part));
  const isLost = (thing: Picked) => {
    const { kind, part, name } = thing;
    const isOwn = isOrigin(thing) || (kind === "step" && hasEye(steps.get(name)));
    if (!isOwn) return part !== "" && isBodyOut(part, now) && !isBodyOut(part, was);
    const home = homeOfThing(thing, now);
    const isHome = now.hidden.has(home) && !was.hidden.has(home);
    return isGone(thing, now) && (isHome || !isGone(thing, was) || isIn(asked, thing));
  };
  const { selected, hovered } = useSelection.getState();
  const left = selected.filter((thing) => !isLost(thing));
  if (left.length < selected.length) useSelection.setState({ selected: left });
  if (hovered && isLost(hovered)) hover(null);
  const { clicked } = useLastClick.getState();
  if (clicked && isLost(clicked.spotted.thing)) rememberClick(null);
}

// One thing, or a few

/** The open sketch always shows. */
const isOpenSketch = ({ kind, name }: Picked, { open } = eyesNow()) =>
  kind === "step" && name === open;

/** Whether all these are out of the view, by their eyes or a switch. The open sketch doesn't count, beside others. */
export function areHidden(things = chosen(), now = eyesNow()) {
  const others = things.filter((thing) => !isOpenSketch(thing, now));
  return others.length > 0 && others.every((thing) => isGone(thing, now));
}

/** Which switch to turn on first, as the eyes of what it hides do nothing that anyone could see. */
function whyNotSeen(things: Picked[], now = eyesNow()) {
  const kinds = things.map((thing) => switchOf(thing, now));
  // The row of the reference geometry has sketches in it too, and its eye still counts for the others.
  return kinds.every(Boolean) ? turnOn(kinds[0]) : undefined;
}

const SELECT = "Select a part, step, sketch, plane, axis or point first.";

/** Why these can't be hidden, or be shown again. */
export function whyNotHide(things = chosen()) {
  const document = files.currentDocument();
  if (!document) return files.whyNoDocument();
  if (!things.length) return SELECT;
  if (things.every((thing) => isOpenSketch(thing)))
    return "The open sketch always shows. Finish it first.";
  const now = eyesNow();
  const used = usedUp(document);
  const piece = things.find(({ kind, part }) => kind === "part" && used.has(part))?.part;
  if (piece !== undefined) {
    const [own, whole] = [piece, wholeOf(document, piece)].map((id) => names([partThing(id)]));
    return `${own} is a piece of ${whole} now. Hide or show that instead.`;
  }
  return whyNotSeen(things) ?? things.map((thing) => whyNotStep(thing, now)).find(Boolean);
}

/** Hides these, or shows them if all of them are hidden. */
export function switchHidden(asked = chosen()) {
  const problem = whyNotHide(asked);
  if (problem) {
    say(problem);
    return;
  }
  const things = asked.filter((thing) => !isOpenSketch(thing));
  const isOn = areHidden(things);
  const atWork = partsAtWork();
  const isBusy = !isOn && things.some(({ kind, part }) => kind === "part" && atWork.has(part));
  if (isBusy && isPanelOpen() && mustWait(() => switchHidden(asked))) return;
  const change = new Change();
  // The parts first, as what is in them goes by that.
  for (const thing of things.toSorted(
    (a, b) => Number(b.kind === "part") - Number(a.kind === "part"),
  ))
    change.turn(thing, isOn);
  change.keep(isOn ? [] : things);
  const steps = things.filter(isShapingStep);
  if (steps.length && needsAll()) {
    say("The open tool needs all steps. This counts once it is closed.");
    return;
  }
  // The view says itself which steps are left out.
  const others = things.filter((thing) => !steps.includes(thing));
  const one = others.length === 1;
  say(
    isOn || !others.length
      ? ""
      : `${names(others)} ${one ? "is" : "are"} hidden. The eye in the Outline shows ${one ? "it" : "them"} again.`,
  );
}

/** Shows all steps of the parts of this document again, and leaves everything else as it is. */
export function showAllSteps() {
  const change = new Change();
  change.showSteps();
  change.keep();
}

/** For the eyes in the list, which aren't commands of their own. */
export const whyNotSwitch = (things: Picked[]) =>
  whyNotWhileRendering({ id: "hidePart", menu: "View" }) ?? whyNotHide(things);

// The three axes, which the view options have a switch for

const AXES = AXIS_NAMES.map(originThing);

export const areAxesShown = () => AXES.some((axis) => !isOff(axis, eyesNow()));

export function switchAxes() {
  const isOn = !areAxesShown();
  const change = new Change();
  for (const axis of AXES) change.turn(axis, isOn);
  change.keep();
}

/** All three go by the switch of their kind first. Its line is right beside this one. */
export const whyNotAxes = () =>
  useHiding.getState().off.has("reference") ? "Turn on Reference geometry first." : undefined;

// Whole kinds, which have a switch there too

export const isKindShown = (kind: Kind) => !useHiding.getState().off.has(kind);

/** Hides all of a kind, or brings it back as the eyes have it. */
export function switchKind(kind: Kind) {
  const change = new Change();
  if (!change.off.delete(kind)) change.off.add(kind);
  const ofKind = [...stepThings(), ...ORIGIN_NAMES.map(originThing)].filter(
    (thing) => switchOf(thing, { ...change.now, off: new Set([kind]) }) !== undefined,
  );
  change.keep(ofKind);
}

// The others

/** What shows alone: what is selected, and what the open tool or sketch works on. */
function wanted() {
  const document = files.currentDocument();
  if (!document) return [];
  const { open } = eyesNow();
  const whole = ({ part }: Picked) => partThing(wholeOf(document, part));
  const things = [
    ...chosen().map((thing) =>
      thing.kind === "part" || isShapingStep(thing) ? whole(thing) : thing,
    ),
    ...[...partsAtWork()].map((part) => whole(partThing(part))),
    ...stepThings().filter(({ name }) => name === open),
  ];
  return things.filter(
    (thing, index) =>
      things.findIndex((each) => isSame(each, thing)) === index &&
      !(thing.kind === "part" && usedUp(document).has(thing.part)),
  );
}

/** What there is once only these show. What is in a part that shows, and the other documents, stay. */
function withOnly(keep: Picked[]) {
  const document = files.currentDocument();
  const change = new Change();
  if (!document) return change;
  const used = usedUp(document);
  for (const { id } of partsNow())
    if (!used.has(id)) change.turn(partThing(id), isIn(keep, partThing(id)));
  for (const thing of stepThings()) {
    if (isIn(keep, thing)) change.turn(thing, true);
    else {
      const home = homeOfThing(thing, change.now);
      if (!partsNow().some(({ id }) => id === home)) change.turn(thing, false);
    }
  }
  for (const name of ORIGIN_NAMES) change.turn(originThing(name), isIn(keep, originThing(name)));
  return change;
}

export function whyNotHideOthers() {
  if (files.whyNoDocument()) return files.whyNoDocument();
  const keep = wanted();
  if (!keep.length) return SELECT;
  // What a tool works on shows anyway.
  const problem = whyNotSeen(chosen());
  if (problem) return problem;
  return withOnly(keep).isNew() ? undefined : "There's nothing else in the view.";
}

export function hideOthers() {
  const problem = whyNotHideOthers();
  if (problem) {
    say(problem);
    return;
  }
  const keep = wanted();
  withOnly(keep).keep();
  say(`Only ${names(keep)} ${keep.length === 1 ? "shows" : "show"} now.`);
}

// Everything

/** Everything of this document as it is at first. */
function asAtFirst() {
  const change = new Change();
  change.off.clear();
  change.showSteps();
  for (const { id } of partsNow()) change.hidden.delete(id);
  for (const key of change.eyes.keys())
    if (!key.includes("/") || key.startsWith(`${change.documentId}/`)) change.eyes.delete(key);
  return change;
}

export function whyNotShowAll() {
  const { document, hidden, eyes, off, leftOut } = eyesNow();
  if (!document) return files.whyNoDocument();
  return off.size || eyes.size || leftOut.size || partsNow().some(({ id }) => hidden.has(id))
    ? undefined
    : "Everything shows as it did at first.";
}

/** Shows every part of this document with all its steps, and every kind, and the rest as it was at first. */
export const showAll = () => asAtFirst().keep();
