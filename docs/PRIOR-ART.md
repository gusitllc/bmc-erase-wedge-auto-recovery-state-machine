
# Prior art

This section situates the disclosure against real, publicly documented material. The individual OOB primitives are well documented — which is exactly why the prior-art risk on any *single* primitive is **medium**, and why the disclosed novelty is the *composition* into a closed-loop recovery automaton with dual-channel sensing.

## References

1. **DMTF Redfish Specification (DSP0266)** and the **Redfish Schema Bundle (DSP8010)** — define `ComputerSystem.Reset`, `Manager.Reset`, `PowerState`, and `VirtualMedia.InsertMedia`/`EjectMedia`. These give the generic power, controller-reset, and virtual-media primitives, but define no erase-wedge detection or recovery semantics. (dmtf.org/standards/redfish)
2. **Dell iDRAC9 / Lifecycle Controller Redfish API Reference Guide** — documents the OEM actions `DellLCService.SystemErase` (with erase components including overwrite-class and cryptographic-erase), `DellJobService.DeleteJobQueue` (`JID_CLEARALL_FORCE`), and `DellLCService.ExportServerScreenShot`. Documents each action in isolation; the *stale-wipe wedge* and its automated recovery are not a documented workflow.
3. **Dell `racadm` CLI reference** and Dell knowledge-base guidance on clearing a stuck/queued lifecycle-controller task — the vendor's remedy for the wedge is a **manual, interactive** operator session (`racadm`/console), not an automated closed loop.
4. **DMTF `python-redfish-library` (sushy)** and **OpenStack Ironic `redfish` hardware type** — generic Redfish drivers and a bare-metal provisioning framework. Ironic's `erase_devices` cleaning step assumes the erase primitive works and polls task/job resources; it has no notion of a stale-wipe signature, no BMC-self-reset recovery, and no framebuffer progress channel.
5. **NIST SP 800-88 Rev. 1, *Guidelines for Media Sanitization*** — establishes the *Clear/Purge/Destroy* taxonomy and the distinction between cryptographic erase (only valid on self-encrypting media) and overwrite. Motivates the crypto-erase guard but describes policy, not an OOB automaton.
6. **T13/T10 SANITIZE and Cryptographic Erase device commands; SED/ISE (Opal/Enterprise) background** — explains why cryptographic erase is a no-op on non-self-encrypting drives. Device-level; not an orchestration.
7. **PNG (ISO/IEC 15948) signature bytes** — the 8-byte magic used to validate a decoded framebuffer export as a real image on the rich sensing channel.

## Delta table

| Capability | Documented in prior art | Missing from prior art (this disclosure adds) |
|---|---|---|
| Erase trigger, media eject, power/controller reset, screenshot export | Yes (refs 1–2) | Their **composition into a recovery automaton** |
| Stale "wipe already running" symptom | Yes, as a symptom (ref 3) | **Automatic signature detection + programmatic recovery** |
| Wedge remedy | Manual `racadm`/console (ref 3) | **BMC-self-reset with reachability re-poll**, unattended |
| Completion detection | Job/task polling (ref 4) | **OOB power-state convergence + minimum-elapsed floor** (job polling fails in the wedge/no-op cases) |
| Pre-OS progress | Interactive KVM only | **Periodic base64-decoded framebuffer as a programmatic channel** |
| Crypto-erase safety | Policy taxonomy (refs 5–6) | **Runtime guard substituting overwrite-class when SED unverified** |
| Restart safety | — | **Wait-only idempotent re-attach** |

## The honest novelty nub

Every call used here can be found in refs 1–2, and the wedge symptom and its manual fix in ref 3. If someone claimed only "call `SystemErase`," or only "reboot the iDRAC," that would be anticipated. **What is not anticipated** is the specific automaton: *classify the erase response by signature into accepted/stale-wipe/error; on stale-wipe run the fixed order clear-queue → reset-the-controller-itself-and-re-poll → eject-media → re-trigger-gated-on-accepted → force-pre-OS-boot; then close the loop with two orthogonal out-of-band channels — binary power-state convergence behind a transient-race floor, and a rich progress channel built by base64-decoding periodic framebuffer exports — plus a crypto-erase no-op guard and an idempotent wait-only re-attach.* That closed loop, treating the OOB erase subsystem as a wedgeable stateful actuator whose stale state is dropped by resetting the controller rather than the host, is the disclosed and dated contribution.
