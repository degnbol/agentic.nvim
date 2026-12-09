// Conversion of a file to markdown by its kind.
import { join } from "node:path";
import mammoth from "mammoth";
import { errorLine } from "../../lib/error-line.ts";
import { runWithStdin } from "../../lib/run-with-stdin.ts";
import { withTimeout } from "../../lib/signals.ts";
import { decodeText, type FileKind, fileKind } from "./files.ts";
import { htmlFragmentToMarkdown, type ImageFile, mainContentToMarkdown, pdfToMarkdown, pdfToText } from "./markdown.ts";

/** The result of a conversion of a file to markdown. */
interface Converted {
  /** Empty when there is none. */
  title: string;
  /** Undefined when there is no converter, or the conversion failed or timed out. */
  markdown?: string;
  /** The image files that the markdown links as `images/<name>`. */
  images: ImageFile[];
  /** Whether a conversion stopped at the time limit. */
  timedOut: boolean;
  /** Remarks on the conversion. Without markdown, they say why there is none. */
  notes: string[];
}

/**
 * Converts a file to markdown by its kind: a PDF with pymupdf4llm, else
 * pdftotext, HTML to its main content, a spreadsheet (one table per sheet)
 * and the entry list of a zip with tables.py, a docx with mammoth, text as
 * it is. A binary file has no converter. The time limit applies to PDF, spreadsheet and zip
 * conversions only.
 *
 * @param file The file.
 * @param file.contentType The Content-Type header, empty when unknown.
 * @param file.body The contents.
 * @param file.name The file name.
 * @param file.url The URL of the file, the base of relative links in HTML. A
 *                 `file://` URL for a local file.
 * @param options The conversion settings.
 * @param options.convertMs The time limit, in milliseconds.
 * @param options.signal Aborts the conversion.
 *
 * @returns The file kind, and the conversion.
 *
 * @throws The abort reason of `signal`, when it aborts.
 */
export async function fileToMarkdown(
  file: { contentType: string; body: Uint8Array; name?: string; url: string },
  options: { convertMs: number; signal?: AbortSignal },
): Promise<{ kind: FileKind } & Converted> {
  const { convertMs, signal } = options;
  const kind = await fileKind(file);
  if (kind === "pdf") return { kind, ...(await convertPdf(file.body, options)) };
  const limit = withTimeout(signal, convertMs);
  try {
    const read = await convertByKind(kind, file, limit);
    return read ? { kind, ...read, images: [], timedOut: false, notes: [] } : { kind, title: "", images: [], timedOut: false, notes: ["There is no converter to markdown for this file type."] };
  } catch (error) {
    signal?.throwIfAborted();
    const script = kind === "spreadsheet" || kind === "zip" ? "tables.py" : undefined;
    return { kind, title: "", images: [], timedOut: limit.aborted, notes: [failureNote(`Conversion of the ${kind} file to markdown`, error, limit, convertMs, script)] };
  }
}

/**
 * Returns why a conversion gave no markdown, as sentences.
 *
 * @param conversion What was converted and how, as the subject of a sentence.
 * @param error The error of the conversion.
 * @param limit The signal that stopped the conversion at its time limit.
 * @param convertMs The time limit, in milliseconds.
 * @param script The uv script that converted, whose first run installs its
 *               dependencies and so can pass the time limit. Undefined for
 *               none.
 *
 * @returns "<conversion> stopped after <s> s.", with a retry hint for a
 *          script, else "<conversion> failed: <why>."
 */
function failureNote(conversion: string, error: unknown, limit: AbortSignal, convertMs: number, script?: string): string {
  if (!limit.aborted) return `${conversion} failed: ${errorLine(error).replace(/\.?$/, ".")}`;
  const hint = script ? ` The first run of ${script} installs its dependencies, so a retry can succeed.` : "";
  return `${conversion} stopped after ${convertMs / 1000} s.${hint}`;
}

/**
 * Converts a PDF to markdown with pymupdf4llm, else, when that fails or
 * stops at the time limit, with pdftotext. Each converter has its own time
 * limit, so the conversion can take twice the limit.
 *
 * @param body The PDF file contents.
 * @param options The conversion settings.
 * @param options.convertMs The time limit of each converter, in milliseconds.
 * @param options.signal Aborts the conversion.
 *
 * @returns The conversion. A note lists the pages given as page images (no
 *          text layer), or says why pymupdf4llm gave no markdown.
 *
 * @throws The abort reason of `signal`, when it aborts.
 */
async function convertPdf(body: Uint8Array, options: { convertMs: number; signal?: AbortSignal }): Promise<Converted> {
  const { convertMs, signal } = options;
  const limit = withTimeout(signal, convertMs);
  try {
    const { imagePages, ...read } = await pdfToMarkdown(body, limit);
    const notes = imagePages.length ? [`Pages without a text layer, given as page images: ${imagePages.join(", ")}.`] : [];
    return { ...read, timedOut: false, notes };
  } catch (error) {
    signal?.throwIfAborted();
    const note = failureNote("Conversion of the PDF to markdown with pymupdf4llm", error, limit, convertMs, "pdf.py");
    const fallbackLimit = withTimeout(signal, convertMs);
    try {
      const { title, text } = await pdfToText(body, fallbackLimit);
      return { title, markdown: text, images: [], timedOut: limit.aborted, notes: [`${note} The markdown is the text by pdftotext, without tables, headings or images.`] };
    } catch (fallbackError) {
      signal?.throwIfAborted();
      const fallbackNote = failureNote("Conversion of the PDF to markdown with pdftotext", fallbackError, fallbackLimit, convertMs);
      return { title: "", images: [], timedOut: limit.aborted || fallbackLimit.aborted, notes: [note, fallbackNote] };
    }
  }
}

/** Converts a file of `kind`, other than a PDF, to markdown. `signal` aborts the conversion. Returns undefined for a kind without converter. */
async function convertByKind(
  kind: Exclude<FileKind, "pdf">,
  file: { contentType: string; body: Uint8Array; url: string },
  signal: AbortSignal,
): Promise<{ title: string; markdown: string } | undefined> {
  switch (kind) {
    case "html":
      return mainContentToMarkdown(decodeText(file), file.url);
    case "spreadsheet":
      return { title: "", markdown: await runTablesPy("sheets", file.body, signal) };
    case "zip":
      return { title: "", markdown: await runTablesPy("zip", file.body, signal) };
    case "docx": {
      // Images become `![alt]()`: the default embeds them as data URLs.
      const convertImage = mammoth.images.imgElement(async () => ({ src: "" }));
      const { value } = await mammoth.convertToHtml({ buffer: Buffer.from(file.body) }, { convertImage });
      return { title: "", markdown: htmlFragmentToMarkdown(value) };
    }
    case "text":
      return { title: "", markdown: decodeText(file) };
    case "binary":
      return undefined;
  }
}

/**
 * Runs tables.py on a file.
 *
 * @param mode `sheets` for a spreadsheet, `zip` for the entry list of a zip
 *             archive.
 * @param body The file contents, written to its stdin.
 * @param signal Stops tables.py.
 *
 * @returns The markdown, without the trailing newline.
 */
async function runTablesPy(mode: "sheets" | "zip", body: Uint8Array, signal: AbortSignal): Promise<string> {
  return (await runWithStdin(join(import.meta.dirname, "tables.py"), [mode], body, { signal })).trimEnd();
}
