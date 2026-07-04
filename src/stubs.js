// stubs.js — a simulated BMC + virtual clock for offline, deterministic demos.
//
// Reproduces the field behaviours the automaton must handle:
//   * a STALE wedge (every trigger 400s with "wipe is already running"),
//   * resetting the CONTROLLER dropping that stale flag,
//   * CryptographicErasePD being a silent NO-OP on non-ISE media,
//   * power-state convergence to Off when the erase finishes.
//
// NO network, NO credentials, NO real Redfish. Illustrative only.
// SPDX-License-Identifier: AGPL-3.0-or-later

export function makeClock() {
  let t = 0;
  return {
    now: () => t,
    // sleep advances the virtual clock instantly => deterministic, instant runs.
    sleep: async (ms) => {
      t += ms;
    },
  };
}

// hostConfigs: { host: { staleFlag?, allISE?, eraseDurationMs?, bmcRebootMs? } }
export function makeFakeBmc(clock, hostConfigs) {
  const state = {};
  for (const [h, c] of Object.entries(hostConfigs)) {
    state[h] = {
      power: 'On',
      staleFlag: !!c.staleFlag,
      allISE: !!c.allISE,
      eraseDurationMs: c.eraseDurationMs ?? 65 * 60_000,
      bmcRebootMs: c.bmcRebootMs ?? 90_000,
      eraseStart: null, // set when a forced pre-OS boot runs an accepted erase
      pendingAccepted: false,
      vmedia: true,
      idracDownUntil: null,
    };
  }

  // Erase completes -> node powers itself Off.
  const refresh = (h) => {
    const s = state[h];
    if (s.eraseStart != null && clock.now() - s.eraseStart >= s.eraseDurationMs) {
      s.power = 'Off';
    }
  };

  const okSuccess = () =>
    JSON.stringify({ '@Message.ExtendedInfo': [{ MessageId: 'SYS413', Message: 'accepted' }] });
  const staleErr = () =>
    JSON.stringify({
      error: {
        '@Message.ExtendedInfo': [
          { Message: 'An instance of Lifecycle Controller system configuration wipe is already running' },
        ],
      },
    });

  return {
    async systemErase(h, component) {
      const s = state[h];
      if (s.staleFlag) return staleErr(); // the wedge: 400 while nothing runs
      if (component === 'CryptographicErasePD' && !s.allISE) {
        // silent no-op: accepted, but nothing is scheduled to run
        s.pendingAccepted = false;
        return okSuccess();
      }
      s.pendingAccepted = true; // a real erase job now awaits the pre-OS boot
      return okSuccess();
    },
    async jobQueueClear(h) {
      void h;
      return '{}';
    },
    async managerReset(h) {
      const s = state[h];
      s.idracDownUntil = clock.now() + s.bmcRebootMs;
      s.staleFlag = false; // resetting the CONTROLLER drops the stale flag
      return '{}';
    },
    async managerReachable(h) {
      const s = state[h];
      return s.idracDownUntil == null || clock.now() >= s.idracDownUntil;
    },
    async vmediaEject(h) {
      state[h].vmedia = false;
      return '{}';
    },
    async power(h, type) {
      const s = state[h];
      if (type === 'ForceRestart' || type === 'On') {
        s.power = 'On';
        if (s.pendingAccepted && s.eraseStart == null) s.eraseStart = clock.now();
      }
      return '{}';
    },
    async powerState(h) {
      refresh(h);
      return state[h].power;
    },
    async exportScreenshot(h) {
      void h;
      // a minimal valid PNG signature as the "console framebuffer"
      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      return png.toString('base64');
    },
    _state: state,
  };
}
