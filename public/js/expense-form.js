/* ══════════════════════════════════════════════════════════════════════
   Expense form: shows the fields that apply to the chosen billing basis
   and whether the cost is ongoing. Hidden inputs are disabled so they are
   not submitted. The server validates everything again.
   ══════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  var PLAN_BASES = ['PER_DAY', 'PER_WEEK', 'PER_MONTH', 'PER_YEAR'];

  function setup(root) {
    var mode = root.getAttribute('data-mode');
    var basisEl = root.querySelector('[data-role="basis"]');
    var recurringEl = root.querySelector('[data-role="recurring"]');
    var paymentEl = root.querySelector('[data-role="payment-status"]');
    var totalEl = root.querySelector('[data-role="total"]');
    var units = {};
    try { units = JSON.parse(root.getAttribute('data-units') || '{}'); } catch (e) { units = {}; }

    // Inputs disabled by the server (locked plan fields) must stay disabled.
    var serverDisabled = [];
    root.querySelectorAll('input, select, textarea').forEach(function (el) {
      if (el.disabled) serverDisabled.push(el);
    });

    function show(key, visible) {
      root.querySelectorAll('[data-show="' + key + '"]').forEach(function (block) {
        block.classList.toggle('hidden', !visible);
        block.querySelectorAll('input, select, textarea').forEach(function (el) {
          if (serverDisabled.indexOf(el) !== -1) return;
          el.disabled = !visible;
        });
      });
    }

    function update() {
      var basis = basisEl ? basisEl.value : 'ONE_OFF';
      var canRecur = PLAN_BASES.indexOf(basis) !== -1;
      var recurring = mode === 'plan' || (recurringEl && recurringEl.checked && canRecur);

      if (recurringEl) {
        show('recurring-toggle', canRecur);
        if (!canRecur) recurringEl.checked = false;
      }
      show('one-off', !recurring && basis === 'ONE_OFF');
      show('rate', basis !== 'ONE_OFF');
      show('entry-rate', !recurring && basis !== 'ONE_OFF');
      show('plan', recurring);
      show('entry', !recurring);
      show('paid', !recurring && (!paymentEl || paymentEl.value === 'PAID'));

      var plural = units[basis] || 'units';
      var singular = plural === 'hours' ? 'hour' : plural.replace(/s$/, '');
      root.querySelectorAll('[data-role="unit-plural"]').forEach(function (el) { el.textContent = plural; });
      root.querySelectorAll('[data-role="unit-singular"]').forEach(function (el) { el.textContent = singular; });

      setRequired('amount', !recurring && basis === 'ONE_OFF');
      setRequired('unitRate', basis !== 'ONE_OFF');
      setRequired('quantity', !recurring && basis !== 'ONE_OFF');
      setRequired('startDate', recurring);
      setRequired('expenseDate', !recurring);
      updateTotal();
    }

    function setRequired(name, required) {
      var el = root.querySelector('[name="' + name + '"]');
      if (el && !el.disabled) el.required = required;
      else if (el) el.required = false;
    }

    function updateTotal() {
      if (!totalEl) return;
      var rate = parseFloat((root.querySelector('[name="unitRate"]') || {}).value);
      var qty = parseFloat((root.querySelector('[name="quantity"]') || {}).value);
      totalEl.textContent = rate > 0 && qty > 0
        ? (Math.round(rate * qty * 100) / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
        : '—';
    }

    // A rate-based entry with a date range: fill the quantity from the days covered.
    function fillQuantityFromPeriod() {
      var basis = basisEl ? basisEl.value : '';
      var from = root.querySelector('[name="periodStart"]');
      var to = root.querySelector('[name="periodEnd"]');
      var qty = root.querySelector('[name="quantity"]');
      if (!from || !to || !qty || !from.value || !to.value || qty.disabled) return;
      var days = Math.round((Date.parse(to.value) - Date.parse(from.value)) / 86400000) + 1;
      if (!(days > 0)) return;
      if (basis === 'PER_DAY') qty.value = days;
      else if (basis === 'PER_WEEK') qty.value = Math.round((days / 7) * 100) / 100;
      updateTotal();
    }

    [basisEl, recurringEl, paymentEl].forEach(function (el) {
      if (el) el.addEventListener('change', update);
    });
    root.addEventListener('input', function (e) {
      var name = e.target && e.target.name;
      if (name === 'unitRate' || name === 'quantity') updateTotal();
    });
    root.addEventListener('change', function (e) {
      var name = e.target && e.target.name;
      if (name === 'periodStart' || name === 'periodEnd') fillQuantityFromPeriod();
    });
    update();
  }

  function init() {
    document.querySelectorAll('[data-expense-form]').forEach(setup);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
