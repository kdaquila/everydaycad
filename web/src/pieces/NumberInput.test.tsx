import { cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, expect, test } from "vite-plus/test";

import { NumberField, TextField } from "./fields";
import { NumberInput } from "./NumberInput";

afterEach(cleanup);

function Fields() {
  const [size, setSize] = useState("wall * 2");
  const [bare, setBare] = useState("20");
  return (
    <>
      <NumberField label="Radius" value={size} onChange={setSize} />
      <NumberInput
        aria-label="Bare"
        value={bare}
        onChange={(event) => setBare(event.target.value)}
      />
      <TextField label="Name" value="Lid" onChange={() => {}} />
    </>
  );
}

const field = (name: string) =>
  screen.getByRole<HTMLInputElement>("textbox", { name: new RegExp(`^${name}`) });
const chosen = (name: string) => {
  const { value, selectionStart, selectionEnd } = field(name);
  return value.slice(selectionStart ?? 0, selectionEnd ?? 0);
};

test.each([
  ["Radius", "wall * 2"],
  ["Bare", "20"],
])(
  "the first click into %s selects all of it, and the second places the cursor",
  async (name, all) => {
    const user = userEvent.setup();
    render(<Fields />);
    await user.click(field(name));
    expect(chosen(name)).toBe(all);
    await user.pointer({ target: field(name), offset: 1, keys: "[MouseLeft]" });
    expect(chosen(name)).toBe("");
    expect(field(name).selectionStart).toBe(1);

    // Leaving it starts over.
    await user.click(field("Name"));
    expect(chosen("Name")).toBe("");
    await user.click(field(name));
    await user.keyboard("5");
    expect(field(name).value).toBe("5");
    await user.click(field(name));
    expect(chosen(name)).toBe("");
  },
);

test("a size that the keyboard is in, but nobody has used yet, is selected too", async () => {
  const user = userEvent.setup();
  render(<Fields />);
  await user.tab();
  expect(chosen("Radius")).toBe("wall * 2");
  // Chrome only drops a selection after the click, so it has to be gone before that.
  await user.pointer({ target: field("Radius"), keys: "[MouseLeft>]" });
  expect(chosen("Radius")).toBe("");
  await user.pointer({ keys: "[/MouseLeft]" });
  expect(chosen("Radius")).toBe("wall * 2");
});

test("dragging selects a part of a size", async () => {
  const user = userEvent.setup();
  render(<Fields />);
  await user.pointer([
    { target: field("Radius"), offset: 0, keys: "[MouseLeft>]" },
    { offset: 4 },
    { keys: "[/MouseLeft]" },
  ]);
  expect(chosen("Radius")).toBe("wall");
});
