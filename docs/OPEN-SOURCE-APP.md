
# Open-source app mapping

The reference implementation in `src/` is a clean-room, dependency-free demonstration of the automaton. This note sketches how it maps onto a real open-source operator and a deployment.

## From reference to product

The reference is organized as a **pure state machine plus an injectable BMC client**:

- `core.js` — the automaton: `classifyEraseResponse`, `guardEraseComponent`, `idracReset`, `eraseUnstick`, `triggerErase`, `waitForCompletion`, `runWipe`. No I/O of its own; all effects go through the injected client, and all timing/logging is injectable.
- `stubs.js` — a **simulated BMC** that reproduces the stale-wipe wedge, the controller-reset dropping the flag, the crypto silent-no-op, and power-state convergence on a virtual clock.
- `example.js` — wires the stub to the automaton and runs the two-node field scenario offline.
- `schema.sql` — the erase-attempt ledger.

To build a real open-source **bare-metal erase-recovery operator**, replace `stubs.js` with a thin Redfish client that satisfies the same eight-method contract (Appendix A of the disclosure): `systemErase`, `jobQueueClear`, `managerReset`, `managerReachable`, `vmediaEject`, `power`, `powerState`, `exportScreenshot`. Because `core.js` depends only on the contract, **not one line of the automaton changes** — this is what makes it vendor-portable (Dell iDRAC today; any Redfish OEM erase tomorrow) and testable in CI with no hardware.

The credential surface stays entirely inside the client: the automaton never sees a username, password, or authenticated URL. The ledger records classification and metadata only — never credentials or raw URLs.

## Deployment sketch (AKS / Kubernetes)

A production operator would run as a **Kubernetes Job or a small controller** invoked by the provisioning pipeline, on nodes with L3 reachability to the BMC management network:

```mermaid
flowchart LR
  P[Provisioning pipeline] -->|campaign spec| J[erase-recovery Job]
  J --> C[core.js automaton]
  C --> R[Redfish client]
  R -->|HTTPS mgmt net| BMC[(BMC / iDRAC)]
  C --> L[(erase ledger: Postgres)]
  C --> S[(progress artifacts: object store)]
```

- **Job spec.** The campaign spec (target hosts, requested component, mode) is a ConfigMap/CR; timing constants come from config (the withheld field-tuned values are supplied here, never baked in).
- **Secrets.** BMC credentials are mounted from a Secret and consumed only by the Redfish client container/module.
- **Persistence.** The ledger is a small Postgres schema (`schema.sql`); decoded framebuffer artifacts go to an object store, referenced by metadata rows.
- **Idempotency.** On Job restart, the operator runs in **wait-only re-attach** mode against any campaign whose ledger shows an in-flight erase, so a pod eviction mid-erase never re-triggers (and thus never induces the very wedge it recovers from).
- **Observability.** The rich channel (decoded screenshots) and the classification stream are the operator's primary signals; the binary power channel drives completion. A completion timeout surfaces as an indeterminate result directing inspection of the latest artifact, never a false success.

The result is a hands-off, restart-safe, vendor-portable erase step that automatically recovers the wedge that today requires a manual `racadm` session.
