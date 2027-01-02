
import { decodeText, table, fence, escapeInline, MAX_FILE_BYTES } from "./util.js";
import { parseDocx, parsePptx, parseEpub } from "./office.js";
import { htmlToMarkdown, getHTMLTitle } from "./html.js";
import { parsePDF, renderPDF } from "./pdf.js";
import { cleanupMarkdown } from "./text.js";

export const DEFAULT_OPTIONS = Object.freeze({
  pageMarkers: true,
  stripHeaders: true,
  fixHyphens: true,
  collapseWhitespace: true,
  removeImages: false,
  speakerNotes: true,
  mainContent: true,
  skipEmptySheets: true,
});

export const FORMATS = {
  pdf: "PDF",
  docx: "Word", docm: "Word",
  xlsx: "Excel", xls: "Excel", xlsm: "Excel", xlsb: "Excel", ods: "OpenDocument spreadsheet",
  csv: "CSV", tsv: "TSV",
  pptx: "PowerPoint", pptm: "PowerPoint",
  html: "HTML", htm: "HTML", xhtml: "HTML",
  json: "JSON", jsonl: "JSON Lines", ndjson: "JSON Lines",
  txt: "Text", text: "Text", md: "Markdown", markdown: "Markdown",
  epub: "EPUB",
};
export const ACCEPT = Object.keys(FORMATS).map((e) => "." + e).join(",");

export function detectFormat(name = "", type = "") {
  const m = name.toLowerCase().match(/\.([^.]+)$/);
  if (m && FORMATS[m[1]]) return m[1];
  const mime = {
    "application/pdf": "pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
    "application/vnd.ms-excel": "xls",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
    "application/epub+zip": "epub",
    "text/html": "html", "application/json": "json",
    "text/csv": "csv", "text/tab-separated-values": "tsv",
    "text/plain": "txt", "text/markdown": "md",
  };
  if (mime[type]) return mime[type];
  const ext = m?.[1];
  if (ext === "doc" || ext === "ppt") throw new Error("Legacy ." + ext + " files are not supported. Save the file as ." + ext + "x and try again.");
  throw new Error("Unsupported file type" + (ext ? " (." + ext + ")" : "") + ". Choose a PDF, Office document, spreadsheet, web page, ebook, JSON, or text file.");
}

export function detectDelimited(text) {
  // Ignore delimiters inside quoted fields.
  const counts = { ",": 0, ";": 0, "\t": 0 };
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') i++;
      else quoted = !quoted;
    } else if (!quoted) {
      if (c === "\n" || c === "\r") break;
      if (c in counts) counts[c]++;
    }
  }
  return Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
}

export function parseDelimited(text, delimiter = ",") {
  const rows = [];
  let row = [], field = "", quoted = false;
  text = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else quoted = false;
      } else field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === delimiter) { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += c;
  }
  if (quoted) throw new Error("The delimited file contains an unclosed quoted field.");
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows;
}

function escapedRows(rows) {
  return rows.map((r) => r.map((c) => escapeInline(String(c ?? ""))));
}

async function parseSpreadsheet(bytes, format) {
  const X = await import("../vendor/xlsx.js");
  let wb;
  try {
    wb = X.read(bytes, { type: "array", sheetStubs: true, cellFormula: true, cellDates: false, bookVBA: false, cellNF: true });
  } catch (e) {
    throw new Error("Could not read this spreadsheet. It may be damaged or password-protected. (" + e.message + ")");
  }
  if (format === "xls" && !wb.SheetNames?.length) throw new Error("No worksheets were found.");
  const warnings = [];
  let uncached = 0;
  const sections = wb.SheetNames.map((name, index) => {
    const ws = wb.Sheets[name];
    const rows = [];
    if (ws && ws["!ref"]) {
      const range = X.utils.decode_range(ws["!ref"]);
      let firstRow = Infinity, lastRow = -1, firstCol = Infinity, lastCol = -1;
      const cells = [];
      for (const key of Object.keys(ws)) {
        if (!/^[A-Z]+\d+$/i.test(key)) continue;
        const c = ws[key];
        if (!c || ((c.v === undefined || c.v === null || c.v === "") && !c.f)) continue;
        const pos = X.utils.decode_cell(key);
        let value;
        if (c.f && (c.t === "z" || c.v === undefined || c.v === null)) { value = "=" + c.f; uncached++; }
        else if (c.w !== undefined) {
          value = c.w;
          if (c.t === "n" && c.z && X.SSF.is_date(c.z)) value = String(c.w).replace(/ 0:00:00$/, "");
        } else if (c.t === "e") value = X.utils.format_cell ? X.utils.format_cell(c) : "#ERROR";
        else value = String(c.v ?? "");
        if (c.l?.Target) {
          const url = c.l.Target;
          if (/^https?:\/\/|^mailto:/i.test(url)) value = { value, url };
        }
        cells.push({ ...pos, value });
        firstRow = Math.min(firstRow, pos.r); lastRow = Math.max(lastRow, pos.r);
        firstCol = Math.min(firstCol, pos.c); lastCol = Math.max(lastCol, pos.c);
      }
      void range;
      if (cells.length) {
        const height = lastRow - firstRow + 1, width = lastCol - firstCol + 1;
        if (height * width > 2000000) throw new Error("Worksheet \"" + name + "\" is too large to convert (over 2 million cells).");
        for (let r = 0; r < height; r++) rows.push(new Array(width).fill(""));
        for (const c of cells) {
          const v = c.value;
          rows[c.r - firstRow][c.c - firstCol] = typeof v === "object"
            ? "[" + escapeInline(v.value) + "](" + v.url.replace(/\(/g, "%28").replace(/\)/g, "%29").replace(/ /g, "%20") + ")"
            : escapeInline(v);
        }
      }
    }
    const md = table(rows.filter((r) => r.some((c) => c !== "")));
    return { text: "## " + escapeInline(name) + (md ? "\n\n" + md : ""), empty: !md, meta: { sheet: name, sheet_index: index + 1 } };
  });
  if (uncached) warnings.push(uncached + " formula" + (uncached === 1 ? " has" : "s have") + " no saved result; the formula itself is shown. Open and save the workbook in a spreadsheet app to store calculated values.");
  return { sections, warnings };
}

export async function parseFile(input, { onProgress } = {}) {
  const name = input.name || "document.txt";
  const format = input.format || detectFormat(name, input.type || "");
  let bytes;
  if (typeof input.arrayBuffer === "function") {
    if (input.size > MAX_FILE_BYTES) throw new Error("This file exceeds the 100 MB limit.");
    bytes = new Uint8Array(await input.arrayBuffer());
  } else if (typeof input.text === "string" && input.data === undefined) bytes = new TextEncoder().encode(input.text);
  else if (input.data instanceof Uint8Array) bytes = input.data;
  else if (input.data instanceof ArrayBuffer) bytes = new Uint8Array(input.data);
  else throw new Error("No file content was provided.");
  if (bytes.length > MAX_FILE_BYTES) throw new Error("This file exceeds the 100 MB limit.");
  if (!bytes.length) throw new Error("This file is empty.");

  let parsed;
  switch (format) {
    case "pdf": parsed = await parsePDF(bytes, onProgress); break;
    case "docx": case "docm": parsed = parseDocx(bytes); break;
    case "pptx": case "pptm": parsed = parsePptx(bytes); break;
    case "xlsx": case "xls": case "xlsm": case "xlsb": case "ods": parsed = await parseSpreadsheet(bytes, format); break;
    case "epub": parsed = parseEpub(bytes); break;
    case "csv": case "tsv": {
      const text = decodeText(bytes);
      const rows = parseDelimited(text, format === "tsv" ? "\t" : detectDelimited(text));
      parsed = { sections: [{ text: table(escapedRows(rows.filter((r) => r.some((c) => c !== "")))), meta: {} }] };
      break;
    }
    case "html": case "htm": case "xhtml": {
      const prefix = new TextDecoder("ascii").decode(bytes.subarray(0, 2048));
      const charset = prefix.match(/<meta[^>]+charset\s*=\s*["']?\s*([\w-]+)/i)?.[1] || "";
      const html = decodeText(bytes, charset);
      parsed = { title: getHTMLTitle(html), html, sections: [] };
      break;
    }
    case "json": {
      const text = decodeText(bytes);
      let data;
      try { data = JSON.parse(text); }
      catch (e) { throw new Error("Invalid JSON: " + e.message); }
      parsed = { sections: [{ text: fence(JSON.stringify(data, null, 2), "json"), meta: {} }] };
      break;
    }
    case "jsonl": case "ndjson": {
      const records = [];
      decodeText(bytes).split(/\r?\n/).forEach((l, i) => {
        if (!l.trim()) return;
        try { records.push(JSON.parse(l)); }
        catch (e) { throw new Error("Invalid JSON on line " + (i + 1) + ": " + e.message); }
      });
      parsed = { sections: [{ text: fence(records.map((r) => JSON.stringify(r)).join("\n"), "json"), meta: {} }] };
      break;
    }
    case "txt": case "text": case "md": case "markdown":
      parsed = { sections: [{ text: decodeText(bytes), meta: {} }], passthrough: true };
      break;
    default: throw new Error("Unsupported format: " + format);
  }
  return { ...parsed, name, format, size: bytes.length, warnings: parsed.warnings || [] };
}

export function renderDocument(doc, custom = {}) {
  const options = { ...DEFAULT_OPTIONS, ...custom };
  let sections;
  if (doc.pdfPages) sections = renderPDF(doc, options);
  else if (doc.html !== undefined) sections = [{ text: htmlToMarkdown(doc.html, { mainContent: options.mainContent }), meta: {} }];
  else if (doc.renderChapters) sections = doc.renderChapters(options);
  else sections = doc.sections.filter((s) => !(s.empty && options.skipEmptySheets));

  sections = sections.map((s) => {
    let text = s.text;
    if (options.speakerNotes && s.notes) {
      text += "\n\n> **Speaker notes**\n>\n" + s.notes.split("\n").map((l) => l ? "> " + l : ">").join("\n");
    }
    // Plain text and Markdown are preserved exactly unless the user requests cleanup.
    if (!doc.passthrough || options.cleanPlainText) text = cleanupMarkdown(text, options);
    else if (options.removeImages) text = cleanupMarkdown(text, { ...options, fixHyphens: false, collapseWhitespace: false });
    return { text, meta: { ...s.meta } };
  }).filter((s) => s.text.trim());

  const markdown = doc.passthrough && !options.cleanPlainText && !options.removeImages
    ? doc.sections[0].text
    : sections.map((s) => doc.passthrough ? s.text : s.text.trim()).join("\n\n") + (sections.length ? "\n" : "");
  return {
    name: doc.name, format: doc.format, title: doc.title || "",
    markdown, sections, warnings: doc.warnings,
  };
}

export async function convertFile(input, options = {}) {
  return renderDocument(await parseFile(input), options);
}

export function combineDocuments(docs) {
  return docs.map((d) => {
    const safe = escapeInline(d.name).replace(/\n/g, " ");
    return "# " + safe + "\n\n" + d.markdown.trim();
  }).join("\n\n---\n\n") + (docs.length ? "\n" : "");
}

export function clipboardInput({ files = [], html = "", text = "" } = {}) {
  if (files.length) return { files: [...files] };
  if (html.trim()) return { paste: { name: "pasted-content.html", text: html, format: "html" } };
  if (!text.trim()) return { files: [] };
  return { paste: classifyText(text) };
}

export function classifyText(text, format = "auto") {
  let f = format;
  if (f === "auto") {
    const t = text.trim();
    if (/^<(?:!doctype\s+html|html|head|body|main|article|div|section|p|h[1-6]|ul|ol|table|span|a|blockquote|pre|meta|br|img)\b/i.test(t)) f = "html";
    else if (/^[{[]/.test(t)) {
      try { JSON.parse(t); f = "json"; } catch { f = "txt"; }
    } else f = "txt";
  }
  return { name: "pasted-content." + (f === "md" ? "md" : f), text, format: f };
}
