import { cn } from "cn";
import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { commandOf, runCommand } from "@/commands/commands";
import type { Variable } from "@/format";
import { EmptyState } from "@/pieces/EmptyState";
import { Icon } from "@/pieces/Icon";
import type { Quantity } from "@/server/messages";
import { useServer } from "@/server/store";
import { toSize, usesOf, valueProblem } from "@/state/edits";
import { changeVariable, nameProblem, rowKey, useVariables } from "@/state/file";
import { removeVariable } from "@/state/window";
import { inWords, useWorkedOut } from "@/state/workOut";

/** Keeps what is typed when you leave it. If that can't be used, it stays there and says why. */
function Cell({
  label,
  value,
  check = () => undefined,
  onKeep,
  ...props
}: {
  label: string;
  value: string;
  check?: (typed: string) => string | undefined;
  onKeep: (typed: string) => void;
  placeholder?: string;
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

  return (
    <td className="border-t border-raised">
      <input
        aria-label={label}
        aria-invalid={Boolean(problem)}
        aria-describedby={problem && problemId}
        autoComplete="off"
        className="h-control w-full px-2 placeholder:text-unavailable hover:bg-well focus:bg-input"
        value={typed}
        onChange={(event) => {
          setTyped(event.target.value);
          setLeft(false);
        }}
        onBlur={() => {
          setLeft(true);
          if (typed === value || check(typed)) return;
          // The kept text may be tidier than what was typed, and it is what shows from now on.
          setTyped(value);
          if (typed.trim() !== value) onKeep(typed.trim());
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== "Escape") return;
          event.preventDefault();
          event.currentTarget.blur();
        }}
        {...props}
      />
      {problem && (
        <p id={problemId} className="px-2 pb-1.5 text-small text-error-text">
          {problem}
        </p>
      )}
    </td>
  );
}

const usedIn = (uses: ReturnType<typeof usesOf>) =>
  uses.map(({ name, count }) => (count > 1 ? `${name} (${count})` : name)).join(", ");

function VariableRow({ variable, result }: { variable: Variable; result?: Quantity }) {
  const { name, value, note } = variable;
  const uses = useServer(({ file }) => (file ? usedIn(usesOf(file, name)) : ""));
  return (
    <tr>
      <Cell
        label="Name"
        value={name}
        check={(typed) => nameProblem(typed, variable)}
        onKeep={(typed) => changeVariable(variable, { name: typed })}
      />
      <Cell
        label={`Value of ${name}`}
        value={String(value)}
        check={valueProblem}
        onKeep={(typed) => changeVariable(variable, { value: toSize(typed) })}
      />
      <td
        className={cn(
          "border-t border-raised px-2 wrap-anywhere",
          result?.problem && "text-small text-error-text",
        )}
      >
        {result && (result.problem ?? inWords(result))}
      </td>
      <td className={cn("truncate border-t border-raised px-2", !uses && "text-muted")}>
        {uses || "Not used"}
      </td>
      <Cell
        label={`Note for ${name}`}
        value={note ?? ""}
        placeholder="Add a note"
        onKeep={(typed) => changeVariable(variable, { note: typed })}
      />
      <td className="w-control border-t border-raised">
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
  if (!isOpen) return <EmptyState title="No file open">Open one to see its variables.</EmptyState>;
  return (
    <div className="px-2.5 pb-3">
      {variables.length ? (
        <table className="w-full min-w-160 table-fixed border-collapse text-left">
          <thead className="sticky top-0 bg-surface text-small text-muted">
            <tr>
              {["Name", "Value", "Result", "Used in", "Note"].map((heading) => (
                <th key={heading} className="px-2 py-1.5 font-medium">
                  {heading}
                </th>
              ))}
              <th className="w-control" aria-label="Delete" />
            </tr>
          </thead>
          <tbody>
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
