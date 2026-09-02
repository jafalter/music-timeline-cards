// QR generation. See PLAN.md §9. Error-correction level Q for print robustness.
import QRCode from "qrcode";

// scale=14 -> ~300dpi at the 48mm print width used in templates/card.typ
// (print shops flag <225dpi as visibly soft; QR modules need crisp edges to scan).
export async function writeQrPng(url, outPath, { scale = 14, margin = 2 } = {}) {
  await QRCode.toFile(outPath, url, {
    errorCorrectionLevel: "Q",
    type: "png",
    margin, // quiet zone (modules)
    scale,
  });
  return outPath;
}
