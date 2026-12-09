// Code repositories on GitHub, GitLab and Codeberg, read through the host's
// REST API: a root or directory URL gives one markdown document with the
// repository's metadata, licence, file tree, README and CITATION.cff; a file
// URL gives the file.
import { decodeText } from "../documents/files.ts";
import { numericHeader } from "../../lib/headers.ts";
import { landmark, linesOutsideCode } from "../../lib/markdown-lines.ts";
import { fetchBytes, fetchJson, request } from "./http.ts";

/** The repository of a repository URL. */
interface RepositoryLocation {
  host: "github" | "gitlab" | "codeberg";
  /** The namespace and name, `owner/name` (GitLab: `group/subgroup/name`). */
  path: string;
  /** The URL without query, fragment and trailing `/`. */
  url: string;
}

/**
 * What in a repository a URL names: the root, at the default branch or a
 * ref; or a path at a ref, which is a directory, a file, or either (`path`:
 * Codeberg's `src` URLs do not say which).
 */
type RepositoryTarget =
  | { kind: "root"; ref?: string }
  | {
      kind: "directory" | "file" | "path";
      ref: string;
      /** The path in the repository, without leading or trailing `/`. */
      subpath: string;
    };

/** A repository URL, by what it names. */
export type RepositoryUrl = RepositoryLocation & RepositoryTarget;

/** A release of a repository. */
export interface Release {
  tag: string;
  /** Undefined when the host gives none or it is the tag. */
  name?: string;
  /** The ISO date and time of publication. */
  date?: string;
  url?: string;
}

/**
 * The licence of a repository as its host states it: an SPDX ID; a licence
 * that GitHub found but cannot identify (SPDX NOASSERTION); a GitLab licence
 * key; the licence files at the root of a ref, by name (hosts that identify
 * no licence); or none found.
 */
export type Licence =
  | { kind: "spdx"; id: string }
  | { kind: "unidentified"; name?: string }
  | { kind: "key"; key: string; name?: string }
  | { kind: "files"; names: string[]; ref: string }
  | { kind: "none" };

/** What a host states about a repository. */
export interface RepositoryMetadata {
  /** The namespace and name, as the host spells them. */
  path: string;
  /** The web page of the repository. */
  url: string;
  description?: string;
  defaultBranch: string;
  licence: Licence;
  homepage?: string;
  stars?: number;
  /** The ISO date and time of the last push or activity. */
  updated?: string;
  topics: string[];
  /** Undefined when the host does not say. */
  archived?: boolean;
  fork?: boolean;
}

/**
 * The entries of a directory, recursive: paths relative to it, directories
 * with a trailing `/`, submodules with ` (submodule)`.
 */
export interface Tree {
  /** The entries the host returned. */
  paths: string[];
  /** The number of entries, as the host counts them. Undefined when the host gives no count. */
  total?: number;
  /** Whether the host returned fewer entries than there are. The one measure of whether `paths` is complete. */
  truncated: boolean;
}

/** A raw file. */
interface Raw {
  body: Uint8Array;
  /** The Content-Type header, empty when unknown. */
  contentType: string;
}

/** The reads of one repository on its host. Each returns undefined on HTTP 404 and throws `HttpError` on another error status. */
interface Adapter {
  /** The host name, for example `GitHub`. */
  name: string;
  /** The error message when the repository is not found. */
  missing: string;
  /** The repository's metadata. Codeberg also lists the root of the default branch, for the licence files. */
  metadata(): Promise<RepositoryMetadata | undefined>;
  /** The latest release; undefined when there is none. */
  latestRelease(): Promise<Release | undefined>;
  /** The entries of a directory (undefined for the root) at a ref. */
  tree(ref: string, directory: string | undefined): Promise<Tree | undefined>;
  /** The raw file at a path at a ref. */
  file(ref: string, path: string): Promise<Raw | undefined>;
  /** Whether a path at a ref is a directory or a file. Only for hosts with `path` URLs. */
  pathKind?(ref: string, path: string): Promise<"directory" | "file" | undefined>;
}

/** The most entries of a tree that the markdown lists, and that GitLab and Codeberg are asked for. */
const TREE_CAP = 300;
/** The entries per page of a GitLab tree request. */
const GITLAB_PAGE = 100;

/** First path segments of github.com that are not users or organisations. */
const GITHUB_RESERVED = new Set(
  "about account apps blog codespaces collections contact customer-stories dashboard enterprise events explore features issues join login logout marketplace new notifications organizations orgs pricing pulls readme search security settings signup site sponsors stars topics trending users watching".split(
    " ",
  ),
);
/** First path segments of gitlab.com that are not groups or users. */
const GITLAB_RESERVED = new Set(["-", "admin", "dashboard", "explore", "groups", "help", "projects", "search", "users"]);
/** First path segments of codeberg.org that are not users or organisations. */
const CODEBERG_RESERVED = new Set(["-", "admin", "api", "assets", "explore", "notifications", "org", "repo", "user"]);

/** Returns a URL path segment decoded; as it is when it holds a malformed escape. */
function decoded(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** Returns path segments joined by `/`, undefined when there are none. */
const joined = (segments: string[]) => (segments.length ? segments.join("/") : undefined);

/** Returns a repository path with a trailing `.git` removed. */
const withoutGit = (path: string) => path.replace(/\.git$/, "");

/** Returns the root, directory or file that `rest` names after `tree`, `blob` or nothing, else undefined. */
function treeOrBlob(rest: string[]): RepositoryTarget | undefined {
  const [form, ref, ...path] = rest;
  if (form === undefined) return { kind: "root" };
  const subpath = joined(path);
  if (form === "tree" && ref) return subpath ? { kind: "directory", ref, subpath } : { kind: "root", ref };
  if (form === "blob" && ref && subpath) return { kind: "file", ref, subpath };
  return undefined;
}

/**
 * Returns the repository that a URL names: a root, `tree` (directory) or
 * `blob` (file) URL of github.com, gitlab.com (nested groups; a path
 * without `/-/` is a project) or codeberg.org (`src/branch|tag|commit`), or
 * a raw.githubusercontent.com file. A `.git` suffix, the query, the fragment
 * and a trailing `/` are ignored. A ref holding `/` is cut at its first
 * segment: the rest goes to the path.
 *
 * @param url A URL.
 *
 * @returns What the URL names. Undefined for every other URL, including GitHub
 *          pages that are not repositories, gists, github.io, archive and
 *          release downloads, commits and pull requests.
 */
export function parseRepositoryUrl(url: string): RepositoryUrl | undefined {
  if (!URL.canParse(url)) return undefined;
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return undefined;
  const segments = parsed.pathname.split("/").filter(Boolean).map(decoded);
  const href = `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
  const host = parsed.hostname.replace(/^www\./, "");
  const [owner, name, ...rest] = segments;
  if (!owner || !name) return undefined;
  switch (host) {
    case "github.com": {
      if (GITHUB_RESERVED.has(owner.toLowerCase())) return undefined;
      const form = treeOrBlob(rest);
      return form && { host: "github", path: `${owner}/${withoutGit(name)}`, ...form, url: href };
    }
    case "raw.githubusercontent.com": {
      const named = rest[0] === "refs" && (rest[1] === "heads" || rest[1] === "tags") ? rest.slice(2) : rest;
      const [ref, ...path] = named;
      const subpath = joined(path);
      return ref && subpath ? { host: "github", path: `${owner}/${name}`, ref, subpath, kind: "file", url: href } : undefined;
    }
    case "gitlab.com": {
      if (GITLAB_RESERVED.has(owner.toLowerCase())) return undefined;
      const dash = segments.indexOf("-");
      const project = dash < 0 ? segments : segments.slice(0, dash);
      if (project.length < 2) return undefined;
      const form = treeOrBlob(dash < 0 ? [] : segments.slice(dash + 1));
      return form && { host: "gitlab", path: withoutGit(project.join("/")), ...form, url: href };
    }
    case "codeberg.org": {
      if (CODEBERG_RESERVED.has(owner.toLowerCase())) return undefined;
      const [src, refKind, ref, ...path] = rest;
      const repository = { host: "codeberg" as const, path: `${owner}/${withoutGit(name)}`, url: href };
      if (src === undefined) return { ...repository, kind: "root" };
      if (src !== "src" || !["branch", "tag", "commit"].includes(refKind) || !ref) return undefined;
      const subpath = joined(path);
      return subpath ? { ...repository, kind: "path", ref, subpath } : { ...repository, kind: "root", ref };
    }
    default:
      return undefined;
  }
}

/** The web host of each repository host. */
const HOST_DOMAINS = { github: "github.com", gitlab: "gitlab.com", codeberg: "codeberg.org" } as const;

/** Returns the web page of a repository. */
const rootUrl = ({ host, path }: RepositoryLocation) => `https://${HOST_DOMAINS[host]}/${path}`;

/**
 * A URL with a scheme, or a repository host name without one that no word
 * character, `.`, `/` or `-` comes before. It ends at whitespace, `)`, `]`,
 * `>`, `<`, `*`, `}`, or a straight or curly quote.
 */
const URL_PATTERN = /(?:https?:\/\/|(?<![\w./-])(?=(?:www\.)?(?:github\.com|gitlab\.com|codeberg\.org)\/))[^\s)\]><*}"'‘’“”]+/gi;

/** A markdown link: its text and its URL. */
const LINK_PATTERN = /\[([^\]]*)\]\(([^)\s]+)\)/g;

/** Returns the URLs that a text holds, as `URL_PATTERN` matches them, without trailing `.,;:`. */
const urlsIn = (text: string) => [...text.matchAll(URL_PATTERN)].map(([url]) => url.replace(/[.,;:]+$/, ""));

/**
 * Returns the URLs of a line of markdown, grouped by mention: a markdown
 * link is one mention, of the URLs in its text and its URL; every other URL
 * is a mention on its own. In order of appearance.
 */
function mentionsIn(line: string): string[][] {
  const mentions: string[][] = [];
  let end = 0;
  for (const link of line.matchAll(LINK_PATTERN)) {
    mentions.push(...urlsIn(line.slice(end, link.index)).map((url) => [url]), [...urlsIn(link[1]), link[2]]);
    end = link.index + link[0].length;
  }
  mentions.push(...urlsIn(line.slice(end)).map((url) => [url]));
  return mentions;
}

/** A code repository that a text mentions. */
export interface RepositoryMention {
  /** The root URL on the host's web domain, with the repository path spelled as at its first mention. */
  url: string;
  /** The paths in the repository that the mentions name, in order of first mention. */
  paths: string[];
  /** The heading above the first mention, else `page N` of the PDF page marker above it. Undefined when there is neither. */
  where?: string;
  /** The number of mentions. */
  mentions: number;
}

/**
 * Returns the code repositories that markdown mentions by URL, in order of
 * first mention. Backslash escapes are removed first. A URL without scheme
 * gets `https://`; trailing `.,;:` is not part of a URL. URLs that differ
 * only in scheme, `www.`, `.git`, a path in the repository, or case name
 * one repository. A markdown link mentions each repository in its text and
 * URL once. Fenced code is skipped. A URL that a line break cuts is matched
 * up to the break.
 *
 * @param markdown The markdown. PDF text marks each page with a line
 *                 `<!-- page N -->`.
 */
export function repositoryMentions(markdown: string): RepositoryMention[] {
  const found = new Map<string, RepositoryMention>();
  let where: string | undefined;
  for (const { text } of linesOutsideCode(markdown.split("\n"))) {
    const place = landmark(text);
    if (place) {
      where = place;
      continue;
    }
    for (const urls of mentionsIn(text.replace(/\\([!-/:-@[-`{-~])/g, "$1"))) {
      const repositories = urls.map((url) => parseRepositoryUrl(/^https?:/i.test(url) ? url : `https://${url}`)).filter((repository) => repository !== undefined);
      const counted = new Set<string>();
      for (const repository of repositories) {
        const key = `${repository.host}:${repository.path.toLowerCase()}`;
        const mention = found.get(key) ?? { url: rootUrl(repository), paths: [], ...(where ? { where } : {}), mentions: 0 };
        found.set(key, mention);
        if (!counted.has(key)) mention.mentions += 1;
        counted.add(key);
        if (repository.kind !== "root" && !mention.paths.includes(repository.subpath)) mention.paths.push(repository.subpath);
      }
    }
  }
  return [...found.values()];
}

/** Returns a path with each segment URL-encoded. */
const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

/** Returns the entries of a host's tree as `Tree` paths, relative to `directory`, in the host's order. */
function treePaths(entries: { path: string; type: string }[], directory: string | undefined): string[] {
  const prefix = directory ? `${directory}/` : "";
  return entries.map(({ path, type }) => {
    const relative = path.startsWith(prefix) ? path.slice(prefix.length) : path;
    return type === "tree" ? `${relative}/` : type === "commit" ? `${relative} (submodule)` : relative;
  });
}

/** Returns the root file names that are licence files. */
const licenceFiles = (names: string[]) => names.filter((name) => /^(licen[cs]e|copying|unlicense)([.-]|$)/i.test(name));

/** Returns `value` when it is a non-empty string, else undefined. */
const nonEmpty = (value: unknown) => (typeof value === "string" && value ? value : undefined);

/** The reads of a GitHub repository. The token is sent to api.github.com only. */
function github(repository: RepositoryUrl, token: string | undefined, signal?: AbortSignal): Adapter {
  const api = `https://api.github.com/repos/${encodePath(repository.path)}`;
  const auth: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};
  const headers = { "x-github-api-version": "2022-11-28", ...auth };
  const json = (url: string) => fetchJson(url, { signal, headers });
  const sent = token ? "the token of `gh auth token` was sent and has no access to it" : "no token was sent (`gh auth token` gives none)";
  return {
    name: "GitHub",
    missing: `GitHub has no repository ${repository.path}, or it is private: ${sent}.`,
    async metadata() {
      type Json = Record<string, unknown> & { license?: { spdx_id?: string | null; name?: string } | null; topics?: string[] };
      const repo = (await json(api)) as Json | undefined;
      if (!repo) return undefined;
      const { license } = repo;
      const spdx = license?.spdx_id;
      const licence: Licence = !license ? { kind: "none" } : !spdx || spdx === "NOASSERTION" ? { kind: "unidentified", name: nonEmpty(license.name) } : { kind: "spdx", id: spdx };
      return {
        path: nonEmpty(repo.full_name) ?? repository.path,
        url: nonEmpty(repo.html_url) ?? rootUrl(repository),
        description: nonEmpty(repo.description),
        defaultBranch: String(repo.default_branch),
        licence,
        homepage: nonEmpty(repo.homepage),
        stars: repo.stargazers_count as number | undefined,
        updated: nonEmpty(repo.pushed_at),
        topics: repo.topics ?? [],
        archived: repo.archived as boolean | undefined,
        fork: repo.fork as boolean | undefined,
      };
    },
    async latestRelease() {
      const release = (await json(`${api}/releases/latest`)) as Record<string, string | null> | undefined;
      return release && { tag: String(release.tag_name), name: nonEmpty(release.name), date: nonEmpty(release.published_at), url: nonEmpty(release.html_url) };
    },
    async tree(ref, directory) {
      const object = directory ? `${encodeURIComponent(ref)}:${encodePath(directory)}` : encodeURIComponent(ref);
      const tree = (await json(`${api}/git/trees/${object}?recursive=1`)) as { truncated: boolean; tree: { path: string; type: string }[] } | undefined;
      if (!tree) return undefined;
      return { paths: treePaths(tree.tree, ""), ...(tree.truncated ? {} : { total: tree.tree.length }), truncated: tree.truncated };
    },
    file: (ref, path) => fetchBytes(`${api}/contents/${encodePath(path)}?ref=${encodeURIComponent(ref)}`, { signal, headers: { ...headers, accept: "application/vnd.github.raw" } }),
  };
}

/** The reads of a gitlab.com project, without a token. */
function gitlab(repository: RepositoryUrl, signal?: AbortSignal): Adapter {
  const api = `https://gitlab.com/api/v4/projects/${encodeURIComponent(repository.path)}`;
  return {
    name: "GitLab",
    missing: `GitLab has no public project ${repository.path} (no token is sent to GitLab).`,
    async metadata() {
      type Json = Record<string, unknown> & { license?: { key: string; name?: string } | null; topics?: string[] };
      const project = (await fetchJson(`${api}?license=true`, { signal })) as Json | undefined;
      if (!project) return undefined;
      const { license } = project;
      return {
        path: nonEmpty(project.path_with_namespace) ?? repository.path,
        url: nonEmpty(project.web_url) ?? rootUrl(repository),
        description: nonEmpty(project.description),
        defaultBranch: String(project.default_branch),
        licence: license ? { kind: "key", key: license.key, name: nonEmpty(license.name) } : { kind: "none" },
        stars: project.star_count as number | undefined,
        updated: nonEmpty(project.last_activity_at),
        topics: project.topics ?? [],
        ...(typeof project.archived === "boolean" ? { archived: project.archived } : {}),
      };
    },
    async latestRelease() {
      const [release] = ((await fetchJson(`${api}/releases?per_page=1`, { signal })) ?? []) as Record<string, string | null>[];
      return release && { tag: String(release.tag_name), name: nonEmpty(release.name), date: nonEmpty(release.released_at), url: `https://gitlab.com/${repository.path}/-/releases/${encodeURIComponent(String(release.tag_name))}` };
    },
    async tree(ref, directory) {
      const entries: { path: string; type: string }[] = [];
      let total: number | undefined;
      let next = "1";
      while (next && entries.length < TREE_CAP) {
        const query = new URLSearchParams({ ref, recursive: "true", per_page: String(GITLAB_PAGE), page: next, ...(directory ? { path: directory } : {}) });
        const response = await request(`${api}/repository/tree?${query}`, { signal, headers: { accept: "application/json" } });
        if (!response) return undefined;
        entries.push(...((await response.json()) as { path: string; type: string }[]));
        const count = response.headers.get("x-total");
        total = numericHeader(count ?? undefined);
        next = response.headers.get("x-next-page") ?? "";
      }
      return { paths: treePaths(entries, directory), ...(total === undefined ? {} : { total }), truncated: next !== "" };
    },
    file: (ref, path) => fetchBytes(`${api}/repository/files/${encodeURIComponent(path)}/raw?ref=${encodeURIComponent(ref)}`, { signal }),
  };
}

/** The reads of a codeberg.org repository (Forgejo), without a token. */
function codeberg(repository: RepositoryUrl, signal?: AbortSignal): Adapter {
  const api = `https://codeberg.org/api/v1/repos/${encodePath(repository.path)}`;
  const listing = async (ref: string, directory: string | undefined) =>
    (await fetchJson(`${api}/contents${directory ? `/${encodePath(directory)}` : ""}?ref=${encodeURIComponent(ref)}`, { signal })) as
      | { name: string; type: string }[]
      | { type: string }
      | undefined;
  return {
    name: "Codeberg",
    missing: `Codeberg has no public repository ${repository.path} (no token is sent to Codeberg).`,
    async metadata() {
      type Json = Record<string, unknown> & { topics?: string[] };
      const repo = (await fetchJson(api, { signal })) as Json | undefined;
      if (!repo) return undefined;
      const defaultBranch = String(repo.default_branch);
      const root = await listing(defaultBranch, undefined);
      const names = licenceFiles(Array.isArray(root) ? root.filter((entry) => entry.type === "file").map((entry) => entry.name) : []);
      return {
        path: nonEmpty(repo.full_name) ?? repository.path,
        url: nonEmpty(repo.html_url) ?? rootUrl(repository),
        description: nonEmpty(repo.description),
        defaultBranch,
        licence: { kind: "files", names, ref: defaultBranch },
        homepage: nonEmpty(repo.website),
        stars: repo.stars_count as number | undefined,
        updated: nonEmpty(repo.updated_at),
        topics: repo.topics ?? [],
        archived: repo.archived as boolean | undefined,
        fork: repo.fork as boolean | undefined,
      };
    },
    async latestRelease() {
      const release = (await fetchJson(`${api}/releases/latest`, { signal })) as Record<string, string | null> | undefined;
      return release && { tag: String(release.tag_name), name: nonEmpty(release.name), date: nonEmpty(release.published_at), url: nonEmpty(release.html_url) };
    },
    async tree(ref, directory) {
      const object = encodeURIComponent(directory ? `${ref}:${directory}` : ref);
      const tree = (await fetchJson(`${api}/git/trees/${object}?recursive=true&per_page=${TREE_CAP}`, { signal })) as
        | { total_count: number; truncated: boolean; tree: { path: string; type: string }[] }
        | undefined;
      return tree && { paths: treePaths(tree.tree, ""), total: tree.total_count, truncated: tree.truncated };
    },
    file: (ref, path) => fetchBytes(`${api}/raw/${encodePath(path)}?ref=${encodeURIComponent(ref)}`, { signal }),
    async pathKind(ref, path) {
      const entry = await listing(ref, path);
      return entry === undefined ? undefined : Array.isArray(entry) ? "directory" : "file";
    },
  };
}

/** Returns the adapter of a repository's host. */
function adapterOf(repository: RepositoryUrl, options: { githubToken?: string; signal?: AbortSignal }): Adapter {
  switch (repository.host) {
    case "github":
      return github(repository, options.githubToken, options.signal);
    case "gitlab":
      return gitlab(repository, options.signal);
    case "codeberg":
      return codeberg(repository, options.signal);
  }
}

/** Returns the date of an ISO date and time. */
const day = (iso: string) => iso.slice(0, 10);

/**
 * Returns a licence in words, with the host that stated it.
 *
 * @param licence The licence.
 * @param host The host name, for example `GitHub`.
 */
export function licenceText(licence: Licence, host: string): string {
  switch (licence.kind) {
    case "spdx":
      return `${licence.id} (SPDX ID, identified by ${host})`;
    case "unidentified":
      return `a licence file that ${host} cannot identify (SPDX NOASSERTION${licence.name ? `, "${licence.name}"` : ""})`;
    case "key":
      return `${licence.name ?? licence.key} (${host} licence key \`${licence.key}\`)`;
    case "files":
      return `not identified by ${host}; ${licence.names.length ? `licence file at the root: ${licence.names.join(", ")}` : "no licence file at the root"} of ${licence.ref}`;
    case "none":
      return `none that ${host} found`;
  }
}

/**
 * Returns a release in words: its tag, its name when it differs from the
 * tag, its date and its URL, those that are known.
 *
 * @param release The release.
 */
function releaseText(release: Release): string {
  return [release.tag, release.name && release.name !== release.tag ? `"${release.name}"` : "", release.date && day(release.date), release.url].filter(Boolean).join(", ");
}

/**
 * Returns the head of the markdown of a repository root or directory: a
 * heading with the repository path and the directory, the description, and a
 * list of the host, branch, ref, licence, latest release and the other
 * metadata that the host gives.
 *
 * @param metadata The repository's metadata.
 * @param host The host name, for example `GitHub`.
 * @param ref The ref that was read.
 * @param directory The directory that was read. Undefined for the root.
 * @param release The latest release. Undefined when there is none or it was not read.
 */
export function headerMarkdown(metadata: RepositoryMetadata, host: string, ref: string, directory: string | undefined, release: Release | undefined): string {
  const list = [
    `Host: ${host}, ${metadata.url}`,
    `Default branch: ${metadata.defaultBranch}`,
    ref !== metadata.defaultBranch && `Ref read: ${ref}`,
    directory && `Directory: ${directory}`,
    `Licence: ${licenceText(metadata.licence, host)}`,
    release && `Latest release: ${releaseText(release)}`,
    metadata.homepage && `Homepage: ${metadata.homepage}`,
    metadata.stars !== undefined && `Stars: ${metadata.stars}`,
    metadata.updated && `Last activity: ${day(metadata.updated)}`,
    metadata.topics.length && `Topics: ${metadata.topics.join(", ")}`,
    metadata.archived && "Archived",
    metadata.fork && "Fork",
  ].filter(Boolean);
  return [`# ${metadata.path}${directory ? `: ${directory}` : ""}`, metadata.description, list.map((item) => `- ${item}`).join("\n")].filter(Boolean).join("\n\n");
}

/**
 * Returns the markdown section of a tree: at most TREE_CAP entries, then the
 * count of the rest, or that the host's list is truncated.
 *
 * @param tree The entries of a directory.
 * @param host The host name, for example `GitHub`.
 */
export function treeMarkdown(tree: Tree, host: string): string {
  const shown = tree.paths.slice(0, TREE_CAP);
  const rest = (tree.total ?? tree.paths.length) - shown.length;
  const truncated = `${rest > 0 ? `At least ${rest} more entries` : "More entries"}: ${host}'s list is truncated.`;
  const more = tree.total === undefined && tree.truncated ? truncated : rest > 0 ? `${rest} more entries.` : "";
  const count = tree.total === undefined ? "" : ` (${tree.total})`;
  return `## Files${count}\n\n${["Directories end with `/`.", "```", ...shown, "```", more].filter(Boolean).join("\n")}`;
}

/**
 * Returns the markdown section of a README.
 *
 * @param name The file name.
 * @param text The text, without leading or trailing blank lines.
 */
const readmeMarkdown = (name: string, text: string) => `## ${name}\n\n${text}`;

/**
 * Returns the markdown section of a CITATION.cff file.
 *
 * @param text The text, without leading or trailing blank lines.
 */
const citationMarkdown = (text: string) => `## CITATION.cff\n\n\`\`\`yaml\n${text}\n\`\`\``;

/** A read of a repository through its host's API: a file, and how it was read. */
export interface RepositoryRead {
  /** The repository path, with the directory or file. */
  title: string;
  /** The URL of the repository, directory or file, without query and fragment. */
  url: string;
  /** The API that was read, for example `GitHub API`. */
  step: string;
  /** Remarks for the reader: failed sub-reads, Git LFS pointers. */
  notes: string[];
  /**
   * The markdown of a root or directory, named after the repository path and
   * the directory with `/` replaced by `-`, or the raw file of a file URL.
   */
  file: Raw & { name: string };
}

/** A ref, directory or file that the host does not have. */
export class NotFoundError extends Error {}

/** A repository that the host does not have, or does not show to this request. The URL can also be a page of the host that is not a repository. */
export class NoRepositoryError extends Error {}

/** Returns whether a file is a Git LFS pointer file. */
const isLfsPointer = (body: Uint8Array) => new TextDecoder().decode(body.subarray(0, 50)).startsWith("version https://git-lfs.github.com/spec/");

/** Returns README file names in the order to read them: markdown first. */
const readmes = (names: string[]) => names.filter((name) => /^readme(\.[a-z]+)?$/i.test(name)).sort((a, b) => Number(!/\.md$/i.test(a)) - Number(!/\.md$/i.test(b)));

/**
 * Returns the metadata of a host's repository.
 *
 * @throws {NoRepositoryError} The host has no such repository.
 */
async function readMetadata(host: Adapter): Promise<RepositoryMetadata> {
  const metadata = await host.metadata();
  if (!metadata) throw new NoRepositoryError(host.missing);
  return metadata;
}

/**
 * Returns the error for a ref, directory or file that a host does not have.
 *
 * @param host The host name, for example `GitHub`.
 * @param what What is missing, for example `file a/b.py`.
 * @param repository The repository path, as the host spells it.
 * @param ref The ref that was read.
 * @param subpath The path of the URL. When given, the message says how the URL was split into ref and path.
 */
function notFound(host: string, what: string, repository: string, ref: string, subpath: string | undefined): NotFoundError {
  const split = subpath ? ` A ref can hold \`/\`: the URL was read as ref \`${ref}\` and path \`${subpath}\`.` : "";
  return new NotFoundError(`${host}: no ${what} at ref ${ref} of ${repository}.${split}`);
}

/**
 * Reads a repository root or directory into markdown: the header, the tree,
 * the first README file of the directory and the CITATION.cff at the root.
 * When the tree is incomplete, `README.md` and `CITATION.cff` are requested
 * by name. A failed release, tree, README or CITATION.cff read becomes a
 * note. A missing or empty one is left out.
 *
 * @param host The adapter of the repository's host.
 * @param metadata The repository's metadata.
 * @param ref The ref of the URL. Undefined for the default branch.
 * @param directory The directory. Undefined for the root.
 * @param signal Aborts the reads.
 *
 * @returns The markdown, and the notes.
 *
 * @throws {NotFoundError} The host has no such directory, or no tree at the URL's ref.
 * @throws The abort reason of `signal`, when it aborts.
 */
async function readDirectory(host: Adapter, metadata: RepositoryMetadata, ref: string | undefined, directory: string | undefined, signal?: AbortSignal): Promise<{ markdown: string; notes: string[] }> {
  const at = ref ?? metadata.defaultBranch;
  const notes: string[] = [];
  /** Returns a sub-read's value. On failure, adds a note and gives undefined. */
  const optional = async <T>(what: string, read: () => Promise<T>) => {
    try {
      return { value: await read(), failed: false };
    } catch (error) {
      signal?.throwIfAborted();
      notes.push(`${what} failed: ${(error as Error).message}`);
      return { value: undefined, failed: true };
    }
  };
  const [release, tree] = await Promise.all([optional("Reading the latest release", host.latestRelease), optional("Reading the file tree", () => host.tree(at, directory))]);
  if (!tree.value && !tree.failed && (directory || ref)) throw notFound(host.name, directory ? `directory ${directory}` : "tree", metadata.path, at, directory);
  const names = tree.value?.paths.filter((entry) => !entry.includes("/")) ?? [];
  const complete = tree.value !== undefined && !tree.value.truncated;
  const readmeName = readmes(names)[0] ?? (complete ? undefined : "README.md");
  const citationListed = !directory && complete;
  /** Returns the text of a file without leading and trailing blank lines; undefined when it is missing, empty or failed. */
  const readText = async (what: string, file: string | undefined) => {
    if (file === undefined) return undefined;
    const read = await optional(`Reading ${what}`, () => host.file(at, file));
    return (read.value && decodeText(read.value).trim()) || undefined;
  };
  const [readme, citation] = await Promise.all([
    readText("the README", readmeName && (directory ? `${directory}/${readmeName}` : readmeName)),
    readText("CITATION.cff", !citationListed || names.includes("CITATION.cff") ? "CITATION.cff" : undefined),
  ]);
  const sections = [
    headerMarkdown(metadata, host.name, at, directory, release.value),
    tree.value && treeMarkdown(tree.value, host.name),
    readmeName && readme && readmeMarkdown(readmeName, readme),
    citation && citationMarkdown(citation),
  ];
  return { markdown: sections.filter(Boolean).join("\n\n"), notes };
}

/**
 * Reads a repository through its host's API. A root or directory gives the
 * markdown of its metadata, tree, README and CITATION.cff. A file gives its raw bytes, with a note when it
 * is a Git LFS pointer; the repository's metadata is requested only when the
 * file is missing, to tell a missing repository from a missing file.
 *
 * @param repository What a repository URL names.
 * @param options The GitHub token (sent to api.github.com only) and the abort signal.
 *
 * @returns The file, and how it was read.
 *
 * @throws {NoRepositoryError} The host has no such repository.
 * @throws {NotFoundError} The host has no such ref, directory or file.
 * @throws {HttpError} The metadata, the path kind or the file read failed with another status.
 * @throws The abort reason of `signal`, when it aborts.
 */
export async function readRepository(repository: RepositoryUrl, options: { githubToken?: string; signal?: AbortSignal }): Promise<RepositoryRead> {
  const host = adapterOf(repository, options);
  const step = `${host.name} API`;
  if (repository.kind === "file" || repository.kind === "path") {
    const { ref, subpath } = repository;
    const kind = repository.kind === "path" ? await host.pathKind?.(ref, subpath) : "file";
    if (!kind) throw notFound(host.name, `file or directory ${subpath}`, (await readMetadata(host)).path, ref, subpath);
    if (kind === "file") {
      const file = await host.file(ref, subpath);
      if (!file) throw notFound(host.name, `file ${subpath}`, (await readMetadata(host)).path, ref, subpath);
      const notes = isLfsPointer(file.body) ? ["This is a Git LFS pointer file, with the size of the file it stands for: the API does not serve that file."] : [];
      return { title: `${repository.path}: ${subpath}`, url: repository.url, step, notes, file: { ...file, name: subpath.slice(subpath.lastIndexOf("/") + 1) } };
    }
  }
  const directory = repository.kind === "root" ? undefined : repository.subpath;
  const metadata = await readMetadata(host);
  const { markdown, notes } = await readDirectory(host, metadata, repository.ref, directory, options.signal);
  const title = `${metadata.path}${directory ? `: ${directory}` : ""}`;
  const name = `${[metadata.path, directory].filter(Boolean).join("/").replaceAll("/", "-")}.md`;
  return { title, url: repository.url, step, notes, file: { body: new TextEncoder().encode(markdown), contentType: "text/markdown", name } };
}
