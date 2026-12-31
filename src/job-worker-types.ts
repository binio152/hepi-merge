import type { BatchProgress, BatchReport, BatchIssue } from './batch';
import type { PdfJobOptions } from './job';

export type PdfWorkerJob = Omit<PdfJobOptions, 'signal' | 'onProgress'>;
export type PdfJobWorkerRequest =
  | { kind: 'start'; options: PdfWorkerJob }
  | { kind: 'abort' };
export type PdfJobWorkerResponse =
  | { kind: 'progress'; progress: BatchProgress }
  | { kind: 'done'; report: BatchReport }
  | { kind: 'error'; message: string; name?: string; issues?: BatchIssue[] };
