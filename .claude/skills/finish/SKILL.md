---
name: finish
description: Merges a pull request of this repository into main and closes its issue. Use it only if the user has told this session to merge. Having done the issue or opened the pull request isn't enough.
argument-hint: "[pull request number]"
---

# Merge a pull request

`npm run finish` is the only way onto `main`: no `gh pr merge`, no button on GitHub, and no push by hand.

1. Look at it, with the number of the pull request:

   ```bash
   npm run finish -- 12
   ```

   If it says `NOT READY`, don't work around it. Whoever has the pull request puts it right, with a new check.
2. Read the list of commits, what is under "To look at", and what the pull request says wasn't tested. Commits of another issue mean that you land that too. If the check took longer than its target, the pull request has to say what it did about that. A change to `docs/decisions.md`, `test-budget.json` or the dependencies needs the user's yes. If you can't find that yes, ask.
3. Run the last line that it shows. It lands exactly that commit and closes the issues. If `main` has moved on, it is refused, and the branch has to merge that and be checked again.
4. If it says `LAST ONE`, read the parent issue. Close it if everything it asks for is done. If not, say what is missing.
