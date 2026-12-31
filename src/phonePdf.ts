import { loadPdfJs } from "obsidian";

interface PdfPage {
  getViewport(options: { scale: number }): { width: number; height: number };
  render(options: { canvasContext: CanvasRenderingContext2D; viewport: unknown }): { promise: Promise<void> };
}
interface PdfDocument {
  numPages: number;
  getPage(page: number): Promise<PdfPage>;
}

// Phones show only the first page of a PDF in a frame, or none, so each page is drawn here. A page is
// drawn when it scrolls into view: a long document would not fit in the memory of a phone.
export async function renderPdfPages(parent: HTMLElement, data: ArrayBuffer): Promise<void> {
  const pdfjs = (await loadPdfJs()) as { getDocument(options: { data: Uint8Array }): { promise: Promise<PdfDocument> } };
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(data) }).promise;
  const pages = parent.createDiv({ cls: "gdab-phone-pdf" });
  const first = (await pdf.getPage(1)).getViewport({ scale: 1 });
  const watcher = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      const slot = target as HTMLElement;
      if (!isIntersecting) {
        slot.empty();
      } else if (!slot.hasChildNodes()) {
        void drawPage(pdf, Number(slot.dataset.page), slot);
      }
    }
  }, { root: pages, rootMargin: "100% 0px" });
  for (let page = 1; page <= pdf.numPages; page += 1) {
    const slot = pages.createDiv({ cls: "gdab-phone-pdf-page", attr: { "data-page": String(page) } });
    slot.style.aspectRatio = `${first.width} / ${first.height}`;
    watcher.observe(slot);
  }
}

async function drawPage(pdf: PdfDocument, number: number, slot: HTMLElement): Promise<void> {
  const canvas = slot.createEl("canvas");
  const page = await pdf.getPage(number);
  const natural = page.getViewport({ scale: 1 });
  slot.style.aspectRatio = `${natural.width} / ${natural.height}`;
  const scale = (slot.clientWidth / natural.width) * Math.min(window.devicePixelRatio, 2);
  const viewport = page.getViewport({ scale });
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  const canvasContext = canvas.getContext("2d");
  if (canvasContext) {
    await page.render({ canvasContext, viewport }).promise;
  }
}
