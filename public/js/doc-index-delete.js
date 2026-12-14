(function () {
  'use strict';

  document.addEventListener('DOMContentLoaded', function () {
    var modal = document.querySelector('[data-index-delete-modal]');
    if (!modal) return;

    var form = modal.querySelector('[data-index-delete-form]');
    var label = modal.querySelector('[data-index-delete-label]');
    var fallbackLabel = modal.getAttribute('data-fallback-label') || 'this record';

    function openModal(btn) {
      if (form) form.action = btn.getAttribute('data-delete-action') || '';
      if (label) label.textContent = btn.getAttribute('data-delete-label') || fallbackLabel;
      modal.classList.add('active');
      document.body.style.overflow = 'hidden';
    }

    function closeModal() {
      modal.classList.remove('active');
      if (!document.querySelector('.modal-overlay.active')) {
        document.body.style.overflow = '';
      }
    }

    document.querySelectorAll('[data-open-index-delete]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        openModal(btn);
      });
    });

    modal.querySelectorAll('[data-close-index-delete]').forEach(function (btn) {
      btn.addEventListener('click', closeModal);
    });

    modal.addEventListener('click', function (e) {
      if (e.target === modal) closeModal();
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && modal.classList.contains('active')) {
        closeModal();
      }
    });
  });
})();
