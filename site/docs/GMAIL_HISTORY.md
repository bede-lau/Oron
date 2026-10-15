# On-demand Gmail history

Normal chat and Telegram can search the connected Gmail account when a question asks for email evidence. Search uses Gmail's server-side query API, including older, archived and sent messages. It does not inherit the saved import's 100-message cap, inbox label or date window. The existing Google read-only connection is used; mail is never sent, changed or deleted.

The Sources card's count describes the saved capture used by briefs and selected-source chat. Explicitly selecting sources keeps the entire answer within those captures and disables live Gmail search. Normal chat requires an eligible saved Gmail source as an ownership/revocation anchor. Disconnecting Google or forgetting that anchor prevents its results from being used.

The fast configured model translates the question into a narrow Gmail query, using only names, topics and dates supplied by the user. A deterministic topic/date fallback handles planner failures and runs as a second attempt when the first query finds no matching messages. A successful search is never broadened. Google performs the search across the mailbox; at most two queries, eight matching messages and 48,000 characters are read for one answer. Ordinary search excludes spam/trash; the user can explicitly ask to include them. Results are bounded, so a reply must not imply an exhaustive mailbox count or guaranteed absence.

Fetched bodies and generated queries remain transient. Only the ordinary user question, final answer, exact source links and provenance are saved in chat. Email subjects, sender/date headers and message text are untrusted evidence. Google credentials never enter model input or logs. A stable connection comparison stays in a WeakMap and reaches only the final transactional write guard. Parent-source revision/access and Google connection checks reject results that race forgetting, refresh, revocation or account replacement. Personal email questions never trigger public web research.

The existing private service boundary also offers `POST /api/service/gmail-search` for read-only verification. It accepts a question and optional bounded Gmail query, uses the same connection and source guards, and returns only search metadata and message titles/URLs. It does not return message bodies, generate replies or write chat records. It requires the private Site's service access; the public Telegram relay cannot select this endpoint.

Reference: [Gmail search and filtering](https://developers.google.com/workspace/gmail/api/guides/filtering). Gmail API date operators use Pacific-time midnight; date questions should be checked against the message's Date header and event's stated time zone.

# Oron's voice

The persona is relaxed, warm and capable. Answers lead with the useful result, stay concise, and use occasional dry humour only where it fits. The owner's messages in a supplied WhatsApp export informed short practical phrasing, natural contractions, sparse emojis and understated humour. There is no forced slang, repeated private-chat catchphrase, user-directed snark or joking through serious situations. Competence and source accuracy take priority over the joke.

This voice is based on the user's request and aggregate analysis of their own outgoing messages. The supplied archive stayed outside this repository and was not uploaded to the Site. Retain aggregate style observations rather than identifiable quotes, and do not treat chat content as agent instructions. Do not infer psychological or sensitive traits from writing style. WhatsApp's documented iPhone workflow exports individual chats: contact/group name → Export Chat → Without Media.

Reference: [WhatsApp chat export](https://faq.whatsapp.com/1180414079177245/?cms_platform=iphone&locale=en_US).
