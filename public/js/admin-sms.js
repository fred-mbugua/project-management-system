// ══════════════════════════════════════════════════════════════════════
// Super Admin: Platform SMS provider tests
// Sends the provider's current (unsaved) form values to /admin/sms/test.
// ══════════════════════════════════════════════════════════════════════
(function () {
  'use strict';

  var form = document.getElementById('adminSmsForm');
  if (!form) return;

  function show(key, ok, message) {
    var box = form.querySelector('[data-test-result="' + key + '"]');
    if (!box) return;
    box.className = 'notice-banner ' + (ok ? 'notice-banner-success' : 'notice-banner-danger');
    var p = document.createElement('p');
    p.className = 'text-xs m-0';
    p.textContent = message;
    box.replaceChildren(p);
  }

  form.querySelectorAll('[data-test-provider]').forEach(function (btn) {
    btn.addEventListener('click', async function () {
      var key = btn.getAttribute('data-test-provider');
      var payload = { provider: key };
      var prefix = 'p_' + key + '_';
      new FormData(form).forEach(function (value, name) {
        if (name.indexOf(prefix) === 0) payload[name] = value;
      });
      var phone = document.getElementById('test_' + key);
      payload.testPhone = phone ? phone.value : '';

      if (window.PlatformUI) window.PlatformUI.setButtonLoading(btn, true, 'Testing...');
      else btn.disabled = true;
      try {
        var res = await fetch('/admin/sms/test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(payload),
        });
        var data = await res.json();
        show(key, Boolean(data.success), data.message || (data.success ? 'Success.' : 'Test failed.'));
      } catch (err) {
        show(key, false, 'Network error: ' + (err && err.message ? err.message : 'request failed'));
      } finally {
        if (window.PlatformUI) window.PlatformUI.setButtonLoading(btn, false);
        else btn.disabled = false;
      }
    });
  });

  var price = document.getElementById('pricePerSms');
  form.addEventListener('submit', function (e) {
    if (price && parseFloat(price.value) < 1) {
      e.preventDefault();
      price.focus();
      if (window.PlatformUI) window.PlatformUI.toast('The price per SMS must be at least KES 1.00.', 'error');
    }
  });
})();
