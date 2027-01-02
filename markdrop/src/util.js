
import { Unzip, UnzipInflate, zipSync, strToU8 } from "../vendor/fflate.js";

export const MAX_FILE_BYTES = 100 * 1024 * 1024;
const MAX_UNPACKED = 200 * 1024 * 1024;

export function decodeText(input, encodingHint = "") {
  const b = input instanceof Uint8Array ? input : new Uint8Array(input);
  let label = encodingHint;
  if (b[0] === 0xff && b[1] === 0xfe) label = "utf-16le";
  else if (b[0] === 0xfe && b[1] === 0xff) label = "utf-16be";
  else if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) label = "utf-8";
  if (!label && b[0] === 0 && b[1] === 0x3c) label = "utf-16be";
  if (!label && b[0] === 0x3c && b[1] === 0) label = "utf-16le";
  if (label) {
    try { return new TextDecoder(label).decode(b); } catch { /* fall through */ }
  }
  try { return new TextDecoder("utf-8", { fatal: true }).decode(b); }
  catch { return new TextDecoder("windows-1252").decode(b); }
}

/** Select only textual archive entries and enforce an actual decompressed-size limit. */
export function openArchive(bytes, select = () => true) {
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw new Error("Could not open this document. It may be damaged or password-protected.");
  }
  const files = new Map();
  let total = 0;
  let count = 0;
  let failure = null;
  const unzip = new Unzip((file) => {
    if (++count > 10000) { failure = new Error("This archive contains too many entries."); return; }
    if (!select(file.name)) return;
    const chunks = [];
    let size = 0;
    file.ondata = (err, chunk, final) => {
      if (err) { failure = err; return; }
      if (failure) return;
      size += chunk.length;
      total += chunk.length;
      if (total > MAX_UNPACKED) {
        failure = new Error("The decompressed document is too large (limit 200 MB).");
        file.terminate();
        return;
      }
      chunks.push(chunk);
      if (final) {
        const data = new Uint8Array(size);
        let offset = 0;
        for (const c of chunks) { data.set(c, offset); offset += c.length; }
        files.set(file.name, data);
      }
    };
    file.start();
  });
  unzip.register(UnzipInflate);
  try {
    // Small pieces keep the output of each decompression step bounded.
    const step = 64 * 1024;
    for (let i = 0; i < bytes.length; i += step) {
      unzip.push(bytes.subarray(i, Math.min(i + step, bytes.length)), i + step >= bytes.length);
      if (failure) throw failure;
    }
    if (!bytes.length) throw new Error("The file is empty.");
  } catch (e) {
    if (failure) throw failure;
    throw new Error("Could not open this document. It may be damaged or password-protected. (" + e.message + ")");
  }
  if (failure) throw failure;
  return {
    files,
    has: (name) => files.has(name),
    text(name) { return files.has(name) ? decodeText(files.get(name)) : ""; },
    xml(name) { return files.has(name) ? parseXML(decodeText(files.get(name))) : element("#root"); },
  };
}

export function makeZip(entries) {
  const out = Object.create(null);
  for (const [name, content] of entries) {
    Object.defineProperty(out, name, {
      value: typeof content === "string" ? strToU8(content) : content,
      enumerable: true, configurable: true, writable: true,
    });
  }
  return zipSync(out, { level: 6 });
}

const XML_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
export function decodeXML(s) {
  return s.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (all, e) => {
    if (e[0] === "#") {
      const n = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : "\uFFFD";
    }
    return XML_ENTITIES[e] ?? all;
  });
}

export function element(name, attrs = {}) {
  return { name, local: name.split(":").pop(), attrs, children: [] };
}

/** Small XML parser; never resolves external entities. */
export function parseXML(source) {
  const root = element("#root");
  const stack = [root];
  const re = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE(?:[^\[>]|\[[\s\S]*?\])*>|<\/([^\s>]+)\s*>|<([^\s/>!?]+)((?:"[^"]*"|'[^']*'|[^'">])*?)(\/?)>|([^<]+)|</gi;
  const attrRe = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(source))) {
    const parent = stack[stack.length - 1];
    if (m[1] !== undefined) parent.children.push({ text: m[1] });
    else if (m[2]) {
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].name === m[2]) { stack.length = i; break; }
      }
    } else if (m[3]) {
      const attrs = Object.create(null);
      attrRe.lastIndex = 0;
      let a;
      while ((a = attrRe.exec(m[4] || ""))) attrs[a[1]] = decodeXML(a[2] ?? a[3] ?? "");
      const node = element(m[3], attrs);
      parent.children.push(node);
      if (!m[5]) {
        if (stack.length > 500) throw new Error("The document XML is nested too deeply.");
        stack.push(node);
      }
    } else if (m[6] !== undefined) parent.children.push({ text: decodeXML(m[6]) });
    else if (m[0] === "<") parent.children.push({ text: "<" });
  }
  return root;
}

export const els = (n) => (n?.children || []).filter((c) => c.name);
export const child = (n, name) => els(n).find((c) => c.local === name || c.name === name);
export const children = (n, name) => els(n).filter((c) => c.local === name || c.name === name);
export function find(n, name, out = []) {
  for (const c of els(n)) {
    if (c.local === name || c.name === name) out.push(c);
    find(c, name, out);
  }
  return out;
}
export const first = (n, name) => {
  for (const c of els(n)) {
    if (c.local === name || c.name === name) return c;
    const r = first(c, name);
    if (r) return r;
  }
  return undefined;
};
export function textOf(n) {
  if (!n) return "";
  if (n.text !== undefined) return n.text;
  return n.children.map(textOf).join("");
}
export function attr(n, name) {
  if (!n?.attrs) return undefined;
  if (n.attrs[name] !== undefined) return n.attrs[name];
  for (const k of Object.keys(n.attrs)) if (k.split(":").pop() === name) return n.attrs[k];
  return undefined;
}
export const val = (n) => attr(n, "val");

export function resolvePath(baseFile, target) {
  if (!target) return "";
  let t = target.split("#")[0];
  try { t = decodeURIComponent(t); } catch { /* keep literal */ }
  const parts = t.startsWith("/") ? [] : baseFile.split("/").slice(0, -1);
  for (const p of t.split("/")) {
    if (!p || p === ".") continue;
    if (p === "..") parts.pop();
    else parts.push(p);
  }
  return parts.join("/");
}

export function relationships(archive, file) {
  const parts = file.split("/");
  const name = parts.pop();
  const relFile = [...parts, "_rels", name + ".rels"].join("/");
  const map = new Map();
  for (const r of find(archive.xml(relFile), "Relationship")) {
    const external = r.attrs.TargetMode === "External";
    map.set(r.attrs.Id, {
      id: r.attrs.Id,
      type: (r.attrs.Type || "").split("/").pop(),
      target: external ? r.attrs.Target : resolvePath(file, r.attrs.Target),
      external,
    });
  }
  return map;
}
export const relByType = (map, type) => [...map.values()].find((r) => r.type === type);

export function safeURL(url, { image = false } = {}) {
  if (url == null) return "";
  const u = String(url).trim().replace(/[\u0000-\u001f\u007f]/g, "");
  if (!u) return "";
  if (image && /^data:image\/(png|jpe?g|gif|webp);base64,[a-z\d+/=]+$/i.test(u)) return u;
  const scheme = u.match(/^([a-z][a-z\d+.-]*):/i);
  if (scheme && !["http", "https", "mailto", "tel", ...(image ? [] : ["ftp"])].includes(scheme[1].toLowerCase())) return "";
  return u;
}
export function mdURL(url) {
  return url.replace(/ /g, "%20").replace(/\(/g, "%28").replace(/\)/g, "%29").replace(/</g, "%3C").replace(/>/g, "%3E").replace(/\n/g, "");
}
export function link(label, url) {
  const safe = safeURL(url);
  if (!safe) return label;
  const [, lead, core, trail] = label.match(/^(\s*)([\s\S]*?)(\s*)$/);
  if (!core) return "";
  return lead + "[" + core + "](" + mdURL(safe) + ")" + trail;
}
export function wrap(text, marker) {
  if (!text || !text.trim()) return text;
  const [, lead, core, trail] = text.match(/^(\s*)([\s\S]*?)(\s*)$/);
  return lead + marker + core + marker + trail;
}
export function escapeInline(s) {
  return s.replace(/([\\`*_[\]<])/g, "\\$1");
}
export function fence(text, lang = "") {
  const runs = text.match(/`+/g) || [];
  const len = Math.max(3, ...runs.map((r) => r.length + 1));
  const f = "`".repeat(len);
  return f + lang.replace(/[^\w+-]/g, "") + "\n" + text.replace(/\n$/, "") + "\n" + f;
}
export function inlineCode(text) {
  if (!text) return "";
  const runs = text.match(/`+/g) || [];
  const f = "`".repeat(Math.max(1, ...runs.map((r) => r.length + 1)));
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return f + pad + text + pad + f;
}
export function cellText(v) {
  return String(v ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/(?<!\\)\|/g, "\\|")
    .replace(/\n+/g, "<br>")
    .trim();
}
export function table(rows) {
  let data = rows.map((r) => Array.from(r || [], (c) => c ?? ""));
  while (data.length && data[0].every((c) => String(c).trim() === "")) data.shift();
  while (data.length && data[data.length - 1].every((c) => String(c).trim() === "")) data.pop();
  if (!data.length) return "";
  let start = 0;
  let end = data.reduce((m, r) => Math.max(m, r.length), 0);
  // Remove entirely empty outer columns, preserving inner column positions.
  while (start < end && data.every((r) => String(r[start] ?? "").trim() === "")) start++;
  while (end > start && data.every((r) => String(r[end - 1] ?? "").trim() === "")) end--;
  if (end <= start) return "";
  data = data.map((r) => Array.from({ length: end - start }, (_, i) => cellText(r[start + i])));
  const line = (r) => "| " + r.join(" | ") + " |";
  return [line(data[0]), line(data[0].map(() => "---")), ...data.slice(1).map(line)].join("\n");
}

/** Render a flat sequence of nested list items with valid Markdown indentation. */
export function renderList(items) {
  const lines = [];
  const stack = [];
  for (const item of items) {
    if (!item.text?.trim()) continue;
    const level = Math.max(0, Math.min(item.level || 0, 20));
    while (stack.length > 1 && stack[stack.length - 1].level > level) stack.pop();
    if (stack.length && stack[stack.length - 1].level > level) stack.pop();
    if (!stack.length) stack.push({ level, indent: 0, markerWidth: 0 });
    else if (level > stack[stack.length - 1].level) {
      const p = stack[stack.length - 1];
      stack.push({ level, indent: p.indent + p.markerWidth, markerWidth: 0 });
    }
    const top = stack[stack.length - 1];
    const marker = item.ordered ? (item.number || 1) + ". " : "- ";
    top.markerWidth = marker.length;
    const pad = " ".repeat(top.indent);
    const content = item.text.trim().split("\n");
    lines.push(pad + marker + content[0]);
    for (const c of content.slice(1)) lines.push(c.trim() ? pad + " ".repeat(marker.length) + c : "");
  }
  return lines.join("\n");
}

export function blocksToMarkdown(blocks) {
  const out = [];
  let list = [];
  const flush = () => { if (list.length) { out.push(renderList(list)); list = []; } };
  for (const b of blocks) {
    if (!b) continue;
    if (typeof b === "object") list.push(b);
    else { flush(); if (b.trim()) out.push(b.trim()); }
  }
  flush();
  return out.join("\n\n");
}

/** Merge adjacent runs with the same formatting. */
export function renderRuns(runs) {
  const merged = [];
  for (const r of runs) {
    if (!r?.text) continue;
    const prev = merged[merged.length - 1];
    if (!r.raw && prev && !prev.raw && !!prev.bold === !!r.bold && !!prev.italic === !!r.italic &&
        !!prev.strike === !!r.strike && !!prev.code === !!r.code) prev.text += r.text;
    else merged.push({ ...r });
  }
  return merged.map((r) => {
    if (r.raw) return r.text;
    let t = r.code ? inlineCode(r.text) : escapeInline(r.text);
    if (r.bold && r.italic) t = wrap(t, "***");
    else if (r.bold) t = wrap(t, "**");
    else if (r.italic) t = wrap(t, "*");
    if (r.strike) t = wrap(t, "~~");
    return t;
  }).join("");
}

export function safeFilename(name) {
  const clean = String(name || "document").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").replace(/^\.+/, "").trim();
  return (clean || "document").slice(0, 150);
}
export function markdownName(name) {
  return safeFilename(String(name).replace(/\.[^./\\]+$/, "")) + ".md";
}
export function uniqueNames(names) {
  const used = new Set();
  return names.map((name) => {
    let result = name;
    let i = 2;
    const m = name.match(/^(.*?)(\.[^.]+)$/);
    while (used.has(result.toLowerCase())) {
      result = m ? m[1] + "-" + i + m[2] : name + "-" + i;
      i++;
    }
    used.add(result.toLowerCase());
    return result;
  });
}
