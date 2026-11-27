import assert from "node:assert/strict";
import test from "node:test";
import { buildLessonMaterialPdf, materialPdfFilename } from "./portal-material";

test("renders lesson material as a readable PDF document", async () => {
  const pdf = await buildLessonMaterialPdf("Guia de integração", "Primeiros passos\n\nAcesse o portal e confira as orientações.");
  assert.equal(pdf.subarray(0, 5).toString("ascii"), "%PDF-");
  assert.ok(pdf.toString("latin1").includes("%%EOF"));
});

test("keeps PDF filename safe and with a single extension", () => {
  assert.equal(materialPdfFilename("Guia da equipe.pdf"), "Guia-da-equipe.pdf");
  assert.equal(materialPdfFilename(""), "material.pdf");
});
