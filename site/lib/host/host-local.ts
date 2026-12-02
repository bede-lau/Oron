/**
 * Rows in `keys` that belong to one host and never travel to another: this host's sign-in attempts and
 * sessions, and its side of the account link (a mapping is a fact about the new host's provider accounts; a
 * challenge, ticket or spent proof is one host's replay fence). The Vercel wake-up scheduler's control, chain and
 * lane rows name that host's deployments and queue messages. They are outside the migration export, the
 * empty-target check and the comparison, like the migration's own `migration:` rows. Copying them would carry
 * one host's sessions to another, and comparing them would fail a correct restore.
 *
 * A new host-local namespace is added here, not in the export.
 */
export const HOST_LOCAL_KEY_PREFIXES = ["migration:", "host-oidc:", "host-session:", "identity-link:", "vercel-scheduler:"] as const;

/** A SQL condition (prefixed with AND) that leaves out every host-local row. The prefixes are constants, never input. */
export const HOST_LOCAL_KEY_FILTER = HOST_LOCAL_KEY_PREFIXES.map(prefix => ` AND "key" NOT LIKE '${prefix}%'`).join("");

export const isHostLocalKey = (key: string) => HOST_LOCAL_KEY_PREFIXES.some(prefix => key.startsWith(prefix));
