// ══════════════════════════════════════════════════════════════════════
// Platform maintenance admin pages
//  - list: show times in the admin's local time
//  - form: local start/end pickers, duration summary, email notice
//    toggle, live recipient count, email preview and test send
// ══════════════════════════════════════════════════════════════════════
(function () {
  'use strict';

  // Shown in the admin's own time zone, with the zone name so there is no doubt which one.
  function fmt(d) {
    return d.toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' });
  }

  document.querySelectorAll('[data-local-time]').forEach(function (el) {
    if (el.closest('#platformMaintenanceBanner')) return; // the banner script handles its own
    var d = new Date(el.getAttribute('data-local-time'));
    if (isNaN(d.getTime())) return;
    el.title = el.textContent;
    el.textContent = fmt(d);
  });

  var form = document.getElementById('maintenanceForm');
  if (!form) return;

  function toast(message, type) {
    if (window.PlatformUI) window.PlatformUI.toast(message, type || 'info');
    else window.alert(message);
  }

  function editor() {
    var ed = window.RichEditor && window.RichEditor.instances[0];
    if (ed) ed.sync();
  }

  function formPayload() {
    editor();
    syncTimes();
    var payload = {};
    new FormData(form).forEach(function (value, key) {
      if (key === 'roles' || key === 'planIds') (payload[key] = payload[key] || []).push(value);
      else payload[key] = value;
    });
    return payload;
  }

  async function postJson(url, body) {
    var res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
    });
    try {
      return await res.json();
    } catch (e) {
      return { success: false, message: 'Unexpected response.' };
    }
  }

  // ── Start / end pickers: stored in UTC, edited in local time ───────
  var tz = document.getElementById('tzOffset');
  if (tz) tz.value = String(new Date().getTimezoneOffset());

  var fields = ['startsAt', 'endsAt'].map(function (name) {
    return {
      hidden: document.getElementById(name),
      utc: document.getElementById(name + 'Utc'),
      date: document.getElementById(name + 'Date'),
      time: document.getElementById(name + 'Time'),
    };
  });

  // Fill the visible inputs before the shared pickers initialise (DOMContentLoaded) so they keep the value.
  fields.forEach(function (f) {
    if (!f.hidden) return;
    var utc = f.hidden.getAttribute('data-utc-value');
    if (!utc) return;
    var d = new Date(utc + ':00Z');
    if (isNaN(d.getTime())) return;
    var local = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    f.hidden.value = local;
    if (f.date) f.date.value = local.slice(0, 10);
    if (f.time) f.time.value = local.slice(11, 16);
  });

  function read(f) {
    var date = f.date ? (f.date.value || '').trim() : '';
    var time = f.time ? (f.time.value || '').trim() : '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return null;
    return { value: date + 'T' + time, when: new Date(date + 'T' + time + ':00') };
  }

  // Send the exact moment in UTC as well, computed by the browser with the zone rules for the
  // chosen date (so a daylight-saving change between now and then is handled correctly).
  function syncTimes() {
    fields.forEach(function (f) {
      var v = read(f);
      if (v && f.hidden) f.hidden.value = v.value;
      if (f.utc) f.utc.value = v && !isNaN(v.when.getTime()) ? v.when.toISOString() : '';
    });
  }

  var summary = document.getElementById('windowSummary');
  function updateSummary() {
    if (!summary) return;
    var s = read(fields[0]);
    var e = read(fields[1]);
    if (!s || !e) {
      summary.textContent = 'Pick a date and a time for both the start and the end.';
      return;
    }
    var mins = Math.round((e.when - s.when) / 60000);
    if (mins <= 0) {
      summary.textContent = 'The end must be after the start.';
      return;
    }
    var h = Math.floor(mins / 60);
    var m = mins % 60;
    var dur = (h ? h + ' h ' : '') + (m ? m + ' min' : '');
    summary.textContent = 'Runs ' + fmt(s.when) + ' to ' + fmt(e.when) + ' (' + dur.trim() + ').';
  }
  fields.forEach(function (f) {
    [f.date, f.time].forEach(function (el) {
      if (!el) return;
      el.addEventListener('change', updateSummary);
      el.addEventListener('input', updateSummary);
    });
  });
  document.addEventListener('DOMContentLoaded', updateSummary);
  updateSummary();

  // ── Email notice section ─────────────────────────────────────────
  var emailEnabled = document.getElementById('emailEnabled');
  var emailOptions = document.getElementById('emailOptions');
  var countEl = document.getElementById('audienceCount');
  var unsubEl = document.getElementById('audienceUnsub');
  var rolePicker = document.getElementById('rolePicker');
  var clientPortalOpt = document.getElementById('clientPortalOpt');
  var lastCount = null;
  var countTimer = null;

  function syncAudienceUi() {
    var audience = (form.querySelector('input[name="audience"]:checked') || {}).value;
    if (rolePicker) rolePicker.classList.toggle('hidden', audience !== 'CUSTOM_ROLES');
    if (clientPortalOpt) clientPortalOpt.classList.toggle('hidden', audience !== 'ALL_USERS');
  }

  function refreshCount() {
    if (!emailEnabled || !emailEnabled.checked) return;
    clearTimeout(countTimer);
    countTimer = setTimeout(async function () {
      if (countEl) countEl.textContent = '…';
      try {
        var data = await postJson('/admin/maintenance/audience-count', formPayload());
        if (!data.success) throw new Error(data.message);
        lastCount = data.total;
        if (countEl) countEl.textContent = Number(data.total).toLocaleString() + ' recipient' + (data.total === 1 ? '' : 's');
        if (unsubEl) unsubEl.textContent = data.unsubscribed ? Number(data.unsubscribed).toLocaleString() + ' excluded (unsubscribed)' : '';
      } catch (err) {
        if (countEl) countEl.textContent = 'Could not count';
      }
    }, 300);
  }

  if (emailEnabled && emailOptions) {
    emailEnabled.addEventListener('change', function () {
      emailOptions.classList.toggle('hidden', !emailEnabled.checked);
      refreshCount();
    });
  }
  form.querySelectorAll('[data-audience-input]').forEach(function (el) {
    el.addEventListener('change', function () {
      syncAudienceUi();
      refreshCount();
    });
  });
  syncAudienceUi();
  refreshCount();

  // ── Submit checks ────────────────────────────────────────────────
  form.addEventListener('submit', function (e) {
    editor();
    var s = read(fields[0]);
    var end = read(fields[1]);
    var startLocked = fields[0].date && fields[0].date.disabled;
    var problem = '';
    if (!startLocked && !s) problem = 'Choose the date and time the maintenance starts.';
    else if (!end) problem = 'Choose the date and time the maintenance ends.';
    else if (s && end.when <= s.when) problem = 'The end time must be after the start time.';
    else if (end.when.getTime() <= Date.now()) problem = 'The end time is already in the past.';
    if (problem) {
      e.preventDefault();
      toast(problem, 'error');
      return;
    }
    syncTimes();

    var alreadyEmailed = form.getAttribute('data-email-sent') === '1';
    var resend = (form.querySelector('input[name="resendEmail"]') || {}).checked;
    var willEmail = emailEnabled && emailEnabled.checked && (!alreadyEmailed || resend);
    var lock = (document.getElementById('lockWrites') || {}).checked;
    var lines = [];
    if (lock && s && s.when.getTime() <= Date.now() + 60000) lines.push('Editing will be paused for all users immediately.');
    if (willEmail) lines.push('An email will go to ' + (lastCount != null ? Number(lastCount).toLocaleString() + ' user(s)' : 'the selected audience') + '.');
    if (lines.length && !window.confirm(lines.join('\n') + '\n\nContinue?')) e.preventDefault();
  });

  // ── Preview ──────────────────────────────────────────────────────
  var modal = document.getElementById('previewModal');
  var frame = document.getElementById('previewFrame');
  var previewBtn = document.getElementById('btnPreview');
  var previewSubject = document.getElementById('previewSubject');

  function closePreview() {
    if (!modal) return;
    modal.classList.remove('active');
    document.body.style.overflow = '';
  }

  if (previewBtn && modal && frame) {
    previewBtn.addEventListener('click', async function () {
      var data = await postJson('/admin/maintenance/render-preview', formPayload());
      if (!data.success) {
        toast(data.message || 'Preview failed.', 'error');
        return;
      }
      if (previewSubject) previewSubject.textContent = 'Subject: ' + (data.subject || '');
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
        var data = await postJson('/admin/maintenance/test', payload);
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
})();
