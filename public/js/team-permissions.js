(function () {
  'use strict';

  document.addEventListener('DOMContentLoaded', function () {
    var form = document.querySelector('[data-role-presets]');
    if (!form) return;

    var rolePresets = {};
    try {
      rolePresets = JSON.parse(form.getAttribute('data-role-presets') || '{}');
    } catch (_err) {
      rolePresets = {};
    }

    var autoApply = form.getAttribute('data-auto-apply-preset') === 'true';
    var confirmBeforeReset = form.getAttribute('data-confirm-reset-preset') === 'true';
    var roleSelect = document.getElementById('role');
    var btnReset = document.getElementById('btn-reset-preset');

    function applyRolePreset(role) {
      var preset = rolePresets[role];
      if (!preset) return;

      Object.keys(preset).forEach(function (mod) {
        var level = preset[mod];
        var radio = document.getElementById('perm-' + mod + '-' + level);
        if (radio) {
          radio.checked = true;
        }
      });

      if (role === 'TEAM_MEMBER' || role === 'CLIENT_PORTAL') {
        var assignedRadio = document.getElementById('scope-assigned');
        if (assignedRadio) assignedRadio.checked = true;
      } else {
        var allRadio = document.getElementById('scope-all');
        if (allRadio) allRadio.checked = true;
      }
    }

    if (roleSelect && autoApply) {
      roleSelect.addEventListener('change', function () {
        applyRolePreset(roleSelect.value);
      });
      applyRolePreset(roleSelect.value);
    }

    if (btnReset && roleSelect) {
      btnReset.addEventListener('click', function () {
        if (confirmBeforeReset && window.PlatformUI && typeof window.PlatformUI.confirm === 'function') {
          window.PlatformUI.confirm(
            'Overwrite current custom permissions with the default preset for ' + roleSelect.value + '?',
            { title: 'Apply role preset', confirmText: 'Apply preset', danger: false }
          ).then(function (ok) {
            if (ok) applyRolePreset(roleSelect.value);
          });
        } else {
          applyRolePreset(roleSelect.value);
        }
      });
    }
  });
})();
