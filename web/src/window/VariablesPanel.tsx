import { cn } from "cn";
import { type ChangeEvent, type FocusEvent, type KeyboardEvent, useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { commandOf, runCommand } from "@/commands/commands";
import type { Variable } from "@/format";
import { EmptyState } from "@/pieces/EmptyState";
import { Icon } from "@/pieces/Icon";
import { useClickSelects } from "@/pieces/NumberInput";
import type { Quantity } from "@/server/messages";
import { useServer } from "@/server/store";
import { toSize, usesOf, valueProblem } from "@/state/edits";
import { changeVariable, nameProblem, rowKey, useVariables } from "@/state/file";
import { removeVariable } from "@/state/window";
import { asLength, inWords, useWorkedOut } from "@/state/workOut";
import { Said } from "@/pieces/Said";
import { useLengths } from "@/units/now";
import { forFile, inField, isWithoutUnit, whyUnclear } from "@/units/typing";

/** Keeps what is typed when you leave it. If that can't be used, it stays there and says why. */
function Cell({
  label,
  value,
  check = () => undefined,
  onKeep,
  isSize,
  lines,
  className,
  ...props
}: {
  label: string;
  value: string;
  check?: (typed: string) => string | undefined;
  onKeep: (typed: string) => void;
  isSize?: boolean;
  /** For a text that can have several lines: whether all of them show, or just the first. */
  lines?: "all" | "first";
  placeholder?: string;
  title?: string;
  className?: string;
}) {
  const [typed, setTyped] = useState(value);
  const [lastValue, setLastValue] = useState(value);
  const [hasLeft, setLeft] = useState(false);
  const problemId = useId();

  // A change from elsewhere, such as undo, shows up here unless there is typing in the way.
  if (value !== lastValue) {
    setLastValue(value);
    if (typed === lastValue) setTyped(value);
  }
  // What was wrong can be put right elsewhere, but only leaving the cell keeps its text.
  const problem =
    hasLeft && typed !== value
      ? (check(typed) ?? "This can be used now. Click it and press Enter.")
      : undefined;

  const handlers = {
    onBlur({ currentTarget: field }: FocusEvent<HTMLElement>) {
      field.scrollTop = 0; // So that the first line shows.
      setLeft(true);
      if (typed === value || check(typed)) return;
      // The kept text may be tidier than what was typed, and it is what shows from now on.
      setTyped(value);
      if (typed.trim() !== value) onKeep(typed.trim());
    },
    onKeyDown(event: KeyboardEvent<HTMLElement>) {
      const isLine = lines && event.key === "Enter" && event.shiftKey;
      if (isLine || (event.key !== "Enter" && event.key !== "Escape")) return;
      event.preventDefault();
      event.currentTarget.blur();
    },
  };
  const sizeHandlers = useClickSelects(handlers);
  const Field = lines ? "textarea" : "input";
  return (
    <td className={cn("border-t border-raised", className)}>
      <Field
        aria-label={label}
        aria-invalid={Boolean(problem)}
        aria-describedby={problem && problemId}
        autoComplete="off"
        className={cn(
          "w-full px-2 placeholder:text-unavailable hover:bg-well focus:bg-input",
          lines && "block resize-none",
          lines === "first" && "overflow-hidden leading-(--spacing-control) whitespace-pre",
          lines === "all" ? "field-sizing-content max-h-40 min-h-control py-1.5" : "h-control",
        )}
        value={typed}
        onChange={(event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
          setTyped(event.target.value);
          setLeft(false);
        }}
        {...(isSize ? sizeHandlers : handlers)}
        {...props}
      />
      {problem && (
        <p id={problemId} className="px-2 pb-1.5 text-small text-error-text">
          <Said text={problem} />
        </p>
      )}
    </td>
  );
}

/** Waits for a mouse button that is down, as a row that moves away under it would lose the click. */
function onceReleased(action: () => void) {
  if (document.querySelector(":active"))
    window.addEventListener("pointerup", () => setTimeout(action), { once: true });
  else action();
}

const FIRST_LINE = "@max-lg:-order-1 @max-lg:border-t-0";

const usedIn = (uses: ReturnType<typeof usesOf>) =>
  uses.map(({ name, count }) => (count > 1 ? `${name} (${count})` : name)).join(", ");

function VariableRow({ variable, result }: { variable: Variable; result?: Quantity }) {
  const { name, value } = variable;
  // The browser has one kind of line break, and the file can have another.
  const description = variable.description?.replace(/\r\n?/g, "\n").trim() ?? "";
  const [isIn, setIn] = useState(false);
  const lengths = useLengths();
  // One without a unit stays without, such as how many there are of something.
  const isPlain = useServer(({ file }) => isWithoutUnit(variable, file));
  const inFile = (typed: string) => (isPlain ? typed : forFile(typed));
  const uses = useServer(({ file }) => (file ? usedIn(usesOf(file, name)) : ""));
  return (
    // In a narrow panel, each variable takes a few lines: its name and value, what it comes to, and
    // its description. In a very narrow one, the value has a line of its own.
    <tr
      onFocus={() => setIn(true)}
      onBlur={({ currentTarget: row, relatedTarget: next }) => {
        if (!row.contains(next)) onceReleased(() => setIn(row.contains(document.activeElement)));
      }}
      className="@max-lg:grid @max-lg:grid-cols-[1fr_1fr_auto] @max-[13rem]:grid-cols-[1fr_auto] @max-lg:border-t @max-lg:border-raised @max-lg:py-1"
    >
      <Cell
        className={cn(FIRST_LINE, "@max-lg:-order-3")}
        label="Name"
        value={name}
        check={(typed) => nameProblem(typed, variable)}
        onKeep={(typed) => changeVariable(variable, { name: typed })}
      />
      <Cell
        className={cn(FIRST_LINE, "@max-[13rem]:col-span-2")}
        label={`Value of ${name}`}
        value={isPlain ? String(value) : inField(String(value), lengths)}
        isSize
        check={(typed) => whyUnclear(inFile(typed)) ?? valueProblem(inFile(typed))}
        onKeep={(typed) => changeVariable(variable, { value: toSize(inFile(typed)) })}
      />
      <td
        className={cn(
          "border-t border-raised px-2 wrap-anywhere @max-lg:border-t-0 @max-lg:text-small @max-[13rem]:col-span-2",
          result?.problem && "text-small text-error-text",
        )}
      >
        {result &&
          (result.problem ? (
            <Said text={result.problem} />
          ) : (
            inWords(isPlain ? result : asLength(result))
          ))}
      </td>
      <td
        className={cn(
          "truncate border-t border-raised px-2 @max-lg:col-span-2 @max-lg:border-t-0 @max-lg:text-small",
          uses ? "@max-lg:before:text-muted @max-lg:before:content-['Used_in_']" : "text-muted",
        )}
      >
        {uses || "Not used"}
      </td>
      <Cell
        className={cn(
          "@max-lg:col-span-3 @max-lg:border-t-0 @max-[13rem]:col-span-2",
          // An empty one only has a line of its own while you are in this variable.
          !description && !isIn && "@max-lg:hidden",
        )}
        label={`Description of ${name}`}
        value={description}
        lines={isIn ? "all" : "first"}
        title={description || undefined}
        placeholder="Add a description"
        onKeep={(typed) => changeVariable(variable, { description: typed })}
      />
      <td className={cn("w-control border-t border-raised @max-[13rem]:-order-2", FIRST_LINE)}>
        <Button size="icon" aria-label={`Delete ${name}`} onClick={() => removeVariable(variable)}>
          <Icon name="close" />
        </Button>
      </td>
    </tr>
  );
}

/** The sizes that have a name. They are shared by every document in the file. */
export function VariablesPanel() {
  const variables = useVariables();
  const isOpen = useServer(({ file }) => file !== null);
  const results = useWorkedOut(variables.map(({ name }) => name));
  if (!isOpen) return null;
  return (
    <div className="px-2.5 pb-3">
      {variables.length ? (
        <table className="w-full table-fixed border-collapse text-left @max-lg:block @lg:min-w-160">
          <thead className="sticky top-0 bg-surface text-small text-muted @max-lg:hidden">
            <tr>
              {["Name", "Value", "Result", "Used in", "Description"].map((heading) => (
                <th key={heading} className="px-2 py-1.5 font-medium">
                  {heading}
                </th>
              ))}
              <th className="w-control" aria-label="Delete" />
            </tr>
          </thead>
          <tbody className="@max-lg:block">
            {variables.map((variable, index) => (
              <VariableRow key={rowKey(variable)} variable={variable} result={results[index]} />
            ))}
          </tbody>
        </table>
      ) : (
        <EmptyState title="No variables yet">
          Give a size a name here, then use the name in any size field.
        </EmptyState>
      )}
      <Button variant="link" onClick={() => runCommand(commandOf("newVariable"))}>
        <Icon name="plus" />
        New variable
      </Button>
    </div>
  );
}
