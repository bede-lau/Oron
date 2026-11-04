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

/** Broad dispatch hint only; the owner-bound workflow performs all authority and evidence checks. */
export function isInvitationCalendarWriteCandidate(text: string): boolean {
  const ownerText = stripQuotedOwnerText(text);
  if (/\b(?:do\s+not|don['’]t|never|should\s+not|shouldn['’]t)\s+(?:please\s+)?(?:add|put|schedule|book|create)\b/i.test(ownerText)) return false;
  const explicitWrite = /\b(?:add|put|schedule|book|create)\b/i.test(ownerText);
  const calendarTarget = /\b(?:my\s+)?(?:google\s+)?calendar\b/i.test(ownerText);
  const emailSource = /\b(?:e-?mail|gmail|confirmation|confirmed|update|updated|invitation|invite|registration|booking)\b/i.test(ownerText);
  const eventTarget = /\b(?:events?|sessions?|meetups?|races?|marathons?|hikes?|meetings?|conferences?|concerts?|shows?|festivals?|workshops?|webinars?|summits?|appointments?)\b/i.test(ownerText);
  const otherIntegrationWrite = /\b(?:email|e-mail)\s+(?:the|a|an|this|that|my|your|combined|updated|draft)\b.{0,80}\bto\b|\b(?:send|draft)\b.{0,60}\b(?:to|for)\b|\b(?:create|add|schedule|book)\b.{0,50}\b(?:task|notion|github|form|inbox|vault)\b|\b(?:save|export|submit|reply)\b.{0,60}\b(?:notion|github|form|inbox|whatsapp|telegram|vault)\b/i.test(ownerText);
  return explicitWrite && calendarTarget && emailSource && eventTarget && !otherIntegrationWrite;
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
