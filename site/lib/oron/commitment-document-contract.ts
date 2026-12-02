import type { RecordItem } from './store';

export type CommitmentDocumentProvider = 'notion' | 'drive';
export type CommitmentDocumentSource = {
  provider: CommitmentDocumentProvider;
  id: string;
  title: string;
  witness: string;
  connection: string;
  anchor: string;
  scope: string;
  bodyWitness?: string;
};
export type CommitmentSourceGuard = { sql: string; bindings: (string | number)[] };
export type DocumentObservation = { title: string; version: string; mimeType?: string; parents?: string[] };
export type DocumentConnection = { fingerprint: string; guard: CommitmentSourceGuard };

export type CommitmentDocumentAdapter = {
  label: string;
  idFromLink(link: string): string | null;
  citationUrl(id: string): string;
  connection(owner: string): Promise<DocumentConnection | null>;
  scope(source: RecordItem, id: string, observation?: DocumentObservation): string | null;
  read(owner: string, id: string, signal: AbortSignal, fingerprint: string): Promise<DocumentObservation | null>;
  readBody(owner: string, id: string, observation: DocumentObservation, signal: AbortSignal, fingerprint: string): Promise<string | null>;
};
