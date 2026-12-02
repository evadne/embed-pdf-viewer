"""Generate a linearised PDF with a light first page and independently addressed image pages."""
import argparse
from pathlib import Path
import random
import subprocess
import tempfile

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("output", type=Path)
parser.add_argument("--image-pages", type=int, default=32, help="4 MiB of image samples per page")
args = parser.parse_args()
if args.image_pages < 1:
    parser.error("--image-pages must be positive")
if args.output.exists():
    parser.error("output already exists")

with tempfile.TemporaryDirectory() as temp:
    source = Path(temp) / "source.pdf"
    with source.open("wb") as pdf:
        pdf.write(b"%PDF-1.7\n%\xe2\xe3\xcf\xd3\n")
        offsets = [0]

        def obj(body):
            index = len(offsets)
            offsets.append(pdf.tell())
            pdf.write(f"{index} 0 obj\n".encode() + body + b"\nendobj\n")
            return index

        def stream(dictionary, data):
            return obj(b"<<" + dictionary + f" /Length {len(data)}>>\nstream\n".encode() +
                       data + b"\nendstream")

        page_ids = [3] + [5 + i * 3 for i in range(args.image_pages)]
        kids = " ".join(f"{i} 0 R" for i in page_ids)
        obj(b"<</Type /Catalog /Pages 2 0 R>>")
        obj(f"<</Type /Pages /Count {len(page_ids)} /Kids [{kids}]>>".encode())
        obj(b"<</Type /Page /Parent 2 0 R /MediaBox [0 0 500 700] /Resources <<>> /Contents 4 0 R>>")
        stream(b"", b"0.2 0.4 0.8 rg 24 25 390 570 re f")
        for page_no in range(args.image_pages):
            page_id = page_ids[1 + page_no]
            obj((f"<</Type /Page /Parent 2 0 R /MediaBox [0 0 500 700] "
                 f"/Resources <</XObject <</I {page_id + 2} 0 R>>>> /Contents {page_id + 1} 0 R>>").encode())
            stream(b"", b"q 450 0 0 450 25 125 cm /I Do Q")
            stream(b" /Type /XObject /Subtype /Image /Width 2048 /Height 2048 "
                   b"/ColorSpace /DeviceGray /BitsPerComponent 8", random.Random(page_no).randbytes(2048**2))
        start = pdf.tell()
        pdf.write(f"xref\n0 {len(offsets)}\n0000000000 65535 f \n".encode())
        for offset in offsets[1:]:
            pdf.write(f"{offset:010d} 00000 n \n".encode())
        pdf.write(f"trailer\n<</Size {len(offsets)} /Root 1 0 R>>\nstartxref\n{start}\n%%EOF\n".encode())
    subprocess.run(["qpdf", "--stream-data=preserve", "--deterministic-id", "--linearize", source, args.output], check=True)
    subprocess.run(["qpdf", "--check-linearization", args.output], check=True)
