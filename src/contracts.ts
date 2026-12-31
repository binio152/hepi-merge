// File contracts shared by three isolated modules.
export type DataRow={id:string; values: Record<string,string>};
export type DataSet={columns:string[];rows:DataRow[];sourceName:string;sheetName:string;warnings:string[];headerRow?:number;sourceRange?:string;sourceColumns?:string[]};
export type Attachment={filename:string;mimeType:string;bytes:Uint8Array};
export type EmailRequest={recipient:string;sender?:string;subject:string;body:string;attachments:Attachment[]};
export type BatchRowResult={id:string;filename:string;documents:Attachment[];eml?:Attachment;error?:string};
export type FieldBinding={fieldId:string;column:string};
