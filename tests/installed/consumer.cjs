'use strict';
const assert = require('node:assert/strict');
assert.equal(require('reflexloop-cu/motor').createMotorObserver,
             require('./node_modules/reflexloop-cu/examples/motor.cjs').createMotorObserver);
const vision = require('reflexloop-cu');
const table = require('reflexloop-cu/playwright');
const switches = require('reflexloop-cu/switch');
assert.deepEqual(Object.keys(vision).sort(), Object.keys(require('reflexloop-vision')).sort());
assert.deepEqual(Object.keys(switches).sort(), ['createHarnessSwitchPilot','createSwitchPilot']);
for (const fn of [require('reflexloop-cu/motor').createMotorObserver, vision.createVisionRouter, vision.createSelectionRouter,
  table.attachDraftTable, table.attachSwitchPanel, require('reflexloop-cu/cue').createCueRouter,
  require('reflexloop-cu/harness').createHarness, ...Object.values(switches)]) {
  assert.equal(typeof fn, 'function');
}
table.createDraftMemory().clear();
assert.throws(() => require('reflexloop-cu/vision/vault.cjs'), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });
