# Cloud computer executor

Apply `$software-design-patterns` when designing, implementing, extending, refactoring, or reviewing components. Read the relevant decisions, architecture, and design contracts. Verify the open–closed principle for every affected component before declaring the build complete.

Read [architecture.md](architecture.md), [design.md](design.md), [decisions.md](decisions.md), and [status.md](status.md). Run `npm ci` and `npm test` here. The provider smoke test is separate from the offline suite.

## Aggressive sandbox lifecycle

Allocate a fresh sandbox per task. Start teardown in the same control flow that observes verified completion or failure, with zero scheduled delay. Start it immediately on cancellation or deadline even if a guest operation is still unwinding. Skip further inference and screenshots once independent evidence proves completion. Never add a grace period, keep a warm sandbox, pause it, or extend its lease.

Set a hard provider expiry with automatic kill at allocation as the fallback if the executor disappears. Make teardown single-flight. Await termination and check the exact VM via the provider control plane before reporting completion. Record the time from the terminal event to the kill request and the time to provider confirmation. Remote teardown completion depends on network and provider latency.
