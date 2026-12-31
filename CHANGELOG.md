## V5.0.0 — Hepi Merge (formerly Hepi Batch)
- Unified project and multiple document templates; direct roster editing, PDF guides, live mapping preview and project reset.
- Optional partition export with conservative RAM-aware maximum, intact per-recipient bundles and verified recovery.
- Existing source and normal output limits retained. Existing local persistence keys and historical checkpoint metadata retained.
- Brand-only release name updated; existing Hepi icon and blue wordmark unchanged.

## V4.2 — chọn vùng Excel
- Chọn sheet, phạm vi, hàng tiêu đề và cột bằng địa chỉ Excel; chỉ đọc dữ liệu đã chọn.
- Mở workbook một lần trong RAM, xem trước 10 dòng và 8 cột mỗi trang; không lưu workbook vào cấu hình.

## V4.1 — kiểm tra và sửa tại chỗ
- Sửa dữ liệu từng hồ sơ ở bước đối chiếu, chỉ trong đợt đang mở; giữ nguyên file gốc và bắt buộc kiểm tra lại.
- Tùy chọn bắt buộc mỗi EML có một tệp bổ sung, ngoài tài liệu tạo mới; báo thiếu theo hồ sơ ở cả hai chế độ.
- Giữ nguyên xuất, lưu cấu hình nhẹ, và cứu hộ.

## V4.0 — cấu hình nhẹ
- Mẫu mới ở chế độ một tài liệu chỉ lưu quy tắc, liên kết cột, cấu hình email/đầu ra và vùng điền đã đánh dấu; không lưu tài liệu gốc, danh sách hoặc tệp đính kèm. Vùng chỉ phục hồi khi dấu vân tay tài liệu trùng. Mẫu V3 và bộ quy tắc nhiều mẫu vẫn tương thích.

# Hepi Batch 2.0.0

- Added separate mixed-template workspace without changing the single-template workflow.
- Exact group routing, explicit fallback, per-template mapping, email overrides and attachments, shared files, config-only local presets.
- Whole-project unique names retained across verified saved parts; per-row preview and fail-closed validation.
- Local mixed PDF/DOCX worker, existing PWA and rescue checkpoint workflow.

# Hepi Batch 1.0.0

- Local XLSX/CSV intake, explicit row IDs, selected records and source-safe input validation.
- Static PDF template designer with numbered regions, preview, Vietnamese font, position and overflow validation.
- DOCX exact-region / placeholder editing without global ambiguous replacement, preserving unselected formatting; text preview, no automatic DOCX-to-PDF conversion.
- Local saved template with field mapping and mail subject/body template.
- EML preparation only: exact recipient, personalized subject/body, common and group files, independent MIME and attachment integrity checks. EML-only or paired document output. No sending.
- ZIP and per-file export, structured CSV/JSON manifest, PDF merge for printing.
- Light rescue mode: immutable local snapshot, parts of 1–10 rows, resumable after reload, each ZIP independently validated by SHA-256 and committed transactionally, per-part download.
- Worker PDF generation, conservative memory guards, compact desktop/mobile workspace, offline PWA after successful static caching.
- 96/96 focused automated tests; one 50-record acceptance pass; actual local Chromium PDF/DOCX/EML/group/light/offline small smoke tests. Actual Outlook import and Android device performance still require device checks.
