// The connections of a paper: the code, data, models and database entries
// that its text mentions by URL or DOI, and that registries (DataCite,
// Crossref) relate to it, each with the evidence that ties it to the
// paper. No verdict of which are the paper's own: the evidence is listed.
import { landmark, linesOutsideCode } from "../../lib/markdown-lines.ts";
import { urlMentions } from "../../lib/markdown-urls.ts";
import { safeDecode } from "../../lib/uri.ts";
import { fetchJson } from "./http.ts";
import { doiUrl, type PaperIds, urlDoi } from "./papers.ts";
import { HOST_NAMES, parseRepositoryUrl, readCitationFile, rootUrl } from "./repositories.ts";

/** What a connection is: code, a data deposit, a model, or entries of a database. */
export type ConnectionKind = "code" | "data" | "model" | "entry";

/** What one URL or DOI names. */
export interface ConnectionLink {
  kind: ConnectionKind;
  /** The host or database, such as `GitHub` or `PDB`. */
  host: string;
  /** The grouping key: links with one key name one connection. The entries of a database share the key of the database. */
  key: string;
  /** The URL of what the link names: a repository root, a deposit, a model, a database entry. */
  url: string;
  /** The path in the repository or deposit that the link names. */
  path?: string;
  /** The identifier on the host: a Hugging Face repository `owner/name`, or a database entry ID. */
  id?: string;
}

/**
 * What ties a connection to the paper: a mention under an availability
 * heading, such as "Data availability"; a registry record that relates it to the paper, as
 * its depositor asserted; or a citation of the paper by the connection.
 */
export type Evidence =
  | { kind: "section"; heading: string }
  | {
      kind: "registry";
      source: "DataCite" | "Crossref";
      /** The DOI or URL of the record: for DataCite the deposit, for Crossref the related item. */
      record: string;
    }
  | {
      kind: "citation";
      /** What cites the paper, such as `CITATION.cff`. */
      source: string;
    };

/** A connection of a paper: one repository, deposit or model, or the entries of one database. */
export interface Connection {
  kind: ConnectionKind;
  host: string;
  /** See `ConnectionLink.key`. */
  key: string;
  /** The URL of the first link; for database entries, the URL of an entry with `<ID>` for its ID. */
  url: string;
  /** The paths in it that the links name, in order of first mention. */
  paths: string[];
  /** For database entries: the entry IDs, in order of first mention. Empty for other kinds. */
  entries: string[];
  /** The heading above the first mention, else `page N` of the PDF page marker above it. Undefined when there is neither, or no mention. */
  where?: string;
  /** The number of mentions in the text. 0 for a connection found only in a registry. */
  mentions: number;
  evidence: Evidence[];
  /** The keys of the version records that a registry folded into this connection. Undefined for none. */
  versions?: string[];
}

/** The maximum number of citation checks for one paper. */
export const CITATION_CHECKS = 8;

/** A heading of an availability statement, such as "Data availability" or "Code Availability". */
const AVAILABILITY = /availab/i;

const HUGGING_FACE = "Hugging Face";

/** The databases of entries, by the part of their key after `entry:`: their name, and the URL of an entry with `<ID>` for its ID. */
const DATABASES = {
  pdb: { name: "PDB", entry: "https://www.rcsb.org/structure/<ID>" },
  geo: { name: "GEO", entry: "https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=<ID>" },
  uniprot: { name: "UniProt", entry: "https://www.uniprot.org/uniprotkb/<ID>" },
} as const;

/** The hosts and DOI prefixes that text can name without a scheme. */
const SCHEMELESS = ["github.com", "gitlab.com", "codeberg.org", "huggingface.co", "zenodo.org", "datadryad.org", "osf.io", "figshare.com", "doi.org", "10.6084", "10.5281", "10.5061", "10.17605", "10.2210"];

/** First path segments of huggingface.co that are not users or organisations. */
const HUGGING_FACE_RESERVED = new Set(
  "api blog changelog chat collections docs enterprise join learn login models new notifications organizations papers posts pricing privacy search settings tasks terms-of-service".split(" "),
);
/** First path segments of osf.io of five characters that are not projects. */
const OSF_RESERVED = new Set(["about", "legal", "login"]);

const PDB_ID = /^[0-9][a-z0-9]{3}$/i;
const GEO_ID = /^G(SE|SM|PL|DS)\d+$/i;
/** A UniProtKB accession (https://www.uniprot.org/help/accession_numbers). */
const UNIPROT_ID = /^([OPQ][0-9][A-Z0-9]{3}[0-9]|[A-NR-Z][0-9]([A-Z][A-Z0-9]{2}[0-9]){1,2})$/i;

/** Returns the link of a database entry, its ID upper-cased. */
function entryLink(database: keyof typeof DATABASES, id: string): ConnectionLink {
  const { name, entry } = DATABASES[database];
  const upper = id.toUpperCase();
  return { kind: "entry", host: name, key: `entry:${database}`, url: entry.replace("<ID>", upper), id: upper };
}

/** Returns the link of a figshare article or collection (`c.` and digits). */
const figshareLink = (id: string, url: string): ConnectionLink => ({ kind: "data", host: "figshare", key: `figshare:${id.toLowerCase()}`, url });

/** Returns the link of a Zenodo record. */
const zenodoLink = (id: string, path?: string): ConnectionLink => ({ kind: "data", host: "Zenodo", key: `zenodo:${id}`, url: `https://zenodo.org/records/${id}`, ...(path ? { path } : {}) });

/** Returns the link of an OSF project. */
const osfLink = (id: string): ConnectionLink => ({ kind: "data", host: "OSF", key: `osf:${id.toLowerCase()}`, url: `https://osf.io/${id.toLowerCase()}` });

/**
 * Returns what a DOI names, by the DOI grammar of each data host: figshare
 * articles and collections (a version suffix `.vN` names the same one),
 * Zenodo records, Dryad datasets, OSF projects and PDB entries. A DOI can
 * be followed by other text, such as a citation marker.
 */
function doiLink(doi: string): ConnectionLink | undefined {
  const figshare = doi.match(/^10\.6084\/m9\.figshare\.((?:c\.)?\d+)(\.v\d+)?/i);
  if (figshare) return figshareLink(figshare[1], doiUrl(figshare[0]));
  const zenodo = doi.match(/^10\.5281\/zenodo\.(\d+)/i);
  if (zenodo) return zenodoLink(zenodo[1]);
  const dryad = doi.match(/^10\.5061\/dryad\.([a-z0-9]+)/i);
  if (dryad) return { kind: "data", host: "Dryad", key: `dryad:${dryad[1].toLowerCase()}`, url: doiUrl(dryad[0]) };
  const osf = doi.match(/^10\.17605\/osf\.io\/([a-z0-9]{5})(?![a-z0-9])/i);
  if (osf) return osfLink(osf[1]);
  const pdb = doi.match(/^10\.2210\/pdb([0-9][a-z0-9]{3})\/pdb/i);
  if (pdb) return entryLink("pdb", pdb[1]);
  return undefined;
}

/** Returns what a Hugging Face URL names: a model, a dataset (`datasets/`) or a Space (`spaces/`), and a path after `blob`, `tree` or `resolve` and a ref. */
function huggingFaceLink(segments: string[]): ConnectionLink | undefined {
  const [first] = segments;
  const type = first === "datasets" ? "dataset" : first === "spaces" ? "space" : "model";
  const rest = type === "model" ? segments : segments.slice(1);
  const [owner, name, form, , ...path] = rest;
  if (!owner || !name || (type === "model" && HUGGING_FACE_RESERVED.has(owner.toLowerCase()))) return undefined;
  const id = `${owner}/${name}`;
  const kind = type === "dataset" ? "data" : type === "space" ? "code" : "model";
  const prefix = type === "model" ? "" : `${first}/`;
  const subpath = ["blob", "tree", "resolve"].includes(form) && path.length ? { path: path.join("/") } : {};
  return { kind, host: HUGGING_FACE, key: `huggingface:${type}:${id.toLowerCase()}`, url: `https://huggingface.co/${prefix}${id}`, id, ...subpath };
}

/** Returns the figshare article or collection that a figshare URL names (`articles/.../<id>[/<version>]`, `collections/.../<id>`). */
function figshareUrlLink(segments: string[], url: string): ConnectionLink | undefined {
  const [first, ...rest] = segments;
  if (first !== "articles" && first !== "collections") return undefined;
  const numbers = rest.slice(rest.findLastIndex((segment) => !/^\d+$/.test(segment)) + 1);
  if (numbers.length < 1 || numbers.length > 2) return undefined;
  return figshareLink(`${first === "collections" ? "c." : ""}${numbers[0]}`, url);
}

/**
 * Returns what a URL or DOI names: a code repository (GitHub, GitLab,
 * Codeberg, a Software Heritage SWHID, a Hugging Face Space), a data
 * deposit (Zenodo, Dryad, OSF, figshare, a Hugging Face dataset), a
 * Hugging Face model, or a database entry (PDB at RCSB or PDBe, GEO,
 * UniProt). A doi.org URL or a bare DOI names one of these only when it
 * has the DOI form of figshare, Zenodo, Dryad, OSF or PDB.
 *
 * @param text An `http` or `https` URL, or a DOI (`10.` first).
 *
 * @returns The link. Undefined for other hosts, DOIs and schemes, and for
 *          pages of a host that name none of these, such as search pages.
 */
export function parseConnection(text: string): ConnectionLink | undefined {
  if (/^10\./.test(text)) return doiLink(text);
  if (!URL.canParse(text)) return undefined;
  const url = new URL(text);
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
  const repository = parseRepositoryUrl(text);
  if (repository) return { kind: "code", host: HOST_NAMES[repository.host], key: `${repository.host}:${repository.path.toLowerCase()}`, url: rootUrl(repository), ...(repository.kind === "root" ? {} : { path: repository.subpath }) };
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  const segments = url.pathname.split("/").filter(Boolean);
  const [first, second] = segments;
  switch (host) {
    case "doi.org":
    case "dx.doi.org": {
      const doi = urlDoi(text);
      return doi ? doiLink(doi) : undefined;
    }
    case "huggingface.co":
    case "hf.co":
      return huggingFaceLink(segments);
    case "archive.softwareheritage.org": {
      const swhid = safeDecode(url.pathname).match(/swh:1:(cnt|dir|rev|rel|snp):[0-9a-f]{40}/i)?.[0].toLowerCase();
      return swhid ? { kind: "code", host: "Software Heritage", key: `swh:${swhid}`, url: `https://archive.softwareheritage.org/${swhid}` } : undefined;
    }
    case "zenodo.org": {
      if (first === "doi") return doiLink(segments.slice(1).join("/"));
      const path = segments[2] === "files" && segments.length > 3 ? safeDecode(segments.slice(3).join("/")) : undefined;
      return (first === "records" || first === "record") && /^\d+$/.test(second ?? "") ? zenodoLink(second, path) : undefined;
    }
    case "datadryad.org": {
      const doi = safeDecode(url.pathname).match(/10\.5061\/dryad\.[a-z0-9]+/i)?.[0];
      return doi ? doiLink(doi) : undefined;
    }
    case "osf.io":
      return /^[a-z0-9]{5}$/i.test(first ?? "") && !OSF_RESERVED.has(first.toLowerCase()) ? osfLink(first) : undefined;
    case "rcsb.org": {
      const id = ["structure", "3d-view"].includes(first) ? second : url.searchParams.get("structureId");
      return id && PDB_ID.test(id) ? entryLink("pdb", id) : undefined;
    }
    case "files.rcsb.org": {
      const id = ["download", "view"].includes(first) ? second?.replace(/\..*$/, "") : undefined;
      return id && PDB_ID.test(id) ? entryLink("pdb", id) : undefined;
    }
    case "ebi.ac.uk": {
      const id = url.pathname.match(/^\/pdbe\/entry\/pdb\/([^/]+)/)?.[1];
      return id && PDB_ID.test(id) ? entryLink("pdb", id) : undefined;
    }
    case "ncbi.nlm.nih.gov": {
      const id = url.pathname.startsWith("/geo/") ? url.searchParams.get("acc") : undefined;
      return id && GEO_ID.test(id) ? entryLink("geo", id) : undefined;
    }
    case "uniprot.org":
    case "rest.uniprot.org": {
      const id = ["uniprot", "uniprotkb"].includes(first) ? second?.replace(/\..*$/, "") : undefined;
      return id && UNIPROT_ID.test(id) ? entryLink("uniprot", id) : undefined;
    }
    default:
      if (host === "figshare.com" || (host.endsWith(".figshare.com") && !["api.figshare.com", "ndownloader.figshare.com"].includes(host))) return figshareUrlLink(segments, `${url.origin}${url.pathname.replace(/\/+$/, "")}`);
      return undefined;
  }
}

/** Returns a new connection of a link, without mentions or evidence. A database entry's connection gets the URL of an entry with `<ID>` (see `DATABASES`), and the entry. */
function newConnection(link: ConnectionLink): Connection {
  const { kind, host, key, url, path, id } = link;
  const entry = kind === "entry" && id !== undefined;
  const pattern = entry ? DATABASES[key.slice("entry:".length) as keyof typeof DATABASES].entry : undefined;
  return { kind, host, key, url: pattern ?? url, paths: path ? [path] : [], entries: entry ? [id] : [], mentions: 0, evidence: [] };
}

/** Adds the path and the entry of a link to its connection, each once. */
function addLink(connection: Connection, link: ConnectionLink): void {
  if (link.path && !connection.paths.includes(link.path)) connection.paths.push(link.path);
  if (link.kind === "entry" && link.id && !connection.entries.includes(link.id)) connection.entries.push(link.id);
}

/** Adds evidence to a list, unless the list holds the same. */
function addEvidence(list: Evidence[], evidence: Evidence): void {
  if (!list.some((other) => JSON.stringify(other) === JSON.stringify(evidence))) list.push(evidence);
}

/**
 * Returns the connections that markdown mentions by URL or bare DOI, in
 * order of first mention. URLs of the known hosts also count without a
 * scheme. A markdown link mentions each connection in its text and URL
 * once. Fenced code is skipped. A mention under an availability heading,
 * such as "Data availability", adds section evidence of that heading. A
 * PDF page marker does not end a heading.
 *
 * @param markdown The markdown. PDF text marks each page with a line
 *                 `<!-- page N -->`.
 */
export function connectionMentions(markdown: string): Connection[] {
  const found = new Map<string, Connection>();
  let where: string | undefined;
  let heading: string | undefined;
  for (const { text } of linesOutsideCode(markdown.split("\n"))) {
    const place = landmark(text);
    if (place) {
      where = place;
      if (text.startsWith("#")) heading = place;
      continue;
    }
    for (const mention of urlMentions(text, SCHEMELESS)) {
      const links = mention.map((url) => parseConnection(/^(https?:\/\/|10\.)/i.test(url) ? url : `https://${url}`)).filter((link) => link !== undefined);
      const counted = new Set<string>();
      for (const link of links) {
        const connection = found.get(link.key) ?? { ...newConnection(link), ...(where ? { where } : {}) };
        found.set(link.key, connection);
        addLink(connection, link);
        if (!counted.has(link.key)) connection.mentions += 1;
        counted.add(link.key);
        if (heading && AVAILABILITY.test(heading)) addEvidence(connection.evidence, { kind: "section", heading });
      }
    }
  }
  return [...found.values()];
}

/** Returns a DOI without a `doi:` or doi.org URL prefix. */
const bareDoi = (text: string) => text.trim().replace(/^(https?:\/\/(dx\.)?doi\.org\/|doi:\s*)/i, "");

/** Returns the link of an item that no parser knows: a data connection keyed by its DOI, else its URL. */
function otherLink(id: string, host: string): ConnectionLink {
  const doi = bareDoi(id);
  return /^10\./.test(doi) ? { kind: "data", host, key: `doi:${doi.toLowerCase()}`, url: doiUrl(doi) } : { kind: "data", host, key: `url:${id}`, url: id };
}

/** A DataCite record, with the fields requested. */
interface DataCiteRecord {
  /** The DOI. */
  id: string;
  attributes: {
    url?: string | null;
    publisher?: string | { name?: string } | null;
    relatedIdentifiers?: { relationType?: string; relatedIdentifier?: string }[] | null;
  };
}

/** A link of a registry record: what it names, the record's DOI or URL, and, for a version folded into `link`, the key of the version. */
interface RegistryLink {
  link: ConnectionLink;
  record: string;
  version?: string;
}

/** The maximum number of DataCite records in one request. */
const DATACITE_PAGE = 1000;

/**
 * Returns the links of the DataCite records that are IsSupplementTo a DOI.
 * The IsSupplementTo relation itself must name the DOI (any case, also as
 * a doi.org URL): DataCite's search also matches a record where one
 * relation has that type and a different relation names the DOI. A record
 * that IsVersionOf a known deposit gives that deposit's link, and its own
 * key as `version`.
 *
 * @param doi The DOI of the paper.
 * @param signal Aborts the request.
 *
 * @returns `links`, each with its record's DOI; `note`, when DataCite has
 *          more records than DATACITE_PAGE.
 *
 * @throws {HttpError} An HTTP error status other than 404.
 */
async function dataciteLinks(doi: string, signal?: AbortSignal): Promise<{ links: RegistryLink[]; note?: string }> {
  const quoted = doi.replace(/["\\]/g, "\\$&");
  const query = new URLSearchParams({
    query: `relatedIdentifiers.relationType:IsSupplementTo AND relatedIdentifiers.relatedIdentifier:"${quoted}"`,
    "page[size]": String(DATACITE_PAGE),
    "fields[dois]": "url,publisher,relatedIdentifiers",
  });
  const response = (await fetchJson(`https://api.datacite.org/dois?${query}`, { signal })) as { data?: DataCiteRecord[]; meta?: { total?: number } } | undefined;
  const wanted = doi.toLowerCase();
  const links = (response?.data ?? []).flatMap(({ id, attributes }) => {
    const relations = attributes.relatedIdentifiers ?? [];
    const related = (type: string) => relations.filter((relation) => relation.relationType === type && relation.relatedIdentifier).map((relation) => bareDoi(relation.relatedIdentifier!));
    if (!related("IsSupplementTo").some((target) => target.toLowerCase() === wanted)) return [];
    const parent = related("IsVersionOf").map(parseConnection).find((link) => link !== undefined);
    const { publisher, url } = attributes;
    const host = (typeof publisher === "string" ? publisher : publisher?.name) || "DataCite";
    const own = parseConnection(id) ?? (url ? parseConnection(url) : undefined) ?? otherLink(id, host);
    return [parent ? { link: parent, record: id, version: own.key } : { link: own, record: id }];
  });
  const total = response?.meta?.total ?? 0;
  return { links, ...(total > DATACITE_PAGE ? { note: `DataCite lists ${total} records that may relate to ${doi}; only the first ${DATACITE_PAGE} were checked.` } : {}) };
}

/**
 * Returns the links of the items that Crossref's record of a DOI says
 * supplement it (`relation.is-supplemented-by`), each with its DOI or URL.
 *
 * @param doi The DOI of the paper.
 * @param email The contact address sent to Crossref.
 * @param signal Aborts the request.
 *
 * @throws {HttpError} An HTTP error status other than 404.
 */
async function crossrefLinks(doi: string, email: string | undefined, signal?: AbortSignal): Promise<RegistryLink[]> {
  const mailto = email ? `?mailto=${encodeURIComponent(email)}` : "";
  type Relation = { id: string; "id-type"?: string };
  const work = (await fetchJson(`https://api.crossref.org/works/${encodeURIComponent(doi)}${mailto}`, { signal })) as { message?: { relation?: Record<string, Relation[]> } } | undefined;
  return (work?.message?.relation?.["is-supplemented-by"] ?? []).map(({ id }) => {
    const host = URL.canParse(id) ? new URL(id).hostname : "DOI";
    return { link: parseConnection(bareDoi(id)) ?? otherLink(id, host), record: id };
  });
}

/**
 * Returns the connections that registries relate to a paper: DataCite
 * records that are IsSupplementTo it, and the items of Crossref's
 * `is-supplemented-by` relation. Items with one key are one connection,
 * with the evidence of each record.
 *
 * @param doi The DOI of the paper.
 * @param options The contact address for Crossref, and the abort signal.
 *
 * @returns `connections`, without mentions or place, DataCite's first;
 *          `notes`, the failed registries and a DataCite list longer than one
 *          page.
 *
 * @throws The abort reason of `signal`, when it aborts.
 */
export async function registryConnections(doi: string, options: { email?: string; signal?: AbortSignal }): Promise<{ connections: Connection[]; notes: string[] }> {
  const { email, signal } = options;
  const [datacite, crossref] = await Promise.allSettled([dataciteLinks(doi, signal), crossrefLinks(doi, email, signal)]);
  signal?.throwIfAborted();
  const notes: string[] = [];
  const found = new Map<string, Connection>();
  const add = (source: "DataCite" | "Crossref", links: RegistryLink[]) => {
    for (const { link, record, version } of links) {
      const connection = found.get(link.key) ?? newConnection(link);
      found.set(link.key, connection);
      addLink(connection, link);
      if (version && !connection.versions?.includes(version)) connection.versions = [...(connection.versions ?? []), version];
      addEvidence(connection.evidence, { kind: "registry", source, record });
    }
  };
  if (datacite.status === "fulfilled") {
    add("DataCite", datacite.value.links);
    if (datacite.value.note) notes.push(datacite.value.note);
  } else notes.push(`DataCite lookup failed: ${(datacite.reason as Error).message}`);
  if (crossref.status === "fulfilled") add("Crossref", crossref.value);
  else notes.push(`Crossref lookup failed: ${(crossref.reason as Error).message}`);
  return { connections: [...found.values()], notes };
}

/** Returns whether a connection can be checked for a citation: a GitHub, GitLab or Codeberg repository, or a Hugging Face model or dataset. */
const citable = (connection: Connection) =>
  (connection.kind === "code" && parseRepositoryUrl(connection.url) !== undefined) || (connection.host === HUGGING_FACE && (connection.kind === "model" || connection.kind === "data"));

/**
 * Returns whether a connection cites a paper: for a GitHub, GitLab or
 * Codeberg repository, its CITATION.cff holds the DOI, ignoring case, not
 * as part of a longer DOI or URL path; for
 * a Hugging Face model or dataset, its tags hold `doi:<DOI>`, or
 * `arxiv:<ID>` for a DOI `10.48550/arXiv.<ID>`. Other connections get
 * undefined, without a request.
 *
 * @param connection The connection.
 * @param doi The DOI of the paper.
 * @param options The token sent to GitHub's API, and the abort signal.
 *
 * @returns The citation evidence, or undefined when there is none.
 *
 * @throws {HttpError} An HTTP error status other than 404.
 */
export async function citesPaper(connection: Connection, doi: string, options: { githubToken?: string; signal?: AbortSignal }): Promise<Evidence | undefined> {
  if (!citable(connection)) return undefined;
  const wanted = doi.toLowerCase();
  const repository = connection.kind === "code" ? parseRepositoryUrl(connection.url) : undefined;
  if (repository) {
    const text = await readCitationFile(repository, options);
    const cited = text !== undefined && new RegExp(`(?<![\\w.])${RegExp.escape(wanted)}(?![\\w/-]|\\.\\w)`, "i").test(text);
    return cited ? { kind: "citation", source: "CITATION.cff" } : undefined;
  }
  const id = parseConnection(connection.url)?.id;
  if (!id) return undefined;
  const api = `https://huggingface.co/api/${connection.kind === "model" ? "models" : "datasets"}/${id.split("/").map(encodeURIComponent).join("/")}`;
  const { tags = [] } = ((await fetchJson(api, { signal: options.signal })) ?? {}) as { tags?: string[] };
  const arxiv = wanted.match(/^10\.48550\/arxiv\.(.+)$/)?.[1];
  const tag = tags.find((tag) => tag.toLowerCase() === `doi:${wanted}` || (arxiv !== undefined && tag.toLowerCase() === `arxiv:${arxiv}`));
  return tag ? { kind: "citation", source: `Hugging Face tag ${tag}` } : undefined;
}

/**
 * Returns the connections of a paper: those its markdown mentions, then
 * those that only registries relate to it. A connection in both, also by
 * the key of one of its versions, gets the evidence of both. Then at most CITATION_CHECKS connections are checked
 * for a citation of the paper: those with section or registry evidence
 * first, then in order of first mention. Without a DOI, only the text
 * mentions, and no request.
 *
 * @param markdown The markdown of the paper. Undefined for none.
 * @param paper The identifiers of the paper. The registries and checks need the DOI.
 * @param options The contact address for Crossref, the token sent to GitHub's API, and the abort signal.
 *
 * @returns `connections`; `notes`, the failed registries and checks.
 *
 * @throws The abort reason of `signal`, when it aborts.
 */
export async function listConnections(
  markdown: string | undefined,
  paper: PaperIds,
  options: { email?: string; githubToken?: string; signal?: AbortSignal },
): Promise<{ connections: Connection[]; notes: string[] }> {
  const connections = markdown === undefined ? [] : connectionMentions(markdown);
  const { doi } = paper;
  if (!doi) return { connections, notes: [] };
  const registry = await registryConnections(doi, options);
  for (const connection of registry.connections) {
    const mentioned = connections.find((other) => other.key === connection.key || connection.versions?.includes(other.key));
    if (!mentioned) connections.push(connection);
    else for (const evidence of connection.evidence) addEvidence(mentioned.evidence, evidence);
  }
  const checked = connections
    .filter(citable)
    .toSorted((a, b) => Number(b.evidence.length > 0) - Number(a.evidence.length > 0))
    .slice(0, CITATION_CHECKS);
  const results = await Promise.allSettled(checked.map((connection) => citesPaper(connection, doi, options)));
  options.signal?.throwIfAborted();
  const notes = [...registry.notes];
  for (const [i, result] of results.entries()) {
    if (result.status === "rejected") notes.push(`Citation check of ${checked[i].url} failed: ${(result.reason as Error).message}`);
    else if (result.value) checked[i].evidence.push(result.value);
  }
  return { connections, notes };
}
