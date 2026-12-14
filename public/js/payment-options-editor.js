/**
 * Payment options editor (Settings → Payment options)
 * Each option: title + rich-text body + "show on invoices" toggle.
 * Serialised into #paymentOptionsJson on submit; the server re-sanitises.
 */
(function () {
  'use strict';

  var MAX_OPTIONS = 20;

  var TEMPLATES = {
    bank: {
      title: 'Bank transfer',
      html:
        '<p>Bank: <strong>Bank name</strong></p>' +
        '<p>Account name: <strong>Your business name</strong></p>' +
        '<p>Account number: <strong>0000000000</strong></p>' +
        '<p>Branch: Branch name</p>' +
        '<p>SWIFT code: XXXXXXXX</p>',
    },
    bankPaybill: {
      title: 'Bank via M-Pesa paybill',
      html: '<p>Paybill: <strong>000000</strong></p><p>Account number: <strong>Your bank account number</strong></p>',
    },
    till: {
      title: 'M-Pesa till',
      html: '<p>Till number: <strong>000000</strong></p>',
    },
    blank: { title: '', html: '' },
  };

  var TOOLBAR = [
    { cmd: 'bold', icon: 'uil-bold', label: 'Bold' },
    { cmd: 'italic', icon: 'uil-italic', label: 'Italic' },
    { cmd: 'underline', icon: 'uil-underline', label: 'Underline' },
    { cmd: 'insertUnorderedList', icon: 'uil-list-ul', label: 'Bulleted list' },
    { cmd: 'insertOrderedList', icon: 'uil-list-ol', label: 'Numbered list' },
    { cmd: 'removeFormat', icon: 'uil-text-strike-through', label: 'Clear formatting' },
  ];

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function legacyToHtml(text) {
    return String(text || '')
      .split(/\r?\n/)
      .map(function (l) { return l.trim(); })
      .filter(Boolean)
      .map(function (l) { return '<p>' + escapeHtml(l) + '</p>'; })
      .join('');
  }

  function uid() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
    return 'opt-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  function init() {
    var root = document.getElementById('paymentOptionsEditor');
    var hidden = document.getElementById('paymentOptionsJson');
    var dataEl = document.getElementById('paymentOptionsData');
    if (!root || !hidden) return;

    var list = root.querySelector('[data-pay-options-list]');
    var empty = root.querySelector('[data-pay-options-empty]');
    var addButtons = document.querySelectorAll('[data-pay-add]');
    var form = hidden.closest('form');

    var initial = null;
    try { initial = JSON.parse(dataEl ? dataEl.textContent : 'null'); } catch (e) { initial = null; }
    if (!Array.isArray(initial)) {
      var legacy = root.getAttribute('data-legacy-bank-details') || '';
      initial = legacy.trim() ? [{ id: uid(), title: 'Bank transfer', html: legacyToHtml(legacy), enabled: true }] : [];
    }

    try { document.execCommand('defaultParagraphSeparator', false, 'p'); } catch (e) { /* unsupported */ }

    function refresh() {
      var items = list.querySelectorAll('.pay-option');
      empty.hidden = items.length > 0;
      var full = items.length >= MAX_OPTIONS;
      addButtons.forEach(function (b) { b.disabled = full; });
      items.forEach(function (item, idx) {
        item.querySelector('[data-pay-move="up"]').disabled = idx === 0;
        item.querySelector('[data-pay-move="down"]').disabled = idx === items.length - 1;
      });
    }

    function buildToolbar(editor) {
      var bar = document.createElement('div');
      bar.className = 'pay-option-toolbar';
      bar.setAttribute('role', 'toolbar');
      bar.setAttribute('aria-label', 'Formatting');
      TOOLBAR.forEach(function (t) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'pay-option-tool';
        btn.title = t.label;
        btn.setAttribute('aria-label', t.label);
        btn.innerHTML = '<i class="uil ' + t.icon + '"></i>';
        // mousedown keeps the editor's selection
        btn.addEventListener('mousedown', function (e) { e.preventDefault(); });
        btn.addEventListener('click', function () {
          editor.focus();
          document.execCommand(t.cmd, false, null);
        });
        bar.appendChild(btn);
      });
      return bar;
    }

    function addOption(opt, focus) {
      var item = document.createElement('div');
      item.className = 'pay-option';
      item.dataset.id = opt.id || uid();
      var titleId = 'pay-title-' + item.dataset.id;
      var showId = 'pay-show-' + item.dataset.id;

      item.innerHTML =
        '<div class="pay-option-head">' +
          '<input type="text" class="form-input pay-option-title" id="' + titleId + '" maxlength="80" placeholder="Title, e.g. Equity Bank" aria-label="Option title">' +
          '<label class="pay-option-switch" for="' + showId + '">' +
            '<input type="checkbox" class="form-check-input" id="' + showId + '">' +
            '<span>Show on invoices</span>' +
          '</label>' +
          '<div class="pay-option-actions">' +
            '<button type="button" class="btn btn-ghost btn-icon btn-sm" data-pay-move="up" aria-label="Move up" title="Move up"><i class="uil uil-arrow-up"></i></button>' +
            '<button type="button" class="btn btn-ghost btn-icon btn-sm" data-pay-move="down" aria-label="Move down" title="Move down"><i class="uil uil-arrow-down"></i></button>' +
            '<button type="button" class="btn btn-ghost btn-icon btn-sm" data-pay-remove aria-label="Remove option" title="Remove"><i class="uil uil-trash-alt"></i></button>' +
          '</div>' +
        '</div>';

      var editor = document.createElement('div');
      editor.className = 'pay-option-editor form-input';
      editor.contentEditable = 'true';
      editor.setAttribute('role', 'textbox');
      editor.setAttribute('aria-multiline', 'true');
      editor.setAttribute('aria-label', 'Payment details');
      editor.setAttribute('data-placeholder', 'Bank name, account name, account number, branch…');
      editor.innerHTML = opt.html || '';

      // Paste as plain text so formatting from other apps doesn't leak in
      editor.addEventListener('paste', function (e) {
        var text = (e.clipboardData || window.clipboardData).getData('text/plain');
        if (typeof text !== 'string') return;
        e.preventDefault();
        document.execCommand('insertText', false, text);
      });

      var body = document.createElement('div');
      body.className = 'pay-option-body';
      body.appendChild(buildToolbar(editor));
      body.appendChild(editor);
      item.appendChild(body);

      item.querySelector('.pay-option-title').value = opt.title || '';
      var toggle = item.querySelector('#' + CSS.escape(showId));
      toggle.checked = opt.enabled !== false;
      item.classList.toggle('is-off', !toggle.checked);
      toggle.addEventListener('change', function () { item.classList.toggle('is-off', !toggle.checked); });

      item.querySelector('[data-pay-remove]').addEventListener('click', function () {
        var title = item.querySelector('.pay-option-title').value.trim();
        var go = function () { item.remove(); refresh(); };
        if (window.PlatformUI && typeof window.PlatformUI.confirm === 'function') {
          window.PlatformUI.confirm(
            'Remove ' + (title ? '"' + title + '"' : 'this payment option') + '? It will disappear from invoices after you save.',
            { title: 'Remove payment option', confirmText: 'Remove', danger: true }
          ).then(function (ok) { if (ok) go(); });
        } else if (window.confirm('Remove this payment option?')) {
          go();
        }
      });
      item.querySelectorAll('[data-pay-move]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          if (btn.dataset.payMove === 'up' && item.previousElementSibling) {
            list.insertBefore(item, item.previousElementSibling);
          } else if (btn.dataset.payMove === 'down' && item.nextElementSibling) {
            list.insertBefore(item.nextElementSibling, item);
          }
          refresh();
          btn.focus();
        });
      });

      list.appendChild(item);
      refresh();
      if (focus) item.querySelector('.pay-option-title').focus();
    }

    initial.forEach(function (opt) { addOption(opt, false); });
    refresh();

    addButtons.forEach(function (btn) {
      btn.addEventListener('click', function () {
        var tpl = TEMPLATES[btn.dataset.payAdd] || TEMPLATES.blank;
        addOption({ id: uid(), title: tpl.title, html: tpl.html, enabled: true }, true);
      });
    });

    function serialise() {
      var out = [];
      list.querySelectorAll('.pay-option').forEach(function (item) {
        out.push({
          id: item.dataset.id,
          title: item.querySelector('.pay-option-title').value.trim(),
          html: item.querySelector('.pay-option-editor').innerHTML,
          enabled: item.querySelector('.pay-option-switch input').checked,
        });
      });
      hidden.value = JSON.stringify(out);
    }

    if (form) form.addEventListener('submit', serialise, true);
    serialise();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
