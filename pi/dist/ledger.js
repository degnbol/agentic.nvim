import { createRequire } from "node:module"; const require = createRequire(import.meta.url);

// ../pi/ledger.ts
import { existsSync as existsSync4, readFileSync as readFileSync2, rmSync as rmSync4 } from "node:fs";
import { dirname as dirname3, join as join4, relative } from "node:path";

// ../pi/lib/activity.ts
import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// ../pi/lib/process.ts
function processExists(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== "ESRCH";
  }
}

// ../pi/lib/activity.ts
var MAX_AGE_MS = 24 * 60 * 60 * 1e3;
var sessionWriter = (sessionId) => `pi-${sessionId}`;
var activityDir = (commonDir) => join(commonDir, "agentic", "activity");
function readEntries(file) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return /* @__PURE__ */ new Map();
    throw error;
  }
  const entries = /* @__PURE__ */ new Map();
  for (const line of text.split("\n")) {
    try {
      const entry = JSON.parse(line);
      if (typeof entry.id === "string" && typeof entry.start === "number") entries.set(entry.id, entry);
    } catch {
    }
  }
  return entries;
}
async function beginActivity(commonDir, writer, id, paths) {
  const dir = activityDir(commonDir);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${writer}.jsonl`);
  const now = Date.now();
  for (const name of readdirSync(dir)) {
    const other = join(dir, name);
    const stat = statSync(other, { throwIfNoEntry: false });
    if (other !== file && stat !== void 0 && stat.mtimeMs < now - MAX_AGE_MS) rmSync(other, { force: true });
  }
  const own = [...readEntries(file).values()];
  const kept = own.filter((entry2) => (entry2.end ?? entry2.start) >= now - MAX_AGE_MS);
  if (kept.length < own.length) writeFileSync(file, kept.map((entry2) => `${JSON.stringify(entry2)}
`).join(""));
  const entry = { id, pid: process.pid, start: now, ...paths && { paths } };
  appendFileSync(file, `${JSON.stringify(entry)}
`);
  let ended = false;
  return async () => {
    if (ended) return;
    ended = true;
    appendFileSync(file, `${JSON.stringify({ ...entry, end: Date.now() })}
`);
  };
}
async function overlappingEntries(commonDir, start, end, except) {
  const dir = activityDir(commonDir);
  let names;
  try {
    names = readdirSync(dir).filter((name) => name.endsWith(".jsonl") && name !== `${except}.jsonl`);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  return names.flatMap(
    (name) => [...readEntries(join(dir, name)).values()].filter((entry) => entry.start <= end && (entry.end ?? (processExists(entry.pid) ? Number.POSITIVE_INFINITY : entry.start)) >= start).map((entry) => ({ writer: name.slice(0, -".jsonl".length), ...entry.paths && { paths: entry.paths } }))
  );
}

// ../pi/lib/edits.ts
function editableText(raw) {
  return raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}

// ../pi/lib/git-commit.ts
import { execFile } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, rmSync as rmSync2 } from "node:fs";
import { tmpdir } from "node:os";
import { join as join2 } from "node:path";
var REMOVED = `0 ${"0".repeat(40)}`;
function run(root, args, options = {}) {
  return new Promise((done, fail) => {
    const child = execFile("git", args, { cwd: root, env: { ...process.env, GIT_LITERAL_PATHSPECS: "1", ...options.env }, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error !== null && typeof error.code !== "number") fail(error);
      else done({ code: error === null ? 0 : error.code, stdout, stderr });
    });
    child.stdin?.on("error", () => {
    });
    child.stdin?.end(options.input ?? "");
  });
}
async function gitOut(root, args, options = {}) {
  const result = await run(root, args, options);
  if (result.code !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr.trim()}`);
  return result.stdout.trim();
}
function entryOf(lines, path) {
  for (const line of lines.split("\0")) {
    const tab = line.indexOf("	");
    if (tab < 0 || line.slice(tab + 1) !== path) continue;
    const [mode, second, third] = line.slice(0, tab).split(" ");
    if (second === "blob") return { mode, sha: third };
    if (third === "0") return { mode, sha: second };
  }
  return void 0;
}
var indexInfo = (blob) => blob === void 0 ? REMOVED : `${blob.mode} ${blob.sha}`;
async function treeBlob(root, commit, path) {
  return commit === void 0 ? void 0 : entryOf(await gitOut(root, ["ls-tree", "-z", commit, "--", path]), path);
}
async function blobContent(root, sha) {
  const result = await run(root, ["cat-file", "blob", sha]);
  return result.code === 0 ? result.stdout : void 0;
}
function writeBlob(root, path, content) {
  return gitOut(root, ["hash-object", "-w", "--stdin", path === void 0 ? "--no-filters" : `--path=${path}`], { input: content });
}
var SNAPSHOT_IDENTITY = { name: "agentic", email: "agentic@localhost" };
async function snapshotCommit(root, parents, path, text) {
  const dir = mkdtempSync(join2(tmpdir(), "git-snapshot-"));
  const { name, email } = SNAPSHOT_IDENTITY;
  const env = {
    GIT_INDEX_FILE: join2(dir, "index"),
    GIT_AUTHOR_NAME: name,
    GIT_AUTHOR_EMAIL: email,
    GIT_COMMITTER_NAME: name,
    GIT_COMMITTER_EMAIL: email
  };
  try {
    await gitOut(root, parents.length ? ["read-tree", parents[0]] : ["read-tree", "--empty"], { env });
    const old = await treeBlob(root, parents[0], path);
    const blob = text === void 0 ? void 0 : { mode: old?.mode ?? "100644", sha: await writeBlob(root, void 0, text) };
    await gitOut(root, ["update-index", "--index-info"], { env, input: `${indexInfo(blob)}	${path}
` });
    const tree = await gitOut(root, ["write-tree"], { env });
    return await gitOut(root, ["commit-tree", "--no-gpg-sign", tree, ...parents.flatMap((parent) => ["-p", parent]), "-m", "snapshot"], { env });
  } finally {
    rmSync2(dir, { recursive: true, force: true });
  }
}

// ../pi/lib/git-tree.ts
import { copyFileSync, existsSync as existsSync2, mkdirSync as mkdirSync2, rmSync as rmSync3, statSync as statSync2 } from "node:fs";
import { dirname } from "node:path";
var GITLINK = "160000";
async function gitOk(root, args, env) {
  const result = await run(root, args, { env });
  if (result.code !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr.trim()}`);
  return result.stdout.trim();
}
var seeds = /* @__PURE__ */ new Map();
function stampOf(file) {
  const stat = statSync2(file, { throwIfNoEntry: false });
  return stat === void 0 ? "none" : `${stat.mtimeMs}:${stat.size}:${stat.ino}`;
}
async function worktreeTree(root, index) {
  const env = { GIT_INDEX_FILE: index };
  const gitlinks = await seed(root, index);
  const excluded = gitlinks.map((path) => `:(exclude,literal)${path}`);
  await gitOk(root, ["add", "-A", "--", ".", ...excluded], { ...env, GIT_LITERAL_PATHSPECS: "0" });
  return gitOk(root, ["write-tree"], env);
}
async function seed(root, index) {
  const known = seeds.get(index);
  const shared = known?.shared ?? await gitOk(root, ["rev-parse", "--path-format=absolute", "--git-path", "index"]);
  const stamp = stampOf(shared);
  if (known?.stamp === stamp && existsSync2(index)) return known.gitlinks;
  mkdirSync2(dirname(index), { recursive: true });
  try {
    copyFileSync(shared, index);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    rmSync3(index, { force: true });
  }
  const env = { GIT_INDEX_FILE: index };
  const gitlinks = [];
  const flagged = [];
  for (const line of (await gitOk(root, ["ls-files", "-s", "-v", "-z"], env)).split("\0")) {
    const tab = line.indexOf("	");
    if (tab < 0) continue;
    const [tag, mode] = line.slice(0, tab).split(" ");
    const path = line.slice(tab + 1);
    if (mode === GITLINK) gitlinks.push(path);
    else if (tag === "S" || tag !== tag.toUpperCase()) flagged.push(line.slice(tag.length + 1));
  }
  if (flagged.length) {
    const result = await run(root, ["update-index", "-z", "--index-info"], { env, input: `${flagged.join("\0")}\0` });
    if (result.code !== 0) throw new Error(`git update-index failed: ${result.stderr.trim()}`);
  }
  seeds.set(index, { shared, stamp, gitlinks });
  return gitlinks;
}
async function treeChanges(root, from, to) {
  const result = await run(root, ["diff-tree", "-r", "-z", "--no-renames", from, to]);
  if (result.code !== 0) throw new Error(`git diff-tree failed: ${result.stderr.trim()}`);
  const fields = result.stdout.split("\0");
  const present = (mode, sha) => /^0+$/.test(mode) ? void 0 : sha;
  const changes = [];
  for (let k = 0; k + 1 < fields.length; k += 2) {
    const [oldMode, newMode, oldSha, newSha] = fields[k].slice(1).split(" ");
    if (oldMode === GITLINK || newMode === GITLINK) continue;
    const before = present(oldMode, oldSha);
    const after = present(newMode, newSha);
    changes.push({ path: fields[k + 1], mode: after === void 0 ? oldMode : newMode, before, after });
  }
  return changes;
}

// ../pi/lib/ledger.ts
import { createHash } from "node:crypto";

// ../pi/node_modules/diff/libesm/util/string.js
function hasOnlyWinLineEndings(string) {
  return string.includes("\r\n") && !string.startsWith("\n") && !string.match(/[^\r]\n/);
}
function hasOnlyUnixLineEndings(string) {
  return !string.includes("\r\n") && string.includes("\n");
}

// ../pi/node_modules/diff/libesm/patch/line-endings.js
function unixToWin(patch) {
  if (Array.isArray(patch)) {
    return patch.map((p) => unixToWin(p));
  }
  return Object.assign(Object.assign({}, patch), { hunks: patch.hunks.map((hunk) => Object.assign(Object.assign({}, hunk), { lines: hunk.lines.map((line, i) => {
    var _a;
    return line.startsWith("\\") || line.endsWith("\r") || ((_a = hunk.lines[i + 1]) === null || _a === void 0 ? void 0 : _a.startsWith("\\")) ? line : line + "\r";
  }) })) });
}
function winToUnix(patch) {
  if (Array.isArray(patch)) {
    return patch.map((p) => winToUnix(p));
  }
  return Object.assign(Object.assign({}, patch), { hunks: patch.hunks.map((hunk) => Object.assign(Object.assign({}, hunk), { lines: hunk.lines.map((line) => line.endsWith("\r") ? line.substring(0, line.length - 1) : line) })) });
}
function isUnix(patch) {
  if (!Array.isArray(patch)) {
    patch = [patch];
  }
  return !patch.some((index) => index.hunks.some((hunk) => hunk.lines.some((line) => !line.startsWith("\\") && line.endsWith("\r"))));
}
function isWin(patch) {
  if (!Array.isArray(patch)) {
    patch = [patch];
  }
  return patch.some((index) => index.hunks.some((hunk) => hunk.lines.some((line) => line.endsWith("\r")))) && patch.every((index) => index.hunks.every((hunk) => hunk.lines.every((line, i) => {
    var _a;
    return line.startsWith("\\") || line.endsWith("\r") || ((_a = hunk.lines[i + 1]) === null || _a === void 0 ? void 0 : _a.startsWith("\\"));
  })));
}

// ../pi/node_modules/diff/libesm/patch/parse.js
function parsePatch(uniDiff) {
  const diffstr = uniDiff.split(/\n/), list = [];
  let i = 0;
  function isGitDiffHeader(line) {
    return /^diff --git /.test(line);
  }
  function isDiffHeader(line) {
    return isGitDiffHeader(line) || /^Index:\s/.test(line) || /^diff(?: -r \w+)+\s/.test(line);
  }
  function isFileHeader(line) {
    return /^(---|\+\+\+)\s/.test(line);
  }
  function isHunkHeader(line) {
    return /^@@\s/.test(line);
  }
  function parseIndex() {
    var _a;
    const index = {};
    index.hunks = [];
    list.push(index);
    let seenDiffHeader = false;
    while (i < diffstr.length) {
      const line = diffstr[i];
      if (isFileHeader(line) || isHunkHeader(line)) {
        break;
      }
      if (isGitDiffHeader(line)) {
        if (seenDiffHeader) {
          return;
        }
        seenDiffHeader = true;
        index.isGit = true;
        const paths = parseGitDiffHeader(line);
        if (paths) {
          index.oldFileName = paths.oldFileName;
          index.newFileName = paths.newFileName;
        }
        i++;
        while (i < diffstr.length) {
          const extLine = diffstr[i];
          if (isFileHeader(extLine) || isHunkHeader(extLine) || isDiffHeader(extLine)) {
            break;
          }
          const renameFromMatch = /^rename from (.*)/.exec(extLine);
          if (renameFromMatch) {
            index.oldFileName = "a/" + unquoteIfQuoted(renameFromMatch[1]);
            index.isRename = true;
          }
          const renameToMatch = /^rename to (.*)/.exec(extLine);
          if (renameToMatch) {
            index.newFileName = "b/" + unquoteIfQuoted(renameToMatch[1]);
            index.isRename = true;
          }
          const copyFromMatch = /^copy from (.*)/.exec(extLine);
          if (copyFromMatch) {
            index.oldFileName = "a/" + unquoteIfQuoted(copyFromMatch[1]);
            index.isCopy = true;
          }
          const copyToMatch = /^copy to (.*)/.exec(extLine);
          if (copyToMatch) {
            index.newFileName = "b/" + unquoteIfQuoted(copyToMatch[1]);
            index.isCopy = true;
          }
          const newFileModeMatch = /^new file mode (\d+)/.exec(extLine);
          if (newFileModeMatch) {
            index.isCreate = true;
            index.newMode = newFileModeMatch[1];
          }
          const deletedFileModeMatch = /^deleted file mode (\d+)/.exec(extLine);
          if (deletedFileModeMatch) {
            index.isDelete = true;
            index.oldMode = deletedFileModeMatch[1];
          }
          const oldModeMatch = /^old mode (\d+)/.exec(extLine);
          if (oldModeMatch) {
            index.oldMode = oldModeMatch[1];
          }
          const newModeMatch = /^new mode (\d+)/.exec(extLine);
          if (newModeMatch) {
            index.newMode = newModeMatch[1];
          }
          if (/^Binary files /.test(extLine)) {
            index.isBinary = true;
          }
          i++;
        }
        continue;
      } else if (isDiffHeader(line)) {
        if (seenDiffHeader) {
          return;
        }
        seenDiffHeader = true;
        const headerMatch = /^(?:Index:|diff(?: -r \w+)+)\s+/.exec(line);
        if (headerMatch) {
          index.index = line.substring(headerMatch[0].length).trim();
        }
      }
      i++;
    }
    parseFileHeader(index);
    parseFileHeader(index);
    if (index.oldFileName === void 0 !== (index.newFileName === void 0)) {
      throw new Error("Missing " + (index.oldFileName !== void 0 ? '"+++ ..."' : '"--- ..."') + " file header for " + ((_a = index.oldFileName) !== null && _a !== void 0 ? _a : index.newFileName));
    }
    while (i < diffstr.length) {
      const line = diffstr[i];
      if (isDiffHeader(line) || isFileHeader(line) || /^===================================================================/.test(line)) {
        break;
      } else if (isHunkHeader(line)) {
        index.hunks.push(parseHunk());
      } else {
        i++;
      }
    }
  }
  function parseGitDiffHeader(line) {
    const rest = line.substring("diff --git ".length);
    if (rest.startsWith('"')) {
      const oldPath = parseQuotedFileName(rest);
      if (oldPath === null) {
        return null;
      }
      const afterOld = rest.substring(oldPath.rawLength + 1);
      let newFileName;
      if (afterOld.startsWith('"')) {
        const newPath = parseQuotedFileName(afterOld);
        if (newPath === null) {
          return null;
        }
        newFileName = newPath.fileName;
      } else {
        newFileName = afterOld;
      }
      return {
        oldFileName: oldPath.fileName,
        newFileName
      };
    }
    const quoteIdx = rest.indexOf('"');
    if (quoteIdx > 0) {
      const oldFileName = rest.substring(0, quoteIdx - 1);
      const newPath = parseQuotedFileName(rest.substring(quoteIdx));
      if (newPath === null) {
        return null;
      }
      return {
        oldFileName,
        newFileName: newPath.fileName
      };
    }
    if (rest.startsWith("a/")) {
      const splits = [];
      let idx = 0;
      while (true) {
        idx = rest.indexOf(" b/", idx + 1);
        if (idx === -1) {
          break;
        }
        splits.push(idx);
      }
      if (splits.length > 0) {
        const mid = splits[Math.floor(splits.length / 2)];
        return {
          oldFileName: rest.substring(0, mid),
          newFileName: rest.substring(mid + 1)
        };
      }
    }
    return null;
  }
  function unquoteIfQuoted(s) {
    if (s.startsWith('"')) {
      const parsed = parseQuotedFileName(s);
      if (parsed) {
        return parsed.fileName;
      }
    }
    return s;
  }
  function parseQuotedFileName(s) {
    if (!s.startsWith('"')) {
      return null;
    }
    let result = "";
    let j = 1;
    while (j < s.length) {
      if (s[j] === '"') {
        return { fileName: result, rawLength: j + 1 };
      }
      if (s[j] === "\\" && j + 1 < s.length) {
        j++;
        switch (s[j]) {
          case "a":
            result += "\x07";
            break;
          case "b":
            result += "\b";
            break;
          case "f":
            result += "\f";
            break;
          case "n":
            result += "\n";
            break;
          case "r":
            result += "\r";
            break;
          case "t":
            result += "	";
            break;
          case "v":
            result += "\v";
            break;
          case "\\":
            result += "\\";
            break;
          case '"':
            result += '"';
            break;
          case "0":
          case "1":
          case "2":
          case "3":
          case "4":
          case "5":
          case "6":
          case "7": {
            if (j + 2 >= s.length || s[j + 1] < "0" || s[j + 1] > "7" || s[j + 2] < "0" || s[j + 2] > "7") {
              return null;
            }
            const bytes = [parseInt(s.substring(j, j + 3), 8)];
            j += 3;
            while (s[j] === "\\" && s[j + 1] >= "0" && s[j + 1] <= "7") {
              if (j + 3 >= s.length || s[j + 2] < "0" || s[j + 2] > "7" || s[j + 3] < "0" || s[j + 3] > "7") {
                return null;
              }
              bytes.push(parseInt(s.substring(j + 1, j + 4), 8));
              j += 4;
            }
            result += new TextDecoder("utf-8").decode(new Uint8Array(bytes));
            continue;
          }
          // Note that in C, there are also three kinds of hex escape sequences:
          // - \xhh
          // - \uhhhh
          // - \Uhhhhhhhh
          // We do not bother to parse them here because, so far as we know,
          // they are never emitted by any tools that generate unified diff
          // format diffs, and so for now jsdiff does not consider them legal.
          default:
            return null;
        }
      } else {
        result += s[j];
      }
      j++;
    }
    return null;
  }
  function parseFileHeader(index) {
    const fileHeaderMatch = /^(---|\+\+\+)\s+/.exec(diffstr[i]);
    if (fileHeaderMatch) {
      const prefix = fileHeaderMatch[1], data = diffstr[i].substring(3).trim().split("	", 2), header = (data[1] || "").trim();
      let fileName = data[0];
      if (fileName.startsWith('"')) {
        fileName = unquoteIfQuoted(fileName);
      } else {
        fileName = fileName.replace(/\\\\/g, "\\");
      }
      if (prefix === "---") {
        index.oldFileName = fileName;
        index.oldHeader = header;
      } else {
        index.newFileName = fileName;
        index.newHeader = header;
      }
      i++;
    }
  }
  function parseHunk() {
    var _a;
    const chunkHeaderIndex = i, chunkHeaderLine = diffstr[i++], chunkHeader = chunkHeaderLine.split(/@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
    const hunk = {
      oldStart: +chunkHeader[1],
      oldLines: typeof chunkHeader[2] === "undefined" ? 1 : +chunkHeader[2],
      newStart: +chunkHeader[3],
      newLines: typeof chunkHeader[4] === "undefined" ? 1 : +chunkHeader[4],
      lines: []
    };
    if (hunk.oldLines === 0) {
      hunk.oldStart += 1;
    }
    if (hunk.newLines === 0) {
      hunk.newStart += 1;
    }
    let addCount = 0, removeCount = 0;
    for (; i < diffstr.length && (removeCount < hunk.oldLines || addCount < hunk.newLines || ((_a = diffstr[i]) === null || _a === void 0 ? void 0 : _a.startsWith("\\"))); i++) {
      const operation = diffstr[i].length == 0 && i != diffstr.length - 1 ? " " : diffstr[i][0];
      if (operation === "+" || operation === "-" || operation === " " || operation === "\\") {
        hunk.lines.push(diffstr[i]);
        if (operation === "+") {
          addCount++;
        } else if (operation === "-") {
          removeCount++;
        } else if (operation === " ") {
          addCount++;
          removeCount++;
        }
      } else {
        throw new Error(`Hunk at line ${chunkHeaderIndex + 1} contained invalid line ${diffstr[i]}`);
      }
    }
    if (!addCount && hunk.newLines === 1) {
      hunk.newLines = 0;
    }
    if (!removeCount && hunk.oldLines === 1) {
      hunk.oldLines = 0;
    }
    if (addCount !== hunk.newLines) {
      throw new Error("Added line count did not match for hunk at line " + (chunkHeaderIndex + 1));
    }
    if (removeCount !== hunk.oldLines) {
      throw new Error("Removed line count did not match for hunk at line " + (chunkHeaderIndex + 1));
    }
    if (i < diffstr.length && diffstr[i] && /^[+ -]/.test(diffstr[i]) && !isFileHeader(diffstr[i])) {
      throw new Error("Hunk at line " + (chunkHeaderIndex + 1) + " has more lines than expected (expected " + hunk.oldLines + " old lines and " + hunk.newLines + " new lines)");
    }
    return hunk;
  }
  while (i < diffstr.length) {
    parseIndex();
  }
  return list;
}

// ../pi/node_modules/diff/libesm/util/distance-iterator.js
function distance_iterator_default(start, minLine, maxLine) {
  let wantForward = true, backwardExhausted = false, forwardExhausted = false, localOffset = 1;
  return function iterator() {
    if (wantForward && !forwardExhausted) {
      if (backwardExhausted) {
        localOffset++;
      } else {
        wantForward = false;
      }
      if (start + localOffset <= maxLine) {
        return start + localOffset;
      }
      forwardExhausted = true;
    }
    if (!backwardExhausted) {
      if (!forwardExhausted) {
        wantForward = true;
      }
      if (minLine <= start - localOffset) {
        return start - localOffset++;
      }
      backwardExhausted = true;
      return iterator();
    }
    return void 0;
  };
}

// ../pi/node_modules/diff/libesm/patch/apply.js
function applyPatch(source, patch, options = {}) {
  let patches;
  if (typeof patch === "string") {
    patches = parsePatch(patch);
  } else if (Array.isArray(patch)) {
    patches = patch;
  } else {
    patches = [patch];
  }
  if (patches.length > 1) {
    throw new Error("applyPatch only works with a single input.");
  }
  return applyStructuredPatch(source, patches[0], options);
}
function applyStructuredPatch(source, patch, options = {}) {
  if (options.autoConvertLineEndings || options.autoConvertLineEndings == null) {
    if (hasOnlyWinLineEndings(source) && isUnix(patch)) {
      patch = unixToWin(patch);
    } else if (hasOnlyUnixLineEndings(source) && isWin(patch)) {
      patch = winToUnix(patch);
    }
  }
  const lines = source.split("\n"), hunks = patch.hunks, compareLine = options.compareLine || ((lineNumber, line, operation, patchContent) => line === patchContent), fuzzFactor = options.fuzzFactor || 0;
  let minLine = 0;
  if (fuzzFactor < 0 || !Number.isInteger(fuzzFactor)) {
    throw new Error("fuzzFactor must be a non-negative integer");
  }
  if (!hunks.length) {
    return source;
  }
  let prevLine = "", removeEOFNL = false, addEOFNL = false;
  for (let i = 0; i < hunks[hunks.length - 1].lines.length; i++) {
    const line = hunks[hunks.length - 1].lines[i];
    if (line[0] == "\\") {
      if (prevLine[0] == "+") {
        removeEOFNL = true;
      } else if (prevLine[0] == "-") {
        addEOFNL = true;
      }
    }
    prevLine = line;
  }
  if (removeEOFNL) {
    if (addEOFNL) {
      if (!fuzzFactor && lines[lines.length - 1] == "") {
        return false;
      }
    } else if (lines[lines.length - 1] == "") {
      lines.pop();
    } else if (!fuzzFactor) {
      return false;
    }
  } else if (addEOFNL) {
    if (lines[lines.length - 1] != "") {
      lines.push("");
    } else if (!fuzzFactor) {
      return false;
    }
  }
  function applyHunk(hunkLines, toPos, maxErrors, hunkLinesI = 0, lastContextLineMatched = true, patchedLines = [], patchedLinesLength = 0) {
    let nConsecutiveOldContextLines = 0;
    let nextContextLineMustMatch = false;
    for (; hunkLinesI < hunkLines.length; hunkLinesI++) {
      const hunkLine = hunkLines[hunkLinesI], operation = hunkLine.length > 0 ? hunkLine[0] : " ", content = hunkLine.length > 0 ? hunkLine.substr(1) : hunkLine;
      if (operation === "-") {
        if (compareLine(toPos + 1, lines[toPos], operation, content)) {
          toPos++;
          nConsecutiveOldContextLines = 0;
        } else {
          if (!maxErrors || lines[toPos] == null) {
            return null;
          }
          patchedLines[patchedLinesLength] = lines[toPos];
          return applyHunk(hunkLines, toPos + 1, maxErrors - 1, hunkLinesI, false, patchedLines, patchedLinesLength + 1);
        }
      }
      if (operation === "+") {
        if (!lastContextLineMatched) {
          return null;
        }
        patchedLines[patchedLinesLength] = content;
        patchedLinesLength++;
        nConsecutiveOldContextLines = 0;
        nextContextLineMustMatch = true;
      }
      if (operation === " ") {
        nConsecutiveOldContextLines++;
        patchedLines[patchedLinesLength] = lines[toPos];
        if (compareLine(toPos + 1, lines[toPos], operation, content)) {
          patchedLinesLength++;
          lastContextLineMatched = true;
          nextContextLineMustMatch = false;
          toPos++;
        } else {
          if (nextContextLineMustMatch || !maxErrors) {
            return null;
          }
          return lines[toPos] && (applyHunk(hunkLines, toPos + 1, maxErrors - 1, hunkLinesI + 1, false, patchedLines, patchedLinesLength + 1) || applyHunk(hunkLines, toPos + 1, maxErrors - 1, hunkLinesI, false, patchedLines, patchedLinesLength + 1)) || applyHunk(hunkLines, toPos, maxErrors - 1, hunkLinesI + 1, false, patchedLines, patchedLinesLength);
        }
      }
    }
    patchedLinesLength -= nConsecutiveOldContextLines;
    toPos -= nConsecutiveOldContextLines;
    patchedLines.length = patchedLinesLength;
    return {
      patchedLines,
      oldLineLastI: toPos - 1
    };
  }
  const resultLines = [];
  let prevHunkOffset = 0;
  for (let i = 0; i < hunks.length; i++) {
    const hunk = hunks[i];
    let hunkResult;
    const maxLine = lines.length - hunk.oldLines + fuzzFactor;
    let toPos;
    for (let maxErrors = 0; maxErrors <= fuzzFactor; maxErrors++) {
      toPos = hunk.oldStart + prevHunkOffset - 1;
      const iterator = distance_iterator_default(toPos, minLine, maxLine);
      for (; toPos !== void 0; toPos = iterator()) {
        hunkResult = applyHunk(hunk.lines, toPos, maxErrors);
        if (hunkResult) {
          break;
        }
      }
      if (hunkResult) {
        break;
      }
    }
    if (!hunkResult) {
      return false;
    }
    for (let i2 = minLine; i2 < toPos; i2++) {
      resultLines.push(lines[i2]);
    }
    for (let i2 = 0; i2 < hunkResult.patchedLines.length; i2++) {
      const line = hunkResult.patchedLines[i2];
      resultLines.push(line);
    }
    minLine = hunkResult.oldLineLastI + 1;
    prevHunkOffset = toPos + 1 - hunk.oldStart;
  }
  for (let i = minLine; i < lines.length; i++) {
    resultLines.push(lines[i]);
  }
  return resultLines.join("\n");
}

// ../pi/node_modules/diff/libesm/patch/reverse.js
function swapPrefix(fileName) {
  if (fileName === void 0 || fileName === "/dev/null") {
    return fileName;
  }
  if (fileName.startsWith("a/")) {
    return "b/" + fileName.slice(2);
  }
  if (fileName.startsWith("b/")) {
    return "a/" + fileName.slice(2);
  }
  return fileName;
}
function reversePatch(structuredPatch) {
  if (Array.isArray(structuredPatch)) {
    return structuredPatch.map((patch) => reversePatch(patch)).reverse();
  }
  const reversed = Object.assign(Object.assign({}, structuredPatch), { oldFileName: structuredPatch.isGit ? swapPrefix(structuredPatch.newFileName) : structuredPatch.newFileName, oldHeader: structuredPatch.newHeader, newFileName: structuredPatch.isGit ? swapPrefix(structuredPatch.oldFileName) : structuredPatch.oldFileName, newHeader: structuredPatch.oldHeader, oldMode: structuredPatch.newMode, newMode: structuredPatch.oldMode, isCreate: structuredPatch.isDelete, isDelete: structuredPatch.isCreate, hunks: structuredPatch.hunks.map((hunk) => {
    return {
      oldLines: hunk.newLines,
      oldStart: hunk.newStart,
      newLines: hunk.oldLines,
      newStart: hunk.oldStart,
      lines: hunk.lines.map((l) => {
        if (l.startsWith("-")) {
          return `+${l.slice(1)}`;
        }
        if (l.startsWith("+")) {
          return `-${l.slice(1)}`;
        }
        return l;
      })
    };
  }) });
  if (structuredPatch.isCopy) {
    reversed.newFileName = "/dev/null";
    reversed.newHeader = void 0;
    reversed.isDelete = true;
    delete reversed.isCreate;
    delete reversed.isCopy;
    delete reversed.isRename;
    reversed.hunks = [];
  }
  return reversed;
}

// ../pi/lib/patch.ts
function reverseText(patch, after) {
  const files = parsePatch(patch);
  if (files.length !== 1) return void 0;
  const before = applyPatch(after, reversePatch(files[0]));
  return before === false ? void 0 : before;
}

// ../pi/lib/ledger.ts
var FILE_ACCESS_ENTRY = "file-access";
var REF_MOVE_WRITER = "git (HEAD or refs/stash moved)";
function turnSnapshots(last, changes) {
  const snapshots = changes.map(() => void 0);
  let after = last;
  for (let k = changes.length - 1; k >= 0; k--) {
    const change = changes[k];
    if (change.tool === "write") {
      snapshots[k] = { after: editableText(change.content) };
      after = void 0;
    } else if (change.tool === "bash") {
      snapshots[k] = { after: change.after, before: change.before };
      after = change.before ?? void 0;
    } else if (after !== void 0) {
      const before = reverseText(change.patch, after);
      if (before !== void 0) snapshots[k] = { after, before };
      after = before;
    }
  }
  return snapshots;
}
var CHAIN_PREFIX = "refs/agentic/";
function fileRecords(branch) {
  return branch.flatMap((entry) => entry.type === "custom" && entry.customType === FILE_ACCESS_ENTRY ? [entry.data] : []);
}
function chainRef(sessionId, root) {
  return `${CHAIN_PREFIX}${sessionId}-${createHash("sha1").update(root).digest("hex").slice(0, 12)}`;
}
async function gitTry(root, args, input) {
  const result = await run(root, args, { input });
  return result.code === 0 ? result.stdout.trim() : void 0;
}
async function gitOk2(root, args, input) {
  const result = await run(root, args, { input });
  if (result.code !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr.trim()}`);
  return result.stdout;
}
async function blobText(root, commit, path) {
  return commit === void 0 ? void 0 : blobContent(root, `${commit}:${path}`);
}
async function normalText(root, commit, path) {
  const raw = await blobText(root, commit, path);
  return raw === void 0 ? void 0 : editableText(raw);
}
async function appendSnapshot(root, ref, path, after, before) {
  const tip = await gitTry(root, ["rev-parse", "-q", "--verify", `${ref}^{commit}`]);
  const head = await gitTry(root, ["rev-parse", "-q", "--verify", "HEAD^{commit}"]);
  const normalise = async () => snapshotCommit(root, head === void 0 ? [] : [head], path, await normalText(root, head, path));
  let current;
  if (tip === void 0) current = await normalise();
  else if (head !== void 0 && await gitTry(root, ["merge-base", "--is-ancestor", head, tip]) === void 0)
    current = await snapshotCommit(root, [tip, await normalise()], path, before === void 0 ? await normalText(root, tip, path) : before ?? void 0);
  else {
    current = tip;
    const raw = await blobText(root, head, path);
    if (raw !== void 0 && raw !== editableText(raw) && raw === await blobText(root, tip, path))
      current = await snapshotCommit(root, [current], path, editableText(raw));
  }
  if (before !== void 0 && (before ?? void 0) !== await normalText(root, current, path)) current = await snapshotCommit(root, [current], path, before ?? void 0);
  const commit = await snapshotCommit(root, [current], path, after ?? void 0);
  await gitOk2(root, ["update-ref", ref, commit, tip ?? "0".repeat(40)]);
  return commit;
}
async function pruneChains(root, maxAgeMs) {
  const out = await gitOk2(root, ["for-each-ref", "--format=%(refname) %(objectname) %(committerdate:unix)", CHAIN_PREFIX]);
  const cutoff = (Date.now() - maxAgeMs) / 1e3;
  const old = out.split("\n").map((line) => line.split(" ")).filter(([ref, , time]) => ref && Number(time) < cutoff).map(([ref, sha]) => `delete ${ref} ${sha}`);
  if (old.length) await gitTry(root, ["update-ref", "--stdin"], `${old.join("\n")}
`);
}

// ../pi/lib/paths.ts
import { execFile as execFile2 } from "node:child_process";
import { existsSync as existsSync3, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname as dirname2, join as join3, resolve } from "node:path";
import { promisify } from "node:util";
var execFileAsync = promisify(execFile2);
function expandHome(path) {
  return path.startsWith("~/") ? homedir() + path.slice(1) : path;
}
function toolPath(path, cwd) {
  return resolve(cwd, expandHome(path.replace(/^@/, "")));
}
function canonical(path) {
  let head = resolve(path);
  const tail = [];
  while (!existsSync3(head) && dirname2(head) !== head) {
    tail.unshift(basename(head));
    head = dirname2(head);
  }
  return join3(realpathSync(head), ...tail);
}
async function git(dir, args) {
  try {
    return (await execFileAsync("git", ["-C", dir, ...args], { maxBuffer: 64 * 1024 * 1024 })).stdout;
  } catch (error) {
    if (typeof error.code === "number") return void 0;
    throw error;
  }
}
async function gitRoots(dir) {
  const lines = (await git(dir, ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir", "--show-toplevel"]))?.trim().split("\n");
  if (lines?.length !== 3) return void 0;
  const [gitDir, commonDir, root] = lines;
  return { root: canonical(root), main: canonical(gitDir === commonDir ? root : await mainWorktree(commonDir, root)) };
}
async function gitDirs(dir) {
  const lines = (await git(dir, ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"]))?.trim().split("\n");
  return lines?.length === 2 ? { gitDir: lines[0], commonDir: lines[1] } : void 0;
}
async function mainWorktree(commonDir, root) {
  const configured = (await git(commonDir, ["rev-parse", "--show-toplevel"]))?.trim();
  if (configured) return configured;
  const list = await git(root, ["worktree", "list", "--porcelain"]);
  return list?.match(/^worktree (.*)$/m)?.[1] ?? root;
}

// ../pi/ledger.ts
var CHAIN_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1e3;
function existingDir(path) {
  let dir = dirname3(path);
  while (!existsSync4(dir) && dirname3(dir) !== dir) dir = dirname3(dir);
  return dir;
}
async function headAndStash(root) {
  const verify = async (ref) => (await git(root, ["rev-parse", "-q", "--verify", `${ref}^{commit}`]))?.trim();
  return [await verify("HEAD"), await verify("refs/stash")];
}
async function pathBlobs(root, commit, paths) {
  if (commit === void 0 || !paths.length) return /* @__PURE__ */ new Map();
  const result = await run(root, ["cat-file", "-Z", "--batch-check=%(objectname) %(objecttype)"], { input: paths.map((path) => `${commit}:${path}\0`).join("") });
  if (result.code !== 0) throw new Error(`git cat-file failed: ${result.stderr.trim()}`);
  const lines = result.stdout.split("\0");
  return new Map(paths.flatMap((path, k) => lines[k]?.endsWith(" blob") ? [[path, lines[k].split(" ")[0]]] : []));
}
async function blobText2(root, sha) {
  if (sha === void 0) return null;
  const raw = await blobContent(root, sha);
  return raw === void 0 || raw.includes("\0") ? void 0 : editableText(raw);
}
async function bashChanges(state, index, bash, ref, recorded, batch, writer) {
  const { root, commonDir } = state.tree;
  const changes = (await treeChanges(root, state.sha, await worktreeTree(root, index))).filter((change) => change.before !== change.after);
  const end = Date.now();
  if (!changes.length) return [];
  const [head, stash] = await headAndStash(root);
  const moved = head !== state.head || stash !== state.stash;
  const rels = changes.map((change) => change.path);
  const headBlobs = await pathBlobs(root, state.head, rels);
  const nowBlobs = moved ? await pathBlobs(root, head, rels) : headBlobs;
  const overlaps = await overlappingEntries(commonDir, bash.start, end, writer);
  const applied2 = [];
  for (const change of changes) {
    if (moved && change.after === nowBlobs.get(change.path)) continue;
    const path = join4(root, change.path);
    const before = await blobText2(root, change.before);
    const after = await blobText2(root, change.after);
    if (before === void 0 || after === void 0) continue;
    const own = before === null || batch.has(path) || change.before === headBlobs.get(change.path) || recorded.has(path) && before === await normalText(root, ref, change.path);
    if (!own) continue;
    const writers = new Set(overlaps.filter((entry) => entry.paths === void 0 || entry.paths.includes(path)).map((entry) => entry.writer));
    if (moved) writers.add(REF_MOVE_WRITER);
    const op = before === null ? "create" : after === null ? "delete" : "edit";
    const record = { toolCallId: bash.id, tool: "bash", path, op, source: "tool", ...writers.size && { overlapped: [...writers] } };
    applied2.push({ record, order: bash.order, change: { tool: "bash", before, after }, text: after ?? void 0 });
  }
  return applied2;
}
function applied(event, cwd, started) {
  const input = event.input;
  if (typeof input.path !== "string") return void 0;
  const patch = event.details?.patch;
  let change;
  if (event.toolName === "edit" && typeof patch === "string") change = { tool: "edit", patch };
  else if (event.toolName === "write" && !event.isError && typeof input.content === "string") change = { tool: "write", content: input.content };
  else return void 0;
  const path = canonical(toolPath(input.path, cwd));
  const op = change.tool === "write" && started?.creates ? "create" : "edit";
  const call = { record: { toolCallId: event.toolCallId, tool: change.tool, path, op, source: "tool" }, order: started?.order ?? Number.MAX_SAFE_INTEGER, change };
  if (change.tool === "edit") {
    try {
      call.text = editableText(readFileSync2(path, "utf8"));
    } catch {
    }
  }
  return call;
}
async function fileRecords2(calls, sessionId, pruneOnce, fail) {
  const records = calls.map((call) => call.record);
  const path = records[0].path;
  try {
    const roots = await gitRoots(dirname3(path));
    if (roots === void 0) return records;
    const rel = relative(roots.root, path);
    if (await git(roots.root, ["check-ignore", "-q", "--", rel]) !== void 0) return records;
    const snapshots = turnSnapshots(calls.at(-1).text, calls.map((call) => call.change));
    await pruneOnce(roots.main, roots.root);
    const ref = chainRef(sessionId, roots.root);
    for (const [k, snapshot] of snapshots.entries())
      if (snapshot !== void 0) records[k] = { ...records[k], commit: await appendSnapshot(roots.root, ref, rel, snapshot.after, snapshot.before) };
  } catch (error) {
    fail(error);
  }
  return records;
}
function ledger_default(pi) {
  let n_started = 0;
  const started = /* @__PURE__ */ new Map();
  let turn = [];
  const pruned = /* @__PURE__ */ new Set();
  const warned = /* @__PURE__ */ new Set();
  let bash;
  const trees = /* @__PURE__ */ new Map();
  const open = /* @__PURE__ */ new Map();
  const indexes = /* @__PURE__ */ new Set();
  const warn = (ctx, what, error) => {
    if (warned.has(what)) return;
    warned.add(what);
    ctx.ui.notify(`agentic ledger: ${what}: ${error?.message ?? error}`, "warning");
  };
  const treeOf = (dir) => {
    if (!trees.has(dir))
      trees.set(
        dir,
        (async () => {
          const roots = await gitRoots(dir);
          const dirs = roots && await gitDirs(roots.root);
          return roots && dirs && { root: roots.root, ...dirs };
        })()
      );
    return trees.get(dir);
  };
  const bashTrees = async (ctx) => {
    const records = fileRecords(ctx.sessionManager.getBranch()).filter((record) => record.commit !== void 0);
    const dirs = /* @__PURE__ */ new Set([ctx.cwd, ...records.map((record) => existingDir(record.path))]);
    const found = await Promise.all([...dirs].map(treeOf));
    return [...new Map(found.flatMap((tree) => tree === void 0 ? [] : [[tree.root, tree]])).values()];
  };
  const indexOf = (tree, ctx) => join4(tree.gitDir, "agentic", `index-${ctx.sessionManager.getSessionId()}`);
  const logCall = async (id, commonDirs, paths, ctx) => {
    const writer = sessionWriter(ctx.sessionManager.getSessionId());
    const begun = await Promise.allSettled([...new Set(commonDirs)].map((dir) => beginActivity(dir, writer, id, paths)));
    open.set(
      id,
      begun.flatMap((result) => result.status === "fulfilled" ? [result.value] : [])
    );
    for (const result of begun) if (result.status === "rejected") warn(ctx, "the activity log was not written", result.reason);
  };
  const endCalls = async (ids, ctx) => {
    for (const id of [...ids]) {
      const ends = open.get(id) ?? [];
      open.delete(id);
      await Promise.all(ends.map((end) => end())).catch((error) => warn(ctx, "the activity log was not written", error));
    }
  };
  const startBash = async (id, order, ctx) => {
    const bashTreesNow = await bashTrees(ctx);
    await logCall(
      id,
      bashTreesNow.map((tree) => tree.commonDir),
      void 0,
      ctx
    );
    if (bash !== void 0) {
      Object.assign(bash, { id, order });
      return;
    }
    const start = Date.now();
    const states = [];
    for (const tree of bashTreesNow) {
      try {
        const index = indexOf(tree, ctx);
        indexes.add(index);
        const [head, stash] = await headAndStash(tree.root);
        states.push({ tree, sha: await worktreeTree(tree.root, index), head, stash });
      } catch (error) {
        warn(ctx, `no snapshot of ${tree.root} before bash, so its changes are not recorded`, error);
      }
    }
    bash = { start, id, order, states };
  };
  const takeBash = async (ctx) => {
    const batch = bash;
    bash = void 0;
    if (batch === void 0) return [];
    const sessionId = ctx.sessionManager.getSessionId();
    const recorded = new Set(fileRecords(ctx.sessionManager.getBranch()).map((record) => record.path));
    const batchPaths = new Set(turn.map((call) => call.record.path));
    const applied2 = [];
    for (const state of batch.states) {
      try {
        const ref = chainRef(sessionId, state.tree.root);
        applied2.push(...await bashChanges(state, indexOf(state.tree, ctx), batch, ref, recorded, batchPaths, sessionWriter(sessionId)));
      } catch (error) {
        warn(ctx, `no snapshot of ${state.tree.root} after bash, so its changes are not recorded`, error);
      }
    }
    return applied2;
  };
  const recordTurn = async (ctx) => {
    turn.push(...await takeBash(ctx));
    const calls = turn.sort((a, b) => a.order - b.order);
    turn = [];
    started.clear();
    const byPath = Map.groupBy(calls, (call) => call.record.path);
    const pruneOnce = async (main, root) => {
      if (pruned.has(main)) return;
      pruned.add(main);
      await pruneChains(root, CHAIN_MAX_AGE_MS).catch((error) => warn(ctx, "old snapshot refs were not deleted", error));
    };
    const fail = (error) => warn(ctx, "no snapshot, so the call's lines are not owned", error);
    const records = /* @__PURE__ */ new Map();
    for (const group of byPath.values()) {
      const groupRecords = await fileRecords2(group, ctx.sessionManager.getSessionId(), pruneOnce, fail);
      for (const [k, call] of group.entries()) records.set(call, groupRecords[k]);
    }
    for (const call of calls) pi.appendEntry(FILE_ACCESS_ENTRY, records.get(call));
  };
  pi.on("tool_call", async (event, ctx) => {
    const path = event.input.path;
    const creates = event.toolName === "write" && typeof path === "string" && !existsSync4(toolPath(path, ctx.cwd));
    const order = ++n_started;
    started.set(event.toolCallId, { order, creates });
    try {
      if (event.toolName === "bash") await startBash(event.toolCallId, order, ctx);
      else if ((event.toolName === "edit" || event.toolName === "write") && typeof path === "string") {
        const file = canonical(toolPath(path, ctx.cwd));
        const tree = await treeOf(existingDir(file));
        if (tree !== void 0) await logCall(event.toolCallId, [tree.commonDir], [file], ctx);
      }
    } catch (error) {
      warn(ctx, "the activity log was not written", error);
    }
    if (event.toolName === "commit" && event.parentToolCallId === void 0) await recordTurn(ctx);
  });
  pi.on("tool_execution_end", (event, ctx) => endCalls([event.toolCallId], ctx));
  pi.on("tool_result", (event, ctx) => {
    const call = applied(event, ctx.cwd, started.get(event.toolCallId));
    if (call !== void 0) turn.push(call);
  });
  pi.on("turn_end", async (_event, ctx) => {
    await recordTurn(ctx);
    await endCalls(open.keys(), ctx);
  });
  pi.on("agent_end", (_event, ctx) => endCalls(open.keys(), ctx));
  pi.on("session_shutdown", async (_event, ctx) => {
    await endCalls(open.keys(), ctx);
    for (const index of indexes) rmSync4(index, { force: true });
  });
}
export {
  ledger_default as default
};
