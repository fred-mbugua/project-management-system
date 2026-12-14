/**
 * ══════════════════════════════════════════════════════════════════════
 * Super Admin Platform Email & WhatsApp Settings Verification Controls
 * Strictly DOM-safe: zero innerHTML / outerHTML / insertAdjacentHTML / confirm.
 * ══════════════════════════════════════════════════════════════════════
 */

(function () {
  'use strict';

  function val(id) {
    var el = document.getElementById(id);
    return el ? el.value : '';
  }

  function checked(id) {
    var el = document.getElementById(id);
    return Boolean(el && el.checked);
  }

  function notify(message, type) {
    if (window.PlatformUI) {
      window.PlatformUI.toast(message, type || 'info');
    }
  }

  function copyField(inputId, label) {
    var el = document.getElementById(inputId);
    if (!el || !el.value) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard
        .writeText(el.value)
        .then(function () {
          notify((label || 'Value') + ' copied to clipboard.', 'success');
        })
        .catch(function () {
          notify('Could not copy automatically. Please reveal and select the text.', 'warning');
        });
    }
  }

  function toggleSecretVisibility(btn, inputId) {
    var input = document.getElementById(inputId);
    if (!input) return;
    var isHidden = input.type === 'password';
    input.type = isHidden ? 'text' : 'password';
    btn.setAttribute('aria-pressed', isHidden ? 'true' : 'false');
    btn.setAttribute('title', isHidden ? 'Hide value' : 'Show value');
    var icon = btn.querySelector('i');
    var label = btn.querySelector('span');
    if (icon) icon.className = isHidden ? 'uil uil-eye-slash' : 'uil uil-eye';
    if (label) label.textContent = isHidden ? 'Hide' : 'Show';
  }

  function showResult(boxId, ok, text) {
    var box = document.getElementById(boxId);
    if (!box) return;
    box.className = 'notice-banner ' + (ok ? 'notice-banner-success' : 'notice-banner-danger');
    var content = document.createElement('div');
    content.className = 'notice-banner-content';
    var p = document.createElement('p');
    p.className = 'text-sm m-0';
    p.textContent = text || (ok ? 'Verified.' : 'Verification failed.');
    content.appendChild(p);
    box.replaceChildren(content);
  }

  function initAdminNotifications() {
    document.querySelectorAll('[data-copy-target]').forEach(function (btn) {
      if (btn.dataset.copyBound === 'true') return;
      btn.dataset.copyBound = 'true';
      btn.addEventListener('click', function () {
        var targetId = btn.getAttribute('data-copy-target');
        var label = btn.getAttribute('data-copy-label') || 'Value';
        if (targetId) copyField(targetId, label);
      });
    });

    document.querySelectorAll('[data-toggle-secret]').forEach(function (btn) {
      if (btn.dataset.toggleBound === 'true') return;
      btn.dataset.toggleBound = 'true';
      btn.addEventListener('click', function () {
        var targetId = btn.getAttribute('data-toggle-secret');
        if (targetId) toggleSecretVisibility(btn, targetId);
      });
    });

    // Platform WhatsApp Webhook Rotation (two-step inline confirm)
    var btnShowRotate = document.getElementById('btnShowRotatePlatformWaWebhook');
    var confirmBox = document.getElementById('platformWaRotateConfirmBox');
    var btnCancelRotate = document.getElementById('btnCancelRotatePlatformWaWebhook');
    var btnConfirmRotate = document.getElementById('btnConfirmRotatePlatformWaWebhook');

    if (btnShowRotate && confirmBox) {
      btnShowRotate.addEventListener('click', function () {
        confirmBox.classList.remove('hidden');
      });
    }
    if (btnCancelRotate && confirmBox) {
      btnCancelRotate.addEventListener('click', function () {
        confirmBox.classList.add('hidden');
      });
    }
    if (btnConfirmRotate) {
      btnConfirmRotate.addEventListener('click', async function () {
        if (window.PlatformUI) window.PlatformUI.setButtonLoading(btnConfirmRotate, true, 'Regenerating...');
        else btnConfirmRotate.disabled = true;

        try {
          var res = await fetch('/admin/notifications/whatsapp-webhook/rotate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({}),
          });
          var data = await res.json();
          if (data && data.success) {
            var urlInput = document.getElementById('platformWhatsappCallbackUrl');
            var tokenInput = document.getElementById('platformWhatsappVerifyToken');
            var badge = document.getElementById('platformWaWebhookBadge');
            if (urlInput && data.callbackUrl) urlInput.value = data.callbackUrl;
            if (tokenInput && data.verifyToken) tokenInput.value = data.verifyToken;
            if (badge) {
              badge.className = 'badge badge-subtle';
              badge.textContent = 'Pending Meta verification';
            }
            if (confirmBox) confirmBox.classList.add('hidden');
            notify(data.message || 'Platform WhatsApp webhook credentials regenerated.', 'success');
          } else {
            notify((data && data.message) || 'Failed to regenerate webhook credentials.', 'error');
          }
        } catch (err) {
          notify('Network error: ' + ((err && err.message) || 'Request failed'), 'error');
        } finally {
          if (window.PlatformUI) window.PlatformUI.setButtonLoading(btnConfirmRotate, false);
          else btnConfirmRotate.disabled = false;
        }
      });
    }

    var btnEmail = document.getElementById('btnTestPlatformEmail');
    if (btnEmail) {
      btnEmail.addEventListener('click', async function () {
        if (window.PlatformUI) window.PlatformUI.setButtonLoading(btnEmail, true, 'Testing...');
        else btnEmail.disabled = true;

        try {
          var res = await fetch('/admin/notifications/test-email', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({
              platformSmtpHost: val('platformSmtpHost'),
              platformSmtpPort: val('platformSmtpPort'),
              platformSmtpSecure: checked('platformSmtpSecure'),
              platformSmtpUser: val('platformSmtpUser'),
              platformSmtpPass: val('platformSmtpPass'),
              platformSmtpFromName: val('platformSmtpFromName'),
              platformSmtpFromEmail: val('platformSmtpFromEmail'),
              testEmail: val('adminTestEmailRecipient'),
            }),
          });
          var data = await res.json();
          showResult('platformEmailTestResult', Boolean(data.success), data.message);
          notify(data.message || 'Test finished.', data.success ? 'success' : 'error');
        } catch (err) {
          showResult('platformEmailTestResult', false, 'Network error: ' + (err.message || 'Request failed'));
        } finally {
          if (window.PlatformUI) window.PlatformUI.setButtonLoading(btnEmail, false);
          else btnEmail.disabled = false;
        }
      });
    }

    var btnWa = document.getElementById('btnTestPlatformWhatsapp');
    if (btnWa) {
      btnWa.addEventListener('click', async function () {
        if (window.PlatformUI) window.PlatformUI.setButtonLoading(btnWa, true, 'Verifying...');
        else btnWa.disabled = true;

        try {
          var res = await fetch('/admin/notifications/test-whatsapp', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({
              platformWhatsappPhoneNumberId: val('platformWhatsappPhoneNumberId'),
              platformWhatsappAccessToken: val('platformWhatsappAccessToken'),
              platformWhatsappApiVersion: val('platformWhatsappApiVersion'),
              platformWhatsappTemplateName: val('platformWhatsappTemplateName'),
              platformWhatsappTemplateLang: val('platformWhatsappTemplateLang'),
              testPhone: val('adminTestWhatsappPhone'),
            }),
          });
          var data = await res.json();
          showResult('platformWhatsappTestResult', Boolean(data.success), data.message);
          notify(data.message || 'Verification finished.', data.success ? 'success' : 'error');
        } catch (err) {
          showResult('platformWhatsappTestResult', false, 'Network error: ' + (err.message || 'Request failed'));
        } finally {
          if (window.PlatformUI) window.PlatformUI.setButtonLoading(btnWa, false);
          else btnWa.disabled = false;
        }
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initAdminNotifications);
  } else {
    initAdminNotifications();
  }
})();
