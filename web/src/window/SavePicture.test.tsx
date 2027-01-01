import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { chooseKind, startSavingPicture } from "@/leaving/browsing";
import { nextName, PICTURES } from "@/leaving/pictures";
import { useServer } from "@/server/store";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";

import { FileDialog } from "./FileDialog";

const user = userEvent.setup({ delay: null });
/** The pictures in each folder of the pretended disk. */
let disk: Record<string, string[]>;
/** What was saved, with its type. */
let saved: string[];
/** What the server says to the next one, if it refuses that. */
let refusal: object | undefined;
/** The types that this browser makes. */
let makes: string[];

const textOf = (sent: unknown) => (typeof sent === "string" ? sent : "");

beforeEach(() => {
  localStorage.clear();
  disk = { "C:\\cad": [], "C:\\pictures": ["hero-1.jpg", "Lamp-1.webp"] };
  saved = [];
  refusal = undefined;
  makes = ["image/png", "image/jpeg", "image/webp"];
  openForTest();
  useWindow.setState(startingWindow(1366));
  useServer.setState({ folderPath: "C:\\cad", name: "lamp.ecad.json", folder: "1a" });
  vi.stubGlobal("fetch", async (address: string, { body }: RequestInit) => {
    if (address === "/folders/places")
      return Response.json({ usual: [{ name: "Pictures", path: "C:\\pictures" }], recent: [] });
    if (body instanceof FormData) {
      if (refusal) return Response.json({ kind: "refused", ...refusal });
      const [path, name] = [textOf(body.get("path")), textOf(body.get("name"))];
      const data = body.get("picture");
      saved.push(`${path}\\${name} ${data instanceof Blob ? data.type : ""}`);
      disk[path]?.push(name);
      return Response.json({ kind: "saved", path });
    }
    if (address !== "/folders/list?for=pictures") throw new Error(address);
    const path = textOf(body);
    const files = disk[path];
    if (!files) return Response.json({ kind: "refused", problem: `${path} can't be found.` });
    return Response.json({ kind: "lists", path, up: "C:\\", folders: [], files, isCut: false });
  });
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockImplementation(
    (type = "") => `data:${makes.includes(type) ? type : "image/png"};base64,`,
  );
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((give, type) =>
    give(new Blob(["picture"], { type })),
  );
  render(<FileDialog />);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const field = () => screen.getByLabelText<HTMLInputElement>("File name");
const offers = (name: string) => waitFor(() => expect(field().value).toBe(name));
const isOpen = () => useWindow.getState().fileDialog !== undefined;
const open = (own = "lamp") => act(() => startSavingPicture(document.createElement("canvas"), own));
const closes = () => waitFor(() => expect(isOpen()).toBe(false));

test("Enter right away saves it, and the next one has the next number", async () => {
  open();
  await offers("lamp-1");
  expect(document.activeElement).toBe(field());
  expect([field().selectionStart, field().selectionEnd]).toEqual([0, 6]);
  await user.keyboard("{Enter}");
  await closes();
  expect(saved).toEqual(["C:\\cad\\lamp-1.png image/png"]);
  expect(useWindow.getState().notice).toBe("Saved the picture as lamp-1.png, in C:\\cad.");

  open();
  await offers("lamp-2");
  expect(screen.getByRole("option", { name: "lamp-1.png" })).toBeDefined();
  await user.keyboard("hero{Enter}");
  await closes();
  open();
  await offers("hero-2");
  await user.keyboard("{Escape}");

  // Another file has its own names.
  act(() => useServer.setState({ name: "arm.ecad.json" }));
  open("arm");
  await offers("arm-1");
});

test("the number is free in the folder that shows, and that folder comes first the next time", async () => {
  open();
  await offers("lamp-1");
  await user.click(await screen.findByRole("button", { name: "Pictures" }));
  await offers("lamp-2"); // There is a WebP with the first number.
  await user.click(screen.getByRole("button", { name: "Save" }));
  await closes();
  expect(saved).toEqual(["C:\\pictures\\lamp-2.png image/png"]);
  open();
  await offers("lamp-3");

  // What someone typed stays.
  await user.clear(field());
  await user.type(field(), "mine");
  await user.click(screen.getByRole("button", { name: "Pictures" }));
  await screen.findByRole("option", { name: "lamp-2.png" });
  expect(field().value).toBe("mine");
  await user.keyboard("{Escape}");

  // It is gone by now.
  delete disk["C:\\pictures"];
  open();
  act(() => chooseKind("jpg")); // While it still looks for that one.
  await screen.findByText("C:\\cad");
  await offers("lamp-3");
});

test("the type changes only the ending, and is kept", async () => {
  open();
  await offers("lamp-1");
  await user.selectOptions(screen.getByLabelText("Type"), "JPEG");
  expect(field().value).toBe("lamp-1");
  await user.click(field());
  await user.keyboard("{Enter}");
  await closes();
  expect(saved).toEqual(["C:\\cad\\lamp-1.jpg image/jpeg"]);

  open();
  await offers("lamp-2");
  expect(screen.getByLabelText<HTMLSelectElement>("Type").value).toBe("jpg");
  // An ending that is typed is the type too.
  await user.clear(field());
  await user.type(field(), "hero.webp");
  expect(screen.getByLabelText<HTMLSelectElement>("Type").value).toBe("webp");
  await user.selectOptions(screen.getByLabelText("Type"), "PNG");
  expect(field().value).toBe("hero");
});

test("doesn't offer a type that the browser can't make", async () => {
  localStorage.setItem(PICTURES, '{"kind": "webp", "folder": 7}');
  makes = ["image/png", "image/jpeg"];
  open();
  await offers("lamp-1");
  const types = screen.getByLabelText<HTMLSelectElement>("Type");
  expect([...types.options].map(({ text }) => text)).toEqual(["PNG", "JPEG"]);
  expect(types.value).toBe("png");
});

test("a name that is taken is refused, and the window stays when it can't be saved", async () => {
  disk["C:\\cad"] = ["hero.png"];
  open();
  await offers("lamp-1");
  await user.keyboard("HERO{Enter}");
  expect(await screen.findByText("There's already a file with this name.")).toBeDefined();
  expect(saved).toEqual([]);

  // A line of the list puts its name in the field, with its type.
  await user.click(screen.getByRole("option", { name: "hero.png" }));
  expect(field().value).toBe("hero.png");
  refusal = { problem: "The disk is full." };
  await user.clear(field());
  await user.type(field(), "other{Enter}");
  expect(await screen.findByText("The disk is full.")).toBeDefined();
  expect(isOpen()).toBe(true);
  expect(field().value).toBe("other");
  refusal = undefined;
  await user.keyboard("{Enter}");
  await closes();
  expect(saved).toEqual(["C:\\cad\\other.png image/png"]);
});

test("offers the next number when something else took the name meanwhile", async () => {
  open();
  await offers("lamp-1");
  refusal = { problem: "There's already a file called lamp-1.png.", isTaken: true };
  await user.keyboard("{Enter}");
  await offers("lamp-2");
  expect(screen.getByText("There's already a file called lamp-1.png.")).toBeDefined();
  expect(screen.getByRole("option", { name: "lamp-1.png" })).toBeDefined();
});

test("counts names up", () => {
  expect(nextName("lamp", undefined, [])).toBe("lamp-1");
  expect(nextName("lamp", undefined, ["LAMP-1.jpeg", "lamp-2.webp", "lamp-4.png"])).toBe("lamp-3");
  expect(nextName("lamp", "lamp-4", ["lamp-5.png"])).toBe("lamp-6");
  expect(nextName("lamp", "hero", [])).toBe("hero-2");
  expect(nextName("lamp", "hero-09", [])).toBe("hero-10");
  expect(nextName("arm-2", undefined, [])).toBe("arm-2-1");
  expect(nextName("lamp", "x".repeat(150), [])).toBe(`${"x".repeat(148)}-2`);
});
