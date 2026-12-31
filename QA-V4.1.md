# Hepi Batch 4.1.0 — QA

- Focused Node suites: `preflight-v41.test.ts`, `review-v21.test.ts`: 9/9 passed.
- Two-record PDF/EML integration: detected missing required field, invalid recipient and missing required supplemental attachment for the exact record; corrected two cells and used a common file; generated and independently parsed EML recipients and attachment filenames; original in-memory data unchanged.
- Multi-template preflight: reported the required supplemental attachment missing for both routed records.
- Managed Chromium preview with demo 3 rows: enabled EML and required supplemental files, changed one email to invalid, checked and saw exactly four errors (one invalid address; three missing supplemental files). Missing-file button focused the attachment area; edit button defaulted to Email from the diagnostic. Corrected the address, opted out of extra requirement, rechecked; passed and advanced to export. No mail was sent, and no real user records were used.
- No heavy load, physical Android, or Outlook validation. Multi-template browser UI path not fully exercised (core preflight covered). Original exports, recovery and V4 lightweight preset behavior retained.
