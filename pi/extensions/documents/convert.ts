// Conversion of a file to markdown by its kind.
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import mammoth from "mammoth";
import { withTimeout } from "../../lib/signals.ts";
import { decodeText, type FileKind, fileKind } from "./files.ts";
import { htmlFragmentToMarkdown, mainContentToMarkdown, pdfToText } from "./markdown.ts";

const execFileAsync = promisify(execFile);

/**
 * Converts a file to markdown by its kind: a PDF with
 * pdftotext, HTML to its main content, a spreadsheet (one table per sheet)
 * and the entry list of a zip with tables.py, a docx with mammoth, text as
 * it is. A binary file has no converter. The time limit applies to PDF,
 * spreadsheet and zip conversions only.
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
 * @returns `kind`, the file kind. `title`, empty when there is none.
 *          `markdown`, undefined when there is no converter or the conversion
 *          failed or timed out. `timedOut`, whether the conversion stopped at
 *          the time limit. `notes`, empty when there is markdown, else one note
 *          that says why there is none.
 *
 * @throws The abort reason of `signal`, when it aborts.
 */
export async function fileToMarkdown(
  file: { contentType: string; body: Uint8Array; name?: string; url: string },
  options: { convertMs: number; signal?: AbortSignal },
): Promise<{ kind: FileKind; title: string; markdown?: string; timedOut: boolean; notes: string[] }> {
  const { convertMs, signal } = options;
  const kind = await fileKind(file);
  const limit = withTimeout(signal, convertMs);
  try {
    const read = await convertByKind(kind, file, limit);
    return read ? { kind, ...read, timedOut: false, notes: [] } : { kind, title: "", timedOut: false, notes: ["There is no converter to markdown for this file type."] };
  } catch (error) {
    signal?.throwIfAborted();
    const install = kind === "spreadsheet" || kind === "zip" ? " The first run of tables.py installs its dependencies, so a retry can succeed." : "";
    const detail = (error as { stderr?: string }).stderr?.trim().split("\n").at(-1) || (error as Error).message.split("\n")[0];
    const note = limit.aborted ? `Conversion of the ${kind} file to markdown stopped after ${convertMs / 1000} s.${install}` : `Conversion of the ${kind} file to markdown failed: ${detail}`;
    return { kind, title: "", timedOut: limit.aborted, notes: [note] };
  }
}

/** Converts a file of `kind` to markdown. `signal` aborts the conversion. Returns undefined for a kind without converter. */
async function convertByKind(
  kind: FileKind,
  file: { contentType: string; body: Uint8Array; url: string },
  signal: AbortSignal,
): Promise<{ title: string; markdown: string } | undefined> {
  switch (kind) {
    case "pdf": {
      const { title, text } = await pdfToText(file.body, signal);
      return { title, markdown: text };
    }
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
  const run = execFileAsync(join(import.meta.dirname, "tables.py"), [mode], { signal, maxBuffer: 1024 ** 3 });
  // tables.py can exit before it reads all of stdin (EPIPE); its exit status and stderr report why.
  run.child.stdin?.on("error", () => {});
  run.child.stdin?.end(body);
  return (await run).stdout.trimEnd();
}
