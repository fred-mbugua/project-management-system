(function () {
  'use strict';

  var token = '';
  var pollInterval = null;

  function applyPrimaryColor() {
    var raw = document.body ? document.body.getAttribute('data-primary-color') : '';
    if (raw && /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(raw.trim())) {
      document.documentElement.style.setProperty('--primary', raw.trim());
    }
  }

  function showPortalToast(message, type) {
    var area = document.getElementById('portalToastArea');
    if (!area) return;
    var toast = document.createElement('div');
    toast.className = 'portal-toast' + (type === 'error' ? ' is-error' : (type === 'success' ? ' is-success' : ''));
    toast.textContent = message;
    area.appendChild(toast);
    setTimeout(function () {
      toast.remove();
    }, 4000);
  }

  function setBtnLoading(btn, isLoading, labelText) {
    if (!btn) return;
    if (isLoading) {
      btn.disabled = true;
      btn._origNodes = Array.prototype.slice.call(btn.childNodes);
      var spinner = document.createElement('i');
      spinner.className = 'uil uil-spinner-alt spin';
      var span = document.createElement('span');
      span.textContent = labelText || 'Processing...';
      btn.replaceChildren(spinner, span);
    } else {
      btn.disabled = false;
      if (btn._origNodes) {
        btn.replaceChildren.apply(btn, btn._origNodes);
        btn._origNodes = null;
      }
    }
  }

  function startPollingStatus(intervalMs) {
    if (pollInterval) clearInterval(pollInterval);
    pollInterval = setInterval(async function () {
      try {
        var res = await fetch('/pay/' + encodeURIComponent(token) + '/status');
        var data = await res.json();
        if (data.isPaid || data.invoiceStatus === 'PAID') {
          clearInterval(pollInterval);
          window.location.reload();
        }
      } catch (_err) {}
    }, intervalMs || 3000);
  }

  function switchTab(tabId) {
    document.querySelectorAll('.tab-btn[data-tab]').forEach(function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-tab') === tabId);
    });
    document.querySelectorAll('.tab-panel').forEach(function (panel) {
      panel.classList.remove('active');
    });
    var targetPanel = document.getElementById('tab-' + tabId);
    if (targetPanel) targetPanel.classList.add('active');
    if (tabId === 'mpesa-paybill') {
      startPollingStatus(5000);
    }
  }

  function openStkModal() {
    var overlay = document.getElementById('stkOverlay');
    if (overlay) overlay.classList.add('is-open');
  }

  function closeStkModal() {
    if (pollInterval) clearInterval(pollInterval);
    var overlay = document.getElementById('stkOverlay');
    if (overlay) overlay.classList.remove('is-open');
  }

  async function handleMpesaStk(e) {
    e.preventDefault();
    var phoneEl = document.getElementById('mpesaPhone');
    var phone = phoneEl ? phoneEl.value.trim() : '';
    var btn = document.getElementById('stkSubmitBtn');

    try {
      setBtnLoading(btn, true, 'Sending Prompt...');
      var res = await fetch('/pay/' + encodeURIComponent(token) + '/mpesa-stk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phoneNumber: phone }),
      });
      var data = await res.json();

      if (data.success) {
        var msgEl = document.getElementById('stkMessageText');
        if (msgEl) msgEl.textContent = data.message || 'Enter your M-Pesa PIN on your phone to confirm.';
        openStkModal();
        startPollingStatus();
      } else {
        showPortalToast(data.message || 'Could not send M-Pesa prompt.', 'error');
      }
    } catch (_err) {
      showPortalToast('Network error sending M-Pesa request. Please try again.', 'error');
    } finally {
      setBtnLoading(btn, false);
    }
  }

  async function checkStatusNow(btn) {
    try {
      setBtnLoading(btn, true, 'Checking...');
      var res = await fetch('/pay/' + encodeURIComponent(token) + '/status');
      var data = await res.json();
      if (data.isPaid || data.invoiceStatus === 'PAID') {
        if (pollInterval) clearInterval(pollInterval);
        showPortalToast('Payment confirmed! Loading receipt...', 'success');
        window.location.reload();
      } else if (data.paymentStatus === 'FAILED') {
        if (pollInterval) clearInterval(pollInterval);
        closeStkModal();
        showPortalToast('M-Pesa STK Push was cancelled or failed. Please try again.', 'error');
      } else {
        showPortalToast('Still awaiting M-Pesa confirmation. Enter your PIN on your phone.', 'info');
      }
    } catch (_err) {
      showPortalToast('Could not check status right now. Please try again.', 'error');
    } finally {
      setBtnLoading(btn, false);
    }
  }

  async function handlePaybillVerify(e) {
    e.preventDefault();
    var codeEl = document.getElementById('mpesaReceiptCode');
    var code = codeEl ? codeEl.value.trim() : '';
    if (!code) return;
    var btn = document.getElementById('paybillSubmitBtn');
    setBtnLoading(btn, true, 'Verifying...');
    try {
      var res = await fetch('/pay/' + encodeURIComponent(token) + '/verify-c2b', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mpesaCode: code }),
      });
      var data = await res.json();
      if (data.success) {
        if (pollInterval) clearInterval(pollInterval);
        showPortalToast(data.message || 'M-Pesa payment reconciled!', 'success');
        setTimeout(function () { window.location.reload(); }, 900);
      } else {
        showPortalToast(data.message || 'Could not reconcile M-Pesa code.', 'error');
        setBtnLoading(btn, false);
      }
    } catch (_err) {
      showPortalToast('Network error verifying M-Pesa code. Please try again.', 'error');
      setBtnLoading(btn, false);
    }
  }

  async function simulatePaymentConfirm(method, customRef, activeBtn) {
    if (activeBtn) setBtnLoading(activeBtn, true, 'Processing...');
    try {
      var phoneEl = document.getElementById('mpesaPhone');
      var res = await fetch('/pay/' + encodeURIComponent(token) + '/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          paymentMethod: method,
          transactionRef: customRef || ('MPESA_' + Math.random().toString(36).substring(2, 10).toUpperCase()),
          phoneNumber: phoneEl ? phoneEl.value : '254700000000',
        }),
      });
      var data = await res.json();
      if (data.success) {
        if (pollInterval) clearInterval(pollInterval);
        showPortalToast('Payment confirmed. Receipt ' + (data.receiptNumber || '') + ' issued.', 'success');
        setTimeout(function () { window.location.reload(); }, 900);
      } else {
        showPortalToast(data.message || 'Payment confirmation failed.', 'error');
        if (activeBtn) setBtnLoading(activeBtn, false);
      }
    } catch (_err) {
      showPortalToast('Payment verification failed. Please try again.', 'error');
      if (activeBtn) setBtnLoading(activeBtn, false);
    }
  }

  document.addEventListener('DOMContentLoaded', function () {
    applyPrimaryColor();
    token = document.body ? document.body.getAttribute('data-token') || '' : '';

    document.querySelectorAll('.tab-btn[data-tab]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var tabId = btn.getAttribute('data-tab');
        if (tabId) switchTab(tabId);
      });
    });

    var stkForm = document.getElementById('stkForm');
    if (stkForm) stkForm.addEventListener('submit', handleMpesaStk);

    var paybillForm = document.getElementById('paybillVerifyForm');
    if (paybillForm) paybillForm.addEventListener('submit', handlePaybillVerify);

    document.querySelectorAll('[data-simulate-payment]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var method = btn.getAttribute('data-simulate-payment');
        if (method) simulatePaymentConfirm(method, undefined, btn);
      });
    });

    var checkBtn = document.getElementById('btnCheckStkNow');
    if (checkBtn) {
      checkBtn.addEventListener('click', function () {
        checkStatusNow(checkBtn);
      });
    }

    document.querySelectorAll('[data-close-stk-overlay]').forEach(function (btn) {
      btn.addEventListener('click', closeStkModal);
    });

    document.querySelectorAll('[data-copy-text]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var text = btn.getAttribute('data-copy-text') || '';
        if (text && navigator.clipboard) {
          navigator.clipboard.writeText(text).then(function () {
            showPortalToast('Copied ' + text, 'success');
          }).catch(function () {});
        }
      });
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closeStkModal();
    });
  });
})();
