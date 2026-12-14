(function () {
  'use strict';

  function openChangePlanModal(tenantId, tenantName, currentPlanId) {
    var form = document.getElementById('changePlanForm');
    if (form) form.action = '/admin/tenants/' + encodeURIComponent(tenantId) + '/subscription';
    var nameInput = document.getElementById('targetTenantName');
    if (nameInput) nameInput.value = tenantName;
    var planSelect = document.getElementById('selectPlanId');
    if (currentPlanId && planSelect) {
      planSelect.value = currentPlanId;
      if (window.PlatformUI) window.PlatformUI.syncSelect(planSelect);
    }
    var modal = document.getElementById('modalChangePlan');
    if (modal) {
      modal.classList.add('active');
      document.body.style.overflow = 'hidden';
    }
  }

  function closeChangePlanModal() {
    var modal = document.getElementById('modalChangePlan');
    if (modal) {
      modal.classList.remove('active');
      if (!document.querySelector('.modal-overlay.active')) {
        document.body.style.overflow = '';
      }
    }
  }

  document.addEventListener('DOMContentLoaded', function () {
    document.querySelectorAll('.btn-open-change-plan').forEach(function (btn) {
      btn.addEventListener('click', function () {
        openChangePlanModal(
          btn.getAttribute('data-tenant-id') || '',
          btn.getAttribute('data-tenant-name') || '',
          btn.getAttribute('data-plan-id') || ''
        );
      });
    });

    document.querySelectorAll('[data-close-change-plan]').forEach(function (btn) {
      btn.addEventListener('click', closeChangePlanModal);
    });

    var modal = document.getElementById('modalChangePlan');
    if (modal) {
      modal.addEventListener('click', function (e) {
        if (e.target === modal) closeChangePlanModal();
      });
    }

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closeChangePlanModal();
    });
  });
})();
