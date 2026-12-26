import { cn } from "cn";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { commandOf, runCommand } from "@/commands/commands";
import { EmptyState } from "@/pieces/EmptyState";
import { Icon } from "@/pieces/Icon";
import {
  changeVariable,
  deleteVariable,
  nameProblem,
  useFile,
  valueProblem,
  type Variable,
} from "@/state/file";
import { say } from "@/state/window";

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
  const [problem, setProblem] = useState<string>();
  return (
    <td className="border-t border-raised">
      <input
        aria-label={label}
        aria-invalid={Boolean(problem)}
        autoComplete="off"
        className="h-control w-full px-2 placeholder:text-unavailable hover:bg-well focus:bg-input"
        defaultValue={value}
        onBlur={(event) => {
          const typed = event.target.value.trim();
          const found = check(typed);
          setProblem(found);
          if (!found && typed !== value) onKeep(typed);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== "Escape") return;
          event.preventDefault();
          event.currentTarget.blur();
        }}
        {...props}
      />
      {problem && <p className="px-2 pb-1.5 text-small text-error-text">{problem}</p>}
    </td>
  );
}

function VariableRow({ variable }: { variable: Variable }) {
  const { id, name, value, note } = variable;
  const isNumber = Number.isFinite(Number(value));
  return (
    <tr>
      {/* The keys start a cell afresh when undo changes its value. */}
      <Cell
        key={`name ${name}`}
        label="Name"
        value={name}
        check={(typed) => nameProblem(typed, id)}
        onKeep={(typed) => changeVariable(id, { name: typed })}
      />
      <Cell
        key={`value ${value}`}
        label={`Value of ${name}`}
        value={value}
        check={valueProblem}
        onKeep={(typed) => changeVariable(id, { value: typed })}
      />
      <td className={cn("border-t border-raised px-2", !isNumber && "text-muted")}>
        {isNumber ? `${Number(value)} mm` : "Formulas aren't worked out yet"}
      </td>
      <Cell
        key={`note ${note}`}
        label={`Note for ${name}`}
        value={note}
        placeholder="Add a note"
        onKeep={(typed) => changeVariable(id, { note: typed })}
      />
      <td className="w-control border-t border-raised">
        <Button
          size="icon"
          aria-label={`Delete ${name}`}
          onClick={() => {
            deleteVariable(id);
            say(`Deleted ${name}. Ctrl+Z brings it back.`);
          }}
        >
          <Icon name="close" />
        </Button>
      </td>
    </tr>
  );
}

/** The sizes that have a name. They are shared by every document in the file. */
export function VariablesPanel() {
  const variables = useFile((file) => file.variables);
  return (
    <div className="px-2.5 pb-3">
      {variables.length ? (
        <table className="w-full min-w-160 table-fixed border-collapse text-left">
          <thead className="sticky top-0 bg-surface text-small text-muted">
            <tr>
              {["Name", "Value", "Result", "Note"].map((heading) => (
                <th key={heading} className="px-2 py-1.5 font-medium">
                  {heading}
                </th>
              ))}
              <th className="w-control" aria-label="Delete" />
            </tr>
          </thead>
          <tbody>
            {variables.map((variable) => (
              <VariableRow key={variable.id} variable={variable} />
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
