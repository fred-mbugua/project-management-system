(function () {
  'use strict';

  var invoiceId = '';
  var pollInterval = null;
  var c2bPollInterval = null;
  var pollCountdown = 45;
  var paypalRendered = false;

  function notify(msg, type) {
    if (window.PlatformUI) {
      window.PlatformUI.toast(msg, type || 'info');
    }
  }

  function isPanelVisible(panel) {
    return Boolean(panel && !panel.classList.contains('hidden') && panel.style.display !== 'none');
  }

  function initPaypalButtonsIfVisible() {
    if (paypalRendered) return;
    var container = document.getElementById('paypal-button-container');
    var panel = document.getElementById('tab-content-paypal-pay');
    if (!container || !panel || !isPanelVisible(panel)) return;
    if (!window.paypal) {
      setTimeout(initPaypalButtonsIfVisible, 150);
      return;
    }

    paypalRendered = true;
    container.replaceChildren();

    try {
      window.paypal.Buttons({
        style: { layout: 'vertical', color: 'gold', shape: 'rect', label: 'paypal' },
        createOrder: async function () {
          var res = await fetch('/subscription/paypal/create-order', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ invoiceId: invoiceId }),
          });
          var data = await res.json();
          if (!res.ok || !data.success) {
            notify(data.message || 'Failed to initialize PayPal checkout.', 'error');
            throw new Error(data.message || 'Failed to initialize PayPal order');
          }
          return data.orderId;
        },
        onApprove: async function (data) {
          var res = await fetch('/subscription/paypal/capture-order', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ invoiceId: invoiceId, orderId: data.orderID }),
          });
          var result = await res.json();
          if (res.ok && result.success) {
            window.location.href = result.redirectUrl || '/dashboard';
          } else {
            notify(result.message || 'Failed to capture PayPal payment.', 'error');
          }
        },
        onCancel: function () {},
        onError: function () {
          notify('PayPal checkout encountered an error.', 'error');
        },
      }).render('#paypal-button-container');
    } catch (_renderErr) {
      paypalRendered = false;
    }
  }

  function stopC2bBackgroundPoll() {
    if (c2bPollInterval) {
      clearInterval(c2bPollInterval);
      c2bPollInterval = null;
    }
  }

  function startC2bBackgroundPoll() {
    stopC2bBackgroundPoll();
    if (!invoiceId) return;
    c2bPollInterval = setInterval(async function () {
      try {
        var res = await fetch('/subscription/status/' + encodeURIComponent(invoiceId));
        var data = await res.json();
        if (data && data.isPaid) {
          stopC2bBackgroundPoll();
          notify('M-Pesa C2B payment received! Redirecting to dashboard...', 'success');
          window.location.href = '/dashboard';
        }
      } catch (_e) {}
    }, 5000);
  }

  function switchPaymentTab(tabId) {
    document.querySelectorAll('.tab-btn').forEach(function (btn) {
      btn.classList.remove('active');
    });
    document.querySelectorAll('.tab-content-panel').forEach(function (panel) {
      panel.classList.add('hidden');
      panel.style.display = 'none';
    });

    var activeBtn = document.getElementById('tab-btn-' + tabId);
    if (activeBtn) activeBtn.classList.add('active');

    var activeContent = document.getElementById('tab-content-' + tabId);
    if (activeContent) {
      activeContent.classList.remove('hidden');
      activeContent.style.display = 'block';
      if (tabId === 'paypal-pay') {
        setTimeout(initPaypalButtonsIfVisible, 60);
      }
      if (tabId === 'mpesa-paybill') {
        startC2bBackgroundPoll();
      } else {
        stopC2bBackgroundPoll();
      }
    }
  }

  async function handleMpesaStkPush(e) {
    e.preventDefault();
    var phoneEl = document.getElementById('mpesaPhoneInput');
    var phone = phoneEl ? phoneEl.value.trim() : '';
    if (!phone) {
      notify('Enter a valid Safaricom phone number.', 'warning');
      return;
    }

    var btn = document.getElementById('stkSubmitBtn');
    if (btn && window.PlatformUI) window.PlatformUI.setButtonLoading(btn, true, 'Sending Prompt...');
    else if (btn) btn.disabled = true;

    try {
      var res = await fetch('/subscription/mpesa-stk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ invoiceId: invoiceId, phoneNumber: phone }),
      });

      var data = await res.json();
      if (!res.ok || !data.success) {
        notify(data.message || 'Failed to send M-Pesa prompt.', 'error');
        if (btn && window.PlatformUI) window.PlatformUI.setButtonLoading(btn, false);
        else if (btn) btn.disabled = false;
        return;
      }

      var displayEl = document.getElementById('modalPhoneDisplay');
      if (displayEl) displayEl.textContent = data.phoneNumber || phone;
      var modal = document.getElementById('stkWaitingModal');
      if (modal) modal.classList.add('active');
      document.body.style.overflow = 'hidden';
      startPollingInvoice();
    } catch (_err) {
      notify('Network error communicating with payment server.', 'error');
      if (btn && window.PlatformUI) window.PlatformUI.setButtonLoading(btn, false);
      else if (btn) btn.disabled = false;
    }
  }

  function startPollingInvoice() {
    pollCountdown = 45;
    if (pollInterval) clearInterval(pollInterval);

    pollInterval = setInterval(async function () {
      pollCountdown--;
      var label = document.getElementById('stkTimerLabel');
      if (label) label.textContent = 'Waiting for confirmation (' + pollCountdown + 's)...';

      try {
        var checkRes = await fetch('/subscription/status/' + encodeURIComponent(invoiceId));
        var checkData = await checkRes.json();
        if (checkData.isPaid) {
          clearInterval(pollInterval);
          window.location.href = '/dashboard';
          return;
        }
      } catch (_e) {}

      if (pollCountdown <= 0) {
        clearInterval(pollInterval);
        if (label) label.textContent = 'Still waiting. If you already entered your PIN, select "Check payment status".';
      }
    }, 2000);
  }

  async function checkStkStatusNow(activeBtn) {
    if (!invoiceId) return;
    if (activeBtn && window.PlatformUI) window.PlatformUI.setButtonLoading(activeBtn, true, 'Checking...');
    else if (activeBtn) activeBtn.disabled = true;
    try {
      var res = await fetch('/subscription/status/' + encodeURIComponent(invoiceId));
      var data = await res.json();
      if (data && data.isPaid) {
        if (pollInterval) clearInterval(pollInterval);
        window.location.href = '/dashboard';
        return;
      }
      notify('Payment not yet confirmed by Safaricom. Please wait a few seconds after entering your PIN and try again.', 'info');
    } catch (_err) {
      notify('Could not check status right now. Please try again.', 'error');
    } finally {
      if (activeBtn && window.PlatformUI) window.PlatformUI.setButtonLoading(activeBtn, false);
      else if (activeBtn) activeBtn.disabled = false;
    }
  }

  function closeStkModal() {
    if (pollInterval) clearInterval(pollInterval);
    var modal = document.getElementById('stkWaitingModal');
    if (modal) modal.classList.remove('active');
    if (!document.querySelector('.modal-overlay.active')) {
      document.body.style.overflow = '';
    }
    var btn = document.getElementById('stkSubmitBtn');
    if (btn) {
      if (window.PlatformUI) window.PlatformUI.setButtonLoading(btn, false);
      else btn.disabled = false;
    }
  }

  async function confirmPaymentWithServer(method, ref, activeBtn) {
    try {
      var phoneEl = document.getElementById('mpesaPhoneInput');
      var res = await fetch('/subscription/verify-payment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          invoiceId: invoiceId,
          paymentMethod: method,
          transactionRef: ref || ('REC_' + Math.random().toString(36).substring(2, 10).toUpperCase()),
          phoneNumber: phoneEl ? phoneEl.value : '',
        }),
      });

      var data = await res.json();
      if (res.ok && data.success) {
        window.location.href = data.redirectUrl || '/dashboard';
      } else {
        notify(data.message || 'Payment confirmation failed.', 'error');
        if (activeBtn && window.PlatformUI) window.PlatformUI.setButtonLoading(activeBtn, false);
        else if (activeBtn) activeBtn.disabled = false;
      }
    } catch (_err) {
      notify('Server error verifying payment.', 'error');
      if (activeBtn && window.PlatformUI) window.PlatformUI.setButtonLoading(activeBtn, false);
      else if (activeBtn) activeBtn.disabled = false;
    }
  }

  async function handlePaybillVerification(e) {
    e.preventDefault();
    var codeEl = document.getElementById('mpesaCodeInput');
    var code = codeEl ? codeEl.value.trim() : '';
    if (!code || code.length < 5) {
      notify('Enter a valid M-Pesa confirmation code.', 'warning');
      return;
    }

    var btn = document.getElementById('paybillSubmitBtn');
    if (btn && window.PlatformUI) window.PlatformUI.setButtonLoading(btn, true, 'Verifying...');
    else if (btn) btn.disabled = true;

    await confirmPaymentWithServer('MPESA_PAYBILL', code, btn);
  }

  async function handlePaypalManualSubmit(e) {
    e.preventDefault();
    var refEl = document.getElementById('paypalRefInput');
    var ref = refEl ? refEl.value.trim() : '';
    if (!ref || ref.length < 5) {
      notify('Enter a valid PayPal Transaction ID (min 5 characters).', 'warning');
      return;
    }
    var btn = document.getElementById('paypalVerifyBtn');
    if (btn && window.PlatformUI) window.PlatformUI.setButtonLoading(btn, true, 'Verifying...');
    await confirmPaymentWithServer('PAYPAL', ref, btn);
  }

  function showPaystackCardError(msg) {
    var box = document.getElementById('paystackCardErrorBox');
    var text = document.getElementById('paystackCardErrorText');
    if (!box || !text) return;
    if (msg) {
      text.textContent = msg;
      box.classList.remove('hidden');
      box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } else {
      text.textContent = '';
      box.classList.add('hidden');
    }
  }

  async function handleChargeSavedCard(btn) {
    if (!invoiceId) return;
    var selectedRadio = document.querySelector('input[name="selectedSavedCardId"]:checked');
    var cardId = selectedRadio ? selectedRadio.value : '';
    if (!cardId) {
      showPaystackCardError('Please select a saved card to charge.');
      return;
    }

    showPaystackCardError('');
    if (btn && window.PlatformUI) window.PlatformUI.setButtonLoading(btn, true, 'Charging Card...');
    else if (btn) btn.disabled = true;

    try {
      var res = await fetch('/subscription/paystack/charge-saved', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ invoiceId: invoiceId, cardId: cardId }),
      });
      var data = await res.json();
      if (res.ok && data.success) {
        notify(data.message || 'Card charged successfully!', 'success');
        window.location.href = data.redirectUrl || '/dashboard';
        return;
      }
      var errMsg = data.errorMessage || data.message || 'Your card was declined. Please try another card or payment method.';
      showPaystackCardError(errMsg);
      notify(errMsg, 'error');
    } catch (_err) {
      var netErr = 'Network error while charging your saved card. Please try again.';
      showPaystackCardError(netErr);
      notify(netErr, 'error');
    } finally {
      if (btn && window.PlatformUI) window.PlatformUI.setButtonLoading(btn, false);
      else if (btn) btn.disabled = false;
    }
  }

  async function handlePaystackNewCard(btn) {
    if (!invoiceId) return;
    var saveCb = document.getElementById('paystackSaveCardCheckbox');
    var defCb = document.getElementById('paystackSetDefaultCheckbox');
    var saveCard = saveCb ? saveCb.checked : true;
    var setAsDefault = saveCard && defCb ? defCb.checked : false;

    showPaystackCardError('');
    if (btn && window.PlatformUI) window.PlatformUI.setButtonLoading(btn, true, 'Redirecting to Paystack...');
    else if (btn) btn.disabled = true;

    try {
      var res = await fetch('/subscription/paystack/initialize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          invoiceId: invoiceId,
          saveCard: saveCard,
          setAsDefault: setAsDefault,
        }),
      });
      var data = await res.json();
      if (res.ok && data.success) {
        if (data.isPaid) {
          window.location.href = data.redirectUrl || '/dashboard';
          return;
        }
        if (data.authorizationUrl) {
          window.location.href = data.authorizationUrl;
          return;
        }
      }
      var errMsg = data.message || 'Could not start Paystack card checkout.';
      showPaystackCardError(errMsg);
      notify(errMsg, 'error');
    } catch (_err) {
      var netErr = 'Network error communicating with Paystack. Please try again.';
      showPaystackCardError(netErr);
      notify(netErr, 'error');
    } finally {
      if (btn && window.PlatformUI) window.PlatformUI.setButtonLoading(btn, false);
      else if (btn) btn.disabled = false;
    }
  }

  function simulateInstantConfirm(method, activeBtn) {
    if (activeBtn && window.PlatformUI) {
      window.PlatformUI.setButtonLoading(activeBtn, true, 'Processing...');
    } else if (activeBtn) {
      activeBtn.disabled = true;
    }
    var randomRef = 'SIM_' + Math.random().toString(36).substring(2, 10).toUpperCase();
    confirmPaymentWithServer(method, randomRef, activeBtn);
  }

  document.addEventListener('DOMContentLoaded', function () {
    var page = document.querySelector('.subscription-pay-page');
    invoiceId = page ? page.getAttribute('data-invoice-id') || '' : '';

    document.querySelectorAll('[data-payment-tab]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var tabId = btn.getAttribute('data-payment-tab');
        if (tabId) switchPaymentTab(tabId);
      });
    });

    var stkForm = document.getElementById('stkPushForm');
    if (stkForm) stkForm.addEventListener('submit', handleMpesaStkPush);

    var paybillForm = document.getElementById('paybillVerifyForm');
    if (paybillForm) paybillForm.addEventListener('submit', handlePaybillVerification);

    var paypalForm = document.getElementById('paypalVerifyForm');
    if (paypalForm) paypalForm.addEventListener('submit', handlePaypalManualSubmit);

    document.querySelectorAll('[data-simulate-method]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var method = btn.getAttribute('data-simulate-method');
        if (method) simulateInstantConfirm(method, btn);
      });
    });

    document.querySelectorAll('[data-check-stk-status]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        checkStkStatusNow(btn);
      });
    });

    document.querySelectorAll('[data-close-stk-modal]').forEach(function (btn) {
      btn.addEventListener('click', closeStkModal);
    });

    document.querySelectorAll('[data-copy-text]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var text = btn.getAttribute('data-copy-text') || '';
        if (text && navigator.clipboard) {
          navigator.clipboard.writeText(text).then(function () {
            notify('Copied ' + text, 'success');
          }).catch(function () {});
        }
      });
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closeStkModal();
    });

    var chargeSavedBtn = document.getElementById('btnChargeSavedCard');
    if (chargeSavedBtn) {
      chargeSavedBtn.addEventListener('click', function () {
        handleChargeSavedCard(chargeSavedBtn);
      });
    }

    var newCardBtn = document.getElementById('btnPaystackNewCard');
    if (newCardBtn) {
      newCardBtn.addEventListener('click', function () {
        handlePaystackNewCard(newCardBtn);
      });
    }

    var saveCb = document.getElementById('paystackSaveCardCheckbox');
    var setDefWrap = document.getElementById('paystackSetDefaultWrap');
    if (saveCb && setDefWrap) {
      saveCb.addEventListener('change', function () {
        setDefWrap.classList.toggle('hidden', !saveCb.checked);
      });
    }

    document.querySelectorAll('input[name="selectedSavedCardId"]').forEach(function (radio) {
      radio.addEventListener('change', function () {
        document.querySelectorAll('[data-saved-card-option]').forEach(function (lbl) {
          lbl.classList.remove('is-selected');
        });
        var parentLbl = radio.closest('[data-saved-card-option]');
        if (parentLbl) parentLbl.classList.add('is-selected');
      });
    });

    var urlParams = new URLSearchParams(window.location.search);
    if (urlParams.get('tab') === 'card' && document.getElementById('tab-btn-card-pay')) {
      switchPaymentTab('card-pay');
    }

    // Global KES / USD display switcher on checkout page
    document.querySelectorAll('[data-set-pricing-currency]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var active = btn.getAttribute('data-set-pricing-currency') === 'USD' ? 'USD' : 'KES';
        var secureAttr = window.location.protocol === 'https:' ? '; Secure' : '';
        document.cookie = 'pmerp_pricing_currency=' + active + '; Path=/; Max-Age=2592000; SameSite=Lax' + secureAttr;

        document.querySelectorAll('[data-price-kes][data-price-usd]').forEach(function (el) {
          var nextText = active === 'USD' ? el.getAttribute('data-price-usd') : el.getAttribute('data-price-kes');
          if (nextText !== null) el.textContent = nextText;
        });

        document.querySelectorAll('[data-set-pricing-currency]').forEach(function (b) {
          var isSel = b.getAttribute('data-set-pricing-currency') === active;
          b.classList.toggle('is-active', isSel);
          b.setAttribute('aria-pressed', isSel ? 'true' : 'false');
        });

        // Switch recommended payment method tab smoothly when toggling currency
        if (active === 'USD') {
          if (document.getElementById('tab-btn-paypal-pay')) switchPaymentTab('paypal-pay');
          else if (document.getElementById('tab-btn-card-pay')) switchPaymentTab('card-pay');
        } else if (document.getElementById('tab-btn-mpesa-stk')) {
          switchPaymentTab('mpesa-stk');
        }
      });
    });

    var paypalPanel = document.getElementById('tab-content-paypal-pay');
    if (isPanelVisible(paypalPanel)) {
      setTimeout(initPaypalButtonsIfVisible, 100);
    }

    var paybillPanel = document.getElementById('tab-content-mpesa-paybill');
    if (isPanelVisible(paybillPanel)) {
      startC2bBackgroundPoll();
    }
  });
})();
