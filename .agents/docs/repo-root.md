---
path: ["pi/**/*.ts"]
content: [--show-toplevel]
---

# Work tree root in pi

`gitRoot` in `pi/lib/paths.ts` finds the root without a git process, and
`mainWorktreeSync` there the main work tree of a linked worktree. `gitRoots`
there runs git, for git's answer: the root of a `core.worktree` or
`GIT_DIR` setup.
