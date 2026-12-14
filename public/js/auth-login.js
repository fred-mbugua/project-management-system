/**
 * Login Page Pricing Currency Switcher
 * Syncs KES (Kenya) / USD (Global) display pricing & regional copy via cookie.
 * Uses textContent/classList exclusively (zero innerHTML / XSS-safe).
 */
(function () {
  'use strict';

  function initLoginPricingCurrency() {
    var root = document.getElementById('loginPageRoot');
    if (!root) return;

    function applyPricingCurrency(currency, shouldPersist) {
      var activeCurrency = currency === 'USD' ? 'USD' : 'KES';
      root.setAttribute('data-pricing-currency', activeCurrency);

      if (shouldPersist) {
        var secureAttr = window.location.protocol === 'https:' ? '; Secure' : '';
        document.cookie =
          'pmerp_pricing_currency=' + activeCurrency + '; Path=/; Max-Age=2592000; SameSite=Lax' + secureAttr;
      }

      document.querySelectorAll('[data-price-kes][data-price-usd]').forEach(function (el) {
        var nextText = activeCurrency === 'USD' ? el.getAttribute('data-price-usd') : el.getAttribute('data-price-kes');
        if (nextText !== null) el.textContent = nextText;
      });

      document.querySelectorAll('[data-copy-kes][data-copy-usd]').forEach(function (el) {
        var nextCopy = activeCurrency === 'USD' ? el.getAttribute('data-copy-usd') : el.getAttribute('data-copy-kes');
        if (nextCopy !== null) el.textContent = nextCopy;
      });

      document.querySelectorAll('[data-set-pricing-currency]').forEach(function (btn) {
        var isSel = btn.getAttribute('data-set-pricing-currency') === activeCurrency;
        btn.classList.toggle('is-active', isSel);
        btn.setAttribute('aria-pressed', isSel ? 'true' : 'false');
      });
    }

    document.querySelectorAll('[data-set-pricing-currency]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var target = btn.getAttribute('data-set-pricing-currency');
        if (target === 'KES' || target === 'USD') {
          applyPricingCurrency(target, true);
        }
      });
    });

    if (root.getAttribute('data-needs-tz-hint') === 'true') {
      try {
        var tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
        if (tz && tz !== 'Africa/Nairobi') {
          applyPricingCurrency('USD', true);
        }
      } catch (_err) {}
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initLoginPricingCurrency);
  } else {
    initLoginPricingCurrency();
  }
})();
