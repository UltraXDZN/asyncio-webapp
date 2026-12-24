'use strict';
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

async function run() {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(10000);
    const errors = [];
    const sent = [];
    const scenarios = ['http', 'semaphore', 'lock', 'event', 'condition', 'timeout', 'retry', 'cancel'];
    page.on('pageerror', error => errors.push(error.message));
    page.on('websocket', socket => {
      socket.on('framesent', frame => sent.push(JSON.parse(frame.payload)));
    });
    await page.goto('http://127.0.0.1:8090/#/live');
    const frame = page.frameLocator('#stage-frame');
    const field = name => frame.locator(`[name="${name}"]`);
    for (const mode of scenarios) {
      const scenario = ['timeout', 'retry', 'cancel'].includes(mode) ? 'http' : mode;
      await field('scenario').selectOption(scenario);
      await field('latency_ms').fill(mode === 'cancel' ? '1500' : '80');
      if (scenario === 'http') {
        await field('timeout_ms').fill(mode === 'timeout' ? '10' : '2000');
        await field('retries').fill(mode === 'retry' ? '1' : '0');
        await field('fail_times').fill(mode === 'retry' ? '1' : '0');
      }
      const before = sent.length;
      await frame.locator('#run').click();
      if (mode === 'cancel') {
        await frame.locator('#log [data-kind="request"]').first().waitFor();
        await frame.locator('#cancel').click();
        await frame.getByText('Run cancelled.').waitFor();
      } else {
        await frame.getByText('Recording complete. Replay runs locally.').waitFor();
        const kinds = await frame.locator('#log li').evaluateAll(rows => rows.map(row => row.dataset.kind));
        assert.ok(kinds.includes(mode === 'timeout' ? 'timeout' : 'completed'), mode);
        assert.equal(kinds.includes('failed'), mode === 'timeout', mode);
        if (mode === 'retry') assert.ok(kinds.includes('retry') && kinds.includes('backoff'));
        const state = () => frame.locator('#tasks').innerText();
        const end = await state();
        const log = frame.locator('#log');
        const current = log.locator('li:first-child[aria-current="step"]');
        const rows = await log.locator('li').allTextContents();
        assert.ok(rows.every((row, i) => !i || parseInt(row.slice(1)) < parseInt(rows[i - 1].slice(1))));
        await log.evaluate(el => { el.scrollTop = el.scrollHeight; });
        assert.ok(await current.evaluate(el => Math.abs(el.getBoundingClientRect().top - el.parentElement.getBoundingClientRect().top) < 2));
        await page.locator('#btn-back').click();
        assert.equal(await current.textContent(), rows[1]);
        await page.locator('#btn-step').click();
        assert.equal(await current.textContent(), rows[0]);
        assert.equal(await state(), end);
      }
      assert.equal(sent.length, before + 1, 'Expected exactly one submission including replay');
      assert.equal(sent.at(-1).scenario, scenario);
      console.log('PASS', mode);
    }
    // Browser privacy tools can block HTTP probes while allowing live runs.
    let httpChecks = 0;
    await page.route('**/health', route => {
      httpChecks++;
      return route.abort('blockedbyclient');
    });
    const sockets = [];
    page.on('websocket', ws => sockets.push(new URL(ws.url()).pathname));
    await page.reload();
    const badges = page.locator('.health');
    await page.waitForFunction(() => document.querySelector('.health').textContent === 'Online');
    assert.deepEqual(await badges.allTextContents(), ['Online', 'Online']);
    assert.deepEqual(sockets, ['/ws/status']);
    assert.equal(httpChecks, 0);
    console.log('PASS automatic WebSocket status before running Python');
    await page.routeWebSocket('**/ws/status', ws => ws.close());
    await page.reload();
    await page.waitForFunction(() => document.querySelector('.health').textContent === 'Status unknown');
    assert.deepEqual(await badges.allTextContents(), ['Status unknown', 'Status unknown']);
    await field('scenario').selectOption('lock');
    await frame.locator('#run').click();
    await frame.getByText('Recording complete. Replay runs locally.').waitFor();
    await page.waitForFunction(() => document.querySelector('.health').textContent === 'Online');
    await page.locator('#check-server').evaluate(button => button.click());
    await page.waitForFunction(() => !document.getElementById('check-server').disabled);
    assert.deepEqual(await badges.allTextContents(), ['Online', 'Online']);
    console.log('PASS blocked health check with working Live Python');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
