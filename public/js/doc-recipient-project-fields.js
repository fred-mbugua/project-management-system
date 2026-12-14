(function () {
  'use strict';

  function initDocMetaBuilder() {
    var picker = document.getElementById('docClientPicker');
    if (!picker || picker.dataset.bound === 'true') return;
    picker.dataset.bound = 'true';

    var modeInput = document.getElementById('clientModeInput');
    var existingBox = document.getElementById('clientModeExisting');
    var newBox = document.getElementById('clientModeNew');
    var clientSelect = document.getElementById('clientId');
    var recipientInput = document.getElementById('recipientName');
    var modeBtns = picker.querySelectorAll('[data-client-mode-btn]');

    function setMode(mode) {
      if (modeInput) modeInput.value = mode;
      var isNew = mode === 'new';
      if (existingBox) existingBox.classList.toggle('hidden', isNew);
      if (newBox) newBox.classList.toggle('hidden', !isNew);
      if (clientSelect) {
        clientSelect.required = !isNew;
        clientSelect.disabled = isNew;
        if (window.PlatformUI && typeof window.PlatformUI.syncSelect === 'function') {
          window.PlatformUI.syncSelect(clientSelect);
        }
      }
      if (recipientInput) recipientInput.required = isNew;
      modeBtns.forEach(function (b) {
        b.classList.toggle('is-active', b.getAttribute('data-client-mode-btn') === mode);
      });
    }

    setMode(picker.getAttribute('data-initial-mode') || 'existing');

    modeBtns.forEach(function (btn) {
      btn.addEventListener('click', function () {
        setMode(btn.getAttribute('data-client-mode-btn') || 'existing');
      });
    });

    var quickProjBtn = document.getElementById('btnToggleQuickProject');
    var quickProjBox = document.getElementById('quickProjectBox');
    var quickProjInput = document.getElementById('quickProjectName');
    if (quickProjBtn && quickProjBox) {
      quickProjBtn.addEventListener('click', function () {
        var isHidden = quickProjBox.classList.toggle('hidden');
        quickProjBtn.textContent = isHidden ? '+ Quick Project' : 'Cancel quick project';
        if (!isHidden && quickProjInput) quickProjInput.focus();
        if (isHidden && quickProjInput) quickProjInput.value = '';
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initDocMetaBuilder);
  } else {
    initDocMetaBuilder();
  }
})();
