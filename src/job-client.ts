import { PdfJobValidationError, runPdfJob, type PdfJobOptions } from './job';
import type { BatchReport } from './batch';
import type { PdfJobWorkerRequest, PdfJobWorkerResponse } from './job-worker-types';

/** Optional browser Worker adapter. Uses the exact same job engine as direct execution. */
export function runPdfJobInWorker(options: PdfJobOptions): Promise<BatchReport> {
  if (options.signal?.aborted) return Promise.reject(new DOMException('Đã hủy thao tác.', 'AbortError'));
  if (typeof Worker === 'undefined') return runPdfJob(options);

  return new Promise((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL('./job.worker.ts', import.meta.url), { type: 'module' });
    } catch (cause) { reject(cause); return; }
    const { signal, onProgress, ...payload } = options;
    let finished = false;
    function cleanup() {
      if (finished) return false;
      finished = true;
      signal?.removeEventListener('abort', cancel);
      worker.terminate();
      return true;
    }
    function fail(cause: unknown) {
      if (cleanup()) reject(cause);
    }
    function cancel() {
      // Request cooperative cancellation so already verified completed rows remain available.
      try { worker.postMessage({ kind: 'abort' } satisfies PdfJobWorkerRequest); }
      catch (cause) { fail(cause); }
    }
    worker.onmessage = (event: MessageEvent<PdfJobWorkerResponse>) => {
      const message = event.data;
      if (message.kind === 'progress') {
        try { onProgress?.(message.progress); }
        catch (cause) { fail(cause); }
      } else if (message.kind === 'done') {
        if (cleanup()) resolve(message.report);
      } else if (message.kind === 'error') {
        const error = message.issues ? new PdfJobValidationError(message.issues)
          : message.name === 'AbortError' ? new DOMException(message.message, 'AbortError')
          : new Error(message.message);
        fail(error);
      }
    };
    worker.onerror = event => fail(new Error(event.message || 'Không thể chạy bộ xử lý PDF.'));
    worker.onmessageerror = () => fail(new Error('Không đọc được kết quả từ bộ xử lý PDF.'));
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      // Structured clone at postMessage captures UI data before later edits.
      worker.postMessage({ kind: 'start', options: payload } satisfies PdfJobWorkerRequest);
      if (signal?.aborted) cancel();
    } catch (cause) { fail(cause); }
  });
}
