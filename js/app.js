import { categorySpendingEntries, categoryPeriods, currentCategoryPeriod } from './category-periods.js';
import { inferCategory, CATEGORIES, resolveEntryCategory } from './categories.js';
import { categoryOverridePatch, entryDescription } from './entries.js';
import { sortEntries } from './entry-sort.js';
import { renderPaycheckHistoryChart } from './paycheck-chart.js';
import { createBackup, isBackupDue, parseBackup } from './backup.js';
import { getUsdRateSnapshot, convertMinorToUsdMinor, convertRemainingToUsdMinor } from './exchange-rates.js';
import { translate } from './i18n.js?v=category-period-v1';
import { defaultFractionDigitsForCurrency, formatDate, formatMoney, formatMoneyInput, parseAmountToMinorUnits, summarize } from './money.js';
import { LocalStore } from './storage.js';

const store = new LocalStore();
const $ = (selector) => document.querySelector(selector);
const paycheckDialog = $('#paycheck-dialog');
const entryDialog = $('#entry-dialog');
const confirmDialog = $('#confirm-dialog');
const LANGUAGE_KEY = 'paycheck-tracker-language-v1';
let language = 'en';
try { language = localStorage.getItem(LANGUAGE_KEY) === 'ar' ? 'ar' : 'en'; } catch { /* Use English if browser storage is unavailable. */ }
let selectedId = null;
let editingPaycheckId = null;
let editingEntryId = null;
let pendingDelete = null;
let dragState = null;
let categoryPickerEntryId = null;
let categoryPickerValue = null;
let entrySort = 'date-desc';
let categorySpendingScope = 'all';
const selectedCategoryPeriods = { monthly: null, yearly: null };
let customCategoryNames = new Map();

function t(key, values) { return translate(language, key, values); }
function locale() { return language === 'ar' ? 'ar-IQ' : 'en-US'; }
function h(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}
function cash(amount, code, digits) { return formatMoney(amount, code, digits, locale()); }
function paycheckCash(amount, paycheck) { return cash(amount, paycheck.currencyCode, paycheck.fractionDigits); }
function usdCash(minor) { return Number.isSafeInteger(minor) ? cash(minor, 'USD', 2) : t('usdUnavailable'); }
function recordUsdLabel(record) {
  if (!Number.isSafeInteger(record.usdMinor)) return t('usdUnavailable');
  const amount = cash(record.usdMinor, 'USD', 2);
  if (record.currencyCode === 'USD') return t('usdDirect', { amount });
  const asOf = record.usdRateAsOf ?? record.usdRateCapturedAt;
  return t('usdApprox', { amount, date: asOf ? formatDate(asOf, locale()) : '—' });
}
function categoryName(category, text = '', kind = 'expense') {
  if (customCategoryNames.has(category)) return customCategoryNames.get(category);
  const key = CATEGORIES.includes(category) ? category : inferCategory(text || category, kind);
  return t(`category.${key}`);
}
function expenseCategoryOptions(customCategories = store.listCustomCategories()) {
  return [...CATEGORIES.filter((key) => key !== 'savings').map((id) => ({ id, name: t(`category.${id}`) })), ...customCategories];
}
function moveExpenseToCategory(paycheckId, entryId, category) {
  const paycheck = store.getPaycheck(paycheckId);
  const entry = paycheck?.entries?.find((item) => item.id === entryId);
  if (!paycheck || !entry || !category) return false;
  store.saveEntry(paycheck.id, categoryOverridePatch(entry, category));
  $('#category-drop-status').textContent = t('categoryDropDone', { category: categoryName(category) });
  render();
  return true;
}
function refreshCustomCategoryOptions() {
  const select = $('#entry-form').elements.categoryOverride;
  const optgroup = select.querySelector('optgroup');
  optgroup.replaceChildren(...store.listCustomCategories().map((item) => new Option(item.name, item.id)));
  optgroup.hidden = optgroup.children.length === 0;
}
function renderCustomCategoryList() {
  const categories = store.listCustomCategories();
  $('#custom-category-list').innerHTML = categories.length ? categories.map((item) =>
    `<li><span>${h(item.name)}</span><button type="button" class="button button-secondary" data-remove-category="${h(item.id)}">${h(t('deleteCategory'))}</button></li>`).join('')
    : `<li class="custom-category-empty">${h(t('noCustomCategories'))}</li>`;
}
function openCategoryPicker(entryId) {
  const entry = store.listEntries(selectedId).find((item) => item.id === entryId);
  if (!entry) return;
  categoryPickerEntryId = entryId;
  const options = expenseCategoryOptions();
  const wheel = $('#category-picker-options');
  categoryPickerValue = options.some(({ id }) => id === entry.category) ? entry.category : inferCategory(entry.note, 'expense');
  wheel.innerHTML = options.map(({ id, name }) => `<button type="button" class="wheel-option${id === categoryPickerValue ? ' is-selected' : ''}" role="option" aria-selected="${id === categoryPickerValue}" data-wheel-category="${h(id)}">${h(name)}</button>`).join('');
  $('#category-picker-dialog').showModal();
  requestAnimationFrame(() => wheel.querySelector('.is-selected')?.scrollIntoView({ block: 'center' }));
}
function selectWheelCategory(option) {
  categoryPickerValue = option.dataset.wheelCategory;
  $('#category-picker-options').querySelectorAll('.wheel-option').forEach((item) => {
    const selected = item === option;
    item.classList.toggle('is-selected', selected);
    item.setAttribute('aria-selected', String(selected));
  });
}
function syncWheelSelection() {
  const wheel = $('#category-picker-options');
  const center = wheel.getBoundingClientRect().top + wheel.clientHeight / 2;
  const option = [...wheel.querySelectorAll('.wheel-option')].sort((a, b) =>
    Math.abs(a.getBoundingClientRect().top + a.offsetHeight / 2 - center) - Math.abs(b.getBoundingClientRect().top + b.offsetHeight / 2 - center))[0];
  if (option) selectWheelCategory(option);
}
function translateError(error) {
  if (error.code) return t(error.code, error.values);
  if (error.name === 'QuotaExceededError' || error.name === 'SecurityError') return t('storageError');
  if (/valid amount|Decimal places/i.test(error.message)) return t('invalidAmount');
  if (/too large/i.test(error.message)) return t('amountTooLarge');
  return error.message || t('storageError');
}
function applyLanguage() {
  document.documentElement.lang = language;
  document.documentElement.dir = language === 'ar' ? 'rtl' : 'ltr';
  document.title = language === 'ar' ? 'راتبي — أموالك بصورة أوضح' : 'Paycheck — money, in perspective';
  document.querySelectorAll('[data-i18n]').forEach((element) => {
    element.textContent = t(element.dataset.i18n);
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach((element) => {
    element.placeholder = t(element.dataset.i18nPlaceholder);
  });
  document.querySelectorAll('[data-i18n-aria-label]').forEach((element) => {
    element.setAttribute('aria-label', t(element.dataset.i18nAriaLabel));
  });
  $('#language-toggle').textContent = language === 'ar' ? 'English' : 'العربية';
  $('#language-toggle').setAttribute('aria-label', language === 'ar' ? 'Switch to English' : 'التبديل إلى العربية');
  $('#today-label').textContent = new Intl.DateTimeFormat(locale(), { month: 'long', year: 'numeric' })
    .format(new Date()).toLocaleUpperCase(language === 'ar' ? 'ar-IQ' : 'en-US');
}

function sumUsd(records) {
  if (!records.length || records.some((record) => !Number.isSafeInteger(record.usdMinor))) return null;
  return records.reduce((total, record) => total + record.usdMinor, 0);
}

function renderPaycheckHistory(paychecks) {
  $('#paycheck-history-chart').innerHTML = renderPaycheckHistoryChart(paychecks, {
    money: (minor) => usdCash(minor),
    date: (value) => formatDate(value, locale()),
    emptyMessage: t('historyChartEmpty'),
    chartLabel: (count) => t('historyChartLabel', { count }),
  });
}

function renderCategorySpending(paychecks) {
  const totals = new Map();
  const selectedPaycheck = paychecks.find((item) => item.id === selectedId);
  const isPeriod = categorySpendingScope === 'monthly' || categorySpendingScope === 'yearly';
  const periodControls = $('#category-period-controls');
  const periodSelect = $('#category-period');
  periodControls.hidden = !isPeriod;
  let period = null;
  if (isPeriod) {
    const monthly = categorySpendingScope === 'monthly';
    const current = currentCategoryPeriod(categorySpendingScope);
    const periods = categoryPeriods(paychecks, categorySpendingScope);
    period = periods.includes(selectedCategoryPeriods[categorySpendingScope])
      ? selectedCategoryPeriods[categorySpendingScope] : current;
    const format = new Intl.DateTimeFormat(locale(), {
      year: 'numeric', ...(monthly ? { month: 'long' } : {}), calendar: 'gregory', timeZone: 'UTC',
    });
    const label = (value) => format.format(new Date(`${monthly ? value : value + '-01'}-01T12:00:00Z`));
    $('#category-period-label').textContent = t(monthly ? 'categoryMonth' : 'categoryYear');
    periodSelect.replaceChildren(...periods.map((value) => new Option(label(value), value)));
    periodSelect.value = period;
    $('#category-spending-note').textContent = t('periodCategoryNote', { period: label(period) });
  } else {
    $('#category-spending-note').textContent = t(categorySpendingScope === 'selected' ? 'selectedCategoryNote' : 'overallCategoryNote');
  }
  document.querySelectorAll('[data-category-scope]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.categoryScope === categorySpendingScope)));
  for (const { paycheck, entry } of categorySpendingEntries(paychecks, categorySpendingScope, selectedId, period)) {
    const key = customCategoryNames.has(entry.category)
      ? entry.category : (CATEGORIES.includes(entry.category) ? entry.category : inferCategory(entry.note, 'expense'));
    const current = totals.get(key) ?? { key, name: categoryName(key, entry.note), amount: 0, currencies: new Map() };
    current.amount += entry.usdMinor;
    const code = entry.currencyCode ?? paycheck.currencyCode;
    const digits = entry.fractionDigits ?? paycheck.fractionDigits;
    const nativeKey = `${code}:${digits}`;
    current.currencies.set(nativeKey, (current.currencies.get(nativeKey) ?? 0) + entry.amountMinor);
    totals.set(key, current);
  }
  const rows = [...totals.values()].sort((a, b) => b.amount - a.amount);
  const total = rows.reduce((sum, row) => sum + row.amount, 0);
  const host = $('#category-spending-content');
  if (!rows.length) {
    host.innerHTML = `<div class="category-spending-empty">${h(categorySpendingScope === 'selected' && !selectedPaycheck ? t('categorySelectPaycheck') : t(isPeriod ? 'periodCategoryEmpty' : 'categorySpendingEmpty'))}</div>`;
    return;
  }
  const max = rows[0].amount || 1;
  host.innerHTML = `<div class="category-spending-list" role="list">${rows.map((row) =>
    `<div class="category-spending-row" role="listitem"><span class="category-spending-name">${h(row.name)}</span><div class="category-spending-values">${[...row.currencies].map(([nativeKey, amount]) => { const [code, digits] = nativeKey.split(':'); return `<strong>${h(cash(amount, code, Number(digits)))}</strong>`; }).join('')}<span class="category-usd">${h(usdCash(row.amount))}</span></div><span class="category-share">${total ? Math.round(row.amount / total * 100) : 0}%</span></div>`).join('')}</div><div class="category-spending-chart" role="img" aria-label="${h(t('categorySpendingChart'))}">${rows.map((row) =>
    `<div class="category-bar-row"><span>${h(row.name)}</span><div class="category-bar-track"><i style="width:${Math.max(2, row.amount / max * 100)}%"></i></div></div>`).join('')}</div>`;
}

function setFormattedMoneyInput(input, fractionDigits) {
  const cursor = input.selectionStart ?? input.value.length;
  const prefix = input.value.slice(0, cursor).replace(/[٠-٩]/g, '0').replace(/[۰-۹]/g, '0');
  const relevantBefore = (prefix.match(/[0-9.٫]/g) ?? []).length;
  input.value = formatMoneyInput(input.value, fractionDigits);
  if (relevantBefore === 0) { input.setSelectionRange(0, 0); return; }
  let seen = 0;
  let nextCursor = input.value.length;
  for (let index = 0; index < input.value.length; index += 1) {
    if (/[0-9.]/.test(input.value[index])) seen += 1;
    if (seen >= relevantBefore) { nextCursor = index + 1; break; }
  }
  input.setSelectionRange(nextCursor, nextCursor);
}

function moneyPlaceholder(digits) { return digits === 0 ? '0' : `0.${'0'.repeat(digits)}`; }

function render() {
  const paychecks = store.listPaychecks();
  const customCategories = store.listCustomCategories();
  customCategoryNames = new Map(customCategories.map(({ id, name }) => [id, name]));
  const paycheckTotals = new Map(paychecks.map((item) => [item.id, summarize(item, item.entries)]));
  renderPaycheckHistory(paychecks);
  if (!paychecks.some((item) => item.id === selectedId)) selectedId = paychecks[0]?.id ?? null;
  renderCategorySpending(paychecks);
  $('#paycheck-list').innerHTML = paychecks.length ? paychecks.map((item) => {
    const totals = paycheckTotals.get(item.id);
    const name = item.label || t('paycheck');
    return `<div class="paycheck-row ${item.id === selectedId ? 'selected' : ''}" data-select-paycheck="${item.id}" tabindex="0" role="button" aria-label="${h(name)}, ${paycheckCash(totals.payMinor, item)}">
      <span class="paycheck-symbol" aria-hidden="true">▤</span><div class="paycheck-info"><div class="paycheck-name">${h(name)}</div><div class="paycheck-date">${formatDate(item.payDate, locale())}</div></div>
      <div class="paycheck-amount">${paycheckCash(totals.payMinor, item)}<div class="paycheck-net-label">${t('takeHome')}</div><div class="fx-equivalent">${h(recordUsdLabel(item))}</div></div>
      <div class="row-actions"><button class="icon-button" data-menu="paycheck" data-id="${item.id}" aria-label="${h(t('edit'))} ${h(name)}" aria-haspopup="true">···</button></div></div>`;
  }).join('') : `<div class="empty-state"><div class="empty-symbol" aria-hidden="true">＋</div><strong>${t('noPaychecksTitle')}</strong><br>${t('noPaychecksBody')}</div>`;

  const paycheck = store.getPaycheck(selectedId);
  const entries = paycheck ? store.listEntries(paycheck.id) : [];
  const displayEntries = sortEntries(entries, entrySort, (item) => categoryName(item.category, item.note, item.kind));
  const totals = paycheck ? paycheckTotals.get(paycheck.id) : null;
  $('#backup-reminder').hidden = !isBackupDue(store.read().lastBackupAt);
  $('#category-drop-help').hidden = !paycheck;
  const dropCategories = expenseCategoryOptions(customCategories);
  $('#category-drop-zones').innerHTML = paycheck ? dropCategories.map(({ id, name }) =>
    `<span class="category-drop-zone" data-drop-category="${h(id)}" aria-label="${h(name)}" title="${h(name)}">${h(name)}</span>`).join('') : '';
  $('#add-entry').disabled = !paycheck;
  $('#activity-title').textContent = paycheck ? (paycheck.label || t('paycheckActivity')) : t('recentActivity');
  if (!paycheck) {
    ['pay-total', 'expenses-total', 'savings-total', 'remaining-total', 'overall-remaining-total'].forEach((id) => { $(`#${id}`).textContent = '—'; });
    ['pay-usd', 'expenses-usd', 'savings-usd', 'remaining-usd', 'overall-remaining-usd'].forEach((id) => { $(`#${id}`).textContent = ''; });
    $('#pay-note').textContent = t('selectPaycheck');
    ['expenses-note', 'savings-note', 'remaining-note'].forEach((id) => { $(`#${id}`).textContent = t('fromSelected'); });
    $('#net-track-fill').style.width = '0%';
    $('#activity-list').innerHTML = `<div class="empty-state"><div class="empty-symbol" aria-hidden="true">⌁</div><strong>${t('activityEmptyTitle')}</strong><br>${t('activityEmptyBody')}</div>`;
    return;
  }
  const expenseEntries = entries.filter((item) => item.kind === 'expense');
  const savingEntries = entries.filter((item) => item.kind === 'saving');
  const expensesUsd = sumUsd(expenseEntries);
  const savingsUsd = sumUsd(savingEntries);
  const remainingUsd = convertRemainingToUsdMinor(paycheck, totals.remainingMinor);
  $('#pay-total').textContent = paycheckCash(totals.payMinor, paycheck);
  $('#expenses-total').textContent = paycheckCash(totals.expensesMinor, paycheck);
  $('#savings-total').textContent = paycheckCash(totals.savingsMinor, paycheck);
  $('#remaining-total').textContent = paycheckCash(totals.remainingMinor, paycheck);
  $('#pay-usd').textContent = recordUsdLabel(paycheck);
  $('#expenses-usd').textContent = usdCash(expensesUsd);
  $('#savings-usd').textContent = usdCash(savingsUsd);
  $('#remaining-usd').textContent = usdCash(remainingUsd);
  const remainingByCurrency = new Map();
  const overallUsdParts = paychecks.map((item) => convertRemainingToUsdMinor(item, paycheckTotals.get(item.id).remainingMinor));
  for (const item of paychecks) {
    const balance = paycheckTotals.get(item.id).remainingMinor;
    const key = `${item.currencyCode}:${item.fractionDigits}`;
    remainingByCurrency.set(key, (remainingByCurrency.get(key) ?? 0) + balance);
  }
  $('#overall-remaining-total').textContent = [...remainingByCurrency].map(([key, amount]) => {
    const [code, digits] = key.split(':');
    return cash(amount, code, Number(digits));
  }).join(' · ') || '—';
  $('#overall-remaining-usd').textContent = overallUsdParts.some((value) => !Number.isSafeInteger(value)) ? t('usdUnavailable') : usdCash(overallUsdParts.reduce((sum, value) => sum + value, 0));
  $('#pay-note').textContent = t('paycheck');
  $('#expenses-note').textContent = `${expenseEntries.length} ${expenseEntries.length === 1 ? t('entry') : t('entries')}`;
  $('#savings-note').textContent = `${savingEntries.length} ${savingEntries.length === 1 ? t('entry') : t('entries')}`;
  $('#remaining-note').textContent = t('fromSelected');
  $('#net-track-fill').style.width = `${totals.payMinor > 0 ? Math.max(0, Math.min(100, totals.remainingMinor / totals.payMinor * 100)) : 0}%`;
  $('#activity-sort').disabled = !paycheck;
  $('#activity-sort').value = entrySort;
  $('#activity-list').innerHTML = displayEntries.length ? displayEntries.map((item) => {
    const saving = item.kind === 'saving';
    const code = item.currencyCode || paycheck.currencyCode;
    const digits = item.fractionDigits ?? paycheck.fractionDigits;
    const description = entryDescription(item) || categoryName(item.category, item.note, item.kind);
    return `<div class="activity-row ${!saving ? 'activity-row-draggable' : ''}" data-entry-row="${item.id}"><span class="activity-symbol ${saving ? 'saving' : 'expense'}" aria-hidden="true">${saving ? '⌖' : '↘'}</span>
      ${!saving ? `<span class="drag-handle" aria-label="${h(t('categoryDragHandle'))}" title="${h(t('categoryDragHandle'))}" data-drag-entry="${item.id}">⠿</span>` : ''}
      <div class="activity-info"><div class="activity-name" dir="auto">${h(description)}</div><div class="activity-meta">${h(categoryName(item.category, item.note, item.kind))} · ${formatDate(item.occurredAt, locale())}</div><div class="fx-equivalent">${h(recordUsdLabel(item))}</div></div>
      <div class="activity-amount ${saving ? 'saving' : 'expense'}">${saving ? '+' : '−'}${cash(item.amountMinor, code, digits)}</div>
      <div class="row-actions"><button class="icon-button" data-menu="entry" data-id="${item.id}" aria-label="${h(t('edit'))} ${h(description)}" aria-haspopup="true">···</button></div></div>`;
  }).join('') : `<div class="empty-state"><div class="empty-symbol" aria-hidden="true">⌁</div><strong>${t('noActivityTitle')}</strong><br>${t('noActivityBody')}</div>`;
}

function openPaycheck(item = null) {
  editingPaycheckId = item?.id ?? null;
  const form = $('#paycheck-form');
  form.reset();
  form.elements.label.value = item?.label ?? '';
  form.elements.payDate.value = item?.payDate ?? new Date().toISOString().slice(0, 10);
  const currencyCode = item?.currencyCode ?? 'USD';
  const currencySelect = form.elements.currencyCode;
  [...currencySelect.options].filter((option) => option.dataset.legacyCurrency === 'true').forEach((option) => option.remove());
  if (![...currencySelect.options].some((option) => option.value === currencyCode)) {
    const legacyOption = new Option(`${currencyCode} (${t('existingCurrency')})`, currencyCode);
    legacyOption.dataset.legacyCurrency = 'true';
    currencySelect.add(legacyOption);
  }
  currencySelect.value = currencyCode;
  form.elements.fractionDigits.value = String(item?.fractionDigits ?? defaultFractionDigitsForCurrency(currencyCode));
  form.elements.pay.value = item ? (item.payMinor / 10 ** item.fractionDigits).toFixed(item.fractionDigits) : '';
  setFormattedMoneyInput(form.elements.pay, Number(form.elements.fractionDigits.value));
  form.elements.pay.placeholder = moneyPlaceholder(Number(form.elements.fractionDigits.value));
  const currencyLocked = Boolean(item?.entries?.length);
  form.elements.currencyCode.disabled = currencyLocked;
  $('#currency-lock-hint').hidden = !currencyLocked;
  $('#currency-lock-hint').textContent = currencyLocked ? t('currencyLock') : '';
  $('#paycheck-dialog-title').textContent = t(item ? 'editPaycheckTitle' : 'addPaycheckTitle');
  $('#paycheck-error').textContent = '';
  paycheckDialog.showModal();
}

function updateCategoryPreview() {
  const kind = $('#entry-form').elements.kind.value;
  const override = $('#entry-form').elements.categoryOverride.value;
  const resolved = resolveEntryCategory($('#entry-form').elements.note.value, kind, override, [...customCategoryNames.keys()]);
  $('#category-preview').textContent = categoryName(resolved.category);
  $('#category-preview-label').textContent = t(resolved.categorySource === 'manual' ? 'categorySelected' : 'categorySuggested');
  $('#category-override-label').hidden = kind === 'saving';
}

function openEntry(item = null) {
  const paycheck = store.getPaycheck(selectedId);
  if (!paycheck) return;
  editingEntryId = item?.id ?? null;
  const form = $('#entry-form');
  form.reset();
  refreshCustomCategoryOptions();
  form.elements.kind.value = item?.kind ?? 'expense';
  form.elements.note.value = item ? entryDescription(item) : '';
  form.elements.categoryOverride.value = item?.categorySource === 'manual' ? item.category : 'auto';
  form.elements.amount.value = item ? (item.amountMinor / 10 ** (item.fractionDigits ?? paycheck.fractionDigits)).toFixed(item.fractionDigits ?? paycheck.fractionDigits) : '';
  setFormattedMoneyInput(form.elements.amount, paycheck.fractionDigits);
  form.elements.amount.placeholder = moneyPlaceholder(paycheck.fractionDigits);
  $('#entry-currency-label').textContent = `(${paycheck.currencyCode})`;
  $('#entry-dialog-title').textContent = t(item ? 'editEntryTitle' : 'addEntryTitle');
  $('#entry-error').textContent = '';
  updateCategoryPreview();
  entryDialog.showModal();
}

function menuFor(button) {
  document.querySelectorAll('.row-menu').forEach((menu) => menu.remove());
  const menu = document.createElement('div');
  menu.className = 'row-menu';
  menu.innerHTML = `<button type="button" data-action="edit">${t('edit')}</button><button type="button" class="delete-action" data-action="delete">${t('menuDelete')}</button>`;
  button.parentElement.append(menu);
  menu.addEventListener('click', (event) => {
    const action = event.target.closest('[data-action]')?.dataset.action;
    if (!action) return;
    const id = Number(button.dataset.id);
    const kind = button.dataset.menu;
    menu.remove();
    if (action === 'edit') kind === 'paycheck' ? openPaycheck(store.getPaycheck(id)) : openEntry(store.listEntries(selectedId).find((entry) => entry.id === id));
    else confirmDelete(kind, id);
  });
}

function confirmDelete(kind, id) {
  pendingDelete = { kind, id, paycheckId: selectedId };
  const isPaycheck = kind === 'paycheck';
  $('#confirm-title').textContent = t(isPaycheck ? 'deletePaycheck' : 'deleteEntry');
  $('#confirm-copy').textContent = t(isPaycheck ? 'deletePaycheckCopy' : 'deleteEntryCopy');
  confirmDialog.showModal();
}

function withSubmitState(form, message, work) {
  const submit = form.querySelector('[type="submit"]');
  const error = form.querySelector('.form-error');
  submit.disabled = true;
  error.textContent = message;
  return work().catch((reason) => { error.textContent = translateError(reason); })
    .finally(() => { submit.disabled = false; if (error.textContent === t('rateLoading')) error.textContent = ''; });
}

$('#language-toggle').addEventListener('click', () => {
  language = language === 'en' ? 'ar' : 'en';
  try { localStorage.setItem(LANGUAGE_KEY, language); } catch { /* Language can still change for this session. */ }
  applyLanguage();
  refreshCustomCategoryOptions();
  if ($('#categories-dialog').open) renderCustomCategoryList();
  render();
  if (paycheckDialog.open) {
    $('#paycheck-dialog-title').textContent = t(editingPaycheckId ? 'editPaycheckTitle' : 'addPaycheckTitle');
    $('#currency-lock-hint').textContent = editingPaycheckId && store.getPaycheck(editingPaycheckId)?.entries.length ? t('currencyLock') : '';
  }
  if (entryDialog.open) { $('#entry-dialog-title').textContent = t(editingEntryId ? 'editEntryTitle' : 'addEntryTitle'); updateCategoryPreview(); }
});
$('#add-paycheck').addEventListener('click', () => openPaycheck());
$('#add-paycheck-inline').addEventListener('click', () => openPaycheck());
$('#add-entry').addEventListener('click', () => openEntry());
$('#paycheck-form').elements.pay.addEventListener('input', (event) => setFormattedMoneyInput(event.currentTarget, Number($('#paycheck-form').elements.fractionDigits.value)));
$('#entry-form').elements.amount.addEventListener('input', (event) => {
  const paycheck = store.getPaycheck(selectedId);
  if (paycheck) setFormattedMoneyInput(event.currentTarget, paycheck.fractionDigits);
});
$('#paycheck-form').elements.currencyCode.addEventListener('change', (event) => {
  const form = $('#paycheck-form');
  form.elements.fractionDigits.value = String(defaultFractionDigitsForCurrency(event.currentTarget.value));
  setFormattedMoneyInput(form.elements.pay, Number(form.elements.fractionDigits.value));
  form.elements.pay.placeholder = moneyPlaceholder(Number(form.elements.fractionDigits.value));
});
function exportBackup() {
  try {
    const createdAt = new Date().toISOString();
    store.markBackupCreated(createdAt);
    const contents = JSON.stringify(createBackup(store.read(), createdAt), null, 2);
    const url = URL.createObjectURL(new Blob([contents], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `paycheck-tracker-backup-${createdAt.slice(0, 10)}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    $('#backup-status').textContent = t('backupDownloaded');
    render();
  } catch (error) { $('#backup-status').textContent = translateError(error); }
}
$('#export-backup').addEventListener('click', exportBackup);
$('#reminder-backup').addEventListener('click', exportBackup);
$('#import-backup').addEventListener('click', () => $('#backup-file').click());
$('#backup-file').addEventListener('change', async (event) => {
  const file = event.currentTarget.files?.[0];
  if (!file) return;
  try {
    const imported = parseBackup(await file.text());
    const current = store.read();
    if ((current.paychecks.length || current.customCategories.length) && !window.confirm(t('restoreConfirm'))) return;
    store.replaceAll(imported);
    selectedId = null;
    $('#backup-status').textContent = t('backupRestored');
    render();
  } catch (error) { $('#backup-status').textContent = translateError(error); }
  finally { event.currentTarget.value = ''; }
});
$('#manage-categories').addEventListener('click', () => { renderCustomCategoryList(); $('#category-error').textContent = ''; $('#category-save-status').textContent = ''; $('#custom-category-name').value = ''; $('#categories-dialog').showModal(); });
$('#categories-form').addEventListener('submit', (event) => {
  event.preventDefault();
  try {
    store.saveCustomCategory($('#custom-category-name').value);
    $('#custom-category-name').value = '';
    $('#category-error').textContent = '';
    $('#category-save-status').textContent = t('categoryAdded');
    renderCustomCategoryList(); refreshCustomCategoryOptions(); render();
  } catch (error) { $('#category-save-status').textContent = ''; $('#category-error').textContent = translateError(error); }
});
$('#custom-category-list').addEventListener('click', (event) => {
  const button = event.target.closest('[data-remove-category]');
  if (!button) return;
  store.deleteCustomCategory(button.dataset.removeCategory);
  renderCustomCategoryList(); refreshCustomCategoryOptions(); render();
});
$('#entry-form').elements.kind.addEventListener('change', updateCategoryPreview);
$('#entry-form').elements.note.addEventListener('input', updateCategoryPreview);
$('#entry-form').elements.categoryOverride.addEventListener('change', updateCategoryPreview);
$('#paycheck-list').addEventListener('click', (event) => {
  const menuButton = event.target.closest('[data-menu]');
  if (menuButton) { event.stopPropagation(); menuFor(menuButton); return; }
  const row = event.target.closest('[data-select-paycheck]');
  if (row) { selectedId = Number(row.dataset.selectPaycheck); render(); }
});
$('#paycheck-list').addEventListener('keydown', (event) => {
  if ((event.key === 'Enter' || event.key === ' ') && event.target.matches('[data-select-paycheck]')) {
    event.preventDefault(); selectedId = Number(event.target.dataset.selectPaycheck); render();
  }
});
$('#activity-list').addEventListener('click', (event) => { const button = event.target.closest('[data-menu]'); if (button) menuFor(button); });
$('#activity-sort').addEventListener('change', (event) => { entrySort = event.currentTarget.value; render(); });
document.querySelectorAll('[data-category-scope]').forEach((button) => button.addEventListener('click', () => { categorySpendingScope = button.dataset.categoryScope; renderCategorySpending(store.listPaychecks()); }));
$('#category-period').addEventListener('change', (event) => { selectedCategoryPeriods[categorySpendingScope] = event.currentTarget.value; renderCategorySpending(store.listPaychecks()); });
$('#category-picker-options').addEventListener('click', (event) => { const option = event.target.closest('[data-wheel-category]'); if (option) selectWheelCategory(option); });
let wheelScrollTimer;
$('#category-picker-options').addEventListener('scroll', () => { clearTimeout(wheelScrollTimer); wheelScrollTimer = setTimeout(syncWheelSelection, 90); });
$('#category-picker-form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (categoryPickerEntryId == null) return;
  const category = categoryPickerValue;
  if (!moveExpenseToCategory(selectedId, categoryPickerEntryId, category)) return;
  categoryPickerEntryId = null;
  $('#category-picker-dialog').close();
});
$('#activity-list').addEventListener('pointerdown', (event) => {
  const handle = event.target.closest('[data-drag-entry]');
  if (!handle || event.button !== 0) return;
  event.preventDefault();
  const row = handle.closest('[data-entry-row]');
  const candidate = { entryId: Number(handle.dataset.dragEntry), row, handle, pointerId: event.pointerId, x: event.clientX, y: event.clientY, dragging: false, timer: null };
  dragState = candidate;
  candidate.timer = setTimeout(() => {
    if (dragState !== candidate) return;
    if (matchMedia('(pointer: coarse), (max-width: 650px)').matches) {
      dragState = null;
      openCategoryPicker(candidate.entryId);
      return;
    }
    candidate.dragging = true;
    candidate.row.classList.add('is-dragging');
    candidate.handle.setAttribute('aria-grabbed', 'true');
    document.body.classList.add('category-dragging');
    $('#category-drop-help').classList.add('drag-active');
    $('#category-drop-status').textContent = t('categoryDropHelp');
  }, 300);
});
document.addEventListener('pointermove', (event) => {
  if (!dragState || event.pointerId !== dragState.pointerId) return;
  if (!dragState.dragging) {
    if (Math.hypot(event.clientX - dragState.x, event.clientY - dragState.y) > 24) {
      clearTimeout(dragState.timer);
      dragState = null;
    }
    return;
  }
  const target = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-drop-category]');
  document.querySelectorAll('.category-drop-zone.is-target').forEach((zone) => zone.classList.remove('is-target'));
  target?.classList.add('is-target');
});
function finishCategoryDrag(event) {
  if (!dragState || event.pointerId !== dragState.pointerId) return;
  clearTimeout(dragState.timer);
  const current = dragState;
  const target = current.dragging && event.type !== 'pointercancel'
    ? document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-drop-category]') : null;
  document.querySelectorAll('.category-drop-zone.is-target').forEach((zone) => zone.classList.remove('is-target'));
  current.row.classList.remove('is-dragging');
  current.handle.removeAttribute('aria-grabbed');
  document.body.classList.remove('category-dragging');
  $('#category-drop-help').classList.remove('drag-active');
  dragState = null;
  if (!target) return;
  moveExpenseToCategory(selectedId, current.entryId, target.dataset.dropCategory);
}
document.addEventListener('pointerup', finishCategoryDrag);
document.addEventListener('pointercancel', finishCategoryDrag);
document.addEventListener('click', (event) => { if (!event.target.closest('.row-actions')) document.querySelectorAll('.row-menu').forEach((menu) => menu.remove()); });
document.querySelectorAll('[data-close]').forEach((button) => button.addEventListener('click', () => $(`#${button.dataset.close}`).close()));

$('#paycheck-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const digits = Number(form.elements.fractionDigits.value);
  const currencyCode = form.elements.currencyCode.value.trim().toUpperCase();
  let payMinor;
  try { payMinor = parseAmountToMinorUnits(form.elements.pay.value, digits); }
  catch (error) { $('#paycheck-error').textContent = translateError(error); return; }
  const legacyCurrency = editingPaycheckId && store.getPaycheck(editingPaycheckId)?.currencyCode === currencyCode;
  if (!['USD', 'IQD'].includes(currencyCode) && !legacyCurrency) { $('#paycheck-error').textContent = t('invalidCurrency'); return; }
  withSubmitState(form, t('rateLoading'), async () => {
    const rate = await getUsdRateSnapshot(currencyCode, { storage: store.storage });
    const values = {
      ...(editingPaycheckId ? { id: editingPaycheckId } : {}), label: form.elements.label.value.trim(),
      payDate: form.elements.payDate.value, currencyCode, fractionDigits: digits, payMinor,
      usdRate: rate.usdRate, usdMinor: convertMinorToUsdMinor(payMinor, digits, rate.usdRate),
      usdRateAsOf: rate.usdRateAsOf, usdRateCapturedAt: rate.usdRateCapturedAt,
    };
    selectedId = store.savePaycheck(values);
    paycheckDialog.close(); render();
  });
});

$('#entry-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const paycheck = store.getPaycheck(selectedId);
  let amountMinor;
  try { amountMinor = parseAmountToMinorUnits(form.elements.amount.value, paycheck.fractionDigits); }
  catch (error) { $('#entry-error').textContent = translateError(error); return; }
  if (amountMinor <= 0) { $('#entry-error').textContent = t('invalidAmount'); return; }
  const kind = form.elements.kind.value;
  const description = form.elements.note.value.trim();
  if (!description) { $('#entry-error').textContent = t('descriptionRequired'); return; }
  const category = resolveEntryCategory(description, kind, form.elements.categoryOverride.value, store.listCustomCategories().map((item) => item.id));
  withSubmitState(form, t('rateLoading'), async () => {
    const rate = await getUsdRateSnapshot(paycheck.currencyCode, { storage: store.storage });
    store.saveEntry(selectedId, {
      ...(editingEntryId ? { id: editingEntryId } : {}), kind, ...category,
      note: description, amountMinor, currencyCode: paycheck.currencyCode, fractionDigits: paycheck.fractionDigits,
      usdRate: rate.usdRate, usdMinor: convertMinorToUsdMinor(amountMinor, paycheck.fractionDigits, rate.usdRate),
      usdRateAsOf: rate.usdRateAsOf, usdRateCapturedAt: rate.usdRateCapturedAt,
    });
    entryDialog.close(); render();
  });
});

$('#confirm-delete').addEventListener('click', (event) => {
  event.preventDefault();
  if (!pendingDelete) return;
  if (pendingDelete.kind === 'paycheck') store.deletePaycheck(pendingDelete.id);
  else store.deleteEntry(pendingDelete.paycheckId, pendingDelete.id);
  if (pendingDelete.kind === 'paycheck' && selectedId === pendingDelete.id) selectedId = null;
  pendingDelete = null;
  confirmDialog.close(); render();
});

applyLanguage();
render();
