/** Decode RFC 2047 words and unfold a single mail header. */
export function decodeMailHeader(value:string){
  return value.replace(/=\?([^?]+)\?([bq])\?([^?]*)\?=/gi, (_all, charset: string, encoding: string, data: string) => {
    try {
      let bytes: Uint8Array;
      if (encoding.toLowerCase() === "b") {
        const binary = atob(data);
        bytes = Uint8Array.from(binary, c => c.charCodeAt(0));
      } else {
        const binary = data.replace(/_/g, " ").replace(/=([\da-f]{2})/gi, (_match: string, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
        bytes = Uint8Array.from(binary, c => c.charCodeAt(0));
      }
      return new TextDecoder(charset, { fatal: false }).decode(bytes);
    } catch { return _all; }
  }).replace(/\r?\n[\t ]+/g, " ");
}
