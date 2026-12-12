/** Read-only batches. Split only a D1 result that cannot fit, keeping left-to-right order. */
export async function splitRead<Key, Row>(keys: Key[], read: (batch: Key[]) => Promise<Row[]>): Promise<Row[]> {
  if (!keys.length) return [];
  try {
    return await read(keys);
  } catch (error) {
    if (keys.length < 2 || !(error instanceof Error) ||
        !error.message.includes('D1 query result exceeded the maximum response size limit')) throw error;
    const middle = Math.floor(keys.length / 2);
    return [...await splitRead(keys.slice(0, middle), read), ...await splitRead(keys.slice(middle), read)];
  }
}
