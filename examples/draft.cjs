// Run from a consumer project with Playwright and the installed package.
// Only this private, offline page receives input. No model, login or submit.
'use strict';
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { attachDraftTable } = require('reflexloop-cu/playwright');

async function main() {
  const browser = await chromium.launch({ headless: true });
  const instruction = 'Preview the earliest delivery';
  let table;
  try {
    const page = await browser.newPage({ offline: true, serviceWorkers: 'block' });
    await page.setContent('<style>table{font:18px Arial}th,td,caption{padding:8px}</style><table></table>');
    table = await attachDraftTable({
      page, discover: true, reversibleDraft: true,
      // Substitute your own decision provider here. Return one exact label.
      decide({ rows }) {
        return [...rows].sort((a, b) => a.values.Due.localeCompare(b.values.Due))[0].text;
      },
      approve(task, goal, { mapping }) {
        return task.instruction === instruction && mapping.checkColumn === 'Preview' &&
          goal.on === true && task.rows.some(row => row.text === goal.text);
      }
    });
    const decisions = [];
    for (const days of [[1,2,3,4], [2,5,6,7], [5,4,3,1], [7,1,4,6], [2,4,1,6], [8,21,15]]) {
      // The host prepares the next independent draft between requests.
      await page.locator('table').evaluate((t, { instruction, days }) => {
        t.innerHTML = '<caption></caption><thead><tr><th>Delivery</th><th>Due</th><th>Preview</th></tr></thead>';
        t.caption.textContent = instruction;
        const body = t.createTBody();
        days.forEach((day, i) => {
          const row = body.insertRow();
          row.insertCell().textContent = (days.length === 3 ? ['Lake','Pine','Fog'] : ['Oak','Fir','Ash','Yew'])[i];
          row.insertCell().textContent = '2026-10-' + String(day).padStart(2,'0');
          row.insertCell().innerHTML = '<input type="checkbox">';
        });
      }, { instruction, days });
      const result = await table.run({ instruction, on: true, reuseChoice: true });
      assert.equal(result.status, 'changed', result.reason);
      // Check the business outcome separately, even on a local hit.
      const actual = await page.locator('input').evaluateAll(boxes => boxes.map(b => b.checked));
      assert.deepEqual(actual, days.map(day => day === Math.min(...days)));
      decisions.push(result.choice);
    }
    for (const { source, stage } of decisions) console.log(source, stage);
    assert.equal(decisions.at(-1).source, 'local');
  } finally {
    try { await table?.close(); } finally { await browser.close(); }
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
