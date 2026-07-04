// core.js — BMC Erase-Wedge Auto-Recovery state machine (clean-room reference).
//
// Dependency-free ESM. NO real BMC/Redfish, NO credentials, NO network.
// The automaton is a PURE state machine: every side effect goes through an
// injected BMC client; every timing/log call is injectable. This makes it
// vendor-portable and deterministically testable offline (see example.js).
//
// Empirically field-tuned constants are marked [WITHHELD — trade secret];
// the defaults below are safe illustrative placeholders only.
//
// SPDX-License-Identifier: AGPL-3.0-or-later
// (c) 2026 Gus IT LLC — commercial license available: gus@gusit.de

export const ERASE_ACCEPTED = 'accepted';
export const ERASE_STALE = 'stale-wipe';

export const COMPONENT_OVERWRITE = 'OverwritePD';
export const COMPONENT_CRYPTO = 'CryptographicErasePD';

// ---------------------------------------------------------------------------
// 1) Three-way response classifier — a PURE function of the response body.
//    accepted | stale-wipe | error:<message>
// ---------------------------------------------------------------------------
export function classifyEraseResponse(raw) {
  const text = typeof raw === 'string' ? raw : JSON.stringify(raw ?? '');
  // Two distinct success signatures for firmware-revision robustness.
  if (/"Base\.1\.12\.Success"|Base\.1\.12\.Success|SYS413/.test(text)) {
    return ERASE_ACCEPTED;
  }
  // The stale wedge: an interrupted erase left an in-controller flag that
  // rejects every trigger while nothing is actually running.
  if (/wipe is already running/i.test(text)) return ERASE_STALE;
  let msg = 'unknown';
  try {
    const o = typeof raw === 'object' && raw ? raw : JSON.parse(text);
    msg = o?.error?.['@Message.ExtendedInfo']?.[0]?.Message ?? 'unknown';
  } catch {
    msg = 'unparseable';
  }
  return `error:${msg}`;
}

// ---------------------------------------------------------------------------
// 2) Crypto-erase silent-no-op guard. CryptographicErasePD "completes"
//    instantly yet wipes NOTHING on non-self-encrypting media behind a
//    pass-through HBA. Substitute an overwrite-class erase unless every PD is
//    verified self-encrypting.
// ---------------------------------------------------------------------------
export function guardEraseComponent(component, driveProfile = {}, log = () => {}) {
  const req = component || COMPONENT_OVERWRITE;
  if (req === COMPONENT_CRYPTO && driveProfile.allISE !== true) {
    log(
      `GUARD: ${COMPONENT_CRYPTO} is a silent no-op on non-ISE/SED drives; ` +
        `substituting ${COMPONENT_OVERWRITE}`,
    );
    return COMPONENT_OVERWRITE;
  }
  return req;
}

// ---------------------------------------------------------------------------
// 3) Decode the rich sensing channel: base64 framebuffer -> validated bytes.
// ---------------------------------------------------------------------------
export function decodeScreenshot(b64) {
  if (!b64) return null;
  const buf = Buffer.from(b64, 'base64');
  const isPng = buf.length >= 8 && buf.subarray(0, 4).toString('hex') === '89504e47';
  return { bytes: buf.length, isPng };
}

// ---------------------------------------------------------------------------
// Timing/behaviour defaults. Field-tuned values are [WITHHELD — trade secret];
// these placeholders keep the reference runnable.
// ---------------------------------------------------------------------------
function withDefaults(o = {}) {
  return {
    sleep: o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
    now: o.now ?? (() => Date.now()),
    log: o.log ?? ((m) => console.log('  ' + m)),
    onScreenshot: o.onScreenshot,
    waitOnly: o.waitOnly ?? false,
    component: o.component,
    driveProfile: o.driveProfile ?? {},
    // --- [WITHHELD — trade secret] production values; illustrative defaults: ---
    postClearMs: o.postClearMs ?? 5_000,
    resetInitialWaitMs: o.resetInitialWaitMs ?? 30_000,
    resetSettleMs: o.resetSettleMs ?? 15_000,
    resetTimeoutMs: o.resetTimeoutMs ?? 600_000,
    resetPollMs: o.resetPollMs ?? 10_000,
    pollMs: o.pollMs ?? 30_000,
    minElapsedMs: o.minElapsedMs ?? 5 * 60_000,
    timeoutMs: o.timeoutMs ?? 240 * 60_000,
    screenshotEveryMs: o.screenshotEveryMs ?? 15 * 60_000,
  };
}

// ---------------------------------------------------------------------------
// 4) Reset the BMC ITSELF (not the host) and block until it answers again.
//    This is what drops the stale in-controller flag.
// ---------------------------------------------------------------------------
export async function idracReset(bmc, host, opts) {
  await bmc.managerReset(host); // GracefulRestart of the controller
  await opts.sleep(opts.resetInitialWaitMs);
  const t0 = opts.now();
  for (;;) {
    if (await bmc.managerReachable(host)) {
      await opts.sleep(opts.resetSettleMs);
      return true;
    }
    if (opts.now() - t0 >= opts.resetTimeoutMs) return false;
    await opts.sleep(opts.resetPollMs);
  }
}

// ---------------------------------------------------------------------------
// 5) Fixed-order unstick recovery. Ordering is load-bearing.
// ---------------------------------------------------------------------------
export async function eraseUnstick(bmc, host, component, opts) {
  opts.log(`${host}: clearing job queue + rebooting BMC to drop the stale wipe flag`);
  await bmc.jobQueueClear(host); // clear first, so no job reconstitutes the flag
  await opts.sleep(opts.postClearMs);
  const back = await idracReset(bmc, host, opts); // reset the CONTROLLER, re-poll
  if (!back) {
    opts.log(`${host}: BMC did not come back`);
    return false;
  }
  await bmc.vmediaEject(host); // so the forced pre-OS boot can't detour to installer
  const raw = await bmc.systemErase(host, component);
  const st = classifyEraseResponse(raw);
  opts.log(`${host}: re-trigger -> ${st}`);
  if (st !== ERASE_ACCEPTED) return false; // never proceed on an unverified trigger
  await bmc.power(host, 'ForceRestart'); // force the pre-OS erase boot
  return true;
}

// ---------------------------------------------------------------------------
// 6) Per-host trigger with classification + recovery branch.
// ---------------------------------------------------------------------------
export async function triggerErase(bmc, host, component, opts) {
  await bmc.vmediaEject(host);
  const raw = await bmc.systemErase(host, component);
  const st = classifyEraseResponse(raw);
  opts.log(`${host}: trigger SystemErase ${component} -> ${st}`);

  if (st === ERASE_STALE) {
    const ok = await eraseUnstick(bmc, host, component, opts);
    if (!ok) throw new Error(`${host}: UNSTICK FAILED — manual attention needed`);
    return 'recovered';
  }
  if (st !== ERASE_ACCEPTED) {
    throw new Error(`${host}: SystemErase rejected (${st})`);
  }
  // Accepted: the erase is an LC job that only runs on the next pre-OS boot.
  const ps = await bmc.powerState(host);
  await bmc.power(host, ps === 'On' ? 'ForceRestart' : 'On');
  return 'accepted';
}

// ---------------------------------------------------------------------------
// 7) Dual-channel completion sensing:
//    channel 1 (binary) = power-state convergence to all-off after a floor;
//    channel 2 (rich)   = periodic base64-decoded framebuffer screenshots.
// ---------------------------------------------------------------------------
export async function waitForCompletion(bmc, hosts, opts) {
  const t0 = opts.now();
  let nextShot = opts.screenshotEveryMs;
  for (;;) {
    const el = opts.now() - t0;
    let offs = 0;
    for (const h of hosts) {
      if ((await bmc.powerState(h)) === 'Off') offs++;
    }
    opts.log(`+${Math.round(el / 60000)}m  ${offs}/${hosts.length} powered off`);

    if (el >= nextShot) {
      for (const h of hosts) {
        const shot = decodeScreenshot(await bmc.exportScreenshot(h));
        opts.onScreenshot?.(h, shot, el);
      }
      nextShot += opts.screenshotEveryMs;
    }

    // minElapsed floor defeats the pre-boot transient-off race.
    if (offs === hosts.length && el >= opts.minElapsedMs) {
      opts.log('ALL OFF — erase complete. Disks are RAW.');
      return true;
    }
    if (el >= opts.timeoutMs) {
      opts.log('TIMEOUT — erase may still be running; inspect the progress channel.');
      return false;
    }
    await opts.sleep(opts.pollMs);
  }
}

// ---------------------------------------------------------------------------
// 8) Orchestrator. Supports wait-only re-attach (idempotent resume).
// ---------------------------------------------------------------------------
export async function runWipe(bmc, hosts, userOpts = {}) {
  const opts = withDefaults(userOpts);
  const component = guardEraseComponent(opts.component, opts.driveProfile, opts.log);

  if (!opts.waitOnly) {
    opts.log(`== Erase (${component}) on ${hosts.length} host(s): trigger, verify, recover ==`);
    for (const h of hosts) {
      await triggerErase(bmc, h, component, opts);
    }
    opts.log('all hosts: erase accepted + booted into the erase env. Waiting for all-off.');
  } else {
    opts.log('== wait-only re-attach: skipping trigger, sensing completion ==');
  }
  return waitForCompletion(bmc, hosts, opts);
}
