# Hepi Merge

Hepi Merge (formerly Hepi Batch) is a local-first document and unsent-email batch preparation tool. It does not provide SMTP, send mail, connect to Gmail/Outlook, or upload user documents.

## Local development

Node 24 recommended.

```sh
npm ci
npm run dev
npm test
npm run build
```

Application workflow: import a local XLSX/CSV, select or edit rows; import one or more static PDF/DOCX templates in the same project (or create a blank A4 template); add numbered PDF fields or mark exact DOCX text ranges / placeholders; link every field explicitly to a column; configure per-record output / optional EML; preview and validate; generate and export ZIP + manifest CSV/JSON, individual files, or successful PDFs combined for print. Common documents apply to all selected rows; group attachments apply to exact selected row IDs. Use EML-only to avoid a second standalone file. Save templates explicitly to local browser storage. Light mode stores a verified, immutable job snapshot and individual output ZIP parts in IndexedDB; resume or download each part separately.


## Historical V2 — nhiều mẫu trong một danh sách (legacy group routing)

Keep the original one-template flow or import/select records and open **Nhiều mẫu**. Add up to eight PDF/DOCX templates; choose a routing column, assign exact case-sensitive values (trim leading/trailing spaces), and optionally one explicit fallback. Each row gets exactly one generated document, one optional unsent EML, and its own folder. Unmatched rows, ambiguous rules and missing bindings block preflight. Multiple documents for a single row are not part of V2. Duplicate recipient addresses are warnings for human review, not rejections. Filename collisions are numbered globally, even across saved ZIP parts.

Each template has its own field mapping, optional subject/body override and static group attachments; common attachments apply to all rows. Preview the resolved row before export. Save a named rule set to local IndexedDB only after explicitly confirming; it stores the templates, mappings and static attachment bytes, **not the current Excel records or row IDs**. The separate opt-in light job stores a fingerprinted snapshot with records and global folder roster. Delete unneeded presets/jobs manually. The browser Worker for mixed generation transfers verified output bytes to the existing UI; preflight and output caps remain in place. No uploading, SMTP, account integration or auto-send.


DOCX preview is paragraph-level, not a pixel-perfect Word renderer. Targeted replacements preserve unselected runs and package parts; complex tracked/embedded/active content is refused or read-only. DOCX-to-PDF conversion is out of scope; verify Word layout using a generated sample.

Supported PDF sources are static PDFs with normal page geometry. Active objects, encrypted, signed, interactive or unsafe/cropped sources are refused rather than flattened implicitly. The original input is never edited. This is not a redaction, digital signature, or universal conversion tool. Text is embedded with the bundled Noto Sans font; overflow and unsupported glyphs are errors.

The EML format uses single-recipient unsent messages with verified attachments. Import-to-Drafts behavior depends on the mail client. V5 MIME attachments were verified in focused tests; automatic SMTP and direct sending are not provided. User manually reviews and sends.

## V5 — unified project and partition export

One project can now create multiple personalized documents and a verified unsent EML for each record. Optional split output uses a conservative estimated device-memory ceiling; users can lower the maximum recipients per ZIP and raise only back to that ceiling, never split recipient bundles. If actual output is too large, the uncommitted part is reduced and tried again; verified ZIPs remain. Existing source/normal output limits, local storage identifiers, preset compatibility and historical checkpoint metadata remain unchanged. See QA-PC-LIMITS.md and QA-V5-TRIAL.md for exact tested scope.

## QA and security

`npm test` runs focused happy/bad/edge/error case unit and integration tests. Structural round-trip verification verifies attachment byte hashes, MIME headers and mapping IDs. Browser UI and actual file rendering also need to be checked; no claim of Android physical performance without device testing.

No network services or credentials in our application. The frontend and static assets are bundled; PWA reload works offline after static assets have successfully cached; browser storage may be cleared or evicted. Use the demo only with synthetic addresses.

## Libraries

pdfme (MIT), PDFme pdf-lib (MIT), SheetJS Community Edition (Apache-2.0), MIMEText (MIT), PostalMime (MIT-0), fflate (MIT), React (MIT), lucide-react (ISC), @xmldom/xmldom (MIT) for the local DOCX adapter. Noto Sans is SIL OFL, see src/pdf/assets/NotoSans-LICENSE.txt. See package-lock.json and the respective package license files. Other dependencies retain their original licenses. THIRD_PARTY_NOTICES.txt includes production license texts and font notice. No paid library service or cloud SDK is needed.

### V4 — cấu hình nhẹ (một mẫu)
Lưu tại thư viện IndexedDB khi bấm lưu, tối đa 256 KB cho cấu hình mới. Không đưa PDF/DOCX, Excel, nội dung từng hồ sơ, file đính kèm hay kết quả vào mẫu mới. Khi mở, chọn lại dữ liệu và tài liệu; khôi phục vùng chỉ với dấu vân tay chính xác; phải kiểm tra và xem trước trước khi xuất. Mẫu V3 có tài liệu và bộ quy tắc nhiều mẫu cũ được giữ nguyên.
