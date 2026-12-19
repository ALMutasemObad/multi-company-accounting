import PDFDocument from "pdfkit";
import type { BarcodeLabelSize } from "./barcode-label-settings.js";
import {
  arabicFont,
  barcodeViewBox,
  CompactLabelTooWideError,
  drawBarcodePaths,
  LABEL_SIZE_PT,
  marginPt,
  PIXELS_PER_INCH,
  rtlSafeArabicDigits,
} from "./compact-barcode-label-pdf.js";

const ARABIC = /[\p{Script=Arabic}\u0660-\u0669]/u;

/**
 * The Arabic font subset has no Latin letters, digits or punctuation, and
 * PDFKit has no font fallback, so a name such as "طابعة HP-2" is drawn as
 * runs: Arabic runs in the Arabic font, everything else in Helvetica. In an
 * Arabic line the runs go right to left; Latin text keeps its own order.
 */
export function labelTextRuns(value: string) {
  const text = value.replace(/\s+/gu, " ").trim();
  if (!ARABIC.test(text)) return [{ text, arabic: false }];
  // Western digits inside Arabic words print as Arabic-Indic digits, as on the
  // inventory label; the shared fix keeps their order after RTL shaping.
  const runs: { text: string; arabic: boolean }[] = [];
  let strong: "arabic" | "latin" = "arabic";
  for (const char of text) {
    let arabic: boolean;
    if (char === " ") arabic = runs.at(-1)?.arabic ?? true;
    else if (ARABIC.test(char)) { arabic = true; strong = "arabic"; }
    else if (/\p{L}/u.test(char)) { arabic = false; strong = "latin"; }
    // A digit belongs to the words before it: "الدور 3" is Arabic, "HP-2" is Latin.
    else if (/[0-9]/u.test(char)) arabic = strong === "arabic";
    // The Arabic font has no punctuation, so a mark is always drawn in Helvetica.
    else arabic = false;
    const last = runs.at(-1);
    if (last && last.arabic === arabic) last.text += char;
    else runs.push({ text: char, arabic });
  }
  // A space where two runs meet stands alone: inside a run it would land on
  // the wrong side once the runs are laid out right to left.
  const split = runs.flatMap((run) => {
    const [, before = "", body = "", after = ""] = run.text.match(/^( *)(.*?)( *)$/u) ?? [];
    return [
      ...(before ? [{ text: " ", arabic: false }] : []),
      ...(body ? [{ text: run.arabic ? rtlSafeArabicDigits(body) : body, arabic: run.arabic }] : []),
      ...(after ? [{ text: " ", arabic: false }] : []),
    ];
  }).filter((run, index, all) => run.text !== " " || all[index - 1]?.text !== " ");
  return split.reverse();
}

function drawCentredLine(
  pdf: PDFKit.PDFDocument,
  value: string,
  y: number,
  pageWidth: number,
  fontSize: number,
  height: number,
) {
  const runs = labelTextRuns(value);
  const available = pageWidth - 2 * marginPt;
  const measure = (size: number) => runs.map((run) => pdf.font(run.arabic ? "Arabic" : "Helvetica").fontSize(size)
    .widthOfString(run.text, run.arabic ? { features: ["rtla"] } : {}));
  let size = fontSize;
  let widths = measure(size);
  // Shrink a long name before cutting it; a cut name still shows its start.
  while (widths.reduce((sum, width) => sum + width, 0) > available && size > fontSize * 0.7) {
    size -= 0.5;
    widths = measure(size);
  }
  let x = marginPt + Math.max(0, (available - widths.reduce((sum, width) => sum + width, 0)) / 2);
  const right = marginPt + available;
  runs.forEach((run, index) => {
    const width = Math.min(widths[index]!, right - x);
    if (width <= 0) return;
    // One alphabetic baseline for both fonts; their ascents differ.
    pdf.font(run.arabic ? "Arabic" : "Helvetica").fontSize(size).fillColor("#111111").text(run.text, x, y + size * 0.95, {
      width,
      height,
      baseline: "alphabetic",
      lineBreak: false,
      ellipsis: width < widths[index]!,
      ...(run.arabic ? { features: ["rtla"] as PDFKit.Mixins.OpenTypeFeatures[] } : {}),
    });
    x += width;
  });
}

export type FixedAssetLabel = {
  /** CODE 128 SVG of the asset code from the shared 203-DPI renderer. */
  svg: string;
  name: string;
  /** Where the asset sits, printed small under the name; null prints nothing. */
  detail: string | null;
};

/**
 * ADR-039: one label per page on the company's thermal label size. The asset
 * name heads the label, its location follows, and the barcode keeps its
 * 203-DPI module widths; only its height shrinks when the text needs room.
 */
export function renderFixedAssetLabelsPdf(input: {
  labels: readonly FixedAssetLabel[];
  labelSize: BarcodeLabelSize;
}): Promise<Buffer> {
  if (!input.labels.length) return Promise.reject(new Error("NO_LABELS"));
  const [pageWidth, pageHeight] = LABEL_SIZE_PT[input.labelSize];
  const large = input.labelSize === "75x50";
  const nameSize = large ? 11 : 8.5;
  const nameHeight = large ? 15 : 11;
  const detailSize = large ? 8 : 6;
  const detailHeight = large ? 11 : 9;
  const layouts = input.labels.map((label) => {
    const { pixelsWide, pixelsHigh } = barcodeViewBox(label.svg);
    const widthPt = pixelsWide * 72 / PIXELS_PER_INCH;
    const heightPt = pixelsHigh * 72 / PIXELS_PER_INCH;
    const detail = label.detail?.trim() || null;
    const barcodeY = 3 + nameHeight + (detail ? detailHeight : 0);
    const availableHeightPt = pageHeight - marginPt - barcodeY;
    if (widthPt > pageWidth - 2 * marginPt || availableHeightPt <= 0) throw new CompactLabelTooWideError();
    return {
      label,
      detail,
      widthPt,
      barcodeY,
      heightScale: Math.min(1, availableHeightPt / heightPt),
    };
  });
  return new Promise((resolve, reject) => {
    const pdf = new PDFDocument({
      size: [pageWidth, pageHeight],
      margin: 0,
      autoFirstPage: false,
      info: { Title: `Fixed asset labels ${input.labelSize} mm` },
    });
    const chunks: Buffer[] = [];
    pdf.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    pdf.on("error", reject);
    pdf.on("end", () => resolve(Buffer.concat(chunks)));
    pdf.registerFont("Arabic", arabicFont);
    for (const layout of layouts) {
      pdf.addPage({ size: [pageWidth, pageHeight], margin: 0 });
      drawCentredLine(pdf, layout.label.name, 3, pageWidth, nameSize, nameHeight);
      if (layout.detail) drawCentredLine(pdf, layout.detail, 3 + nameHeight, pageWidth, detailSize, detailHeight);
      pdf.save().translate((pageWidth - layout.widthPt) / 2, layout.barcodeY)
        .scale(72 / PIXELS_PER_INCH, layout.heightScale * 72 / PIXELS_PER_INCH);
      drawBarcodePaths(pdf, layout.label.svg);
      pdf.restore();
    }
    pdf.end();
  });
}
