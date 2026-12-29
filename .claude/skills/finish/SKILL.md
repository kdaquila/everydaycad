---
name: finish
description: Merges a pull request of this repository into main, closes its issue, and sees that the tests pass on main. Use it when you have done an issue and its pull request is ready, or when the user tells you to merge.
argument-hint: "[pull request number]"
---

# Merge a pull request

You may merge your own pull request, unless you were told not to, if nothing in it needs a second look:

- It was reviewed as the skill `issue` says, and the real problems are fixed.
- It doesn't change `docs/decisions.md`, `test-budget.json`, the number of machines, the dependencies or the settings of the repository, and makes no test dormant, unless the user said yes to that. If you can't find that yes, ask.

One of someone else only if the user told you to.

`npm run finish` is the only way onto `main`: no `gh pr merge`, no button on GitHub, and no push by hand.

1. Look at it, with the number of the pull request:

   ```bash
   npm run finish -- 12
   ```

   If it says `NOT READY`, don't work around it. Whoever has the pull request puts it right. If the tests on `main` fail, see below.
2. Read the list of commits, what is under "To look at", and what the pull request says wasn't tested. Commits of another issue mean that you land that too.
3. Run the last line that it shows. It lands exactly that commit and closes the issues. If `main` has moved on, it is refused, and the branch has to merge that and be checked again.
4. Wait in the background for the tests on `main`, with the command that it shows. You are done when they have passed.
5. If it said `LAST ONE`, then read the parent issue. Close it if everything it asks for is done. If not, say what is missing.

## If the tests fail on `main`

Nothing else lands until they pass. `npm run finish -- 12` names the first run that failed, and its commit.

- **That is your merge:** repair it right away.
- **It is an earlier one:** that session repairs it, so wait. If `gh pr list` has no "Repair main" after half an hour, do it yourself. If yours still fails once that repair is on `main`, repair yours.

To repair it:

1. Show that you are on it. Start a branch from `origin/main` with `git commit --allow-empty`, and push it. Open a draft pull request, with a title that starts with "Repair main" and the line that `npm run finish -- 12` asks for in its text: `Repairs main: <address of the failed run>`. Put nothing in it but the repair.
2. Fix it. If that takes long, take the change back instead: `git revert` the issue's own commits, one by one. Never revert the merge with `-m 1`, as that takes out the work of others. Look at `git diff --stat origin/main`, and open the issue again.
3. If you can't try it on the computer, push, and run the tests on the branch: `gh workflow run tests.yml --ref <branch>`.
4. Then it goes as any other: review, quick check, `gh pr ready`, `finish`, and wait for the tests again.
