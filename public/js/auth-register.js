/**
 * Registration Page Interactive Controls
 * - Accessible plan radiogroup selection & live summary bar sync
 * - Non-intrusive password strength guidance & match verification
 * Uses textContent/classList exclusively (zero innerHTML / XSS-safe).
 */
(function () {
  'use strict';

  function initRegistrationPage() {
    var form = document.getElementById('registerForm');
    if (!form) return;

    var regWrapper = document.querySelector('.reg-wrapper');
    var activeCurrency =
      regWrapper && regWrapper.getAttribute('data-pricing-currency') === 'USD' ? 'USD' : 'KES';
    var planCards = Array.prototype.slice.call(document.querySelectorAll('.reg-plan-card'));
    var planInput = document.getElementById('selectedPlanId');
    var summaryName = document.getElementById('summaryPlanName');
    var summaryPrice = document.getElementById('summaryPlanPrice');
    var summaryBadge = document.getElementById('summaryPlanBadge');
    var submitText = document.getElementById('registerBtnText');

    function syncSelectedPlanSummary(card) {
      if (!card) return;
      var planName = card.dataset.planName || '';
      var planPrice =
        activeCurrency === 'USD'
          ? (card.dataset.planPriceUsd || card.dataset.planPrice || '')
          : (card.dataset.planPriceKes || card.dataset.planPrice || '');
      var planMode = card.dataset.planMode || 'subscription';
      var payDocLabel =
        activeCurrency === 'USD'
          ? (card.dataset.paydocLabelUsd || '$0.10')
          : (card.dataset.paydocLabelKes || ('KES ' + (card.dataset.paydocPrice || '10')));

      if (summaryName && planName) {
        summaryName.textContent = planName;
      }
      if (summaryPrice && planPrice) {
        summaryPrice.textContent = planPrice;
      }
      if (summaryBadge) {
        if (planMode === 'pay_per_doc') {
          summaryBadge.textContent = 'Pay per PDF · ' + payDocLabel + '/doc';
        } else {
          summaryBadge.textContent =
            activeCurrency === 'USD'
              ? '30-day free trial · $0 due today'
              : '30-day free trial · KES 0 due today';
        }
      }
      if (submitText) {
        submitText.textContent =
          planMode === 'pay_per_doc' ? 'Create Pay-Per-Doc Workspace' : 'Start 30-Day Free Trial';
      }
    }

    function applyPricingCurrency(currency, shouldPersist) {
      activeCurrency = currency === 'USD' ? 'USD' : 'KES';
      if (regWrapper) {
        regWrapper.setAttribute('data-pricing-currency', activeCurrency);
      }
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

      var currentSelected = document.querySelector('.reg-plan-card.selected') || planCards[0];
      if (currentSelected) {
        syncSelectedPlanSummary(currentSelected);
      }
    }

    document.querySelectorAll('[data-set-pricing-currency]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var target = btn.getAttribute('data-set-pricing-currency');
        if (target === 'KES' || target === 'USD') {
          applyPricingCurrency(target, true);
        }
      });
    });

    if (regWrapper && regWrapper.getAttribute('data-needs-tz-hint') === 'true') {
      try {
        var tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
        if (tz && tz !== 'Africa/Nairobi') {
          applyPricingCurrency('USD', true);
        }
      } catch (_err) {}
    }

    function selectPlanCard(card, shouldFocus) {
      if (!card) return;
      planCards.forEach(function (c) {
        c.classList.remove('selected');
        c.setAttribute('aria-checked', 'false');
        c.setAttribute('tabindex', '-1');
      });

      card.classList.add('selected');
      card.setAttribute('aria-checked', 'true');
      card.setAttribute('tabindex', '0');
      if (shouldFocus) {
        card.focus();
      }

      if (planInput && card.dataset.planId) {
        planInput.value = card.dataset.planId;
      }

      syncSelectedPlanSummary(card);
    }

    planCards.forEach(function (card, index) {
      card.addEventListener('click', function () {
        selectPlanCard(card, false);
      });

      card.addEventListener('keydown', function (e) {
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault();
          selectPlanCard(card, false);
          return;
        }
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
          e.preventDefault();
          selectPlanCard(planCards[(index + 1) % planCards.length], true);
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
          e.preventDefault();
          selectPlanCard(planCards[(index - 1 + planCards.length) % planCards.length], true);
        }
      });
    });

    // Password strength & confirmation feedback (allows all characters; guides length & variety)
    var pwdInput = document.getElementById('regPassword');
    var confirmInput = document.getElementById('confirmPassword');
    var barsContainer = document.getElementById('passwordStrengthBars');
    var strengthText = document.getElementById('passwordStrengthText');
    var matchStatus = document.getElementById('passwordMatchStatus');

    function evaluateStrength(value) {
      if (!value) return { score: 0, label: 'Min. 8 characters (12+ recommended)', level: '' };
      var score = 1;
      if (value.length >= 8) score = 2;
      var variety = 0;
      if (/[a-z]/.test(value)) variety += 1;
      if (/[A-Z]/.test(value)) variety += 1;
      if (/[0-9]/.test(value)) variety += 1;
      if (/[^A-Za-z0-9]/.test(value)) variety += 1;

      if (value.length >= 10 && variety >= 2) score = 3;
      if (value.length >= 12 && variety >= 3) score = 4;
      if (value.length >= 16) score = 4;
      if (value.length < 8) score = 1;

      var map = {
        1: { label: 'Too short — at least 8 characters', level: 'weak' },
        2: { label: 'Fair — 12+ characters recommended', level: 'fair' },
        3: { label: 'Good password strength', level: 'good' },
        4: { label: 'Strong password', level: 'strong' },
      };
      return { score: score, label: map[score].label, level: map[score].level };
    }

    function updatePasswordUI() {
      if (!pwdInput) return;
      var val = pwdInput.value;
      var res = evaluateStrength(val);

      if (barsContainer) {
        barsContainer.setAttribute('data-level', res.level);
        var segs = barsContainer.querySelectorAll('.reg-strength-seg');
        segs.forEach(function (seg, idx) {
          if (idx < res.score) {
            seg.classList.add('is-filled');
          } else {
            seg.classList.remove('is-filled');
          }
        });
      }

      if (strengthText) {
        strengthText.textContent = res.label;
        strengthText.setAttribute('data-level', res.level);
      }

      updateMatchUI();
    }

    function updateMatchUI() {
      if (!pwdInput || !confirmInput || !matchStatus) return;
      var pwd = pwdInput.value;
      var conf = confirmInput.value;

      if (!conf) {
        matchStatus.textContent = '';
        matchStatus.classList.remove('is-match', 'is-mismatch');
        confirmInput.setCustomValidity('');
        return;
      }

      if (pwd === conf) {
        matchStatus.textContent = 'Passwords match';
        matchStatus.classList.add('is-match');
        matchStatus.classList.remove('is-mismatch');
        confirmInput.setCustomValidity('');
      } else {
        matchStatus.textContent = 'Passwords do not match';
        matchStatus.classList.add('is-mismatch');
        matchStatus.classList.remove('is-match');
        confirmInput.setCustomValidity('Passwords do not match');
      }
    }

    if (pwdInput) {
      pwdInput.addEventListener('input', updatePasswordUI);
    }
    if (confirmInput) {
      confirmInput.addEventListener('input', updateMatchUI);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initRegistrationPage);
  } else {
    initRegistrationPage();
  }
})();
