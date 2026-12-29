# Try it: a hinge, from an agent to a game engine

You and an AI agent build a small hinge together, passing one file back and forth. Then it goes to Blender for a picture, and to Godot, where you swing it. It takes about 15 minutes, on Windows.

## Before you start

- Install [Node](https://nodejs.org) 26, [uv](https://docs.astral.sh/uv/), [Blender](https://www.blender.org) 5.3 and [Godot](https://godotengine.org) 4.8. Skip the ones you have:

```powershell
winget install --exact --id OpenJS.NodeJS.LTS
winget install --exact --id astral-sh.uv
winget install --exact --id BlenderFoundation.Blender
winget install --exact --id GodotEngine.GodotEngine
```

- Open a new PowerShell, so that it finds them, in your copy of this repo. Then get everything ready. The first time downloads about 240 MB.

```powershell
npm ci
uv sync --project engine
mkdir $HOME\hinge
```

- Start your agent, such as Claude Code, in the repo's folder too. It needs to be able to run commands and look at pictures.

## 1. The agent builds it

Paste this to your agent:

```text
Read engine/src/everydaycad/guide.md. Then build a small hinge with the Python API and save it as hinge.ecad.json in the folder "hinge" in my home folder.

- Base: a plate 60 x 40 mm and 4 mm thick. A round 6 mm pin stands on it near one end, with a wider flat head on top.
- Arm: a plate 20 x 70 mm and 4 mm thick, with a hole that fits loosely on the pin. It lies on the base, under the pin's head.
- The arm turns on the pin, 90 degrees either way.
- Make length (of the base), arm_length, thickness and pin variables, and let the rest follow them.

Look at a picture of it to check your work, and save the picture there too.
```

**You should see** `hinge.ecad.json` and a picture in your `hinge` folder.

## 2. You open it in the app

```powershell
npm start $HOME\hinge\hinge.ecad.json
```

Your browser opens the app, with the hinge showing. With only the folder, `npm start $HOME\hinge`, the app starts with an empty draft, and you pick the file with Open file, in the File menu. With nothing behind it, `npm start` does the same in the EverydayCAD folder in your Documents. A draft isn't on the disk until you click Save at the top, so an agent can't see it before that.

**You should see** the base and the arm, with their steps in the Outline panel on the right. Drag to turn the view, and scroll to zoom. Click the long edge at the front of the base: the bottom right says it is 60 mm long.

## 3. You change it

Click the Variables tab at the bottom to unfold it. Click the value of `length`, change it to `90` and press Enter.

**You should see** the base get longer, and the pin and arm move along with its end. Ctrl+Z takes it back, and Ctrl+Y does it again. Leave it at 90. The app saves by itself.

## 4. The agent carries on

```text
I changed hinge.ecad.json in the app. Tell me what I changed. Then make the arm 10 mm longer.
```

**You should see** the agent say that `length` went from 60 to 90 mm. A moment later the arm gets longer in the app, by itself. A line in the top bar says who did that and what changed, with an Undo button. More shows all of it. Leave it as it is.

There is still one file. Click the History tab at the bottom to see every version of it, who made it and what changed. The three dots beside a version let you go back to it or give it a name.

## 5. Once more, the other way

Change your mind in the app: set `length` back to `60`. Then tell your agent:

```text
I changed hinge.ecad.json again. Tell me what I changed, and carry on from it: round the pin up to 8 mm. Then read docs/blender-and-godot.md, export it as hinge.glb in the same folder, and make a picture with Blender, with the arm swung 50 degrees. Look at a draft first, then make the finished one, hinge-finished.png.
```

You don't have to wait for it. Change something else in the app while it works, such as the note of a variable. Both end up in the file. If you both change the same thing, nothing is overwritten: whoever saves last is shown both, and picks one.

The finished picture takes about a minute and a half without a fast graphics card.

**You should see** the agent say that `length` went from 90 back to 60 mm, then the pin getting thicker in the app, `hinge.glb`, and `hinge-finished.png`: the finished picture, with the arm swung.

## 6. You swing it

The app is still running in your PowerShell. Open another one in the repo's folder:

```powershell
godot --path tools/godot -- $HOME\hinge\hinge.glb
```

**You should see** the hinge in a window. Drag the arm: it swings around the pin, and stops at 90° either way. Drag the background to look around.

## 7. You make it walk

There is a second mechanism to play with, a pair of legs: `copy examples\walker.ecad.json $HOME\hinge`, then `npm start $HOME\hinge\walker.ecad.json`. Under Assemble, pick Move part.

**You should see** blue edges on what the joints leave loose. Drag the crank in the middle, or a foot, and the legs walk. Escape during a drag puts everything back, and afterwards Ctrl+Z takes back the whole drag.

## What to look out for

The point is to find out whether this is the right direction, before more is built on it:

- Was it clear what the agent did, and what you did?
- Did your changes and the agent's ever get in each other's way? Was the message in the app enough to know what happened?
- Is this how you would want to go from a model to a picture, and to something that moves?

The hinge is in the Outline, under Joints. Select it to see its line in the view, or double-click it to change it. The panel has its limits, a slider, and a button that plays it. To start over, delete the `hinge` folder.
