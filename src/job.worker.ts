import { PdfJobValidationError, runOwnedPdfWorkerJob } from './job';
import type { PdfJobWorkerRequest, PdfJobWorkerResponse } from './job-worker-types';

type Scope = {
  addEventListener(type: 'message', listener: (event: MessageEvent<PdfJobWorkerRequest>) => void): void;
  postMessage(message: PdfJobWorkerResponse, transfer?: Transferable[]): void;
};
const scope = globalThis as unknown as Scope;
let controller: AbortController | undefined;
let started = false;

scope.addEventListener('message', (event) => {
  const message = event.data;
  if (message.kind === 'abort') {
    controller?.abort();
    return;
  }
  if (message.kind !== 'start' || started) return;
  started = true;
  controller = new AbortController();
  void runOwnedPdfWorkerJob({
    ...message.options,
    signal: controller.signal,
    onProgress: progress => scope.postMessage({ kind: 'progress', progress }),
  }).then(report => {
    // Transfer owned output buffers to the UI without retaining a second copy.
    const buffers = new Set<ArrayBuffer>();
    for (const result of report.results) for (const file of [...result.documents, ...(result.eml ? [result.eml] : [])]) {
      if (file.bytes.buffer instanceof ArrayBuffer) buffers.add(file.bytes.buffer);
    }
    scope.postMessage({ kind: 'done', report }, [...buffers]);
  }).catch(cause => {
    scope.postMessage({
      kind: 'error',
      message: cause instanceof Error ? cause.message : String(cause),
      name: cause instanceof Error ? cause.name : undefined,
      issues: cause instanceof PdfJobValidationError ? cause.issues : undefined,
    });
  });
});
