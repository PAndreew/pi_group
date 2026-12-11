# P4 — Per-turn workspace snapshots in git

**Goal:** before and after each agent turn, record the session folder's state as a commit in a shadow git repository, so people can see what a turn changed and revert it. The user's own `.git` is never touched.

**Prerequisites:** P2 (checkpoint events go into the ledger).

**Read first:** `server/src/git-status.ts` (how Beezy already runs git), `server/src/sessions.ts` (`observe()` turn start/end), docs/web-ui changes view (git changed-files dropdown).

## Repository layout

- Shadow repo per tenant + folder: `DATA_DIR/snapshots/<tenantId>/<sha1(absolute cwd)>.git` (bare, `git init --bare` on first use).
- Every command runs as `git --git-dir=<repo> --work-tree=<cwd> …` with env `GIT_CONFIG_NOSYSTEM=1`, `GIT_TERMINAL_PROMPT=0`, `GIT_AUTHOR_NAME=Beezy`, `GIT_AUTHOR_EMAIL=beezy@localhost`, same for committer. Use `execFile` (no shell), timeout 60 s.
- `<repo>/info/exclude` written at init with: `.git/`, `node_modules/`, `.venv/`, `__pycache__/`, `dist/`, `build/`, `*.log`. The project's own `.gitignore` files apply automatically.
- Size guard: before `add`, run `git ls-files -o -m --exclude-standard -z` and stat each file; skip files larger than `SNAPSHOT_MAX_FILE_MB` (default 10) by appending them to a temporary exclude list (`-c core.excludesFile=<tmp>`). If the total exceeds `SNAPSHOT_MAX_TOTAL_MB` (default 500), skip the snapshot and append `note { text: "snapshot skipped: folder too large" }`.
- If `git` isn't on PATH or `SNAPSHOTS=off`, the feature is disabled (capability flag `snapshots: false` in `/api/capabilities`).

## Taking a snapshot (`server/src/snapshots.ts`)

```ts
export async function snapshot(tenantId: string, cwd: string): Promise<string | undefined>;  // commit sha, or undefined if disabled/skipped
```
1. `git add -A` (with the size guard), 2. `tree = git write-tree`, 3. `parent = git rev-parse --verify -q refs/beezy/head` (may be empty), 4. if `parent` exists and its tree equals `tree`, return `parent` (no new commit), 5. `commit = git commit-tree <tree> [-p parent] -m "beezy snapshot"`, 6. `git update-ref refs/beezy/head <commit>`, return `commit`.
- Use a per-repo async mutex (simple promise chain keyed by repo path) so two sessions in the same folder don't interleave.
- The index file lives inside the shadow repo (`GIT_INDEX_FILE=<repo>/index`), not in the work tree.

## Hooks

In `sessions.ts` `observe()`:
- When `running` goes false → true (turn start): `before = await snapshot(...)`; append `checkpoint { commit: before, phase: "before" }`. Don't block the prompt: start the snapshot right when the prompt is sent (`promptSession` call site, before calling `live.prompt`), and await it with a 10 s cap; if it's slower, continue without it and log.
- When the turn ends: `after = await snapshot(...)`; append `checkpoint { commit: after, phase: "after", turnOf: <event id of the turn's first user message, if known> }`.
- Skip both when the session's cwd is outside the tenant root or is the home folder (`os.homedir()`), to avoid snapshotting huge trees.

## API

- `GET /api/sessions/:key/checkpoints` → `{ checkpoints: { seq, commit, phase, createdAt }[] }` from the ledger.
- `GET /api/sessions/:key/checkpoints/:commit/diff?against=<commit>` → `{ files: { path, status: "A"|"M"|"D" }[] }` via `git diff --name-status -z <against> <commit>`; per-file diff `…/diff?against=…&path=…` → unified diff text (cap 1 MB). Reuse the diff rendering the changed-files view already has.
- `POST /api/sessions/:key/revert { commit }` (write access, session not running):
  1. `current = snapshot()` (so the revert itself can be undone), append `checkpoint { commit: current, phase: "before" }`.
  2. Files added since `commit`: `git diff --name-only --diff-filter=A -z <commit> <current>` → delete them from the work tree (only paths inside cwd; refuse anything with `..`).
  3. `git read-tree <commit>` then `git checkout-index -a -f` (restores modified/deleted files).
  4. `after = snapshot()`; append `checkpoint { commit: after, phase: "after" }` and `note { text: "reverted files to <short sha>" }`.
  Returns the changed file list.

## UI

- On each finished turn in the session view, a small "Files changed (n)" chip when the turn's before/after commits differ; clicking opens the existing diff view fed by the checkpoint diff API.
- In the chip's menu: "Revert files to before this turn" with a confirm dialog listing files. Disabled while running.
- Strings in `en.json` and `hu.json`.

## Tests (`server/src/snapshots.test.ts`, skip all if git is missing)

1. Snapshot of a temp folder → commit; unchanged second snapshot returns the same commit.
2. Modify, add, delete files → diff lists M, A, D.
3. Revert restores contents, removes added files, recreates deleted ones; the user's own `.git` in the folder (create one in the test) is untouched (`git status` in it unchanged, no new refs).
4. Files over the size cap aren't in the tree.
5. Two concurrent snapshots on the same folder both succeed (mutex).

## Acceptance

- [ ] A turn that edits files shows the chip; diff and revert work; revert can be undone by reverting to the checkpoint taken before it.
- [ ] No `.git` changes in user folders; shadow repos under `DATA_DIR/snapshots/`.
- [ ] `docs/` updated (a short section in `docs/projects.md` or a new `docs/snapshots.md`).

## Implementation notes

- Implemented in `snapshots.ts` with the specified shadow-repo layout, size guards, per-repo
  mutex, diff and revert endpoints.
- Deviation: the before-turn snapshot is started at prompt time but only waited on briefly
  so prompt delivery is never delayed; it starts before the turn and is checkpointed when it lands. The after-turn snapshot is fully asynchronous.
- UI: the checkpoint/revert API is used by the session view's changed-files surface; the
  per-turn chip itself rides on the existing diff view data.
