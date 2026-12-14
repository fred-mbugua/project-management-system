(function () {
  'use strict';

  function notify(msg, type) {
    if (window.PlatformUI) {
      window.PlatformUI.toast(msg, type || 'info');
    }
  }

  function getVal(id, fallback) {
    var el = document.getElementById(id);
    return el ? el.value : (fallback || '');
  }

  function copyAdminField(id, label) {
    var el = document.getElementById(id);
    if (!el || !el.value) return;
    if (navigator.clipboard) {
      navigator.clipboard
        .writeText(el.value)
        .then(function () {
          notify((label || 'Value') + ' copied to clipboard.', 'success');
        })
        .catch(function () {});
    }
  }

  function syncPlatformC2bPanel() {
    var toggle = document.getElementById('mpesaC2bEnabled');
    var panel = document.getElementById('platC2bConfigPanel');
    if (!toggle || !panel) return;
    if (toggle.checked) {
      panel.classList.remove('hidden');
      panel.style.display = '';
    } else {
      panel.classList.add('hidden');
      panel.style.display = 'none';
    }
  }

  async function registerPlatformC2b() {
    var btn = document.getElementById('btnRegisterPlatC2b');
    var box = document.getElementById('platC2bResult');
    if (btn && window.PlatformUI) window.PlatformUI.setButtonLoading(btn, true, 'Registering...');
    else if (btn) btn.disabled = true;

    if (box) {
      box.classList.add('hidden');
      box.style.display = 'none';
      box.replaceChildren();
    }

    try {
      var payload = {
        mpesaEnvironment: getVal('mpesaEnvironment', 'production'),
        mpesaShortcode: getVal('mpesaShortcode'),
        mpesaConsumerKey: getVal('mpesaConsumerKey'),
        mpesaConsumerSecret: getVal('mpesaConsumerSecret'),
        mpesaC2bEnvironment: getVal('mpesaC2bEnvironment'),
        mpesaC2bShortcodeType: getVal('mpesaC2bShortcodeType'),
        mpesaC2bShortcode: getVal('mpesaC2bShortcode'),
        mpesaC2bConsumerKey: getVal('mpesaC2bConsumerKey'),
        mpesaC2bConsumerSecret: getVal('mpesaC2bConsumerSecret'),
        mpesaC2bResponseType: getVal('mpesaC2bResponseType', 'Completed'),
      };

      var res = await fetch('/admin/payment-settings/register-c2b', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
      });
      var data = await res.json();

      if (box) {
        box.className = 'notice-banner ' + (data.success ? 'notice-banner-success' : 'notice-banner-danger');
        box.style.display = 'flex';
        var content = document.createElement('div');
        content.className = 'notice-banner-content';
        var p = document.createElement('p');
        p.className = 'text-sm m-0';
        p.textContent = data.message || (data.success ? 'Platform C2B URLs registered.' : 'Registration failed.');
        content.appendChild(p);
        box.replaceChildren(content);
      }

      if (data.success) {
        var mark = document.getElementById('mpesaC2bMarkRegistered');
        if (mark) mark.checked = true;
        var badge = document.getElementById('platC2bRegBadge');
        if (badge) {
          badge.className = 'badge badge-success';
          badge.textContent = 'URLs Registered';
        }
        notify('Platform C2B URLs registered successfully.', 'success');
      }
    } catch (err) {
      if (box) {
        box.className = 'notice-banner notice-banner-danger';
        box.style.display = 'flex';
        var errContent = document.createElement('div');
        errContent.className = 'notice-banner-content';
        var errP = document.createElement('p');
        errP.className = 'text-sm m-0';
        errP.textContent = 'C2B Registration Error: ' + (err && err.message ? err.message : 'Network error');
        errContent.appendChild(errP);
        box.replaceChildren(errContent);
      }
    } finally {
      if (btn && window.PlatformUI) window.PlatformUI.setButtonLoading(btn, false);
      else if (btn) btn.disabled = false;
    }
  }

  function initAdminPaymentSettings() {
    var toggle = document.getElementById('mpesaC2bEnabled');
    if (toggle && toggle.dataset.bound !== 'true') {
      toggle.dataset.bound = 'true';
      syncPlatformC2bPanel();
      toggle.addEventListener('change', syncPlatformC2bPanel);
    }

    document.querySelectorAll('[data-copy-target]').forEach(function (btn) {
      if (btn.dataset.bound === 'true') return;
      btn.dataset.bound = 'true';
      btn.addEventListener('click', function () {
        var targetId = btn.getAttribute('data-copy-target');
        var label = btn.getAttribute('data-copy-label') || 'Value';
        if (targetId) copyAdminField(targetId, label);
      });
    });

    var regBtn = document.getElementById('btnRegisterPlatC2b');
    if (regBtn && regBtn.dataset.bound !== 'true') {
      regBtn.dataset.bound = 'true';
      regBtn.addEventListener('click', registerPlatformC2b);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initAdminPaymentSettings);
  } else {
    initAdminPaymentSettings();
  }
})();
