/**
 * The application reports a TypeError or RangeError to the caller as a bad request, with its message. A driver
 * raises those for transport and decoding failures, so they are rethrown as plain errors: the caller then gets
 * the generic failure and no driver text.
 */
export async function storeCall<T>(store: "database" | "object store", call: () => Promise<T>): Promise<T> {
  try { return await call(); }
  catch (error) {
    if (error instanceof RangeError) throw new Error(`The ${store} returned a value this host cannot represent: ${error.message}`, { cause: error });
    if (error instanceof TypeError) throw new Error(`The ${store} could not be reached.`, { cause: error });
    throw error;
  }
}
