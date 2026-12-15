(function () {
  'use strict';

  var MODAL_IDS = ['modalManualPayment', 'modalUpdateStatus', 'modalDeleteInvoice', 'modalSendReminder', 'modalSharePayLink', 'modalSendReceipt'];

  function copyTextSafe(text, successMsg) {
    if (!text) return;
    function done() {
      if (window.PlatformUI) window.PlatformUI.toast(successMsg || 'Copied to clipboard.', 'success');
    }
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(text).then(done).catch(function () {
        fallbackCopy(text, done);
      });
    } else {
      fallbackCopy(text, done);
    }
  }

  function fallbackCopy(text, onSuccess) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      if (typeof onSuccess === 'function') onSuccess();
    } catch (_e) {}
  }

  function normalizeWhatsAppPhone(raw) {
    var digits = String(raw || '').replace(/[^\d]/g, '');
    if (!digits) return '';
    if (digits.length === 10 && (digits.indexOf('07') === 0 || digits.indexOf('01') === 0)) {
      return '254' + digits.slice(1);
    }
    if (digits.length === 9 && (digits.indexOf('7') === 0 || digits.indexOf('1') === 0)) {
      return '254' + digits;
    }
    return digits;
  }

  function openModal(id) {
    var modal = document.getElementById(id);
    if (modal) {
      modal.classList.add('active');
      document.body.style.overflow = 'hidden';
    }
  }

  function closeModal(id) {
    var modal = document.getElementById(id);
    if (modal) {
      modal.classList.remove('active');
      if (!document.querySelector('.modal-overlay.active')) {
        document.body.style.overflow = '';
      }
    }
  }

  document.addEventListener('DOMContentLoaded', function () {
    var page = document.querySelector('.invoice-detail-page');
    var canExport = page && page.getAttribute('data-can-export') === 'true';

    if (window.location.search.indexOf('print=1') !== -1 && canExport) {
      setTimeout(function () { window.print(); }, 500);
    }

    var copyBtn = document.getElementById('btnCopyClientPayLink');
    if (copyBtn) {
      copyBtn.addEventListener('click', function () {
        var url = copyBtn.getAttribute('data-pay-url') || '';
        copyTextSafe(url, 'Client payment link copied to clipboard.');
      });
    }

    // Share Payment Link Modal controls
    var shareModal = document.getElementById('modalSharePayLink');
    if (shareModal) {
      var payUrl = shareModal.getAttribute('data-pay-url') || '';
      var shareSubject = shareModal.getAttribute('data-share-subject') || 'Invoice Payment Link';
      var clientEmail = shareModal.getAttribute('data-client-email') || '';
      var clientPhone = shareModal.getAttribute('data-client-phone') || '';
      var waPhone = normalizeWhatsAppPhone(clientPhone);

      var shareMsgInput = document.getElementById('sharePayMessage');
      var shareUrlInput = document.getElementById('sharePayLinkUrl');
      var btnCopyUrl = document.getElementById('btnModalCopyPayUrl');
      var btnCopyMsg = document.getElementById('btnModalCopyShareMsg');
      var linkWa = document.getElementById('linkShareWhatsApp');
      var linkMail = document.getElementById('linkShareEmailApp');
      var linkSms = document.getElementById('linkShareSms');
      var btnSystemDispatch = document.getElementById('btnShareViaSystemDispatch');
      var btnNativeShare = document.getElementById('btnShareNativeSheet');

      function syncShareLinks() {
        var msg = shareMsgInput ? shareMsgInput.value.trim() : payUrl;
        var encodedMsg = encodeURIComponent(msg);
        if (linkWa) {
          linkWa.href = waPhone
            ? ('https://wa.me/' + encodeURIComponent(waPhone) + '?text=' + encodedMsg)
            : ('https://wa.me/?text=' + encodedMsg);
        }
        if (linkMail) {
          linkMail.href =
            'mailto:' +
            encodeURIComponent(clientEmail) +
            '?subject=' +
            encodeURIComponent(shareSubject) +
            '&body=' +
            encodedMsg;
        }
        if (linkSms) {
          var smsRecipient = clientPhone ? String(clientPhone).replace(/[^\d+]/g, '') : '';
          linkSms.href = 'sms:' + smsRecipient + '?body=' + encodedMsg;
        }
      }

      syncShareLinks();

      if (shareMsgInput) {
        shareMsgInput.addEventListener('input', syncShareLinks);
      }

      if (shareUrlInput) {
        shareUrlInput.addEventListener('click', function () {
          shareUrlInput.select();
        });
      }

      if (btnCopyUrl) {
        btnCopyUrl.addEventListener('click', function () {
          copyTextSafe(payUrl, 'Payment link copied to clipboard.');
        });
      }

      if (btnCopyMsg) {
        btnCopyMsg.addEventListener('click', function () {
          var msg = shareMsgInput ? shareMsgInput.value.trim() : payUrl;
          copyTextSafe(msg, 'Share message copied to clipboard.');
        });
      }

      if (btnSystemDispatch) {
        btnSystemDispatch.addEventListener('click', function () {
          closeModal('modalSharePayLink');
          openModal('modalSendReminder');
        });
      }

      if (btnNativeShare && typeof navigator.share === 'function') {
        btnNativeShare.classList.remove('hidden');
        btnNativeShare.addEventListener('click', function () {
          var msg = shareMsgInput ? shareMsgInput.value.trim() : payUrl;
          navigator
            .share({
              title: shareSubject,
              text: msg,
              url: payUrl,
            })
            .catch(function () {});
        });
      }
    }

    document.querySelectorAll('[data-open-invoice-modal]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var target = btn.getAttribute('data-open-invoice-modal');
        if (target) openModal(target);
      });
    });

    document.querySelectorAll('[data-close-invoice-modal]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var target = btn.getAttribute('data-close-invoice-modal');
        if (target) closeModal(target);
      });
    });

    // SMS option: show the platform pricing notice whenever SMS is selected
    (function initReminderSms() {
      var smsEl = document.getElementById('reminderSms');
      var channelEl = document.getElementById('reminderChannel');
      var pricing = document.getElementById('reminderSmsPricing');
      if (!pricing) return;
      function sync() {
        var on = (smsEl && smsEl.checked) || (channelEl && channelEl.value === 'sms');
        pricing.classList.toggle('hidden', !on);
      }
      if (smsEl) smsEl.addEventListener('change', sync);
      if (channelEl) channelEl.addEventListener('change', sync);
      sync();
    })();

    var reminderForm = document.getElementById('sendInvoiceReminderForm');
    if (reminderForm) {
      reminderForm.addEventListener('submit', async function (e) {
        e.preventDefault();
        var invoiceId = reminderForm.getAttribute('data-invoice-id') || '';
        var btn = document.getElementById('btnSubmitSendReminder');
        var feedback = document.getElementById('sendReminderFeedback');
        if (window.PlatformUI && btn) window.PlatformUI.setButtonLoading(btn, true, 'Sending...');
        else if (btn) btn.disabled = true;

        try {
          var channelEl = document.getElementById('reminderChannel');
          var emailEl = document.getElementById('reminderEmail');
          var phoneEl = document.getElementById('reminderPhone');
          var smsEl = document.getElementById('reminderSms');
          var smsConsentEl = document.getElementById('reminderSmsConsent');
          var channelValue = channelEl ? channelEl.value : 'email';
          var wantsSms = channelValue === 'sms' || Boolean(smsEl && smsEl.checked);
          if (wantsSms && smsConsentEl && !smsConsentEl.checked) {
            if (feedback) {
              feedback.className = 'notice-banner notice-banner-warning';
              var consentP = document.createElement('p');
              consentP.className = 'text-xs m-0';
              consentP.textContent = 'Tick "I agree to be billed for this SMS" to send a platform SMS.';
              feedback.replaceChildren(consentP);
            }
            return;
          }
          var res = await fetch('/invoices/' + encodeURIComponent(invoiceId) + '/send-reminder', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({
              channel: channelValue,
              email: emailEl ? emailEl.value : '',
              phone: phoneEl ? phoneEl.value : '',
              sms: wantsSms,
              smsConsent: Boolean(smsConsentEl && smsConsentEl.checked),
            }),
          });
          var data = await res.json();
          if (feedback) {
            feedback.className = 'notice-banner ' + (data.success ? 'notice-banner-success' : 'notice-banner-danger');
            var p = document.createElement('p');
            p.className = 'text-xs m-0';
            p.textContent = data.message || (data.success ? 'Reminder sent.' : 'Failed to send reminder.');
            feedback.replaceChildren(p);
          }
          if (window.PlatformUI) {
            window.PlatformUI.toast(data.message || 'Done.', data.success ? 'success' : 'error');
          }
        } catch (err) {
          if (feedback) {
            feedback.className = 'notice-banner notice-banner-danger';
            var errP = document.createElement('p');
            errP.className = 'text-xs m-0';
            errP.textContent = 'Network error: ' + (err.message || 'Could not send reminder.');
            feedback.replaceChildren(errP);
          }
        } finally {
          if (window.PlatformUI && btn) window.PlatformUI.setButtonLoading(btn, false);
          else if (btn) btn.disabled = false;
        }
      });
    }

    var confirmDeleteBtn = document.getElementById('btnConfirmDeleteInvoice');
    var deleteForm = document.getElementById('deleteInvoiceForm');
    if (confirmDeleteBtn && deleteForm) {
      confirmDeleteBtn.addEventListener('click', function () {
        if (window.PlatformUI) {
          window.PlatformUI.setButtonLoading(confirmDeleteBtn, true, 'Deleting...');
          window.PlatformUI.startPageLoading();
        }
        deleteForm.submit();
      });
    }

    // Toggle channel dropdown inside Record Manual Payment modal
    var manualSendChk = document.getElementById('manualSendReceiptNow');
    var manualChannelWrap = document.getElementById('manualReceiptChannelWrap');
    if (manualSendChk && manualChannelWrap) {
      var syncManualChannel = function () {
        manualChannelWrap.classList.toggle('hidden', !manualSendChk.checked);
      };
      syncManualChannel();
      manualSendChk.addEventListener('change', syncManualChannel);
    }

    // Show Final Receipt delivery option when marking invoice PAID in Update Status modal
    var statusSelect = document.getElementById('statusSelect');
    var finalReceiptPanel = document.getElementById('statusFinalReceiptPanel');
    var finalReceiptChk = document.getElementById('sendFinalReceiptNow');
    var finalReceiptChannelWrap = document.getElementById('statusFinalReceiptChannelWrap');
    if (statusSelect && finalReceiptPanel) {
      var wasPaid = finalReceiptPanel.getAttribute('data-was-paid') === 'true';
      var syncStatusReceiptPanel = function () {
        var showPanel = !wasPaid && statusSelect.value === 'PAID';
        finalReceiptPanel.classList.toggle('hidden', !showPanel);
        if (finalReceiptChk && finalReceiptChannelWrap) {
          finalReceiptChannelWrap.classList.toggle('hidden', !finalReceiptChk.checked);
        }
      };
      syncStatusReceiptPanel();
      statusSelect.addEventListener('change', syncStatusReceiptPanel);
      if (finalReceiptChk) {
        finalReceiptChk.addEventListener('change', syncStatusReceiptPanel);
      }
    }

    // Send Receipt Modal (supports both individual payment receipts and full settled receipts)
    var sendReceiptForm = document.getElementById('sendInvoiceReceiptForm');
    var sendReceiptTitle = document.getElementById('sendReceiptModalTitle');
    var sendReceiptSub = document.getElementById('sendReceiptModalSubtitle');
    var sendReceiptFeedback = document.getElementById('sendReceiptFeedback');

    document.querySelectorAll('[data-open-send-receipt]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (!sendReceiptForm) return;
        var mode = btn.getAttribute('data-open-send-receipt') || 'full';
        var paymentId = btn.getAttribute('data-payment-id') || '';
        var label = btn.getAttribute('data-receipt-label') || 'Official Payment Receipt';

        sendReceiptForm.setAttribute('data-receipt-mode', mode);
        sendReceiptForm.setAttribute('data-payment-id', paymentId);
        if (sendReceiptTitle) {
          sendReceiptTitle.textContent = mode === 'full' ? 'Send final completed-payment receipt' : 'Send payment receipt';
        }
        if (sendReceiptSub) {
          sendReceiptSub.textContent = label;
        }
        if (sendReceiptFeedback) {
          sendReceiptFeedback.className = 'hidden';
          sendReceiptFeedback.replaceChildren();
        }
        openModal('modalSendReceipt');
      });
    });

    if (sendReceiptForm) {
      sendReceiptForm.addEventListener('submit', async function (e) {
        e.preventDefault();
        var invoiceId = sendReceiptForm.getAttribute('data-invoice-id') || '';
        var mode = sendReceiptForm.getAttribute('data-receipt-mode') || 'full';
        var paymentId = sendReceiptForm.getAttribute('data-payment-id') || '';
        var btn = document.getElementById('btnSubmitSendReceipt');
        var channelEl = document.getElementById('receiptSendChannel');
        var emailEl = document.getElementById('receiptSendEmail');
        var phoneEl = document.getElementById('receiptSendPhone');
        var sheetEl = document.querySelector('.document-sheet, .invoice-sheet');
        var activeTemplate = sheetEl ? (sheetEl.getAttribute('data-active-template') || '') : '';
        var activeColor = sheetEl ? (sheetEl.getAttribute('data-active-color') || '') : '';

        if (window.PlatformUI && btn) window.PlatformUI.setButtonLoading(btn, true, 'Sending...');
        else if (btn) btn.disabled = true;

        var endpoint = mode === 'payment' && paymentId
          ? ('/invoices/' + encodeURIComponent(invoiceId) + '/payments/' + encodeURIComponent(paymentId) + '/send-receipt')
          : ('/invoices/' + encodeURIComponent(invoiceId) + '/send-receipt');

        try {
          var res = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({
              channel: channelEl ? channelEl.value : 'EMAIL',
              email: emailEl ? emailEl.value : '',
              phone: phoneEl ? phoneEl.value : '',
              template: activeTemplate || undefined,
              color: activeColor || undefined,
            }),
          });
          var data = await res.json();
          if (sendReceiptFeedback) {
            sendReceiptFeedback.className = 'notice-banner ' + (data.success ? 'notice-banner-success' : 'notice-banner-danger');
            var msgP = document.createElement('p');
            msgP.className = 'text-xs m-0';
            msgP.textContent = data.message || (data.success ? 'Receipt sent successfully.' : 'Failed to send receipt.');
            sendReceiptFeedback.replaceChildren(msgP);
          }
          if (window.PlatformUI) {
            window.PlatformUI.toast(data.message || 'Done.', data.success ? 'success' : 'error');
          }
        } catch (err) {
          if (sendReceiptFeedback) {
            sendReceiptFeedback.className = 'notice-banner notice-banner-danger';
            var errP = document.createElement('p');
            errP.className = 'text-xs m-0';
            errP.textContent = 'Network error: ' + ((err && err.message) || 'Could not send receipt.');
            sendReceiptFeedback.replaceChildren(errP);
          }
        } finally {
          if (window.PlatformUI && btn) window.PlatformUI.setButtonLoading(btn, false);
          else if (btn) btn.disabled = false;
        }
      });
    }

    window.addEventListener('click', function (e) {
      MODAL_IDS.forEach(function (id) {
        var m = document.getElementById(id);
        if (m && e.target === m) closeModal(id);
      });
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        MODAL_IDS.forEach(closeModal);
      }
    });
  });
})();
