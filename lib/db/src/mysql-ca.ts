import { X509Certificate } from "node:crypto";

export class InvalidMysqlCaError extends Error {
  constructor() {
    super("GCP_MYSQL_SSL_CA must contain valid PEM certificate blocks.");
    this.name = "InvalidMysqlCaError";
  }
}
export function normalizeMysqlCa(value: string): string {
  const input = value.replaceAll("\\r\\n", "\n").replaceAll("\\n", "\n").trim();
  const pattern = /-----BEGIN CERTIFICATE-----([\s\S]*?)-----END CERTIFICATE-----/g;
  const blocks: string[] = [];
  let offset = 0;
  for (const match of input.matchAll(pattern)) {
    if (input.slice(offset, match.index).trim()) throw new InvalidMysqlCaError();
    const body = match[1].replace(/[ \r\n]/g, "");
    if (!body || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(body) ||
        Buffer.from(body, "base64").toString("base64") !== body) throw new InvalidMysqlCaError();
    const pem = ["-----BEGIN CERTIFICATE-----", ...body.match(/.{1,64}/g)!, "-----END CERTIFICATE-----"].join("\n");
    try { new X509Certificate(pem); } catch { throw new InvalidMysqlCaError(); }
    blocks.push(pem);
    offset = match.index + match[0].length;
  }
  if (!blocks.length || input.slice(offset).trim()) throw new InvalidMysqlCaError();
  return blocks.join("\n");
}
