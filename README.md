# <img src="web/src/logo.svg" alt="" width="36" height="36" align="absmiddle"> EverydayCAD

A free, lightweight CAD app for hobbyists who design parts together with an AI agent. You draw in the app, your agent writes Python, and both of you change the same file.

![The app, with a piano hammer made of eight parts. The tools are on the left, and the list of parts and steps is on the right.](docs/pictures/app.jpg)

- **You draw an outline and turn it into a solid.** Every step stays in a list, so you can go back and change a size later.
- **Your agent can do all of it too.** You see what it changed, with an Undo button.
- **Parts can move.** Join them with hinges and slides, and drag them to see how far they go.
- **Take your parts further**, into simulations, Blender, game engines or other CAD programs. It exports STEP, STL and glTF.
- **It runs on your own computer**, on Windows or Linux, in your browser. Your parts are plain files in a folder of yours.

It is for making things as a hobby. It has no 2D drawings, sheet metal or simulation of its own. [Design decisions](docs/decisions.md) says what it is and isn't for.

> [!NOTE]
> **Release 0.1 isn't out yet**, so `npx everydaycad` doesn't work for now. You can already try everything on this page, [from a copy of this repo](#before-release-01).

## Install

You need two free tools: [Node](https://nodejs.org) 26 or newer, which starts the app, and [uv](https://docs.astral.sh/uv/), which gets Python and the CAD libraries. On Windows, open PowerShell and paste these, one at a time. Skip what you have:

```powershell
winget install --exact --id OpenJS.NodeJS.LTS
winget install --exact --id astral-sh.uv
```

On Linux, follow the two links above. Without a desktop, such as on a server or in a container, the CAD libraries also need `sudo apt install libgl1 libx11-6 libexpat1` on Debian and Ubuntu, or `sudo dnf install mesa-libGL libX11 expat` on Fedora.

Then open a **new** terminal, so that it finds them, and start the app:

```
npx everydaycad
```

The first time, `npx` asks if it may install EverydayCAD: press Enter. Then it downloads about 240 MB, which can take a few minutes. Your browser opens by itself when it's ready. Leave the terminal open while you use the app, and press Ctrl+C in it to stop.

If PowerShell says that running scripts is disabled on this system, type `npx.cmd` in place of `npx`, everywhere on this page.

## Your first part, in five minutes

You make a tag for your keys: 50 x 20 mm, with round corners and a hole.

**Start.** Make a folder for your parts, and start the app in it. If it's still running from before, press Ctrl+C first. The dot at the end means "this folder".

```
mkdir my-parts
cd my-parts
npx everydaycad .
```

**1. Draw the outline.**

- Click **New sketch** at the top left, then **XY** in the small panel. You now look at the floor from above.
- Click **Rectangle**. Click the yellow dot in the middle, then a spot to the lower right of it. Any size will do.
- Click **Dimension**. Click a long side of the rectangle, then an empty spot beside it. Type `50` and press Enter.
- Do the same with a short side, and type `20`. The rectangle may slide a bit. That's fine.
- Click the green check mark in the panel.

**2. Make it solid.** Click **Extrude**, type `3` and press Enter. That's how thick it is, in mm.

**3. Make the hole.** Under **Solid**, click **More**, then **Quick hole**. Click on top of the tag, near one of its short ends. Click the green check mark.

**4. Round the corners.**

- Click **Zoom to fit**, the square with corners around it, above the view.
- Click **Fillet / Chamfer**. Click the short upright edge at three of the corners. The fourth is at the back: drag an empty spot to turn the view, and click it too. Scroll to zoom, and drag the panel by its title if it's in the way.
- Double-click the number at **Radius**, type `5` and press Enter.

**5. Save it.** Click **Save** at the top, type `Key tag` and press Enter. From now on, it saves by itself.

That's your first part. All its steps are in the **Outline** on the right, where the hole is Sketch 2 and Extrude 2. Double-click one to change it. Ctrl+Z takes back anything. **Export**, in the File menu, makes a file for other programs.

## Let your agent work on it

This works with any AI agent that can run commands on your computer, such as Claude Code. Leave the app open. Open a second terminal in the `my-parts` folder, start your agent there, and paste this:

```text
Run `npx everydaycad python -m everydaycad` and read the guide that it prints. Then change "Key tag.ecad.json" in this folder: add a second hole, the same size as the first, at the other end.
```

The second hole appears in the app by itself. A line at the top says who did it and what changed, with an Undo button.

The agent can only see what is saved, so save a new part before you ask about it. To show it which face or edge you mean, click that in the app, then **Copy name** in the Edit menu, and paste it in the chat.

## Run a Python script

You can write scripts yourself, too. You don't have to install Python: `npx everydaycad python` runs a script with the one that came with the app. Save this as `thicker.py` in your `my-parts` folder:

```python
import everydaycad as ecad

model = ecad.open("Key tag.ecad.json", by="My script")
tag = model.parts["Part 1"]
print("Before:", tag.size)

model.extrudes["Extrude 1"].resize(5)
tag.material = "brass"
print("After:", tag.size)

model.save(by="My script", note="Thicker, and in brass")
```

Then run it in the second terminal, in that folder:

```
npx everydaycad python thicker.py
```

It prints the size before and after, and the tag in the app gets thicker and turns to brass.

More: the [Python API](docs/python-api.md), and [scripts to start from](examples/scripts/).

## Good to know

- `npx everydaycad` without anything behind it uses a folder called EverydayCAD in your Documents, and makes it the first time. You can also name a folder, or one file to open: `npx everydaycad "Key tag.ecad.json"`.
- The app starts with an empty draft. **It isn't on the disk until you click Save.**
- To go back to an older version of a file, open the **History** tab at the bottom. The versions are in a hidden folder called `.everydaycad` beside your file.
- To get the newest release: `npx everydaycad@latest`.
- Python and the CAD libraries take about 570 MB. They are in `%LOCALAPPDATA%\EverydayCAD` on Windows and `~/.local/share/everydaycad` on Linux. **To uninstall, delete that folder.** Your parts aren't in it. uv keeps two things of its own, which your other projects may use too: copies of the downloads, which `uv cache clean` removes, and Python itself, which `uv python uninstall 3.13` removes.
- An install that was cut off is noticed, and done again the next time.
- It uses port 4870, or another one if that is taken.
- Three settings, as environment variables: `EVERYDAYCAD_HOME` is another folder for Python and the CAD libraries, best an empty one. `EVERYDAYCAD_DOCUMENTS` is a folder to use in place of your Documents. `BROWSER=none` only prints the address.

## Before release 0.1

Until it's published, make the package yourself. You need Node and uv, as [above](#install), and [Git](https://git-scm.com). Nothing is installed for the whole computer.

```
git clone https://github.com/kdaquila/everydaycad
cd everydaycad
npm ci
npm pack
cd ..
```

If PowerShell says that running scripts is disabled, type `npm.cmd` in place of `npm`.

That makes `everydaycad-0.0.0.tgz` in the folder `everydaycad`, and the last line takes you out of that folder again. Now follow this page from [Your first part](#your-first-part-in-five-minutes), and make `my-parts` right here. Wherever the page says `npx everydaycad`, type `npx --package ../everydaycad/everydaycad-0.0.0.tgz everydaycad`. So these two are:

```
npx --package ../everydaycad/everydaycad-0.0.0.tgz everydaycad .
npx --package ../everydaycad/everydaycad-0.0.0.tgz everydaycad python thicker.py
```

Change it in what you paste to your agent as well.

This way, `npx` asks each time if it may install the package. Press Enter. To update, run `git pull`, `npm ci` and `npm pack` in the folder `everydaycad`.

## Working on EverydayCAD itself

You need [Node](https://nodejs.org) 26 and [uv](https://docs.astral.sh/uv/). uv fetches the right Python by itself.

```
npm install
npm run dev
```

- `npm start` opens the app from the repo, also with a folder or a file behind it, as `npx everydaycad` does. `uv run --project engine python my_part.py` runs a script with the engine of the repo.
- `npm run dev` starts the page and the [local server](engine/src/everydaycad/server.py) that opens and saves files. The page opens files, draws, constrains and sizes sketches, changes documents and variables, pushes sketches out or turns them into solids, rounds and bevels their edges, exports parts, drags parts as far as their joints let them, keeps a draft until it is saved, and saves files by itself, with undo and redo. The server uses the files in `examples/`, or in the folder named by `EVERYDAYCAD_FOLDER`. Add `/gallery.html` to the page's address to see every shared piece of the interface.
- GitHub runs a quick check for each pull request: format, lint, types and build. `npm run check -- package` does the same on a computer. After each merge, GitHub runs the tests on `main`, on Windows and Linux. `npm run check` runs all of that on a computer except `npm run check:package`, and `npm run check -- page` one part of the tests (`page`, `server` or `engine`). The first run downloads the CAD libraries, about 240 MB.
- `npm run dormant` runs the tests that are left out there, because those should take no more than 4 minutes. GitHub runs them every night. `npm run dormant -- saving` runs those of one area. [CLAUDE.md](CLAUDE.md) has the rules for the time that tests may take.
- `npm run finish` says whether the current commit may be pushed: it needs the newest `main`, and nothing private in it. With the number of a pull request, it also asks GitHub for its check and for the tests on `main`, and can merge it.
- `npm run check:package` packs the app, then installs and starts that copy in a temporary folder, runs a script with it, cuts an install off to see that it recovers, and checks that stopping leaves nothing running. It takes about a minute, and GitHub runs it with the tests.
- `npm run fix` fixes formatting and the simpler lint problems.
- `npm run generate` remakes the Python and TypeScript types after a change to the [file format](docs/file-format.md) or to the [messages](schema/messages.schema.json) between the page and the server.

## Read more

- [Try it](docs/try-it.md): a hinge that you and an agent build together, up to a picture in Blender, in about 15 minutes
- [Design decisions](docs/decisions.md)
- [Interface](docs/interface.md), how to build a panel that fits in
- [File format](docs/file-format.md), with an example
- [Guide for agents](engine/src/everydaycad/guide.md), what an AI agent reads first to build and change parts
- [Python API](docs/python-api.md), with [example scripts](examples/scripts/)
- [Blender and glTF](docs/blender-and-gltf.md), for good-looking pictures, and what the exported file has for other programs
- [Interactive mockup](docs/mockup/), a throwaway prototype of the interface. Its geometry is faked. To try it, serve the folder (for example `python -m http.server --directory docs/mockup`) and open the address it prints.

## License

MIT, see [LICENSE](LICENSE). The page includes the Inter font (SIL Open Font License 1.1) and some npm packages, whose licenses come with the built page. The engine uses separate packages with their own licenses, including build123d (Apache 2.0), and Open CASCADE and planegcs (LGPL).
