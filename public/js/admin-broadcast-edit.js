// ══════════════════════════════════════════════════════════════════════
// Broadcast composer: live audience count, preview, test send, schedule
// and send-now confirmation.
// ══════════════════════════════════════════════════════════════════════
(function () {
  'use strict';

  var form = document.getElementById('broadcastForm');
  if (!form) return;

  var PROMO_CATEGORIES = ['PROMOTION', 'CHANGELOG', 'ANNOUNCEMENT'];
  // Maintenance notices are mandatory: they ignore every unsubscribe.
  var ALWAYS_SEND_CATEGORIES = ['MAINTENANCE'];
  var lastCount = null;

  function formPayload() {
    var editor = window.RichEditor && window.RichEditor.instances[0];
    if (editor) editor.sync();
    var payload = {};
    new FormData(form).forEach(function (value, key) {
      if (key === 'roles' || key === 'planIds') {
        (payload[key] = payload[key] || []).push(value);
      } else {
        payload[key] = value;
      }
    });
    return payload;
  }

  async function postJson(url, body) {
    var res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
    });
    var data = {};
    try { data = await res.json(); } catch (e) { data = { success: false, message: 'Unexpected response.' }; }
    return data;
  }

  // ── Audience ──────────────────────────────────────────────────────
  var countEl = document.getElementById('audienceCount');
  var unsubEl = document.getElementById('audienceUnsub');
  var rolePicker = document.getElementById('rolePicker');
  var clientPortalOpt = document.getElementById('clientPortalOpt');
  var ignoreUnsubOpt = document.getElementById('ignoreUnsubOpt');
  var ignoreUnsubHint = document.getElementById('ignoreUnsubHint');
  var alwaysSendHint = document.getElementById('alwaysSendHint');
  var categoryEl = document.getElementById('bCategory');
  var countTimer = null;

  function syncAudienceUi() {
    var audience = (form.querySelector('input[name="audience"]:checked') || {}).value;
    if (rolePicker) rolePicker.classList.toggle('hidden', audience !== 'CUSTOM_ROLES');
    if (clientPortalOpt) clientPortalOpt.classList.toggle('hidden', audience !== 'ALL_USERS');
    var promo = categoryEl && PROMO_CATEGORIES.indexOf(categoryEl.value) !== -1;
    var alwaysSend = categoryEl && ALWAYS_SEND_CATEGORIES.indexOf(categoryEl.value) !== -1;
    if (alwaysSendHint) alwaysSendHint.classList.toggle('hidden', !alwaysSend);
    if (ignoreUnsubOpt) {
      ignoreUnsubOpt.classList.toggle('hidden', promo || alwaysSend);
      if (promo) {
        var cb = ignoreUnsubOpt.querySelector('input');
        if (cb) cb.checked = false;
      }
    }
    if (ignoreUnsubHint) ignoreUnsubHint.classList.toggle('hidden', !promo);
  }

  function refreshCount() {
    clearTimeout(countTimer);
    countTimer = setTimeout(async function () {
      if (countEl) countEl.textContent = '…';
      try {
        var data = await postJson('/admin/broadcasts/audience-count', formPayload());
        if (!data.success) throw new Error(data.message);
        lastCount = data.total;
        if (countEl) countEl.textContent = Number(data.total).toLocaleString() + ' recipient' + (data.total === 1 ? '' : 's');
        if (unsubEl) unsubEl.textContent = data.unsubscribed ? Number(data.unsubscribed).toLocaleString() + ' excluded (unsubscribed)' : '';
      } catch (err) {
        if (countEl) countEl.textContent = 'Could not count';
      }
    }, 300);
  }

  form.querySelectorAll('[data-audience-input]').forEach(function (el) {
    el.addEventListener('change', function () {
      syncAudienceUi();
      refreshCount();
    });
  });
  if (categoryEl) categoryEl.addEventListener('change', function () { syncAudienceUi(); refreshCount(); });
  syncAudienceUi();
  refreshCount();

  // ── Subject counter ───────────────────────────────────────────────
  var subject = document.getElementById('bSubject');
  var subjectCount = document.getElementById('subjectCount');
  if (subject && subjectCount) {
    subject.addEventListener('input', function () { subjectCount.textContent = subject.value.length; });
  }

  // ── Schedule field: shared date + time picker, shown in local time ──
  // The stored value is UTC ("YYYY-MM-DDTHH:MM"). Fill the date and time inputs
  // before the shared pickers initialise (on DOMContentLoaded) so they keep it.
  var tz = document.getElementById('tzOffset');
  if (tz) tz.value = String(new Date().getTimezoneOffset());
  var sched = document.getElementById('scheduledAt');
  var schedDate = document.getElementById('scheduledAtDate');
  var schedTime = document.getElementById('scheduledAtTime');
  if (sched) {
    var utc = sched.getAttribute('data-utc-value');
    if (utc) {
      var d = new Date(utc + ':00Z');
      if (!isNaN(d.getTime())) {
        var local = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
        sched.value = local;
        if (schedDate) schedDate.value = local.slice(0, 10);
        if (schedTime) schedTime.value = local.slice(11, 16);
      }
    }
  }

  function readSchedule() {
    var date = schedDate ? (schedDate.value || '').trim() : '';
    var time = schedTime ? (schedTime.value || '').trim() : '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return null;
    return { value: date + 'T' + time, when: new Date(date + 'T' + time + ':00') };
  }

  document.querySelectorAll('[data-local-time]').forEach(function (el) {
    el.textContent = new Date(el.getAttribute('data-local-time')).toLocaleString();
  });

  // ── Submit confirmations ─────────────────────────────────────────
  form.addEventListener('submit', function (e) {
    var intent = e.submitter ? e.submitter.value : 'save';
    var editor = window.RichEditor && window.RichEditor.instances[0];
    if (editor) editor.sync();
    if (intent === 'schedule') {
      var picked = readSchedule();
      var problem = !picked
        ? 'Choose both the date and the time to send.'
        : picked.when.getTime() < Date.now() + 4 * 60000
          ? 'Choose a time at least 5 minutes from now.'
          : '';
      if (problem) {
        e.preventDefault();
        var focusEl = schedDate && !schedDate.value ? schedDate : schedTime;
        if (focusEl) focusEl.focus();
        if (window.PlatformUI) window.PlatformUI.toast(problem, 'error');
        return;
      }
      if (sched) sched.value = picked.value;
    }
    if (intent === 'send') {
      var who = lastCount != null ? Number(lastCount).toLocaleString() + ' recipient(s)' : 'the selected audience';
      if (!window.confirm('Send "' + (subject ? subject.value : '') + '" to ' + who + ' now? This cannot be undone.')) {
        e.preventDefault();
      }
    }
  });

  // ── Test email ───────────────────────────────────────────────────
  var testBtn = document.getElementById('btnSendTest');
  var testResult = document.getElementById('testResult');
  if (testBtn) {
    testBtn.addEventListener('click', async function () {
      var payload = formPayload();
      payload.testEmail = (document.getElementById('testEmail') || {}).value || '';
      if (window.PlatformUI) window.PlatformUI.setButtonLoading(testBtn, true, 'Sending...');
      else testBtn.disabled = true;
      try {
        var data = await postJson('/admin/broadcasts/test', payload);
        if (testResult) {
          testResult.className = 'notice-banner ' + (data.success ? 'notice-banner-success' : 'notice-banner-danger');
          var p = document.createElement('p');
          p.className = 'text-xs m-0';
          p.textContent = data.message || (data.success ? 'Sent.' : 'Failed.');
          testResult.replaceChildren(p);
        }
      } finally {
        if (window.PlatformUI) window.PlatformUI.setButtonLoading(testBtn, false);
        else testBtn.disabled = false;
      }
    });
  }

  // ── Preview ──────────────────────────────────────────────────────
  var modal = document.getElementById('previewModal');
  var frame = document.getElementById('previewFrame');
  var previewBtn = document.getElementById('btnPreview');

  function closePreview() {
    if (!modal) return;
    modal.classList.remove('active');
    document.body.style.overflow = '';
  }

  if (previewBtn && modal && frame) {
    previewBtn.addEventListener('click', async function () {
      var data = await postJson('/admin/broadcasts/render-preview', formPayload());
      if (!data.success) {
        if (window.PlatformUI) window.PlatformUI.toast(data.message || 'Preview failed.', 'error');
        return;
      }
      frame.srcdoc = data.html;
      modal.classList.add('active');
      document.body.style.overflow = 'hidden';
    });
    modal.querySelectorAll('[data-close-preview]').forEach(function (b) { b.addEventListener('click', closePreview); });
    modal.addEventListener('click', function (e) { if (e.target === modal) closePreview(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closePreview(); });
    modal.querySelectorAll('[data-preview-width]').forEach(function (b) {
      b.addEventListener('click', function () {
        var w = b.getAttribute('data-preview-width');
        frame.style.width = w === '100%' ? '100%' : w + 'px';
      });
    });
  }
})();
