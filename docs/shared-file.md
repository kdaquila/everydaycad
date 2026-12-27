# One shared file

How a person in the app and agents using Python work on one `.ecad.json` file without losing anything. This is for whoever changes the saving code.

**The promise:** whatever EverydayCAD replaces, it has kept first. Changes that fit together are combined. Where they clash, what is in the file stays, and the other side's version is kept and shown.

## The history

- It is in the hidden `.everydaycad` folder beside the file. Each version has its contents, named by their SHA-256, and a small note: who saved it, when, what it was made from, and what changed in plain sentences.
- **Who:** `you` for the app, `script` for Python with the name it gave, if any, and `other` for a change that some other program made. An agent can't pass for you, because this is a field of its own and not part of the name.
- A version that wasn't used because of a clash is kept too, marked `unused`. It is in the list, but it is never what the file came from.
- Times in one file's history always go up, even if the computer's clock is set back.

## Saving

App and Python save through the same code, in `saving.py`:

1. Take the lock: `.everydaycad/lock`, held through the operating system, which lets go of it if the program crashes. One for the folder.
2. Finish or take back a save that was cut off (see below).
3. Read the file. If it isn't the newest version in the history, another program changed it, so that becomes a version first.
4. If it isn't what this save started from, combine: what it started from, what is being saved, and what is there now.
5. Write the contents of the new version, then its note, marked as under way.
6. Swap the new file in, in a way that hands over whatever was there at that very moment. On Windows that is `ReplaceFileW` with a backup, and on Linux `renameat2` with `RENAME_EXCHANGE`. If that isn't what step 3 read, a program that doesn't know the lock got in between: swap it back, and go again from step 3.
7. Mark the note as done, then delete what was swapped out.

Whoever saves always sends what it started from along with the result, so combining never depends on the history still having it.

Without a history folder (a read-only one, say) saving still works, with a warning. Then a clash in the app makes a second file, as there is nowhere else to keep it.

### Cut off halfway

A note that is still marked as under way says that a save was cut off. The next look at the file, by anyone, sorts it out under the lock:

- The file holds the new version: the save worked. Mark the note as done.
- The file holds anything else: it didn't. Delete the note.
- There is no file, which can only be on Windows between two steps of `ReplaceFileW`: put back what was swapped out.

### What can still go wrong

- On Linux, a program that had the file open and writes into it after it was swapped out. On Windows it can't be swapped while someone is writing.
- On Windows the file is missing for an instant during the swap. EverydayCAD's own reading waits for it. Another program could stumble.
- On a disk that can't swap (some network drives), step 6 is a check followed by a replace, with a tiny gap between them.
- The lock doesn't reach other computers. In a folder synced by OneDrive or the like, two computers are two programs that don't know each other's lock.

## In the app

- The page keeps the version its edits are built on, and sends it with each save. If the server had to combine, the reply has the result, and the page shows it as a change from outside.
- If more was edited while the reply was on its way, the page doesn't take the result over. What it just sent becomes what its edits are built on, and the next save combines again.
- Each save has an id, which the history keeps. When the connection drops before the reply, the page sends the save again, and the server sees that it is already in. Without that, a change that an agent has since undone would come back.
- Nothing is saved during a drag.

**Undo** stays a line of whole versions. An agent's change is one more step on it, so Ctrl+Z after it takes back the agent's change, and says so. The Undo button in the message takes back only that change, even if you have gone on since: it combines the version before it with what is there now. Undoing is a save like any other, so the agent sees it, and combining doesn't bring it back.

## Clashes

- **In the app:** the file keeps what the agent saved. The message has both values, and a button to use yours. Everything of yours that doesn't clash goes in at once. Your whole version is in the history as unused.
- **In Python:** `save()` raises `ConflictError` with both values, and writes nothing. The agent asks, then calls `save(choose=...)`. If the other side changes that value again in the meantime, it asks again. The agent's version is in the history as unused until it saves.

Changes can also be fine alone and wrong together. So every combined version remembers both sides, and can be shown as three pictures: yours, theirs, and both together.

## Going back

Going back to an old version is a change like any other. It goes on top, so it can be undone, and nothing after it is lost.

## Cleaning up

Once a day, after a save, under the lock:

- Everything from the last 3 days stays. Of older days, the last version of each stays.
- Always kept: versions with a name, unused ones, the newest, and any that another file in the folder was made from.
- What is left points past what was deleted, and says all that changed since the version before it, and who did it.
- Notes are deleted before contents, so if this is cut off, only some unused contents are left for the next time.

## Renaming, moving, sharing, copying

- **Renamed** in its folder: the history follows, as the new file holds the newest version of one that is gone. The open page follows too. If it was also changed before anyone looked, it starts a new history, and the old one stays under the old name.
- **Moved with its folder:** the history comes along.
- **Moved alone, or sent to someone:** it starts a new history there. The file itself never holds old versions. The old history stays where it was, and goes on if the file comes back.
- **Copied:** the copy starts its own history, and knows which version it came from.
- **Deleted:** its history stays, and shows up again when there is a file with that name.
