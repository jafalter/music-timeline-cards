// Stage 5 — Render duplex PDF via Typst. See PLAN.md §2 (Stage 5), §9.
//
// Generates one QR PNG per card (<DATA>/qr/<id>.png, encoding the resolved
// YouTube URL), fills templates/card.typ's CARDS placeholder with the real
// card data, writes the result to ROOT/cards[-<edition>].typ (git-ignored),
// then shells out to the `typst` CLI to compile the matching .pdf.
//
// NOTE: card ids are reassigned on every full selection rebuild, so
// <DATA>/qr/ must be deleted when the selection is rebuilt — otherwise
// generateQrCodes() reuses the stale same-named PNGs of the previous run.
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { DATA, ROOT, TEMPLATES, ensureDir, readJSON } from "./lib/paths.mjs";
import { writeQrPng } from "./lib/qr.mjs";
import { resolveBinary } from "./lib/bin.mjs";

const execFileAsync = promisify(execFile);
const SELECTION_PATH = path.join(DATA, "selection.json");
const QR_DIR = path.join(DATA, "qr");

// Typst string-literal escaping (double-quoted strings: backslash then quote).
function typstStr(s) {
  return String(s ?? "").replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

async function generateQrCodes(selection) {
  ensureDir(QR_DIR);
  let generated = 0;
  for (const entry of selection) {
    if (!entry.url) continue;
    const outPath = path.join(QR_DIR, `${entry.id}.png`);
    if (fs.existsSync(outPath)) continue;
    await writeQrPng(entry.url, outPath);
    generated++;
  }
  return generated;
}

// Every referenced QR must exist in THIS edition's QR dir. Without this, a
// wrong relative path still compiles (typst resolves whatever file sits at
// that path) and produces a printable deck of wrong links.
function assertQrFilesPresent(selection) {
  const missing = selection.filter((e) => e.url && !fs.existsSync(path.join(QR_DIR, `${e.id}.png`)));
  if (missing.length) {
    throw new Error(
      `${missing.length} card(s) have no QR PNG in ${path.relative(ROOT, QR_DIR)} — refusing to render a deck ` +
        `with unresolved QR paths.`,
    );
  }
}

function buildCardsTypst(selection) {
  const entries = selection
    .filter((e) => e.url)
    .map((e) => {
      // Must be derived from QR_DIR, not a hardcoded "data/qr" — with an
      // edition-namespaced DATA those differ, and because Edition 1's data/qr/
      // holds same-named <id>.png files, a hardcoded path silently compiles a
      // deck whose every QR points at the WRONG edition's song.
      const qrRel = path.relative(ROOT, path.join(QR_DIR, `${e.id}.png`)).replace(/\\/g, "/");
      return (
        `  (id: ${e.id}, year: "${typstStr(e.year)}", artist: "${typstStr(e.artist)}", ` +
        `title: "${typstStr(e.title)}", qr: "${qrRel}"),`
      );
    });
  return `#let cards = (\n${entries.join("\n")}\n)`;
}

async function writeCardsTyp(selection, typPath) {
  const template = fs.readFileSync(path.join(TEMPLATES, "card.typ"), "utf8");
  const cardsBlock = buildCardsTypst(selection);
  const placeholderRe = /^#let cards = \(\).*$/m;
  if (!placeholderRe.test(template)) {
    throw new Error("templates/card.typ: CARDS placeholder not found — did the template change shape?");
  }
  const filled = template.replace(placeholderRe, cardsBlock);
  fs.writeFileSync(typPath, filled, "utf8");
  return typPath;
}

async function compilePdf(typPath, pdfPath) {
  const typst = await resolveBinary("typst");
  if (!typst) {
    const pdfName = path.basename(pdfPath);
    console.warn(
      `[05_render] typst CLI not found on PATH — ${path.basename(typPath)} was written but not compiled. ` +
        `Install typst (https://typst.app) and run: typst compile ${path.basename(typPath)} ${pdfName}`,
    );
    return false;
  }
  await execFileAsync(typst, ["compile", typPath, pdfPath], { cwd: ROOT, timeout: 120000 });
  return true;
}

async function main() {
  if (!fs.existsSync(SELECTION_PATH)) {
    console.error("[05_render] data/selection.json not found — run stages 3-4 first.");
    process.exit(1);
  }
  const selection = readJSON(SELECTION_PATH);
  const withUrl = selection.filter((e) => e.url).length;
  if (withUrl < selection.length) {
    console.warn(
      `[05_render] ${selection.length - withUrl}/${selection.length} row(s) have no resolved URL yet ` +
        `(run stage 4) — rendering the ${withUrl} that do.`,
    );
  }

  console.log("[05_render] generating QR codes...");
  const generated = await generateQrCodes(selection);
  console.log(`[05_render] QR codes: ${generated} generated, ${withUrl - generated} already cached.`);
  assertQrFilesPresent(selection);

  const editionName = process.env.EDITION_NAME;
  const outBase = editionName ? `cards-${editionName}` : "cards";
  const typPath = path.join(ROOT, `${outBase}.typ`);
  const pdfPath = path.join(ROOT, `${outBase}.pdf`);

  console.log(`[05_render] writing ${outBase}.typ...`);
  await writeCardsTyp(selection, typPath);

  console.log("[05_render] compiling PDF via typst...");
  const compiled = await compilePdf(typPath, pdfPath);
  if (compiled) {
    console.log(`[05_render] done — ${outBase}.pdf compiled (${withUrl} cards).`);
  } else {
    console.log(`[05_render] ${outBase}.typ written (${withUrl} cards) — compile manually once typst is installed.`);
  }
}

main().catch((e) => {
  console.error("[05_render] fatal:", e.message);
  process.exit(1);
});
