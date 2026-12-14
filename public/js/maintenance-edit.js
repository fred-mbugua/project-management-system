/**
 * ══════════════════════════════════════════════════════════════════════
 * PM & ERP SaaS - Edit Maintenance Contract Form Helpers
 * Handles custom cadence toggle, live invoice total preview, and cycle date helper
 * ══════════════════════════════════════════════════════════════════════
 */

(function () {
  'use strict';

  function roundCurrency(amount) {
    return Math.round(((Number(amount) || 0) + Number.EPSILON) * 100) / 100;
  }

  function formatKES(amount) {
    return (
      'KES ' +
      Number(amount || 0).toLocaleString('en-KE', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })
    );
  }

  function computeCycleTax(charge, taxType, pricingMode) {
    var raw = Math.max(0, Number(charge) || 0);
    var type = String(taxType || 'VAT_16').toUpperCase();
    var mode = String(pricingMode || 'EXCLUSIVE').toUpperCase() === 'INCLUSIVE' ? 'INCLUSIVE' : 'EXCLUSIVE';

    if (type === 'VAT_16') {
      if (mode === 'INCLUSIVE') {
        var inclTotal = roundCurrency(raw);
        var inclBase = roundCurrency(inclTotal / 1.16);
        var inclTax = roundCurrency(inclTotal - inclBase);
        return { subtotal: inclBase, tax: inclTax, total: inclTotal, taxType: 'VAT_16', pricingMode: 'INCLUSIVE' };
      }
      var exclBase = roundCurrency(raw);
      var exclTax = roundCurrency(exclBase * 0.16);
      var exclTotal = roundCurrency(exclBase + exclTax);
      return { subtotal: exclBase, tax: exclTax, total: exclTotal, taxType: 'VAT_16', pricingMode: 'EXCLUSIVE' };
    }

    var zeroBase = roundCurrency(raw);
    return {
      subtotal: zeroBase,
      tax: 0,
      total: zeroBase,
      taxType: type === 'NON_VAT' ? 'NON_VAT' : 'EXEMPT',
      pricingMode: mode,
    };
  }

  document.addEventListener('DOMContentLoaded', function () {
    var form = document.getElementById('editMaintenanceForm');
    if (!form) return;

    var freqSelect = document.getElementById('frequency');
    var customGroup = document.getElementById('customIntervalGroup');
    var intervalInput = document.getElementById('intervalMonths');
    var chargeInput = document.getElementById('chargeAmount');
    var taxTypeSelect = document.getElementById('taxType');
    var pricingModeRadios = form.querySelectorAll('input[name="pricingMode"]');
    var startInput = document.getElementById('startDate');
    var endInput = document.getElementById('endDate');
    var nextDueInput = document.getElementById('nextDueDate');
    var recalcBtn = document.getElementById('btnRecalculateDueDate');

    var subtotalLabel = document.getElementById('editContractSubtotalLabel');
    var subtotalPreview = document.getElementById('editContractSubtotal');
    var taxLabel = document.getElementById('editContractTaxLabel');
    var taxPreview = document.getElementById('editContractTax');
    var totalPreview = document.getElementById('editContractTotal');
    var toggleEl = document.getElementById('pricing-mode-toggle');
    var hintEl = document.getElementById('tax-config-hint');
    var badgeWrap = document.getElementById('vat-mode-badge');

    var initialCustomInt = intervalInput ? parseInt(intervalInput.value, 10) : NaN;
    var lastCustomInterval =
      freqSelect && freqSelect.value === 'CUSTOM' && Number.isFinite(initialCustomInt) && initialCustomInt >= 1
        ? initialCustomInt
        : 2;

    if (intervalInput) {
      intervalInput.addEventListener('input', function () {
        if (freqSelect && freqSelect.value === 'CUSTOM') {
          var parsed = parseInt(intervalInput.value, 10);
          if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 120) {
            lastCustomInterval = parsed;
          }
        }
      });
    }

    function syncFrequencyUI(isUserChange) {
      if (!freqSelect || !customGroup || !intervalInput) return;
      var val = freqSelect.value;

      if (val === 'CUSTOM') {
        customGroup.classList.remove('hidden');
        customGroup.style.display = 'block';
        if (isUserChange) {
          intervalInput.value = String(lastCustomInterval >= 1 ? lastCustomInterval : 2);
        } else {
          var currentInt = parseInt(intervalInput.value, 10);
          if (!Number.isFinite(currentInt) || currentInt < 1) {
            intervalInput.value = String(lastCustomInterval);
          }
        }
      } else {
        customGroup.classList.add('hidden');
        customGroup.style.display = 'none';
        var defaultMap = {
          MONTHLY: 1,
          QUARTERLY: 3,
          BIANNUAL: 6,
          ANNUAL: 12,
          WEEKLY: 1,
          BIWEEKLY: 1,
        };
        intervalInput.value = String(defaultMap[val] || 1);
      }
    }

    function updateTotalsPreview() {
      var charge = parseFloat(chargeInput ? chargeInput.value : '0');
      if (!Number.isFinite(charge) || charge < 0) charge = 0;

      var taxType = taxTypeSelect ? taxTypeSelect.value : 'VAT_16';
      var checkedMode = form.querySelector('input[name="pricingMode"]:checked');
      var pricingMode = checkedMode ? checkedMode.value : 'EXCLUSIVE';

      var calc = computeCycleTax(charge, taxType, pricingMode);
      var isVat16 = calc.taxType === 'VAT_16';
      var isInclusive = isVat16 && calc.pricingMode === 'INCLUSIVE';

      if (toggleEl) toggleEl.classList.toggle('is-zero-rate', !isVat16);
      if (hintEl) {
        if (isVat16 && isInclusive) {
          hintEl.textContent = 'Tax Inclusive: Retainer amount already includes 16% VAT (e.g. KES 11,600 total = KES 10,000 base + KES 1,600 VAT).';
        } else if (isVat16) {
          hintEl.textContent = 'Tax Exclusive: Retainer amount is before tax (e.g. KES 10,000 + 16% VAT = KES 11,600).';
        } else if (calc.taxType === 'NON_VAT') {
          hintEl.textContent = 'Non-VAT (0%): No VAT is applied. Used for non-VAT registered businesses or pass-through vendor costs.';
        } else {
          hintEl.textContent = 'Exempt (0%): No VAT is applied. Revenue is tracked separately as exempt supplies for tax reporting.';
        }
      }
      if (badgeWrap) {
        var badge = document.createElement('span');
        var icon = document.createElement('i');
        var txt = document.createElement('span');
        if (isVat16 && isInclusive) {
          badge.className = 'badge badge-info';
          icon.className = 'uil uil-receipt';
          txt.textContent = '16% VAT (Inclusive)';
        } else if (isVat16) {
          badge.className = 'badge badge-success';
          icon.className = 'uil uil-check-circle';
          txt.textContent = '16% VAT (Exclusive)';
        } else if (calc.taxType === 'NON_VAT') {
          badge.className = 'badge badge-subtle';
          icon.className = 'uil uil-ban';
          txt.textContent = 'Non-VAT (0%)';
        } else {
          badge.className = 'badge badge-subtle';
          icon.className = 'uil uil-file-shield-alt';
          txt.textContent = 'Exempt (0%, reported separately)';
        }
        badge.appendChild(icon);
        badge.appendChild(txt);
        badgeWrap.replaceChildren(badge);
      }

      if (subtotalLabel) {
        subtotalLabel.textContent = isInclusive ? 'Base retainer (excl. tax) per cycle:' : 'Retainer subtotal per cycle:';
      }
      if (subtotalPreview) subtotalPreview.textContent = formatKES(calc.subtotal);
      if (taxLabel) {
        if (isVat16) taxLabel.textContent = isInclusive ? 'VAT (16% Included) per Cycle:' : 'VAT (16% Standard) per Cycle:';
        else if (calc.taxType === 'NON_VAT') taxLabel.textContent = 'Non-VAT (0%) per cycle:';
        else taxLabel.textContent = 'VAT (0% Exempt) per Cycle:';
      }
      if (taxPreview) {
        if (isVat16) taxPreview.textContent = formatKES(calc.tax);
        else if (calc.taxType === 'NON_VAT') taxPreview.textContent = 'KES 0.00 (Non-VAT)';
        else taxPreview.textContent = 'KES 0.00 (Exempt)';
      }
      if (totalPreview) totalPreview.textContent = formatKES(calc.total);
    }

    function recalculateNextDueFromStart() {
      if (!startInput || !nextDueInput || !startInput.value) return;

      var freq = freqSelect ? freqSelect.value : 'MONTHLY';
      var interval = intervalInput ? parseInt(intervalInput.value, 10) || 1 : 1;
      var endVal = endInput && endInput.value ? endInput.value : '';

      if (!window.BillingSchedule) return;

      var result = window.BillingSchedule.calculateBillingCycles(
        startInput.value,
        freq,
        interval,
        endVal
      );

      if (result.error) {
        if (window.PlatformUI) {
          window.PlatformUI.toast(result.error, 'warning');
        }
        return;
      }

      if (!result.nextDueDateIso) return;

      if (window.PlatformUI) {
        window.PlatformUI.setDate(nextDueInput, result.nextDueDateIso, true);
      } else {
        nextDueInput.value = result.nextDueDateIso;
      }
    }

    if (freqSelect) {
      freqSelect.addEventListener('change', function () {
        syncFrequencyUI(true);
      });
      syncFrequencyUI(false);
    }

    if (chargeInput) chargeInput.addEventListener('input', updateTotalsPreview);
    if (taxTypeSelect) {
      taxTypeSelect.addEventListener('change', updateTotalsPreview);
      taxTypeSelect.addEventListener('input', updateTotalsPreview);
    }
    pricingModeRadios.forEach(function (radio) {
      radio.addEventListener('change', updateTotalsPreview);
    });
    updateTotalsPreview();

    if (recalcBtn) {
      recalcBtn.addEventListener('click', recalculateNextDueFromStart);
    }
  });
})();
