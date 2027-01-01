# <img src="web/src/logo.svg" alt="" width="36" height="36" align="absmiddle"> EverydayCAD

A free, lightweight CAD app for hobbyists who design parts together with an AI agent. You draw in the app, your agent writes Python, and both of you change the same file.

![The app, with a piano hammer made of eight parts. The tools are on the left, and the list of parts and steps is on the right.](docs/pictures/app.jpg)

- **You draw an outline and turn it into a solid.** Every step stays in a list, so you can go back and change a size later.
- **Your agent can do all of it too.** You see what it changed, with an Undo button.
- **Parts can move.** Join them with hinges and slides, and drag them to see how far they go.
- **Take your parts further**, into simulations, Blender, game engines or other CAD programs. It exports STEP, STL, 3MF and glTF, and flat outlines as SVG and DXF for laser and craft cutters.
- **It runs on your own computer**, on Windows or Linux, in your browser. Your parts are plain files in a folder of yours.

It is for making things as a hobby. It has no 2D drawings, sheet metal or simulation of its own. [Design decisions](docs/decisions.md) says what it is and isn't for.

## Install

EverydayCAD is for people who code: you clone this repo, and start the app from there. You need [Git](https://git-scm.com), [Node](https://nodejs.org) 26 or newer, and [uv](https://docs.astral.sh/uv/), which gets Python and the CAD libraries. On Windows, open PowerShell and paste these. Skip what you have, and open a **new** PowerShell afterwards:

```powershell
winget install --exact --id Git.Git
winget install --exact --id OpenJS.NodeJS.LTS
winget install --exact --id astral-sh.uv
```

On Linux without a desktop, such as on a server or in a container, the CAD libraries also need `sudo apt update && sudo apt install libgl1 libx11-6 libexpat1` on Debian and Ubuntu, or `sudo dnf install mesa-libGL libX11 expat` on Fedora.

Then:

```
git clone https://github.com/kdaquila/everydaycad
cd everydaycad
npm ci
npm start
```

The first start downloads about 240 MB, which can take a few minutes. Your browser opens by itself when it's ready. Leave the terminal open while you use the app, and press Ctrl+C in it to stop.

If PowerShell says that running scripts is disabled on this system, type `npm.cmd` in place of `npm`.

## Your first part, in five minutes

You make a tag for your keys: 50 x 20 mm, with round corners and a hole.

**Start.** Make a folder for your parts beside the repo, and start the app on it. Do this in the folder of the repo. If the app is still running from before, press Ctrl+C first.

```
mkdir ../my-parts
npm start ../my-parts
```

**1. Draw the outline.**

- Click **New sketch** at the top left, then **XY** in the small panel. You now look at the floor from above.
- Click **Rectangle**. Click the yellow dot in the middle, then a spot to the lower right of it. Any size will do.
- Click **Dimension**. Click a long side of the rectangle, then an empty spot beside it. Type `50` and press Enter.
- Do the same with a short side, and type `20`. The rectangle may slide a bit. That's fine.

**2. Make it solid.** Click **Extrude**, type `3` and press Enter. That's how thick it is, in mm. There is no OK: whatever you do is saved right away, and starting another tool closes this one.

**3. Make the hole.** Under **Solid**, click **More**, then **Quick hole**. Click on top of the tag, near one of its short ends.

**4. Round the corners.**

- Click the small arrow at the right end of the toolbar above the view, and then **Zoom to fit**.
- Click **Fillet / Chamfer**. Click the short upright edge at three of the corners. The fourth is at the back: hold Alt and drag to turn the view, and click it too. The middle button turns it as well. Scroll to zoom, and drag the panel by its title if it's in the way.
- Click the number at **Radius**, type `5` and press Enter.

**5. Save it.** Click **Save** at the top, type `Key tag` and press Enter. From now on, it saves by itself.

That's your first part. All its steps are in the **Outline** on the right, where the hole is Sketch 2 and Extrude 2. Double-click one to change it. Ctrl+Z takes back anything. **Export**, in the File menu, makes a file for other programs.

## Let your agent work on it

This works with any AI agent that can run commands on your computer, such as Claude Code. Leave the app open. Open a second terminal in the `my-parts` folder, start your agent there, and paste this:

```text
Run `uv run --project ../everydaycad/engine python -m everydaycad` and read the guide that it prints. Then change "Key tag.ecad.json" in this folder: add a second hole, the same size as the first, at the other end.
```

The second hole appears in the app by itself. A line at the top says who did it and what changed, with an Undo button.

The agent can only see what is saved, so save a new part before you ask about it. **Copy file path**, in the File menu, copies where the open file is, to paste in the chat. To show it which face or edge you mean, click that in the app, then **Copy name** in the Edit menu, and paste it in the chat.

## Run a Python script

You can write scripts yourself, too. Save this as `thicker.py` in your `my-parts` folder:

```python
import everydaycad as ecad

model = ecad.open("../my-parts/Key tag.ecad.json", by="My script")
tag = model.parts["Part 1"]
print("Before:", tag.size)

model.extrudes["Extrude 1"].resize(5)
tag.material = "brass"
print("After:", tag.size)

model.save(by="My script", note="Thicker, and in brass")
```

Then open a terminal in the folder of the repo, and run it there. Paths in a script start from the folder that you run it in, which is why this one says `../my-parts/`.

```
npm run python ../my-parts/thicker.py
```

It prints the size before and after, and the tag in the app gets thicker and turns to brass.

More: the [Python API](docs/python-api.md), and [scripts to start from](examples/scripts/).

## Good to know

- `npm start` without anything behind it uses a folder called EverydayCAD in your Documents, and makes it the first time. You can also name one file to open: `npm start "../my-parts/Key tag.ecad.json"`.
- `npm start -- --help` lists what you can type, and `npm start -- --version` gives the version, for a bug report. Without the extra `--`, npm answers about itself.
- The app starts with an empty draft. **It isn't on the disk until you click Save.**
- To keep a view and come back to it, open the **Cameras** tab at the bottom and click Save this view.
- To go back to an older version of a file, open the **History** tab at the bottom. The versions are in a hidden folder called `.everydaycad` beside your file.
- **To update,** stop the app, then run `git pull` and `npm ci` in the repo.
- If the first start was cut off and the app doesn't start after that, delete the folder `engine/.venv` and start it again.
- The repo takes about 900 MB with what it downloads. **To uninstall,** delete it, and the small folder with the list of folders that you opened: `%LOCALAPPDATA%\EverydayCAD` on Windows, `~/.local/share/everydaycad` on Linux. uv keeps two things of its own, which your other projects may use too: copies of the downloads, which `uv cache clean` removes, and Python itself, which `uv python uninstall 3.13` removes.
- Two settings, as environment variables: `EVERYDAYCAD_DOCUMENTS` is a folder to use in place of your Documents. `BROWSER=none` only prints the address.

## Working on EverydayCAD itself

- `npm start` runs the page from its source, so a change to it shows up right away. After a change to the Python code, start it again. `npm run dev` does the same without opening the browser, with the files in `examples/`, or in the folder named by `EVERYDAYCAD_FOLDER`. Add `/gallery.html` to the page's address to see every shared piece of the interface.
- GitHub runs a quick check for each pull request: format, lint, types and build. `npm run check -- package` does the same on a computer. After each merge, GitHub runs the tests on `main`, on Windows and Linux. `npm run check` runs all of that on a computer except `npm run check:package`, and `npm run check -- page` one part of the tests (`page`, `server` or `engine`).
- `npm run dormant` runs the tests that are left out there, because those should take no more than 4 minutes. GitHub runs them every night. `npm run dormant -- saving` runs those of one area. [CLAUDE.md](CLAUDE.md) has the rules for the time that tests may take.
- `npm run finish` says whether the current commit may be pushed: it needs the newest `main`, and nothing private in it. With the number of a pull request, it also asks GitHub for its check and for the tests on `main`, and can merge it.
- `npm run check:package` packs the app as an npm package, which isn't published, then installs and starts that copy in a temporary folder, runs a script with it, cuts an install off to see that it recovers, and checks that stopping leaves nothing running. It takes about a minute, and GitHub runs it with the tests.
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
- [Interactive mockup](docs/mockup/), a throwaway prototype of the interface. Its geometry is faked. To try it, serve the folder (for example `python -m http.server --directory docs/mockup`) and open the address it prints. [fillets.html](docs/mockup/fillets.html) there is what the panel says when a fillet or chamfer fails.

## License

MIT, see [LICENSE](LICENSE). The page includes the Inter font (SIL Open Font License 1.1), the [weights of Intel's Open Image Denoise](https://github.com/RenderKit/oidn-weights) (Apache 2.0), which take the grain out of snapshots, and some npm packages. Their licenses come with the built page. The engine uses separate packages with their own licenses, including build123d (Apache 2.0), and Open CASCADE and planegcs (LGPL).
