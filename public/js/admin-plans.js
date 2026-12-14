(function () {
  'use strict';

  function openModal(modalId) {
    var el = document.getElementById(modalId);
    if (el) {
      el.classList.add('active');
      document.body.style.overflow = 'hidden';
    }
  }

  function closeModal(modalId) {
    var el = document.getElementById(modalId);
    if (el) {
      el.classList.remove('active');
      if (!document.querySelector('.modal-overlay.active')) {
        document.body.style.overflow = '';
      }
    }
  }

  function toggleCustomPlanInterval(freq, groupId) {
    var group = document.getElementById(groupId);
    if (group) {
      var show = freq === 'CUSTOM';
      group.classList.toggle('hidden', !show);
      group.style.display = show ? 'block' : 'none';
    }
  }

  function handleEditPlanClick(btn) {
    var planId = btn.getAttribute('data-id') || '';
    var name = btn.getAttribute('data-name') || '';
    var tier = btn.getAttribute('data-tier') || 'PROFESSIONAL';
    var price = btn.getAttribute('data-price') || '0';
    var priceUsd = btn.getAttribute('data-price-usd') || '';
    var frequency = btn.getAttribute('data-frequency') || 'MONTHLY';
    var interval = btn.getAttribute('data-interval') || '1';
    var users = btn.getAttribute('data-users') || '5';
    var projects = btn.getAttribute('data-projects') || '10';
    var storage = btn.getAttribute('data-storage') || '500';
    var freeEmails = btn.getAttribute('data-free-emails') || '50';
    var freeWhatsapp = btn.getAttribute('data-free-whatsapp') || '20';
    var description = btn.getAttribute('data-description') || '';

    var form = document.getElementById('editPlanForm');
    if (form) form.action = '/admin/plans/' + encodeURIComponent(planId);

    var nameEl = document.getElementById('editPlanName');
    var tierSelect = document.getElementById('editPlanTier');
    var priceEl = document.getElementById('editPlanPrice');
    var priceUsdEl = document.getElementById('editPlanPriceUsd');
    var freqSelect = document.getElementById('editPlanFrequency');
    var intervalEl = document.getElementById('editPlanIntervalMonths');
    var usersEl = document.getElementById('editPlanUsers');
    var projectsEl = document.getElementById('editPlanProjects');
    var storageEl = document.getElementById('editPlanStorage');
    var freeEmailsEl = document.getElementById('editPlanFreeEmails');
    var freeWhatsappEl = document.getElementById('editPlanFreeWhatsapp');
    var descEl = document.getElementById('editPlanDescription');

    if (nameEl) nameEl.value = name;
    if (tierSelect) tierSelect.value = tier;
    if (priceEl) priceEl.value = price;
    if (priceUsdEl) priceUsdEl.value = priceUsd;
    if (freqSelect) freqSelect.value = frequency;
    if (intervalEl) intervalEl.value = interval;
    if (usersEl) usersEl.value = users;
    if (projectsEl) projectsEl.value = projects;
    if (storageEl) storageEl.value = storage;
    if (freeEmailsEl) freeEmailsEl.value = freeEmails;
    if (freeWhatsappEl) freeWhatsappEl.value = freeWhatsapp;
    if (descEl) descEl.value = description;

    if (window.PlatformUI) {
      if (tierSelect) window.PlatformUI.syncSelect(tierSelect);
      if (freqSelect) window.PlatformUI.syncSelect(freqSelect);
    }

    toggleCustomPlanInterval(frequency, 'editPlanIntervalGroup');
    openModal('modalEditPlan');
  }

  document.addEventListener('DOMContentLoaded', function () {
    document.querySelectorAll('#btnOpenCreatePlan, .btn-open-create-plan').forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.preventDefault();
        openModal('modalCreatePlan');
      });
    });

    document.addEventListener('click', function (e) {
      var editBtn = e.target.closest ? e.target.closest('.btn-edit-plan') : null;
      if (editBtn) {
        e.preventDefault();
        handleEditPlanClick(editBtn);
        return;
      }

      var closeBtn = e.target.closest ? e.target.closest('[data-close-modal]') : null;
      if (closeBtn) {
        e.preventDefault();
        closeModal(closeBtn.getAttribute('data-close-modal'));
        return;
      }

      if (e.target.classList && e.target.classList.contains('modal-overlay')) {
        closeModal(e.target.id);
      }
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        closeModal('modalCreatePlan');
        closeModal('modalEditPlan');
      }
    });

    var planFreqSelect = document.getElementById('planFrequency');
    if (planFreqSelect) {
      planFreqSelect.addEventListener('change', function () {
        toggleCustomPlanInterval(planFreqSelect.value, 'createPlanIntervalGroup');
      });
    }

    var editPlanFreqSelect = document.getElementById('editPlanFrequency');
    if (editPlanFreqSelect) {
      editPlanFreqSelect.addEventListener('change', function () {
        toggleCustomPlanInterval(editPlanFreqSelect.value, 'editPlanIntervalGroup');
      });
    }
  });
})();
