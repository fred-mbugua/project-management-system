(function () {
  'use strict';

  var pollTimer = null;

  function getUnlockBase() {
    var modal = document.getElementById('modalDocUnlock');
    return modal ? modal.getAttribute('data-unlock-base') || '' : '';
  }

  window.openDocUnlockModal = function () {
    var modal = document.getElementById('modalDocUnlock');
    if (modal) {
      modal.classList.add('active');
      document.body.style.overflow = 'hidden';
      var phone = document.getElementById('docUnlockPhone');
      if (phone) {
        setTimeout(function () { phone.focus(); }, 60);
      }
    }
  };

  window.closeDocUnlockModal = function () {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    var modal = document.getElementById('modalDocUnlock');
    if (modal) {
      modal.classList.remove('active');
      if (!document.querySelector('.modal-overlay.active')) {
        document.body.style.overflow = '';
      }
    }
  };

  function showErr(msg) {
    var box = document.getElementById('docUnlockErrorBox');
    if (!box) return;
    if (msg) {
      box.textContent = msg;
      box.classList.remove('hidden');
    } else {
      box.textContent = '';
      box.classList.add('hidden');
    }
  }

  function startPolling(unlockBase) {
    if (pollTimer) clearInterval(pollTimer);
    var attempts = 0;
    pollTimer = setInterval(function () {
      attempts++;
      if (attempts > 40) {
        clearInterval(pollTimer);
        pollTimer = null;
        return;
      }
      fetch(unlockBase + '/unlock/status', { credentials: 'same-origin' })
        .then(function (r) { return r.json(); })
        .then(function (data) {
          if (data && data.isPaid) {
            clearInterval(pollTimer);
            pollTimer = null;
            if (window.PlatformUI) window.PlatformUI.toast('Payment received! Document unlocked.', 'success');
            window.location.href = unlockBase;
          } else if (data && data.status === 'FAILED') {
            clearInterval(pollTimer);
            pollTimer = null;
            var wb = document.getElementById('docUnlockWaitBox');
            if (wb) wb.classList.add('hidden');
            showErr(data.resultDesc || 'Payment was cancelled or failed. Please try again.');
          }
        })
        .catch(function () {});
    }, 3000);
  }

  function initDocUnlockModal() {
    var modal = document.getElementById('modalDocUnlock');
    if (!modal || modal.dataset.bound === 'true') return;
    modal.dataset.bound = 'true';

    var unlockBase = getUnlockBase();
    var autoOpen = modal.getAttribute('data-auto-open') === 'true';

    document.querySelectorAll('[data-doc-unlock-open]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        window.openDocUnlockModal();
      });
    });

    document.querySelectorAll('[data-doc-unlock-close]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        window.closeDocUnlockModal();
      });
    });

    var form = document.getElementById('docUnlockStkForm');
    var waitBox = document.getElementById('docUnlockWaitBox');
    var waitText = document.getElementById('docUnlockWaitText');
    var submitBtn = document.getElementById('btnSendUnlockStk');

    if (form) {
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        showErr('');
        var phoneEl = document.getElementById('docUnlockPhone');
        var phone = phoneEl ? phoneEl.value.trim() : '';
        if (!phone) return;
        if (submitBtn && window.PlatformUI) window.PlatformUI.setButtonLoading(submitBtn, true, 'Sending Prompt...');
        else if (submitBtn) submitBtn.disabled = true;

        fetch(unlockBase + '/unlock/mpesa-stk', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ phoneNumber: phone }),
        })
          .then(function (r) { return r.json(); })
          .then(function (data) {
            if (submitBtn && window.PlatformUI) window.PlatformUI.setButtonLoading(submitBtn, false);
            else if (submitBtn) submitBtn.disabled = false;
            if (data.alreadyPaid) {
              window.location.href = unlockBase;
              return;
            }
            if (data.success) {
              if (waitText) waitText.textContent = data.message || 'Check your phone and enter your M-Pesa PIN.';
              if (waitBox) waitBox.classList.remove('hidden');
              startPolling(unlockBase);
            } else {
              showErr(data.message || 'Could not initiate M-Pesa prompt.');
            }
          })
          .catch(function () {
            if (submitBtn && window.PlatformUI) window.PlatformUI.setButtonLoading(submitBtn, false);
            else if (submitBtn) submitBtn.disabled = false;
            showErr('Network error sending M-Pesa prompt. Please try again.');
          });
      });
    }

    var simBtn = document.getElementById('btnSimulateDocUnlock');
    if (simBtn) {
      simBtn.addEventListener('click', function () {
        showErr('');
        if (window.PlatformUI) window.PlatformUI.setButtonLoading(simBtn, true, 'Processing...');
        else simBtn.disabled = true;
        fetch(unlockBase + '/unlock/confirm', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({}),
        })
          .then(function (r) { return r.json(); })
          .then(function (data) {
            if (data.success) {
              window.location.href = unlockBase;
            } else {
              if (window.PlatformUI) window.PlatformUI.setButtonLoading(simBtn, false);
              else simBtn.disabled = false;
              showErr(data.message || 'Could not complete sandbox unlock.');
            }
          })
          .catch(function () {
            if (window.PlatformUI) window.PlatformUI.setButtonLoading(simBtn, false);
            else simBtn.disabled = false;
            showErr('Request failed. Please try again.');
          });
      });
    }

    var verifyBtn = document.getElementById('btnVerifyDocUnlockCode');
    if (verifyBtn) {
      verifyBtn.addEventListener('click', function () {
        showErr('');
        var codeEl = document.getElementById('docUnlockManualCode');
        var code = codeEl ? codeEl.value.trim() : '';
        if (!code) {
          showErr('Please enter your M-Pesa confirmation code.');
          return;
        }
        if (window.PlatformUI) window.PlatformUI.setButtonLoading(verifyBtn, true, 'Verifying...');
        else verifyBtn.disabled = true;
        fetch(unlockBase + '/unlock/confirm', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ mpesaCode: code }),
        })
          .then(function (r) { return r.json(); })
          .then(function (data) {
            if (data.success) {
              window.location.href = unlockBase;
            } else {
              if (window.PlatformUI) window.PlatformUI.setButtonLoading(verifyBtn, false);
              else verifyBtn.disabled = false;
              showErr(data.message || 'Invalid confirmation code.');
            }
          })
          .catch(function () {
            if (window.PlatformUI) window.PlatformUI.setButtonLoading(verifyBtn, false);
            else verifyBtn.disabled = false;
            showErr('Could not verify code. Please try again.');
          });
      });
    }

    var c2bDetails = document.getElementById('docUnlockC2bDetails');
    if (c2bDetails) {
      c2bDetails.addEventListener('toggle', function () {
        if (c2bDetails.open && unlockBase) {
          startPolling(unlockBase);
        }
      });
    }

    modal.addEventListener('click', function (e) {
      if (e.target === modal) window.closeDocUnlockModal();
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') window.closeDocUnlockModal();
    });

    if (autoOpen) {
      setTimeout(window.openDocUnlockModal, 180);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initDocUnlockModal);
  } else {
    initDocUnlockModal();
  }
})();
