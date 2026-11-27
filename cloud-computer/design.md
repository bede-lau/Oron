# Executor contracts

- `create_sandbox_vm` provisions a fresh desktop under a provider expiry and returns an opaque lease.
- `run_computer_task` binds the built-in computer tool to that lease for one bounded OpenAI run. The Responses runner limits turns, output tokens, actions, coordinate bounds and duration. It stops on provider safety checks and unknown actions. After an input batch, the runner asks the executor to check the in-guest receipt. A matching receipt ends the run before another screenshot or model turn. The hosted runner limits access to the public test origin and requires both streamed computer-tool evidence and the expected answer.
- `destroy_sandbox_vm` releases the lease. The executor starts cleanup as soon as it observes a verified receipt, failure or abort. It awaits the same cleanup promise even when cancellation interrupts an outstanding tool call, and reports cleanup errors alongside task errors. E2B has a hard expiry and kills at expiry if the executor disappears. Successful teardown requires a control-plane lookup for the exact sandbox to return not found after the kill request. The hosted provider reports confirmed API deletion with asynchronous physical cleanup.
- Record the delay to dispatch kill and the duration until the provider confirms teardown. Dispatch has no scheduled delay. Network and provider latency determine when remote destruction is confirmed.

The prototype accepts only fixture work. A future Google booking handler requires an explicitly authorized account connection inside the guest, a reviewed external write, and the provider's authoritative booking confirmation. After an ambiguous external response it must reconcile against the provider before replaying. It must not copy cookies from the Mac.

| Component | Protected behavior | Check |
| --- | --- | --- |
| Executor | Independent evidence and awaited cleanup | Same lifecycle tested with injected E2B, hosted and simulated providers |
| Responses runner | Bounded actions, full batch validation before input, no action on safety checks | Offline regression tests and a live Terra screenshot handshake with a synthetic driver |
| E2B lease | Fresh microVM, no public ingress or egress, provider termination acknowledgement | SDK contract verified offline. Actual E2B provision and termination pending credentials |
| Hosted lease | Exact origin, provider screenshot and deletion confirmation | Offline contract passed. Real session creation and deletion verified. Hosted browser networking did not qualify |
| Fixture | Exactly one loopback write backed by an independently retained receipt | Receipt checks pass offline. Guest execution pending the E2B run |
