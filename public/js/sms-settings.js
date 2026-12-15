// ══════════════════════════════════════════════════════════════════════
// Workspace SMS settings: mode switch (own gateway / paid platform SMS),
// provider field sets, consent check and the test button.
// ══════════════════════════════════════════════════════════════════════
(function () {
  'use strict';

  var form = document.getElementById('smsSettingsForm');
  if (!form) return;

  var platformBox = document.getElementById('smsPlatformBox');
  var customBox = document.getElementById('smsCustomBox');
  var providerSelect = document.getElementById('smsProvider');
  var testHint = document.getElementById('smsTestPlatformHint');

  function currentMode() {
    var checked = form.querySelector('input[name="providerMode"]:checked');
    return checked ? checked.value : 'TENANT_CUSTOM';
  }

  function syncMode() {
    var mode = currentMode();
    if (platformBox) platformBox.classList.toggle('hidden', mode !== 'PLATFORM');
    if (customBox) customBox.classList.toggle('hidden', mode !== 'TENANT_CUSTOM');
    if (testHint) testHint.classList.toggle('hidden', mode !== 'PLATFORM');
    form.querySelectorAll('[data-sms-mode-card]').forEach(function (card) {
      card.classList.toggle('is-selected', card.getAttribute('data-sms-mode-card') === mode);
    });
  }

  // Only the selected provider's fields are enabled, so same-named inputs never collide on submit.
  function syncProvider() {
    var selected = providerSelect ? providerSelect.value : '';
    form.querySelectorAll('[data-provider-fields]').forEach(function (fs) {
      var on = fs.getAttribute('data-provider-fields') === selected;
      fs.classList.toggle('hidden', !on);
      fs.disabled = !on;
    });
  }

  form.querySelectorAll('input[name="providerMode"]').forEach(function (r) {
    r.addEventListener('change', syncMode);
  });
  if (providerSelect) providerSelect.addEventListener('change', syncProvider);
  syncMode();
  syncProvider();

  form.addEventListener('submit', function (e) {
    var consent = document.getElementById('smsPlatformConsent');
    if (currentMode() === 'PLATFORM' && consent && !consent.checked) {
      e.preventDefault();
      consent.focus();
      if (window.PlatformUI) window.PlatformUI.toast('Accept the platform SMS pricing to use platform SMS.', 'error');
      else alert('Accept the platform SMS pricing to use platform SMS.');
    }
  });

  var testBtn = document.getElementById('btnTestSms');
  var result = document.getElementById('smsTestResult');

  function showResult(ok, message) {
    if (!result) return;
    result.className = 'notice-banner ' + (ok ? 'notice-banner-success' : 'notice-banner-danger');
    var p = document.createElement('p');
    p.className = 'text-xs m-0';
    p.textContent = message;
    result.replaceChildren(p);
  }

  if (testBtn) {
    testBtn.addEventListener('click', async function () {
      var payload = {};
      new FormData(form).forEach(function (value, key) {
        payload[key] = value;
      });
      var phoneEl = document.getElementById('smsTestPhone');
      payload.testPhone = phoneEl ? phoneEl.value : '';
      payload.providerMode = currentMode();

      if (payload.providerMode === 'PLATFORM') {
        if (!payload.testPhone) {
          showResult(false, 'Enter a phone number to receive the test SMS.');
          return;
        }
        var priceText = (document.querySelector('[data-sms-mode-card="PLATFORM"] .font-semibold') || {}).textContent || '';
        if (!window.confirm('A platform test SMS is charged like any other SMS. ' + priceText.trim() + '. Send it?')) return;
        payload.consent = '1';
      }

      if (window.PlatformUI) window.PlatformUI.setButtonLoading(testBtn, true, 'Testing...');
      else testBtn.disabled = true;
      try {
        var res = await fetch('/settings/sms/test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(payload),
        });
        var data = await res.json();
        showResult(Boolean(data.success), data.message || (data.success ? 'Success.' : 'Test failed.'));
      } catch (err) {
        showResult(false, 'Network error: ' + (err && err.message ? err.message : 'request failed'));
      } finally {
        if (window.PlatformUI) window.PlatformUI.setButtonLoading(testBtn, false);
        else testBtn.disabled = false;
      }
    });
  }
})();
