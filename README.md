# <img src="web/src/logo.svg" alt="" width="36" height="36" align="absmiddle"> EverydayCAD

A free, lightweight CAD app for hobbyists, with a modern interface and a Python API that AI agents can use too.

**Status: just getting started.** It isn't on npm yet, but you can [try it](docs/try-it.md) from a copy of this repo. The design is settled, and the work is planned in the [issues](https://github.com/kdaquila/everydaycad/issues).

## The idea

- **Quick to sketch in.** One pen for lines and curves, constraints that explain themselves, and tools that work out what you mean from what you click.
- **Made for everyday things.** It's for modeling parts and taking them further, into renders, animation and analysis, not for running a factory.
- **Two ways in, one file.** The app and the Python API edit the same plain JSON file and share one engine. An agent can build a part, you can open it and change it, and the agent can read what you changed.
- **Runs on your machine.** You start it from a terminal, and it opens in your browser.

**Are you an AI agent asked to build or change a part?** Read the [guide for agents](engine/src/everydaycad/guide.md). `uv run --project engine python -m everydaycad` prints it too.

## Planned pieces

| Piece | Built with |
|---|---|
| App | React and TypeScript, with Vite+ for building, testing and checking |
| Engine and API | Python, with build123d (on Open CASCADE) for solids and planegcs for constraints |
| Install | npm, with uv fetching Python |

## Trying it

You can draw sketches, extrude them, and round or bevel the edges. An AI agent can build parts too, and you can open and change them. STEP files from other CAD programs come in as parts to build around, and DXF and SVG drawings as lines in a sketch. [Try it](docs/try-it.md) walks you through that in about 15 minutes, up to a picture in Blender.

`npm start` opens the app on the EverydayCAD folder in your Documents, and makes that folder the first time. It starts with an empty draft, so you can begin right away. The draft is only in memory until you click Save at the top and choose a folder and a name. From then on the app saves by itself, and agents and Python can work on the file too.

- `npm start C:\my\folder` opens another folder.
- `npm start C:\my\folder\hinge.ecad.json` opens the folder that the file is in, with that file showing.

**Open from another folder**, in the File menu, goes through the other folders of this computer while the app is running. It has quick ways to the usual places and to recent folders, and you can paste a path. The app then works in that folder, as if it had been started there. The name of the folder is in front of the name of the file. Another tab that is open stays in its own folder.

### As it will be installed

Once it is published, `npx everydaycad` will do the same without a copy of the repo, also with a folder or a file behind it. You can already try that with a packed copy, which publishes nothing. In the repo's folder:

```powershell
npm pack
npx --package .\everydaycad-0.0.0.tgz everydaycad
```

- It needs [Node](https://nodejs.org) 26 and [uv](https://docs.astral.sh/uv/), and says how to get uv if it's missing.
- The first start sets up Python and the CAD libraries, about 240 MB to download and 570 MB on disk. They go in `%LOCALAPPDATA%\EverydayCAD` on Windows and `~/.local/share/everydaycad` on Linux, with a list of the folders that you opened. Set `EVERYDAYCAD_HOME` to use another folder, best an empty one. To uninstall, delete that folder. uv keeps its own copies of the downloads, and Python itself, which other projects may use too. `uv cache clean` removes the downloads.
- An install that was cut off is noticed and done again. A new version sets up its own Python, then removes the old one unless it is still running.
- It uses port 4870, or another one if that is taken. Set `BROWSER` to `none` to only print the address.
- Set `EVERYDAYCAD_DOCUMENTS` to have the EverydayCAD folder made somewhere other than in your Documents.

## Working on it

You need [Node](https://nodejs.org) 26 and [uv](https://docs.astral.sh/uv/). uv fetches the right Python by itself.

```
npm install
npm run dev
```

- `npm run dev` starts the page and the [local server](engine/src/everydaycad/server.py) that opens and saves files. The page opens files, draws, constrains and sizes sketches, changes documents and variables, pushes sketches out or turns them into solids, rounds and bevels their edges, exports parts, drags parts as far as their joints let them, keeps a draft until it is saved, and saves files by itself, with undo and redo. The server uses the files in `examples/`, or in the folder named by `EVERYDAYCAD_FOLDER`. Add `/gallery.html` to the page's address to see every shared piece of the interface.
- GitHub runs a quick check for each pull request: format, lint, types and build. `npm run check -- package` does the same on a computer. After each merge, GitHub runs the tests on `main`, on Windows and Linux. `npm run check` runs all of that on a computer except `npm run check:package`, and `npm run check -- page` one part of the tests (`page`, `server` or `engine`). The first run downloads the CAD libraries, about 240 MB.
- `npm run dormant` runs the tests that are left out there, because those should take no more than 4 minutes. GitHub runs them every night. `npm run dormant -- saving` runs those of one area. [CLAUDE.md](CLAUDE.md) has the rules for the time that tests may take.
- `npm run finish` says whether the current commit may be pushed: it needs the newest `main`, and nothing private in it. With the number of a pull request, it also asks GitHub for its check and for the tests on `main`, and can merge it.
- `npm run check:package` packs the app, then installs and starts that copy in a temporary folder, cuts an install off to see that it recovers, and checks that stopping leaves nothing running. It takes about a minute, and GitHub runs it with the tests.
- `npm run fix` fixes formatting and the simpler lint problems.
- `npm run generate` remakes the Python and TypeScript types after a change to the [file format](docs/file-format.md) or to the [messages](schema/messages.schema.json) between the page and the server.

## Read more

- [Try it](docs/try-it.md), a first walk through all of it
- [Design decisions](docs/decisions.md)
- [Interface](docs/interface.md), how to build a panel that fits in
- [File format](docs/file-format.md), with an example
- [Guide for agents](engine/src/everydaycad/guide.md), what an AI agent reads first to build and change parts
- [Python API](docs/python-api.md), with [example scripts](examples/scripts/)
- [Blender and glTF](docs/blender-and-gltf.md), for good-looking pictures, and what the exported file has for other programs
- [Interactive mockup](docs/mockup/), a throwaway prototype of the interface. Its geometry is faked. To try it, serve the folder (for example `python -m http.server --directory docs/mockup`) and open the address it prints.

## License

MIT, see [LICENSE](LICENSE). The page includes the Inter font (SIL Open Font License 1.1) and some npm packages, whose licenses come with the built page. The engine will use separate packages with their own licenses, including build123d (Apache 2.0), and Open CASCADE and planegcs (LGPL).
