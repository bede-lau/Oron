# Decisions

## 1. Keep lifecycle and providers independent

Inject the desktop provider and the task runner into a small executor. Adding a provider requires implementing its lease contract and adding composition wiring. The executor retains cleanup responsibility. This keeps the production app independent of cloud provisioning and preserves a single teardown path.

## 2. Use the OpenAI Responses computer tool with a dedicated microVM

Use Oron's configured interpretation model for the prototype. Use E2B Desktop as the initial VM adapter. A cloud browser alone would lack a guest desktop and need a different driver. The separate provider credential is required for a live microVM.

## 3. Qualify on a disposable fixture

The first task operates a loopback reservation fixture and checks the recorded receipt inside the guest. Booking-site access and any real account stay outside this trial.

## 4. Keep the managed desktop as a separately reported provider

Use the existing OpenAI key to test a second composition without provisioning another account. The provider's desktop session shows whether the lifecycle is portable. OpenAI's hosted session deletion is a different provider acknowledgment from killing an E2B microVM. The hosted adapter requires its own screenshot evidence and preserves the failure if the browser remains unreachable. Keep both adapters outside Oron's live booking path until qualified.
