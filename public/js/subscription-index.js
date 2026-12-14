(function () {
  'use strict';

  function openModalById(id) {
    var modal = document.getElementById(id);
    if (modal) {
      modal.classList.add('active');
      document.body.style.overflow = 'hidden';
    }
  }

  function closeModalById(id) {
    var modal = document.getElementById(id);
    if (modal) {
      modal.classList.remove('active');
      if (!document.querySelector('.modal-overlay.active')) {
        document.body.style.overflow = '';
      }
    }
  }

  function closeAllModals() {
    closeModalById('modalCancelSubscription');
    closeModalById('modalAddCard');
    closeModalById('modalRemoveCard');
  }

  function setAddCardError(msg) {
    var errBox = document.getElementById('addCardErrorBox');
    if (!errBox) return;
    if (msg) {
      errBox.textContent = msg;
      errBox.classList.remove('hidden');
    } else {
      errBox.textContent = '';
      errBox.classList.add('hidden');
    }
  }

  async function startAddCardFlow(btn) {
    setAddCardError('');
    var defCb = document.getElementById('addCardSetDefaultCheckbox');
    var setAsDefault = defCb ? defCb.checked : true;

    if (btn && window.PlatformUI) window.PlatformUI.setButtonLoading(btn, true, 'Redirecting to Paystack...');
    else if (btn) btn.disabled = true;

    try {
      var res = await fetch('/subscription/cards/add', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ setAsDefault: setAsDefault }),
      });
      var data = await res.json();
      if (res.ok && data.success && data.authorizationUrl) {
        window.location.href = data.authorizationUrl;
        return;
      }
      var errMsg = data.message || 'Could not initialize Paystack card verification.';
      setAddCardError(errMsg);
      if (window.PlatformUI) window.PlatformUI.toast(errMsg, 'error');
    } catch (_err) {
      var netErr = 'Network error communicating with Paystack. Please try again.';
      setAddCardError(netErr);
      if (window.PlatformUI) window.PlatformUI.toast(netErr, 'error');
    } finally {
      if (btn && window.PlatformUI) window.PlatformUI.setButtonLoading(btn, false);
      else if (btn) btn.disabled = false;
    }
  }

  document.addEventListener('DOMContentLoaded', function () {
    // Global KES / USD display currency switcher
    function setPricingCurrency(currency) {
      var active = currency === 'USD' ? 'USD' : 'KES';
      var secureAttr = window.location.protocol === 'https:' ? '; Secure' : '';
      document.cookie = 'pmerp_pricing_currency=' + active + '; Path=/; Max-Age=2592000; SameSite=Lax' + secureAttr;
      document.querySelectorAll('[data-price-kes][data-price-usd]').forEach(function (el) {
        var nextText = active === 'USD' ? el.getAttribute('data-price-usd') : el.getAttribute('data-price-kes');
        if (nextText !== null) el.textContent = nextText;
      });
      document.querySelectorAll('[data-set-pricing-currency]').forEach(function (btn) {
        var isSel = btn.getAttribute('data-set-pricing-currency') === active;
        btn.classList.toggle('is-active', isSel);
        btn.setAttribute('aria-pressed', isSel ? 'true' : 'false');
      });
    }

    document.querySelectorAll('[data-set-pricing-currency]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var target = btn.getAttribute('data-set-pricing-currency');
        if (target === 'KES' || target === 'USD') setPricingCurrency(target);
      });
    });

    var openCancelBtn = document.getElementById('btn-cancel-subscription');
    if (openCancelBtn) {
      openCancelBtn.addEventListener('click', function () {
        openModalById('modalCancelSubscription');
      });
    }

    document.querySelectorAll('[data-close-cancel-modal]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        closeModalById('modalCancelSubscription');
      });
    });

    var openAddCardBtn = document.getElementById('btnAddNewCard');
    if (openAddCardBtn) {
      openAddCardBtn.addEventListener('click', function () {
        setAddCardError('');
        openModalById('modalAddCard');
      });
    }

    document.querySelectorAll('[data-open-add-card]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        setAddCardError('');
        openModalById('modalAddCard');
      });
    });

    document.querySelectorAll('[data-close-add-card-modal]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        closeModalById('modalAddCard');
      });
    });

    var confirmAddCardBtn = document.getElementById('btnConfirmAddCard');
    if (confirmAddCardBtn) {
      confirmAddCardBtn.addEventListener('click', function () {
        startAddCardFlow(confirmAddCardBtn);
      });
    }

    document.querySelectorAll('[data-remove-card-id]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var cardId = btn.getAttribute('data-remove-card-id') || '';
        var cardLabel = btn.getAttribute('data-remove-card-label') || 'this card';
        var form = document.getElementById('removeCardForm');
        var labelEl = document.getElementById('removeCardLabelText');
        if (form && cardId) {
          form.setAttribute('action', '/subscription/cards/' + encodeURIComponent(cardId) + '/delete');
        }
        if (labelEl) {
          labelEl.textContent = cardLabel;
        }
        openModalById('modalRemoveCard');
      });
    });

    document.querySelectorAll('[data-close-remove-card-modal]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        closeModalById('modalRemoveCard');
      });
    });

    ['modalCancelSubscription', 'modalAddCard', 'modalRemoveCard'].forEach(function (id) {
      var modal = document.getElementById(id);
      if (modal) {
        modal.addEventListener('click', function (e) {
          if (e.target === modal) closeModalById(id);
        });
      }
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closeAllModals();
    });
  });
})();
