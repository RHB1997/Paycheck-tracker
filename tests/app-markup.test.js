import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('category drag controls are connected to the elements used by the app', async () => {
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  for (const id of ['category-drop-help', 'category-drop-zones', 'category-drop-status', 'category-override-label', 'category-preview-label']) {
    assert.match(html, new RegExp(`\\bid=["']${id}["']`), `Missing app element #${id}`);
  }
});

test('money inputs use grouped decimal text fields and currency is limited to USD and IQD', async () => {
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /<select name="currencyCode">\s*<option value="USD"/);
  assert.match(html, /<option value="IQD"/);
  assert.doesNotMatch(html, /<input name="currencyCode"/);
  assert.match(html, /<input name="pay" type="text" inputmode="decimal"/);
  assert.match(html, /<input name="amount" type="text" inputmode="decimal"/);
  assert.match(html, /id="export-backup"/);
  assert.match(html, /id="import-backup"/);
});

test('exposes a labeled entry sort menu in the activity heading', async () => {
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /<label for="activity-sort"/);
  assert.match(html, /id="activity-sort"/);
  for (const value of ['date-desc', 'amount-desc', 'amount-asc', 'category']) {
    assert.match(html, new RegExp(`option value="${value}"`));
  }
  assert.match(html, /activity-heading-actions[\s\S]*id="activity-sort"/);
});

test('follows the template flow: top actions, summary totals, account breakdowns, then history', async () => {
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  for (const id of ['add-paycheck', 'add-entry', 'export-backup', 'import-backup', 'paycheck-history-chart', 'summary-section-title']) {
    assert.equal((html.match(new RegExp(`id="${id}"`, 'g')) ?? []).length, 1, `Expected exactly one #${id}`);
  }
  assert.match(html, /class="template-top"[\s\S]*class="summary-section"[\s\S]*class="content-grid"[\s\S]*class="panel history-panel"/);
  assert.match(html, /class="quick-action-buttons"[\s\S]*id="add-paycheck"[\s\S]*id="add-entry"/);
  assert.match(html, /data-i18n="summaryTotals"/);
  assert.match(html, /data-i18n="accountBreakdowns"/);
  assert.doesNotMatch(html, /template-actions panel/);
});

test('provides a category spending tab with adjacent totals and chart regions', async () => {
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /href="#category-spending"/);
  assert.match(html, /id="category-spending"/);
  assert.match(html, /id="category-spending-content"/);
  assert.match(html, /id="category-spending"[\s\S]*class="panel history-panel"/);
  assert.match(html, /app\.js\?v=category-period-v1/);
  assert.match(html, /data-category-scope="all"/);
  assert.match(html, /data-category-scope="selected"/);
  assert.match(html, /data-category-scope="monthly"/);
  assert.match(html, /data-category-scope="yearly"/);
  assert.match(html, /<label for="category-period"/);
  assert.match(html, /<select id="category-period"/);
});

test('shows separate individual and overall remaining summary values', async () => {
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /data-i18n="remaining"[\s\S]*id="remaining-total"/);
  assert.match(html, /data-i18n="overallRemaining"[\s\S]*id="overall-remaining-total"/);
  assert.match(html, /id="overall-remaining-usd"/);
});

test('includes a mobile long-press category picker dialog', async () => {
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /id="category-picker-dialog"/);
  assert.match(html, /id="category-picker-options"[^>]*role="listbox"/);
  assert.match(html, /id="category-picker-form"/);
  assert.doesNotMatch(html, /category-picker-error/);
});
