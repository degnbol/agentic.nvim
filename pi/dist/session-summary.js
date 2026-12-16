#!/usr/bin/env node
import { createRequire } from "node:module"; const require = createRequire(import.meta.url);
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __require = /* @__PURE__ */ ((x) => typeof require !== "undefined" ? require : typeof Proxy !== "undefined" ? new Proxy(x, {
  get: (a, b) => (typeof require !== "undefined" ? require : a)[b]
}) : x)(function(x) {
  if (typeof require !== "undefined") return require.apply(this, arguments);
  throw Error('Dynamic require of "' + x + '" is not supported');
});
var __commonJS = (cb, mod) => function __require2() {
  try {
    return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
  } catch (e) {
    throw mod = 0, e;
  }
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// ../pi/node_modules/isexe/windows.js
var require_windows = __commonJS({
  "../pi/node_modules/isexe/windows.js"(exports, module) {
    module.exports = isexe;
    isexe.sync = sync;
    var fs = __require("fs");
    function checkPathExt(path, options) {
      var pathext = options.pathExt !== void 0 ? options.pathExt : process.env.PATHEXT;
      if (!pathext) {
        return true;
      }
      pathext = pathext.split(";");
      if (pathext.indexOf("") !== -1) {
        return true;
      }
      for (var i = 0; i < pathext.length; i++) {
        var p = pathext[i].toLowerCase();
        if (p && path.substr(-p.length).toLowerCase() === p) {
          return true;
        }
      }
      return false;
    }
    function checkStat(stat2, path, options) {
      if (!stat2.isSymbolicLink() && !stat2.isFile()) {
        return false;
      }
      return checkPathExt(path, options);
    }
    function isexe(path, options, cb) {
      fs.stat(path, function(er, stat2) {
        cb(er, er ? false : checkStat(stat2, path, options));
      });
    }
    function sync(path, options) {
      return checkStat(fs.statSync(path), path, options);
    }
  }
});

// ../pi/node_modules/isexe/mode.js
var require_mode = __commonJS({
  "../pi/node_modules/isexe/mode.js"(exports, module) {
    module.exports = isexe;
    isexe.sync = sync;
    var fs = __require("fs");
    function isexe(path, options, cb) {
      fs.stat(path, function(er, stat2) {
        cb(er, er ? false : checkStat(stat2, options));
      });
    }
    function sync(path, options) {
      return checkStat(fs.statSync(path), options);
    }
    function checkStat(stat2, options) {
      return stat2.isFile() && checkMode(stat2, options);
    }
    function checkMode(stat2, options) {
      var mod = stat2.mode;
      var uid = stat2.uid;
      var gid = stat2.gid;
      var myUid = options.uid !== void 0 ? options.uid : process.getuid && process.getuid();
      var myGid = options.gid !== void 0 ? options.gid : process.getgid && process.getgid();
      var u = parseInt("100", 8);
      var g = parseInt("010", 8);
      var o = parseInt("001", 8);
      var ug = u | g;
      var ret = mod & o || mod & g && gid === myGid || mod & u && uid === myUid || mod & ug && myUid === 0;
      return ret;
    }
  }
});

// ../pi/node_modules/isexe/index.js
var require_isexe = __commonJS({
  "../pi/node_modules/isexe/index.js"(exports, module) {
    var fs = __require("fs");
    var core;
    if (process.platform === "win32" || global.TESTING_WINDOWS) {
      core = require_windows();
    } else {
      core = require_mode();
    }
    module.exports = isexe;
    isexe.sync = sync;
    function isexe(path, options, cb) {
      if (typeof options === "function") {
        cb = options;
        options = {};
      }
      if (!cb) {
        if (typeof Promise !== "function") {
          throw new TypeError("callback not provided");
        }
        return new Promise(function(resolve2, reject) {
          isexe(path, options || {}, function(er, is) {
            if (er) {
              reject(er);
            } else {
              resolve2(is);
            }
          });
        });
      }
      core(path, options || {}, function(er, is) {
        if (er) {
          if (er.code === "EACCES" || options && options.ignoreErrors) {
            er = null;
            is = false;
          }
        }
        cb(er, is);
      });
    }
    function sync(path, options) {
      try {
        return core.sync(path, options || {});
      } catch (er) {
        if (options && options.ignoreErrors || er.code === "EACCES") {
          return false;
        } else {
          throw er;
        }
      }
    }
  }
});

// ../pi/node_modules/which/which.js
var require_which = __commonJS({
  "../pi/node_modules/which/which.js"(exports, module) {
    var isWindows = process.platform === "win32" || process.env.OSTYPE === "cygwin" || process.env.OSTYPE === "msys";
    var path = __require("path");
    var COLON = isWindows ? ";" : ":";
    var isexe = require_isexe();
    var getNotFoundError = (cmd) => Object.assign(new Error(`not found: ${cmd}`), { code: "ENOENT" });
    var getPathInfo = (cmd, opt) => {
      const colon = opt.colon || COLON;
      const pathEnv = cmd.match(/\//) || isWindows && cmd.match(/\\/) ? [""] : [
        // windows always checks the cwd first
        ...isWindows ? [process.cwd()] : [],
        ...(opt.path || process.env.PATH || /* istanbul ignore next: very unusual */
        "").split(colon)
      ];
      const pathExtExe = isWindows ? opt.pathExt || process.env.PATHEXT || ".EXE;.CMD;.BAT;.COM" : "";
      const pathExt = isWindows ? pathExtExe.split(colon) : [""];
      if (isWindows) {
        if (cmd.indexOf(".") !== -1 && pathExt[0] !== "")
          pathExt.unshift("");
      }
      return {
        pathEnv,
        pathExt,
        pathExtExe
      };
    };
    var which = (cmd, opt, cb) => {
      if (typeof opt === "function") {
        cb = opt;
        opt = {};
      }
      if (!opt)
        opt = {};
      const { pathEnv, pathExt, pathExtExe } = getPathInfo(cmd, opt);
      const found = [];
      const step = (i) => new Promise((resolve2, reject) => {
        if (i === pathEnv.length)
          return opt.all && found.length ? resolve2(found) : reject(getNotFoundError(cmd));
        const ppRaw = pathEnv[i];
        const pathPart = /^".*"$/.test(ppRaw) ? ppRaw.slice(1, -1) : ppRaw;
        const pCmd = path.join(pathPart, cmd);
        const p = !pathPart && /^\.[\\\/]/.test(cmd) ? cmd.slice(0, 2) + pCmd : pCmd;
        resolve2(subStep(p, i, 0));
      });
      const subStep = (p, i, ii) => new Promise((resolve2, reject) => {
        if (ii === pathExt.length)
          return resolve2(step(i + 1));
        const ext = pathExt[ii];
        isexe(p + ext, { pathExt: pathExtExe }, (er, is) => {
          if (!er && is) {
            if (opt.all)
              found.push(p + ext);
            else
              return resolve2(p + ext);
          }
          return resolve2(subStep(p, i, ii + 1));
        });
      });
      return cb ? step(0).then((res) => cb(null, res), cb) : step(0);
    };
    var whichSync = (cmd, opt) => {
      opt = opt || {};
      const { pathEnv, pathExt, pathExtExe } = getPathInfo(cmd, opt);
      const found = [];
      for (let i = 0; i < pathEnv.length; i++) {
        const ppRaw = pathEnv[i];
        const pathPart = /^".*"$/.test(ppRaw) ? ppRaw.slice(1, -1) : ppRaw;
        const pCmd = path.join(pathPart, cmd);
        const p = !pathPart && /^\.[\\\/]/.test(cmd) ? cmd.slice(0, 2) + pCmd : pCmd;
        for (let j = 0; j < pathExt.length; j++) {
          const cur = p + pathExt[j];
          try {
            const is = isexe.sync(cur, { pathExt: pathExtExe });
            if (is) {
              if (opt.all)
                found.push(cur);
              else
                return cur;
            }
          } catch (ex) {
          }
        }
      }
      if (opt.all && found.length)
        return found;
      if (opt.nothrow)
        return null;
      throw getNotFoundError(cmd);
    };
    module.exports = which;
    which.sync = whichSync;
  }
});

// ../pi/node_modules/path-key/index.js
var require_path_key = __commonJS({
  "../pi/node_modules/path-key/index.js"(exports, module) {
    "use strict";
    var pathKey = (options = {}) => {
      const environment = options.env || process.env;
      const platform = options.platform || process.platform;
      if (platform !== "win32") {
        return "PATH";
      }
      return Object.keys(environment).reverse().find((key) => key.toUpperCase() === "PATH") || "Path";
    };
    module.exports = pathKey;
    module.exports.default = pathKey;
  }
});

// ../pi/node_modules/cross-spawn/lib/util/resolveCommand.js
var require_resolveCommand = __commonJS({
  "../pi/node_modules/cross-spawn/lib/util/resolveCommand.js"(exports, module) {
    "use strict";
    var path = __require("path");
    var which = require_which();
    var getPathKey = require_path_key();
    function getPathExt(env) {
      const key = Object.keys(env).find((name) => name.toUpperCase() === "PATHEXT");
      return key ? env[key] : void 0;
    }
    function resolveCommandAttempt(parsed, withoutPathExt) {
      const env = parsed.options.env || process.env;
      const cwd = process.cwd();
      const hasCustomCwd = parsed.options.cwd != null;
      const shouldSwitchCwd = hasCustomCwd && process.chdir !== void 0 && !process.chdir.disabled;
      if (shouldSwitchCwd) {
        try {
          process.chdir(parsed.options.cwd);
        } catch (err) {
        }
      }
      let resolved;
      try {
        resolved = which.sync(parsed.command, {
          path: env[getPathKey({ env })],
          pathExt: withoutPathExt ? path.delimiter : getPathExt(env)
        });
      } catch (e) {
      } finally {
        if (shouldSwitchCwd) {
          process.chdir(cwd);
        }
      }
      if (resolved) {
        resolved = path.resolve(hasCustomCwd ? parsed.options.cwd : "", resolved);
      }
      return resolved;
    }
    function resolveCommand(parsed) {
      return resolveCommandAttempt(parsed) || resolveCommandAttempt(parsed, true);
    }
    module.exports = resolveCommand;
  }
});

// ../pi/node_modules/cross-spawn/lib/util/escape.js
var require_escape = __commonJS({
  "../pi/node_modules/cross-spawn/lib/util/escape.js"(exports, module) {
    "use strict";
    var metaCharsRegExp = /([()\][!^"`<>&|;, *?])/g;
    var lineBreakRegExp = /[\r\n]/;
    function assertNoLineBreaks(arg) {
      if (lineBreakRegExp.test(arg)) {
        throw new TypeError("The command and its arguments cannot contain line breaks when executed through cmd.exe");
      }
    }
    function escapePercent(arg) {
      return arg.replace(/%/g, "%%cd:~,%");
    }
    function quoteArgument(arg, escapedQuote) {
      let quoted = '"';
      let backslashes = 0;
      for (const char of arg) {
        if (char === "\\") {
          backslashes += 1;
          continue;
        }
        if (char === '"') {
          quoted += "\\".repeat(backslashes * 2) + escapedQuote;
        } else {
          quoted += "\\".repeat(backslashes) + char;
        }
        backslashes = 0;
      }
      return `${quoted}${"\\".repeat(backslashes * 2)}"`;
    }
    function escapeCommand(arg) {
      assertNoLineBreaks(arg);
      return `"${escapePercent(arg)}"`;
    }
    function escapeArgument(arg) {
      arg = `${arg}`;
      assertNoLineBreaks(arg);
      arg = quoteArgument(arg, '\\"');
      arg = escapePercent(arg.replace(metaCharsRegExp, "^$1"));
      return arg;
    }
    function escapeBatchCommand(arg) {
      assertNoLineBreaks(arg);
      return `"${escapePercent(arg)}"`;
    }
    function escapeBatchArgument(arg) {
      arg = `${arg}`;
      assertNoLineBreaks(arg);
      return escapePercent(quoteArgument(arg, '""'));
    }
    module.exports.command = escapeCommand;
    module.exports.argument = escapeArgument;
    module.exports.batchCommand = escapeBatchCommand;
    module.exports.batchArgument = escapeBatchArgument;
  }
});

// ../pi/node_modules/shebang-regex/index.js
var require_shebang_regex = __commonJS({
  "../pi/node_modules/shebang-regex/index.js"(exports, module) {
    "use strict";
    module.exports = /^#!(.*)/;
  }
});

// ../pi/node_modules/shebang-command/index.js
var require_shebang_command = __commonJS({
  "../pi/node_modules/shebang-command/index.js"(exports, module) {
    "use strict";
    var shebangRegex = require_shebang_regex();
    module.exports = (string = "") => {
      const match = string.match(shebangRegex);
      if (!match) {
        return null;
      }
      const [path, argument] = match[0].replace(/#! ?/, "").split(" ");
      const binary = path.split("/").pop();
      if (binary === "env") {
        return argument;
      }
      return argument ? `${binary} ${argument}` : binary;
    };
  }
});

// ../pi/node_modules/cross-spawn/lib/util/readShebang.js
var require_readShebang = __commonJS({
  "../pi/node_modules/cross-spawn/lib/util/readShebang.js"(exports, module) {
    "use strict";
    var fs = __require("fs");
    var shebangCommand = require_shebang_command();
    function readShebang(command) {
      const size = 150;
      const buffer = Buffer.alloc(size);
      let fd;
      try {
        fd = fs.openSync(command, "r");
        fs.readSync(fd, buffer, 0, size, 0);
      } catch (e) {
      } finally {
        if (fd !== void 0) {
          try {
            fs.closeSync(fd);
          } catch (e) {
          }
        }
      }
      return shebangCommand(buffer.toString());
    }
    module.exports = readShebang;
  }
});

// ../pi/node_modules/cross-spawn/lib/parse.js
var require_parse = __commonJS({
  "../pi/node_modules/cross-spawn/lib/parse.js"(exports, module) {
    "use strict";
    var path = __require("path");
    var resolveCommand = require_resolveCommand();
    var escape = require_escape();
    var readShebang = require_readShebang();
    var isWin = process.platform === "win32";
    var isExecutableRegExp = /\.(?:com|exe)$/i;
    var isBatchFileRegExp = /\.(?:bat|cmd)$/i;
    var trailingDotsAndSpacesRegExp = /[.\s]+$/;
    function detectShebang(parsed) {
      parsed.file = resolveCommand(parsed);
      const shebang = parsed.file && readShebang(parsed.file);
      if (shebang) {
        parsed.args.unshift(parsed.file);
        parsed.command = shebang;
        return resolveCommand(parsed);
      }
      return parsed.file;
    }
    function isBatchFile(parsed, commandFile) {
      if (commandFile) {
        return isBatchFileRegExp.test(commandFile.replace(trailingDotsAndSpacesRegExp, ""));
      }
      const command = parsed.command.replace(trailingDotsAndSpacesRegExp, "");
      const file = command !== parsed.command ? resolveCommand(Object.assign({}, parsed, { command })) : null;
      return isBatchFileRegExp.test(file || command);
    }
    function parseNonShell(parsed) {
      if (!isWin) {
        return parsed;
      }
      parsed.command = parsed.command.replace(/"/g, "");
      const commandFile = detectShebang(parsed);
      const needsShell = !isExecutableRegExp.test(commandFile);
      if (parsed.options.forceShell || needsShell) {
        parsed.command = path.normalize(parsed.command);
        if (isBatchFile(parsed, commandFile)) {
          parsed.command = escape.batchCommand(commandFile ? path.normalize(commandFile) : parsed.command);
          parsed.args = parsed.args.map((arg) => escape.batchArgument(arg));
        } else {
          parsed.command = escape.command(parsed.command);
          parsed.args = parsed.args.map((arg) => escape.argument(arg));
        }
        const shellCommand = [parsed.command].concat(parsed.args).join(" ");
        parsed.args = ["/d", "/e:on", "/v:off", "/s", "/c", `"${shellCommand}"`];
        parsed.command = process.env.comspec || "cmd.exe";
        parsed.options.windowsVerbatimArguments = true;
      }
      return parsed;
    }
    function parse(command, args, options) {
      if (args && !Array.isArray(args)) {
        options = args;
        args = null;
      }
      args = args ? args.slice(0) : [];
      options = Object.assign({}, options);
      const parsed = {
        command,
        args,
        options,
        file: void 0,
        original: {
          command,
          args
        }
      };
      return options.shell ? parsed : parseNonShell(parsed);
    }
    module.exports = parse;
  }
});

// ../pi/node_modules/cross-spawn/lib/enoent.js
var require_enoent = __commonJS({
  "../pi/node_modules/cross-spawn/lib/enoent.js"(exports, module) {
    "use strict";
    var isWin = process.platform === "win32";
    function notFoundError(original, syscall) {
      return Object.assign(new Error(`${syscall} ${original.command} ENOENT`), {
        code: "ENOENT",
        errno: "ENOENT",
        syscall: `${syscall} ${original.command}`,
        path: original.command,
        spawnargs: original.args
      });
    }
    function hookChildProcess(cp, parsed) {
      if (!isWin) {
        return;
      }
      const originalEmit = cp.emit;
      cp.emit = function(name, arg1) {
        if (name === "exit") {
          const err = verifyENOENT(arg1, parsed);
          if (err) {
            return originalEmit.call(cp, "error", err);
          }
        }
        return originalEmit.apply(cp, arguments);
      };
    }
    function verifyENOENT(status, parsed) {
      if (isWin && status === 1 && !parsed.file) {
        return notFoundError(parsed.original, "spawn");
      }
      return null;
    }
    function verifyENOENTSync(status, parsed) {
      if (isWin && status === 1 && !parsed.file) {
        return notFoundError(parsed.original, "spawnSync");
      }
      return null;
    }
    module.exports = {
      hookChildProcess,
      verifyENOENT,
      verifyENOENTSync,
      notFoundError
    };
  }
});

// ../pi/node_modules/cross-spawn/index.js
var require_cross_spawn = __commonJS({
  "../pi/node_modules/cross-spawn/index.js"(exports, module) {
    "use strict";
    var cp = __require("child_process");
    var parse = require_parse();
    var enoent = require_enoent();
    function spawn(command, args, options) {
      const parsed = parse(command, args, options);
      const spawned = cp.spawn(parsed.command, parsed.args, parsed.options);
      enoent.hookChildProcess(spawned, parsed);
      return spawned;
    }
    function spawnSync(command, args, options) {
      const parsed = parse(command, args, options);
      const result = cp.spawnSync(parsed.command, parsed.args, parsed.options);
      result.error = result.error || enoent.verifyENOENTSync(result.status, parsed);
      return result;
    }
    module.exports = spawn;
    module.exports.spawn = spawn;
    module.exports.sync = spawnSync;
    module.exports._parse = parse;
    module.exports._enoent = enoent;
  }
});

// ../pi/session-summary.ts
import { createReadStream as createReadStream2 } from "node:fs";
import { basename as basename3, relative as relative2 } from "node:path";
import { createInterface as createInterface2 } from "node:readline";

// ../pi/node_modules/@earendil-works/pi-coding-agent/dist/config.js
import { accessSync, constants, existsSync, readFileSync, realpathSync } from "fs";
import { homedir as homedir2 } from "os";
import { basename, dirname, join as join2, resolve, sep as sep2, win32 as win322 } from "path";
import { fileURLToPath as fileURLToPath2 } from "url";

// ../pi/node_modules/@earendil-works/pi-coding-agent/dist/utils/child-process.js
var import_cross_spawn = __toESM(require_cross_spawn(), 1);

// ../pi/node_modules/@earendil-works/pi-coding-agent/dist/utils/paths.js
import { homedir } from "node:os";
import { isAbsolute, join, resolve as nodeResolvePath, posix, relative, sep, win32 } from "node:path";
import { fileURLToPath } from "node:url";
var UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;
function getPathComparisonKey(path) {
  const pathApi = getPlatformPathApi();
  const resolvedPath = pathApi.resolve(path);
  return pathApi === win32 ? resolvedPath.toLowerCase() : resolvedPath;
}
function getPlatformPathApi() {
  return process.platform === "win32" ? win32 : posix;
}
function pathsEqual(left, right) {
  return getPathComparisonKey(left) === getPathComparisonKey(right);
}
function normalizeWindowsShellPath(filePath) {
  if (!filePath.startsWith("/") || filePath.startsWith("//") || filePath.includes("\\"))
    return filePath;
  const match = filePath.match(/^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i);
  if (!match)
    return filePath;
  const suffix = match[2]?.replaceAll("/", "\\");
  return `${match[1].toUpperCase()}:\\${suffix ?? ""}`;
}
function normalizePath(input, options = {}) {
  let normalized = options.trim ? input.trim() : input;
  if (options.normalizeUnicodeSpaces) {
    normalized = normalized.replace(UNICODE_SPACES, " ");
  }
  if (options.stripAtPrefix && normalized.startsWith("@")) {
    normalized = normalized.slice(1);
  }
  if (process.platform === "win32") {
    normalized = normalizeWindowsShellPath(normalized);
  }
  if (options.expandTilde ?? true) {
    const home = options.homeDir ?? homedir();
    if (normalized === "~")
      return home;
    if (normalized.startsWith("~/") || process.platform === "win32" && normalized.startsWith("~\\")) {
      return join(home, normalized.slice(2));
    }
  }
  if (/^file:\/\//.test(normalized)) {
    return fileURLToPath(normalized);
  }
  return normalized;
}
function resolvePath(input, baseDir = process.cwd(), options = {}) {
  const normalized = normalizePath(input, options);
  const normalizedBaseDir = normalizePath(baseDir);
  return isAbsolute(normalized) ? nodeResolvePath(normalized) : nodeResolvePath(normalizedBaseDir, normalized);
}

// ../pi/node_modules/@earendil-works/pi-coding-agent/dist/utils/text.js
function splitBom(content) {
  return content.startsWith("\uFEFF") ? { bom: "\uFEFF", text: content.slice(1) } : { bom: "", text: content };
}
function stripBom(content) {
  return splitBom(content).text;
}

// ../pi/node_modules/@earendil-works/pi-coding-agent/dist/config.js
var __filename = fileURLToPath2(import.meta.url);
var __dirname = dirname(__filename);
var isBunBinary = import.meta.url.includes("$bunfs") || import.meta.url.includes("~BUN") || import.meta.url.includes("%7EBUN");
var isBunRuntime = !!process.versions.bun;
function findNodePackageDir(startDir) {
  let dir = startDir;
  while (dir !== dirname(dir)) {
    if (existsSync(join2(dir, "package.json"))) {
      const parent = dirname(dir);
      if (basename(dir) === "dist" && existsSync(join2(parent, "package.json"))) {
        return parent;
      }
      return dir;
    }
    dir = dirname(dir);
  }
  return startDir;
}
function getPackageDir() {
  const envDir = process.env.PI_PACKAGE_DIR;
  if (envDir) {
    return normalizePath(envDir);
  }
  if (isBunBinary) {
    return dirname(process.execPath);
  }
  return findNodePackageDir(__dirname);
}
function getPackageJsonPath() {
  return join2(getPackageDir(), "package.json");
}
var pkg = {};
var startupPackageJsonPath;
try {
  const packageJsonPath = getPackageJsonPath();
  pkg = JSON.parse(stripBom(readFileSync(packageJsonPath, "utf-8")));
  startupPackageJsonPath = packageJsonPath;
} catch (e) {
  const err = e;
  if (err.code !== "ENOENT")
    throw e;
}
var piConfigName = pkg.piConfig?.name;
var PACKAGE_NAME = pkg.name || "@earendil-works/pi-coding-agent";
var APP_NAME = piConfigName || "pi";
var CONFIG_DIR_NAME = pkg.piConfig?.configDir || ".pi";
var VERSION = pkg.version || "0.0.0";
var ENV_AGENT_DIR = `${APP_NAME.toUpperCase()}_CODING_AGENT_DIR`;
var ENV_SESSION_DIR = `${APP_NAME.toUpperCase()}_CODING_AGENT_SESSION_DIR`;
function expandTildePath(path) {
  return normalizePath(path);
}
function getAgentDir() {
  const envDir = process.env[ENV_AGENT_DIR];
  if (envDir) {
    return expandTildePath(envDir);
  }
  return getHomeAgentDir();
}
function getHomeAgentDir() {
  return join2(homedir2(), CONFIG_DIR_NAME, "agent");
}
function getSessionsDir() {
  return join2(getAgentDir(), "sessions");
}

// ../pi/node_modules/@earendil-works/pi-ai/dist/utils/text.js
function contentText(content, separator = "\n") {
  if (typeof content === "string")
    return content;
  return content.filter((block) => block.type === "text").map((block) => block.text).join(separator);
}

// ../pi/node_modules/@earendil-works/pi-ai/dist/utils/transcript.js
function isSystemMessage(message) {
  return message.role === "system";
}
function getCurrentTools(messages) {
  const tools = /* @__PURE__ */ new Map();
  for (const message of messages) {
    if (!isSystemMessage(message))
      continue;
    for (const tool of message.toolsRemoved ?? [])
      tools.delete(tool.name);
    for (const tool of message.toolsAdded ?? [])
      tools.set(tool.name, tool);
  }
  return [...tools.values()];
}
function getCurrentSystemMessage(messages) {
  const content = [];
  const sections = /* @__PURE__ */ new Map();
  let timestamp;
  for (const message of messages) {
    if (!isSystemMessage(message))
      continue;
    timestamp ??= message.timestamp;
    const text = contentText(message.content);
    if (text.length > 0)
      content.push(text);
    for (const [name, value] of Object.entries(message.sections ?? {})) {
      if (value === null)
        sections.delete(name);
      else
        sections.set(name, value);
    }
  }
  const tools = getCurrentTools(messages);
  if (timestamp === void 0 && tools.length === 0)
    return void 0;
  return {
    role: "system",
    content: content.join("\n\n"),
    ...sections.size > 0 ? { sections: Object.fromEntries(sections) } : {},
    ...tools.length > 0 ? { toolsAdded: tools } : {},
    timestamp: timestamp ?? 0
  };
}

// ../pi/node_modules/@earendil-works/pi-ai/dist/utils/uuid.js
var MAX_UUID_V7_TIMESTAMP = 281474976710655;
var MAX_SEQUENCE = (1n << 41n) - 1n;
var lastOrdinaryTimestamp = -1;
var sequence;
function uuidv7(timestampMs) {
  const requestedTimestamp = timestampMs ?? Date.now();
  if (!Number.isInteger(requestedTimestamp) || requestedTimestamp < 0 || requestedTimestamp > MAX_UUID_V7_TIMESTAMP) {
    throw new RangeError(`UUIDv7 timestamp must be an integer between 0 and ${MAX_UUID_V7_TIMESTAMP}`);
  }
  const effectiveTimestamp = timestampMs === void 0 ? Math.max(requestedTimestamp, lastOrdinaryTimestamp) : timestampMs;
  if (timestampMs === void 0)
    lastOrdinaryTimestamp = effectiveTimestamp;
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  if (sequence === void 0) {
    sequence = BigInt(bytes[1]) << 32n | BigInt(bytes[2]) << 24n | BigInt(bytes[3]) << 16n | BigInt(bytes[4]) << 8n | BigInt(bytes[5]);
  } else {
    if (sequence === MAX_SEQUENCE)
      throw new RangeError("UUIDv7 generator sequence exhausted");
    sequence++;
  }
  const timestamp = BigInt(effectiveTimestamp);
  for (let index = 5; index >= 0; index--) {
    bytes[index] = Number(timestamp >> BigInt((5 - index) * 8)) & 255;
  }
  bytes[6] = 112 | Number(sequence >> 37n & 0x0fn);
  bytes[7] = Number(sequence >> 29n & 0xffn);
  bytes[8] = 128 | Number(sequence >> 23n & 0x3fn);
  bytes[9] = Number(sequence >> 15n & 0xffn);
  bytes[10] = Number(sequence >> 7n & 0xffn);
  bytes[11] = Number((sequence & 0x7fn) << 1n) | bytes[11] & 1;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0"));
  return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex.slice(6, 8).join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10).join("")}`;
}

// ../pi/node_modules/@earendil-works/pi-coding-agent/dist/core/session-manager.js
import { randomUUID } from "crypto";
import { appendFileSync, closeSync, createReadStream, existsSync as existsSync2, mkdirSync, openSync, readdirSync, readSync, statSync, writeFileSync } from "fs";
import { readdir, stat } from "fs/promises";
import { basename as basename2, dirname as dirname2, join as join3 } from "path";
import { createInterface } from "readline";
import { StringDecoder } from "string_decoder";

// ../pi/node_modules/@earendil-works/pi-coding-agent/dist/core/messages.js
function createBranchSummaryMessage(summary2, fromId, timestamp) {
  return {
    role: "branchSummary",
    summary: summary2,
    fromId,
    timestamp: new Date(timestamp).getTime()
  };
}
function createCompactionSummaryMessage(summary2, tokensBefore, timestamp) {
  return {
    role: "compactionSummary",
    summary: summary2,
    tokensBefore,
    timestamp: new Date(timestamp).getTime()
  };
}
function createCustomMessage(customType, content, display, details, timestamp) {
  return {
    role: "custom",
    customType,
    content,
    display,
    details,
    timestamp: new Date(timestamp).getTime()
  };
}

// ../pi/node_modules/@earendil-works/pi-coding-agent/dist/core/session-manager.js
var CURRENT_SESSION_VERSION = 3;
function createSessionId() {
  return uuidv7();
}
function assertValidSessionId(id) {
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/.test(id)) {
    throw new Error("Session id must be non-empty, contain only alphanumeric characters, '-', '_', and '.', and start and end with an alphanumeric character");
  }
}
function generateId(byId) {
  for (let i = 0; i < 100; i++) {
    const id = randomUUID().slice(0, 8);
    if (!byId.has(id))
      return id;
  }
  return randomUUID();
}
function migrateV1ToV2(entries) {
  const ids = /* @__PURE__ */ new Set();
  let prevId = null;
  for (const entry of entries) {
    if (entry.type === "session") {
      entry.version = 2;
      continue;
    }
    entry.id = generateId(ids);
    entry.parentId = prevId;
    prevId = entry.id;
    if (entry.type === "compaction") {
      const comp = entry;
      if (typeof comp.firstKeptEntryIndex === "number") {
        const targetEntry = entries[comp.firstKeptEntryIndex];
        if (targetEntry && targetEntry.type !== "session") {
          comp.firstKeptEntryId = targetEntry.id;
        }
        delete comp.firstKeptEntryIndex;
      }
    }
  }
}
function migrateV2ToV3(entries) {
  for (const entry of entries) {
    if (entry.type === "session") {
      entry.version = 3;
      continue;
    }
    if (entry.type === "message") {
      const msgEntry = entry;
      if (msgEntry.message && msgEntry.message.role === "hookMessage") {
        msgEntry.message.role = "custom";
      }
    }
  }
}
function migrateToCurrentVersion(entries) {
  const header = entries.find((e) => e.type === "session");
  const version = header?.version ?? 1;
  if (version >= CURRENT_SESSION_VERSION)
    return false;
  if (version < 2)
    migrateV1ToV2(entries);
  if (version < 3)
    migrateV2ToV3(entries);
  return true;
}
function buildEntryIndex(entries, byId) {
  if (byId)
    return byId;
  const index = /* @__PURE__ */ new Map();
  for (const entry of entries) {
    index.set(entry.id, entry);
  }
  return index;
}
function buildSessionPath(entries, leafId, byId) {
  const index = buildEntryIndex(entries, byId);
  let leaf;
  if (leafId === null) {
    return [];
  }
  if (leafId) {
    leaf = index.get(leafId);
  }
  leaf ??= entries[entries.length - 1];
  if (!leaf) {
    return [];
  }
  const path = [];
  let current = leaf;
  while (current) {
    path.push(current);
    current = current.parentId ? index.get(current.parentId) : void 0;
  }
  path.reverse();
  return path;
}
function getSessionContextSettings(path) {
  let thinkingLevel = "off";
  let model = null;
  for (const entry of path) {
    if (entry.type === "thinking_level_change") {
      thinkingLevel = entry.thinkingLevel;
    } else if (entry.type === "model_change") {
      model = { provider: entry.provider, modelId: entry.modelId };
    } else if (entry.type === "message" && entry.message.role === "assistant") {
      model = { provider: entry.message.provider, modelId: entry.message.model };
    }
  }
  return { thinkingLevel, model };
}
function sessionEntryToContextMessages(entry) {
  if (entry.type === "message") {
    const message = entry.message;
    if (message.role === "system" && message.content == null)
      return [{ ...message, content: "" }];
    if ((message.role === "user" || message.role === "assistant" || message.role === "toolResult") && message.content == null) {
      return [{ ...message, content: [] }];
    }
    return [message];
  }
  if (entry.type === "custom_message") {
    return [
      createCustomMessage(entry.customType, entry.content ?? [], entry.display, entry.details, entry.timestamp)
    ];
  }
  if (entry.type === "branch_summary" && entry.summary) {
    return [createBranchSummaryMessage(entry.summary, entry.fromId, entry.timestamp)];
  }
  if (entry.type === "compaction") {
    const summary2 = createCompactionSummaryMessage(entry.summary, entry.tokensBefore, entry.timestamp);
    return entry.systemMessage ? [entry.systemMessage, summary2] : [summary2];
  }
  return [];
}
function buildContextEntries(entries, leafId, byId) {
  const path = buildSessionPath(entries, leafId, byId);
  let compaction = null;
  for (const entry of path) {
    if (entry.type === "compaction") {
      compaction = entry;
    }
  }
  if (!compaction) {
    return path;
  }
  const compactionIdx = path.findIndex((entry) => entry.id === compaction.id);
  if (compactionIdx < 0) {
    return path;
  }
  const contextEntries = [compaction];
  let foundFirstKept = false;
  for (let i = 0; i < compactionIdx; i++) {
    const entry = path[i];
    if (entry.id === compaction.firstKeptEntryId) {
      foundFirstKept = true;
    }
    if (foundFirstKept && !(entry.type === "message" && entry.message.role === "system")) {
      contextEntries.push(entry);
    }
  }
  for (let i = compactionIdx + 1; i < path.length; i++) {
    contextEntries.push(path[i]);
  }
  return contextEntries;
}
function projectContextEntry(entry, edit) {
  const messages = sessionEntryToContextMessages(entry);
  if (!edit)
    return messages;
  const replacement = edit.replacement;
  if (replacement === null)
    return [];
  return messages.map((message) => {
    if (message.role !== "user" && message.role !== "assistant" && message.role !== "toolResult" && message.role !== "custom") {
      return message;
    }
    const content = (message.role === "assistant" || message.role === "toolResult") && typeof replacement.content === "string" ? [{ type: "text", text: replacement.content }] : replacement.content;
    return { ...message, content };
  });
}
function buildSessionProjection(entries, leafId, byId) {
  const path = buildSessionPath(entries, leafId, byId);
  const { thinkingLevel, model } = getSessionContextSettings(path);
  const contextEntries = buildContextEntries(entries, leafId, byId);
  const edits = /* @__PURE__ */ new Map();
  for (const entry of contextEntries) {
    if (entry.type === "context_edit")
      edits.set(entry.targetId, entry);
  }
  const projectedEntries = contextEntries.map((sourceEntry, index) => ({
    sourceEntry,
    // buildContextEntries() may retain an older compaction entry because its
    // raw ID lies inside the newest retained range. Only the newest compaction
    // at index zero contributes a checkpoint and summary.
    messages: sourceEntry.type === "compaction" && index > 0 ? [] : projectContextEntry(sourceEntry, edits.get(sourceEntry.id))
  }));
  return {
    entries: projectedEntries,
    messages: projectedEntries.flatMap((entry) => entry.messages),
    thinkingLevel,
    model
  };
}
function getDefaultSessionDirPath(cwd, agentDir = getAgentDir()) {
  const resolvedCwd = resolvePath(cwd);
  const resolvedAgentDir = resolvePath(agentDir);
  const safePath = `--${resolvedCwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
  return join3(resolvedAgentDir, "sessions", safePath);
}
function getDefaultSessionDir(cwd, agentDir = getAgentDir()) {
  const sessionDir = getDefaultSessionDirPath(cwd, agentDir);
  if (!existsSync2(sessionDir)) {
    mkdirSync(sessionDir, { recursive: true });
  }
  return sessionDir;
}
var SESSION_READ_BUFFER_SIZE = 1024 * 1024;
var SESSION_HEADER_READ_BUFFER_SIZE = 4096;
var MAX_SESSION_HEADER_SCAN_BYTES = 1024 * 1024;
var SessionHeaderScanLimitError = class extends Error {
  constructor(filePath) {
    super(`Session header exceeds ${MAX_SESSION_HEADER_SCAN_BYTES}-byte scan limit: ${filePath}`);
    this.name = "SessionHeaderScanLimitError";
  }
};
function parseSessionEntryLine(line) {
  if (!line.trim())
    return null;
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}
function loadEntriesFromFile(filePath) {
  const resolvedFilePath = normalizePath(filePath);
  if (!existsSync2(resolvedFilePath))
    return [];
  const entries = [];
  let pending = "";
  const fd = openSync(resolvedFilePath, "r");
  try {
    const decoder = new StringDecoder("utf8");
    const buffer = Buffer.allocUnsafe(SESSION_READ_BUFFER_SIZE);
    while (true) {
      const bytesRead = readSync(fd, buffer, 0, buffer.length, null);
      if (bytesRead === 0)
        break;
      const text = decoder.write(buffer.subarray(0, bytesRead));
      let lineStart = 0;
      let newlineIndex = text.indexOf("\n", lineStart);
      while (newlineIndex !== -1) {
        const entry = parseSessionEntryLine(pending + text.slice(lineStart, newlineIndex));
        if (entry)
          entries.push(entry);
        pending = "";
        lineStart = newlineIndex + 1;
        newlineIndex = text.indexOf("\n", lineStart);
      }
      pending += text.slice(lineStart);
    }
    pending += decoder.end();
    const finalEntry = parseSessionEntryLine(pending);
    if (finalEntry)
      entries.push(finalEntry);
  } finally {
    closeSync(fd);
  }
  if (entries.length === 0)
    return entries;
  const header = entries[0];
  if (header.type !== "session" || typeof header.id !== "string") {
    return [];
  }
  if (pending)
    appendFileSync(resolvedFilePath, "\n");
  return entries;
}
function parseSessionHeaderCandidate(line) {
  if (!line.trim())
    return void 0;
  const entry = parseSessionEntryLine(line);
  if (!entry)
    return void 0;
  if (entry.type !== "session" || typeof entry.id !== "string")
    return null;
  return entry;
}
function readSessionHeader(filePath) {
  const fd = openSync(filePath, "r");
  try {
    const decoder = new StringDecoder("utf8");
    const buffer = Buffer.allocUnsafe(SESSION_HEADER_READ_BUFFER_SIZE);
    const lineChunks = [];
    let scannedBytes = 0;
    while (scannedBytes < MAX_SESSION_HEADER_SCAN_BYTES) {
      const readLength = Math.min(buffer.length, MAX_SESSION_HEADER_SCAN_BYTES - scannedBytes);
      const bytesRead = readSync(fd, buffer, 0, readLength, null);
      if (bytesRead === 0) {
        lineChunks.push(decoder.end());
        return parseSessionHeaderCandidate(lineChunks.join("")) ?? null;
      }
      scannedBytes += bytesRead;
      const chunk = decoder.write(buffer.subarray(0, bytesRead));
      let lineStart = 0;
      let newlineIndex = chunk.indexOf("\n", lineStart);
      while (newlineIndex !== -1) {
        lineChunks.push(chunk.slice(lineStart, newlineIndex));
        const header = parseSessionHeaderCandidate(lineChunks.join(""));
        if (header !== void 0)
          return header;
        lineChunks.length = 0;
        lineStart = newlineIndex + 1;
        newlineIndex = chunk.indexOf("\n", lineStart);
      }
      lineChunks.push(chunk.slice(lineStart));
    }
    const probe = Buffer.allocUnsafe(1);
    if (readSync(fd, probe, 0, probe.length, null) === 0) {
      lineChunks.push(decoder.end());
      return parseSessionHeaderCandidate(lineChunks.join("")) ?? null;
    }
    throw new SessionHeaderScanLimitError(filePath);
  } finally {
    closeSync(fd);
  }
}
function readSessionHeaderForDiscovery(filePath) {
  try {
    return readSessionHeader(filePath);
  } catch {
    return null;
  }
}
function getSessionHeaderCwd(header) {
  const cwd = header.cwd;
  return typeof cwd === "string" ? cwd : void 0;
}
function sessionCwdMatches(cwd, resolvedCwd) {
  return cwd !== void 0 && cwd !== "" && pathsEqual(resolvePath(cwd), resolvedCwd);
}
function findMostRecentSession(sessionDir, cwd) {
  const resolvedSessionDir = normalizePath(sessionDir);
  const resolvedCwd = cwd ? resolvePath(cwd) : void 0;
  try {
    const files = readdirSync(resolvedSessionDir).filter((file) => file.endsWith(".jsonl")).map((file) => join3(resolvedSessionDir, file)).map((path) => ({ path, mtime: statSync(path).mtimeMs })).sort((a, b) => b.mtime - a.mtime);
    for (const { path } of files) {
      const header = readSessionHeaderForDiscovery(path);
      if (header && (!resolvedCwd || sessionCwdMatches(getSessionHeaderCwd(header), resolvedCwd)))
        return path;
    }
    return null;
  } catch {
    return null;
  }
}
function isMessageWithContent(message) {
  return typeof message.role === "string" && "content" in message;
}
function extractTextContent(message) {
  const content = message.content;
  if (typeof content === "string") {
    return content;
  }
  return content.filter((block) => block.type === "text").map((block) => block.text).join(" ");
}
function getMessageActivityTime(entry) {
  const message = entry.message;
  if (!isMessageWithContent(message))
    return void 0;
  if (message.role !== "user" && message.role !== "assistant")
    return void 0;
  const msgTimestamp = message.timestamp;
  if (typeof msgTimestamp === "number") {
    return msgTimestamp;
  }
  const t = new Date(entry.timestamp).getTime();
  return Number.isNaN(t) ? void 0 : t;
}
async function buildSessionInfo(filePath, signal, fileStats) {
  try {
    const stats = fileStats ?? await stat(filePath);
    let header = null;
    let messageCount = 0;
    let firstMessage = "";
    const allMessages = [];
    let name;
    let lastActivityTime;
    const stream = createReadStream(filePath, { encoding: "utf8" });
    try {
      const rl = createInterface({ input: stream, crlfDelay: Infinity });
      for await (const line of rl) {
        signal?.throwIfAborted();
        const entry = parseSessionEntryLine(line);
        if (!entry)
          continue;
        if (!header) {
          if (entry.type !== "session")
            return null;
          header = entry;
          continue;
        }
        if (entry.type === "session_info") {
          name = entry.name?.trim() || void 0;
        }
        if (entry.type !== "message")
          continue;
        messageCount++;
        const activityTime = getMessageActivityTime(entry);
        if (typeof activityTime === "number") {
          lastActivityTime = Math.max(lastActivityTime ?? 0, activityTime);
        }
        const message = entry.message;
        if (!isMessageWithContent(message))
          continue;
        if (message.role !== "user" && message.role !== "assistant")
          continue;
        const textContent = extractTextContent(message);
        if (!textContent)
          continue;
        allMessages.push(textContent);
        if (!firstMessage && message.role === "user") {
          firstMessage = textContent;
        }
      }
    } finally {
      stream.destroy();
    }
    signal?.throwIfAborted();
    if (!header)
      return null;
    const cwd = typeof header.cwd === "string" ? header.cwd : "";
    const parentSessionPath = header.parentSession;
    const headerTime = typeof header.timestamp === "string" ? new Date(header.timestamp).getTime() : NaN;
    const modified = typeof lastActivityTime === "number" && lastActivityTime > 0 ? new Date(lastActivityTime) : !Number.isNaN(headerTime) ? new Date(headerTime) : stats.mtime;
    return {
      path: filePath,
      id: header.id,
      cwd,
      name,
      parentSessionPath,
      created: new Date(header.timestamp),
      modified,
      messageCount,
      firstMessage: firstMessage || "(no messages)",
      allMessagesText: allMessages.join(" ")
    };
  } catch {
    signal?.throwIfAborted();
    return null;
  }
}
var MAX_CONCURRENT_SESSION_INFO_LOADS = 10;
var MAX_CONCURRENT_SESSION_DISCOVERY_LOADS = 64;
var CURRENT_SESSION_LIST_PUBLISH_INTERVAL = 10;
var ALL_SESSION_LIST_PUBLISH_INTERVAL = 100;
async function mapWithConcurrency(items, limit, map, signal) {
  const results = new Array(items.length);
  let nextIndex = 0;
  const worker = async () => {
    while (nextIndex < items.length) {
      signal?.throwIfAborted();
      const index = nextIndex++;
      results[index] = await map(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}
function sortSessionInfos(sessions) {
  return sessions.sort((a, b) => b.modified.getTime() - a.modified.getTime());
}
function buildSessionInfosWithConcurrency(files, onLoaded, signal) {
  return mapWithConcurrency(files, MAX_CONCURRENT_SESSION_INFO_LOADS, async (file, index) => {
    const info = await buildSessionInfo(file.path, signal, file.stats);
    onLoaded(info, index);
    return info;
  }, signal);
}
async function listSessionsFromDir(dir, onProgress, signal) {
  signal?.throwIfAborted();
  if (!existsSync2(dir))
    return [];
  try {
    const dirEntries = await readdir(dir);
    const files = dirEntries.filter((file) => file.endsWith(".jsonl")).sort((a, b) => b.localeCompare(a)).map((file) => ({ path: join3(dir, file) }));
    const total = files.length;
    const partialSessions = [];
    let loaded = 0;
    const results = await buildSessionInfosWithConcurrency(files, (info) => {
      loaded++;
      if (info)
        partialSessions.push(info);
      const publishPartial = loaded === 1 || loaded % CURRENT_SESSION_LIST_PUBLISH_INTERVAL === 0 || loaded === files.length;
      onProgress?.(loaded, total, publishPartial ? sortSessionInfos([...partialSessions]) : void 0);
    }, signal);
    return results.filter((info) => info !== null);
  } catch {
    signal?.throwIfAborted();
    return [];
  }
}
var SessionManager = class _SessionManager {
  sessionId = "";
  sessionFile;
  sessionDir;
  customSessionDir;
  cwd;
  persist;
  flushed = false;
  fileEntries = [];
  byId = /* @__PURE__ */ new Map();
  labelsById = /* @__PURE__ */ new Map();
  labelTimestampsById = /* @__PURE__ */ new Map();
  leafId = null;
  /**
   * @param customSessionDir Custom session directory, or undefined for the cwd's default directory.
   *   The directory is created when the first session file is written.
   */
  constructor(cwd, customSessionDir, sessionFile, persist, newSessionOptions, preloadedFileEntries) {
    this.cwd = resolvePath(cwd);
    const defaultSessionDir = getDefaultSessionDirPath(this.cwd);
    this.customSessionDir = customSessionDir && !pathsEqual(customSessionDir, defaultSessionDir) ? normalizePath(customSessionDir) : void 0;
    this.sessionDir = persist ? this.customSessionDir ?? defaultSessionDir : "";
    this.persist = persist;
    if (sessionFile) {
      this._setSessionFile(sessionFile, preloadedFileEntries);
    } else if (preloadedFileEntries?.length) {
      this._loadEntries(preloadedFileEntries, newSessionOptions);
    } else {
      this.newSession(newSessionOptions);
    }
  }
  /** Switch to a different session file (used for resume and branching) */
  setSessionFile(sessionFile) {
    this._setSessionFile(sessionFile);
  }
  _setSessionFile(sessionFile, preloadedFileEntries) {
    this.sessionFile = resolvePath(sessionFile);
    if (existsSync2(this.sessionFile)) {
      const entries = preloadedFileEntries ?? loadEntriesFromFile(this.sessionFile);
      if (entries.length === 0) {
        const explicitPath = this.sessionFile;
        if (statSync(explicitPath).size > 0) {
          throw new Error(`Session file is not a valid ${APP_NAME} session: ${explicitPath}`);
        }
        this.newSession();
        this.sessionFile = explicitPath;
        this._rewriteFile();
        this.flushed = true;
        return;
      }
      this._loadEntries(entries);
      this.flushed = true;
    } else {
      const explicitPath = this.sessionFile;
      this.newSession();
      this.sessionFile = explicitPath;
    }
  }
  newSession(options) {
    if (options?.id !== void 0) {
      assertValidSessionId(options.id);
    }
    this.sessionId = options?.id ?? createSessionId();
    const timestamp = (/* @__PURE__ */ new Date()).toISOString();
    const header = {
      type: "session",
      version: CURRENT_SESSION_VERSION,
      id: this.sessionId,
      timestamp,
      cwd: this.cwd,
      parentSession: options?.parentSession
    };
    this.fileEntries = [header];
    this.byId.clear();
    this.labelsById.clear();
    this.labelTimestampsById.clear();
    this.leafId = null;
    this.flushed = false;
    if (this.persist) {
      const fileTimestamp = timestamp.replace(/[:.]/g, "-");
      this.sessionFile = join3(this.getSessionDir(), `${fileTimestamp}_${this.sessionId}.jsonl`);
    }
    return this.sessionFile;
  }
  _loadEntries(entries, options) {
    const header = entries.find((e) => e.type === "session");
    if (header) {
      this.fileEntries = entries;
      this.sessionId = header.id;
      if (migrateToCurrentVersion(this.fileEntries)) {
        this._rewriteFile();
      }
    } else {
      this.newSession(options);
      this.fileEntries = this.fileEntries.concat(entries);
    }
    this._buildIndex();
  }
  _buildIndex() {
    this.byId.clear();
    this.labelsById.clear();
    this.labelTimestampsById.clear();
    this.leafId = null;
    for (const entry of this.fileEntries) {
      if (entry.type === "session")
        continue;
      this.byId.set(entry.id, entry);
      this.leafId = entry.id;
      if (entry.type === "label") {
        if (entry.label) {
          this.labelsById.set(entry.targetId, entry.label);
          this.labelTimestampsById.set(entry.targetId, entry.timestamp);
        } else {
          this.labelsById.delete(entry.targetId);
          this.labelTimestampsById.delete(entry.targetId);
        }
      }
    }
  }
  _rewriteFile() {
    if (!this.persist || !this.sessionFile)
      return;
    mkdirSync(dirname2(this.sessionFile), { recursive: true });
    const fd = openSync(this.sessionFile, "w");
    try {
      for (const entry of this.fileEntries) {
        writeFileSync(fd, `${JSON.stringify(entry)}
`);
      }
    } finally {
      closeSync(fd);
    }
  }
  isPersisted() {
    return this.persist;
  }
  getCwd() {
    return this.cwd;
  }
  /** Directory where /new, /fork and /clone create session files: the custom directory or the cwd's default. */
  getSessionDir() {
    return this.sessionDir;
  }
  /** The custom session directory (--session-dir, env or setting), or undefined when using the cwd's default. */
  getCustomSessionDir() {
    return this.customSessionDir;
  }
  /** True when sessions use the cwd's default directory rather than a custom session directory. */
  usesDefaultSessionDir() {
    return this.customSessionDir === void 0;
  }
  getSessionId() {
    return this.sessionId;
  }
  getSessionFile() {
    return this.sessionFile;
  }
  /**
   * A new session file is created only once the session contains a user or assistant message.
   * Setup entries alone (model, thinking level, system prompt) stay in memory so opening and
   * closing pi without chatting leaves no file behind. Starting at the user message (not the
   * first assistant reply) keeps the prompt on disk if the first turn never completes (#10000).
   */
  _hasConversation() {
    return this.fileEntries.some((e) => e.type === "message" && (e.message.role === "user" || e.message.role === "assistant"));
  }
  _persist(entry) {
    if (!this.persist || !this.sessionFile)
      return;
    if (!this.flushed) {
      if (!this._hasConversation())
        return;
      mkdirSync(dirname2(this.sessionFile), { recursive: true });
      const fd = openSync(this.sessionFile, "wx");
      try {
        for (const e of this.fileEntries) {
          writeFileSync(fd, `${JSON.stringify(e)}
`);
        }
      } finally {
        closeSync(fd);
      }
      this.flushed = true;
    } else {
      appendFileSync(this.sessionFile, `${JSON.stringify(entry)}
`);
    }
  }
  _appendEntry(entry) {
    const previousLeafId = this.leafId;
    this.fileEntries.push(entry);
    this.byId.set(entry.id, entry);
    this.leafId = entry.id;
    try {
      this._persist(entry);
    } catch (error) {
      this.fileEntries.pop();
      this.byId.delete(entry.id);
      this.leafId = previousLeafId;
      throw error;
    }
  }
  /** Append a message as child of current leaf, then advance leaf. Returns entry id.
   * Does not allow writing CompactionSummaryMessage and BranchSummaryMessage directly.
   * Reason: we want these to be top-level entries in the session, not message session entries,
   * so it is easier to find them.
   * These need to be appended via appendCompaction() and appendBranchSummary() methods.
   */
  appendMessage(message) {
    const entry = {
      type: "message",
      id: generateId(this.byId),
      parentId: this.leafId,
      timestamp: (/* @__PURE__ */ new Date()).toISOString(),
      message
    };
    this._appendEntry(entry);
    return entry.id;
  }
  /** Append a thinking level change as child of current leaf, then advance leaf. Returns entry id. */
  appendThinkingLevelChange(thinkingLevel) {
    const entry = {
      type: "thinking_level_change",
      id: generateId(this.byId),
      parentId: this.leafId,
      timestamp: (/* @__PURE__ */ new Date()).toISOString(),
      thinkingLevel
    };
    this._appendEntry(entry);
    return entry.id;
  }
  /** Append a model change as child of current leaf, then advance leaf. Returns entry id. */
  appendModelChange(provider, modelId) {
    const entry = {
      type: "model_change",
      id: generateId(this.byId),
      parentId: this.leafId,
      timestamp: (/* @__PURE__ */ new Date()).toISOString(),
      provider,
      modelId
    };
    this._appendEntry(entry);
    return entry.id;
  }
  /** Append model-attributed usage that does not participate in LLM context. Returns the appended entry. */
  appendUsage(kind, provider, model, usage, note) {
    const entry = {
      type: "usage",
      id: generateId(this.byId),
      parentId: this.leafId,
      timestamp: (/* @__PURE__ */ new Date()).toISOString(),
      kind,
      provider,
      model,
      usage,
      ...note ? { note } : {}
    };
    this._appendEntry(entry);
    return entry;
  }
  /** Append a compaction summary as child of current leaf, then advance leaf. Returns entry id. */
  appendCompaction(summary2, firstKeptEntryId, tokensBefore, details, fromHook, usage) {
    const timestamp = (/* @__PURE__ */ new Date()).toISOString();
    const systemMessage = getCurrentSystemMessage(this.buildSessionProjection().messages);
    const id = generateId(this.byId);
    const entry = {
      type: "compaction",
      id,
      parentId: this.leafId,
      timestamp,
      summary: summary2,
      firstKeptEntryId: firstKeptEntryId ?? id,
      tokensBefore,
      details,
      usage,
      fromHook,
      ...systemMessage ? { systemMessage: { ...systemMessage, timestamp: new Date(timestamp).getTime() } } : {}
    };
    this._appendEntry(entry);
    return entry.id;
  }
  /** Append a custom entry (for extensions) as child of current leaf, then advance leaf. Returns entry id. */
  appendCustomEntry(customType, data) {
    const entry = {
      type: "custom",
      customType,
      data,
      id: generateId(this.byId),
      parentId: this.leafId,
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    };
    this._appendEntry(entry);
    return entry.id;
  }
  /** Append a session info entry (e.g., display name). Returns entry id. */
  appendSessionInfo(name) {
    const sanitizedName = name.replace(/[\r\n]+/g, " ").trim();
    const entry = {
      type: "session_info",
      id: generateId(this.byId),
      parentId: this.leafId,
      timestamp: (/* @__PURE__ */ new Date()).toISOString(),
      name: sanitizedName
    };
    this._appendEntry(entry);
    return entry.id;
  }
  /** Get the current session name from the latest session_info entry, if any. */
  getSessionName() {
    for (let i = this.fileEntries.length - 1; i >= 0; i--) {
      const entry = this.fileEntries[i];
      if (entry.type === "session_info") {
        return entry.name?.trim() || void 0;
      }
    }
    return void 0;
  }
  /**
   * Append a custom message entry (for extensions) that participates in LLM context.
   * @param customType Extension identifier for filtering on reload
   * @param content Message content (string or TextContent/ImageContent array)
   * @param display Whether to show in TUI (true = styled display, false = hidden)
   * @param details Optional extension-specific metadata (not sent to LLM)
   * @returns Entry id
   */
  appendCustomMessageEntry(customType, content, display, details) {
    const entry = {
      type: "custom_message",
      customType,
      content,
      display,
      details,
      id: generateId(this.byId),
      parentId: this.leafId,
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    };
    this._appendEntry(entry);
    return entry.id;
  }
  /** Append a branch-local edit to an earlier model-visible entry. */
  appendContextEdit(targetId, replacement) {
    if (replacement !== null && (typeof replacement !== "object" || !("content" in replacement) || typeof replacement.content !== "string" && !Array.isArray(replacement.content))) {
      throw new Error("Context edit replacement must be null or contain string/array content");
    }
    const target = this.byId.get(targetId);
    if (!target)
      throw new Error(`Entry ${targetId} not found`);
    if (!this.getBranch().some((entry2) => entry2.id === targetId)) {
      throw new Error(`Entry ${targetId} is not on the active branch`);
    }
    const editable = target.type === "custom_message" || target.type === "message" && (target.message.role === "user" || target.message.role === "assistant" || target.message.role === "toolResult");
    if (!editable)
      throw new Error(`Entry ${targetId} does not contribute editable model content`);
    const targetRole = target.type === "message" ? target.message.role : "custom";
    const normalizedReplacement = replacement !== null && (targetRole === "assistant" || targetRole === "toolResult") && typeof replacement.content === "string" ? { content: [{ type: "text", text: replacement.content }] } : replacement;
    const entry = {
      type: "context_edit",
      id: generateId(this.byId),
      parentId: this.leafId,
      timestamp: (/* @__PURE__ */ new Date()).toISOString(),
      targetId,
      replacement: normalizedReplacement
    };
    this._appendEntry(entry);
    return entry.id;
  }
  // =========================================================================
  // Tree Traversal
  // =========================================================================
  getLeafId() {
    return this.leafId;
  }
  getLeafEntry() {
    return this.leafId ? this.byId.get(this.leafId) : void 0;
  }
  getEntry(id) {
    return this.byId.get(id);
  }
  /**
   * Get all direct children of an entry.
   */
  getChildren(parentId) {
    const children = [];
    for (const entry of this.byId.values()) {
      if (entry.parentId === parentId) {
        children.push(entry);
      }
    }
    return children;
  }
  /**
   * Get the label for an entry, if any.
   */
  getLabel(id) {
    return this.labelsById.get(id);
  }
  /**
   * Set or clear a label on an entry.
   * Labels are user-defined markers for bookmarking/navigation.
   * Pass undefined or empty string to clear the label.
   */
  appendLabelChange(targetId, label) {
    if (!this.byId.has(targetId)) {
      throw new Error(`Entry ${targetId} not found`);
    }
    const entry = {
      type: "label",
      id: generateId(this.byId),
      parentId: this.leafId,
      timestamp: (/* @__PURE__ */ new Date()).toISOString(),
      targetId,
      label
    };
    this._appendEntry(entry);
    if (label) {
      this.labelsById.set(targetId, label);
      this.labelTimestampsById.set(targetId, entry.timestamp);
    } else {
      this.labelsById.delete(targetId);
      this.labelTimestampsById.delete(targetId);
    }
    return entry.id;
  }
  /**
   * Walk from entry to root, returning all entries in path order.
   * Includes all entry types (messages, compaction, model changes, etc.).
   * Use buildSessionContext() to get the resolved messages for the LLM.
   */
  getBranch(fromId) {
    const path = [];
    const startId = fromId ?? this.leafId;
    let current = startId ? this.byId.get(startId) : void 0;
    while (current) {
      path.push(current);
      current = current.parentId ? this.byId.get(current.parentId) : void 0;
    }
    path.reverse();
    return path;
  }
  /**
   * Build the active, compaction-aware entry list for context/rendering.
   * Uses tree traversal from current leaf.
   */
  buildContextEntries() {
    return buildContextEntries(this.getEntries(), this.leafId, this.byId);
  }
  /**
   * Build the session context (what gets sent to the LLM).
   * Uses tree traversal from current leaf.
   */
  buildSessionProjection() {
    return buildSessionProjection(this.getEntries(), this.leafId, this.byId);
  }
  buildSessionContext() {
    const { messages, thinkingLevel, model } = this.buildSessionProjection();
    return { messages, thinkingLevel, model };
  }
  /**
   * Get session header.
   */
  getHeader() {
    const h = this.fileEntries.find((e) => e.type === "session");
    return h ? h : null;
  }
  /** Number of session entries (excludes header), without copying them like `getEntries()`. */
  getEntryCount() {
    return this.byId.size;
  }
  /**
   * Get all session entries (excludes header). Returns a shallow copy.
   * The session is append-only: use appendXXX() to add entries, branch() to
   * change the leaf pointer. Entries cannot be modified or deleted.
   */
  getEntries() {
    return this.fileEntries.filter((e) => e.type !== "session");
  }
  /**
   * Get the session as a tree structure. Returns a shallow defensive copy of all entries.
   * A well-formed session has exactly one root (first entry with parentId === null).
   * Orphaned entries (broken parent chain) are also returned as roots.
   */
  getTree() {
    const entries = this.getEntries();
    const nodeMap = /* @__PURE__ */ new Map();
    const roots = [];
    for (const entry of entries) {
      const label = this.labelsById.get(entry.id);
      const labelTimestamp = this.labelTimestampsById.get(entry.id);
      nodeMap.set(entry.id, { entry, children: [], label, labelTimestamp });
    }
    for (const entry of entries) {
      const node = nodeMap.get(entry.id);
      if (entry.parentId === null || entry.parentId === entry.id) {
        roots.push(node);
      } else {
        const parent = nodeMap.get(entry.parentId);
        if (parent) {
          parent.children.push(node);
        } else {
          roots.push(node);
        }
      }
    }
    const stack = [...roots];
    while (stack.length > 0) {
      const node = stack.pop();
      node.children.sort((a, b) => new Date(a.entry.timestamp).getTime() - new Date(b.entry.timestamp).getTime());
      stack.push(...node.children);
    }
    return roots;
  }
  // =========================================================================
  // Branching
  // =========================================================================
  /**
   * Start a new branch from an earlier entry.
   * Moves the leaf pointer to the specified entry. The next appendXXX() call
   * will create a child of that entry, forming a new branch. Existing entries
   * are not modified or deleted.
   */
  branch(branchFromId) {
    if (!this.byId.has(branchFromId)) {
      throw new Error(`Entry ${branchFromId} not found`);
    }
    this.leafId = branchFromId;
  }
  /**
   * Reset the leaf pointer to null (before any entries).
   * The next appendXXX() call will create a new root entry (parentId = null).
   * Use this when navigating to re-edit the first user message.
   */
  resetLeaf() {
    this.leafId = null;
  }
  /**
   * Start a new branch with a summary of the abandoned path.
   * Same as branch(), but also appends a branch_summary entry that captures
   * context from the abandoned conversation path.
   */
  branchWithSummary(branchFromId, summary2, details, fromHook, usage) {
    if (branchFromId !== null && !this.byId.has(branchFromId)) {
      throw new Error(`Entry ${branchFromId} not found`);
    }
    const fromId = this.leafId ?? "root";
    this.leafId = branchFromId;
    const entry = {
      type: "branch_summary",
      id: generateId(this.byId),
      parentId: branchFromId,
      timestamp: (/* @__PURE__ */ new Date()).toISOString(),
      fromId,
      summary: summary2,
      details,
      usage,
      fromHook
    };
    this._appendEntry(entry);
    return entry.id;
  }
  /**
   * Create a new session file containing only the path from root to the specified leaf.
   * Useful for extracting a single conversation path from a branched session.
   * Returns the new session file path, or undefined if not persisting.
   */
  createBranchedSession(leafId) {
    const previousSessionFile = this.sessionFile;
    const path = this.getBranch(leafId);
    if (path.length === 0) {
      throw new Error(`Entry ${leafId} not found`);
    }
    const pathWithoutLabels = [];
    const replacementByLabelId = /* @__PURE__ */ new Map();
    const pendingLabelIds = [];
    let pathParentId = null;
    for (const entry of path) {
      if (entry.type === "label") {
        pendingLabelIds.push(entry.id);
        continue;
      }
      for (const labelId of pendingLabelIds) {
        replacementByLabelId.set(labelId, entry.id);
      }
      pendingLabelIds.length = 0;
      pathWithoutLabels.push(entry.type === "compaction" ? {
        ...entry,
        parentId: pathParentId,
        firstKeptEntryId: entry.firstKeptEntryId === entry.id ? entry.id : replacementByLabelId.get(entry.firstKeptEntryId) ?? entry.firstKeptEntryId
      } : { ...entry, parentId: pathParentId });
      pathParentId = entry.id;
    }
    const newSessionId = createSessionId();
    const timestamp = (/* @__PURE__ */ new Date()).toISOString();
    const fileTimestamp = timestamp.replace(/[:.]/g, "-");
    const newSessionFile = join3(this.getSessionDir(), `${fileTimestamp}_${newSessionId}.jsonl`);
    const header = {
      type: "session",
      version: CURRENT_SESSION_VERSION,
      id: newSessionId,
      timestamp,
      cwd: this.cwd,
      parentSession: this.persist ? previousSessionFile : void 0
    };
    const pathEntryIds = new Set(pathWithoutLabels.map((e) => e.id));
    const labelsToWrite = [];
    for (const [targetId, label] of this.labelsById) {
      if (pathEntryIds.has(targetId)) {
        labelsToWrite.push({ targetId, label, timestamp: this.labelTimestampsById.get(targetId) });
      }
    }
    if (this.persist) {
      const lastEntryId = pathWithoutLabels[pathWithoutLabels.length - 1]?.id || null;
      let parentId2 = lastEntryId;
      const labelEntries2 = [];
      for (const { targetId, label, timestamp: labelTimestamp } of labelsToWrite) {
        const labelEntry = {
          type: "label",
          id: generateId(new Set(pathEntryIds)),
          parentId: parentId2,
          timestamp: labelTimestamp,
          targetId,
          label
        };
        pathEntryIds.add(labelEntry.id);
        labelEntries2.push(labelEntry);
        parentId2 = labelEntry.id;
      }
      this.fileEntries = [header, ...pathWithoutLabels, ...labelEntries2];
      this.sessionId = newSessionId;
      this.sessionFile = newSessionFile;
      this._buildIndex();
      if (this._hasConversation()) {
        this._rewriteFile();
        this.flushed = true;
      } else {
        this.flushed = false;
      }
      return newSessionFile;
    }
    const labelEntries = [];
    let parentId = pathWithoutLabels[pathWithoutLabels.length - 1]?.id || null;
    for (const { targetId, label, timestamp: labelTimestamp } of labelsToWrite) {
      const labelEntry = {
        type: "label",
        id: generateId(/* @__PURE__ */ new Set([...pathEntryIds, ...labelEntries.map((e) => e.id)])),
        parentId,
        timestamp: labelTimestamp,
        targetId,
        label
      };
      labelEntries.push(labelEntry);
      parentId = labelEntry.id;
    }
    this.fileEntries = [header, ...pathWithoutLabels, ...labelEntries];
    this.sessionId = newSessionId;
    this._buildIndex();
    return void 0;
  }
  /**
   * Create a new session.
   * @param cwd Working directory (stored in session header)
   * @param sessionDir Optional session directory. If omitted, uses default (~/.pi/agent/sessions/<encoded-cwd>/).
   */
  static create(cwd, sessionDir, options) {
    return new _SessionManager(cwd, sessionDir, void 0, true, options);
  }
  /**
   * Open a specific session file.
   * @param path Path to session file
   * @param sessionDir Optional session directory for /new, /fork and /clone. If omitted, uses the default of the
   *   session's cwd (~/.pi/agent/sessions/<encoded-cwd>/), wherever the file itself is.
   * @param cwdOverride Optional cwd override instead of the session header cwd.
   */
  static open(path, sessionDir, cwdOverride) {
    const resolvedPath = resolvePath(path);
    let header = null;
    let preloadedFileEntries;
    if (cwdOverride === void 0 && existsSync2(resolvedPath)) {
      try {
        header = readSessionHeader(resolvedPath);
      } catch (error) {
        if (!(error instanceof SessionHeaderScanLimitError))
          throw error;
        preloadedFileEntries = loadEntriesFromFile(resolvedPath);
        const firstEntry = preloadedFileEntries[0];
        header = firstEntry?.type === "session" ? firstEntry : null;
      }
    }
    const cwd = cwdOverride ?? (header ? getSessionHeaderCwd(header) : void 0) ?? process.cwd();
    return new _SessionManager(cwd, sessionDir, resolvedPath, true, void 0, preloadedFileEntries);
  }
  /**
   * Continue the most recent session, or create new if none.
   * @param cwd Working directory
   * @param sessionDir Optional session directory. If omitted, uses default (~/.pi/agent/sessions/<encoded-cwd>/).
   */
  static continueRecent(cwd, sessionDir) {
    const dir = sessionDir ? normalizePath(sessionDir) : getDefaultSessionDir(cwd);
    const filterCwd = sessionDir !== void 0 && !pathsEqual(dir, getDefaultSessionDirPath(cwd));
    const mostRecent = findMostRecentSession(dir, filterCwd ? cwd : void 0);
    if (mostRecent) {
      return new _SessionManager(cwd, sessionDir, mostRecent, true);
    }
    return new _SessionManager(cwd, sessionDir, void 0, true);
  }
  /** Create an in-memory session (no file persistence), optionally from entries held outside the filesystem. */
  static inMemory(cwd = process.cwd(), options, entries) {
    return new _SessionManager(cwd, void 0, void 0, false, options, entries);
  }
  /**
   * Fork a session from another project directory into the current project.
   * Creates a new session in the target cwd with the full history from the source session.
   * @param sourcePath Path to the source session file
   * @param targetCwd Target working directory (where the new session will be stored)
   * @param sessionDir Optional session directory. If omitted, uses default for targetCwd.
   */
  static forkFrom(sourcePath, targetCwd, sessionDir, options) {
    const resolvedSourcePath = resolvePath(sourcePath);
    const resolvedTargetCwd = resolvePath(targetCwd);
    const sourceEntries = loadEntriesFromFile(resolvedSourcePath);
    if (sourceEntries.length === 0) {
      throw new Error(`Cannot fork: source session file is empty or invalid: ${resolvedSourcePath}`);
    }
    const sourceHeader = sourceEntries.find((e) => e.type === "session");
    if (!sourceHeader) {
      throw new Error(`Cannot fork: source session has no header: ${resolvedSourcePath}`);
    }
    const dir = sessionDir ? normalizePath(sessionDir) : getDefaultSessionDir(resolvedTargetCwd);
    if (!existsSync2(dir)) {
      mkdirSync(dir, { recursive: true });
    }
    if (options?.id !== void 0) {
      assertValidSessionId(options.id);
    }
    const newSessionId = options?.id ?? createSessionId();
    const timestamp = (/* @__PURE__ */ new Date()).toISOString();
    const fileTimestamp = timestamp.replace(/[:.]/g, "-");
    const newSessionFile = join3(dir, `${fileTimestamp}_${newSessionId}.jsonl`);
    const newHeader = {
      type: "session",
      version: CURRENT_SESSION_VERSION,
      id: newSessionId,
      timestamp,
      cwd: resolvedTargetCwd,
      parentSession: resolvedSourcePath
    };
    const fd = openSync(newSessionFile, "wx");
    try {
      writeFileSync(fd, `${JSON.stringify(newHeader)}
`);
      for (const entry of sourceEntries) {
        if (entry.type !== "session") {
          writeFileSync(fd, `${JSON.stringify(entry)}
`);
        }
      }
    } finally {
      closeSync(fd);
    }
    return new _SessionManager(resolvedTargetCwd, sessionDir, newSessionFile, true);
  }
  /**
   * Find an exact session ID without loading transcript bodies.
   * @param cwd Working directory (used to compute default session directory)
   * @param id Exact session ID
   * @param sessionDir Optional session directory. If omitted, uses default (~/.pi/agent/sessions/<encoded-cwd>/).
   */
  static findById(cwd, id, sessionDir) {
    const dir = sessionDir ? normalizePath(sessionDir) : getDefaultSessionDir(cwd);
    const filterCwd = sessionDir !== void 0 && !pathsEqual(dir, getDefaultSessionDirPath(cwd));
    const resolvedCwd = resolvePath(cwd);
    try {
      for (const file of readdirSync(dir)) {
        if (!file.endsWith(".jsonl"))
          continue;
        const path = join3(dir, file);
        const header = readSessionHeaderForDiscovery(path);
        if (header?.id !== id)
          continue;
        if (filterCwd && !sessionCwdMatches(getSessionHeaderCwd(header), resolvedCwd))
          continue;
        return path;
      }
    } catch {
    }
    return void 0;
  }
  /**
   * List all sessions for a directory.
   * @param cwd Working directory (used to compute default session directory)
   * @param sessionDir Optional session directory. If omitted, uses default (~/.pi/agent/sessions/<encoded-cwd>/).
   * @param onProgress Optional callback for progress updates (loaded, total)
   */
  static async list(cwd, sessionDir, onProgress, signal) {
    const dir = sessionDir ? normalizePath(sessionDir) : getDefaultSessionDir(cwd);
    const filterCwd = sessionDir !== void 0 && !pathsEqual(dir, getDefaultSessionDirPath(cwd));
    const resolvedCwd = resolvePath(cwd);
    const includeSession = (session) => !filterCwd || sessionCwdMatches(session.cwd, resolvedCwd);
    const progress = onProgress ? (loaded, total, partialSessions) => onProgress(loaded, total, partialSessions?.filter(includeSession)) : void 0;
    const sessions = (await listSessionsFromDir(dir, progress, signal)).filter(includeSession);
    return sortSessionInfos(sessions);
  }
  static async listAll(sessionDirOrOnProgress, onProgressOrSignal, signal) {
    const customSessionDir = typeof sessionDirOrOnProgress === "string" ? normalizePath(sessionDirOrOnProgress) : void 0;
    const progress = typeof sessionDirOrOnProgress === "function" ? sessionDirOrOnProgress : typeof onProgressOrSignal === "function" ? onProgressOrSignal : void 0;
    const abortSignal = typeof sessionDirOrOnProgress === "string" || typeof onProgressOrSignal === "function" ? signal : onProgressOrSignal ?? signal;
    abortSignal?.throwIfAborted();
    if (customSessionDir) {
      return sortSessionInfos(await listSessionsFromDir(customSessionDir, progress, abortSignal));
    }
    const sessionsDir = getSessionsDir();
    try {
      if (!existsSync2(sessionsDir))
        return [];
      const entries = await readdir(sessionsDir, { withFileTypes: true });
      const dirs = entries.filter((entry) => entry.isDirectory() || entry.isSymbolicLink()).map((entry) => join3(sessionsDir, entry.name));
      const dirFiles = await mapWithConcurrency(dirs, MAX_CONCURRENT_SESSION_DISCOVERY_LOADS, async (dir) => {
        try {
          return (await readdir(dir)).filter((file) => file.endsWith(".jsonl")).map((file) => join3(dir, file));
        } catch {
          return [];
        }
      }, abortSignal);
      const allFiles = dirFiles.flat();
      const candidates = await mapWithConcurrency(allFiles, MAX_CONCURRENT_SESSION_DISCOVERY_LOADS, async (path) => {
        try {
          return { path, stats: await stat(path) };
        } catch {
          return { path };
        }
      }, abortSignal);
      candidates.sort((a, b) => (b.stats?.mtimeMs ?? Number.NEGATIVE_INFINITY) - (a.stats?.mtimeMs ?? Number.NEGATIVE_INFINITY) || basename2(b.path).localeCompare(basename2(a.path)));
      const totalFiles = candidates.length;
      let loaded = 0;
      let firstCandidateLoaded = false;
      const partialSessions = [];
      const results = await buildSessionInfosWithConcurrency(candidates, (info, index) => {
        loaded++;
        if (index === 0)
          firstCandidateLoaded = true;
        if (info)
          partialSessions.push(info);
        const publishPartial = firstCandidateLoaded && (index === 0 || loaded % ALL_SESSION_LIST_PUBLISH_INTERVAL === 0 || loaded === totalFiles);
        progress?.(loaded, totalFiles, publishPartial ? sortSessionInfos([...partialSessions]) : void 0);
      }, abortSignal);
      return sortSessionInfos(results.filter((info) => info !== null));
    } catch {
      abortSignal?.throwIfAborted();
      return [];
    }
  }
};

// ../pi/node_modules/@earendil-works/pi-tui/dist/fuzzy.js
function scorePositions(textLower, positions) {
  let score = 0;
  let lastMatchIndex = -1;
  let consecutiveMatches = 0;
  for (const i of positions) {
    if (lastMatchIndex === i - 1) {
      consecutiveMatches++;
      score -= consecutiveMatches * 5;
    } else {
      consecutiveMatches = 0;
      if (lastMatchIndex >= 0) {
        score += (i - lastMatchIndex - 1) * 2;
      }
    }
    if (i === 0 || /[\s\-_./:]/.test(textLower[i - 1])) {
      score -= 10;
    }
    score += i * 0.1;
    lastMatchIndex = i;
  }
  return score;
}
function matchQuery(normalizedQuery, textLower) {
  if (normalizedQuery.length === 0) {
    return { matches: true, score: 0 };
  }
  if (normalizedQuery.length > textLower.length) {
    return { matches: false, score: 0 };
  }
  const positions = [];
  let lastMatchIndex = -1;
  for (let queryIndex = 0; queryIndex < normalizedQuery.length; queryIndex++) {
    const i = textLower.indexOf(normalizedQuery[queryIndex], lastMatchIndex + 1);
    if (i === -1) {
      return { matches: false, score: 0 };
    }
    positions.push(i);
    lastMatchIndex = i;
  }
  let score = scorePositions(textLower, positions);
  for (let start = textLower.indexOf(normalizedQuery); start !== -1; start = textLower.indexOf(normalizedQuery, start + 1)) {
    for (let k = 0; k < positions.length; k++) {
      positions[k] = start + k;
    }
    score = Math.min(score, scorePositions(textLower, positions));
  }
  if (normalizedQuery === textLower) {
    score -= 100;
  }
  return { matches: true, score };
}
function fuzzyMatch(query, text) {
  const queryLower = query.toLowerCase();
  const textLower = text.toLowerCase();
  const primaryMatch = matchQuery(queryLower, textLower);
  if (primaryMatch.matches) {
    return primaryMatch;
  }
  const alphaNumericMatch = queryLower.match(/^(?<letters>[a-z]+)(?<digits>[0-9]+)$/);
  const numericAlphaMatch = queryLower.match(/^(?<digits>[0-9]+)(?<letters>[a-z]+)$/);
  const swappedQuery = alphaNumericMatch ? `${alphaNumericMatch.groups?.digits ?? ""}${alphaNumericMatch.groups?.letters ?? ""}` : numericAlphaMatch ? `${numericAlphaMatch.groups?.letters ?? ""}${numericAlphaMatch.groups?.digits ?? ""}` : "";
  if (!swappedQuery) {
    return primaryMatch;
  }
  const swappedMatch = matchQuery(swappedQuery, textLower);
  if (!swappedMatch.matches) {
    return primaryMatch;
  }
  return { matches: true, score: swappedMatch.score + 5 };
}

// ../pi/node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/components/session-selector-search.js
function normalizeWhitespaceLower(text) {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}
var TIER_NAME = 0;
var TIER_TEXT = 1;
var TIER_FUZZY = 2;
var TIER_WEIGHT = 1e6;
var messageTextCache = /* @__PURE__ */ new WeakMap();
function getMessageText(session) {
  let cached = messageTextCache.get(session);
  if (!cached || cached.source !== session.allMessagesText) {
    cached = { source: session.allMessagesText, lower: session.allMessagesText.toLowerCase() };
    messageTextCache.set(session, cached);
  }
  return cached;
}
function getNormalizedMessageText(session) {
  const cached = getMessageText(session);
  cached.normalized ??= cached.lower.replace(/\s+/g, " ").trim();
  return cached.normalized;
}
function tierScore(tier, score = 0) {
  return tier * TIER_WEIGHT + score;
}
function matchLiteralToken(session, value) {
  const name = session.name?.toLowerCase() ?? "";
  if (name.includes(value))
    return tierScore(TIER_NAME, fuzzyMatch(value, name).score);
  if (session.id.toLowerCase().includes(value))
    return tierScore(TIER_TEXT);
  if (getMessageText(session).lower.includes(value))
    return tierScore(TIER_TEXT);
  if (session.cwd.toLowerCase().includes(value))
    return tierScore(TIER_TEXT);
  return void 0;
}
function matchFuzzyToken(session, value) {
  const literal = matchLiteralToken(session, value.toLowerCase());
  if (literal !== void 0)
    return literal;
  let best;
  for (const field of [session.name ?? "", session.cwd]) {
    const m = fuzzyMatch(value, field);
    if (m.matches && (best === void 0 || m.score < best))
      best = m.score;
  }
  return best === void 0 ? void 0 : tierScore(TIER_FUZZY, best);
}
function matchPhraseToken(session, phrase) {
  const name = normalizeWhitespaceLower(session.name ?? "");
  if (name.includes(phrase))
    return tierScore(TIER_NAME, fuzzyMatch(phrase, name).score);
  if (session.id.toLowerCase().includes(phrase))
    return tierScore(TIER_TEXT);
  if (getNormalizedMessageText(session).includes(phrase))
    return tierScore(TIER_TEXT);
  if (normalizeWhitespaceLower(session.cwd).includes(phrase))
    return tierScore(TIER_TEXT);
  return void 0;
}
function matchRegex(session, regex) {
  if (session.name && regex.test(session.name))
    return tierScore(TIER_NAME);
  if (regex.test(session.id) || regex.test(session.allMessagesText) || regex.test(session.cwd)) {
    return tierScore(TIER_TEXT);
  }
  return void 0;
}
function hasSessionName(session) {
  return Boolean(session.name?.trim());
}
function matchesNameFilter(session, filter) {
  if (filter === "all")
    return true;
  return hasSessionName(session);
}
function parseSearchQuery(query) {
  const trimmed = query.trim();
  if (!trimmed) {
    return { mode: "tokens", tokens: [], regex: null };
  }
  if (trimmed.startsWith("re:")) {
    const pattern = trimmed.slice(3).trim();
    if (!pattern) {
      return { mode: "regex", tokens: [], regex: null, error: "Empty regex" };
    }
    try {
      return { mode: "regex", tokens: [], regex: new RegExp(pattern, "i") };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { mode: "regex", tokens: [], regex: null, error: msg };
    }
  }
  const tokens = [];
  let buf = "";
  let inQuote = false;
  let hadUnclosedQuote = false;
  const flush = (kind) => {
    const v = buf.trim();
    buf = "";
    if (!v)
      return;
    tokens.push({ kind, value: v });
  };
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '"') {
      if (inQuote) {
        flush("phrase");
        inQuote = false;
      } else {
        flush("fuzzy");
        inQuote = true;
      }
      continue;
    }
    if (!inQuote && /\s/.test(ch)) {
      flush("fuzzy");
      continue;
    }
    buf += ch;
  }
  if (inQuote) {
    hadUnclosedQuote = true;
  }
  if (hadUnclosedQuote) {
    return {
      mode: "tokens",
      tokens: trimmed.split(/\s+/).map((t) => t.trim()).filter((t) => t.length > 0).map((t) => ({ kind: "fuzzy", value: t })),
      regex: null
    };
  }
  flush(inQuote ? "phrase" : "fuzzy");
  return { mode: "tokens", tokens, regex: null };
}
function matchSession(session, parsed) {
  if (parsed.mode === "regex") {
    if (!parsed.regex) {
      return { matches: false, score: 0 };
    }
    const score = matchRegex(session, parsed.regex);
    return score === void 0 ? { matches: false, score: 0 } : { matches: true, score };
  }
  let totalScore = 0;
  for (const token of parsed.tokens) {
    let score;
    if (token.kind === "phrase") {
      const phrase = normalizeWhitespaceLower(token.value);
      if (!phrase)
        continue;
      score = matchPhraseToken(session, phrase);
    } else {
      score = matchFuzzyToken(session, token.value);
    }
    if (score === void 0)
      return { matches: false, score: 0 };
    totalScore += score;
  }
  return { matches: true, score: totalScore };
}
function filterAndSortSessions(sessions, query, sortMode, nameFilter = "all") {
  const nameFiltered = nameFilter === "all" ? sessions : sessions.filter((session) => matchesNameFilter(session, nameFilter));
  const trimmed = query.trim();
  if (!trimmed)
    return nameFiltered;
  const parsed = parseSearchQuery(query);
  if (parsed.error)
    return [];
  if (sortMode === "recent") {
    const filtered = [];
    for (const s of nameFiltered) {
      const res = matchSession(s, parsed);
      if (res.matches)
        filtered.push(s);
    }
    return filtered;
  }
  const scored = [];
  for (const s of nameFiltered) {
    const res = matchSession(s, parsed);
    if (!res.matches)
      continue;
    scored.push({ session: s, score: res.score });
  }
  scored.sort((a, b) => {
    if (a.score !== b.score)
      return a.score - b.score;
    return b.session.modified.getTime() - a.session.modified.getTime();
  });
  return scored.map((r) => r.session);
}

// ../pi/agents/prompt-author.ts
var PROMPT_AUTHOR_TYPE = "agentic-prompt-author";

// ../pi/session-summary.ts
var USAGE = "usage: session-summary list [cwd] | search <query> [cwd] | parent <cwd> <id> | show <cwd> <id>";
var EDIT_TOOLS = /* @__PURE__ */ new Set(["edit", "write"]);
var PLAN_DIR = "/.agents/plans/";
var PROMPT_LINES = 10;
async function scanLines(path, done) {
  const stream = createReadStream2(path, { encoding: "utf8" });
  try {
    for await (const text of createInterface2({ input: stream, crlfDelay: Infinity })) {
      let line;
      try {
        line = JSON.parse(text);
      } catch {
        continue;
      }
      if (done(line)) return;
    }
  } finally {
    stream.destroy();
  }
}
async function readHeader(path) {
  let header;
  try {
    await scanLines(path, (line) => {
      if (line.type === "session") header = line;
      return true;
    });
  } catch {
    return void 0;
  }
  return header;
}
async function isAgentTask(path) {
  const authorIds = /* @__PURE__ */ new Set();
  let result = false;
  await scanLines(path, (line) => {
    if (line.type === "custom" && line.customType === PROMPT_AUTHOR_TYPE && line.id) authorIds.add(line.id);
    if (line.type !== "message" || line.message?.role !== "user") return false;
    result = typeof line.parentId === "string" && authorIds.has(line.parentId);
    return true;
  });
  return result;
}
async function listRow(info) {
  return {
    id: info.id,
    path: info.path,
    cwd: info.cwd,
    name: info.name,
    firstMessage: collapseSkill(info.firstMessage),
    modified: Math.floor(info.modified.getTime() / 1e3),
    parentId: info.parentSessionPath === void 0 ? void 0 : (await readHeader(info.parentSessionPath))?.id,
    agentTask: await isAgentTask(info.path)
  };
}
function collapseSkill(text) {
  const match = text.match(/^<skill name="([^"]+)" location="([^"]+)">\n([\s\S]*?)\n<\/skill>(?:\n\n([\s\S]+))?$/);
  if (!match) return text;
  const userText = match[4]?.trim();
  return userText ? `[skill: ${match[1]}] ${userText}` : `[skill: ${match[1]}]`;
}
function messageText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.flatMap((block) => block.type === "text" && block.text ? [block.text] : []).join("\n\n");
}
function matchedLine(texts, parsed) {
  const tokens = parsed.tokens.map((t) => ({
    kind: t.kind,
    value: t.kind === "phrase" ? t.value.toLowerCase().replace(/\s+/g, " ").trim() : t.value.toLowerCase()
  }));
  const holds = (line) => {
    if (parsed.mode === "regex") return parsed.regex?.test(line) ?? false;
    const lower = line.toLowerCase();
    const normalized = lower.replace(/\s+/g, " ");
    return tokens.some((t) => (t.kind === "phrase" ? normalized : lower).includes(t.value));
  };
  for (const text of texts) for (const line of text.split("\n")) if (holds(line)) return line.trim();
  return void 0;
}
function messageTexts(path) {
  return loadEntriesFromFile(path).flatMap(
    (entry) => entry.type === "message" && (entry.message.role === "user" || entry.message.role === "assistant") ? [collapseSkill(messageText(entry.message.content))] : []
  );
}
function summary(branch, model, cwd) {
  const prompts = [];
  let replies = [];
  const calls = /* @__PURE__ */ new Map();
  const failed = /* @__PURE__ */ new Set();
  for (const entry of branch) {
    if (entry.type !== "message") continue;
    const message = entry.message;
    if (message.role === "user") {
      prompts.push(collapseSkill(messageText(message.content)));
      replies = [];
    } else if (message.role === "assistant") {
      const text = messageText(message.content);
      if (text) replies.push(text);
      for (const block of message.content)
        if (block.type === "toolCall") calls.set(block.id, { name: block.name, args: block.arguments });
    } else if (message.role === "toolResult" && message.isError) failed.add(message.toolCallId);
  }
  const plans = /* @__PURE__ */ new Set();
  const files = /* @__PURE__ */ new Set();
  for (const [id, { name, args }] of calls) {
    if (failed.has(id)) continue;
    if (name === "plan_edit") {
      for (const op of Array.isArray(args.ops) ? args.ops : [args]) if (typeof op?.id === "string") plans.add(op.id);
    }
    if (!EDIT_TOOLS.has(name) || typeof args.path !== "string") continue;
    if (args.path.includes(PLAN_DIR)) plans.add(basename3(args.path, ".yaml"));
    else {
      const rel = relative2(cwd, args.path);
      files.add(rel.startsWith("..") || rel === "" ? args.path : rel);
    }
  }
  const lines = [];
  if (model) lines.push(`Model: ${model.provider}/${model.modelId}`);
  lines.push(`Prompts: ${prompts.length}`, `Tool calls: ${calls.size}`);
  const section = (title, body) => lines.push("", `## ${title}`, "", body);
  const head = (text) => {
    const rows = text.trim().split("\n");
    if (rows.length <= PROMPT_LINES) return text;
    return [...rows.slice(0, PROMPT_LINES), `\u2026 ${rows.length - PROMPT_LINES} more lines`].join("\n");
  };
  if (plans.size > 0) section("Plans edited", [...plans].map((p) => `- ${p}`).join("\n"));
  if (files.size > 0) section("Files edited", [...files].map((f) => `- ${f}`).join("\n"));
  if (prompts.length > 0) section("First prompt", head(prompts[0]));
  if (prompts.length > 1) section("Last prompt", prompts.at(-1));
  if (replies.length > 0) section("Last reply", replies.join("\n\n"));
  return `${lines.join("\n")}
`;
}
function loadSession(path) {
  const entries = loadEntriesFromFile(path);
  const header = entries.find((e) => e.type === "session");
  return SessionManager.inMemory(header?.cwd || void 0, void 0, entries);
}
async function main(args) {
  const envDir = process.env[ENV_SESSION_DIR];
  const sessionDir = envDir ? expandTildePath(envDir) : void 0;
  const [command, ...rest] = args;
  const sessions = (dir) => dir === void 0 ? SessionManager.listAll(sessionDir) : SessionManager.list(dir, sessionDir);
  if (command === "list" && rest.length <= 1) {
    const [cwd2] = rest;
    const rows = [];
    for (const info of await sessions(cwd2)) rows.push(`${JSON.stringify(await listRow(info))}
`);
    return rows.join("");
  }
  const [query, searchCwd] = rest;
  if (command === "search" && query !== void 0 && rest.length <= 2) {
    const parsed = parseSearchQuery(query);
    const rows = [];
    for (const info of filterAndSortSessions(await sessions(searchCwd), query, "relevance")) {
      const line = matchedLine(messageTexts(info.path), parsed);
      rows.push(`${JSON.stringify({ ...await listRow(info), line })}
`);
    }
    return rows.join("");
  }
  const [cwd, id] = rest;
  if ((command === "parent" || command === "show") && cwd !== void 0 && id !== void 0 && rest.length === 2) {
    const path = SessionManager.findById(cwd, id, sessionDir);
    if (command === "parent") {
      const parent = path === void 0 ? void 0 : (await readHeader(path))?.parentSession;
      const parentId = parent === void 0 ? void 0 : (await readHeader(parent))?.id;
      return parentId === void 0 ? "" : `${parentId}
`;
    }
    if (path === void 0) throw new Error(`no session ${id} for ${cwd}`);
    const session = loadSession(path);
    return summary(session.getBranch(), session.buildSessionContext().model, session.getCwd());
  }
  process.stderr.write(`${USAGE}
`);
  process.exit(2);
}
try {
  process.stdout.write(await main(process.argv.slice(2)));
} catch (err) {
  process.stderr.write(`session-summary: ${err.message}
`);
  process.exit(1);
}
