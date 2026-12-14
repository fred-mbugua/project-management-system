(function () {
  'use strict';

  function createIconEl(cls) {
    var i = document.createElement('i');
    i.className = cls;
    return i;
  }

  function showEl(el, displayVal) {
    if (!el) return;
    el.classList.remove('hidden');
    el.style.display = displayVal || 'block';
  }

  function hideEl(el) {
    if (!el) return;
    el.classList.add('hidden');
    el.style.display = 'none';
  }

  var lastCustomIntervalMonths = 2;
  var currentContractInvoices = [];
  var pendingMaintConfirmFormId = null;

  function handleFrequencyChange(val, isUserAction) {
    var customGroup = document.getElementById('customIntervalGroup');
    var intervalInput = document.getElementById('intervalMonths');
    if (!customGroup || !intervalInput) return;

    if (val === 'CUSTOM') {
      showEl(customGroup, 'block');
      if (isUserAction) {
        intervalInput.value = String(lastCustomIntervalMonths >= 1 ? lastCustomIntervalMonths : 2);
        setTimeout(function () {
          intervalInput.focus();
          intervalInput.select();
        }, 50);
      } else {
        var existingCustom = parseInt(intervalInput.value, 10);
        if (!Number.isFinite(existingCustom) || existingCustom < 1) {
          intervalInput.value = String(lastCustomIntervalMonths);
        }
      }
    } else {
      hideEl(customGroup);
      if (val === 'MONTHLY') intervalInput.value = '1';
      else if (val === 'QUARTERLY') intervalInput.value = '3';
      else if (val === 'BIANNUAL') intervalInput.value = '6';
      else if (val === 'ANNUAL') intervalInput.value = '12';
      else if (val === 'WEEKLY') intervalInput.value = '1';
      else if (val === 'BIWEEKLY') intervalInput.value = '1';
    }

    recalculateBillingTimeline(true);
  }

  function calculateBillingCycles(startDateVal, frequencyVal, intervalMonthsVal, endDateVal) {
    if (window.BillingSchedule) {
      return window.BillingSchedule.calculateBillingCycles(
        startDateVal,
        frequencyVal,
        intervalMonthsVal,
        endDateVal
      );
    }
    return { elapsed: [], upcoming: [], nextDueDate: null, nextDueDateIso: '', error: null };
  }

  function roundMaintCurrency(n) {
    return Math.round(((Number(n) || 0) + Number.EPSILON) * 100) / 100;
  }

  function formatMaintKES(amount) {
    return 'KES ' + Number(amount || 0).toLocaleString('en-KE', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }

  function computeMaintCycleTax(amount, taxType, pricingMode) {
    var raw = Math.max(0, Number(amount) || 0);
    var type = String(taxType || 'VAT_16').toUpperCase();
    var mode = String(pricingMode || 'EXCLUSIVE').toUpperCase() === 'INCLUSIVE' ? 'INCLUSIVE' : 'EXCLUSIVE';

    if (type === 'VAT_16') {
      if (mode === 'INCLUSIVE') {
        var inclTotal = roundMaintCurrency(raw);
        var inclBase = roundMaintCurrency(inclTotal / 1.16);
        var inclTax = roundMaintCurrency(inclTotal - inclBase);
        return { subtotal: inclBase, tax: inclTax, total: inclTotal, taxType: 'VAT_16', pricingMode: 'INCLUSIVE' };
      }
      var exclBase = roundMaintCurrency(raw);
      var exclTax = roundMaintCurrency(exclBase * 0.16);
      var exclTotal = roundMaintCurrency(exclBase + exclTax);
      return { subtotal: exclBase, tax: exclTax, total: exclTotal, taxType: 'VAT_16', pricingMode: 'EXCLUSIVE' };
    }

    var zeroBase = roundMaintCurrency(raw);
    return {
      subtotal: zeroBase,
      tax: 0,
      total: zeroBase,
      taxType: type === 'NON_VAT' ? 'NON_VAT' : 'EXEMPT',
      pricingMode: mode,
    };
  }

  function updateMaintTaxVisuals(amount) {
    var taxTypeSelect = document.getElementById('taxType');
    var taxType = taxTypeSelect ? taxTypeSelect.value : 'VAT_16';
    var checkedMode = document.querySelector('#maintenanceForm input[name="pricingMode"]:checked');
    var pricingMode = checkedMode ? checkedMode.value : 'EXCLUSIVE';
    var calc = computeMaintCycleTax(amount, taxType, pricingMode);
    var isVat16 = calc.taxType === 'VAT_16';
    var isInclusive = isVat16 && calc.pricingMode === 'INCLUSIVE';

    var toggleEl = document.getElementById('pricing-mode-toggle');
    if (toggleEl) toggleEl.classList.toggle('is-zero-rate', !isVat16);

    var hintEl = document.getElementById('tax-config-hint');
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

    var badgeWrap = document.getElementById('vat-mode-badge');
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

    var subLabel = document.getElementById('maintLiveSubtotalLabel');
    var subVal = document.getElementById('maintLiveSubtotal');
    var taxLabel = document.getElementById('maintLiveTaxLabel');
    var taxVal = document.getElementById('maintLiveTax');
    var totalVal = document.getElementById('maintLiveTotal');

    if (subLabel) subLabel.textContent = isInclusive ? 'Base retainer (excl. tax):' : 'Retainer subtotal (net):';
    if (subVal) subVal.textContent = formatMaintKES(calc.subtotal);
    if (taxLabel) {
      if (isVat16) taxLabel.textContent = isInclusive ? 'VAT (16% Included):' : 'VAT (16% Standard):';
      else if (calc.taxType === 'NON_VAT') taxLabel.textContent = 'Non-VAT (0%):';
      else taxLabel.textContent = 'VAT (0% Exempt):';
    }
    if (taxVal) {
      if (isVat16) taxVal.textContent = formatMaintKES(calc.tax);
      else if (calc.taxType === 'NON_VAT') taxVal.textContent = 'KES 0.00 (Non-VAT)';
      else taxVal.textContent = 'KES 0.00 (Exempt)';
    }
    if (totalVal) totalVal.textContent = formatMaintKES(calc.total);

    return calc;
  }

  function recalculateBillingTimeline(syncNextDue) {
    var shouldSyncNextDue = syncNextDue !== false;
    var startDateInput = document.getElementById('startDate');
    var frequencyInput = document.getElementById('frequency');
    var intervalInput = document.getElementById('intervalMonths');
    var endDateInput = document.getElementById('endDate');
    var amountInput = document.getElementById('chargeAmount');
    var nextDueInput = document.getElementById('nextDueDate');
    var summaryBadge = document.getElementById('cadenceSummaryBadge');
    var banner = document.getElementById('accruedNoticeBanner');
    var previewCard = document.getElementById('projectedScheduleCard');

    var rawAmount = parseFloat(amountInput ? amountInput.value : '0');
    var amount = Number.isFinite(rawAmount) && rawAmount > 0 ? rawAmount : 0;
    var taxCalc = updateMaintTaxVisuals(amount);
    var totalPerInvoice = taxCalc.total;

    if (!startDateInput) return;

    var startVal = (startDateInput.value || '').trim();
    var freqVal = frequencyInput ? frequencyInput.value : 'MONTHLY';
    var intervalVal = intervalInput ? intervalInput.value : '1';
    var endVal = endDateInput ? (endDateInput.value || '').trim() : '';

    if (freqVal === 'CUSTOM' && intervalInput) {
      var parsedCustom = parseInt(intervalVal, 10);
      if (Number.isFinite(parsedCustom) && parsedCustom >= 1 && parsedCustom <= 120) {
        lastCustomIntervalMonths = parsedCustom;
      }
    }

    if (!startVal) {
      hideEl(banner);
      hideEl(previewCard);
      if (summaryBadge) {
        summaryBadge.className = 'text-xs text-muted';
        summaryBadge.textContent = 'Due dates and past intervals calculate automatically';
      }
      return;
    }

    var result = calculateBillingCycles(startVal, freqVal, intervalVal, endVal);

    if (result.error) {
      hideEl(banner);
      hideEl(previewCard);
      if (summaryBadge) {
        summaryBadge.className = 'text-xs text-danger font-semibold';
        summaryBadge.textContent = result.error;
      }
      return;
    }

    if (result.nextDueDateIso && nextDueInput && (shouldSyncNextDue || !nextDueInput.value)) {
      if (window.PlatformUI) {
        window.PlatformUI.setDate(nextDueInput, result.nextDueDateIso, true);
      } else {
        nextDueInput.value = result.nextDueDateIso;
      }
    }

    if (summaryBadge) {
      summaryBadge.className = 'text-xs text-muted';
      if (result.nextDueDate && window.BillingSchedule) {
        summaryBadge.textContent =
          result.cadenceLabel + ' • Next Due: ' + window.BillingSchedule.formatUtcDisplayDate(result.nextDueDate);
      } else {
        summaryBadge.textContent = 'Due dates and past intervals calculate automatically';
      }
    }

    if (result.elapsed.length > 0) {
      showEl(banner, 'flex');
      var elStart = document.getElementById('noticeStartDateText');
      var elCadence = document.getElementById('noticeCadenceText');
      if (elStart) elStart.textContent = result.startDateDisplay || startVal;
      if (elCadence) elCadence.textContent = result.cadenceLabel || freqVal;

      var elapsedCount = result.elapsed.length;
      var elCount = document.getElementById('noticeElapsedCount');
      var elCountBadge = document.getElementById('noticeElapsedCountBadge');
      var elCheckCount = document.getElementById('noticeCheckCount');
      if (elCount) elCount.textContent = String(elapsedCount);
      if (elCountBadge) elCountBadge.textContent = String(elapsedCount);
      if (elCheckCount) elCheckCount.textContent = String(elapsedCount);

      var invWord = elapsedCount === 1 ? 'Invoice' : 'Invoices';
      var intWord = elapsedCount === 1 ? 'interval' : 'intervals';
      var chkWord = elapsedCount === 1 ? 'invoice' : 'invoices';
      var elInvWord = document.getElementById('noticeInvoiceWordBadge');
      var elIntWord = document.getElementById('noticeIntervalWord');
      var elChkWord = document.getElementById('noticeCheckWord');
      if (elInvWord) elInvWord.textContent = invWord;
      if (elIntWord) elIntWord.textContent = intWord;
      if (elChkWord) elChkWord.textContent = chkWord;

      var totalAccrued = elapsedCount * totalPerInvoice;
      var formattedTotal = 'KES ' + totalAccrued.toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      var elapsedTotalEl = document.getElementById('noticeElapsedTotal');
      var pillEl = document.getElementById('noticeTotalAccruedPill');
      if (elapsedTotalEl) elapsedTotalEl.textContent = formattedTotal;
      if (pillEl) pillEl.textContent = formattedTotal + ' Due';
    } else {
      hideEl(banner);
    }

    var tbody = document.getElementById('projectedScheduleTbody');
    var allCycles = result.elapsed.concat(result.upcoming);

    if (allCycles.length > 0 && tbody) {
      showEl(previewCard, 'block');
      var countBadge = document.getElementById('projectedCycleCountBadge');
      if (countBadge) {
        countBadge.textContent =
          allCycles.length + ' ' + (allCycles.length === 1 ? 'Cycle' : 'Cycles') +
          ' (' + result.elapsed.length + ' Accrued, ' + result.upcoming.length + ' Upcoming)';
      }

      var frag = document.createDocumentFragment();
      allCycles.forEach(function (c) {
        var tr = document.createElement('tr');

        var tdIdx = document.createElement('td');
        tdIdx.setAttribute('data-label', 'Cycle');
        tdIdx.className = 'cell-primary';
        var idxStrong = document.createElement('strong');
        idxStrong.textContent = '#' + c.index;
        tdIdx.appendChild(idxStrong);
        tr.appendChild(tdIdx);

        var tdDate = document.createElement('td');
        tdDate.setAttribute('data-label', 'Due date');
        var dateStrong = document.createElement('strong');
        if (c.isElapsed) dateStrong.className = c.isDueToday ? 'text-primary' : 'text-warning';
        dateStrong.textContent = c.dueDateStr;
        tdDate.appendChild(dateStrong);
        tr.appendChild(tdDate);

        var tdPeriod = document.createElement('td');
        tdPeriod.setAttribute('data-label', 'Coverage period');
        var periodSpan = document.createElement('span');
        periodSpan.className = 'text-xs text-muted';
        periodSpan.textContent = c.periodStr;
        tdPeriod.appendChild(periodSpan);
        tr.appendChild(tdPeriod);

        var tdAmt = document.createElement('td');
        tdAmt.setAttribute('data-label', 'Amount');
        if (totalPerInvoice > 0) {
          var amtStrong = document.createElement('strong');
          amtStrong.textContent = 'KES ' + totalPerInvoice.toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
          tdAmt.appendChild(amtStrong);
        } else {
          var muted = document.createElement('span');
          muted.className = 'text-muted';
          muted.textContent = 'Set amount';
          tdAmt.appendChild(muted);
        }
        tr.appendChild(tdAmt);

        var tdStatus = document.createElement('td');
        tdStatus.setAttribute('data-label', 'Status');
        var badge = document.createElement('span');
        if (c.isDueToday) {
          badge.className = 'badge badge-info';
          badge.textContent = 'Due today';
        } else if (c.isElapsed) {
          badge.className = 'badge badge-warning';
          badge.textContent = 'Accrued (past due)';
        } else if (result.upcoming.length > 0 && c.index === result.upcoming[0].index) {
          badge.className = 'badge badge-info';
          badge.textContent = 'Next invoice due';
        } else {
          badge.className = 'badge badge-subtle';
          badge.textContent = 'Scheduled';
        }
        tdStatus.appendChild(badge);
        tr.appendChild(tdStatus);

        frag.appendChild(tr);
      });

      tbody.replaceChildren(frag);
    } else {
      hideEl(previewCard);
    }
  }

  function toggleProjectedTimeline() {
    var body = document.getElementById('projectedScheduleBody');
    var icon = document.getElementById('timelineToggleIcon');
    var hint = document.getElementById('timelineToggleHint');
    if (!body) return;
    if (body.classList.contains('hidden') || body.style.display === 'none') {
      showEl(body, 'block');
      if (icon) icon.className = 'uil uil-angle-down';
      if (hint) hint.textContent = 'Collapse';
    } else {
      hideEl(body);
      if (icon) icon.className = 'uil uil-angle-right';
      if (hint) hint.textContent = 'Expand';
    }
  }

  function printInvoice(id) {
    var printWin = window.open('/invoices/' + encodeURIComponent(id) + '?print=1', '_blank');
    if (printWin) printWin.focus();
  }

  function selectCustTemplate(tpl) {
    var input = document.getElementById('custSelectedTemplate');
    if (input) input.value = tpl;
    document.querySelectorAll('.cust-tpl-btn').forEach(function (btn) {
      if (btn.getAttribute('data-tpl') === tpl) {
        btn.classList.remove('btn-outline-secondary');
        btn.classList.add('btn-primary');
      } else {
        btn.classList.remove('btn-primary');
        btn.classList.add('btn-outline-secondary');
      }
    });
  }

  function selectCustColor(color) {
    var input = document.getElementById('custSelectedColor');
    var picker = document.getElementById('custColorPicker');
    if (input) input.value = color;
    if (picker) picker.value = color;
    document.querySelectorAll('.cust-swatch').forEach(function (sw) {
      var val = sw.getAttribute('data-c') || '';
      sw.classList.toggle('active', val.toLowerCase() === String(color || '').toLowerCase());
    });
  }

  function openCustomizeModal(invoiceId) {
    var inv = currentContractInvoices.find(function (i) { return i.id === invoiceId; });
    if (!inv) return;

    var idEl = document.getElementById('custInvoiceId');
    var titleHeader = document.getElementById('custModalTitle');
    var docTitle = document.getElementById('custDocTitle');
    var notesEl = document.getElementById('custNotes');
    var termsEl = document.getElementById('custTerms');
    var fullLink = document.getElementById('custFullViewLink');

    if (idEl) idEl.value = inv.id;
    if (titleHeader) titleHeader.textContent = 'Customize ' + inv.invoice_number;
    if (docTitle) docTitle.value = inv.title || '';
    if (notesEl) notesEl.value = inv.notes || '';
    if (termsEl) termsEl.value = inv.terms || '';
    if (fullLink) fullLink.href = '/invoices/' + encodeURIComponent(inv.id);

    if (inv.due_date) {
      var parsedDue = window.BillingSchedule
        ? window.BillingSchedule.parseCalendarDate(inv.due_date)
        : new Date(inv.due_date);
      var d = parsedDue && window.BillingSchedule
        ? window.BillingSchedule.formatUtcYyyyMmDd(parsedDue)
        : new Date(inv.due_date).toISOString().split('T')[0];
      var dueDateInput = document.getElementById('custDueDate');
      if (window.PlatformUI && dueDateInput) {
        window.PlatformUI.setDate(dueDateInput, d, true);
      } else if (dueDateInput) {
        dueDateInput.value = d;
      }
    }

    selectCustTemplate(inv.template || 'modern');
    selectCustColor(inv.custom_color || '#e8650a');

    var modal = document.getElementById('customizeInvoiceModal');
    if (modal) modal.classList.add('active');
    document.body.style.overflow = 'hidden';
  }

  function closeCustomizeModal() {
    var modal = document.getElementById('customizeInvoiceModal');
    if (modal) {
      modal.classList.remove('active');
      var invModal = document.getElementById('contractInvoicesModal');
      if (!invModal || !invModal.classList.contains('active')) {
        if (!document.querySelector('.modal-overlay.active')) {
          document.body.style.overflow = '';
        }
      }
    }
  }

  function renderModalInvoices(invoices) {
    var tbody = document.getElementById('modalInvoicesTbody');
    var tableContainer = document.getElementById('modalInvoicesTableContainer');
    var emptyState = document.getElementById('modalInvoicesEmpty');
    if (!tbody) return;

    if (!invoices || invoices.length === 0) {
      hideEl(tableContainer);
      showEl(emptyState, 'block');
      return;
    }

    showEl(tableContainer, 'block');
    hideEl(emptyState);

    var frag = document.createDocumentFragment();
    invoices.forEach(function (inv) {
      var isPaid = inv.status === 'PAID';
      var isOverdue = !isPaid && (new Date(inv.due_date) < new Date());
      var badgeClass = isPaid ? 'badge-success' : (isOverdue ? 'badge-danger' : 'badge-info');
      var statusLabel = isPaid ? 'Paid' : (isOverdue ? 'Overdue' : String(inv.status || '').replace(/_/g, ' '));
      var dueDateStr = new Date(inv.due_date).toLocaleDateString('en-KE', { month: 'short', day: 'numeric', year: 'numeric' });
      var amountStr = 'KES ' + parseFloat(inv.total_amount || 0).toLocaleString('en-KE', { minimumFractionDigits: 2 });

      var tr = document.createElement('tr');
      tr.id = 'modal-inv-row-' + inv.id;

      var tdNum = document.createElement('td');
      tdNum.setAttribute('data-label', 'Invoice #');
      tdNum.className = 'cell-primary';
      var link = document.createElement('a');
      link.href = '/invoices/' + encodeURIComponent(inv.id);
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.className = 'font-mono font-bold text-primary';
      link.textContent = inv.invoice_number;
      tdNum.appendChild(link);
      tr.appendChild(tdNum);

      var tdDue = document.createElement('td');
      tdDue.setAttribute('data-label', 'Due date');
      var dueDiv = document.createElement('div');
      dueDiv.className = isOverdue ? 'font-semibold text-danger' : 'font-semibold';
      dueDiv.textContent = dueDateStr;
      tdDue.appendChild(dueDiv);
      tr.appendChild(tdDue);

      var tdScope = document.createElement('td');
      tdScope.setAttribute('data-label', 'Period / Scope');
      var scopeDiv = document.createElement('div');
      scopeDiv.className = 'text-xs text-muted truncate-cell';
      scopeDiv.title = inv.notes || '';
      scopeDiv.textContent = inv.title || inv.notes || 'Recurring Retainer';
      tdScope.appendChild(scopeDiv);
      tr.appendChild(tdScope);

      var tdTotal = document.createElement('td');
      tdTotal.setAttribute('data-label', 'Total');
      var totalStrong = document.createElement('strong');
      totalStrong.textContent = amountStr;
      tdTotal.appendChild(totalStrong);
      tr.appendChild(tdTotal);

      var tdStatus = document.createElement('td');
      tdStatus.setAttribute('data-label', 'Status');
      var statusBadge = document.createElement('span');
      statusBadge.className = 'badge ' + badgeClass;
      statusBadge.textContent = statusLabel;
      tdStatus.appendChild(statusBadge);
      tr.appendChild(tdStatus);

      var tdActions = document.createElement('td');
      tdActions.setAttribute('data-label', 'Actions');
      tdActions.className = 'text-right';
      var actionsWrap = document.createElement('div');
      actionsWrap.className = 'table-actions justify-end';

      var viewBtn = document.createElement('a');
      viewBtn.href = '/invoices/' + encodeURIComponent(inv.id);
      viewBtn.target = '_blank';
      viewBtn.rel = 'noopener noreferrer';
      viewBtn.className = 'btn btn-xs btn-secondary';
      viewBtn.appendChild(createIconEl('uil uil-eye'));
      var viewTxt = document.createElement('span');
      viewTxt.textContent = 'View';
      viewBtn.appendChild(viewTxt);
      actionsWrap.appendChild(viewBtn);

      var pdfBtn = document.createElement('a');
      pdfBtn.href = '/invoices/' + encodeURIComponent(inv.id) + '/pdf';
      pdfBtn.target = '_blank';
      pdfBtn.rel = 'noopener noreferrer';
      pdfBtn.className = 'btn btn-xs btn-secondary';
      pdfBtn.appendChild(createIconEl('uil uil-file-download-alt'));
      var pdfTxt = document.createElement('span');
      pdfTxt.textContent = 'PDF';
      pdfBtn.appendChild(pdfTxt);
      actionsWrap.appendChild(pdfBtn);

      var printBtn = document.createElement('button');
      printBtn.type = 'button';
      printBtn.className = 'btn btn-xs btn-secondary';
      printBtn.appendChild(createIconEl('uil uil-print'));
      var printTxt = document.createElement('span');
      printTxt.textContent = 'Print';
      printBtn.appendChild(printTxt);
      printBtn.addEventListener('click', function () { printInvoice(inv.id); });
      actionsWrap.appendChild(printBtn);

      var custBtn = document.createElement('button');
      custBtn.type = 'button';
      custBtn.className = 'btn btn-xs btn-primary';
      custBtn.appendChild(createIconEl('uil uil-palette'));
      var custTxt = document.createElement('span');
      custTxt.textContent = 'Customize';
      custBtn.appendChild(custTxt);
      custBtn.addEventListener('click', function () { openCustomizeModal(inv.id); });
      actionsWrap.appendChild(custBtn);

      if (inv.public_token) {
        var payLink = document.createElement('a');
        payLink.href = '/pay/' + encodeURIComponent(inv.public_token);
        payLink.target = '_blank';
        payLink.rel = 'noopener noreferrer';
        payLink.className = 'btn btn-xs btn-outline-primary';
        payLink.title = 'Client Payment Portal';
        payLink.appendChild(createIconEl('uil uil-external-link-alt'));
        actionsWrap.appendChild(payLink);
      }

      tdActions.appendChild(actionsWrap);
      tr.appendChild(tdActions);
      frag.appendChild(tr);
    });

    tbody.replaceChildren(frag);
  }

  function openScheduleInvoicesModal(scheduleId, title, clientName, cadence, embeddedInvoices) {
    var modal = document.getElementById('contractInvoicesModal');
    var titleEl = document.getElementById('modalContractTitle');
    var cadenceEl = document.getElementById('modalContractCadence');
    var subEl = document.getElementById('modalContractSubtitle');
    if (titleEl) titleEl.textContent = title || 'Contract Invoices';
    if (cadenceEl) cadenceEl.textContent = cadence || 'Recurring';
    if (subEl) subEl.textContent = 'Client: ' + (clientName || 'Client') + ' • Generated Invoices';

    if (modal) modal.classList.add('active');
    document.body.style.overflow = 'hidden';

    if (embeddedInvoices && embeddedInvoices.length > 0) {
      currentContractInvoices = embeddedInvoices;
      renderModalInvoices(embeddedInvoices);
    } else {
      var loadingEl = document.getElementById('modalInvoicesLoading');
      var containerEl = document.getElementById('modalInvoicesTableContainer');
      var emptyEl = document.getElementById('modalInvoicesEmpty');
      showEl(loadingEl, 'block');
      hideEl(containerEl);
      hideEl(emptyEl);

      fetch('/maintenance/' + encodeURIComponent(scheduleId) + '/invoices')
        .then(function (r) { return r.json(); })
        .then(function (data) {
          hideEl(loadingEl);
          if (data.success && data.invoices && data.invoices.length > 0) {
            currentContractInvoices = data.invoices;
            renderModalInvoices(data.invoices);
          } else {
            showEl(emptyEl, 'block');
          }
        })
        .catch(function () {
          hideEl(loadingEl);
          showEl(emptyEl, 'block');
        });
    }
  }

  function closeScheduleInvoicesModal() {
    var modal = document.getElementById('contractInvoicesModal');
    if (modal) {
      modal.classList.remove('active');
      if (!document.querySelector('.modal-overlay.active')) {
        document.body.style.overflow = '';
      }
    }
  }

  function submitInvoiceCustomization(e) {
    e.preventDefault();
    var idEl = document.getElementById('custInvoiceId');
    var id = idEl ? idEl.value : '';
    var saveBtn = document.getElementById('btnSaveCustomization');

    if (window.PlatformUI && saveBtn) {
      window.PlatformUI.setButtonLoading(saveBtn, true, 'Saving...');
    } else if (saveBtn) {
      saveBtn.disabled = true;
    }

    var payload = {
      template: document.getElementById('custSelectedTemplate') ? document.getElementById('custSelectedTemplate').value : 'modern',
      customColor: document.getElementById('custSelectedColor') ? document.getElementById('custSelectedColor').value : '#e8650a',
      title: document.getElementById('custDocTitle') ? document.getElementById('custDocTitle').value : '',
      dueDate: document.getElementById('custDueDate') ? document.getElementById('custDueDate').value : '',
      notes: document.getElementById('custNotes') ? document.getElementById('custNotes').value : '',
      terms: document.getElementById('custTerms') ? document.getElementById('custTerms').value : '',
    };

    fetch('/invoices/' + encodeURIComponent(id) + '/customize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload),
    })
      .then(function (r) { return r.json(); })
      .then(function () {
        if (window.PlatformUI && saveBtn) window.PlatformUI.setButtonLoading(saveBtn, false);
        else if (saveBtn) saveBtn.disabled = false;
        closeCustomizeModal();

        var idx = currentContractInvoices.findIndex(function (i) { return i.id === id; });
        if (idx !== -1) {
          currentContractInvoices[idx] = Object.assign({}, currentContractInvoices[idx], payload);
          renderModalInvoices(currentContractInvoices);
        }

        if (window.PlatformUI) {
          window.PlatformUI.toast('Invoice customization saved.', 'success');
        }
      })
      .catch(function () {
        if (window.PlatformUI && saveBtn) {
          window.PlatformUI.setButtonLoading(saveBtn, false);
          window.PlatformUI.toast('Could not save invoice customization.', 'error');
        } else if (saveBtn) {
          saveBtn.disabled = false;
        }
      });
  }

  function closeMaintConfirmModal() {
    var m = document.getElementById('maintConfirmModal');
    if (m) m.classList.remove('active');
    pendingMaintConfirmFormId = null;
    if (!document.querySelector('.modal-overlay.active')) {
      document.body.style.overflow = '';
    }
  }

  document.addEventListener('DOMContentLoaded', function () {
    var projectedHeader = document.getElementById('projectedScheduleHeader');
    if (projectedHeader) {
      projectedHeader.addEventListener('click', toggleProjectedTimeline);
    }

    document.querySelectorAll('[data-close-schedule-modal]').forEach(function (btn) {
      btn.addEventListener('click', closeScheduleInvoicesModal);
    });

    document.querySelectorAll('[data-close-customize-modal]').forEach(function (btn) {
      btn.addEventListener('click', closeCustomizeModal);
    });

    document.querySelectorAll('[data-close-maint-confirm]').forEach(function (btn) {
      btn.addEventListener('click', closeMaintConfirmModal);
    });

    var custForm = document.getElementById('customizeInvoiceForm');
    if (custForm) {
      custForm.addEventListener('submit', submitInvoiceCustomization);
    }

    document.querySelectorAll('.cust-tpl-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var tpl = btn.getAttribute('data-tpl');
        if (tpl) selectCustTemplate(tpl);
      });
    });

    document.querySelectorAll('.cust-swatch').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var color = btn.getAttribute('data-c');
        if (color) selectCustColor(color);
      });
    });

    var custColorPicker = document.getElementById('custColorPicker');
    if (custColorPicker) {
      custColorPicker.addEventListener('change', function () {
        selectCustColor(custColorPicker.value);
      });
    }

    var maintConfirmModal = document.getElementById('maintConfirmModal');
    var maintConfirmBtn = document.getElementById('maintConfirmSubmitBtn');
    if (maintConfirmModal && maintConfirmBtn) {
      document.querySelectorAll('[data-maint-confirm-form]').forEach(function (trigger) {
        trigger.addEventListener('click', function () {
          pendingMaintConfirmFormId = trigger.getAttribute('data-maint-confirm-form');
          var t = document.getElementById('maintConfirmTitle');
          var msg = document.getElementById('maintConfirmMessage');
          if (t) t.textContent = trigger.getAttribute('data-maint-confirm-title') || 'Confirm Action';
          if (msg) msg.textContent = trigger.getAttribute('data-maint-confirm-message') || 'Are you sure you want to continue?';
          maintConfirmBtn.textContent = trigger.getAttribute('data-maint-confirm-label') || 'Confirm';
          maintConfirmBtn.className = 'btn ' + (trigger.getAttribute('data-maint-confirm-variant') || 'btn-primary');
          maintConfirmModal.classList.add('active');
          document.body.style.overflow = 'hidden';
        });
      });
      maintConfirmBtn.addEventListener('click', function () {
        var formEl = pendingMaintConfirmFormId ? document.getElementById(pendingMaintConfirmFormId) : null;
        if (formEl) {
          if (window.PlatformUI) {
            window.PlatformUI.setButtonLoading(maintConfirmBtn, true, 'Processing...');
            window.PlatformUI.startPageLoading();
          }
          formEl.submit();
        } else {
          closeMaintConfirmModal();
        }
      });
      maintConfirmModal.addEventListener('click', function (e) {
        if (e.target === maintConfirmModal) closeMaintConfirmModal();
      });
    }

    document.querySelectorAll('.btn-open-schedule-invoices').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var scheduleId = btn.getAttribute('data-schedule-id') || '';
        var title = btn.getAttribute('data-schedule-title') || '';
        var clientName = btn.getAttribute('data-schedule-client') || '';
        var frequency = btn.getAttribute('data-schedule-frequency') || '';
        var invoices = [];
        try {
          invoices = JSON.parse(btn.getAttribute('data-schedule-invoices') || '[]');
        } catch (_err) {
          invoices = [];
        }
        openScheduleInvoicesModal(scheduleId, title, clientName, frequency, invoices);
      });
    });

    var startDateInput = document.getElementById('startDate');
    if (startDateInput && !startDateInput.value) {
      var todayStr = window.BillingSchedule
        ? window.BillingSchedule.getTodayLocalYyyyMmDd()
        : new Date().toISOString().split('T')[0];
      if (window.PlatformUI) {
        window.PlatformUI.setDate(startDateInput, todayStr, true);
      } else {
        startDateInput.value = todayStr;
      }
    }

    var freqEl = document.getElementById('frequency');
    if (freqEl) {
      freqEl.addEventListener('change', function () {
        handleFrequencyChange(freqEl.value, true);
      });
    }

    ['startDate', 'intervalMonths', 'endDate'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) {
        el.addEventListener('change', function () { recalculateBillingTimeline(true); });
        el.addEventListener('input', function () { recalculateBillingTimeline(true); });
      }
    });

    ['chargeAmount', 'taxType'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) {
        el.addEventListener('change', function () { recalculateBillingTimeline(false); });
        el.addEventListener('input', function () { recalculateBillingTimeline(false); });
      }
    });

    document.querySelectorAll('#maintenanceForm input[name="pricingMode"]').forEach(function (radio) {
      radio.addEventListener('change', function () { recalculateBillingTimeline(false); });
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        closeMaintConfirmModal();
        closeCustomizeModal();
        closeScheduleInvoicesModal();
      }
    });

    if (freqEl) {
      handleFrequencyChange(freqEl.value, false);
    } else {
      recalculateBillingTimeline(true);
    }
  });
})();
