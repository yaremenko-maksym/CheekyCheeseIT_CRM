// ---------------------------------------------------------------------------
// Minimal, syntactically valid single-page PDF — no external dependency.
//
// The real backend pipeline (ApplicationsService.apply → CompressionService
// → pdf-lib `PDFDocument.load()`) requires an ACTUALLY well-formed PDF
// (correct xref byte-offsets + trailer), not just a "%PDF" magic-byte stub
// (the mock-based specs elsewhere in this repo use `Buffer.from('%PDF-1.4')`
// — that is NOT enough here since this spec exercises the real pipeline,
// verified live against a scratch stack before writing this spec: a
// magic-byte-only buffer would 415; this hand-rolled xref table round-trips
// through the real `pdf-lib` load→save cleanly).
// ---------------------------------------------------------------------------
export function buildMinimalPdf(): Buffer {
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << >> >>\nendobj\n',
  ]
  const header = '%PDF-1.4\n'
  let body = header
  const offsets: number[] = []
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body, 'latin1'))
    body += obj
  }
  const xrefStart = Buffer.byteLength(body, 'latin1')
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const off of offsets) {
    xref += `${off.toString().padStart(10, '0')} 00000 n \n`
  }
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`
  return Buffer.from(body + xref + trailer, 'latin1')
}
