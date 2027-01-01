/** Minimal single-page PDF (Helvetica + optional JPEG logo). No extra npm dependency. */

import { existsSync, readFileSync } from "fs";
import { join } from "path";

const LOGO_URL =
  "https://res.cloudinary.com/dcf3mojai/image/upload/f_jpg,b_white,w_420,q_auto:good/v1745574199/dream_drive-removebg-preview_x7duqr.jpg";

type JpegLogo = { bytes: Buffer; width: number; height: number; gray: boolean };

let logoCache: JpegLogo | null | undefined;

function pdfEscape(text: string) {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)")
    .replace(/[^\x20-\x7E]/g, "?");
}

function rs(paise: number) {
  return `Rs. ${(paise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2 })}`;
}

function jpegInfo(buf: Buffer): JpegLogo | null {
  if (buf.length < 20 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i < buf.length - 8) {
    if (buf[i] !== 0xff) {
      i += 1;
      continue;
    }
    const marker = buf[i + 1];
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    if (i + 3 >= buf.length) break;
    const len = buf.readUInt16BE(i + 2);
    if (len < 2) break;
    if (marker >= 0xc0 && marker <= 0xc3) {
      const height = buf.readUInt16BE(i + 5);
      const width = buf.readUInt16BE(i + 7);
      const components = buf[i + 9] || 3;
      if (width > 0 && height > 0) return { bytes: buf, width, height, gray: components === 1 };
      return null;
    }
    i += 2 + len;
  }
  return null;
}

function logoPaths() {
  return [
    join(__dirname, "..", "..", "..", "assets", "dream-drive-logo.jpg"),
    join(__dirname, "..", "..", "assets", "dream-drive-logo.jpg"),
    join(process.cwd(), "assets", "dream-drive-logo.jpg"),
    join(process.cwd(), "apps", "api", "assets", "dream-drive-logo.jpg"),
  ];
}

async function loadLogo(): Promise<JpegLogo | null> {
  if (logoCache !== undefined) return logoCache;
  for (const path of logoPaths()) {
    if (!existsSync(path)) continue;
    const info = jpegInfo(readFileSync(path));
    if (info) {
      logoCache = info;
      return info;
    }
  }
  try {
    const res = await fetch(LOGO_URL);
    if (res.ok) {
      const info = jpegInfo(Buffer.from(await res.arrayBuffer()));
      if (info) {
        logoCache = info;
        return info;
      }
    }
  } catch {
    /* Receipt still generates if the logo cannot be loaded. */
  }
  logoCache = null;
  return null;
}

export type InvoicePdfInput = {
  number: string;
  createdAt: Date;
  amountPaise: number;
  gstPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  supplierState: string;
  customerState: string;
  gstin?: string | null;
  lines: { label: string; amountPaise: number }[];
  booking?: {
    publicId?: string;
    rentalType?: string;
    startsAt?: Date | string | null;
    endsAt?: Date | string | null;
    customerName?: string | null;
    customerEmail?: string | null;
  } | null;
};

function when(value?: Date | string | null) {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
}

export async function buildInvoicePdf(inv: InvoicePdfInput): Promise<Buffer> {
  const logo = await loadLogo();
  const day = inv.createdAt.toLocaleDateString("en-IN");
  const rows: [string, string][] = [
    [`Invoice ${inv.number}`, `Date ${day}`],
    [`GSTIN ${inv.gstin || "Not marked"}`, ""],
    [`Booking ${inv.booking?.publicId ?? "-"}`, inv.booking?.rentalType?.replace(/_/g, " ") ?? ""],
    ...(inv.booking?.customerName ? [[`Customer ${inv.booking.customerName}`, inv.booking.customerEmail || ""] as [string, string]] : []),
    ...(inv.booking?.startsAt ? [[`Pickup ${when(inv.booking.startsAt)}`, inv.booking.endsAt ? `Return ${when(inv.booking.endsAt)}` : ""] as [string, string]] : []),
    [`Supplier state ${inv.supplierState}`, `Customer state ${inv.customerState}`],
    ["", ""],
    ["Item", "Amount"],
    ...inv.lines.map((l): [string, string] => [l.label, rs(l.amountPaise)]),
    ["", ""],
    ["GST total", rs(inv.gstPaise)],
    ["CGST", rs(inv.cgstPaise)],
    ["SGST", rs(inv.sgstPaise)],
    ["IGST", rs(inv.igstPaise)],
    ["Total (incl. GST)", rs(inv.amountPaise)],
  ];

  const logoW = logo ? 108 : 0;
  const logoH = logo ? Math.round((logo.height / logo.width) * logoW) : 0;
  const logoY = 842 - 36 - logoH;
  let y = logo ? logoY - 28 : 790;

  const ops: string[] = [];
  if (logo) {
    ops.push("q", `${logoW} 0 0 ${logoH} 50 ${logoY} cm`, "/Im0 Do", "Q");
  }
  ops.push("BT", "/F1 11 Tf", `1 0 0 1 ${logo ? 170 : 50} ${logo ? logoY + logoH - 22 : 800} Tm`, `(${pdfEscape("Dream Drive — Tax Invoice / Receipt")}) Tj`);
  ops.push("/F1 10 Tf");
  for (const [left, right] of rows) {
    y -= 16;
    if (y < 48) break;
    ops.push(`1 0 0 1 50 ${y} Tm (${pdfEscape(left.slice(0, 72))}) Tj`);
    if (right) ops.push(`1 0 0 1 360 ${y} Tm (${pdfEscape(right.slice(0, 40))}) Tj`);
  }
  ops.push("ET");
  const stream = Buffer.from(ops.join("\n"), "utf8");

  const objects: Buffer[] = [];
  const pushObj = (body: Buffer | string) => {
    objects.push(typeof body === "string" ? Buffer.from(body, "utf8") : body);
  };

  pushObj("<< /Type /Catalog /Pages 2 0 R >>");
  pushObj("<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  const resources = logo
    ? "<< /Font << /F1 5 0 R >> /XObject << /Im0 6 0 R >> >>"
    : "<< /Font << /F1 5 0 R >> >>";
  pushObj(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources ${resources} >>`);
  pushObj(Buffer.concat([Buffer.from(`<< /Length ${stream.length} >>\nstream\n`, "utf8"), stream, Buffer.from("\nendstream", "utf8")]));
  pushObj("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  if (logo) {
    const header = Buffer.from(
      `<< /Type /XObject /Subtype /Image /Width ${logo.width} /Height ${logo.height} /ColorSpace /${logo.gray ? "DeviceGray" : "DeviceRGB"} /BitsPerComponent 8 /Filter /DCTDecode /Length ${logo.bytes.length} >>\nstream\n`,
      "utf8"
    );
    pushObj(Buffer.concat([header, logo.bytes, Buffer.from("\nendstream", "utf8")]));
  }

  const chunks: Buffer[] = [Buffer.from("%PDF-1.4\n", "utf8")];
  const offsets = [0];
  let cursor = chunks[0].length;
  for (let i = 0; i < objects.length; i += 1) {
    offsets.push(cursor);
    const wrapped = Buffer.concat([
      Buffer.from(`${i + 1} 0 obj\n`, "utf8"),
      objects[i],
      Buffer.from("\nendobj\n", "utf8"),
    ]);
    chunks.push(wrapped);
    cursor += wrapped.length;
  }
  const xrefAt = cursor;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i += 1) {
    xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  xref += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF`;
  chunks.push(Buffer.from(xref, "utf8"));
  return Buffer.concat(chunks);
}
