# Triggers

pi's triggers extension and a Claude Code hook act on a trigger file (a doc,
skill file, topic or guidance file) when an event matches it. `core.ts` and `match.ts` hold the logic that does not
depend on the provider. `cli.ts` is the adapter for the Claude Code hook
(bundled as `pi/dist/triggers-cli.js`).

## Trigger files

- A doc: a `.md` file under `~/.agents/docs` or `.agents/docs` of the cwd
  and its ancestors up to the git root. A skill file: a `.md` file under a
  skill directory. pi reads the skills it loads. Claude Code reads
  `$CLAUDE_CONFIG_DIR/skills` (default `~/.claude/skills`) and
  `.claude/skills` of the ancestors. The frontmatter of a doc or skill file
  has match lists.
- A topic: a `triggers.yaml` in a doc directory, with match lists only. Its
  hint lists the files of its directory (`- <path>: <H1>`), without
  `triggers.yaml` and hidden names.
- A guidance file beside its targets, for an agent that works on them. Its
  name gives its targets:
  - `.agents.md`: its directory tree. The lookup goes up to a directory with
    `.git`, the home directory or `/`.
  - `.<s>.agents.md`: the files beside it whose name, without one leading
    dot, is `s` or starts with `s.` (`.foo.agents.md`: `foo.ts`,
    `foo.test.ts`, and `.zshrc.agents.md`: `zshrc`, `.zshrc`).

  Its frontmatter is optional and has no match lists. A guidance file does
  not act on an edit of itself.

## Match lists

Each is a non-empty list of strings. A file with `path` and `content`
lists matches a write only when both match: its path list the path, its
content list the new text. Such a file does not match the cwd, or an event
without new text (a read, a search, a delete, a shell write). For path OR
content, use two files that include shared prose with `@`.

- `prompt`: a word in the text the user typed, between non-word characters.
  Case-insensitive unless the entry has an uppercase letter.
- `content`: as `prompt`, in the new text of an edit or write.
- `path`: a glob. `**` matches any characters, `*` and `?` any but `/`. With
  a `/` it matches the canonical absolute path, without one the basename. A
  symlinked directory before the first wildcard resolves to its target.
  - Relative, as in gitignore (a `/` before the last character, not at the
    start, no `~/` or `**` start): against the directory that holds
    `.agents`, `.pi` or `.claude`, or for a user directory the git root of
    the cwd. `./name` matches only the base's `name`.
  - `!` excludes (quote it: `"!*.x"`). A list needs one entry that is not
    `!`, such as `"*"`.
  - An absolute or relative entry also matches the cwd.
- `command`: a command name that a shell call runs.

## Events and actions

| Event | Match |
|---|---|
| `cwd` | `path` against the cwd, at each event |
| `prompt` | `prompt` |
| `search` | `path` against the directory of a grep, find or ls |
| `read` | `path` of a read, or of a grep, find or ls of a file |
| `edit` | `path`, `content` or both of an edit of an existing file |
| `create` | `path`, `content` or both of a write or edit of a new file |
| `rewrite` | `path`, `content` or both of a write of an existing file |
| `delete` | `path` of a file that a shell call deletes |
| `command` | `command` of a shell call |

In pi, not Claude Code, a shell call also fires the events of the files it
reads, writes or deletes (`cat`, `sed -i`, `rm`). Where it may not touch a
file, `required` and `inject` become `hint`.

The action lists name events. An event that no list names gets `hint`.

- `hint`: `Doc: <path>.` once per session, for a `SKILL.md` the skill.
- `inject`: the body and its inclusions once per session.
- `required`: a block of the call until the agent has read the file or
  loaded its skill. The first block holds the body. Not under `/tmp`
  unless `scratch: true`. Not for `cwd` or `prompt`.
- `none`: nothing.

A body over `injection.fileLimit` (pi setting, default 5,000 characters)
gives a pointer instead of its text. An event in two lists, another form or
the old keys (`triggers`, `require`, `inject: true`) are errors: the file
is skipped until it is fixed, and the other files still act. Other keys
(`name`, `description`) are ignored.

```yaml
---
prompt: [neovim, nvim]
path: ["lua/**", "*.lua"]
required: [edit, create, rewrite]
none: [cwd]
---
```
