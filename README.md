
# BMC Erase-Wedge Auto-Recovery — Defensive Publication

> **Stale-SystemErase Detection and Unstick State Machine with Out-of-Band Completion Sensing**

A dated, enabling **defensive publication** (public prior art) plus a clean-room reference implementation of a **fault-recovery state machine** for automated bare-metal disk erasure driven entirely over an out-of-band (OOB) management channel — Redfish to a baseboard management controller (BMC) such as a Dell iDRAC.

## Why this repo exists

Automated re-imaging of bare-metal servers depends on wiping Disk 0 first, over the BMC. That erase actuator is stateful and can **wedge**: an interrupted erase leaves a persistent "a wipe is already running" flag that rejects every subsequent erase — while no erase is actually running and the host just boots its old OS. The vendor's documented remedy is a **manual `racadm` session**. No Redfish tooling, at the priority date, automatically detects this wedge and closes the loop back to a completed erase.

This repository **discloses and dates** an automaton that does exactly that, so the mechanism enters the public domain as prior art and **cannot be locked up by a later patent**. It is written to be enabling: a competent engineer can build the system from the disclosure and the reference code.

## The mechanism in one paragraph

Every erase-trigger response is classified `accepted | stale-wipe | error`. On `stale-wipe`, a **fixed-order recovery** runs: force-clear the lifecycle-controller job queue → **reset the BMC itself and block until it answers again** (this drops the stale in-memory flag — resetting the *host* does not) → eject virtual media (so the forced pre-OS boot cannot detour into an installer) → re-trigger, requiring an `accepted` classification → force the host into the pre-OS erase environment. Completion is sensed **out-of-band** by polling host power state to all-off after a **minimum-elapsed floor** (defeating a pre-boot transient-off race), with a second, rich channel: **periodic base64-decoded framebuffer screenshots** — the only progress telemetry during firmware phases. A **cryptographic-erase silent-no-op guard** substitutes an overwrite-class erase when self-encrypting media cannot be verified. A **wait-only re-attach** mode makes the whole operation idempotent under orchestrator restart.

## What's here

| Path | What it is |
|---|---|
| `DEFENSIVE-PUBLICATION.md` | The full disclosure (~5000 words): problem, mechanism, data model, worked example, prior-art delta, claims, appendices. Dated **2026-07-03**. |
| `docs/FIGURES.md` | Mermaid diagrams with captions. |
| `docs/PRIOR-ART.md` | Real references, delta table, honest novelty nub. |
| `docs/OPEN-SOURCE-APP.md` | How the reference maps to an open-source operator + AKS deployment sketch. |
| `src/` | Clean-room, dependency-free, **offline-runnable** Node.js (ESM) reference implementation. |
| `src/README.md` | Illustrative-code notice + files table. |

## Run the reference

No dependencies, no network, no credentials, no hardware:

```bash
cd src
node example.js
```

It reproduces the two-node field scenario deterministically on a virtual clock: `node1` erases cleanly; `node2` presents the **stale wedge** and is auto-recovered by resetting the simulated controller; both converge to powered-off; the crypto-erase guard is demonstrated. The automaton (`core.js`) is pure and depends only on an injectable eight-method BMC contract, so swapping the simulator for a real Redfish client changes nothing in the state machine.

## Scope and honesty

The individual OOB primitives (erase, job-queue clear, controller reset, media eject, screenshot export, power state) are publicly documented — prior-art risk on any single primitive is **medium**. The contribution disclosed here is their **composition** into a closed-loop recovery automaton with **dual-channel out-of-band sensing**. See `docs/PRIOR-ART.md` for the exact delta.

Empirically field-tuned constants (erase-duration estimate, controller-reset settle window, poll cadences, minimum-elapsed floor, screenshot cadence) are marked **[WITHHELD — trade secret]**; the code ships safe illustrative defaults. No credentials, keys, or secrets appear anywhere in this repository.

## License

Dual-licensed:

- **AGPL-3.0-or-later** for open-source use.
- **Commercial license** available from **Gus IT LLC** (Florida, USA) for use incompatible with the AGPL.

The defensive-publication text is additionally released for public reproduction as prior art. Contact: **gus@gusit.de**.

## Authorship & citation

Author: **Gustavo Assuncao, PhD** — Publisher: **Gus IT LLC (Florida, USA)** — Published **2026-07-03**.

Cite as: G. Assuncao, *BMC Erase-Wedge Auto-Recovery: Stale-SystemErase Detection and Unstick State Machine with Out-of-Band Completion Sensing*, Gus IT LLC, Technical Defensive Publication v1.0, 2026-07-03.
