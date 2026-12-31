# Hepi Batch V4.2 — Excel range picker

- 5 focused existing parser tests passed (sheet/absolute header, UTF-8/16 CSV, leading zero/date formatting, invalid media, duplicate/prototype-like header); 3 new focused tests passed (noncontiguous columns, stable worksheet IDs and leading zeros, formula/error warnings, fail closed on wrong range/header/column).
- TypeScript + Vite + PWA build passed.
- One moderate end-to-end browser trial: one 366,513-byte synthetic XLSX containing 3 sheets × 750 data rows × 15 columns (33,750 data cells). Initially imported 750 records; table rendered only 10 rows × 8 data columns, plus ID/selection.
- Selected second sheet Danh sách; initial header row 4; range B4:P503; unchecked all columns then selected B/D/F (name, registration ID, email). Imported 499 records ×3 with source IDs S2-R5 onward; first code retained 000001. Apply ~421 ms including browser tool round trips. Filtered QATARGET to exactly three rows S2-R16/R29/R41; existing template bindings preserved; preflight passed; generated three PDF+EML outputs; app reported 3 verified successes; generation ~1.45s including UI. No mail sent. Not an independent ZIP readback or RAM peak benchmark.
- Browser upload chooser timing includes external infrastructure; not a valid processing benchmark. No repeated moderate stress test, physical Android or Outlook validation.
- Workbook held in RAM for choosing other ranges; source file remains untouched and not persisted by new source picker. Existing explicit recovery mode behavior unchanged.
