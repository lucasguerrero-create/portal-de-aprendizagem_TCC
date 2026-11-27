import PDFDocument from "pdfkit";

function pdfSafeText(value: string) {
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/[–—]/g, "-")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/•/g, "-")
    .replace(/[^\x09\x0A\x0D\x20-\xFF]/g, " ");
}

export function materialPdfFilename(title: string) {
  const base = title.trim().replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^-+|-+$/g, "") || "material";
  return `${base.replace(/\.pdf$/i, "")}.pdf`;
}

export function buildLessonMaterialPdf(title: string, body: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const document = new PDFDocument({
      size: "A4",
      margin: 54,
      info: { Title: pdfSafeText(title), Author: "ONE · Portal de treinamentos" },
    });
    const chunks: Buffer[] = [];
    document.on("data", chunk => chunks.push(Buffer.from(chunk)));
    document.on("end", () => resolve(Buffer.concat(chunks)));
    document.on("error", reject);

    const width = document.page.width - document.page.margins.left - document.page.margins.right;
    document.font("Helvetica-Bold").fontSize(9).fillColor("#0056b3")
      .text("ONE · PORTAL DE TREINAMENTOS", { width });
    document.moveDown(1.2);
    document.font("Helvetica-Bold").fontSize(20).fillColor("#17324d")
      .text(pdfSafeText(title), { width });
    document.moveDown(0.8);
    document.moveTo(document.page.margins.left, document.y)
      .lineTo(document.page.width - document.page.margins.right, document.y)
      .lineWidth(1).strokeColor("#d4dde6").stroke();
    document.moveDown(1);
    document.font("Helvetica").fontSize(11).fillColor("#1f2937")
      .text(pdfSafeText(body), { width, lineGap: 5, paragraphGap: 8 });
    document.end();
  });
}
