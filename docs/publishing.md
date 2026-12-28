# How changes reach GitHub and production

GitHub `main` is the shared copy. Every tool and account builds on it.

## Changes made on the Adaptive computer

When a change is finished, publish it. No one needs to approve this. In `/home/computer/agent-shelter`:

```bash
node scripts/publish-to-github.mjs "what changed and why"
```

This commits what changed in the folder, merges it with the latest `main`, runs the checks in
`scripts/publish.config.json` on the merged code and pushes `main` only if they pass. The longer
test suite runs on GitLab afterwards; if it fails, fix it next.

Publishing does not change production. To bring other people's merged work into the folder, add
`--sync`, then build, check and restart. That deploys their work, so do it only when the owner
asks. Add `--dry-run` to see what would be published first.

It never force-pushes, and it never replaces `main` with a copy of the folder:

| What happens | Result |
| --- | --- |
| Someone else merged work meanwhile | Both are kept |
| Both changed the same lines, or a check fails | Your work goes to an `adaptive/publish-*` branch. Open a pull request. `main` is unchanged |
| The folder holds an older copy of a file | `main` keeps the newer one. The file is listed |
| A secret or more than 20 deletions | Nothing is pushed |

Do not use `push-github.sh` or `pull-github.sh` for this any more: the push script copies the
whole folder over `main`, and the pull script copies `main` over unpublished edits.

The folder is shared. Publishing includes unfinished edits of other sessions working in it, so
read the file list it prints.

## Changes made anywhere else (Claude, Codex, Gemini, a laptop)

1. Start from the latest `main`: `git fetch origin && git switch -c <tool>/<topic> origin/main`.
2. One branch per task. Open a pull request into `main`, not into another feature branch.
3. If `main` moved, run `git merge origin/main` on your branch. Never force-push a shared branch.
4. After it is merged, it reaches production when someone runs `--sync` and builds on Adaptive.
