# Hepi Batch

Local-first document and unsent-email batch preparation tool. It does not provide SMTP, send mail, connect to Gmail/Outlook, or upload user documents.

## Local development

Node 24 recommended.

```sh
npm ci
npm run dev
npm test
npm run build
```

Application workflow: import a local XLSX/CSV, select rows; import a static PDF (or create a blank A4 template) and add numbered fields, or import DOCX and mark an exact text range / placeholder; link every field explicitly to a column; configure per-record output / optional EML; preview and validate; generate and export ZIP + manifest CSV/JSON, individual files, or successful PDFs combined for print. Common documents apply to all selected rows; group attachments apply to exact selected row IDs. Use EML-only to avoid a second standalone file. Save templates explicitly to local browser storage. Light mode stores a verified, immutable job snapshot and individual output ZIP parts in IndexedDB; resume or download each part separately.

DOCX preview is paragraph-level, not a pixel-perfect Word renderer. Targeted replacements preserve unselected runs and package parts; complex tracked/embedded/active content is refused or read-only. DOCX-to-PDF conversion is out of scope; verify Word layout using a generated sample.

Supported PDF sources are static PDFs with normal page geometry. Active objects, encrypted, signed, interactive or unsafe/cropped sources are refused rather than flattened implicitly. The original input is never edited. This is not a redaction, digital signature, or universal conversion tool. Text is embedded with the bundled Noto Sans font; overflow and unsupported glyphs are errors.

The EML format uses single-recipient unsent messages with verified attachments. Import-to-Drafts behavior depends on mail client, and actual Outlook import has not been validated. User manually reviews and sends.

## QA and security

`npm test` runs focused happy/bad/edge/error case unit and integration tests. Structural round-trip verification verifies attachment byte hashes, MIME headers and mapping IDs. Browser UI and actual file rendering also need to be checked; no claim of Android physical performance without device testing.

No network services or credentials in our application. The frontend and static assets are bundled; PWA reload works offline after static assets have successfully cached; browser storage may be cleared or evicted. Use the demo only with synthetic addresses.

## Libraries

pdfme (MIT), PDFme pdf-lib (MIT), SheetJS Community Edition (Apache-2.0), MIMEText (MIT), PostalMime (MIT-0), fflate (MIT), React (MIT), lucide-react (ISC), @xmldom/xmldom (MIT) for the local DOCX adapter. Noto Sans is SIL OFL, see src/pdf/assets/NotoSans-LICENSE.txt. See package-lock.json and the respective package license files. Other dependencies retain their original licenses. THIRD_PARTY_NOTICES.txt includes production license texts and font notice. No paid library service or cloud SDK is needed.
