(function () {
  'use strict';

  function appendTestResultLine(parent, iconClass, label, message, toneClass) {
    var row = document.createElement('div');
    row.className = 'text-sm mt-1 ' + (toneClass || 'text-secondary');
    var icon = document.createElement('i');
    icon.className = 'uil ' + iconClass;
    row.appendChild(icon);
    row.appendChild(document.createTextNode(' '));
    var strong = document.createElement('strong');
    strong.textContent = label + ': ';
    row.appendChild(strong);
    row.appendChild(document.createTextNode(message || ''));
    parent.appendChild(row);
  }

  function getVal(id, fallback) {
    var el = document.getElementById(id);
    return el ? el.value : (fallback || '');
  }

  async function runPaymentTest() {
    var btn = document.getElementById('btnTestPayment');
    var resultBox = document.getElementById('paymentTestResult');
    if (!btn || !resultBox) return;

    if (window.PlatformUI) {
      window.PlatformUI.setButtonLoading(btn, true, 'Testing...');
    } else {
      btn.disabled = true;
    }
    resultBox.classList.add('hidden');
    resultBox.style.display = 'none';
    resultBox.replaceChildren();

    try {
      var cardEnabledEl = document.getElementById('cardEnabled');
      var payload = {
        darajaConsumerKey: getVal('darajaConsumerKey'),
        darajaConsumerSecret: getVal('darajaConsumerSecret'),
        darajaPasskey: getVal('darajaPasskey'),
        darajaShortcode: getVal('darajaShortcode'),
        darajaEnvironment: getVal('darajaEnvironment', 'sandbox'),
        cardGatewayProvider: getVal('cardGatewayProvider', 'STRIPE'),
        cardPublicKey: getVal('cardPublicKey'),
        cardSecretKey: getVal('cardSecretKey'),
        cardEnabled: cardEnabledEl ? cardEnabledEl.checked : false,
      };

      var res = await fetch('/settings/test-payment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      var data = await res.json();

      resultBox.className = 'notice-banner mt-4 ' + (data.success ? 'notice-banner-success' : 'notice-banner-danger');
      resultBox.style.display = 'flex';

      var content = document.createElement('div');
      content.className = 'notice-banner-content';
      var title = document.createElement('strong');
      title.className = 'notice-banner-title';
      title.textContent = 'Gateway verification results';
      content.appendChild(title);

      if (data.mpesa && data.mpesa.tested) {
        appendTestResultLine(
          content,
          data.mpesa.success ? 'uil-check-circle' : 'uil-exclamation-triangle',
          'M-Pesa',
          data.mpesa.message,
          data.mpesa.success ? 'text-success' : 'text-danger'
        );
      } else {
        appendTestResultLine(
          content,
          'uil-info-circle',
          'M-Pesa',
          data.mpesa ? data.mpesa.message : 'Not configured',
          'text-muted'
        );
      }

      if (data.card && data.card.tested) {
        appendTestResultLine(
          content,
          data.card.success ? 'uil-check-circle' : 'uil-exclamation-triangle',
          'Card Gateway',
          data.card.message,
          data.card.success ? 'text-success' : 'text-danger'
        );
      }

      resultBox.replaceChildren(content);
    } catch (err) {
      resultBox.className = 'notice-banner notice-banner-danger mt-4';
      resultBox.style.display = 'flex';
      var errContent = document.createElement('div');
      errContent.className = 'notice-banner-content';
      appendTestResultLine(errContent, 'uil-times-circle', 'Connection check failed', err.message, 'text-danger');
      resultBox.replaceChildren(errContent);
    } finally {
      if (window.PlatformUI) {
        window.PlatformUI.setButtonLoading(btn, false);
      } else {
        btn.disabled = false;
      }
    }
  }

  function copySettingsField(inputId, label) {
    var el = document.getElementById(inputId);
    if (!el || !el.value) return;
    if (navigator.clipboard) {
      navigator.clipboard.writeText(el.value).then(function () {
        if (window.PlatformUI) window.PlatformUI.toast(label + ' copied to clipboard.', 'success');
      }).catch(function () {});
    }
  }

  // ── KRA eTIMS activation ──
  function showEtimsResult(success, message) {
    var box = document.getElementById('etimsResult');
    if (!box) return;
    box.className = 'notice-banner ' + (success ? 'notice-banner-success' : 'notice-banner-danger');
    var text = document.createElement('div');
    text.className = 'notice-banner-content';
    text.textContent = message;
    box.replaceChildren(text);
  }

  async function postEtims(url, payload) {
    var res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload || {}),
    });
    var data = {};
    try { data = await res.json(); } catch (e) { data = { success: false, message: 'Unexpected response from the server.' }; }
    return data;
  }

  async function activateEtims() {
    var btn = document.getElementById('btnEtimsActivate');
    if (window.PlatformUI && btn) window.PlatformUI.setButtonLoading(btn, true, 'Validating with KRA...');
    try {
      var data = await postEtims('/settings/etims/activate', {
        etimsEnvironment: getVal('etimsEnvironment', 'sandbox'),
        etimsBranchId: getVal('etimsBranchId', '00'),
        etimsDeviceSerial: getVal('etimsDeviceSerial'),
        etimsItemClassCode: getVal('etimsItemClassCode'),
      });
      showEtimsResult(Boolean(data.success), data.message || (data.success ? 'eTIMS activated.' : 'Activation failed.'));
      if (data.success) setTimeout(function () { window.location.reload(); }, 1200);
    } catch (err) {
      showEtimsResult(false, 'Network error: ' + ((err && err.message) || 'request failed'));
    } finally {
      if (window.PlatformUI && btn) window.PlatformUI.setButtonLoading(btn, false);
    }
  }

  async function disconnectEtims() {
    var ok = window.PlatformUI
      ? await window.PlatformUI.confirm('New invoices will stop being sent to KRA. Invoices already accepted keep their signature.', { title: 'Disconnect eTIMS?', confirmText: 'Disconnect', danger: true })
      : window.confirm('Disconnect eTIMS?');
    if (!ok) return;
    var btn = document.getElementById('btnEtimsDisconnect');
    if (window.PlatformUI && btn) window.PlatformUI.setButtonLoading(btn, true, 'Disconnecting...');
    try {
      var data = await postEtims('/settings/etims/disconnect');
      showEtimsResult(Boolean(data.success), data.message || 'Disconnected.');
      if (data.success) setTimeout(function () { window.location.reload(); }, 900);
    } catch (err) {
      showEtimsResult(false, 'Network error: ' + ((err && err.message) || 'request failed'));
    } finally {
      if (window.PlatformUI && btn) window.PlatformUI.setButtonLoading(btn, false);
    }
  }

  async function registerC2bWithSafaricom() {
    var btn = document.getElementById('btnRegisterC2bUrls');
    var resultBox = document.getElementById('c2bRegisterResult');
    if (window.PlatformUI && btn) {
      window.PlatformUI.setButtonLoading(btn, true, 'Registering...');
    } else if (btn) {
      btn.disabled = true;
    }

    if (resultBox) {
      resultBox.classList.add('hidden');
      resultBox.style.display = 'none';
      resultBox.replaceChildren();
    }

    try {
      var payload = {
        darajaShortcode: getVal('darajaShortcode'),
        darajaConsumerKey: getVal('darajaConsumerKey'),
        darajaConsumerSecret: getVal('darajaConsumerSecret'),
        darajaEnvironment: getVal('darajaEnvironment', 'sandbox'),
        darajaC2bShortcode: getVal('darajaC2bShortcode'),
        darajaC2bConsumerKey: getVal('darajaC2bConsumerKey'),
        darajaC2bConsumerSecret: getVal('darajaC2bConsumerSecret'),
        darajaC2bResponseType: getVal('darajaC2bResponseType', 'Completed'),
      };

      var res = await fetch('/settings/register-c2b', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
      });
      var data = await res.json();

      if (resultBox) {
        resultBox.className = 'notice-banner ' + (data.success ? 'notice-banner-success' : 'notice-banner-danger');
        resultBox.style.display = 'flex';
        var content = document.createElement('div');
        content.className = 'notice-banner-content';
        appendTestResultLine(
          content,
          data.success ? 'uil-check-circle' : 'uil-exclamation-triangle',
          'M-Pesa C2B',
          data.message || (data.success ? 'C2B URLs registered.' : 'Registration failed.'),
          data.success ? 'text-success' : 'text-danger'
        );
        resultBox.replaceChildren(content);
      }

      if (data.success) {
        var markReg = document.getElementById('darajaC2bMarkRegistered');
        if (markReg) markReg.checked = true;
        var badge = document.getElementById('c2bRegBadge');
        if (badge) {
          badge.className = 'badge badge-success';
          badge.textContent = 'URLs Registered';
        }
        if (window.PlatformUI) window.PlatformUI.toast('M-Pesa C2B URLs registered successfully.', 'success');
      }
    } catch (err) {
      if (resultBox) {
        resultBox.className = 'notice-banner notice-banner-danger';
        resultBox.style.display = 'flex';
        var errContent = document.createElement('div');
        errContent.className = 'notice-banner-content';
        appendTestResultLine(errContent, 'uil-times-circle', 'C2B Registration Error', err.message, 'text-danger');
        resultBox.replaceChildren(errContent);
      }
    } finally {
      if (window.PlatformUI && btn) {
        window.PlatformUI.setButtonLoading(btn, false);
      } else if (btn) {
        btn.disabled = false;
      }
    }
  }

  function syncTenantC2bPanel() {
    var c2bToggle = document.getElementById('darajaC2bEnabled');
    var c2bPanel = document.getElementById('c2bConfigPanel');
    if (!c2bToggle || !c2bPanel) return;
    if (c2bToggle.checked) {
      c2bPanel.classList.remove('hidden');
      c2bPanel.style.display = '';
    } else {
      c2bPanel.classList.add('hidden');
      c2bPanel.style.display = 'none';
    }
  }

  function initSettingsPage() {
    var c2bToggle = document.getElementById('darajaC2bEnabled');
    if (c2bToggle && c2bToggle.dataset.bound !== 'true') {
      c2bToggle.dataset.bound = 'true';
      syncTenantC2bPanel();
      c2bToggle.addEventListener('change', syncTenantC2bPanel);
    }

    // ── Receipt Theme Matching Toggle ──
    var matchThemeToggle = document.getElementById('rec_matchInvoiceTheme');
    var recTemplateGroup = document.getElementById('recTemplateOverrideGroup');
    function syncReceiptThemeToggle() {
      if (!matchThemeToggle || !recTemplateGroup) return;
      recTemplateGroup.classList.toggle('hidden', matchThemeToggle.checked);
    }
    if (matchThemeToggle && matchThemeToggle.dataset.bound !== 'true') {
      matchThemeToggle.dataset.bound = 'true';
      syncReceiptThemeToggle();
      matchThemeToggle.addEventListener('change', syncReceiptThemeToggle);
    }

    document.querySelectorAll('[data-copy-field]').forEach(function (btn) {
      if (btn.dataset.bound === 'true') return;
      btn.dataset.bound = 'true';
      btn.addEventListener('click', function () {
        copySettingsField(
          btn.getAttribute('data-copy-field') || '',
          btn.getAttribute('data-copy-label') || 'Field'
        );
      });
    });

    document.querySelectorAll('[data-toggle-secret]').forEach(function (btn) {
      if (btn.dataset.toggleBound === 'true') return;
      btn.dataset.toggleBound = 'true';
      btn.addEventListener('click', function () {
        var targetId = btn.getAttribute('data-toggle-secret');
        var input = targetId ? document.getElementById(targetId) : null;
        if (!input) return;
        var isHidden = input.type === 'password';
        input.type = isHidden ? 'text' : 'password';
        btn.setAttribute('aria-pressed', isHidden ? 'true' : 'false');
        btn.setAttribute('title', isHidden ? 'Hide value' : 'Show value');
        var icon = btn.querySelector('i');
        var label = btn.querySelector('span');
        if (icon) icon.className = isHidden ? 'uil uil-eye-slash' : 'uil uil-eye';
        if (label) label.textContent = isHidden ? 'Hide' : 'Show';
      });
    });

    var btnShowRotateWa = document.getElementById('btnShowRotateTenantWaWebhook');
    var waRotateConfirmBox = document.getElementById('tenantWaRotateConfirmBox');
    var btnCancelRotateWa = document.getElementById('btnCancelRotateTenantWaWebhook');
    var btnConfirmRotateWa = document.getElementById('btnConfirmRotateTenantWaWebhook');

    if (btnShowRotateWa && waRotateConfirmBox && btnShowRotateWa.dataset.bound !== 'true') {
      btnShowRotateWa.dataset.bound = 'true';
      btnShowRotateWa.addEventListener('click', function () {
        waRotateConfirmBox.classList.remove('hidden');
      });
    }
    if (btnCancelRotateWa && waRotateConfirmBox && btnCancelRotateWa.dataset.bound !== 'true') {
      btnCancelRotateWa.dataset.bound = 'true';
      btnCancelRotateWa.addEventListener('click', function () {
        waRotateConfirmBox.classList.add('hidden');
      });
    }
    if (btnConfirmRotateWa && btnConfirmRotateWa.dataset.bound !== 'true') {
      btnConfirmRotateWa.dataset.bound = 'true';
      btnConfirmRotateWa.addEventListener('click', async function () {
        if (window.PlatformUI) window.PlatformUI.setButtonLoading(btnConfirmRotateWa, true, 'Regenerating...');
        else btnConfirmRotateWa.disabled = true;

        try {
          var res = await fetch('/settings/whatsapp-webhook/rotate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({}),
          });
          var data = await res.json();
          if (data && data.success) {
            var urlInput = document.getElementById('tenantWhatsappCallbackUrl');
            var tokenInput = document.getElementById('tenantWhatsappVerifyToken');
            var badge = document.getElementById('tenantWaWebhookBadge');
            if (urlInput && data.callbackUrl) urlInput.value = data.callbackUrl;
            if (tokenInput && data.verifyToken) tokenInput.value = data.verifyToken;
            if (badge) {
              badge.className = 'badge badge-subtle';
              badge.textContent = 'Pending Meta verification';
            }
            if (waRotateConfirmBox) waRotateConfirmBox.classList.add('hidden');
            if (window.PlatformUI) window.PlatformUI.toast(data.message || 'WhatsApp webhook credentials regenerated.', 'success');
          } else {
            if (window.PlatformUI) window.PlatformUI.toast((data && data.message) || 'Failed to regenerate credentials.', 'error');
          }
        } catch (err) {
          if (window.PlatformUI) window.PlatformUI.toast('Network error: ' + ((err && err.message) || 'Request failed'), 'error');
        } finally {
          if (window.PlatformUI) window.PlatformUI.setButtonLoading(btnConfirmRotateWa, false);
          else btnConfirmRotateWa.disabled = false;
        }
      });
    }

    var etimsActivateBtn = document.getElementById('btnEtimsActivate');
    if (etimsActivateBtn && etimsActivateBtn.dataset.bound !== 'true') {
      etimsActivateBtn.dataset.bound = 'true';
      etimsActivateBtn.addEventListener('click', activateEtims);
    }
    var etimsDisconnectBtn = document.getElementById('btnEtimsDisconnect');
    if (etimsDisconnectBtn && etimsDisconnectBtn.dataset.bound !== 'true') {
      etimsDisconnectBtn.dataset.bound = 'true';
      etimsDisconnectBtn.addEventListener('click', disconnectEtims);
    }

    var regBtn = document.getElementById('btnRegisterC2bUrls');
    if (regBtn && regBtn.dataset.bound !== 'true') {
      regBtn.dataset.bound = 'true';
      regBtn.addEventListener('click', registerC2bWithSafaricom);
    }

    var testBtn = document.getElementById('btnTestPayment');
    if (testBtn && testBtn.dataset.bound !== 'true') {
      testBtn.dataset.bound = 'true';
      testBtn.addEventListener('click', runPaymentTest);
    }

    // ── Outbound Email Mode Toggle (Platform vs Custom SMTP) ──
    function syncEmailModeUI() {
      var selected = document.querySelector('input[name="emailProviderMode"]:checked');
      var isCustom = Boolean(selected && selected.value === 'TENANT_CUSTOM');
      var panel = document.getElementById('customSmtpPanel');
      if (panel) panel.classList.toggle('hidden', !isCustom);
      document.querySelectorAll('[data-email-mode-card]').forEach(function (card) {
        var val = card.getAttribute('data-email-mode-card');
        card.classList.toggle('is-selected', (isCustom && val === 'TENANT_CUSTOM') || (!isCustom && val === 'PLATFORM'));
      });
    }
    document.querySelectorAll('input[name="emailProviderMode"]').forEach(function (radio) {
      if (radio.dataset.bound === 'true') return;
      radio.dataset.bound = 'true';
      radio.addEventListener('change', syncEmailModeUI);
    });

    // ── WhatsApp Mode Toggle (Platform vs Custom API) ──
    function syncWhatsappModeUI() {
      var selected = document.querySelector('input[name="whatsappProviderMode"]:checked');
      var isCustom = Boolean(selected && selected.value === 'TENANT_CUSTOM');
      var customPanel = document.getElementById('customWhatsappPanel');
      var previewBox = document.getElementById('platformWhatsappPreviewBox');
      if (customPanel) customPanel.classList.toggle('hidden', !isCustom);
      if (previewBox) previewBox.classList.toggle('hidden', isCustom);
      document.querySelectorAll('[data-wa-mode-card]').forEach(function (card) {
        var val = card.getAttribute('data-wa-mode-card');
        card.classList.toggle('is-selected', (isCustom && val === 'TENANT_CUSTOM') || (!isCustom && val === 'PLATFORM'));
      });
    }
    document.querySelectorAll('input[name="whatsappProviderMode"]').forEach(function (radio) {
      if (radio.dataset.bound === 'true') return;
      radio.dataset.bound = 'true';
      radio.addEventListener('change', syncWhatsappModeUI);
    });

    function renderNotificationTestResult(boxId, ok, label, message) {
      var box = document.getElementById(boxId);
      if (!box) return;
      box.className = 'notice-banner ' + (ok ? 'notice-banner-success' : 'notice-banner-danger');
      var content = document.createElement('div');
      content.className = 'notice-banner-content';
      appendTestResultLine(
        content,
        ok ? 'uil-check-circle' : 'uil-exclamation-triangle',
        label,
        message || (ok ? 'Connection verified.' : 'Verification failed.'),
        ok ? 'text-success' : 'text-danger'
      );
      box.replaceChildren(content);
    }

    var btnTestEmail = document.getElementById('btnTestTenantEmail');
    if (btnTestEmail && btnTestEmail.dataset.bound !== 'true') {
      btnTestEmail.dataset.bound = 'true';
      btnTestEmail.addEventListener('click', async function () {
        if (window.PlatformUI) window.PlatformUI.setButtonLoading(btnTestEmail, true, 'Testing...');
        else btnTestEmail.disabled = true;

        try {
          var secureEl = document.getElementById('customSmtpSecure');
          var res = await fetch('/settings/test-email', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({
              customSmtpHost: getVal('customSmtpHost'),
              customSmtpPort: getVal('customSmtpPort', '587'),
              customSmtpSecure: Boolean(secureEl && secureEl.checked),
              customSmtpUser: getVal('customSmtpUser'),
              customSmtpPass: getVal('customSmtpPass'),
              customSmtpFromName: getVal('customSmtpFromName'),
              customSmtpFromEmail: getVal('customSmtpFromEmail'),
              customSmtpReplyTo: getVal('customSmtpReplyTo'),
              testEmail: getVal('tenantTestEmailRecipient'),
            }),
          });
          var data = await res.json();
          renderNotificationTestResult('tenantEmailTestResult', Boolean(data.success), 'SMTP Email', data.message);
          if (window.PlatformUI) window.PlatformUI.toast(data.message || 'SMTP test completed.', data.success ? 'success' : 'error');
        } catch (err) {
          renderNotificationTestResult('tenantEmailTestResult', false, 'SMTP Email', err.message || 'Network error');
        } finally {
          if (window.PlatformUI) window.PlatformUI.setButtonLoading(btnTestEmail, false);
          else btnTestEmail.disabled = false;
        }
      });
    }

    var btnTestWa = document.getElementById('btnTestTenantWhatsapp');
    if (btnTestWa && btnTestWa.dataset.bound !== 'true') {
      btnTestWa.dataset.bound = 'true';
      btnTestWa.addEventListener('click', async function () {
        if (window.PlatformUI) window.PlatformUI.setButtonLoading(btnTestWa, true, 'Verifying...');
        else btnTestWa.disabled = true;

        try {
          var selectedMode = document.querySelector('input[name="whatsappProviderMode"]:checked');
          var res = await fetch('/settings/test-whatsapp', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({
              whatsappProviderMode: selectedMode ? selectedMode.value : 'PLATFORM',
              whatsappPhoneNumberId: getVal('whatsappPhoneNumberId'),
              whatsappAccessToken: getVal('whatsappAccessToken'),
              whatsappApiVersion: getVal('whatsappApiVersion', 'v21.0'),
              whatsappTemplateName: getVal('whatsappTemplateName'),
              whatsappTemplateLang: getVal('whatsappTemplateLang', 'en'),
              testPhone: getVal('tenantTestWhatsappPhone'),
            }),
          });
          var data = await res.json();
          renderNotificationTestResult('tenantWhatsappTestResult', Boolean(data.success), 'WhatsApp API', data.message);
          if (window.PlatformUI) window.PlatformUI.toast(data.message || 'WhatsApp verification completed.', data.success ? 'success' : 'error');
        } catch (err) {
          renderNotificationTestResult('tenantWhatsappTestResult', false, 'WhatsApp API', err.message || 'Network error');
        } finally {
          if (window.PlatformUI) window.PlatformUI.setButtonLoading(btnTestWa, false);
          else btnTestWa.disabled = false;
        }
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initSettingsPage);
  } else {
    initSettingsPage();
  }
})();
