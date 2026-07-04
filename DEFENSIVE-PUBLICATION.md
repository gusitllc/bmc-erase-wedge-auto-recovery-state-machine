# BMC Erase-Wedge Auto-Recovery

### Stale-SystemErase Detection and Unstick State Machine with Out-of-Band Completion Sensing

| Field | Value |
|---|---|
| Document type | Technical Defensive Publication (public prior art) |
| Title | BMC Erase-Wedge Auto-Recovery: Stale-SystemErase Detection and Unstick State Machine with Out-of-Band Completion Sensing |
| Author | Gustavo Assuncao, PhD |
| Publisher | Gus IT LLC (Florida, USA) |
| Publication date | 2026-07-03 |
| Version | 1.0 |
| Classification | Public |
| License | AGPL-3.0-or-later + commercial (dual) |
| Deposit channel | Public Git repository (GitHub), content-addressed by commit SHA; this dated document plus the commit establish the priority date. Mirrored to the project release archive. |
| Field | repo-azlocal (bare-metal / out-of-band server lifecycle automation) |

## Abstract

This document discloses, enables, and dates a computer-implemented **fault-recovery state machine** for driving destructive whole-disk erasure of bare-metal servers exclusively over an out-of-band (OOB) management channel — a baseboard management controller (BMC) exposing the Redfish API, e.g. a Dell iDRAC exposing `DellLCService.SystemErase`. The mechanism treats the OOB erase subsystem as an unreliable actuator that can silently **wedge**: an interrupted erase can leave a persistent in-controller "a wipe is already running" flag that HTTP-400-rejects every subsequent erase trigger *while no erase is actually running and no lifecycle-controller job exists*, so the host simply reboots its old operating system forever. The disclosed system (1) **classifies** every erase-trigger response into `accepted | stale-wipe | error`; (2) on `stale-wipe` executes a **fixed-order unstick recovery** whose load-bearing step is **resetting the management controller itself** (not the host) to drop the stale in-memory flag; (3) senses **completion out-of-band** via host power-state convergence to all-off after a minimum-elapsed floor; and (4) obtains **progress during firmware phases** through periodic base64-decoded framebuffer screenshot export — the only telemetry available when the pre-OS environment offers no in-band agent. A **cryptographic-erase silent-no-op guard** is encoded to prevent a class of erase that "succeeds" instantly yet wipes nothing on non-self-encrypting media. The novelty framed and claimed here is the *closed-loop recovery automaton with dual-channel OOB sensing*, not any individual Redfish call.

---

## 1. Executive summary

### 1.1 Thesis

Automated bare-metal provisioning pipelines depend on being able to return a server to a known-clean state — an empty Disk 0 — before imaging. The canonical way to do this without touching the machine physically is an OOB erase issued to the BMC. In practice this actuator is **stateful, non-idempotent, and can wedge into a state that lies about its own condition**: it reports that an erase is already running when none is, and it rejects every corrective attempt. The vendor's documented remedy is a **manual, interactive `racadm` session** by an operator with console access. There is, at the priority date, **no Redfish-level tooling that automatically detects this wedge and closes the loop back to a completed erase**.

This publication discloses such tooling as a **fault-recovery state machine**. Its central, non-obvious insight is that the wedge lives in the *management controller's own volatile state*, so the fix is to **reboot the management controller itself** — an action orthogonal to rebooting the host being erased — and only then re-drive the erase. Around that insight the disclosure builds a complete, enabling, deterministic automaton: response classification, fixed-order recovery, out-of-band completion sensing with a minimum-elapsed floor to defeat a transient-off race, a firmware-phase progress channel built from decoded framebuffer screenshots, a re-attach/resume mode for orchestrator restarts, and a guard against a silently-no-op erase variant.

### 1.2 Contributions (each disclosed and dated here)

1. A **three-way classifier** for OOB erase-trigger responses (`accepted | stale-wipe | error`) that distinguishes a *stale wedge* from a genuine rejection by signature, not by side effect.
2. A **fixed-order unstick recovery** whose ordering is itself the invention: job-queue force-clear → **BMC self-reset with reachability re-poll** → virtual-media eject → re-trigger with mandatory accepted-classification gate → forced pre-OS boot.
3. The **BMC-self-reset-to-drop-stale-flag** principle: treating an "impossible" BMC state as volatile controller state that a controller reboot clears, distinct from any host power action.
4. **Out-of-band completion sensing** by power-state convergence to all-off, gated by a **minimum-elapsed floor** that rejects the pre-boot transient-off race.
5. A **dual-channel sensing** design: a coarse binary completion channel (power state) plus a **rich progress channel built from periodic base64-decoded framebuffer screenshots**, the sole progress telemetry during firmware/pre-OS phases that expose no in-band agent.
6. A **cryptographic-erase silent-no-op guard** that substitutes an overwrite-class erase when self-encrypting media cannot be verified, preventing an erase that "completes" instantly yet wipes nothing.
7. A **wait-only re-attach mode** allowing an orchestrator that restarted mid-erase to rejoin an in-flight erase and sense its completion without re-triggering (idempotent resume).

### 1.3 What this document is for

It is a **defensive publication**. Its purpose is to place the above mechanism into the public domain as enabling, dated prior art so that no party may later obtain a patent that would prevent practitioners — including the author and the open-source community — from building it. The reference implementation is dual-licensed **AGPL-3.0-or-later + commercial** (commercial terms via Gus IT LLC). Nothing here is a product manual; it is a disclosure.

---

## 2. Problem and the inadequacy of prior art

### 2.1 The operational setting

Consider re-imaging a two-node bare-metal cluster (the setting that produced this work: Dell PowerEdge R640 nodes, iDRAC 9, Redfish 1.17, disks behind an HBA330 pass-through controller). When Disk 0 already holds an operating system, an unattended installer refuses to run silently — the Windows Setup path presents an **interactive "you started an upgrade… clean install?" dialog** that cannot be dismissed over the OOB channel (the BMC exposes only interactive KVM, no Redfish keystroke injection). The only reliable way to make the installer run hands-off is to make Disk 0 **empty first**, via an OOB `SystemErase` of all physical disks to RAW. Erasure therefore sits on the critical path of every automated re-image.

### 2.2 The three failure modes that motivate the invention

**(A) The stale wedge.** If an erase is interrupted — an orchestrator crash, a network drop, a power blip during the lifecycle-controller boot — the controller can retain an in-memory flag: *"an instance of Lifecycle Controller system configuration wipe is already running."* Thereafter **every** new erase trigger returns HTTP 400 with that message. Crucially, the flag is **stale**: no erase is running, the lifecycle-controller job count is zero, and the host simply boots its old OS. Re-triggering does nothing. Rebooting the *host* does nothing. In the field this manifested as one node silently 400-ing for an hour while its sibling erased normally — a divergence invisible unless each per-node HTTP response is inspected.

**(B) The silent no-op erase.** The controller offers multiple erase components. A cryptographic-erase component completes **instantly** on self-encrypting (ISE/SED) media by discarding the media key. On **non-self-encrypting** drives behind a pass-through HBA, the same component is **accepted and "completes" — but wipes nothing**. Disk 0 keeps its OS; the installer dialog returns. The job status lies by omission: success is reported for a no-op.

**(C) Invisible firmware-phase progress.** The erase runs inside the pre-OS lifecycle controller, and the subsequent installer runs inside a minimal pre-boot environment. Neither exposes an in-band management agent, SSH, or remote-management-protocol endpoint. Ping and in-band health polling are blind. A stalled erase, or a stalled installer sitting on an interactive dialog, is **completely invisible** to conventional telemetry — it looks identical to "still working."

### 2.3 Why existing approaches do not solve it

- **Vendor remedy is manual.** The documented fix for the stale wedge is an operator opening an interactive `racadm` session and clearing controller state by hand. It is not automated, not idempotent, not fan-out-safe across nodes, and not part of any pipeline.
- **Generic Redfish clients are stateless drivers.** Libraries and CLIs that wrap Redfish issue a call and surface the HTTP status. They do not model the erase subsystem as a stateful actuator, do not classify the stale-wedge signature distinctly from a generic 400, and have no recovery automaton.
- **Provisioning frameworks assume the primitive works.** Bare-metal lifecycle tools invoke an erase and either wait or poll a job resource. When the wedge presents (job count zero, trigger rejected), the job-polling model has nothing to poll and no notion that a *controller reset* is the corrective action.
- **In-band erase tools do not apply.** Secure-erase utilities that run inside a booted OS presuppose exactly the thing the pipeline is trying to achieve (a booted, controllable OS). The whole point here is that no such OS is reachable.
- **Completion detection by job status is unavailable/unreliable** precisely in the failure modes that matter: the wedge shows no job, and the no-op shows a false success. A **second, orthogonal sensing channel** is required.

The gap is therefore not a missing API call — every primitive call exists individually (which is why the prior-art risk on any single primitive is only *medium*). The gap is the **absence of a recovery automaton that composes them into a closed loop with dual-channel sensing**. That automaton is what this document discloses.

---

## 3. The mechanism in detail

### 3.1 Overview

The system is a state machine driven by an injectable BMC client interface (so it is testable offline and vendor-portable). It has two phases: a **per-host trigger/recovery phase** and a **global completion-sensing phase**. Constants that were empirically tuned in the field (erase-duration estimate, controller-reset settle window, poll cadences, minimum-elapsed floor, screenshot cadence) are treated as configuration and are marked **[WITHHELD — trade secret]**; the reference code ships safe illustrative defaults.

```mermaid
flowchart TD
  A[For each target host] --> B[Eject virtual media]
  B --> C[Issue erase trigger to BMC]
  C --> D{Classify response}
  D -->|accepted| E[Force pre-OS boot into erase env]
  D -->|stale-wipe| F[Unstick recovery]
  D -->|error| X[Abort: manual attention]
  F -->|recovered → accepted| E
  F -->|failed| X
  E --> G[All hosts triggered?]
  G -->|no| A
  G -->|yes| H[Completion sensing phase]
  H --> I{All hosts PowerState=Off\nAND elapsed ≥ floor?}
  I -->|no| J[Poll; periodic screenshot export]
  J --> I
  I -->|yes| K[Erase complete → disks RAW]
```

### 3.2 The three-way response classifier

Every erase-trigger response is reduced to exactly one of three classes by inspecting the raw response body, in priority order:

1. **`accepted`** — the body carries a success token. Two independent signatures are honoured so the classifier is robust across controller firmware revisions: a generic success message identifier and a vendor success sub-code. Either matches → accepted (the trigger created a real erase job that will run on the next pre-OS boot).
2. **`stale-wipe`** — the body carries the *wipe-already-running* signature (a case-insensitive match on the characteristic phrase). This is the wedge. It is deliberately distinguished from a generic error because its **remedy is specific** (unstick), whereas a generic error is fatal.
3. **`error:<message>`** — anything else. The human-readable message is extracted from the structured extended-info array for logging, and the host is failed (manual attention).

The classifier is **pure** (no side effects, no I/O), which makes the wedge detectable *by signature* rather than by observing a downstream side effect. This is what lets the automaton react in one round-trip instead of waiting to discover that nothing happened.

```mermaid
flowchart LR
  R[Raw trigger response] --> S1{success token?\n Base.1.12.Success or SYS413}
  S1 -->|yes| A[accepted]
  S1 -->|no| S2{matches\n'wipe is already running'?}
  S2 -->|yes| W[stale-wipe]
  S2 -->|no| E["error:extracted-message"]
```

### 3.3 The fixed-order unstick recovery

On `stale-wipe`, the automaton runs a **deterministic, fixed-order** recovery. The ordering is load-bearing; permuting it does not work.

```mermaid
stateDiagram-v2
  [*] --> ClearJobQueue
  ClearJobQueue: Force-clear LC job queue (JID_CLEARALL_FORCE)
  ClearJobQueue --> ResetBMC: settle delay
  ResetBMC: Reset the BMC itself (GracefulRestart)\nblock until management iface answers again
  ResetBMC --> BMCBack?: poll reachability
  BMCBack? --> EjectMedia: reachable (+ settle)
  BMCBack? --> Fail: timeout
  EjectMedia: Eject virtual media
  EjectMedia --> ReTrigger: 
  ReTrigger: Re-issue erase\nrequire classify == accepted
  ReTrigger --> ForceBoot: accepted
  ReTrigger --> Fail: not accepted
  ForceBoot: ForceRestart host into pre-OS erase env
  ForceBoot --> [*]: recovered
  Fail --> [*]: manual attention
```

Step by step, and why each step is where it is:

1. **Force-clear the lifecycle-controller job queue.** Any half-scheduled or orphaned job that could reconstitute the wedge after the reset is removed first. Done *before* the reset so the controller comes back clean.
2. **Reset the management controller itself, then block until it answers again.** This is the crux. The stale flag is **volatile state inside the controller**, not disk state and not host state. A *graceful controller restart* clears it. The automaton issues the controller reset, waits an initial settle, then **polls the controller's management endpoint until it returns a healthy status**, with an overall timeout; only then does it proceed. If the controller never returns, recovery fails (do not blindly continue against a dead controller). The distinction from a host reboot is essential: rebooting the host that is being erased does **nothing** to the flag.
3. **Eject virtual media.** With any installer ISO still attached, the forced pre-OS boot in the final step could **detour into the installer** instead of running the erase in the lifecycle controller. Ejecting guarantees the forced boot lands in the erase environment. Placed *after* the reset because the reset may reset media attachment expectations.
4. **Re-trigger the erase and require `accepted`.** The same classifier is applied to the re-trigger response. If it is not `accepted`, recovery has not succeeded and the host is failed — the automaton never proceeds on an unverified trigger.
5. **Force the host into the pre-OS erase environment.** The erase is a lifecycle-controller job that only executes on the next boot into that controller. The automaton forces that boot (ForceRestart if the host is on, power-on if off). Without this, the accepted job "sits queued" — a node stalled on an interactive dialog never reboots itself.

### 3.4 Out-of-band completion sensing (channel 1: power state)

Because job status is unreliable in exactly the failure modes that matter, completion is sensed through an **orthogonal physical proxy**: the erase runs in the lifecycle controller and the node **powers itself off when the erase finishes**. The automaton polls every target host's `PowerState` and declares completion when **all hosts report `Off`**.

A naive all-off test races against a transient: between issuing the forced boot and the erase actually starting, a host can momentarily read `Off`. The automaton therefore gates the all-off condition behind a **minimum-elapsed floor** — completion is accepted only when *both* every host is off *and* at least a floor of wall-clock time has elapsed since sensing began. The floor value is **[WITHHELD — trade secret]**; the reference default is illustrative. An overall timeout bounds the wait and, on expiry, reports "may still be running — inspect the progress channel" rather than a false success.

### 3.5 Dual-channel sensing (channel 2: decoded framebuffer screenshots)

Power state is a *binary* channel — it says done/not-done but nothing about *what is happening*. During firmware/pre-OS phases no in-band agent exists, so the automaton opens a **second channel from the only telemetry available: the controller's framebuffer**. On a fixed cadence it calls the controller's **server-screenshot export**, which returns the current console framebuffer as a **base64-encoded image**. The automaton **base64-decodes** the payload to bytes, validates it (image magic bytes), and persists/emits it as a timestamped progress artifact. This channel is what makes an otherwise-invisible stall observable: in the field it was a decoded screenshot — not any status API — that revealed a stalled installer sitting on an un-clickable interactive dialog. The two channels together form the **dual-channel sensing** that the completion phase relies on.

```mermaid
sequenceDiagram
  participant O as Orchestrator (state machine)
  participant B as BMC / Redfish
  participant H as Host (pre-OS)
  loop until all Off AND elapsed ≥ floor
    O->>B: GET PowerState (each host)
    B-->>O: On | Off  (channel 1)
    alt cadence reached
      O->>B: ExportServerScreenShot
      B-->>O: base64 framebuffer
      O->>O: base64-decode + validate + emit (channel 2)
    end
    O->>O: sleep(poll interval)
  end
  Note over O,H: all Off after floor ⇒ disks RAW ⇒ proceed to imaging
```

### 3.6 The cryptographic-erase silent-no-op guard

Before any trigger, the automaton passes the requested erase component through a guard. If the requested component is the **cryptographic-erase** class **and** the drive profile does **not** verify that every physical disk is self-encrypting (ISE/SED), the guard **substitutes an overwrite-class erase** and logs the substitution. This encodes the field finding that cryptographic erase is a silent no-op on non-self-encrypting media behind a pass-through HBA — accepted, "completed," and yet nothing wiped. The overwrite-class erase is the component that actually clears such media (and, contrary to intuition, is fast enough for operational use). The guard converts a data-integrity trap into a safe default.

### 3.7 Idempotent re-attach (wait-only mode)

An orchestrator can crash and restart *while an erase is already running*. Re-triggering in that state would either wedge the controller (creating the very stale flag the system recovers from) or be rejected. The automaton therefore supports a **wait-only re-attach mode**: skip the entire trigger/recovery phase and enter completion sensing directly, rejoining the in-flight erase and detecting its all-off completion. This makes the whole operation **idempotent under orchestrator restart**.

---

## 4. Data model

The automaton is largely stateless in memory, but for auditability and resume it persists an **erase-attempt ledger**. Each target host, per erase campaign, accumulates a row-per-attempt with the classification outcome and recovery trajectory, plus a stream of progress artifacts. A minimal relational shape (see `src/schema.sql`) is:

- **`erase_campaign`** — one row per invocation: campaign id, target host set, requested component, effective component (post-guard), mode (`trigger` | `wait-only`), floor/timeout config snapshot, started/ended timestamps, final result.
- **`erase_attempt`** — one row per (host, attempt): campaign id, host, attempt ordinal, raw-response fingerprint (never the credential-bearing URL), **classification** (`accepted` | `stale-wipe` | `error`), whether recovery ran, recovery outcome, timestamps.
- **`progress_artifact`** — one row per exported framebuffer: campaign id, host, elapsed-ms, byte length, validated image type, storage reference. The image bytes themselves live outside the row; the ledger stores only metadata so the audit trail carries no console-visible secrets.

The ledger's design rule: **store outcomes and metadata, never credentials or raw authenticated URLs**. Classification is the primary indexed dimension because the operationally interesting queries are "which hosts wedged?" and "how many recoveries succeeded on first re-trigger?"

---

## 5. Worked example

The scenario is the field case that produced the mechanism: two nodes, `node1` and `node2`. `node2` carries a **stale wedge** from a previously interrupted erase; `node1` is clean. The operator requests a cryptographic erase, but the drive profile cannot verify self-encrypting media.

1. **Guard.** Requested component = cryptographic-erase; drive profile `allISE = false`. The guard substitutes overwrite-class and logs the substitution. Effective component is now overwrite-class for both nodes.
2. **node1 trigger.** Eject media → issue erase → response carries the success sub-code → classify `accepted`. Host is on → ForceRestart into the lifecycle controller. Erase begins.
3. **node2 trigger.** Eject media → issue erase → response carries *"wipe is already running"* → classify `stale-wipe`. Enter recovery:
   - Force-clear job queue.
   - Reset the controller; poll its management endpoint; it goes unreachable for a controller-reboot window, then answers healthy; settle. The stale flag is now gone.
   - Eject media.
   - Re-trigger → response carries the success sub-code → classify `accepted`.
   - ForceRestart node2 into the lifecycle controller. Erase begins.
4. **Completion sensing.** Poll both nodes' power state. On the cadence, export and base64-decode each node's framebuffer, emitting timestamped progress artifacts (e.g. showing "Physical Disk Erase — tasks running normally"). Both nodes remain `On` while erasing.
5. **Convergence.** Each node powers off when its erase finishes. Once **both** read `Off` **and** the minimum-elapsed floor has passed, the automaton declares the campaign complete: disks are RAW, and the pipeline proceeds to imaging.

The reference implementation in `src/` reproduces this exact scenario **offline and deterministically** — a simulated BMC injects the stale wedge, models the controller reset dropping the flag, and drives power-state convergence on a virtual clock, so `node example.js` runs the full recovery end to end with no hardware, network, or credentials.

---

## 6. Prior-art delta

The individual primitives are documented by vendors and wrapped by generic clients; that is why the raw-primitive prior-art risk is *medium*. The **delta claimed here is the composition**: a closed-loop recovery automaton with dual-channel OOB sensing.

| Aspect | Prior art (individual primitives) | This disclosure (the delta) |
|---|---|---|
| Erase trigger | Documented Redfish/OEM erase action | Response **classified** three ways by signature, not status code alone |
| Stale "wipe already running" | Known symptom; vendor fix is **manual `racadm`** | **Auto-detected by signature** and auto-recovered in a fixed-order automaton |
| Fixing the wedge | Operator clears controller state by hand | **BMC self-reset** as the programmatic flag-drop, with reachability re-poll gate |
| Media eject | Documented action | **Sequenced** so a forced pre-OS boot cannot detour into an installer |
| Completion detection | Poll a job resource | **Out-of-band power-state convergence** with a **minimum-elapsed floor** (job resource is unreliable in the failure modes) |
| Progress during pre-OS | Interactive KVM only | **Periodic base64-decoded framebuffer export** as a programmatic progress channel |
| Crypto erase | Documented component | **Silent-no-op guard** substituting overwrite-class when self-encryption is unverified |
| Restart safety | Not addressed | **Wait-only re-attach** → idempotent resume |

**The honest novelty nub:** it is not any Redfish call and not "reboot the BMC" in isolation. It is the **automaton that classifies the wedge by signature, drops it by resetting the controller (not the host), re-verifies acceptance before proceeding, and then closes the loop with two orthogonal out-of-band sensing channels** — one binary (power), one rich (decoded framebuffer) — with a transient-race floor and an idempotent resume. No prior tooling composes these into automatic wedge detection and loop closure.

---

## 7. Claims

*These claims are written to delineate the disclosed subject matter as prior art. They are not patent claims; publication of this document places the subject matter in the public domain as of the publication date.*

**Independent claim 1.** A computer-implemented method for automated recovery and completion of a destructive disk-erase operation driven over an out-of-band management channel to a baseboard management controller (BMC), the method comprising: (a) issuing an erase-trigger command to the BMC for a target host; (b) classifying the BMC's response into one of at least three classes — *accepted*, *stale-wipe*, and *error* — wherein *accepted* is determined by presence of a success token, *stale-wipe* is determined by presence of a signature indicating an erase is already running, and *error* otherwise; (c) responsive to the *stale-wipe* class, executing a deterministic fixed-order recovery comprising force-clearing the controller's job queue, resetting the BMC itself and blocking until the BMC's management interface returns a healthy status or a timeout elapses, ejecting virtual media, re-issuing the erase-trigger command, requiring that the re-issued response classify as *accepted*, and forcing the target host to boot into a pre-operating-system erase environment; and (d) sensing completion out-of-band by polling host power state and declaring completion when all target hosts report powered-off after at least a minimum elapsed time.

**Claim 2.** The method of claim 1 wherein resetting the BMC itself drops a volatile in-controller flag that caused the *stale-wipe* response, and wherein resetting the target host does not drop said flag.

**Claim 3.** The method of claim 1 wherein classifying is a pure function of the response body, detecting the *stale-wipe* class by a case-insensitive match of a wipe-already-running phrase and the *accepted* class by either of at least two distinct success signatures for firmware-revision robustness.

**Claim 4.** The method of claim 1 wherein the minimum elapsed time defeats a transient power-off race occurring between forcing the pre-OS boot and the erase actually commencing.

**Claim 5.** The method of claim 1 further comprising, during erase, exporting the BMC framebuffer on a periodic cadence, base64-decoding the exported payload to image bytes, validating the bytes against an image signature, and emitting the result as a timestamped progress artifact, said artifact constituting the sole progress channel during firmware phases.

**Claim 6.** The method of claim 5 wherein completion sensing comprises two orthogonal channels: a binary channel derived from host power state and a rich channel derived from the decoded framebuffer artifacts.

**Claim 7.** The method of claim 1 further comprising, prior to issuing the erase-trigger, guarding a requested erase component such that a cryptographic-erase component is substituted with an overwrite-class component when the target drives are not verified to be self-encrypting.

**Claim 8.** The method of claim 7 wherein the substitution prevents an erase that is accepted and reported complete by the BMC while wiping no data on non-self-encrypting media.

**Claim 9.** The method of claim 1 wherein ejecting virtual media within the fixed-order recovery prevents the forced pre-OS boot from detouring into an installer environment.

**Claim 10.** The method of claim 1 wherein force-clearing the job queue precedes resetting the BMC so that the controller returns from reset without a job capable of reconstituting the stale flag.

**Claim 11.** The method of claim 1 wherein resetting the BMC comprises issuing a graceful controller restart followed by polling a controller management resource until a healthy HTTP status is returned, bounded by a configurable timeout, and failing recovery if the timeout elapses.

**Claim 12.** The method of claim 1 wherein classification and recovery are performed independently per target host across a plurality of hosts, such that one host may be recovered from *stale-wipe* while another proceeds from *accepted*.

**Claim 13.** The method of claim 1 further comprising a wait-only re-attach mode that skips the trigger and recovery of steps (a)–(c) and enters completion sensing directly to rejoin an in-flight erase, rendering the operation idempotent under orchestrator restart.

**Claim 14.** The method of claim 1 wherein the BMC access is provided through an injectable client interface abstracting the erase-trigger, job-queue clear, controller-reset, reachability probe, media-eject, power-control, power-state, and framebuffer-export operations, rendering the automaton vendor-portable and testable without hardware.

**Claim 15.** The method of claim 1 further comprising, on timeout of completion sensing, reporting an indeterminate result that directs inspection of the progress channel rather than declaring success.

**Claim 16.** A non-transitory computer-readable medium storing instructions that, when executed, perform the method of any of claims 1–15.

**Claim 17.** A system comprising a processor and memory configured to perform the method of any of claims 1–15, wherein empirically-tuned timing parameters — including erase-duration estimate, controller-reset settle window, poll cadences, minimum elapsed floor, and screenshot cadence — are supplied as configuration.

---

## Appendix A — Injectable BMC client contract

The automaton depends only on the following operations (see `src/README.md`): `systemErase(host, component) → rawResponse`; `jobQueueClear(host)`; `managerReset(host)`; `managerReachable(host) → bool`; `vmediaEject(host)`; `power(host, resetType)`; `powerState(host) → 'On'|'Off'`; `exportScreenshot(host) → base64`. Any transport (Redfish over HTTPS, a vendor SDK, or a simulator) satisfying this contract can drive the automaton.

## Appendix B — Withheld constants

The following are treated as **[WITHHELD — trade secret]** and supplied only as illustrative defaults in the reference code: overwrite-class erase duration estimate per node/media mix; controller-reset initial-wait and settle windows; completion poll interval; **minimum-elapsed completion floor**; screenshot cadence; overall completion timeout. Their *existence and role* are disclosed; their field-tuned *values* are not.

## Appendix C — Deposit and dating

This document, committed to a public Git repository, is content-addressed by its commit SHA and dated 2026-07-03. The commit history and this metadata table jointly establish the priority date for the disclosed subject matter.

## Appendix D — License

Reference implementation and documents: **AGPL-3.0-or-later**, with a **commercial license** available from Gus IT LLC (Florida, USA), contact gus@gusit.de. The defensive-publication text itself is released for public reproduction as prior art.
