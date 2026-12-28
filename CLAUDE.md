# Rules for agents

To do an issue, use the skill `issue`. To merge a pull request, use `finish`, and only if the user has told you to merge. Both are in `.claude/skills/`.

The repository is public. The user's name, address and folders never go in it.

## Before a pull request is merged

`npm run check` has to pass on this computer, for the commit that is pushed. GitHub doesn't check pull requests or `main`.

- Commit first, then run it. Its last line says `CHECK PASSED` or `CHECK FAILED`, with the counts, the time and the commit. Go by that line and the exit code. If it says that there are changes that aren't committed, it didn't check what you push.
- It keeps the result of each commit, and `npm run finish` refuses a commit without a passed one. GitHub doesn't stop a push to `main`, so nothing goes there in another way.
- One full check runs at a time, across all worktrees. Yours waits for its turn by itself, and that doesn't count as time. Run it in the background, as the wait can be longer than a command may take.
- Don't change files in the worktree while it runs. Then it fails, as nobody knows what it checked.
- While you work, run only the tests of what you change.
- If you changed the packaging, the dependencies or the launcher (`web/launcher/`, `web/start.ts`), run `npm run check:package` too. A new file in `web/src/` or `web/public/` isn't packaging.

## The tests have a time budget

The whole check should take 4 minutes. Over that it warns, and over 6 minutes it fails. Both numbers are in `test-budget.json`, and changing them needs the owner's yes.

- **The time belongs to whoever has the open pull request.** "Those tests aren't from my change" is no reason to leave it.
- Trimming tests from other work is always in scope.
- When it is over and the last line says that the computer was more than 70% busy, other work may have slowed it down. Then run it once more, and only once, before you trim anything. The second result counts, however busy the computer was. Put both lines in the pull request.
- If it is still over, bring it back to 4:00, not just under 6:00. The check lists the slowest tests and files.
- Make slow tests faster first: share what is slow to start, use smaller shapes, wait less, repeat random runs less often.
- Then make dormant those that add the least, such as near duplicates and long random runs. Keep at least one awake test for each feature and for each bug that was fixed.
- Never delete a test for being slow.

A dormant test is kept, but the check leaves it out. When you change an area, run its dormant tests by hand: `npm run dormant -- saving` runs those in files with "saving" in their path, and `npm run dormant` all of them.

To make one dormant:

- Engine: `@pytest.mark.dormant` above it, or `dormant(value)` from `engine/tests/dormant.py` for one value in `parametrize`.
- Page: `test("its name", { tags: "dormant" }, () => …)`.
