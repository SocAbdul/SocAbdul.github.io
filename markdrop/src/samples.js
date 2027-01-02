
function pdf(pages) {
  const objects = [];
  const add = (s) => { objects.push(s); return objects.length; };
  add("<< /Type /Catalog /Pages 2 0 R >>");
  add("");
  const normal = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const bold = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>");
  const ids = pages.map((page, index) => {
    const rows = [[46, 755, 10, "Urban Gardens - Sample Field Guide", false], ...page, [290, 40, 10, "Page " + (index + 1), false]];
    const stream = rows.map(([x, y, size, text, strong]) =>
      "BT /" + (strong ? "F2" : "F1") + " " + size + " Tf " + x + " " + y + " Td (" + text.replace(/[\\()]/g, "\\$&") + ") Tj ET"
    ).join("\n");
    const content = add("<< /Length " + stream.length + " >>\nstream\n" + stream + "\nendstream");
    return add("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 " + normal + " 0 R /F2 " + bold + " 0 R >> >> /Contents " + content + " 0 R >>");
  });
  objects[1] = "<< /Type /Pages /Kids [" + ids.map((i) => i + " 0 R").join(" ") + "] /Count " + ids.length + " >>";
  let out = "%PDF-1.4\n";
  const offsets = objects.map((o, i) => { const offset = out.length; out += (i + 1) + " 0 obj\n" + o + "\nendobj\n"; return offset; });
  const xref = out.length;
  out += "xref\n0 " + (objects.length + 1) + "\n0000000000 65535 f \n";
  for (const o of offsets) out += String(o).padStart(10, "0") + " 00000 n \n";
  out += "trailer\n<< /Size " + (objects.length + 1) + " /Root 1 0 R >>\nstartxref\n" + xref + "\n%%EOF\n";
  return new File([out], "garden-field-guide.pdf", { type: "application/pdf" });
}

export function createSamples() {
  return [
    pdf([
      [
        [54, 704, 25, "A Field Guide to Urban Gardens", true],
        [54, 664, 12, "Small gardens turn unused city spaces into places where people", false],
        [54, 649, 12, "can grow food, meet their neighbors, and support local wildlife.", false],
        [54, 607, 17, "Getting started", true],
        [54, 577, 12, "- Observe how much sunlight the space receives", false],
        [54, 560, 12, "- Choose plants that suit the local climate", false],
        [54, 543, 12, "- Plan a simple way to collect and use rainwater", false],
        [54, 501, 17, "Caring for the soil", true],
        [54, 471, 12, "Healthy soil stores water and provides nutrients to plants.", false],
        [54, 456, 12, "Add compost regularly and cover bare ground with mulch to", false],
        [54, 441, 12, "reduce evaporation during warm summer weeks.", false],
      ],
      [
        [54, 704, 17, "Working together", true],
        [54, 674, 12, "1. Agree on a shared watering schedule", false],
        [54, 657, 12, "2. Record what you plant and when you harvest", false],
        [54, 615, 12, "This is an illustrative sample created for Markdrop.", false],
      ],
    ]),
    new File(["Plant,Sunlight,Watering\nTomato,Full sun,Regular\nBasil,Partial shade,Regular\nRosemary,Full sun,Occasional\n"], "planting-list.csv", { type: "text/csv" }),
    new File(['<!doctype html><html><head><title>Community notes</title></head><body><nav>Home</nav><main><h1>Community notes</h1><p>Bring <strong>seeds</strong> and <em>tools</em> to share.</p><ul><li>Saturday: planting</li><li>Sunday: seed swap</li></ul><p>Read more about <a href="https://commonmark.org/">Markdown</a>.</p></main></body></html>'], "community-notes.html", { type: "text/html" }),
  ];
}
