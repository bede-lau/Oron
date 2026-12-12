type ReadErrors = { size: string | (() => Error); empty?: string };
type ReaderCleanup = 'release' | 'cancel-on-error' | 'cancel-always' | 'cancel-on-overflow';
type ResponseBody = ReadableStream<Uint8Array> | ReadableStreamDefaultReader<Uint8Array>;

/** Read one complete response within its byte budget. Callers choose encoding and errors. */
export async function readBoundedResponseBytes(response: Response, limit: number, errors: ReadErrors): Promise<Uint8Array> {
  const { size, empty } = errors;
  const tooLarge = typeof size === 'string' ? () => new Error(size) : size;
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel();
    throw tooLarge();
  }
  if (!response.body) {
    if (empty !== undefined) throw new Error(empty);
    return new Uint8Array();
  }
  return readBoundedBodyBytes(response.body, limit, tooLarge, 'release');
}

/** The caller may acquire the reader first to keep acquisition errors separate from read errors. */
export async function readBoundedBodyBytes(body: ResponseBody, limit: number, tooLarge: () => Error, cleanup: ReaderCleanup): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  const length = await consumeBoundedBody(body, limit, tooLarge, cleanup, chunk => chunks.push(chunk));
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export async function consumeBoundedBody(body: ResponseBody, limit: number, tooLarge: () => Error, cleanup: ReaderCleanup, consume: (chunk: Uint8Array) => void) {
  const reader = 'getReader' in body ? body.getReader() : body;
  let length = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      length += chunk.value.byteLength;
      if (length > limit) {
        if (cleanup === 'release' || cleanup === 'cancel-on-overflow') await reader.cancel();
        throw tooLarge();
      }
      consume(chunk.value);
    }
  } catch (error) {
    if (cleanup === 'cancel-on-error') await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    if (cleanup === 'release') reader.releaseLock();
    if (cleanup === 'cancel-always') await reader.cancel().catch(() => undefined);
  }
  return length;
}
