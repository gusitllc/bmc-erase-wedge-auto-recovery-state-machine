// example.js — run the two-node field scenario end to end, OFFLINE.
//
//   node1: clean, erases normally.
//   node2: carries a STALE wedge from an interrupted erase -> auto-recovered
//          by resetting the simulated controller.
// Operator requested CryptographicErasePD but SED is unverified -> the guard
// substitutes OverwritePD for both nodes.
//
// Deterministic: a virtual clock makes the multi-minute scenario run instantly.
// SPDX-License-Identifier: AGPL-3.0-or-later

import { runWipe, classifyEraseResponse, guardEraseComponent } from './core.js';
import { makeClock, makeFakeBmc } from './stubs.js';

async function main() {
  const clock = makeClock();
  const hosts = ['node1', 'node2'];
  const bmc = makeFakeBmc(clock, {
    // small durations so the demo converges quickly on the virtual clock
    node1: { staleFlag: false, allISE: false, eraseDurationMs: 3 * 60_000 },
    node2: { staleFlag: true, allISE: false, eraseDurationMs: 3 * 60_000 },
  });

  console.log('--- classifier self-check ---');
  console.log('  success  ->', classifyEraseResponse('{"MessageId":"SYS413"}'));
  console.log('  stale    ->', classifyEraseResponse('a wipe is already running'));
  console.log(
    '  error    ->',
    classifyEraseResponse('{"error":{"@Message.ExtendedInfo":[{"Message":"bad component"}]}}'),
  );

  console.log('\n--- crypto-erase guard ---');
  console.log(
    '  requested CryptographicErasePD, SED unverified ->',
    guardEraseComponent('CryptographicErasePD', { allISE: false }, (m) => console.log('   ' + m)),
  );

  console.log('\n--- run erase-wedge auto-recovery ---');
  const ok = await runWipe(bmc, hosts, {
    component: 'CryptographicErasePD',
    driveProfile: { allISE: false },
    // deterministic injected time; demo-scaled knobs (production = [WITHHELD]):
    sleep: clock.sleep,
    now: clock.now,
    minElapsedMs: 2 * 60_000,
    screenshotEveryMs: 1 * 60_000,
    pollMs: 30_000,
    timeoutMs: 30 * 60_000,
    onScreenshot: (h, shot, el) =>
      console.log(
        `    [screenshot] ${h} @+${Math.round(el / 60000)}m ` +
          `bytes=${shot?.bytes} png=${shot?.isPng}`,
      ),
  });

  console.log(`\nRESULT: ${ok ? 'COMPLETE — disks RAW' : 'INDETERMINATE — inspect progress channel'}`);
  process.exitCode = ok ? 0 : 1;
}

main().catch((e) => {
  console.error('FATAL:', e.message);
  process.exitCode = 2;
});
