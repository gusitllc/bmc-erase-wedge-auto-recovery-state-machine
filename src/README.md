
# Reference implementation — clean-room, illustrative

**Notice.** This is a **clean-room, illustrative** reference implementation written to *enable* the defensive publication, not a copy of any production system. It contains **no proprietary code, no credentials, no secrets, and no real provider bindings**. All BMC/Redfish interaction is behind an injectable interface; the shipped implementation is a **simulator**. Empirically field-tuned constants are represented by safe illustrative defaults and are marked **[WITHHELD — trade secret]** in comments where they occur.

The code is **dependency-free** (Node.js built-ins only), **ESM**, and **offline-runnable**:

```bash
node example.js
```

## Design

`core.js` is a **pure state machine**. It performs no I/O and reads no clock of its own — every side effect goes through an injected **BMC client** and every timing/log call is injectable. This makes the automaton (a) vendor-portable: any transport satisfying the eight-method contract drives it; and (b) deterministically testable: the example injects a virtual clock, so the full multi-minute erase-and-recovery scenario runs instantly with no hardware.

### The injectable BMC contract

Any client — the shipped simulator, or a real Redfish client you write — must provide:

| Method | Purpose |
|---|---|
| `systemErase(host, component)` | Issue the erase; return the raw response for classification |
| `jobQueueClear(host)` | Force-clear the lifecycle-controller job queue |
| `managerReset(host)` | Reset the BMC itself (not the host) |
| `managerReachable(host)` | Probe whether the BMC management interface answers |
| `vmediaEject(host)` | Eject virtual media |
| `power(host, resetType)` | Host power control (`ForceRestart` / `On`) |
| `powerState(host)` | Return `'On'` / `'Off'` for completion sensing |
| `exportScreenshot(host)` | Return the console framebuffer as base64 (rich channel) |

## Files

| File | Contents |
|---|---|
| `core.js` | The automaton: three-way classifier, crypto-erase guard, BMC-self-reset with reachability re-poll, fixed-order unstick recovery, per-host trigger, dual-channel completion sensing, `runWipe` orchestrator (incl. wait-only re-attach). |
| `stubs.js` | A simulated BMC + virtual clock reproducing the stale wedge, controller-reset flag-drop, crypto silent-no-op, and power-state convergence. |
| `example.js` | Wires the simulator to the automaton and runs the two-node field scenario end to end, offline and deterministically. |
| `schema.sql` | The erase-attempt ledger (campaign / attempt / progress-artifact) — outcomes and metadata only, never credentials. |

Run `node example.js` and read the annotated output alongside `../DEFENSIVE-PUBLICATION.md` §5 (worked example).
