import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PDFDocument, PDFString, StandardFonts, rgb } from "pdf-lib";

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
  return renderCertificate(certificate);
}

const templateFile = path.join(path.dirname(fileURLToPath(import.meta.url)), "assets", "one-certificate-template.pdf");
const certificateDate = (value: Date) =>
  new Intl.DateTimeFormat("pt-BR", { dateStyle: "long", timeZone: "America/Sao_Paulo" }).format(value);

async function renderCertificate(certificate: CertificatePdfData): Promise<Buffer> {
  const template = await readFile(templateFile);
  const document = await PDFDocument.load(template);
  const page = document.getPages()[0];
  if (!page) throw new Error("The certificate template must contain a page.");

  document.setTitle(`Certificado ONE · ${certificate.training}`);
  document.setAuthor("ONE · Portal de treinamentos");
  const regular = await document.embedFont(StandardFonts.Helvetica);
  const bold = await document.embedFont(StandardFonts.HelveticaBold);
  const pageHeight = page.getHeight();
  const valueX = 535;
  const maxValueWidth = page.getWidth() - valueX - 28;
  const white = rgb(1, 1, 1);
  const addValue = (text: string, baselineFromTop: number, font = regular, maxSize = 14) => {
    let size = maxSize;
    while (size > 7 && font.widthOfTextAtSize(text, size) > maxValueWidth) size -= 0.5;
    page.drawText(text, {
      x: valueX,
      y: pageHeight - baselineFromTop,
      size,
      font,
      color: white,
      maxWidth: maxValueWidth,
    });
  };

  // Baselines align with the labels already printed in the supplied landscape template.
  addValue(certificate.recipient, 332.58, bold, 15);
  addValue(certificate.training, 358.09, regular, 13.5);
  addValue(certificate.duration, 383.6, regular, 13.5);
  addValue(certificateDate(certificate.issuedAt), 409.11, regular, 13.5);

  const footer = `Código ${certificate.id} · Verificação ${certificate.verificationUrl}`;
  const footerSize = 6;
  const footerWidth = regular.widthOfTextAtSize(footer, footerSize);
  const footerX = Math.max(18, (page.getWidth() - footerWidth) / 2);
  const footerY = 13;
  page.drawText(footer, {
    x: footerX,
    y: footerY,
    size: footerSize,
    font: regular,
    color: rgb(0.31, 0.36, 0.42),
  });
  const annotation = document.context.obj({
    Type: "Annot",
    Subtype: "Link",
    Rect: [footerX, footerY - 1, footerX + footerWidth, footerY + footerSize + 2],
    Border: [0, 0, 0],
    A: {
      Type: "Action",
      S: "URI",
      URI: PDFString.of(certificate.verificationUrl),
    },
  });
  page.node.addAnnot(document.context.register(annotation));
  return Buffer.from(await document.save({ useObjectStreams: false }));
}
