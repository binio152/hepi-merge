import type {LightJobInfo} from './light-job';
const integrity=new Set(['snapshot-mismatch','hash-mismatch','corrupt-job','corrupt-part','wrong-stage','stale-job','missing-part','snapshot-readback','invalid-snapshot']);
export function recoveryAdvice(job:LightJobInfo):{title:string;detail:string;suggestedSize?:number;blockRetry:boolean}|undefined{
 if(job.state==='complete'&&job.failed)return {title:'Đợt đã xử lý hết, còn '+job.failed+' hồ sơ lỗi',detail:'Tải ZIP các phần có lỗi và mở report.csv để lấy ID và lý do. Sửa dữ liệu ở dự án mới, chỉ chọn đúng các ID lỗi; kết quả thành công cũ giữ nguyên. Không chạy lại cả đợt.',blockRetry:true};
 if(job.state!=='error')return undefined;
 const code=job.failureCode;
 if(code&&integrity.has(code))return {title:'Không thể tiếp tục an toàn',detail:'Không thay đổi mẫu, dữ liệu hay xóa phần cũ để bỏ qua kiểm tra. Tải các ZIP còn xác minh được, rồi tạo đợt mới từ dữ liệu nguồn đã kiểm tra.',blockRetry:true};
 if(code==='part-budget'||(!code&&job.message?.includes('vượt bộ nhớ giới hạn'))){const suggestedSize=Math.max(1,Math.floor(job.stageSize/2));return {title:'Giảm số hồ sơ mỗi phần',detail:job.stageSize>1?'Chỉ chia nhỏ phần chưa hoàn tất; các ZIP đã xác minh và mẫu gốc không đổi.':'Một hồ sơ đã vượt giới hạn. Giảm mẫu/tệp đính kèm hoặc thử chỉ xuất EML, rồi tạo dự án mới. Không chia cắt nội dung tệp hoặc ghi đè đợt này.',suggestedSize:job.stageSize>1?suggestedSize:undefined,blockRetry:job.stageSize===1}}
 if(code==='storage-quota')return {title:'Thiết bị thiếu dung lượng lưu trữ',detail:'Tải các ZIP đã xác minh trước, giải phóng bộ nhớ lưu trữ không liên quan đến đợt này rồi tiếp tục. Giảm số hồ sơ mỗi phần chỉ giúp giới hạn bộ nhớ xử lý, không giảm tổng dung lượng đầu ra.',blockRetry:false};
 return {title:'Phần chưa lưu cần xem lại',detail:'Đã bảo toàn các phần hoàn tất. Nếu lỗi do dữ liệu hoặc mẫu, tạo dự án mới để sửa; tiếp tục ở đây chỉ chạy lại phần lỗi với cấu hình đã lưu.',blockRetry:false};
}
