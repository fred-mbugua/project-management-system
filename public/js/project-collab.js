// ══════════════════════════════════════════════════════════════════════
// Project collaboration UI
//  - copy-to-clipboard for invite links
//  - invite modal: preset role/email from the button that opened it
//  - shared workspace tabs (with #hash deep links from notifications)
//  - new project form: prefill the client contact email
// ══════════════════════════════════════════════════════════════════════
(function () {
  'use strict';

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text);
    }
    return new Promise(function (resolve, reject) {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.className = 'is-hidden';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy') ? resolve() : reject(new Error('copy failed'));
      } catch (e) {
        reject(e);
      } finally {
        document.body.removeChild(ta);
      }
    });
  }

  function initCopyButtons() {
    document.querySelectorAll('[data-copy-text]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var label = btn.querySelector('span');
        var original = label ? label.textContent : '';
        copyText(btn.getAttribute('data-copy-text') || '').then(
          function () {
            if (label) label.textContent = 'Copied!';
            setTimeout(function () { if (label) label.textContent = original; }, 1800);
          },
          function () {
            // Clipboard blocked: show the link as the button tooltip so it can still be read.
            btn.setAttribute('title', btn.getAttribute('data-copy-text') || '');
            if (label) label.textContent = 'Copy blocked';
            setTimeout(function () { if (label) label.textContent = original; }, 2400);
          }
        );
      });
    });
  }

  function initInviteModal() {
    var modal = document.getElementById('modalInvitePeople');
    if (!modal) return;
    var emailInput = modal.querySelector('#inviteEmails');
    var roleInputs = modal.querySelectorAll('[data-invite-role-input]');
    var memberOnly = modal.querySelectorAll('[data-invite-member-only]');

    function syncRole() {
      var checked = modal.querySelector('[data-invite-role-input]:checked');
      var isClient = checked && checked.value === 'CLIENT';
      memberOnly.forEach(function (el) { el.classList.toggle('is-hidden', Boolean(isClient)); });
    }

    roleInputs.forEach(function (input) { input.addEventListener('change', syncRole); });

    document.querySelectorAll('[data-open-modal="modalInvitePeople"]').forEach(function (trigger) {
      trigger.addEventListener('click', function () {
        var role = trigger.getAttribute('data-invite-role') || 'MEMBER';
        roleInputs.forEach(function (input) { input.checked = input.value === role; });
        var presetEmail = trigger.getAttribute('data-invite-email') || '';
        if (emailInput && presetEmail && !emailInput.value.trim()) emailInput.value = presetEmail;
        syncRole();
        if (emailInput) setTimeout(function () { emailInput.focus(); }, 50);
      });
    });
    syncRole();
  }

  function initWorkspaceTabs() {
    var root = document.querySelector('[data-ws-root]');
    if (!root) return;
    var tabs = Array.prototype.slice.call(root.querySelectorAll('[data-ws-tab]'));
    var panels = Array.prototype.slice.call(root.querySelectorAll('[data-ws-panel]'));
    var names = tabs.map(function (t) { return t.getAttribute('data-ws-tab'); });

    function activate(name, persist) {
      if (names.indexOf(name) === -1) name = names[0];
      tabs.forEach(function (t) {
        var on = t.getAttribute('data-ws-tab') === name;
        t.classList.toggle('is-active', on);
        t.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      panels.forEach(function (p) { p.classList.toggle('is-active', p.getAttribute('data-ws-panel') === name); });
      if (persist && window.history && window.history.replaceState) {
        window.history.replaceState(null, '', window.location.pathname + '#' + name);
      }
    }

    tabs.forEach(function (t) {
      t.addEventListener('click', function () { activate(t.getAttribute('data-ws-tab'), true); });
    });
    activate((window.location.hash || '').replace(/^#/, ''), false);
  }

  function initNewProjectClientInvite() {
    var clientSelect = document.getElementById('clientId');
    var emailInput = document.getElementById('clientInviteEmail');
    var toggle = document.getElementById('inviteClient');
    if (!clientSelect || !emailInput || !toggle) return;
    var lastAuto = '';

    function sync() {
      var opt = clientSelect.options[clientSelect.selectedIndex];
      var email = (opt && opt.getAttribute('data-email')) || '';
      if (!emailInput.value.trim() || emailInput.value === lastAuto) {
        emailInput.value = email;
        lastAuto = email;
      }
      if (!clientSelect.value) toggle.checked = false;
    }
    clientSelect.addEventListener('change', sync);
    emailInput.addEventListener('input', function () {
      if (emailInput.value.trim()) toggle.checked = true;
    });
    sync();
  }

  document.addEventListener('DOMContentLoaded', function () {
    initCopyButtons();
    initInviteModal();
    initWorkspaceTabs();
    initNewProjectClientInvite();
  });
})();
