
import { ACCEPT, DEFAULT_OPTIONS, parseFile, renderDocument, combineDocuments, clipboardInput, classifyText } from "./convert.js";
import { estimateTokens, countWords, chunkDocument, toJSONL, validateChunkOptions } from "./text.js";
import { makeZip, markdownName, safeFilename, uniqueNames } from "./util.js";
import { renderMarkdown } from "./render.js";
import { createSamples } from "./samples.js";

const $ = (id) => document.getElementById(id);
const state = {
  items: [], selected: null, combined: false, tab: "preview",
  options: { ...DEFAULT_OPTIONS, cleanPlainText: false },
  combinedEdit: null, nextId: 1,
};
let queue = Promise.resolve();
let toastTimer;
let richPaste = null;

const formatNumber = (n) => n.toLocaleString("en-US");
function formatBytes(n) {
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  return (n / 1024 / 1024).toFixed(1) + " MB";
}
function toast(message) {
  clearTimeout(toastTimer);
  $("toast").textContent = message;
  $("toast").classList.add("show");
  toastTimer = setTimeout(() => { $("toast").classList.remove("show"); $("toast").textContent = ""; }, 3500);
}
function doneItems() { return state.items.filter((i) => i.status === "done" && i.output); }

function outputFor(item) {
  if (item.edited === undefined) return item.output;
  return {
    ...item.output, markdown: item.edited,
    sections: [{ text: item.edited, meta: {} }],
  };
}
function currentDocs() {
  const docs = doneItems();
  if (state.combined) return docs;
  const item = state.items.find((i) => i.id === state.selected);
  return item?.status === "done" && item.output ? [item] : [];
}
function currentView() {
  if (state.combined) {
    const docs = doneItems().map(outputFor);
    return { markdown: state.combinedEdit ?? combineDocuments(docs), edited: state.combinedEdit !== null, available: docs.length > 0, name: "markdrop-combined.md" };
  }
  const item = state.items.find((i) => i.id === state.selected);
  if (item?.status === "done") return { markdown: outputFor(item).markdown, edited: item.edited !== undefined, available: true, name: markdownName(item.name) };
  return { markdown: "", edited: false, available: false, name: "document.md" };
}

function chunkDocs() {
  if (state.combined && state.combinedEdit !== null) {
    return [{ name: "markdrop-combined.md", format: "md", markdown: state.combinedEdit, sections: [{ text: state.combinedEdit, meta: {} }] }];
  }
  return currentDocs().map(outputFor);
}
function chunkOptions() {
  const size = $("chunk-size").value === "" ? NaN : Number($("chunk-size").value);
  const overlap = $("chunk-overlap").value === "" ? NaN : Number($("chunk-overlap").value);
  validateChunkOptions(size, overlap);
  return { size, overlap, splitHeadings: $("split-headings").checked };
}

function download(data, name, type) {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = name;
  document.body.appendChild(a);
  a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function fileType(name) {
  const ext = name.includes(".") ? name.split(".").pop().toLowerCase() : "";
  if (ext === "pdf") return "pdf";
  if (["xlsx", "xls", "csv", "tsv", "ods", "xlsm", "xlsb"].includes(ext)) return "sheet";
  if (["ppt", "pptx"].includes(ext)) return "slide";
  if (["doc", "docx"].includes(ext)) return "word";
  return "other";
}

function renderFiles() {
  const focused = document.activeElement?.closest?.("[data-focus]")?.dataset.focus;
  const list = $("file-list");
  list.replaceChildren();
  for (const item of state.items) {
    const li = document.createElement("li");
    li.className = "file-item" + (state.selected === item.id && !state.combined ? " selected" : "");
    const select = document.createElement("button");
    select.type = "button";
    select.className = "file-select";
    select.dataset.focus = "select-" + item.id;
    if (state.selected === item.id && !state.combined) select.setAttribute("aria-current", "true");
    const badge = document.createElement("span");
    badge.className = "file-badge " + fileType(item.name);
    badge.setAttribute("aria-hidden", "true");
    badge.textContent = (item.name.includes(".") ? item.name.split(".").pop() : "file").slice(0, 4).toUpperCase();
    const info = document.createElement("span");
    info.className = "file-info";
    const name = document.createElement("span");
    name.className = "file-name"; name.textContent = item.name; name.title = item.name;
    const detail = document.createElement("span");
    detail.className = "file-detail" + (item.status === "error" ? " error-text" : "");
    if (item.status === "done") detail.textContent = formatBytes(item.size) + " · ~" + formatNumber(estimateTokens(outputFor(item).markdown)) + " tokens";
    else if (item.status === "error") detail.textContent = item.error;
    else detail.textContent = item.progress || "Waiting…";
    info.append(name, detail);
    select.append(badge, info);
    select.addEventListener("click", () => {
      state.selected = item.id;
      state.combined = false;
      $("combine").checked = false;
      render();
    });
    const remove = document.createElement("button");
    remove.type = "button"; remove.className = "file-remove";
    remove.dataset.focus = "remove-" + item.id;
    remove.setAttribute("aria-label", "Remove " + item.name);
    remove.title = "Remove file";
    remove.textContent = "×";
    remove.addEventListener("click", () => {
      const index = state.items.indexOf(item);
      state.items = state.items.filter((i) => i !== item);
      state.combinedEdit = null;
      if (state.selected === item.id) state.selected = (state.items[index] || state.items[index - 1] || null)?.id ?? null;
      if (!state.items.length) { state.combined = false; $("combine").checked = false; }
      render();
      const next = state.items[Math.min(index, state.items.length - 1)];
      if (next) list.querySelector('[data-focus="select-' + next.id + '"]')?.focus();
      else $("choose-btn").focus();
    });
    li.append(select, remove);
    list.appendChild(li);
  }
  $("file-count").textContent = state.items.length;
  $("files-empty").hidden = state.items.length > 0;
  $("clear-btn").disabled = !state.items.length;
  document.body.classList.toggle("has-files", state.items.length > 0);
  if (focused) list.querySelector('[data-focus="' + focused + '"]')?.focus({ preventScroll: true });
}

function locationLabel(c) {
  const parts = [c.source];
  if (c.page) parts.push("Page " + c.page + (c.page_end && c.page_end !== c.page ? "–" + c.page_end : ""));
  if (c.slide) parts.push("Slide " + c.slide);
  if (c.sheet) parts.push("Sheet: " + c.sheet);
  if (c.chapter) parts.push("Chapter " + c.chapter);
  return parts.join(" · ");
}

function renderChunks() {
  const error = $("chunk-error");
  error.hidden = true;
  $("chunk-list").replaceChildren();
  try {
    const opts = chunkOptions();
    const chunks = chunkDocs().flatMap((d) => chunkDocument(d, opts));
    $("chunk-summary").textContent = chunks.length + (chunks.length === 1 ? " chunk" : " chunks");
    $("chunks-current").disabled = !chunks.length;
    $("chunks-all").disabled = !doneItems().length;
    const max = 100;
    for (const c of chunks.slice(0, max)) {
      const details = document.createElement("details");
      details.className = "chunk";
      const summary = document.createElement("summary");
      const title = document.createElement("span");
      title.className = "chunk-title";
      title.textContent = "#" + (c.index + 1) + "  " + (c.heading || c.text.split("\n")[0].slice(0, 70));
      const meta = document.createElement("span");
      meta.className = "chunk-meta";
      meta.textContent = locationLabel(c) + " · ~" + formatNumber(c.token_estimate) + " tokens";
      const label = document.createElement("span");
      label.className = "chunk-label";
      label.append(title, meta);
      summary.appendChild(label);
      const pre = document.createElement("pre");
      pre.textContent = c.text;
      details.append(summary, pre);
      $("chunk-list").appendChild(details);
    }
    if (chunks.length > max) {
      const p = document.createElement("p"); p.className = "hint";
      p.textContent = "Showing the first " + max + " chunks. Downloads include every chunk.";
      $("chunk-list").appendChild(p);
    }
  } catch (e) {
    error.textContent = e.message;
    error.hidden = false;
    $("chunk-summary").textContent = "";
    $("chunks-current").disabled = true;
    $("chunks-all").disabled = true;
  }
}

function updateStats(md) {
  $("stat-tokens").textContent = formatNumber(estimateTokens(md));
  $("stat-words").textContent = formatNumber(countWords(md));
  $("stat-chars").textContent = formatNumber(md.length);
}

function render() {
  renderFiles();
  const view = currentView();
  const selected = state.items.find((i) => i.id === state.selected);
  $("output-title").textContent = state.combined ? "All files combined" : selected?.name || "Your converted document";
  $("copy-btn").disabled = !view.available || !view.markdown;
  $("download-btn").disabled = !view.available || !view.markdown;
  $("zip-btn").disabled = !doneItems().length;
  updateStats(view.markdown);

  for (const t of ["preview", "raw", "chunks"]) {
    const active = state.tab === t;
    $("tab-" + t).setAttribute("aria-selected", String(active));
    $("tab-" + t).tabIndex = active ? 0 : -1;
    $("panel-" + t).hidden = !active || !view.available;
  }
  $("output-empty").hidden = view.available && !!view.markdown;
  if (!view.available) {
    const emptyTitle = $("output-empty").querySelector("h3");
    const emptyText = $("output-empty").querySelector("p");
    if (selected && !state.combined && selected.status === "error") {
      emptyTitle.textContent = "Couldn't convert this file";
      emptyText.textContent = selected.error;
    } else if (selected && !state.combined && selected.status !== "done") {
      emptyTitle.textContent = "Converting on your device…";
      emptyText.textContent = selected.progress || "Preparing your document.";
    } else {
      emptyTitle.textContent = "A cleaner way to feed your AI";
      emptyText.textContent = "Headings, lists, and tables stay intact. The clutter stays behind.";
    }
    $("empty-sample").hidden = !!selected;
  } else if (!view.markdown) {
    $("output-empty").querySelector("h3").textContent = "No readable text";
    $("output-empty").querySelector("p").textContent = "This document doesn't contain text that Markdrop can extract.";
    $("empty-sample").hidden = true;
    // Allow the user to still edit empty raw output.
    if (state.tab === "raw") {
      $("output-empty").hidden = true;
      $("panel-raw").hidden = false;
    }
  }

  const warnings = [];
  for (const item of currentDocs()) for (const w of item.output.warnings || []) warnings.push((state.combined ? item.name + ": " : "") + w);
  if (state.combined) {
    const failed = state.items.filter((i) => i.status === "error").length;
    if (failed) warnings.push(failed + " file" + (failed === 1 ? " was" : "s were") + " excluded because conversion failed.");
    if (state.combinedEdit !== null) warnings.push("RAG chunks from this edited combined document use the combined document as their source; original page metadata is unavailable.");
    else if (doneItems().some((i) => i.edited !== undefined)) warnings.push("RAG chunks from manually edited files do not include original page metadata.");
  } else if (selected?.edited !== undefined) warnings.push("RAG chunks from manually edited files do not include original page metadata.");
  $("warnings").replaceChildren(...warnings.map((w) => { const p = document.createElement("p"); p.textContent = w; return p; }));
  $("warnings").hidden = !warnings.length;
  $("edit-notice").hidden = !view.edited;

  if (view.available) {
    if (state.tab === "preview") renderMarkdown(view.markdown, $("panel-preview"));
    if (state.tab === "raw") $("raw-output").value = view.markdown;
    if (state.tab === "chunks") renderChunks();
  }
}

function addFiles(files) {
  const added = [];
  for (const file of files) {
    const isInput = !(file instanceof Blob);
    const size = isInput ? new TextEncoder().encode(file.text || "").length : file.size;
    const item = { id: state.nextId++, name: file.name || "document.txt", size, status: "queued", progress: "Waiting…" };
    state.items.push(item);
    added.push(item);
    queue = queue.then(async () => {
      if (!state.items.includes(item)) return;
      item.status = "processing";
      item.progress = "Converting…";
      renderFiles();
      await new Promise((r) => setTimeout(r, 0));
      try {
        item.doc = await parseFile(file, {
          onProgress(page, total) {
            item.progress = "Reading page " + page + " of " + total;
            if (page === 1 || page % 10 === 0) renderFiles();
          },
        });
        item.output = renderDocument(item.doc, state.options);
        item.status = "done";
      } catch (e) {
        item.status = "error";
        item.error = e?.message || "Unknown conversion error.";
      }
      if (state.items.includes(item)) {
        state.combinedEdit = null;
        render();
      }
    });
  }
  if (added.length) {
    if (state.selected === null || !state.items.length) state.selected = added[0].id;
    else if (!state.combined && added.length && state.items.find((i) => i.id === state.selected)?.status === "error") state.selected = added[0].id;
    render();
    queue = queue.then(() => {
      const existing = added.filter((i) => state.items.includes(i));
      const ok = existing.filter((i) => i.status === "done").length;
      const failed = existing.filter((i) => i.status === "error").length;
      if (existing.length) toast(ok + " file" + (ok === 1 ? "" : "s") + " converted" + (failed ? " · " + failed + " failed" : ""));
    });
  }
}

function pastedName(input, name) {
  if (!name?.trim()) {
    // Give repeated pasted documents distinct names.
    const base = "pasted-content";
    const ext = input.format === "html" ? "html" : input.format;
    let candidate = base + "." + ext, n = 2;
    while (state.items.some((i) => i.name === candidate)) candidate = base + "-" + n++ + "." + ext;
    return { ...input, name: candidate };
  }
  const clean = safeFilename(name.trim()).replace(new RegExp("\\." + input.format + "$", "i"), "");
  return { ...input, name: clean + "." + input.format };
}

function ingestClipboard(data) {
  const files = [...(data.files || [])];
  let html = "", text = "";
  try {
    html = data.getData ? data.getData("text/html") : data.html || "";
    text = data.getData ? data.getData("text/plain") : data.text || "";
  } catch { /* unavailable clipboard type */ }
  const result = clipboardInput({ files, html, text });
  if (result.files?.length) addFiles(result.files);
  else if (result.paste) addFiles([pastedName(result.paste)]);
  else { toast("The clipboard doesn't contain files or text."); return; }
}

async function readEntry(entry) {
  if (!entry) return [];
  if (entry.isFile) {
    return await new Promise((resolve, reject) => entry.file((f) => resolve([f]), reject));
  }
  if (entry.isDirectory) {
    const reader = entry.createReader();
    const children = [];
    while (true) {
      const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
      if (!batch.length) break;
      children.push(...batch);
    }
    const files = [];
    for (const child of children) {
      if (child.name.startsWith(".")) continue;
      files.push(...await readEntry(child));
    }
    return files;
  }
  return [];
}

$("file-input").accept = ACCEPT;
$("choose-btn").addEventListener("click", () => $("file-input").click());
$("file-input").addEventListener("change", () => {
  addFiles([...$("file-input").files]);
  $("file-input").value = "";
});
const samples = () => addFiles(createSamples());
$("sample-btn").addEventListener("click", samples);
$("empty-sample").addEventListener("click", samples);

let dragDepth = 0;
const isFileDrag = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
window.addEventListener("dragenter", (e) => {
  if (!isFileDrag(e)) return;
  e.preventDefault(); dragDepth++;
  $("drag-overlay").hidden = false;
  $("dropzone").classList.add("dragging");
});
window.addEventListener("dragover", (e) => {
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
});
window.addEventListener("dragleave", (e) => {
  if (!isFileDrag(e)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) { $("drag-overlay").hidden = true; $("dropzone").classList.remove("dragging"); }
});
window.addEventListener("drop", async (e) => {
  dragDepth = 0;
  $("drag-overlay").hidden = true;
  $("dropzone").classList.remove("dragging");
  const dt = e.dataTransfer;
  if (!dt) return;
  if (!isFileDrag(e) && e.target.closest?.("input, textarea, [contenteditable=true]")) return;
  e.preventDefault();
  try {
    const entries = [...(dt.items || [])].filter((i) => i.kind === "file").map((i) => i.webkitGetAsEntry?.() || null);
    const direct = [...dt.files];
    let files = [];
    if (entries.length && entries.every(Boolean)) {
      for (const entry of entries) files.push(...await readEntry(entry));
    } else files = direct;
    if (files.length) addFiles(files);
    else {
      const html = dt.getData("text/html"), text = dt.getData("text/plain");
      if (html || text) ingestClipboard({ html, text });
    }
  } catch (e) { toast("Could not read the dropped files: " + e.message); }
});

document.addEventListener("paste", (e) => {
  if ($("paste-dialog").open) return;
  const editable = e.target.closest?.("textarea, input, [contenteditable=true]");
  const files = [...(e.clipboardData?.files || [])];
  if (editable && !files.length) return;
  if (!e.clipboardData) return;
  e.preventDefault();
  ingestClipboard(e.clipboardData);
});

function openPaste() {
  richPaste = null;
  $("paste-form").reset();
  $("paste-error").hidden = true;
  $("paste-dialog").showModal();
  $("paste-text").focus();
}
$("paste-btn").addEventListener("click", openPaste);
for (const id of ["paste-close", "paste-cancel"]) $(id).addEventListener("click", () => $("paste-dialog").close());
$("paste-text").addEventListener("paste", (e) => {
  const files = [...(e.clipboardData?.files || [])];
  if (files.length) {
    e.preventDefault(); addFiles(files); $("paste-dialog").close(); return;
  }
  const html = e.clipboardData?.getData("text/html") || "";
  const text = e.clipboardData?.getData("text/plain") || "";
  const area = $("paste-text");
  if (html && !area.value) {
    e.preventDefault();
    area.value = text || html;
    richPaste = { html, visible: area.value };
  } else richPaste = null;
});
$("paste-text").addEventListener("input", () => {
  if (richPaste && $("paste-text").value !== richPaste.visible) richPaste = null;
});
$("paste-clipboard").addEventListener("click", async () => {
  try {
    if (navigator.clipboard?.read) {
      const items = await navigator.clipboard.read();
      const files = [];
      for (const item of items) {
        const fileType = item.types.find((t) => !t.startsWith("text/") && (t === "application/pdf" || t.startsWith("application/")));
        if (fileType) continue;
        const html = item.types.includes("text/html") ? await (await item.getType("text/html")).text() : "";
        const text = item.types.includes("text/plain") ? await (await item.getType("text/plain")).text() : "";
        if (html || text) {
          $("paste-text").value = text || html;
          richPaste = html ? { html, visible: $("paste-text").value } : null;
          return;
        }
      }
      if (files.length) addFiles(files);
    }
    const text = await navigator.clipboard.readText();
    $("paste-text").value = text;
    richPaste = null;
  } catch {
    $("paste-error").textContent = "Clipboard access is unavailable. Focus the content field and paste using your keyboard.";
    $("paste-error").hidden = false;
  }
});
$("paste-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const text = $("paste-text").value;
  if (!text.trim()) {
    $("paste-error").textContent = "Paste or type some content first.";
    $("paste-error").hidden = false;
    $("paste-text").focus();
    return;
  }
  const format = $("paste-format").value;
  let input;
  if (richPaste && (format === "auto" || format === "html")) input = classifyText(richPaste.html, "html");
  else if (format === "csv" || format === "tsv") input = { name: "pasted-content." + format, text, format };
  else input = classifyText(text, format);
  addFiles([pastedName(input, $("paste-name").value)]);
  $("paste-dialog").close();
});

function confirmDiscard() {
  const edited = state.combinedEdit !== null || state.items.some((i) => i.edited !== undefined);
  return !edited || window.confirm("Discard your manual edits?");
}
$("clear-btn").addEventListener("click", () => {
  if (!confirmDiscard()) return;
  state.items = []; state.selected = null; state.combined = false; state.combinedEdit = null;
  $("combine").checked = false;
  render();
});
$("combine").addEventListener("change", () => {
  state.combined = $("combine").checked;
  if (!state.combined && !state.selected) state.selected = state.items[0]?.id ?? null;
  render();
});

function syncSettings() {
  for (const input of document.querySelectorAll("[data-option]")) input.checked = !!state.options[input.dataset.option];
}
function reconvert() {
  for (const item of doneItems()) {
    try { item.output = renderDocument(item.doc, state.options); }
    catch (e) { item.status = "error"; item.error = e.message; }
  }
  try { localStorage.setItem("markdrop-options", JSON.stringify(state.options)); } catch {}
  render();
}
for (const input of document.querySelectorAll("[data-option]")) {
  input.addEventListener("change", () => {
    state.options[input.dataset.option] = input.checked;
    reconvert();
  });
}
$("reset-settings").addEventListener("click", () => {
  state.options = { ...DEFAULT_OPTIONS, cleanPlainText: false };
  syncSettings(); reconvert();
});
try {
  const saved = JSON.parse(localStorage.getItem("markdrop-options") || "{}");
  for (const key of Object.keys(state.options)) if (typeof saved?.[key] === "boolean") state.options[key] = saved[key];
} catch {}
syncSettings();

const tabs = ["preview", "raw", "chunks"];
function setTab(tab, focus = false) {
  state.tab = tab;
  render();
  if (focus) $("tab-" + tab).focus();
}
tabs.forEach((tab, index) => {
  $("tab-" + tab).addEventListener("click", () => setTab(tab));
  $("tab-" + tab).addEventListener("keydown", (e) => {
    let next = null;
    if (e.key === "ArrowRight") next = tabs[(index + 1) % tabs.length];
    if (e.key === "ArrowLeft") next = tabs[(index + tabs.length - 1) % tabs.length];
    if (e.key === "Home") next = tabs[0];
    if (e.key === "End") next = tabs[tabs.length - 1];
    if (next) { e.preventDefault(); setTab(next, true); }
  });
});

$("raw-output").addEventListener("input", () => {
  const value = $("raw-output").value;
  if (state.combined) state.combinedEdit = value;
  else {
    const item = state.items.find((i) => i.id === state.selected);
    if (item) item.edited = value;
  }
  $("edit-notice").hidden = false;
  $("copy-btn").disabled = !value;
  $("download-btn").disabled = !value;
  updateStats(value);
});
$("reset-edit").addEventListener("click", () => {
  if (state.combined) state.combinedEdit = null;
  else {
    const item = state.items.find((i) => i.id === state.selected);
    if (item) delete item.edited;
  }
  render();
});

async function copyCurrent() {
  const view = currentView();
  if (!view.available || !view.markdown) return;
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(view.markdown);
    else throw new Error("fallback");
    toast("Markdown copied to clipboard");
  } catch {
    const active = document.activeElement;
    const area = document.createElement("textarea");
    area.value = view.markdown; area.className = "copy-fallback";
    document.body.appendChild(area); area.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch {}
    area.remove(); active?.focus();
    toast(ok ? "Markdown copied to clipboard" : "Copy failed. Open the Markdown tab and copy the text manually.");
  }
}
$("copy-btn").addEventListener("click", copyCurrent);
$("download-btn").addEventListener("click", () => {
  const v = currentView();
  if (v.available) download(v.markdown, v.name, "text/markdown;charset=utf-8");
});
$("zip-btn").addEventListener("click", () => {
  try {
    const docs = doneItems();
    if (!docs.length) return;
    const names = uniqueNames(docs.map((d) => markdownName(d.name)));
    const entries = docs.map((d, i) => [names[i], outputFor(d).markdown]);
    if (state.combined) {
      const [name] = uniqueNames([...names, "markdrop-combined.md"]).slice(-1);
      entries.push([name, currentView().markdown]);
    }
    download(makeZip(entries), "markdrop-markdown.zip", "application/zip");
    toast("ZIP download ready");
  } catch (e) { toast("Could not create ZIP: " + e.message); }
});

for (const id of ["chunk-size", "chunk-overlap", "split-headings"]) $(id).addEventListener("input", renderChunks);
function exportChunks(all) {
  try {
    const opts = chunkOptions();
    const chunks = (all ? doneItems().map(outputFor) : chunkDocs()).flatMap((d) => chunkDocument(d, opts));
    if (!chunks.length) return;
    const name = all ? "markdrop-chunks.jsonl" : currentView().name.replace(/\.md$/, "") + ".chunks.jsonl";
    download(toJSONL(chunks), name, "application/x-ndjson;charset=utf-8");
  } catch (e) { toast(e.message); }
}
$("chunks-current").addEventListener("click", () => exportChunks(false));
$("chunks-all").addEventListener("click", () => exportChunks(true));

function updateThemeButton() {
  const dark = document.documentElement.dataset.theme === "dark";
  $("theme-btn").setAttribute("aria-label", dark ? "Switch to light theme" : "Switch to dark theme");
  $("theme-btn").title = dark ? "Switch to light theme" : "Switch to dark theme";
}
$("theme-btn").addEventListener("click", () => {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem("markdrop-theme", next); } catch {}
  updateThemeButton();
});
updateThemeButton();

const mac = /Mac|iPhone|iPad/.test(navigator.platform);
if (mac) $("paste-key").textContent = "⌘";
document.addEventListener("keydown", (e) => {
  const mod = mac ? e.metaKey : e.ctrlKey;
  if (!mod || $("paste-dialog").open) return;
  if (e.key.toLowerCase() === "o") { e.preventDefault(); $("file-input").click(); }
  if (e.key.toLowerCase() === "s") {
    e.preventDefault();
    if (!$("download-btn").disabled) $("download-btn").click();
  }
});
$("choose-btn").title = "Choose files (" + (mac ? "⌘" : "Ctrl") + "+O)";
$("download-btn").title = "Download Markdown (" + (mac ? "⌘" : "Ctrl") + "+S)";

let installEvent = null;
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault(); installEvent = e; $("install-btn").hidden = false;
});
$("install-btn").addEventListener("click", async () => {
  if (!installEvent) return;
  await installEvent.prompt();
  await installEvent.userChoice;
  installEvent = null; $("install-btn").hidden = true;
});
window.addEventListener("appinstalled", () => { $("install-btn").hidden = true; });

function connection() {
  if (!navigator.onLine) $("status-text").textContent = "Offline · ready to convert";
  else if (navigator.serviceWorker?.controller) $("status-text").textContent = "Available offline";
  else $("status-text").textContent = "Private by design";
}
window.addEventListener("online", connection);
window.addEventListener("offline", connection);
connection();

if ("serviceWorker" in navigator && window.isSecureContext) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").then(() => navigator.serviceWorker.ready).then(connection).catch(() => {
      $("status-text").textContent = "Private by design";
    });
    navigator.serviceWorker.addEventListener("controllerchange", connection);
  });
}
render();
