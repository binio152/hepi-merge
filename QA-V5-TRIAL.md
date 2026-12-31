# Hepi Batch V5 — nhánh thử, chưa triển khai

- Nguồn nền: 1abde820cf98819018966f271f5db537eeaafba4 (V4.2). Dự án đang chạy trên Sites không thay đổi.
- Luồng chung 5 bước với một mẫu hoặc thêm PDF/DOCX cùng danh sách. Mỗi hồ sơ có tất cả tài liệu đã chọn và một EML nếu bật. Luồng nâng cao theo nhóm cũ (mỗi hồ sơ chọn đúng một mẫu) vẫn mở từ Mẫu đã lưu, không tự đổi quy tắc cũ.
- Dữ liệu: sửa trực tiếp, Enter sang hàng sau/thêm hàng nếu là hàng cuối, xóa hàng có xác nhận; không thay file nguồn. Khi thay tệp dữ liệu, giữ cột liên kết còn hợp lệ, tránh gán đính kèm cũ sai hồ sơ. Đổi vùng nguồn thì giữ tệp chung, bỏ gán theo ID.
- Mẫu: đường dóng và snap cạnh/tâm trường, chỉ áp dụng kéo vùng không xoay; sửa số vẫn giữ. Preview Liên kết hiện ngay cả khi thiếu cột, điền khi chọn.
- Kiểm tra: giữ bố cục, bổ sung tên tài liệu theo biến, tên trùng trong một hồ sơ đánh số; giữ các gói đường dẫn/kiểm lỗi an toàn, không tự gửi.
- Mẫu nhẹ lưu fingerprint, vị trí, liên kết, cấu hình và tên đầu ra; cần chọn lại các tệp chính/phụ đúng fingerprint. Không lưu PDF/DOCX/Excel, file đính kèm hay kết quả. Mẫu/đợt cứu hộ cũ không xóa/migrate.
- Dự án mới có xác nhận, giữ thư viện mẫu và ZIP đã tải; trong phiên có thể tải ZIP lại. Chế độ nhẹ yêu cầu xác nhận nếu lưu tạm dữ liệu/đầu ra cục bộ để khôi phục.

## Kiểm thử

- 20/20 bài test mới và hồi quy nhỏ: PDF+DOCX hai người, mỗi người một EML, đọc nội dung PDF và DOCX, MIME recipient/subject, so byte tệp đính kèm và ZIP; gán file theo người; xung đột tên; lỗi biến; khôi phục hai phần; grid và căn chỉnh; 15 hồi quy V2/V4.
- TypeScript và production Vite/PWA build thành công (16 tài nguyên cache tĩnh). Lưu ý Vite dev có lỗi PDFium worker; bản build production xem PDF đúng, xem file hướng dẫn bên dưới.
- UI một luồng demo: 3 dòng, sửa dòng cuối và nhấn Enter tạo dòng 4, nhập mã 0004; quay lại và đi tới giữ 3/3 liên kết và giá trị, rà 4/4, tên PDF theo biến đúng, thư đính kèm đúng tên, quay lại rồi tới kiểm tra vẫn đạt, xuất 4/4 thành công với EML, 0 lỗi/hủy; nút dự án mới có mặt cạnh ZIP (không click xác nhận xóa đợt). Chưa tải ZIP độc lập trong browser vì bộ test engine đã kiểm byte.
- Kiểm tra production canvas riêng: PDF hiện nội dung, bỏ một liên kết vẫn hiện PDF (2/3), chọn lại cập nhật tên. Kéo trường +2px X và +20px Y giữ X giống hai trường còn lại, đổi Y — snap thật. Không chụp được guideline xuất hiện trong thời gian kéo.
- Chưa kiểm thử giao diện tải tệp PDF/DOCX bổ sung thực tế, lưu/mở lại cấu hình nhiều tệp qua giao diện, mạng mất điện thoại/máy thật hoặc Outlook với bản V5. Chế độ tạm chạy theo phần đạt kiểm thử lưu/khôi phục giả lập IndexedDB; không đồng nghĩa đã thử tắt Wi-Fi. Không stress test lại.
- Những chỉnh sửa nhỏ cuối sau UI/build: lưu hash PDF phụ từ chính file gốc, giới hạn gán đính kèm chung khi đổi nguồn, nhãn/collision cleanup. TypeScript và 8/8 kiểm thử nhỏ cuối đều đạt. Build production cuối 1m37s thành công, PWA 16 tài nguyên (hepi-batch-static-0027f310721ae8cd), không chạy lại browser sau sửa nhỏ.
- Không thấy skill UI/UX Pro Max được cài trong máy; giữ hệ giao diện Hepi PDF và style Sites hiện có, không thêm thư viện.
- Không deploy, không push lên repo của site.

## Chạy trên máy
Giải nén source, cài Node.js, chạy `npm ci`, `npm run build`, `npx vite preview --host 127.0.0.1`, mở URL hiện ra. Dùng build preview thay vì server dev để worker PDF được đóng gói đúng.
