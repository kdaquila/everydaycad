# One shared file

How a person in the app and agents using Python work on one `.ecad.json` file without losing anything. This is for whoever changes the saving code.

**The promise:** whatever EverydayCAD replaces, it has kept first. Changes that fit together are combined. Where they clash, what is in the file stays, and the other side's version is kept and shown.

## The history

- It is in the hidden `.everydaycad` folder beside the file. Each version has its contents, named by their SHA-256, and a small note: who saved it, when, what it was made from, and what changed in plain sentences. The first one is the file as it was before the history started, and says no name. The server remembers what it showed, so that also holds when another program is the first to change the file.
- **Who:** `you` for the app, `script` for Python with the name it gave, if any, and `other` for a change that some other program made. An agent can't pass for you, because this is a field of its own and not part of the name. A script that calls itself "you" is shown as `a script called "you"`.
- A version that wasn't used because of a clash is kept too, marked `unused`. It is in the list, but it is never what the file came from.
- The versions are numbered, so the order is right even if the computer's clock is not.

## Saving

App and Python save through the same code, in `saving.py`:

1. Take the lock: `.everydaycad/lock`, held through the operating system, which lets go of it if the program crashes. One for the folder.
2. Finish or take back a save that was cut off (see below).
3. Read the file. If it isn't the newest version in the history, another program changed it, so that becomes a version first.
4. If it isn't what this save started from, combine: what it started from, what is being saved, and what is there now.
5. Write the contents of the new version, then its note, marked as under way.
6. Swap the new file in, in a way that hands over whatever was there at that very moment. On Windows that is two renames that refuse to overwrite anything, and on Linux `renameat2` with `RENAME_EXCHANGE`. (`ReplaceFileW` looks made for this, but lost 33 of 356 changes in a test. The two renames lost none of 553.) If that isn't what step 3 read, a program that doesn't know the lock got in between: swap it back, and go again from step 3.
7. Mark the note as done. What was swapped out stays for at least 10 seconds and is then looked at again, as another program may still have been writing into it. If so, that is kept as an unused version.

Whoever saves always sends what it started from along with the result, so combining never depends on the history still having it.

If the file is gone, a save doesn't quietly make it again. The one saving has to say so (`make`), which the app does after telling you the file is gone.

If the file needs a newer EverydayCAD, nothing is saved in its place. In the app your version goes in a file of its own, and in Python `save` raises an error, also with `overwrite=True`. A version in the history that needs a newer one says so when you go back to it.

Without a history folder (a read-only one, say) saving still works, with a warning. Then a clash in the app makes a second file, as there is nowhere else to keep it.

### Cut off halfway

A note that is still marked as under way says that a save was cut off. The next look at the file, by anyone, sorts it out under the lock:

- The new file is first written under another name (`.partial`), so half of one is never taken for the whole.
- The file holds the new version: the save worked. Mark the note as done.
- The file holds anything else: it didn't. Keep the version as unused, so nothing is lost.
- There is no file, which can only be on Windows between the two renames: put back what was swapped out.
- Something was swapped out that isn't in the history: another program wrote it. Keep it, and never delete what can't be recognized.

### What can still go wrong

- A program that doesn't know the lock, had the file open, and is still writing into it more than 10 seconds after it was swapped out.
- On Windows the file is missing for about 0.2 ms during the swap. EverydayCAD's own reading waits for it, and up to 5 seconds if a swap is held up. It also never asks Windows for the real name of a file that may be swapped (`disk.real_path`), as the answer can be the name in the history folder. Another program could stumble.
- On a disk that can't swap (some network drives), step 6 is a check followed by a replace, with a tiny gap between them.
- The lock doesn't reach other computers. In a folder synced by OneDrive or the like, two computers are two programs that don't know each other's lock.
- If someone deletes the history while the connection is down, a save that is sent again can't be recognized. It is combined like any other.

## In the app

- The page keeps the version its edits are built on, and sends it with each save. If the server had to combine, the reply has the result, and the page shows it as a change from outside.
- If more was edited while the reply was on its way, the page doesn't take the result over. What it just sent becomes what its edits are built on, and the next save combines again.
- Each save has an id, which the history keeps. When the connection drops before the reply, the page sends the save again, and the server sees that it is already in. Without that, a change that an agent has since undone would come back.
- The server says which release it is from. If the page is from another one, as it was open before an update, it saves what it still has, takes in nothing, and asks to be loaded again.
- A page works in one folder for as long as it is open. Its address has an id for that folder, `?folder=`, and so has all that it asks the server. Another folder is another address: the page saves everything first, and then loads again. Only a draft that is saved in another folder, or a copy that is made there, goes there without loading. So two tabs can work in two folders, and nothing is ever saved in the wrong one, also not when the server is started again for another folder.
- The server only knows an id if a person chose that folder, by starting the app with it or in the app's own window. `folders.json`, in the EverydayCAD folder of the user (`%LOCALAPPDATA%\EverydayCAD` on Windows, `~/.local/share/everydaycad` on Linux), keeps the last 200, so a page finds its folder again after a restart.
- If the folder of a page is gone, the server hangs up on it. The page keeps what isn't saved, says so, and tries to connect until the folder is back. Then it saves.
- Nothing is saved during a drag.

## Scripts at work

While a script has the open file open, the app shows a border around the view, and who it is. So a person can hold off while changes are on their way. It is a hint and not a lock: both go on as usual, and changes are combined. This is in `working.py`.

- **The marker:** `ecad.open` makes a small file in `.everydaycad/open`, with the name of the file and the script's own name, `by`. The script holds it through the operating system, like the lock for saving. So it ends with the script, also if that crashes. A script that opens a file more than once has one marker for it.
- **The app** looks at the markers when it looks for changed files, four times a second. One that is held is a script at work. Once nobody holds it, the script has ended, and the app says for 60 more seconds that it was just working. An agent runs one script after another, and the next one takes over from there. A script that came and went between two looks shows too, by the time of its marker. The next script deletes markers that are over.
- **Only `ecad.open` does this.** The server reads files in its own way, so the app never shows itself.
- **A file without a history** gets its `.everydaycad` folder when a script opens it. Otherwise the first script on a file would never show. The history itself still starts with the first change.
- **Renamed:** the marker keeps the old name. If the app renames the file, or sees that something else did, it goes on showing the script under the new name. It only sees that for a file that is open in it and has a history. Otherwise there is no label until the next script.
- **Trouble** never stops a script. If the marker can't be made, such as in a read-only folder, there is just no label.
- On Windows, a folder can't be renamed or moved while a script that opened a file in it still runs. It can be deleted.

Not shown: an agent that is thinking, for longer than those 60 seconds or before its first script, and a program that writes the file directly. A script that only looks at the file is shown too, and so is a Python session that stays open.

## Drafts

A draft is a file that isn't saved yet (`engine/src/everydaycad/drafts.py`, and `web/src/server/drafts.ts` in the page). It is only in the server's memory. [Design decisions](decisions.md#documents) has the reasons.

- **Its name** can't be the name of a file: `draft:` and an id. Apart from that, a page opens and saves it with the same messages as a file. So changes from two tabs are combined, clashes are settled and undo works as they do for files. `draft:` alone asks for the one there is, or for an empty one. The page's address has the id, `#draft=`.
- **Building** needs no disk. The engine always gets the file's text, not its path. Only what is kept beside a file needs a folder: a picture to trace, or a STEP file. For those the page offers to save the draft first.
- **Throwing it away** empties it, which is a change like any other. So a second tab is told, and can undo it.
- **Saving** (`save_draft`) goes through the same lock and the same steps as a first save of a file, so the first version in the history is the draft as it was saved. If the name is taken, also by another program at that very moment, nothing is replaced. If it fails for any reason, the draft is still there.
- **Every page with that draft** is told where it went (`draft_saved`), and goes on in that file and folder without loading again. So undo goes back to before the save. What it hadn't sent yet is combined with the file. A page that comes later, with the old address, is told too, for as long as the server runs.
- **When the server stops**, the draft is gone from it. A page that is still open keeps its own copy, says so, and gives it back once there is a server again, under the same name. If someone began another draft meanwhile, the server keeps both.
- **After an update** the server was started again too. So a page from before it gives the draft back first, and only then asks to be loaded again. If another tab changed the same thing meanwhile, its draft goes back as one of its own, as there is no history that could keep the other side.
- Drafts have no history. The server only remembers the last 20 versions, to say what changed.

## Save as

Save as (`save_copy`) makes another file of what the page shows, and the page goes on in that one.

- **First the page saves** what it still has to, so the file from before has all that was done up to then. If something is in the way, such as a file that is gone or a full disk, it doesn't wait for that: then a copy somewhere else is the way out.
- **The copy** is made by the same steps as a file from a draft, so it never takes the place of anything. Its history begins with it, and says which version it came from. The pictures and imported files that it uses are copied first, and those that only undoing needs. One that is missing stays missing.
- **What is changed while the copy is made** goes in the copy, and not in the file from before.
- **Other tabs** stay in the file from before. Only the page that asked goes on in the copy (`copy_saved`). It connects to the folder of the copy, without loading again. If the reply gets lost, the page asks again with the same `save_id`, and hears that the copy is there.

## Undo, clashes and open sketches

**Undo** stays a line of whole versions. An agent's change is one more step on it, so Ctrl+Z after it takes back the agent's change, and says so. The Undo button in the message takes back only that change, even if you have gone on since: it combines the version before it with what is there now. Undoing is a save like any other, so the agent sees it, and combining doesn't bring it back.

**One change, sent aside:** that button, and settling a clash, send only a difference (`aside`), which can be based on an old version. It can never take the place of a whole file. If the file is gone or can't be read, the server refuses, and the page saves all it has first.

**New ids:** when something of yours gets a new id, the reply says so. The page then uses it everywhere: in what its edits are built on, in the versions to undo, in what is selected, and in the open sketch. Otherwise your next edit would land on the other side's thing.

**An open sketch** stays open when an agent changes it. ✗ takes back only what you drew since you opened it. Each time an agent changes the sketch, the page starts a new stretch of your work, and ✗ takes back every stretch by itself. If that clashes with what the agent did, you are asked. The page waits for the server before it says how it went. A new sketch that an agent has changed too is kept.

## Clashes

- **In the app:** the file keeps what the agent saved. The message has both values, and a button to use yours. Everything of yours that doesn't clash goes in at once. Your whole version is in the history as unused. Ctrl+Z right after also settles it, with your side, and Ctrl+Y asks again.
- **In Python:** `save()` raises `ConflictError` with both values, and writes nothing. The agent asks, then calls `save(choose=...)`. If the other side changes that value again in the meantime, it asks again. A choice only counts for the values that were shown. The agent's version is in the history as unused until it saves.

**New things with the same id** don't clash, such as a hole from each side. Both stay. The one that is saved second gets a new id, and what uses it follows (`apart.py`). The other one keeps its id, as others may know it by that. If both act on the same thing, such as two fillets of the same edge, it is still a choice.

**The same goes for what is drawn in a sketch.** A script that runs for a few seconds while you use the pen picks the same ids as the pen, such as `p3` and `l2`. Both drawings stay, and the pen goes on from your own point. That includes points in the very same place, such as the centers of two shapes, so that either drawing can be taken back without the other. Only what both sides drew exactly alike is kept once. Two sizes for one line are a choice, as it can only have one.

One case isn't noticed: a script measures a line, and while it runs you undo that line and draw another, which gets the same id. Then the size lands on the new line. The script's warning says that the line changed.

Changes can also be fine alone and wrong together. So every combined version remembers both sides, and can be shown as three pictures: yours, theirs, and both together.

## Going back

Going back to an old version is a change like any other. It goes on top, so it can be undone, and nothing after it is lost.

## Cleaning up

Once a day, after a save, under the lock:

- Everything from the last 3 days stays. Of older days, the last version of each stays.
- Always kept: versions with a name, unused ones, the newest 50, the last one that each script saved (`changes_in` needs it), and any that another file in the folder was made from.
- What is left points past what was deleted, and says all that changed since the version before it, and who did it.
- Notes are deleted before contents, so if this is cut off, only some unused contents are left for the next time.

## Renaming, moving, sharing, copying

- **Renamed** in its folder: the history follows, if the new file is the same one on the disk, holds the newest version, and the old name is gone. The open page follows too. A save to the old name finds it, if it was made from a version that this file held, also if another file has the old name by now. If it was also changed before anyone looked, it starts a new history, and the old one stays under the old name.
- **Renamed in the app:** the same, but under the lock (`rename` in `saving.py`). It never takes the place of another file, also not of one that appears at that very moment. A name that a file had which is gone now is refused too, as its history is still there and the two would get mixed up. Every open page hears the new name at once. A script that has the file open finds it when it saves, also after several new names. What is going to happen is written down first (`.renaming.json`), with every version that goes along. So if this is cut off, the next look at the folder finishes it, or forgets about it if the file didn't have its new name yet.
- **Moved with its folder:** the history comes along.
- **Moved alone, or sent to someone:** it starts a new history there. The file itself never holds old versions. The old history stays where it was, and goes on if the file comes back.
- **Copied**, also with Save as: the copy starts its own history, and knows which version it came from.
- **Deleted:** its history stays, and shows up again when there is a file with that name.
