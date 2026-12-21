import { qrOptions, editorDesign } from "./qr-design";
import { qrLabel } from "./qr-content";
import { zipStore } from "./zip";

function safeFileName(value, fallback) {
  return (
    String(value || fallback)
      .normalize("NFKC")
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/[. ]+$/g, "") || fallback
  );
}

function measureLabelWidth(text, fontSize) {
  try {
    const ctx = document.createElement("canvas").getContext("2d");
    if (ctx) {
      ctx.font = `500 ${fontSize}px Arial, Helvetica, sans-serif`;
      const width = ctx.measureText(text).width;
      if (Number.isFinite(width) && width > 0) return width;
    }
  } catch {}
  return text.length * fontSize * 0.56;
}

function labelLayout(label, width, size) {
  let text = String(label || "").trim();
  if (!text) return null;
  const side = Math.round(size * 0.06);
  const paddingX = Math.round(size * 0.06);
  const height = Math.round(size * 0.14);
  const gap = Math.round(size * 0.045);
  const bottom = Math.round(size * 0.035);
  const maxPillWidth = Math.max(size * 0.3, width - 2 * side);
  const maxTextWidth = Math.max(1, maxPillWidth - 2 * paddingX);
  let fontSize = Math.round(size * 0.058);
  let textWidth = measureLabelWidth(text, fontSize);
  if (textWidth > maxTextWidth) {
    fontSize = Math.max(
      Math.round(size * 0.032),
      Math.floor((fontSize * maxTextWidth) / textWidth),
    );
    textWidth = measureLabelWidth(text, fontSize);
  }
  if (textWidth > maxTextWidth) {
    let clipped = text;
    while (
      clipped.length > 1 &&
      measureLabelWidth(`${clipped}…`, fontSize) > maxTextWidth
    )
      clipped = clipped.slice(0, -1);
    text = clipped.length < text.length ? `${clipped}…` : clipped;
    textWidth = measureLabelWidth(text, fontSize);
  }
  return {
    text,
    height,
    gap,
    bottom,
    fontSize,
    pillWidth: Math.min(maxPillWidth, Math.ceil(textWidth + 2 * paddingX)),
    radius: Math.round(size * 0.035),
  };
}

function qrDimensions(design, size, label = "") {
  const d = editorDesign(design);
  const framed = d.selectedFrame !== "none";
  const pad = framed ? Math.round(size * 0.04) : 0;
  const hasFrameText =
    framed && !["simple", "rounded", "shadow"].includes(d.selectedFrame);
  const width = size + 2 * pad;
  const baseHeight = width + (hasFrameText ? Math.round(size * 0.14) : 0);
  const layout = labelLayout(label, width, size);
  return {
    width,
    height: baseHeight + (layout ? layout.gap + layout.height + layout.bottom : 0),
    baseHeight,
    layout,
  };
}

function concatBytes(parts) {
  const output = new Uint8Array(
    parts.reduce((total, part) => total + part.length, 0),
  );
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

async function jpegToPdf(jpeg, imageWidth, imageHeight) {
  const encoder = new TextEncoder();
  const pageWidth = 595;
  const pageHeight = 842;
  const scale = Math.min(
    (pageWidth - 72) / imageWidth,
    (pageHeight - 72) / imageHeight,
  );
  const drawWidth = imageWidth * scale;
  const drawHeight = imageHeight * scale;
  const x = (pageWidth - drawWidth) / 2;
  const y = (pageHeight - drawHeight) / 2;
  const content = encoder.encode(
    `q\n${drawWidth} 0 0 ${drawHeight} ${x} ${y} cm\n/Im0 Do\nQ\n`,
  );
  const image = new Uint8Array(await jpeg.arrayBuffer());
  const imageObject = concatBytes([
    encoder.encode(
      `4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${imageWidth} /Height ${imageHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${image.length} >>\nstream\n`,
    ),
    image,
    encoder.encode("\nendstream\nendobj\n"),
  ]);
  const objects = [
    encoder.encode("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n"),
    encoder.encode("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n"),
    encoder.encode(
      `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>\nendobj\n`,
    ),
    imageObject,
    concatBytes([
      encoder.encode(
        `5 0 obj\n<< /Length ${content.length} >>\nstream\n`,
      ),
      content,
      encoder.encode("endstream\nendobj\n"),
    ]),
  ];

  const parts = [new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])];
  const offsets = [0];
  let length = parts[0].length;
  for (const object of objects) {
    offsets.push(length);
    parts.push(object);
    length += object.length;
  }
  const xrefOffset = length;
  const xref = encoder.encode(
    `xref\n0 6\n0000000000 65535 f \n${offsets
      .slice(1)
      .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
      .join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`,
  );
  parts.push(xref);
  return new Blob(parts, { type: "application/pdf" });
}

export async function createQrBlob({
  data,
  design,
  label = "",
  extension = "png",
  size = 1000,
}) {
  const { default: QR } = await import("qr-code-styling");
  const d = editorDesign(design);
  const qr = new QR(qrOptions(data, design, size));
  const raw = await qr.getRawData("svg");
  const source = await raw.text();
  const doc = new DOMParser().parseFromString(source, "image/svg+xml");
  const ns = "http://www.w3.org/2000/svg";
  const outer = document.createElementNS(ns, "svg");
  const dimensions = qrDimensions(design, size, label);
  const { width, height } = dimensions;
  const framed = d.selectedFrame !== "none";
  const pad = framed ? Math.round(size * 0.04) : 0;
  const text =
    framed && !["simple", "rounded", "shadow"].includes(d.selectedFrame);
  const footer = text ? Math.round(size * 0.14) : 0;
  outer.setAttribute("xmlns", ns);
  outer.setAttribute("width", width);
  outer.setAttribute("height", height);
  outer.setAttribute("viewBox", `0 0 ${width} ${height}`);
  if (framed) {
    const rect = document.createElementNS(ns, "rect");
    rect.setAttribute("width", width);
    rect.setAttribute("height", height);
    rect.setAttribute(
      "rx",
      ["rounded", "badge"].includes(d.selectedFrame)
        ? size * 0.1
        : size * 0.025,
    );
    rect.setAttribute("fill", d.frameColor || "#000000");
    outer.append(rect);
  }
  const inner = doc.documentElement;
  inner.setAttribute("x", pad);
  inner.setAttribute("y", pad);
  outer.append(document.importNode(inner, true));
  if (text) {
    const label = document.createElementNS(ns, "text");
    label.setAttribute("x", width / 2);
    label.setAttribute("y", width + footer * 0.58);
    label.setAttribute("text-anchor", "middle");
    label.setAttribute("fill", "white");
    label.setAttribute("font-family", "Arial, sans-serif");
    label.setAttribute("font-weight", "bold");
    label.setAttribute(
      "font-size",
      Math.min(
        size * 0.055,
        (size * 1.5) / Math.max((d.frameText || "Scan me!").length, 1),
      ),
    );
    label.textContent = d.frameText || "Scan me!";
    outer.append(label);
  }
  if (dimensions.layout) {
    const layout = dimensions.layout;
    const pillTop = dimensions.baseHeight + layout.gap;
    const pillX = (width - layout.pillWidth) / 2;
    const filterId = "qr-label-shadow";
    const defs = document.createElementNS(ns, "defs");
    const filter = document.createElementNS(ns, "filter");
    filter.setAttribute("id", filterId);
    filter.setAttribute("x", "-20%");
    filter.setAttribute("y", "-20%");
    filter.setAttribute("width", "140%");
    filter.setAttribute("height", "160%");
    const shadow = document.createElementNS(ns, "feDropShadow");
    shadow.setAttribute("dx", "0");
    shadow.setAttribute("dy", String(Math.max(1, Math.round(size * 0.006))));
    shadow.setAttribute("stdDeviation", String(Math.round(size * 0.008)));
    shadow.setAttribute("flood-color", "#0f172a");
    shadow.setAttribute("flood-opacity", "0.18");
    filter.append(shadow);
    defs.append(filter);
    outer.append(defs);
    const pill = document.createElementNS(ns, "rect");
    pill.setAttribute("x", String(pillX));
    pill.setAttribute("y", String(pillTop));
    pill.setAttribute("width", String(layout.pillWidth));
    pill.setAttribute("height", String(layout.height));
    pill.setAttribute("rx", String(layout.radius));
    pill.setAttribute("ry", String(layout.radius));
    pill.setAttribute("fill", "#ffffff");
    pill.setAttribute("stroke", "#dbe3ec");
    pill.setAttribute("stroke-width", String(Math.max(1, Math.round(size * 0.003))));
    pill.setAttribute("filter", `url(#${filterId})`);
    outer.append(pill);
    const caption = document.createElementNS(ns, "text");
    caption.setAttribute("x", String(width / 2));
    caption.setAttribute(
      "y",
      String(pillTop + layout.height / 2 + layout.fontSize * 0.34),
    );
    caption.setAttribute("text-anchor", "middle");
    caption.setAttribute("fill", "#374151");
    caption.setAttribute("font-family", "Arial, Helvetica, sans-serif");
    caption.setAttribute("font-weight", "500");
    caption.setAttribute("font-size", String(layout.fontSize));
    caption.textContent = layout.text;
    outer.append(caption);
  }
  const svg = new Blob([new XMLSerializer().serializeToString(outer)], {
    type: "image/svg+xml",
  });
  let blob = svg;
  if (extension !== "svg") {
    const sourceUrl = URL.createObjectURL(svg);
    try {
      const image = new Image();
      image.src = sourceUrl;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (extension === "jpg") {
        ctx.fillStyle = "white";
        ctx.fillRect(0, 0, width, height);
      }
      ctx.drawImage(image, 0, 0);
      blob = await new Promise((resolve, reject) =>
        canvas.toBlob(
          (b) =>
            b ? resolve(b) : reject(new Error("Could not export image.")),
          extension === "jpg" ? "image/jpeg" : "image/png",
          0.95,
        ),
      );
    } finally {
      URL.revokeObjectURL(sourceUrl);
    }
  }
  return blob;
}

export async function downloadQr({ name, extension = "png", ...options }) {
  let blob;
  if (extension === "pdf") {
    const dimensions = qrDimensions(
      options.design,
      options.size || 1000,
      options.label || "",
    );
    const jpeg = await createQrBlob({ ...options, extension: "jpg" });
    blob = await jpegToPdf(jpeg, dimensions.width, dimensions.height);
  } else {
    blob = await createQrBlob({ ...options, extension });
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${(name || "qr-code")
    .replace(/[^a-z0-9]+/gi, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase()}-qr.${extension}`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function downloadQrFolder({ codes, folderName, dataFor }) {
  const usedNames = new Set();
  const entries = [];

  for (let index = 0; index < codes.length; index++) {
    const code = codes[index];
    const baseName = safeFileName(code.name, `QR ${index + 1}`);
    let fileName = baseName;
    let suffix = 2;
    while (usedNames.has(`${fileName.toLowerCase()}.png`))
      fileName = `${baseName} (${suffix++})`;
    usedNames.add(`${fileName.toLowerCase()}.png`);

    const blob = await createQrBlob({
      data: dataFor(code),
      design: code.design,
      label: qrLabel(code.type, code.content),
      size: 1000,
    });
    entries.push({ name: `${fileName}.png`, blob });
  }

  const archive = await zipStore(entries);
  const url = URL.createObjectURL(archive);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${safeFileName(folderName, "folder")}-qr-codes.zip`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
