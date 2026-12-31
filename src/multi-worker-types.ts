import type {BatchIssue,BatchProgress,BatchReport} from './batch';
import type {MultiOptions} from './multi-job';
export type MultiWorkerRequest={kind:'start';options:Omit<MultiOptions,'signal'|'onProgress'>}|{kind:'abort'};
export type MultiWorkerResponse={kind:'progress';progress:BatchProgress}|{kind:'done';report:BatchReport}|{kind:'error';message:string;name?:string;issues?:BatchIssue[]};
