
# Figures

This document collects the mechanism's diagrams with explanatory captions. All diagrams are Mermaid; they are the same automaton depicted from complementary angles: control flow, classification, recovery states, and dual-channel sensing.

## Figure 1 — Top-level control flow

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
  E --> G{All hosts triggered?}
  G -->|no| A
  G -->|yes| H[Completion sensing]
  H --> I{All Off AND elapsed ≥ floor?}
  I -->|no| J[Poll + periodic screenshot]
  J --> I
  I -->|yes| K[Disks RAW → image]
```

**Caption.** The automaton runs a per-host trigger/recovery phase, then a single global sensing phase. The only three exits are: proceed (accepted), recover (stale-wipe), or abort (error). Recovery re-enters the accepted path only after re-verifying an accepted classification — the machine never proceeds on an unverified trigger.

## Figure 2 — Three-way response classifier

```mermaid
flowchart LR
  R[Raw trigger response] --> S1{success token?}
  S1 -->|Base.1.12.Success or SYS413| A[accepted]
  S1 -->|no| S2{'wipe is already running'?}
  S2 -->|yes| W[stale-wipe]
  S2 -->|no| E["error: extracted message"]
```

**Caption.** Classification is a pure function of the response body. The stale-wedge is detected **by signature**, in the same round-trip as the trigger, rather than by later observing that nothing happened. Two distinct success signatures are honoured so the classifier survives controller firmware revisions.

## Figure 3 — Fixed-order unstick recovery state machine

```mermaid
stateDiagram-v2
  [*] --> ClearJobQueue
  ClearJobQueue --> ResetBMC
  ResetBMC --> BMCBack
  BMCBack --> EjectMedia: reachable + settle
  BMCBack --> Fail: timeout
  EjectMedia --> ReTrigger
  ReTrigger --> ForceBoot: accepted
  ReTrigger --> Fail: not accepted
  ForceBoot --> [*]: recovered
  Fail --> [*]: manual attention
```

**Caption.** The ordering is the invention. Clearing the job queue first prevents a job from reconstituting the stale flag after reset. **Resetting the BMC itself** — not the host — drops the volatile flag; the machine blocks on a reachability re-poll before continuing. Media eject precedes the re-trigger so the forced pre-OS boot cannot detour into an installer. The re-trigger is gated by a mandatory accepted classification.

## Figure 4 — Dual-channel out-of-band sensing

```mermaid
sequenceDiagram
  participant O as Orchestrator
  participant B as BMC
  loop until all Off AND elapsed ≥ floor
    O->>B: GET PowerState (per host)
    B-->>O: On | Off  (channel 1: binary)
    alt cadence reached
      O->>B: ExportServerScreenShot
      B-->>O: base64 framebuffer
      O->>O: decode + validate + emit (channel 2: rich)
    end
    O->>O: sleep(poll interval)
  end
```

**Caption.** Completion cannot be trusted to a job resource (the wedge shows no job; a no-op shows false success). Two orthogonal channels are used instead: a binary power-state channel that answers done/not-done, and a rich framebuffer channel — periodic base64-decoded console screenshots — that answers *what is happening*. The rich channel is the only progress telemetry during firmware/pre-OS phases with no in-band agent, and is what makes an otherwise-invisible stall observable.

## Figure 5 — Crypto-erase silent-no-op guard

```mermaid
flowchart TD
  C[requested component] --> Q{crypto-erase?}
  Q -->|no| P[use requested]
  Q -->|yes| S{all drives ISE/SED verified?}
  S -->|yes| P2[use crypto-erase]
  S -->|no| G[substitute overwrite-class + log]
```

**Caption.** A cryptographic erase "completes" instantly but wipes nothing on non-self-encrypting media behind a pass-through HBA. The guard converts that data-integrity trap into a safe default by substituting an overwrite-class erase unless self-encryption is verified for every physical disk.
