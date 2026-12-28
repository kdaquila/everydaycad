---
name: issue
description: How a GitHub issue of this repository is done, from start to pull request. Use it whenever you are told to do, fix, build or continue an issue ("do issue 12"), or to review your work or open a pull request here, before you do anything else.
argument-hint: "[issue number]"
---

# Do an issue

Go through all four parts, in order. The issue is the yes to do it, so don't wait for another one. `CLAUDE.md` has the rules for the check and the tests.

## 1. Start

- Read `gh issue view 12 --json title,body,comments,parent`, the parent's text in the same way, and `docs/decisions.md`. If someone else has a branch or an open pull request for it, stop and say so.
- Set the issue to In progress right away, and then its parent, if it has one:

  ```bash
  gh api graphql -f status=IS_kgAE -f issue="$(gh issue view 12 --json id --jq .id)" -f query='mutation($issue: ID!, $status: ID!) { setIssueStatus(input: {issueId: $issue, statusId: $status}) { issue { number status { name } } } }'
  ```

- Work on your own branch in your own worktree, never in the main folder. After a `git fetch`, look at `git log origin/main..HEAD`. All sessions commit under the same name, so go by the issue numbers in the messages:
  - Commits for another issue: start your own branch with `git switch -c <name> origin/main`, unless you were told to build on them.
  - Commits for this issue: go on from them if you were told to continue it. If not, stop and say so.
- Then merge `origin/main` in, and `npm ci`.

## 2. Build

- **Ask the user first** if it needs something else than `docs/decisions.md` says, or a new dependency. GPL is never fine.
- Do what the issue asks. For other problems that you find, open an issue or mention them.
- Write the app and the docs in plain words, and match what is there.
- Add a test that fails without your change. Run only the tests of what you change.
- Commit at every good point, with the issue's number in the message, as `(#12)`. Never change the name and address that the clone is set to.
- If there is something to see, try it in the running app (`npm run dev`), the way a person would. `docs/try-it.md` helps. Stop only programs that you started.

## 3. Review

- Commit, then run the `code-review` skill that Claude Code has, as `medium origin/main...<your branch>`. Not with `HEAD`, as it may look in another folder. It has to name files that you changed. If it doesn't, run it once more. If it still doesn't, start the fresh agent below even for a small fix, and tell it to read `git diff origin/main...<your branch>` for faults as well. Say so in the pull request.
- For more than a small fix, start a fresh agent, one in all. Tell it only the issue's number, the branch, and to find where the work doesn't do what the issue asks, by trying it. Not what you think of it, or where you have doubts.
- Look into each finding yourself, and fix the real ones. Then run the tests of it, and try the app again.
- Keep a list of what you didn't fix, and why.

## 4. Pull request

1. Merge `origin/main` in again, then `npm ci`. Never rebase or force-push.
2. Run the dormant tests of what you changed. Once, here, and not after every fix, as they are heavy. If they wait for their turn, they say so. Don't stop those of others.
3. `npm run check -- package`, then commit everything.
4. Write the text of the pull request in a file outside the worktree. Say what it does and why, what the review found and what you left, and plainly **what you didn't test**. Fill in the template, with `Closes #12`. Any "close" or "fix" before a number closes that issue, also in "doesn't close #13", and in commit messages.
5. `npm run finish -- --text <that file>`. It has to say `READY TO PUSH`. It also finds private things (it doesn't see the title, so look at that yourself), which can't be taken back once they are public. If it finds some, take them out of the commits that have them, before you push. Then push, and open the pull request with that file.
6. Wait for the check in the background: `gh pr checks 12 --watch`. If it says that there are no checks, GitHub hasn't started yet, so ask again a little later. If it fails or is over its target, fix that, as `CLAUDE.md` says, and push again. In the end `npm run finish -- 12` has to say `READY`.
7. Set the issue to In review: the command above, with `IS_kgAI`. The parent stays In progress.

Then stop. Merging is another step, `finish`, and only for who was told to. Report the link, the full commit, what `npm run finish -- 12` says about the check, and what you didn't test.
