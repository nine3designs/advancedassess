type Any = any;

// Renders the invoice DOM node to a crisp image and saves it as a real A4 PDF file
// (no print dialog, no browser headers/footers, never splits across pages).
// The node is cloned into a fixed-width off-screen holder so the capture is
// identical no matter the viewport or on-screen zoom.
const CAPTURE_CSS = `
  .pdf-cap { min-height: 0 !important; }
  .pdf-cap .mt-12 { margin-top: 1.25rem !important; }
  .pdf-cap .mt-10 { margin-top: 1.25rem !important; }
  .pdf-cap .pt-10 { padding-top: 1.75rem !important; }
  .pdf-cap .pt-9 { padding-top: 1.5rem !important; }
`;

const HOLDER_CSS = "position:fixed;left:-99999px;top:0;width:820px;background:#ffffff;z-index:-1;";

// IMPORTANT: never pass a fixed `width` to html2canvas here. If the page (or an
// ancestor) carries a CSS `zoom` — browser page zoom, a zoomed wrapper — the
// clone lays out wider than 820px while the canvas stays 820px, and everything
// on the right (client name, amounts, grand total) gets sliced off. Letting the
// canvas follow the element's own bounds keeps the whole invoice intact at any
// zoom level; the holder still pins the layout to 820px.
const CAPTURE_OPTS = { scale: 2, backgroundColor: "#ffffff", useCORS: true, logging: false, scrollX: 0, scrollY: 0, windowWidth: 820 } as Any;

async function captureNode(node: HTMLElement, extraCss = "") {
  const [{ default: html2canvas }] = await Promise.all([import("html2canvas-pro")]);
  const holder = document.createElement("div");
  holder.style.cssText = HOLDER_CSS;
  const clone = node.cloneNode(true) as HTMLElement;
  clone.classList.add("pdf-cap");
  const style = document.createElement("style");
  style.textContent = CAPTURE_CSS + extraCss;
  holder.appendChild(style);
  holder.appendChild(clone);
  document.body.appendChild(holder);
  try {
    // fonts + branding images must be settled or the capture can shift/crop
    if ((document as Any).fonts?.ready) { try { await (document as Any).fonts.ready; } catch { /* ignore */ } }
    const imgs = Array.from(holder.querySelectorAll("img"));
    await Promise.all(imgs.map((img) => (img.complete ? Promise.resolve() : new Promise<void>((res) => { img.onload = () => res(); img.onerror = () => res(); }))));
    return await html2canvas(holder, CAPTURE_OPTS);
  } finally {
    holder.remove();
  }
}

export async function downloadInvoicePdf(node: HTMLElement | null, filename: string) {
  if (!node) throw new Error("Invoice not on screen yet · open it first.");
  const [{ jsPDF }] = await Promise.all([import("jspdf")]);
  const canvas = await captureNode(node);
  const img = canvas.toDataURL("image/png");
  const pdf = new jsPDF({ unit: "mm", format: "a4", orientation: "portrait", compress: true });
  const pageW = 210, margin = 6;
  const maxW = pageW - margin * 2, maxH = 297 - margin * 2;
  const aspect = canvas.height / canvas.width;
  let w = maxW, h = maxW * aspect;
  if (h > maxH) { h = maxH; w = maxH / aspect; }
  if (w > maxW) { w = maxW; h = maxW / aspect; }
  pdf.addImage(img, "PNG", (pageW - w) / 2, margin, w, h, undefined, "FAST");
  pdf.save(filename);
}

// Renders a notes/letterhead DOM node into a real multi-page A4 PDF
export async function downloadNotesPdf(node: HTMLElement | null, filename: string) {
  if (!node) throw new Error("Notes sheet not on screen.");
  const [{ jsPDF }] = await Promise.all([import("jspdf")]);
  const canvas = await captureNode(node);
  const pdf = new jsPDF({ unit: "mm", format: "a4", orientation: "portrait", compress: true });
  const pageW = 210, margin = 6;
  const maxW = pageW - margin * 2, maxH = 297 - margin * 2;
  const pxPerMm = canvas.width / maxW;
  const pageHpx = Math.floor(maxH * pxPerMm);
  let y = 0, page = 0;
  while (y < canvas.height - 2) {
    const h = Math.min(pageHpx, canvas.height - y);
    const tmp = document.createElement("canvas");
    tmp.width = canvas.width; tmp.height = h;
    const ctx = tmp.getContext("2d");
    if (ctx) { ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, tmp.width, tmp.height); ctx.drawImage(canvas, 0, y, canvas.width, h, 0, 0, canvas.width, h); }
    if (page > 0) pdf.addPage();
    pdf.addImage(tmp.toDataURL("image/png"), "PNG", margin, margin, maxW, h / pxPerMm, undefined, "FAST");
    y += h; page++;
    if (page > 20) break;
  }
  pdf.save(filename);
}
