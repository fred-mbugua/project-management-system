(function () {
  'use strict';

  function formatDate(d) {
    var year = d.getFullYear();
    var month = String(d.getMonth() + 1).padStart(2, '0');
    var day = String(d.getDate()).padStart(2, '0');
    return year + '-' + month + '-' + day;
  }

  function applyPreset(preset) {
    var today = new Date();
    var start = new Date();
    var end = new Date();

    if (preset === 'today') {
      start = today;
      end = today;
    } else if (preset === '7days') {
      start = new Date(today.getTime() - 6 * 24 * 60 * 60 * 1000);
      end = today;
    } else if (preset === 'thisMonth') {
      start = new Date(today.getFullYear(), today.getMonth(), 1);
      end = new Date(today.getFullYear(), today.getMonth() + 1, 0);
    } else if (preset === 'lastMonth') {
      start = new Date(today.getFullYear(), today.getMonth() - 1, 1);
      end = new Date(today.getFullYear(), today.getMonth(), 0);
    } else if (preset === 'thisQuarter') {
      var q = Math.floor(today.getMonth() / 3);
      start = new Date(today.getFullYear(), q * 3, 1);
      end = new Date(today.getFullYear(), q * 3 + 3, 0);
    } else if (preset === 'thisYear') {
      start = new Date(today.getFullYear(), 0, 1);
      end = new Date(today.getFullYear(), 11, 31);
    }

    var startEl = document.getElementById('filterStartDate');
    var endEl = document.getElementById('filterEndDate');
    if (window.PlatformUI && typeof window.PlatformUI.setDate === 'function') {
      if (startEl) window.PlatformUI.setDate(startEl, formatDate(start), true);
      if (endEl) window.PlatformUI.setDate(endEl, formatDate(end), true);
    } else {
      if (startEl) startEl.value = formatDate(start);
      if (endEl) endEl.value = formatDate(end);
    }

    var form = document.getElementById('accountingFilterForm');
    if (form) {
      if (window.PlatformUI) window.PlatformUI.startPageLoading();
      form.submit();
    }
  }

  document.addEventListener('DOMContentLoaded', function () {
    document.querySelectorAll('[data-period-preset]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var preset = btn.getAttribute('data-period-preset');
        if (preset) applyPreset(preset);
      });
    });
  });
})();
