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

/** Recognize one unambiguous Gmail receiver result for the exact From domain. */
export function gmailAuthenticatesFrom(headers: readonly string[], from: string): boolean {
  const receiverHeaders = headers.filter(header => /^\s*mx\.google\.com(?=\s|;|$)/i.test(header));
  const [raw] = receiverHeaders;
  if (receiverHeaders.length !== 1 || !raw || raw.length > 8_192) return false;
  const domain = /^\S+@([a-z0-9.-]+)$/i.exec(from)?.[1]?.toLowerCase();
  if (!domain) return false;
  // Unfold Gmail's metadata. Ignore comments and quoted property values.
  const value = raw.replace(/\r?\n[ \t]+/g, ' ')
    .replace(/"(?:[^"\\]|\\.)*"|\([^()]*\)/g, ' ');
  if (/[\x00-\x08\x0a-\x1f\x7f"()\\]/.test(value)) return false;
  const [service, ...results] = value.split(';').map(part => part.trim());
  if (!/^mx\.google\.com(?:\s+1)?$/i.test(service)) return false;
  const dmarc = results.filter(part => /^dmarc\s*=/i.test(part));
  if (dmarc.length !== 1 || !/^dmarc\s*=\s*pass(?:\s|$)/i.test(dmarc[0]!)) return false;
  const fromDomain = [...dmarc[0]!.matchAll(/(?:^|\s)header\.from\s*=\s*([^\s]+)/gi)];
  return fromDomain.length === 1 && fromDomain[0]?.[1]?.toLowerCase() === domain;
}
