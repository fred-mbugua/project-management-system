/* ══════════════════════════════════════════════════════════════════════
   Asset form: show the fields for the chosen owner (our company / client),
   for a client that is or is not in the system yet, and the optional expense.
   Hidden inputs are disabled so they are neither submitted nor required.
   Load after expense-form.js (it initialises the expense fields first).
   ══════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  function setEnabled(block, enabled) {
    block.classList.toggle('hidden', !enabled);
    block.querySelectorAll('input, select, textarea').forEach(function (el) {
      el.disabled = !enabled;
    });
  }

  function setup(form) {
    var ownershipEls = form.querySelectorAll('[data-role="ownership"]');
    var clientModeEls = form.querySelectorAll('[data-role="client-mode"]');
    var recordExpense = form.querySelector('[data-role="record-expense"]');
    var expenseSection = form.querySelector('[data-role="expense-section"]');
    var clientSelect = form.querySelector('[name="clientId"]');
    var pendingName = form.querySelector('[name="pendingClientName"]');

    function checkedValue(list, fallback) {
      for (var i = 0; i < list.length; i++) if (list[i].checked) return list[i].value;
      return fallback;
    }

    function update() {
      var owner = checkedValue(ownershipEls, 'TENANT');
      var clientMode = checkedValue(clientModeEls, 'existing');

      form.querySelectorAll('[data-owner]').forEach(function (block) {
        // The expense hint lives inside the expense section; only toggle its visibility.
        if (expenseSection && expenseSection.contains(block)) {
          block.classList.toggle('hidden', block.getAttribute('data-owner') !== owner);
          return;
        }
        setEnabled(block, block.getAttribute('data-owner') === owner);
      });
      if (owner === 'CLIENT') {
        form.querySelectorAll('[data-client-mode]').forEach(function (block) {
          setEnabled(block, block.getAttribute('data-client-mode') === clientMode);
        });
      }
      if (clientSelect) clientSelect.required = owner === 'CLIENT' && clientMode === 'existing' && !clientSelect.disabled;
      if (pendingName) pendingName.required = owner === 'CLIENT' && clientMode === 'pending' && !pendingName.disabled;

      if (expenseSection && recordExpense) {
        var on = recordExpense.checked;
        expenseSection.classList.toggle('hidden', !on);
        var fields = expenseSection.querySelector('[data-expense-form]');
        if (fields) {
          fields.querySelectorAll('input, select, textarea').forEach(function (el) {
            if (!on) el.disabled = true;
            else if (el.getAttribute('data-locked') !== '1') el.disabled = false;
          });
          // Let expense-form.js re-apply which of its fields apply to the chosen basis.
          var basis = fields.querySelector('[data-role="basis"]');
          if (on && basis) basis.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }
    }

    ownershipEls.forEach(function (el) { el.addEventListener('change', update); });
    clientModeEls.forEach(function (el) { el.addEventListener('change', update); });
    if (recordExpense) recordExpense.addEventListener('change', update);
    update();
  }

  function init() {
    document.querySelectorAll('[data-asset-form]').forEach(setup);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
