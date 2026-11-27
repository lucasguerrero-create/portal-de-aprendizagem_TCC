import PDFDocument from "pdfkit";

type CertificatePdfData = {
  id: string;
  recipient: string;
  training: string;
  duration: string;
  issuedAt: Date;
  verificationUrl: string;
};

export function portalPublicBaseUrl(value = process.env["PORTAL_PUBLIC_URL"]) {
  if (!value) throw new Error("PORTAL_PUBLIC_URL must be configured before issuing PDF certificates.");
  const parsed = new URL(value);
  if (parsed.protocol !== "https:" || parsed.username || parsed.password)
    throw new Error("PORTAL_PUBLIC_URL must be an HTTPS origin.");
  return parsed.origin;
}

export function certificateVerificationUrl(id: string, baseUrl = portalPublicBaseUrl()) {
  return new URL(`/verify/${encodeURIComponent(id)}`, baseUrl).toString();
}

export function buildCertificatePdf(certificate: CertificatePdfData): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const document = new PDFDocument({ size: "A4", margin: 54, info: { Title: `Certificado ONE · ${certificate.training}`, Author: "ONE · Portal de treinamentos" } });
    const chunks: Buffer[] = [];
    document.on("data", chunk => chunks.push(Buffer.from(chunk)));
    document.on("end", () => resolve(Buffer.concat(chunks)));
    document.on("error", reject);

    document.rect(42, 42, 511, 758).lineWidth(2).strokeColor("#d4dde6").stroke();
    document.moveTo(60, 60).lineTo(535, 60).lineWidth(1).strokeColor("#0056b3").stroke();
    document.font("Helvetica-Bold").fontSize(15).fillColor("#0056b3").text("ONE · PORTAL DE TREINAMENTOS", 72, 115, { align: "center" });
    document.font("Helvetica").fontSize(12).fillColor("#52606d").text("CERTIFICADO DE CONCLUSÃO", 72, 190, { align: "center", characterSpacing: 1.4 });
    document.fontSize(15).fillColor("#1f2937").text("Certificamos que", 72, 260, { align: "center" });
    document.font("Helvetica-Bold").fontSize(27).fillColor("#17324d").text(certificate.recipient, 72, 298, { align: "center" });
    document.moveTo(145, 344).lineTo(450, 344).lineWidth(0.7).strokeColor("#cfd5db").stroke();
    document.font("Helvetica").fontSize(14).fillColor("#1f2937").text("concluiu o treinamento", 72, 382, { align: "center" });
    document.font("Helvetica-Bold").fontSize(20).fillColor("#0056b3").text(certificate.training, 90, 420, { align: "center", width: 415 });
    document.font("Helvetica").fontSize(12).fillColor("#52606d").text(`Carga horária: ${certificate.duration}`, 72, 500, { align: "center" });
    document.text(`Emitido em: ${new Intl.DateTimeFormat("pt-BR", { dateStyle: "long", timeZone: "America/Sao_Paulo" }).format(certificate.issuedAt)}`, { align: "center" });
    document.font("Helvetica-Bold").fontSize(10).fillColor("#1f2937").text(`Identificador único: ${certificate.id}`, 72, 620, { align: "center" });
    document.font("Helvetica").fontSize(9).fillColor("#52606d").text("Verificação pública:", 72, 642, { align: "center" });
    document.fontSize(8).fillColor("#0056b3").text(certificate.verificationUrl, 48, 658, {
      align: "center", width: 500, link: certificate.verificationUrl, underline: true,
    });
    document.moveTo(60, 780).lineTo(535, 780).lineWidth(1).strokeColor("#0056b3").stroke();
    document.end();
  });
}
