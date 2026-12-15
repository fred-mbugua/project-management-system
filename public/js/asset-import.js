/**
 * Asset import page: drag-and-drop file picking, client-side file checks, a
 * progress panel for uploading/checking the file and for the final import,
 * and row filters on the review table.
 *
 * Upload progress is measured (bytes sent). The server-side stages (checking
 * rows, saving) run in a single request, so their bar advances on an estimate
 * scaled to the file size / row count and completes when the server replies.
 * Without JavaScript (or XHR/FormData) the forms post normally.
 */
(function () {
  'use strict';

  var MAX_BYTES = 5 * 1024 * 1024;
  var ALLOWED = /\.(xlsx|csv)$/i;

  function $(root, sel) { return root ? root.querySelector(sel) : null; }
  function $all(root, sel) { return root ? Array.prototype.slice.call(root.querySelectorAll(sel)) : []; }

  function formatBytes(n) {
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(n < 10240 ? 1 : 0) + ' KB';
    return (n / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }

  /* ── Progress panel ─────────────────────────────────────────────── */

  function Progress(panel, stages) {
    this.panel = panel;
    this.label = $(panel, '[data-imp-progress-label]');
    this.pct = $(panel, '[data-imp-progress-pct]');
    this.bar = $(panel, '[data-imp-progress-bar]');
    this.fill = $(panel, '[data-imp-progress-fill]');
    this.detail = $(panel, '[data-imp-progress-detail]');
    this.cancelBtn = $(panel, '[data-imp-progress-cancel]');
    this.stageList = $(panel, '[data-imp-progress-stages]');
    this.value = 0;
    this.timer = null;
    this.stageEls = stages.map(function (name) {
      var li = document.createElement('li');
      li.className = 'imp-progress-stage';
      var dot = document.createElement('span');
      dot.className = 'imp-progress-stage-dot';
      var txt = document.createElement('span');
      txt.textContent = name;
      li.appendChild(dot);
      li.appendChild(txt);
      this.stageList.appendChild(li);
      return li;
    }, this);
  }

  Progress.prototype.show = function () {
    this.panel.classList.remove('hidden', 'is-error', 'is-done');
    this.set(0);
  };

  Progress.prototype.set = function (value) {
    this.value = Math.max(0, Math.min(100, value));
    var rounded = Math.floor(this.value);
    this.fill.style.width = this.value + '%';
    this.pct.textContent = rounded + '%';
    this.bar.setAttribute('aria-valuenow', String(rounded));
  };

  Progress.prototype.stage = function (index, label, detail) {
    this.stageEls.forEach(function (li, i) {
      li.classList.toggle('is-done', i < index);
      li.classList.toggle('is-current', i === index);
    });
    if (label) this.label.textContent = label;
    this.detail.textContent = detail || '';
  };

  /**
   * Advance towards `ceiling`: steadily to 85% of the way over `expectedMs`, then
   * ever more slowly, so a slow server never makes the bar look finished or stuck.
   */
  Progress.prototype.creep = function (ceiling, expectedMs, detailFn) {
    var self = this;
    var start = Date.now();
    var from = this.value;
    this.stopCreep();
    this.panel.classList.add('is-working');
    this.timer = window.setInterval(function () {
      var t = Date.now() - start;
      var share = t <= expectedMs
        ? 0.85 * (t / expectedMs)
        : 0.85 + 0.15 * (1 - Math.exp(-(t - expectedMs) / expectedMs));
      self.set(from + (ceiling - from) * share);
      if (detailFn) self.detail.textContent = detailFn(Math.round(t / 1000));
    }, 120);
  };

  Progress.prototype.stopCreep = function () {
    if (this.timer) window.clearInterval(this.timer);
    this.timer = null;
    this.panel.classList.remove('is-working');
  };

  Progress.prototype.done = function (label, detail) {
    this.stopCreep();
    this.stage(this.stageEls.length, label, detail);
    this.set(100);
    this.panel.classList.add('is-done');
    this.cancelBtn.classList.add('hidden');
  };

  Progress.prototype.fail = function (message) {
    this.stopCreep();
    this.panel.classList.add('is-error');
    this.label.textContent = 'Import stopped';
    this.detail.textContent = message;
    this.cancelBtn.classList.add('hidden');
  };

  Progress.prototype.hide = function () {
    this.stopCreep();
    this.panel.classList.add('hidden');
  };

  /* ── Shared request helper ──────────────────────────────────────── */

  function send(form, body, handlers) {
    var xhr = new XMLHttpRequest();
    xhr.open('POST', form.getAttribute('action'), true);
    xhr.setRequestHeader('Accept', 'application/json');
    xhr.setRequestHeader('X-Requested-With', 'XMLHttpRequest');
    if (handlers.onUpload) xhr.upload.addEventListener('progress', handlers.onUpload);
    if (handlers.onUploaded) xhr.upload.addEventListener('load', handlers.onUploaded);
    xhr.addEventListener('load', function () {
      var data = null;
      try { data = JSON.parse(xhr.responseText); } catch (e) { data = null; }
      if (xhr.status >= 200 && xhr.status < 300 && data && data.ok && data.redirect) {
        handlers.onSuccess(data.redirect);
        return;
      }
      var message = (data && data.message) ||
        (xhr.status === 413 ? 'The file is larger than 5 MB. Split it into smaller files.' :
         xhr.status === 429 ? 'Too many imports in a short time. Please wait a few minutes and try again.' :
         xhr.status === 403 ? 'Your session may have expired. Refresh the page and try again.' :
         'The server could not process this request. Please try again.');
      handlers.onError(message, data && data.redirect);
    });
    xhr.addEventListener('error', function () { handlers.onError('The connection was interrupted. Check your internet connection and try again.'); });
    xhr.addEventListener('abort', function () { if (handlers.onAbort) handlers.onAbort(); });
    xhr.send(body);
    return xhr;
  }

  var busy = false;
  window.addEventListener('beforeunload', function (e) {
    if (!busy) return;
    e.preventDefault();
    e.returnValue = '';
  });

  function setActionsDisabled(root, disabled) {
    $all(root, '[data-imp-actions] .btn').forEach(function (btn) {
      if (btn.tagName === 'A') btn.classList.toggle('is-disabled', disabled);
      else btn.disabled = disabled;
      if (btn.tagName === 'A') btn.setAttribute('aria-disabled', disabled ? 'true' : 'false');
    });
  }

  /* ── Step 1: upload ─────────────────────────────────────────────── */

  function initUpload(form) {
    var input = $(form, 'input[type=file]');
    var drop = $(form, '[data-imp-drop]');
    var fileBox = $(form, '[data-imp-file]');
    var errorBox = $(form, '[data-imp-error]');
    var submitBtn = $(form, '[data-imp-submit]');
    var progress = new Progress($(form, '[data-imp-progress]'), ['Upload file', 'Check every row', 'Open the review']);
    var xhr = null;

    function showError(message) {
      errorBox.textContent = message;
      errorBox.classList.toggle('hidden', !message);
    }

    function validate(file) {
      if (!file) return 'Choose a .xlsx or .csv file.';
      if (!ALLOWED.test(file.name)) return 'Only Excel (.xlsx) and CSV files can be imported. Older .xls files: open them in Excel and save as .xlsx.';
      if (file.size === 0) return 'This file is empty.';
      if (file.size > MAX_BYTES) return 'This file is ' + formatBytes(file.size) + '. The limit is 5 MB; split it into smaller files.';
      return '';
    }

    function refresh() {
      var file = input.files && input.files[0];
      var problem = file ? validate(file) : '';
      fileBox.classList.toggle('hidden', !file);
      drop.classList.toggle('hidden', !!file);
      if (file) {
        $(fileBox, '[data-imp-file-name]').textContent = file.name;
        $(fileBox, '[data-imp-file-size]').textContent = formatBytes(file.size) + (problem ? '' : ' · ready to check');
      }
      fileBox.classList.toggle('is-invalid', !!problem);
      showError(problem);
      submitBtn.disabled = !file || !!problem;
    }

    input.addEventListener('change', refresh);

    $(fileBox, '[data-imp-file-clear]').addEventListener('click', function () {
      input.value = '';
      refresh();
      input.focus();
    });

    ['dragenter', 'dragover'].forEach(function (type) {
      drop.addEventListener(type, function (e) {
        e.preventDefault();
        drop.classList.add('is-dragover');
      });
    });
    ['dragleave', 'dragend', 'drop'].forEach(function (type) {
      drop.addEventListener(type, function () { drop.classList.remove('is-dragover'); });
    });
    drop.addEventListener('drop', function (e) {
      e.preventDefault();
      var files = e.dataTransfer && e.dataTransfer.files;
      if (!files || !files.length) return;
      if (files.length > 1) {
        showError('Drop one file at a time.');
        return;
      }
      try {
        input.files = files;
      } catch (err) {
        showError('Your browser does not support dropping files here. Use "browse" instead.');
        return;
      }
      refresh();
    });
    // A file dropped outside the box would otherwise open in the tab.
    window.addEventListener('dragover', function (e) { e.preventDefault(); });
    window.addEventListener('drop', function (e) { e.preventDefault(); });

    progress.cancelBtn.addEventListener('click', function () { if (xhr) xhr.abort(); });

    function reset() {
      busy = false;
      xhr = null;
      form.classList.remove('is-busy');
      setActionsDisabled(form, false);
      $(fileBox, '[data-imp-file-clear]').disabled = false;
      refresh();
    }

    form.addEventListener('submit', function (e) {
      if (!window.FormData || !window.XMLHttpRequest) return;
      e.preventDefault();
      var file = input.files && input.files[0];
      var problem = validate(file);
      if (problem) {
        showError(problem);
        return;
      }
      showError('');
      busy = true;
      form.classList.add('is-busy');
      setActionsDisabled(form, true);
      $(fileBox, '[data-imp-file-clear]').disabled = true;

      progress.show();
      progress.stage(0, 'Uploading ' + file.name, '0 B of ' + formatBytes(file.size));
      progress.cancelBtn.classList.remove('hidden');

      // Measured: about 0.8 s to read and check a 4.5 MB, 5,000-row file.
      var checkMs = 400 + file.size / 4000;

      xhr = send(form, new FormData(form), {
        onUpload: function (ev) {
          if (!ev.lengthComputable) return;
          progress.set((ev.loaded / ev.total) * 60);
          progress.detail.textContent = formatBytes(ev.loaded) + ' of ' + formatBytes(ev.total);
        },
        onUploaded: function () {
          progress.cancelBtn.classList.add('hidden');
          progress.set(60);
          progress.stage(1, 'Checking every row…', '');
          progress.creep(96, checkMs, function (s) {
            return s < 2 ? 'Reading the sheet and matching clients and projects' : 'Still checking · ' + s + 's';
          });
        },
        onSuccess: function (url) {
          progress.done('Review ready', 'Opening the review…');
          busy = false;
          window.location.assign(url);
        },
        onError: function (message) {
          progress.fail(message);
          reset();
          // Keep the file shown, but make clear it was not accepted.
          fileBox.classList.add('is-invalid');
          $(fileBox, '[data-imp-file-size]').textContent = formatBytes(file.size) + ' · not accepted';
          submitBtn.disabled = true;
        },
        onAbort: function () {
          progress.hide();
          reset();
          showError('Upload cancelled.');
        },
      });
    });

    refresh();
  }

  /* ── Step 2: import ─────────────────────────────────────────────── */

  function initConfirm(form, page) {
    var rows = parseInt(form.getAttribute('data-rows'), 10) || 1;
    var progress = new Progress($(form, '[data-imp-progress]'), ['Save ' + plural(rows, 'row'), 'Finish']);

    var steps = $all(page, '.imp-step');
    function markImportStep(active) {
      if (steps.length < 3) return;
      steps[1].classList.toggle('is-current', !active);
      steps[1].classList.toggle('is-done', active);
      steps[2].classList.toggle('is-current', active);
    }

    // Runs after the confirmation dialog (ui-components.js) has been accepted.
    form.addEventListener('submit', function (e) {
      if (!window.XMLHttpRequest) return;
      e.preventDefault();
      busy = true;
      markImportStep(true);
      setActionsDisabled(page, true);
      progress.show();
      progress.stage(0, 'Importing ' + plural(rows, 'row') + '…', '');
      progress.set(3);
      // Measured: about 5 ms per row (5,000 rows in roughly 25 s).
      progress.creep(95, 800 + rows * 6, function (s) {
        return 'Saving in one step, please keep this page open' + (s >= 2 ? ' · ' + s + 's' : '');
      });

      send(form, null, {
        onSuccess: function (url) {
          progress.done('Import complete', 'Opening your asset register…');
          busy = false;
          window.location.assign(url);
        },
        onError: function (message, redirect) {
          busy = false;
          markImportStep(false);
          progress.fail(message + ' Nothing was saved.');
          if (redirect && redirect !== window.location.pathname) {
            // The preview expired or is gone: send them back to upload after a moment.
            window.setTimeout(function () { window.location.assign(redirect); }, 2500);
            return;
          }
          setActionsDisabled(page, false);
        },
      });
    });
  }

  /* ── Review table filters ───────────────────────────────────────── */

  function initFilters(page) {
    var chips = $all(page, '[data-imp-filter]');
    var rows = $all(page, '[data-imp-row]');
    var empty = $(page, '[data-imp-filter-empty]');
    chips.forEach(function (chip) {
      chip.addEventListener('click', function () {
        var want = chip.getAttribute('data-imp-filter');
        chips.forEach(function (c) {
          var on = c === chip;
          c.classList.toggle('is-active', on);
          c.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
        var shown = 0;
        rows.forEach(function (r) {
          var match = want === 'all' || r.getAttribute('data-imp-row') === want;
          r.classList.toggle('hidden', !match);
          if (match) shown++;
        });
        if (empty) empty.classList.toggle('hidden', shown > 0);
      });
    });
  }

  function init() {
    var page = document.querySelector('.imp-page');
    if (!page) return;
    var upload = $(page, '[data-imp-upload]');
    if (upload) initUpload(upload);
    var confirmForm = $(page, '[data-imp-confirm]');
    if (confirmForm) initConfirm(confirmForm, page);
    initFilters(page);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
