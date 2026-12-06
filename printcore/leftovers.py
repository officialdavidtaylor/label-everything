"""Render a Shortcut request onto a 2.125 by 1 inch Dymo label."""
import datetime
import textwrap


def render(payload, today=None):
    if not isinstance(payload, dict) or set(payload) - {"labelText", "dateDescriptor", "quantity", "date"}:
        raise ValueError("Expected labelText with optional quantity, dateDescriptor, and date")
    title = payload.get("labelText")
    descriptor = payload.get("dateDescriptor", "made:")
    copies = payload.get("quantity", 1)
    if not isinstance(title, str) or not 1 <= len(title.strip()) <= 80:
        raise ValueError("Use 1 to 80 characters for the label")
    if not isinstance(descriptor, str) or len(descriptor) > 20:
        raise ValueError("Use at most 20 characters for the date descriptor")
    if type(copies) is not int or not 1 <= copies <= 20:
        raise ValueError("Choose between 1 and 20 copies")

    if "date" in payload:
        label_date = payload["date"]
        try:
            if not isinstance(label_date, str) or datetime.date.fromisoformat(label_date).isoformat() != label_date:
                raise ValueError
        except ValueError as exc:
            raise ValueError("Use a date in YYYY-MM-DD format") from exc
    else:
        label_date = (today or datetime.date.today()).isoformat()

    title = " ".join(title.split())
    caption = f"{descriptor.strip() or 'made:'} {label_date}"
    # Courier's fixed 600-unit advance makes the fit calculation exact.
    for size in (14, 12, 10):
        lines = textwrap.wrap(title, width=int(139 / (0.6 * size)))
        if len(lines) * (size + 1) <= 47:
            break
    else:
        raise ValueError("Shorten the label text to fit the roll")

    def draw(text, size, y):
        try:
            encoded = text.encode("cp1252").hex()
        except UnicodeEncodeError as exc:
            raise ValueError("This template supports Western European text") from exc
        return f"BT /F1 {size} Tf 7 {y} Td <{encoded}> Tj ET\n".encode()

    caption_size = min(9, 138 / (0.6 * len(caption)))
    stream = b"".join(draw(line, size, 60 - i * (size + 1) - 5) for i, line in enumerate(lines))
    stream += draw(caption, round(caption_size, 2), 7)
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 153 72] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
        f"<< /Length {len(stream)} >>\nstream\n".encode() + stream + b"endstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>",
    ]
    pdf = bytearray(b"%PDF-1.4\n")
    offsets = []
    for i, obj in enumerate(objects, 1):
        offsets.append(len(pdf))
        pdf.extend(f"{i} 0 obj\n".encode() + obj + b"\nendobj\n")
    xref = len(pdf)
    pdf.extend(b"xref\n0 6\n0000000000 65535 f \n")
    for offset in offsets:
        pdf.extend(f"{offset:010d} 00000 n \n".encode())
    pdf.extend(f"trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode())
    return bytes(pdf), copies
