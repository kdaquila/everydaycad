import { render, screen } from "@testing-library/react";
import { expect, test } from "vite-plus/test";

import { App } from "./App";

test("shows the app's name", () => {
  render(<App />);

  expect(screen.getByRole("heading", { name: "EverydayCAD" })).toBeDefined();
});
