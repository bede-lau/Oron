/**
 * The owner explicitly limited this turn to the public web ("use only the public web", "public web only",
 * "no personal context") and named nothing of their own. Such a turn is answered from the current request alone:
 * no saved memory, wiki, source, mailbox, earlier turn or thread digest is read into it. A request that also names
 * something private ("and my notes", "check my inbox") is mixed and keeps its ordinary path.
 */
const ONLY_PUBLIC=/\b(?:(?:use|using|search|from|on|with)\s+(?:only|just)\s+the\s+public\s+web|only\s+(?:use|search)\s+the\s+public\s+web|the\s+public\s+web\s+only|public\s+web\s+only|only\s+(?:the\s+)?public\s+(?:web\s+)?sources|(?:no|without(?:\s+any)?|ignore(?:\s+(?:all|any))?|don['’]?t\s+use(?:\s+any)?|do\s+not\s+use(?:\s+any)?)\s+(?:of\s+)?(?:my\s+)?(?:personal|private)\s+(?:context|data|sources|information|info|history|memor(?:y|ies)))\b/i;
// A declined thing ends at its own noun phrase: "don't use my notes but check my inbox" still asks for the inbox.
const NO_PRIVATE=/\b(?:no|without(?:\s+any)?|ignore(?:\s+(?:all|any))?|don['’]?t\s+use(?:\s+any)?|do\s+not\s+use(?:\s+any)?|not)\s+(?:of\s+)?(?:my|our)\s+(?:(?!(?:but|and|or|then|also|plus|check|search|use|read|look|find|my|our)\b)[\w’'-]+\s?){1,3}/gi;
const OWN=/\b(?:my|our|mine)\b|\b(?:gmail|inbox|mailbox|e-?mails?|calendar|notion|(?:google\s+)?drive|obsidian|vault|wiki|memor(?:y|ies)|remember(?:ed)?|earlier|previous(?:ly)?|last\s+time|as\s+(?:before|above)|we\s+(?:discussed|talked|said))\b/i;

export function publicOnlyScope(message:string):boolean{
 const text=message.normalize('NFKC');
 if(!ONLY_PUBLIC.test(text))return false;
 // What the owner declined ("no personal context", "not my notes") is not a private thing asked for.
 const rest=text.replace(ONLY_PUBLIC,' ').replace(NO_PRIVATE,' ').replace(/\b(?:personal|private)\s+(?:context|data|sources|information|info|history|memor(?:y|ies))\b/gi,' ');
 return !OWN.test(rest);
}
