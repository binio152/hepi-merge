# Hepi Batch V1.0 — QA and prior checkpoints

Date: 2026-12-31 (Vietnam timezone).

This is an offline-first, unsent-email tool, not an email delivery service. No user files or real email accounts were used in testing. The project uses locked package versions; npm audit of the production dependency tree reported zero known vulnerabilities when checked. This does not establish absence of all security risks.

## Verified in the development run
- TypeScript + Vite build passed.
- PDF: 14 focused tests, including actual Vietnamese output, multiple orientations/blank pages, overflow, invalid/glyph/active PDF refusal, QR/image, abort and links. Four rotated-page raster samples retained exact page sizes and below 0.2% differing pixels.
- Data/batch: 16 core + 9 bounded malformed XLSX and semantic tests; no formulas evaluated or hyperlink fetches; header, leading zeros and Unicode retained.
- EML: 11 focused round-trip checks, exact recipient, MIME contents, attachments verified via independent parser and byte hashes, no sending. Output flagged as unsent; actual Outlook draft import NOT verified.
- DOCX: 12 cases for targeted field ranges/placeholders, repeated dots, split runs/table, ZIP safety, stale/missing fields and exact DOCX/EML output. Real synthetic document opened/rendered via LibreOffice; style, table, header and unselected contents preserved. Native Microsoft Word layout and Outlook not tested.
- PDF job integration: 6 actual-file checks; recipient/dataset mapping, sample PDFs and EML identity, print order, cancellation/failure safety.
- Latest aggregate suite at this checkpoint: 68/68 pass (check again after any changes).
- Browser PDF smoke: real local Chromium desktop 1440 and mobile viewport 390, no horizontal overflow, three-row flow, drag-field position persists, numbered quick-add. 3 generated PDF ZIP members. No external requests, no page/console errors. Actual Android performance not tested.

## Limits and prior checkpoint notes
DOCX + EML browser integrated smoke and weak-device checkpoint mode were verified in subsequent tests below. Final integrated production candidate should use 50 real-shaped *synthetic* records once, not a repetitive massive stress test. No Vercel deployment of intermediate builds, no actual email sends.

## Additional V0.7 confirmation
- Real local Chromium DOCX/EML smoke: 3 CSV rows and DOCX with 2 identical dot ranges plus 1 placeholder. Native mouse and keyboard mark different runs. All 3 exported DOCX and EML records verified using independent Python docx/email readers; names, leading zeros, selected font styles, unselected text, subject/body/sender and SHA256 attachment hashes match. Responsive 390px no horizontal overflow; zero external requests or page/console errors.
- Browser worker smoke: 3 synthetic PDF+EML records with exact recipient/UTF-8/body/file checks and progress; mutation after start did not change mapped data; abort preserved 1 completed and returned 2 cancelled, no partial files. Zero external requests (bundled font, worker and assets only).

## V0.9 / release-candidate
- 96/96 focused automated tests passed, TypeScript and production build checked. New XLSX guard checks EOCD/central/local metadata, actual bounded inflate sizes and CRC. Formula cells use cached values only; no external links or formula execution. Unsafe malformed packages fail closed.
- One final integrated run, exactly 50 synthetic records: 25 PDF EML-only + 25 DOCX paired, 50 EML, 60 common/group attachment occurrences, 79 ZIP entries including 4 reports. Exit 0, wall time 9.776s in the cloud test environment (not physical mobile). Independent PDF text/page extraction, DOCX text runs, MIME recipients/UTF-8/attachment data and ZIP/manifest checks passed. 50 unique Message-IDs and unique generated document SHA-256; original input bytes unchanged. Zero network fetches/sends.
- 3-record benchmark: overall generation 977.6 ms; PDF 774.5 ms, EML 201.5 ms. ZIP stored median 0.398 ms, 94,590 bytes; test deflate-level-1 for EML median 6.245 ms, 49,393 bytes; independent CRC/hash equal. Keep existing store mode for speed; optionally split for RAM. Worker makes the UI responsive without dropping validation; independent Chromium worker cancellation checks preserve completed rows.
- Checkpoint: 12 targeted checks for immutable input, cancellation/restart, tampering, storage and memory limits, concurrency, hash/readback. Browser creates 2+1 PDFs across two persisted parts, reload resumes exact source and completed parts, verifies downloaded ZIPs and delete confirmation. No page/console/network errors. Device storage can still be cleared/evicted by browser; download parts before deleting the job.
- Common/group attachment rules: 10 targeted tests, exact row IDs and per-message name/count/size checks; new source import clears group assignments. EML-only verifies the personalized file inside EML then does not retain a duplicate standalone file. Unicode filename encoding tested with both PostalMime and independent Python MIME parser; actual Outlook remains unverified.
- PWA: Chromium offline reload with 14 local app assets cached, generated one genuine PDF while offline, no page errors or external requests. Cache stores static app assets only; opted-in local checkpoints store actual job snapshots in IndexedDB. Cache may be evicted and initial visit needs connection.

## Workflow and UX references
- Microsoft Word merge preview: https://support.microsoft.com/en-us/word/mail-merge-preview-results
- Acrobat field positioning and order: https://helpx.adobe.com/acrobat/desktop/work-with-pdf-forms/create-forms/move-fields.html
- Form Publisher naming convention: https://support.form-publisher.com/hc/en-us/articles/115004306365-Change-the-naming-convention-for-the-generated-documents
- Portant manual review/re-run: https://docs.portant.co/manage/automation/
- Carbon table selection/batch actions: https://www.carbondesignsystem.com/building-blocks/core/components/data-table/guidelines
- GOV.UK review before confirmation: https://design-system.service.gov.uk/patterns/check-answers/
- Accessible target sizing: https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum
- Browser caching and offline data: https://web.dev/learn/pwa/offline-data

Applied explicit row selection, field markers and one review gate; paginated table and bounded picker to avoid huge DOM; primary next-step navigation, visibly separate error states and compact contextual help. Tested desktop 1440 px and mobile viewport 390 px; not a full WCAG audit. Browser viewport checks do not establish actual Android hardware performance.

## Final browser confirmation
- Grouped EML-only browser smoke (three rows): exact common filename “Hướng dẫn chung.txt” on all, private group file “Thông báo riêng.txt” only on row 002; 3 PDF payloads and corresponding Unicode recipient/subject/body, raw attached bytes and report verified with Python MIME parser and pypdf. ZIP has exactly 3 EML + CSV/JSON reports, no standalone PDF copies. Mobile 390 px scroll width equals client width; no console/page errors, external requests, or actual sends.
- Final offline smoke: cached 15 static resources, offline reload performed and one genuine PDF generated and exported from sample data. No outside requests or page errors.
- Final mobile touch drag simulation did not work through the third-party canvas on 390px. Instead, provide a mobile-only verified coordinate nudge fallback (selected field, 2 mm, clamped to page boundaries, immutable template). Targeted PDF suite 15/15 including movement bounds; desktop mouse drag remains available. Do not claim native touch drag or physical phone testing.
- Corrected final mobile nudge: local Chromium 390 CSS px used real touch taps twice, moved the selected fourth field both times and reopened the editor with exact new position preserved. Native mouse drag desktop and 3-PDF ZIP export remained correct; zero external requests or page/console errors. Direct touchscreen dragging of PDFme fields is not claimed; explicit position buttons are verified fallback.
- Final aggregate suite before last UI-only selection persistence adjustment: 97/97. Focused PDF suite and browser regression passed after the adjustment. The final 50-record acceptance was not repeated because document/MIME/data engines were unchanged.
