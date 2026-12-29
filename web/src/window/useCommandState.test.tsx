import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, test } from "vite-plus/test";

import { commandOf } from "@/commands/commands";
import { addVariable } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { useWindow } from "@/state/window";

import { useCommandState } from "./useCommandState";

afterEach(cleanup);

test("a button only draws again when its own command changes", () => {
  openForTest();
  let draws = 0;
  const { result } = renderHook(() => {
    draws++;
    return useCommandState(commandOf("undo"));
  });

  act(() =>
    useWindow.setState({ hovered: "Top", draft: { name: "w", value: "", description: "" } }),
  );
  expect(draws).toBe(1);

  act(() => addVariable({ name: "wall", value: 3 }));
  expect(draws).toBe(2);
  expect(result.current.whyNot).toBeUndefined();
});
