// ══════════════════════════════════════════════════════════════════════
// Platform health overview: fills #healthPanel from the JSON endpoint,
// refreshes every minute while the tab is visible, and on demand.
// All text is set with textContent (provider error messages are untrusted).
// ══════════════════════════════════════════════════════════════════════
(function () {
  'use strict';

  var panel = document.getElementById('healthPanel');
  if (!panel) return;
  var endpoint = panel.getAttribute('data-endpoint');
  var refreshBtn = panel.querySelector('[data-health-refresh]');
  var errorEl = panel.querySelector('[data-health-error]');
  var checkedEl = panel.querySelector('[data-health-checked]');
  var STATUS_TEXT = { ok: 'Healthy', warn: 'Warning', down: 'Down', off: 'Not configured', loading: 'Checking…' };
  var OVERALL_TEXT = { ok: 'All systems operational', warn: 'Degraded', down: 'Outage', loading: 'Checking…' };

  // ── Formatting ────────────────────────────────────────────────────
  function bytes(n) {
    if (n === null || n === undefined || isNaN(n)) return '–';
    var units = ['B', 'KB', 'MB', 'GB', 'TB'];
    var i = 0;
    var v = Number(n);
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return (v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)) + ' ' + units[i];
  }
  function duration(sec) {
    if (sec === null || sec === undefined) return '–';
    sec = Math.max(0, Math.round(sec));
    var d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
    if (d) return d + 'd ' + h + 'h';
    if (h) return h + 'h ' + m + 'm';
    if (m) return m + 'm';
    return sec + 's';
  }
  function num(n) { return Number(n || 0).toLocaleString(); }
  function time(iso) {
    var d = new Date(iso);
    return isNaN(d.getTime()) ? '' : d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  // ── DOM helpers ───────────────────────────────────────────────────
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = String(text);
    return e;
  }
  function line(label, value, cls) {
    var row = el('div', 'health-line' + (cls ? ' ' + cls : ''));
    row.appendChild(el('span', 'health-line-label', label));
    row.appendChild(el('span', 'health-line-value', value));
    return row;
  }
  function meter(label, pct, caption) {
    var wrap = el('div', 'health-meter');
    var top = el('div', 'health-meter-top');
    top.appendChild(el('span', 'health-line-label', label));
    top.appendChild(el('span', 'health-line-value', pct === null || pct === undefined ? '–' : pct + '%'));
    var bar = el('div', 'health-meter-bar');
    var fill = el('span', 'health-meter-fill');
    var p = Math.max(0, Math.min(100, Number(pct) || 0));
    fill.style.width = p + '%';
    fill.setAttribute('data-level', p >= 95 ? 'down' : p >= 85 ? 'warn' : 'ok');
    bar.appendChild(fill);
    bar.setAttribute('role', 'meter');
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', '100');
    bar.setAttribute('aria-valuenow', String(p));
    bar.setAttribute('aria-label', label);
    wrap.appendChild(top);
    wrap.appendChild(bar);
    if (caption) wrap.appendChild(el('span', 'health-meter-caption', caption));
    return wrap;
  }
  function setTile(key, status, main, bodyNodes) {
    var tile = panel.querySelector('[data-health-tile="' + key + '"]');
    if (!tile) return;
    tile.setAttribute('data-status', status);
    tile.querySelector('[data-health-status-text]').textContent = STATUS_TEXT[status] || status;
    var mainEl = tile.querySelector('[data-health-main]');
    mainEl.replaceChildren(typeof main === 'string' ? el('span', '', main) : main);
    tile.querySelector('[data-health-body]').replaceChildren.apply(tile.querySelector('[data-health-body]'), bodyNodes.filter(Boolean));
  }

  function cell(label, text, cls) {
    var td = el('td', cls || '', text);
    td.setAttribute('data-label', label);
    return td;
  }
  function renderProcesses(list) {
    var wrap = panel.querySelector('[data-health-processes-wrap]');
    var body = panel.querySelector('[data-health-processes]');
    if (!wrap || !body) return;
    wrap.classList.toggle('hidden', !list.length);
    body.replaceChildren.apply(body, list.map(function (p) {
      var tr = el('tr');
      var status = el('td', 'health-proc-status cell-status');
      status.setAttribute('data-label', 'Status');
      status.setAttribute('data-status', p.status === 'online' ? 'ok' : 'down');
      status.textContent = p.status === 'online' ? 'Online' : p.status.charAt(0).toUpperCase() + p.status.slice(1);
      tr.appendChild(cell('Process', p.name, 'health-proc-name cell-primary'));
      tr.appendChild(status);
      tr.appendChild(cell('Memory', bytes(p.memoryBytes), 'text-right'));
      tr.appendChild(cell('CPU', p.cpu + '%', 'text-right'));
      tr.appendChild(cell('Uptime', duration(p.uptimeSec), 'text-right'));
      tr.appendChild(cell('Restarts', num(p.restarts), 'text-right'));
      return tr;
    }));
  }

  // ── Render ────────────────────────────────────────────────────────
  function render(r) {
    var overall = panel.querySelector('[data-health-overall]');
    overall.setAttribute('data-status', r.overall);
    panel.querySelector('[data-health-overall-text]').textContent = OVERALL_TEXT[r.overall] || r.overall;
    if (checkedEl) checkedEl.textContent = 'Checked ' + time(r.generatedAt);

    // Application
    var a = r.app;
    var online = a.processes.filter(function (p) { return p.status === 'online'; }).length;
    var restarts = a.processes.reduce(function (n, p) { return n + (Number(p.restarts) || 0); }, 0);
    setTile('app', a.status,
      a.processes.length ? online + ' of ' + a.processes.length + ' processes online' : 'Running',
      [line('Version', 'v' + a.version), line('Runtime', 'Node ' + a.nodeVersion), line('Uptime', duration(a.uptimeSec)),
        line('Event loop', a.eventLoopLagMs.mean + ' ms · p99 ' + a.eventLoopLagMs.p99 + ' ms'),
        a.processes.length ? line('Restarts', num(restarts)) : null]);
    renderProcesses(a.processes);

    // Server
    var s = r.server;
    setTile('server', s.status, s.hostname,
      [meter('CPU load', s.cpu.loadPct, '5-minute average · ' + s.cpu.cores + ' cores'),
        meter('Memory', s.memory.pct, bytes(s.memory.usedBytes) + ' of ' + bytes(s.memory.totalBytes)),
        s.disk ? meter('Disk', s.disk.pct, bytes(s.disk.freeBytes) + ' free') : line('Disk', 'Unavailable'),
        s.disk && s.disk.inodesPct !== null ? line('Inodes used', s.disk.inodesPct + '%' + (s.disk.writable ? '' : ' · not writable'), s.disk.writable ? '' : 'is-bad') : null,
        line('Server uptime', duration(s.uptimeSec))]);

    // Database
    var d = r.database;
    setTile('database', d.status, d.latencyMs !== null ? d.latencyMs + ' ms response' : 'Unreachable',
      d.error ? [line('Error', d.error, 'is-bad')] : [
        line('Connections', d.connections ? d.connections.used + ' / ' + d.connections.max : '–'),
        line('App pool', d.pool.total + ' open · ' + d.pool.idle + ' idle' + (d.pool.waiting ? ' · ' + d.pool.waiting + ' waiting' : '')),
        line('Database size', bytes(d.sizeBytes)),
        line('Version', d.version ? d.version.replace(/\s*\(.*$/, '').replace(/^PostgreSQL\s+/i, 'Postgres ') : '–'),
      ]);

    // Background jobs
    var q = r.queue;
    setTile('queue', q.status, num(q.pending) + ' waiting · ' + num(q.running) + ' running',
      [line('Failed, last 24 h', num(q.failed24h), q.failed24h ? 'is-warn' : ''),
        q.failedTotal > q.failed24h ? line('Failed, all time', num(q.failedTotal)) : null,
        line('Oldest waiting', q.oldestPendingSec === null ? 'None' : duration(q.oldestPendingSec)),
        line('Scheduler last ran', q.schedulerLastTickSec === null ? 'Never ran' : duration(q.schedulerLastTickSec) + ' ago', q.schedulerLastTickSec === null || q.schedulerLastTickSec > 300 ? 'is-bad' : '')]);

    // Storage
    var st = r.storage;
    setTile('storage', st.status, st.bytes === null ? 'Unavailable' : bytes(st.bytes) + ' used',
      st.error ? [line(st.label, st.error, 'is-bad')] : [
        line('Provider', st.label.replace(/\s*\(.*$/, '')),
        /\((.+)\)/.test(st.label) ? line(st.provider === 'r2' ? 'Bucket' : 'Path', st.label.match(/\((.+)\)/)[1]) : null,
        line('Files', (st.objects === null ? '–' : num(st.objects)) + (st.truncated ? '+ (partial)' : '')),
        st.checkedAt ? line('Measured', time(st.checkedAt)) : null,
      ]);

    // Integrations
    var list = panel.querySelector('[data-health-integrations]');
    var order = { down: 0, warn: 1, ok: 2, off: 3 };
    var items = r.integrations.slice().sort(function (x, y) { return order[x.status] - order[y.status]; });
    list.replaceChildren.apply(list, items.map(function (i) {
      var li = el('li', 'health-int');
      li.setAttribute('data-status', i.status);
      var head = el('div', 'health-int-head');
      head.appendChild(el('span', 'health-int-name', i.name));
      head.appendChild(el('span', 'health-tile-status', STATUS_TEXT[i.status] || i.status));
      li.appendChild(head);
      li.appendChild(el('div', 'health-int-summary', i.summary));
      if (i.detail) li.appendChild(el('div', 'health-int-detail', i.detail));
      if (i.live) li.title = 'Live check' + (i.checkedAt ? ' at ' + time(i.checkedAt) : '') + ' (cached up to 5 minutes)';
      return li;
    }));

    panel.setAttribute('aria-busy', 'false');
  }

  // ── Load ──────────────────────────────────────────────────────────
  var loading = false;
  function load(force) {
    if (loading) return;
    loading = true;
    panel.setAttribute('aria-busy', 'true');
    if (refreshBtn) refreshBtn.classList.add('is-spinning');
    fetch(endpoint + (force ? '?refresh=1' : ''), { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
      .then(function (res) { return res.json(); })
      .then(function (data) {
        if (!data || !data.success) throw new Error((data && data.message) || 'Health check failed.');
        errorEl.classList.add('hidden');
        render(data.report);
      })
      .catch(function (err) {
        errorEl.textContent = 'Could not load the health overview: ' + (err && err.message ? err.message : 'network error');
        errorEl.classList.remove('hidden');
        panel.setAttribute('aria-busy', 'false');
      })
      .finally(function () {
        loading = false;
        if (refreshBtn) refreshBtn.classList.remove('is-spinning');
      });
  }

  if (refreshBtn) refreshBtn.addEventListener('click', function () { load(true); });
  setInterval(function () { if (!document.hidden) load(false); }, 60000);
  load(false);
})();
