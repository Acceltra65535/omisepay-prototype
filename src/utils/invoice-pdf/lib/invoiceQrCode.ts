import { create } from "qrcode";
import bwipjs from "bwip-js/node";

export interface BarcodeVector {
  viewBox: string;
  path: string;
}

export interface InvoiceBarcodeSet {
  qrCode: BarcodeVector | null;
  pdf417Code: BarcodeVector | null;
}

const createPdf417Vector = (payload: string): BarcodeVector => {
  const svg = bwipjs.toSVG({
    bcid: "pdf417",
    text: payload,
    includetext: false,
    scaleX: 1,
    scaleY: 1,
    padding: 2,
  });
  const viewBox = svg.match(/\bviewBox="([^"]+)"/)?.[1];
  const path = svg.match(/<path\b[^>]*\bd="([^"]+)"/)?.[1];

  if (!viewBox || !path) {
    throw new Error("PDF417 encoder returned an invalid SVG.");
  }

  return { viewBox, path };
};

export const createInvoiceBarcodeSet = ({
  customerNumber,
  orderNumber,
  currency,
}: {
  customerNumber?: string | null;
  orderNumber?: string | null;
  currency?: string | null;
}): InvoiceBarcodeSet => {
  const payload = JSON.stringify({
    "customer#": customerNumber ?? "",
    "order#": orderNumber ?? "",
    currency: currency ?? "",
  });
  let qrCode: BarcodeVector | null = null;
  try {
    const modules = create(payload).modules;
    const quietZone = 4;
    const path: string[] = [];

    for (let row = 0; row < modules.size; row++) {
      for (let column = 0; column < modules.size; column++) {
        if (modules.get(row, column)) {
          path.push(`M${column + quietZone} ${row + quietZone}h1v1h-1z`);
        }
      }
    }

    const viewBoxSize = modules.size + quietZone * 2;
    qrCode = {
      viewBox: `0 0 ${viewBoxSize} ${viewBoxSize}`,
      path: path.join(""),
    };
  } catch {
    qrCode = null;
  }

  let pdf417Code: BarcodeVector | null = null;
  try {
    pdf417Code = createPdf417Vector(payload);
  } catch {
    pdf417Code = null;
  }

  return {
    qrCode,
    pdf417Code,
  };
};
