/** Failure carrying the server's turn code, so callers know how a retry of the same key behaves. */
export class OronRunError extends Error {
  code?: string;
  constructor(message: string, code?: string) { super(message); this.code = code; }
}
