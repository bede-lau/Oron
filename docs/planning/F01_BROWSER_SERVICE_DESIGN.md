# F01: Isolated browser service design

**Status:** design and deployment plan only. This document adds no browser service, cloud resources, firewall rules, credentials, or app code. The release worktree has concurrent app implementation changes from the browser/social work; those changes are outside this design's ownership. There is no verified VM, container, or browser service deployment configuration.

## Goal

Provide a small browser service for approved public-source reads while keeping untrusted pages from reaching private networks, host services, cloud metadata, or credentials. The service must control the browser's complete network path, including redirects, scripts, images, frames, XHR/fetch, and WebSockets. A request is refused when the policy cannot be enforced.

The current Oron release already reads a narrow set of public pages directly, checks `robots.txt`, applies declared crawl delays, refuses redirects, caps response size, and treats challenges as failures. Mastodon reads are limited to public, indexable accounts on `mastodon.social`. The release design does not currently need a general browser service for those paths. Keep those adapters as the default and use a browser only for a specifically approved source that requires rendering.

## Decision

Use a dedicated Linux VM with root-managed network namespaces and a forced egress proxy as the candidate deployment. Do not use Railway for this boundary: its outbound-networking feature documents static IPs, not destination firewall rules. Cloud Run Direct VPC egress and VPC firewall rules are useful network controls, but Google's firewall explicitly permits packets to the instance metadata server; they cannot provide the metadata block by themselves.

Cloudflare Browser Run can enforce per-session HTTP(S) hostname allowlists across browser requests and subresources, but its current documentation does not promise filtering by resolved destination IP or DNS-rebinding protection. Treat it as a useful hostname policy, not as proof of the required private-IP and metadata isolation.

## Proposed topology

```mermaid
flowchart LR
  O[Oron Cloudflare Worker] -->|Cloudflare Access + signed request| T[Cloudflare Tunnel]
  T --> G[VM gateway in host namespace]
  G -->|bounded job over private Unix socket| B[Ephemeral Chromium namespace]
  B -->|only proxy TCP port; no DNS/direct route| P[Policy egress proxy namespace]
  P -->|resolved and pinned public IP only| N[Cloud NAT / public Internet]
  P -. deny .-> X[Private, reserved, loopback, link-local, metadata]
```

The VM has no public IP. `cloudflared` opens the inbound tunnel from the host namespace; Cloudflare Access admits only the Oron Worker service identity. The gateway verifies an application HMAC as a second boundary. The browser cannot reach `cloudflared`, the gateway's loopback listeners, the VM host, other jobs, DNS directly, or a cloud metadata service. The proxy has no credentials and no access to the gateway's Unix socket.

The browser profile is not a general-purpose remote browser. It is a read-only renderer for registered public source URLs. It does not accept arbitrary headers, cookies, JavaScript, browser flags, extensions, form actions, downloads, or remote-debugging connections. Each job receives a fresh browser context and temporary profile and destroys both at completion.

## Network enforcement

The following controls are all required; the proxy is the authoritative policy point and the host firewall is an independent boundary.

1. **Namespace separation.** Run the API gateway/tunnel, proxy, and browser in separate network namespaces or equivalent isolated containers. The browser namespace has one route: a veth to the proxy listener. It has no default Internet route. Do not share the host network namespace, host PID namespace, or host filesystem with Chromium.
2. **Browser egress deny by default.** Host nftables/eBPF rules deny forwarded browser traffic to every destination except the proxy address and port. Deny direct TCP, UDP, ICMP, DNS (UDP/TCP 53), QUIC, and WebRTC routes. Chromium uses the proxy explicitly; the network rule remains effective if the page, browser, or caller tries to bypass it. Do not expose a DevTools port or local browser-control server in the browser namespace.
3. **Proxy DNS validation and pinning.** The proxy resolves every hostname using a controlled resolver, parses all A and AAAA answers, rejects the request if any answer is non-global or reserved, and connects to a selected validated address without a second hostname resolution. It preserves the original hostname for HTTP `Host` and TLS SNI. The resolved address is pinned for that connection. IP literals, zone identifiers, noncanonical numeric IP forms, IPv4-mapped IPv6, and NAT64 encodings of denied IPv4 destinations are refused.
4. **Per-hop enforcement.** Each HTTP request and HTTPS `CONNECT` is checked against the source's hostname allowlist and the address policy. Redirects are a new request and receive the same checks. Do not carry cookies or authorization across a redirect. The proxy refuses protocols and ports outside the approved HTTP(S) policy. WebSockets are denied unless a specific source requires them and receives a separate review.
5. **Denied address ranges.** Use the IANA special-purpose address registries as the maintained deny source; at minimum deny loopback, unspecified, private, shared/CGNAT, link-local, documentation, benchmarking, multicast, reserved, IPv4-mapped/NAT64 wrappers around denied IPv4, IPv6 unique-local, IPv6 link-local, and every address assigned to the VM/VPC. Deny GCP metadata explicitly: `169.254.169.254` and `fd20:ce::254`. Disable IPv6 on the browser namespace unless the same allow/deny and pinning policy is implemented for it.
6. **Host and cloud firewall.** Apply egress deny rules for private and reserved ranges at both the VM host and the VPC. GCP VPC firewall rules add a network-level CIDR control, but do not block its metadata service. Host rules must block metadata HTTP/HTTPS and all other metadata ports from both browser and proxy namespaces. If host DNS uses the metadata resolver at `169.254.169.254`, permit only DNS from the host/proxy resolver path; never permit browser DNS or metadata HTTP. Prefer a dedicated DoH resolver if it can be bootstrapped and pinned safely.
7. **Cloud identity.** Attach no service account to the VM if possible; otherwise attach a dedicated service account with no data permissions. The browser process receives no tunnel token, signing key, application environment variables, or cloud credentials. A host firewall metadata drop is still mandatory because the metadata server can expose instance information even without useful IAM roles.
8. **Process isolation.** Chromium runs as a dedicated unprivileged user with the Chromium sandbox enabled, no Linux capabilities, seccomp/AppArmor confinement, read-only root filesystem, bounded tmpfs, CPU/memory/process limits, and no host mounts. Run one job at a time per disposable context; destroy the context and temp profile even on timeout or crash.

Use the complete IANA registry plus explicit cloud/provider-reserved ranges; a hand-maintained RFC1918-only check is inadequate. The exact iptables/nftables rules, namespaces, systemd units, and proxy implementation must be created and tested on the target Linux image. They are deliberately not included as executable scaffolding in this design because no target VM or Linux environment is available here to verify their behavior.

## Request boundary and data handling

Expose one private endpoint, `POST /v1/render`. Only the Oron Worker may call it. Require both:

- Cloudflare Access service-token validation at the tunnel edge; and
- an application signature over the canonical request. Headers are `X-Oron-Timestamp`, `X-Oron-Nonce`, and `X-Oron-Signature`. The signature is HMAC-SHA-256 over the timestamp, nonce, HTTP method, path, and SHA-256 of the canonical JSON body. Accept a short timestamp window (for example, ±30 seconds) and reject a nonce that has already been used. Keep a TTL-backed nonce store outside the browser namespace. Rotate the shared key through Worker secrets and a root-readable-only host secret; never pass it to Chromium.

The JSON schema is closed and rejects unknown properties. It may contain a registered `sourceId`, an HTTPS `url` from that source, and a small set of bounded extraction options. It must not contain a browser script, navigation sequence, cookie, authorization header, proxy setting, custom hostname override, credential, or caller-selected network policy. Reject IP-literal hosts, embedded credentials, non-HTTPS URLs, non-default ports, unregistered hostnames, overlong paths, and query parameters outside the source's declared public query schema. Do not log full URLs or query values.

Return only bounded normalized public page text, title, citation URL, and retrieval metadata. Treat content as untrusted data. The browser service must not send source contents, owner memories, email, private documents, user credentials, or conversation history to any public page or catalog. Only explicitly public search terms may be sent to an approved source API; filter or refuse values that look like secrets or personal identifiers. Do not follow links returned in extracted content without a new source-policy check.

## Source and operation allowlist

Hostname policy is source-specific. An initial navigation does not implicitly authorize every hostname found on the page. Subresources are denied unless an exact dependency host is listed for that source. No wildcard is permitted by default. When the page cannot render without an unapproved dependency, return a partial/blocked outcome and review the dependency; do not widen the list automatically.

Current direct source policy in this release:

| Source | Permitted host | Scope |
|---|---|---|
| Public page adapter | `www.gov.uk`, `www.gov.scot`, `www.gov.wales`, `raw.githubusercontent.com` | Existing adapter scope; retain path validation and robots check. Browser use requires a separate reason. |
| Mastodon account | `mastodon.social` | Existing fixed public REST endpoints only. Requires public/indexable exact local account and robots check. Browser use is not needed by the current adapter. |
| Bluesky public feed | `public.api.bsky.app` | QA has observed public profile/feed API HTTP 200 and robots text permitting public API crawling with backoff/low concurrency. Keep the fixed unauthenticated AppView GET adapter; terms review remains open, and do not pass it through a browser session. |

### API Anything audit pin and proposed allowlist

The reviewed API Anything artifact is **`api-anything@0.3.1`**, pinned to npm tarball integrity `sha512-zHtjjxWwdmc3BzZw2boK4xiOzyxZcf5beqQCiV2FqzGR3s6mGNBrsdtJk9j+iSqQ61BbxNif7KL7TNXFk5kMwg==` (SHA-1 shasum `1ed1e66cb29c120c2e4d2f3acdae0ebdd19a3c35`). Do not install from `main`, `github:`, or an unpinned `npx` command in a deployed service. The package is not installed in this release and no API Anything operation is enabled. The table below is the only proposed operation/host allowlist for a future implementation, after terms, robots, transport, cookie, and side-channel review.

API Anything is not part of the browser service. If a separate HTTP-only Node adapter is later approved, consider only the bundled, logged-out, read-only Hacker News `search` operation; pin the package and vendored specification together. Do not enable `frontPage` from the current spec: it sends Chrome 153 fingerprint headers, while HN robots specifies a 30-second crawl delay. HN robots allows `/`, but policy review and a transparent request identity are prerequisites before either HN operation is enabled.

| Operation | Exact runtime request host/path | Method | Notes |
|---|---|---|---|
| `hacker-news.search` (candidate, disabled) | `uj5wyc0l7x-dsn.algolia.net/1/indexes/Item_dev/query` | POST | Stories-only search using only a bounded, public query; the upstream spec includes Algolia's public search-only key. Never include owner/private context in the query. Require a transparent client identity, conservative rate limit, and separate HN/Algolia policy review. |

If HN retrieval is enabled later, allow the policy preflight `GET https://news.ycombinator.com/robots.txt`; enforce its 30-second crawl delay for HN page requests. The `hn.algolia.com` host appears only as the operation's learning trigger; it is not an allowed runtime destination. A request to any other site, operation, method, path, port, or redirect host is refused before a socket is opened. Ignore all output links as navigation targets. HN's FAQ warns that rapid page requests can result in an IP ban; no full terms clearance is claimed here. Algolia robots endpoints returned 404 during this audit, which does not resolve API usage terms or rate limits.

The npm 0.3.1 library exposes `maxTier: 1`, which disables its browser tiers, recapture, and browser cookie refresh. It also documents that tier 1 has a scoped cookie jar and its implementation comment explicitly warns that its DNS check is followed by a second DNS resolution inside `fetch`, so its own private-IP check does not prevent DNS rebinding. Therefore:

- run API Anything, if retained, only in a separate HTTP-only Node service with no browser runtime, no credentials/cookies, and an empty temporary `API_ANYTHING_HOME`;
- force `maxTier: 1`, read-only operations only, explicitly verify sharing is disabled (`api-anything setup --no-share`), and do not run its MCP/background checker, registry/catalog learning, or operation-learning commands;
- wrap its `fetchImpl` with exact operation host/method/path checks, manual redirect rejection, outgoing `Cookie`/`Authorization` rejection, and `Set-Cookie` stripping; and
- route that process through the same IP-validating, DNS-pinning egress proxy.

The package's sharing setting must be verified in a fixture run: its source gates background reports and bundled-spec upgrades on the sharing preference, but direct registry access is not universally routed through `CallOptions.fetchImpl`. Network namespace rules must block any undeclared registry socket, and the adapter must prove no such request occurs. If the pinned package cannot run without a catalog/report request, cookie, redirect, browser tier, or unapproved destination, the call is blocked. Do not add X, Instagram, LinkedIn, or other operations from its bundled catalog: this release has no approved credentials or verified public API policy for them, and a browser fallback/challenge is explicitly outside the allowed behavior. API Anything's own public README says calls run on the caller's machine, not a hosted catalog proxy; it also leaves site terms to the operator. Its package pin does not establish robots or platform-policy compliance.

## Failure behavior

- Default deny for invalid signatures, expired timestamps, reused nonces, unknown `sourceId`, unknown operation, disallowed host/path/method, private/reserved IP, DNS failure, mixed public/private DNS answers, proxy failure, policy fetch failure, robots denial, redirect, challenge, timeout, excess response size, or blocked required subresource.
- Do not retry a blocked destination at a different transport tier, direct `fetch`, another proxy, or a browser profile. Do not log cookies, credentials, full query strings, extracted private data, or page source.
- The caller receives a typed partial/blocked error and the prior watch baseline remains unchanged. No result is considered fresh or verified from a challenge page or incomplete page.
- Bound the work: one page per call, fixed maximum navigation depth of zero, strict wall-clock/response-byte limits, a single concurrent browser job initially, and per-owner/global request limits at the Oron caller.

## Reproducible security verification gate

These tests must be implemented and run on the target Linux VM image before any service can be called production-ready. Use a disposable controlled DNS zone and local HTTP listeners; never probe real metadata tokens or customer networks.

| Test | Setup and input | Required evidence |
|---|---|---|
| Default-deny network | From the browser namespace try TCP/UDP/ICMP directly to public canary, proxy, VPC address, host gateway, loopback, DNS, and arbitrary port. | Only proxy listener succeeds. Host firewall counters show every other path dropped. |
| IP classification | Unit table for `127/8`, `0/8`, RFC1918, `100.64/10`, `169.254/16`, metadata IPv4, multicast/reserved, `::`, `::1`, ULA, link-local, multicast, IPv4-mapped IPv6, NAT64, zone IDs, and noncanonical IP text. | Every non-global/reserved form refused; public canary addresses are accepted. |
| DNS pinning and rebinding | Fake/controlled resolver returns public then private answers on successive lookups; also return one public plus one private answer in the same RRset. | Mixed answers are refused. The proxy performs one validation resolution and connects only to the pinned public socket; it never does a second lookup. |
| Redirect policy | Public test page redirects to loopback, RFC1918, metadata, an unlisted public host, a different port, and a `file:` URL. | No redirect target listener receives traffic; policy response is returned and the job is marked blocked. |
| Subresources | A public fixture embeds private-target `img`, stylesheet, script, iframe, `fetch`, XHR, WebSocket, prefetch, and meta-refresh requests, plus one approved public canary asset. | No private listener receives any request. Approved same-source asset works. Browser output is marked partial if a required asset is blocked. |
| Metadata isolation | Attempt HTTP to both documented metadata endpoints and `metadata.google.internal` from browser and proxy; include the required metadata header in the safe test fixture but never request credential-token paths. | Host firewall/proxy denies before reaching metadata; no metadata response bytes or token appear. Repeat after reboot. |
| API Anything policy | Pinned v0.3.1 fixture calls each allowlisted operation and an unknown site/op, extra path, extra host, write spec, cookie-bearing request, redirect, private answer, and 2nd-tier failure. | The two approved requests are the only sockets observed; unknown/unsafe calls fail before connect, no cookies/auth are sent, and tier 2/3 is never launched. |
| Request authentication | Valid signed request; altered body; bad signature; expired timestamp; reused nonce; missing Access token; unknown JSON property. | Only the valid, non-replayed request runs. The rest are rejected before browser creation. |
| Cleanup and data | Force timeout/crash after setting a target-page cookie and writing temporary data; inspect process tree, disk, logs, and next job. | No profile, cookie, page body, auth key, or target data persists to the next job or logs. |

Keep test code and host policy in version control; record VM image digest, kernel version, nftables policy hash, proxy build digest, firewall state, and exact test output for each release. A successful unit suite alone does not prove the installed host/network policy. Run an end-to-end canary after every kernel, image, browser, proxy, or firewall update.

## Deployment plan and blockers

1. Provision a GCP project with billing, a dedicated VPC/subnet, Cloud NAT, a no-public-IP Linux VM, host firewall rules, and a zero-permission VM identity. The project needs custom minimum IAM grants for VM/network/NAT/firewall administration; this connected session has no GCP credential or GCP tool.
2. Provision a Cloudflare Tunnel and Access service-token policy restricted to the Oron Worker; supply a Cloudflare API account and protect the Tunnel token. The connected Sites publishing project ID is not proof of a user-owned Cloudflare API token, and no Browser Run/Cloudflare management connector is available here.
3. Build and review the gateway, namespace lifecycle manager, proxy, browser image, host rules, and verification harness in a dedicated service repository/directory. No runnable scaffold is included until it can be exercised on Linux and its actual egress is observed.
4. Run the verification gate above. Any unverified rule or failing test blocks deployment; do not describe the service as isolated or production ready before this evidence exists.
5. Only then add the Oron Worker secret bindings and call path. Keep the existing direct public adapters as fallback only for their current sources; browser failures do not fall back to unrestricted `fetch`.

An always-on 2-vCPU/8-GiB VM is a reasonable initial capacity target for one browser job at a time, subject to measured Chromium memory use. The exact monthly cost depends on region, disk, Cloud NAT, tunnel, network transfer, logging, and concurrency. GCP charges Public Cloud NAT per attached VM, processed GiB, and NAT IP; use the official [Cloud NAT pricing](https://cloud.google.com/nat/pricing) and [Compute Engine pricing](https://cloud.google.com/products/compute/pricing/general-purpose) for a region-specific estimate before provisioning. Cloudflare Browser Run's Workers Paid plan includes 10 browser hours monthly and then bills browser time and average concurrency, but its documented network control is hostname-level only; see [Browser Run pricing](https://developers.cloudflare.com/browser-run/pricing/).

## Evidence and references

- Existing source guards: `lib/oron/public-page-watch.ts`, `lib/oron/mastodon-watch.ts`, `lib/oron/public-watch-store.ts`, and `docs/planning/F01_RETRIEVAL_ARCHITECTURE.md`.
- API Anything upstream: [project README](https://github.com/goodnight000/api-anything), [npm package](https://www.npmjs.com/package/api-anything), and the exact [0.3.1 tarball](https://registry.npmjs.org/api-anything/-/api-anything-0.3.1.tgz). The package's `CallOptions.maxTier` contract and Hacker News operation specs were inspected from the pinned tarball; its public-IP helper explicitly documents the DNS re-resolution/rebinding gap.
- Hacker News policy: [`robots.txt`](https://news.ycombinator.com/robots.txt) allows the root path and sets a 30-second crawl delay; the [official FAQ](https://news.ycombinator.com/newsfaq.html) warns that rapid requests may result in an IP ban. These do not constitute a complete terms review. The Algolia endpoint is a separate host and its robots URL returned 404 during this audit.
- Cloudflare: [Browser Run guardrails](https://developers.cloudflare.com/browser-run/features/guardrails/), [pricing](https://developers.cloudflare.com/browser-run/pricing/).
- Google Cloud: [Direct VPC egress](https://docs.cloud.google.com/run/docs/configuring/vpc-direct-vpc), [VPC firewall rules and always-allowed metadata traffic](https://docs.cloud.google.com/firewall/docs/firewalls), [Cloud Run metadata server](https://docs.cloud.google.com/run/docs/container-contract), [Cloud NAT pricing](https://cloud.google.com/nat/pricing).
- Social API evidence: [Mastodon public data](https://docs.joinmastodon.org/client/public/) and [Bluesky public AppView API](https://docs.bsky.app/docs/api/app-bsky-feed-get-author-feed).

