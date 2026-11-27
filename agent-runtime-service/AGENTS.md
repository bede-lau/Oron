# Railway agent runtime

Apply `$software-design-patterns` when designing, implementing, extending, refactoring, or reviewing components. Read the [architecture](../docs/agent-runtime/architecture.md), [design](../docs/agent-runtime/design.md), [decisions](../docs/agent-runtime/decisions.md), and [status](../docs/agent-runtime/status.md).

Keep provider APIs and browser adapters behind their registration contract. Provider authentication errors never trigger a browser retry. Browser tasks are credential-free public reads. Preserve the Site's reviews, provider scopes, and confirmed write receipts. Close the isolated browser when a task settles or is cancelled. Follow the aggressive lifecycle policy in [cloud-computer/AGENTS.md](../cloud-computer/AGENTS.md).

Run `npm ci` and `npm test` here. Run the Site interpretation and public watch tests when changing the signed relay or its callers.
