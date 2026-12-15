// ══════════════════════════════════════════════════════════════════════
// Broadcast report: confirmation prompts and live progress while sending.
// ══════════════════════════════════════════════════════════════════════
(function () {
  'use strict';

  document.querySelectorAll('form[data-confirm]').forEach(function (form) {
    form.addEventListener('submit', function (e) {
      if (!window.confirm(form.getAttribute('data-confirm'))) e.preventDefault();
    });
  });

  var root = document.getElementById('broadcastReport');
  if (!root || root.getAttribute('data-status') !== 'SENDING') return;
  var id = root.getAttribute('data-broadcast-id');

  async function poll() {
    try {
      var res = await fetch('/admin/broadcasts/' + encodeURIComponent(id) + '?format=json', { headers: { Accept: 'application/json' } });
      var data = await res.json();
      var s = data.stats || {};
      var done = (s.sent || 0) + (s.failed || 0) + (s.cancelled || 0);
      var pct = s.recipients ? Math.round((done / s.recipients) * 100) : 0;
      var bar = document.getElementById('progressBar');
      var text = document.getElementById('progressText');
      var pctEl = document.getElementById('progressPct');
      if (bar) bar.style.width = pct + '%';
      if (text) text.textContent = ((s.sent || 0) + (s.failed || 0)).toLocaleString();
      if (pctEl) pctEl.textContent = pct + '%';
      var sentEl = root.querySelector('[data-stat="sent"]');
      var failedEl = root.querySelector('[data-stat="failed"]');
      if (sentEl) sentEl.textContent = (s.sent || 0).toLocaleString();
      if (failedEl) failedEl.textContent = String(s.failed || 0);
      if (data.broadcast && data.broadcast.status !== 'SENDING') {
        window.location.reload();
        return;
      }
    } catch (e) { /* retry on next tick */ }
    setTimeout(poll, 4000);
  }
  setTimeout(poll, 3000);
})();
