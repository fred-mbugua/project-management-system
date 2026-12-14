(function () {
  'use strict';

  document.addEventListener('DOMContentLoaded', function () {
    var modal = document.getElementById('modalDeleteQuotation');
    var deleteForm = document.getElementById('deleteQuotationForm');

    function openQuoteDeleteModal() {
      if (modal) {
        modal.classList.add('active');
        document.body.style.overflow = 'hidden';
      }
    }

    function closeQuoteDeleteModal() {
      if (modal) {
        modal.classList.remove('active');
        if (!document.querySelector('.modal-overlay.active')) {
          document.body.style.overflow = '';
        }
      }
    }

    var openBtn = document.getElementById('btn-delete-quotation');
    if (openBtn) {
      openBtn.addEventListener('click', openQuoteDeleteModal);
    }

    document.querySelectorAll('[data-close-quote-delete]').forEach(function (btn) {
      btn.addEventListener('click', closeQuoteDeleteModal);
    });

    var confirmBtn = document.getElementById('btn-confirm-delete-quotation');
    if (confirmBtn && deleteForm) {
      confirmBtn.addEventListener('click', function () {
        if (window.PlatformUI) {
          window.PlatformUI.setButtonLoading(confirmBtn, true, 'Deleting...');
          window.PlatformUI.startPageLoading();
        }
        deleteForm.submit();
      });
    }

    if (modal) {
      modal.addEventListener('click', function (e) {
        if (e.target === modal) closeQuoteDeleteModal();
      });
    }

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closeQuoteDeleteModal();
    });
  });
})();
