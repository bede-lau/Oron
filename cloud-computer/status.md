# Cloud executor status

- [x] Matched the existing Permit Room Liverpool booking to its Gmail cancellation receipt.
- [x] Confirmed the authorized OpenAI key can see Oron's `gpt-6.1-terra` model.
- [x] Started an isolated worktree from GitHub main `a8b0a57d` to preserve parallel Oron changes.
- [x] Implement the executor, computer tool loop, VM adapter and fixture.
- [x] Run the offline tests and a live model check.
- [x] Provision, run the fixture, and independently verify destruction of a real E2B VM.

The replacement E2B credential is available in the macOS login Keychain. The prototype is outside production.

Pinned SDKs installed successfully. The direct API probe returned a completed `computer_call` with a screenshot action on `gpt-6.1-terra` (864 total tokens). It involved no desktop or booking. Next, implement the provider lease and fixture workflow.

Added the lifecycle, OpenAI Responses computer runner, loopback reservation fixture, E2B Desktop adapter and smoke launcher. The fixture permits screenshot and bounded left click only. The provider has a kill-on-expiry policy. Next, verify sorted action batches, independent receipt matching, SDK wiring, teardown and cancellation using the offline suite.

Offline suite passed 9 of 9. E2B smoke failed closed before provisioning because E2B_API_KEY is unavailable. A separate OpenAI-hosted desktop session was created with Terra and a five-cent session limit, completed its prompt and was deleted. The initial probe listened for the wrong streamed item event, so it did not verify GUI action yet. Next, add the documented hosted provider event handling and run a read-only cloud smoke.

Added an OpenAI-hosted desktop adapter and provider registration. The hosted trial restricts egress and origin approval to example.com, uses Terra with a five-cent provider limit, and verifies tool screenshot activity and heading before reporting success. Cleanup receipts distinguish E2B VM termination from hosted session deletion. Next, run this adapter live and extend contract tests for foreign origins.

The first hosted page trial did not meet the screenshot evidence gate and did not report success. The executor ran its cleanup path. A trace limited to public test output, event types and delete acknowledgements is in progress. An initial synthetic Responses replay used an invalid PNG and was rejected by the API. The replay with a generated, valid PNG is in progress.

Live Terra completed the entire stateless Responses screenshot handshake with a generated PNG and injected test driver: 2 calls, 1 tool action and 1,893 tokens. The hosted SDK stream confirmed real computer activity, but the trial browser reported a connection error and produced no screenshot. Keep those results distinct from a live E2B VM run.

Final verification for this iteration: `npm ci`, syntax checks, and all 12 offline tests passed. Both restricted and enabled network diagnostics saw hosted browser connection failures. The API confirmed deletion of the hosted sessions. E2B did not start because `E2B_API_KEY` is unavailable. No new reservation or production deployment occurred.

Run `npm run smoke` with an E2B credential to qualify the real microVM path. The hosted read-only diagnostic can be repeated independently using `npm run smoke -- openai-hosted`.

Final SDK review disabled public ingress explicitly and fixed edge coordinates by moving the pointer before clicking. The offline provider test exercises a click at (0, 0). The active next step is a real E2B run with a securely configured provider credential.

## Aggressive teardown qualification

E2B browser sign-in succeeded. The personal project's key form is prepared and pending action-time approval for key creation and Keychain storage. No credential has been created, exposed, saved, or passed to a cloud VM.

The executor now starts cleanup on receipt verification or abort, exactly once, with no wait for model commentary. The E2B adapter checks that the control plane returns not found after the kill request. The CLI reports dispatch and confirmation latency separately. All 13 offline tests and syntax checks passed. Live qualification awaits the E2B key.

The approved dedicated project key was created in the E2B console and stored in the login Keychain as service `org.oron.cloud-computer.e2b`, account `oron-cloud-computer`. The Keychain item's existence was checked. The first smoke launch reported E2B authentication failure and did not verify any reservation or VM teardown. A redacted credential check is waiting on a macOS Keychain access prompt.

The redacted Keychain diagnostic confirmed a clipboard mismatch, and E2B returned HTTP 401 before the VM could be allocated. The original console key shows no use. The one-time key is no longer visible. A replacement and revocation request is pending owner confirmation. The new `npm run smoke:keychain` validates the key locally before any provider request. All 14 desktop executor tests passed.

The owner approved replacing the key, storing it securely, and revoking the unused original. The one-time replacement value was format-checked in the local computer-use session and transferred directly to the masked Keychain field. The one-time browser tab was closed. The replacement item uses service `org.oron.cloud-computer.e2b`, account `oron-cloud-computer-verified`. The live smoke process is waiting at the macOS access prompt. The original E2B key is scheduled for revocation after replacement authentication.

The Keychain smoke launcher now uses the replacement account. Its offline credential-read test validates the exact Keychain item and rejects stale clipboard values before networking.

Replacement credential authenticated on the E2B control plane with HTTP 200. The exact unused original console key was revoked and the replacement remained visible. The malformed local item was removed. A traced VM run allocated `i3vuwleaqjbwklvilfv3g`, opened Chrome, and made live Terra computer calls. Terra requested a wait action that the original fixture policy disallowed. Cleanup succeeded and the exact E2B ID returned control-plane not found. No reservation receipt was produced on that attempt. Next, wait for the actual fixture window before handing control to Terra and handle bounded observation waits safely.

Added bounded observation waits and explicit Chrome app-mode readiness, with 15 tests passing. The next live VM `ix0fj3ckrmna6t9r7wlcn` did not report the expected active window before readiness timed out. It was killed and independently confirmed absent. Investigating Chrome process/window state inside a fresh, short-lived diagnostic lease.

Two bounded diagnostic leases (`ilgzguak2iyxseewtzs1t` and `itpxcyjzbxvvozlryr7n5`) confirmed that the fixture is reachable on loopback and Chrome starts under the vendor launcher. The installed desktop file has no URL substitution field, so handing gtk-launch the fixture URL still opened New Tab. Both diagnostic VMs were killed and confirmed absent. Next, navigate the browser to the fixed loopback URI using X11 before the first model screenshot.

The sandbox adapter now waits for the vendor Chrome launcher, navigates to the fixed loopback URL using X11, and verifies the fixture window title before calling Terra. All 15 desktop executor tests passed before the renewed live run.

### Verified live E2B smoke

The replacement project key authenticated from Keychain. The original unused E2B key was revoked, and the malformed local item was removed.

- Sandbox `igsspl1866a7fymgwy8hl` booted a fresh desktop with the loopback-only reservation fixture.
- `gpt-6.1-terra` completed two live Responses API calls and 2,770 total tokens. It requested one screenshot and one left click.
- The in-guest fixture returned receipt `TEST-2DB34D93` with a count of exactly one.
- The executor started teardown less than 1 ms after verification. E2B acknowledged the kill and returned not found for the exact sandbox when queried afterward. Teardown confirmation took about 335 ms.
- The live run exited zero. All 15 executor regression tests passed.
