/** Remove quoted/code instructions while keeping apostrophes in names and contractions intact. */
export function stripQuotedOwnerText(text: string): string {
  const lines = text.replace(/```[\s\S]*?```/g, ' ').split(/\r?\n/).filter(line => !/^\s*>/.test(line));
  const chars = [...lines.join('\n')];
  const wordChar = (value: string | undefined) => value !== undefined && /^[\p{L}\p{N}_]$/u.test(value);
  for (let i = 0; i < chars.length; i++) {
    const open = chars[i];
    const close = open === '“' ? '”' : open === '‘' ? '’' : open === '"' ? '"' : open === "'" && !wordChar(chars[i - 1]) ? "'" : null;
    if (!close) continue;
    let end = i + 1;
    for (; end < chars.length; end++) {
      if (open === '"' && chars[end] === '\\') { end++; continue; }
      if (chars[end] === close && (open !== "'" || !wordChar(chars[end + 1]))) break;
    }
    if (end >= chars.length) continue;
    for (let index = i; index <= end; index++) chars[index] = ' ';
    i = end;
  }
  return chars.join('');
}

/** An optional exact draft identifier is parsed in the paired transport, never supplied by the model. */
export function matchTelegramReviewCommand(text:string){
  return /^\/review(?:@\w+)?(?:\s+(\S{1,200}))?$/i.exec(text.trim());
}

/** Separate dispatch hint for owner-requested meeting links found in retained WhatsApp context. */
export function isWhatsAppMeetingBookingCandidate(text: string): boolean {
  const ownerText = stripQuotedOwnerText(text);
  return /\bwhats?app\b/i.test(ownerText)
    && /\b(?:meeting\s+link|link\s+(?:for|to)\s+(?:the\s+)?meeting|zoom|google\s+meet|microsoft\s+teams)\b/i.test(ownerText)
    && /\b(?:schedule|book|add|put|create)\b/i.test(ownerText)
    && /\b(?:meeting|call|session)\b/i.test(ownerText);
}

/** Only route retained WhatsApp history when lookup intent is directly tied to WhatsApp. */
export function isWhatsAppAdvisoryLookupCandidate(text: string): boolean {
  const ownerText = stripQuotedOwnerText(text);
  const lookup = /\b(?:find|look\s+up|search\s+for|show\s+me|what\s+did|did\s+.+\s+send)\b/i;
  const whatsapp = /\bwhats?app\b/i;
  const messageContext = /\b(?:message|chat|invitation|invite|meeting|hike|event)\b/i;
  return ownerText.split(/[.!?\n]+/).some(sentence => lookup.test(sentence) && whatsapp.test(sentence) && messageContext.test(sentence));
}
