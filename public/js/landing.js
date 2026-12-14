(function () {
  'use strict';

  var CURRENCY_COOKIE = 'pmerp_pricing_currency';

  function persistPricingCurrency(currency) {
    var val = currency === 'USD' ? 'USD' : 'KES';
    var secureAttr = window.location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = CURRENCY_COOKIE + '=' + val + '; Path=/; Max-Age=2592000; SameSite=Lax' + secureAttr;
  }

  function applyPricingCurrency(currency, shouldPersist) {
    var active = currency === 'USD' ? 'USD' : 'KES';
    if (document.body) {
      document.body.setAttribute('data-pricing-currency', active);
    }

    document.querySelectorAll('[data-price-kes][data-price-usd]').forEach(function (el) {
      var nextText = active === 'USD' ? el.getAttribute('data-price-usd') : el.getAttribute('data-price-kes');
      if (nextText !== null) {
        el.textContent = nextText;
      }
    });

    document.querySelectorAll('[data-copy-kes][data-copy-usd]').forEach(function (el) {
      var nextCopy = active === 'USD' ? el.getAttribute('data-copy-usd') : el.getAttribute('data-copy-kes');
      if (nextCopy !== null) {
        el.textContent = nextCopy;
      }
    });

    document.querySelectorAll('[data-set-pricing-currency]').forEach(function (btn) {
      var btnCur = btn.getAttribute('data-set-pricing-currency');
      var isSelected = btnCur === active;
      btn.classList.toggle('is-active', isSelected);
      btn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
    });

    if (shouldPersist) {
      persistPricingCurrency(active);
    }
  }

  document.addEventListener('DOMContentLoaded', function () {
    var mobileToggle = document.getElementById('mobileNavToggle');
    var mobileDrawer = document.getElementById('mobileNavDrawer');
    if (mobileToggle && mobileDrawer) {
      mobileToggle.addEventListener('click', function () {
        var isOpen = mobileDrawer.classList.toggle('is-open');
        mobileToggle.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
        var icon = mobileToggle.querySelector('i');
        if (icon) icon.className = isOpen ? 'uil uil-times' : 'uil uil-bars';
      });
    }

    document.querySelectorAll('.faq-question').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var item = btn.closest('.faq-item');
        if (!item) return;
        var answer = item.querySelector('.faq-answer');
        if (!answer) return;
        var icon = btn.querySelector('i');
        var isCollapsed = answer.classList.toggle('is-collapsed');
        if (icon) {
          icon.className = isCollapsed ? 'uil uil-angle-down' : 'uil uil-angle-up';
        }
      });
    });

    // Global KES / USD switcher pill buttons
    document.querySelectorAll('[data-set-pricing-currency]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var targetCur = btn.getAttribute('data-set-pricing-currency');
        if (targetCur === 'KES' || targetCur === 'USD') {
          applyPricingCurrency(targetCur, true);
        }
      });
    });

    // Client-side timezone hint fallback when neither cookie nor Cloudflare geo header was present
    if (document.body && document.body.getAttribute('data-needs-tz-hint') === 'true') {
      try {
        var tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
        if (tz && tz !== 'Africa/Nairobi') {
          applyPricingCurrency('USD', true);
        }
      } catch (_err) {
        // Ignore environments without Intl timezone metadata
      }
    }
  });
})();
