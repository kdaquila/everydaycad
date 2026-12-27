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
Read docs/python-api.md. Then build a small hinge with the Python API and save it as hinge.ecad.json in the folder "hinge" in my home folder.

- Base: a plate 60 x 40 mm and 4 mm thick. A round 6 mm pin stands on it near one end, with a wider flat head on top.
- Arm: a plate 20 x 70 mm and 4 mm thick, with a hole that fits loosely on the pin. It lies on the base, under the pin's head.
- The arm turns on the pin, 90 degrees either way.
- Make length (of the base), arm_length, thickness and pin variables, and let the rest follow them.

Look at a picture of it to check your work, and save the picture there too.
```

**You should see** `hinge.ecad.json` and a picture in your `hinge` folder.

## 2. You open it in the app

```powershell
npm start $HOME\hinge
```

Your browser opens the app. Pick `hinge` from the list.

**You should see** the base and the arm, with their steps listed on the right. Drag to turn the view, and scroll to zoom. Click the long edge at the front of the base: the bottom right says it is 60 mm long.

## 3. You change it

Click Variables at the bottom to unfold them. Click the value of `length`, change it to `90` and press Enter.

**You should see** the base get longer, and the pin and arm move along with its end. Ctrl+Z takes it back, and Ctrl+Y does it again. Leave it at 90. The app saves by itself.

## 4. The agent carries on

```text
I changed hinge.ecad.json in the app. Tell me what I changed. Then make the arm 10 mm longer, and save that as a new copy.
```

**You should see** the agent say that `length` went from 60 to 90 mm, and a new file, `hinge-2.ecad.json`. Your own file stays as you left it.

## 5. Once more, the other way

In the app, choose File > Open file… and pick `hinge-2`. The base is still 90 mm long, and the arm is longer. Now change your mind: set `length` back to `60`. Then tell your agent:

```text
I changed hinge-2.ecad.json. Tell me what I changed, and carry on from it: round the pin up to 8 mm, and save a new copy. Then read docs/blender-and-godot.md, export the new copy as hinge.glb in the same folder, and make a picture with Blender, with the arm swung 50 degrees. Look at a draft first, then make the finished one, hinge-finished.png.
```

The finished picture takes about a minute and a half without a fast graphics card.

**You should see** the agent say that `length` went from 90 back to 60 mm, then `hinge-3.ecad.json`, `hinge.glb`, and `hinge-finished.png`: the finished picture, with the arm swung.

## 6. You swing it

The app is still running in your PowerShell. Open another one in the repo's folder:

```powershell
godot --path tools/godot -- $HOME\hinge\hinge.glb
```

**You should see** the hinge in a window. Drag the arm: it swings around the pin, and stops at 90° either way. Drag the background to look around.

## What to look out for

The point is to find out whether this is the right direction, before more is built on it:

- Was it clear what the agent did, and what you did?
- Did your changes and the agent's ever get in each other's way?
- Is this how you would want to go from a model to a picture, and to something that moves?

**Not there yet:** the app has no drawing tools, only sizes that are variables can be changed in it, and it doesn't show the hinge itself. To start over, delete the `hinge` folder.
