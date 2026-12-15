/**
 * ══════════════════════════════════════════════════════════════════════
 * Project Detail - Comprehensive Interactive Gantt Chart Controller
 * Features:
 *  - Day / Week / Month / Quarter zoom levels + Fit & Today navigation
 *  - Project summary bracket bar + color-coded task bars & milestones
 *  - Direct drag-to-reschedule and left/right edge duration resizing
 *  - Orthogonal SVG dependency arrows with overlap conflict detection
 *  - Live filtering by status, assignee, and search + click-to-edit modal
 * Strictly DOM-safe: zero innerHTML, outerHTML, or insertAdjacentHTML.
 * ══════════════════════════════════════════════════════════════════════
 */

(function () {
  'use strict';

  var DAY_MS = 86400000;
  var ROW_HEIGHT = 44;
  var SVG_NS = 'http://www.w3.org/2000/svg';

  var ZOOM_CONFIG = {
    day: { pxPerDay: 40, label: 'Day' },
    week: { pxPerDay: 18, label: 'Week' },
    month: { pxPerDay: 7.5, label: 'Month' },
    quarter: { pxPerDay: 3.4, label: 'Quarter' },
  };

  var STATUS_LABELS = {
    TODO: 'To do',
    IN_PROGRESS: 'In progress',
    IN_REVIEW: 'In review',
    COMPLETED: 'Completed',
    BLOCKED: 'Blocked',
  };

  var SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var WEEKDAY_INITIALS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

  function toStartOfDay(val) {
    if (!val) return null;
    var d = val instanceof Date ? new Date(val.getTime()) : new Date(val);
    if (isNaN(d.getTime())) return null;
    return new Date(d.getFullYear(), d.getMonth(), d.getDate());
  }

  function addDays(dateObj, delta) {
    return new Date(dateObj.getFullYear(), dateObj.getMonth(), dateObj.getDate() + delta);
  }

  function diffDays(a, b) {
    var ua = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
    var ub = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
    return Math.round((ub - ua) / DAY_MS);
  }

  function toIsoDate(d) {
    if (!d) return '';
    return (
      d.getFullYear() +
      '-' +
      String(d.getMonth() + 1).padStart(2, '0') +
      '-' +
      String(d.getDate()).padStart(2, '0')
    );
  }

  function fmtShort(d) {
    if (!d) return '—';
    return d.getDate() + ' ' + SHORT_MONTHS[d.getMonth()] + ' ' + d.getFullYear();
  }

  function fmtCompact(d) {
    if (!d) return '—';
    return d.getDate() + ' ' + SHORT_MONTHS[d.getMonth()];
  }

  function notify(msg, type) {
    if (window.PlatformUI && window.PlatformUI.toast) {
      window.PlatformUI.toast(msg, type || 'info');
    }
  }

  function createSvgEl(tag, attrs) {
    var el = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        el.setAttribute(k, String(attrs[k]));
      });
    }
    return el;
  }

  function initProjectGantt() {
    var root = document.getElementById('projectGanttSection');
    var dataEl = document.getElementById('projectGanttData');
    var mount = document.getElementById('projectGanttMount');
    if (!root || !dataEl || !mount) return;

    var payload;
    try {
      payload = JSON.parse(dataEl.getAttribute('data-json') || '{}');
    } catch (_err) {
      return;
    }

    var project = payload.project || {};
    var canEdit = Boolean(payload.canEdit);
    var today = toStartOfDay(new Date());
    var todayIso = toIsoDate(today);

    var state = {
      zoom: 'week',
      statusFilter: 'ALL',
      assigneeFilter: 'ALL',
      search: '',
      showDeps: true,
      tasks: Array.isArray(payload.tasks) ? payload.tasks.map(normalizeTask) : [],
      timelineStart: null,
      timelineEnd: null,
      totalDays: 30,
      pxPerDay: ZOOM_CONFIG.week.pxPerDay,
    };

    var projStart = toStartOfDay(project.startDate);
    var projEnd = toStartOfDay(project.endDate);

    function normalizeTask(raw) {
      var explicitStart = toStartOfDay(raw.startDate);
      var explicitDue = toStartOfDay(raw.dueDate);
      var createdDay = toStartOfDay(raw.createdAt);
      var estDays = raw.estimatedHours ? Math.max(1, Math.min(30, Math.ceil(Number(raw.estimatedHours) / 8))) : 3;

      var effStart = explicitStart;
      var effEnd = explicitDue;
      var isInferred = false;
      var isUnscheduled = false;

      if (explicitStart && explicitDue) {
        if (effEnd < effStart) effEnd = effStart;
      } else if (explicitDue && !explicitStart) {
        // Infer a realistic start date so legacy due-date-only tasks display clean bars
        if (projStart && projStart <= explicitDue && diffDays(projStart, explicitDue) <= 30) {
          effStart = projStart;
        } else if (createdDay && createdDay <= explicitDue && diffDays(createdDay, explicitDue) <= 21) {
          effStart = createdDay;
        } else {
          effStart = addDays(explicitDue, -(estDays - 1));
        }
        isInferred = true;
      } else if (explicitStart && !explicitDue) {
        effEnd = addDays(explicitStart, estDays - 1);
        isInferred = true;
      } else {
        isUnscheduled = true;
      }

      var progress = raw.progressPct != null ? Number(raw.progressPct) : 0;
      if (raw.status === 'COMPLETED') progress = 100;
      else if (progress === 0 && raw.status === 'IN_PROGRESS') progress = 35;
      else if (progress === 0 && raw.status === 'IN_REVIEW') progress = 80;

      return {
        id: raw.id,
        title: raw.title || 'Untitled Task',
        description: raw.description || '',
        status: raw.status || 'TODO',
        priority: raw.priority || 'MEDIUM',
        assigneeId: raw.assigneeId || '',
        assigneeName: raw.assigneeName || 'Unassigned',
        assigneeInitials: raw.assigneeInitials || '',
        explicitStart: explicitStart,
        explicitDue: explicitDue,
        start: effStart,
        end: effEnd,
        isInferred: isInferred,
        isUnscheduled: isUnscheduled,
        progressPct: Math.max(0, Math.min(100, Math.round(progress))),
        dependsOnTaskId: raw.dependsOnTaskId || null,
        estimatedHours: raw.estimatedHours != null ? Number(raw.estimatedHours) : null,
        actualHours: raw.actualHours != null ? Number(raw.actualHours) : null,
        editAction: raw.editAction || ('/projects/' + project.id + '/tasks/' + raw.id + '/edit'),
      };
    }

    function isTaskOverdue(t) {
      if (t.status === 'COMPLETED' || !t.end) return false;
      return toIsoDate(t.end) < todayIso;
    }

    function getFilteredTasks() {
      var q = state.search.trim().toLowerCase();
      return state.tasks
        .filter(function (t) {
          if (state.statusFilter === 'ACTIVE' && t.status === 'COMPLETED') return false;
          if (state.statusFilter === 'COMPLETED' && t.status !== 'COMPLETED') return false;
          if (state.statusFilter === 'OVERDUE' && !isTaskOverdue(t)) return false;
          if (state.statusFilter === 'BLOCKED' && t.status !== 'BLOCKED') return false;
          if (state.assigneeFilter !== 'ALL') {
            if (state.assigneeFilter === 'UNASSIGNED' && t.assigneeId) return false;
            if (state.assigneeFilter !== 'UNASSIGNED' && t.assigneeId !== state.assigneeFilter) return false;
          }
          if (q) {
            var statusLbl = STATUS_LABELS[t.status] || t.status || '';
            var blob = (t.title + ' ' + t.assigneeName + ' ' + t.description + ' ' + t.priority + ' ' + statusLbl).toLowerCase();
            if (blob.indexOf(q) === -1) return false;
          }
          return true;
        })
        .sort(function (a, b) {
          if (a.isUnscheduled && !b.isUnscheduled) return 1;
          if (!a.isUnscheduled && b.isUnscheduled) return -1;
          if (a.start && b.start) {
            var d = a.start.getTime() - b.start.getTime();
            if (d !== 0) return d;
          }
          return a.title.localeCompare(b.title);
        });
    }

    function computeTimelineBounds(visibleTasks) {
      var minD = projStart ? new Date(projStart.getTime()) : null;
      var maxD = projEnd ? new Date(projEnd.getTime()) : null;

      visibleTasks.forEach(function (t) {
        if (t.start && (!minD || t.start < minD)) minD = new Date(t.start.getTime());
        if (t.end && (!maxD || t.end > maxD)) maxD = new Date(t.end.getTime());
      });

      if (!minD) minD = addDays(today, -7);
      if (!maxD) maxD = addDays(today, 21);

      // Include today if reasonably close (within 60 days) so Today line is immediately helpful
      if (Math.abs(diffDays(today, minD)) <= 60 && today < minD) minD = new Date(today.getTime());
      if (Math.abs(diffDays(maxD, today)) <= 60 && today > maxD) maxD = new Date(today.getTime());

      var padBefore = state.zoom === 'day' ? 5 : state.zoom === 'week' ? 10 : 20;
      var padAfter = state.zoom === 'day' ? 10 : state.zoom === 'week' ? 18 : 35;

      var start = addDays(minD, -padBefore);
      var end = addDays(maxD, padAfter);
      var minSpan = state.zoom === 'day' ? 28 : state.zoom === 'week' ? 56 : state.zoom === 'month' ? 140 : 270;
      if (diffDays(start, end) < minSpan) {
        end = addDays(start, minSpan);
      }

      state.timelineStart = start;
      state.timelineEnd = end;
      state.totalDays = Math.max(1, diffDays(start, end) + 1);
      state.pxPerDay = ZOOM_CONFIG[state.zoom].pxPerDay;
    }

    function dateToX(d) {
      return diffDays(state.timelineStart, d) * state.pxPerDay;
    }

    function getProjectSummarySpan(allTasks) {
      var s = projStart;
      var e = projEnd;
      allTasks.forEach(function (t) {
        if (t.start && (!s || t.start < s)) s = t.start;
        if (t.end && (!e || t.end > e)) e = t.end;
      });
      if (!s || !e) return null;
      return { start: s, end: e < s ? s : e };
    }

    // Create shared hover tooltip & drag badge once
    var tooltipEl = document.createElement('div');
    tooltipEl.className = 'gantt-tooltip';
    document.body.appendChild(tooltipEl);

    var dragBadgeEl = document.createElement('div');
    dragBadgeEl.className = 'gantt-drag-badge hidden';
    document.body.appendChild(dragBadgeEl);

    function showTooltip(ev, task, taskById) {
      var nodes = [];
      var titleDiv = document.createElement('div');
      titleDiv.className = 'gantt-tooltip-title';
      titleDiv.textContent = task.title;
      nodes.push(titleDiv);

      function addRow(label, value) {
        var row = document.createElement('div');
        row.className = 'gantt-tooltip-row';
        var l = document.createElement('span');
        l.textContent = label;
        var v = document.createElement('strong');
        v.textContent = value;
        row.appendChild(l);
        row.appendChild(v);
        nodes.push(row);
      }

      addRow('Status', (STATUS_LABELS[task.status] || task.status) + (isTaskOverdue(task) ? ' (Overdue)' : ''));
      addRow('Assignee', task.assigneeName);
      if (task.start && task.end) {
        var dur = diffDays(task.start, task.end) + 1;
        addRow('Schedule', fmtCompact(task.start) + ' – ' + fmtShort(task.end));
        addRow('Duration', dur + (dur === 1 ? ' day (Milestone)' : ' days') + (task.isInferred ? ' · est.' : ''));
      }
      addRow('Progress', task.progressPct + '%');
      if (task.estimatedHours != null || task.actualHours != null) {
        addRow('Hours', (task.actualHours || 0) + 'h / ' + (task.estimatedHours || 0) + 'h est.');
      }
      if (task.dependsOnTaskId && taskById[task.dependsOnTaskId]) {
        var pred = taskById[task.dependsOnTaskId];
        addRow('Depends on', pred.title);
        if (pred.end && task.start && task.start < pred.end) {
          var warn = document.createElement('div');
          warn.className = 'gantt-tooltip-conflict';
          warn.textContent = 'Schedule conflict: starts before predecessor finishes (' + fmtCompact(pred.end) + ')';
          nodes.push(warn);
        }
      }

      var hint = document.createElement('div');
      hint.className = 'gantt-tooltip-hint';
      hint.textContent = canEdit ? 'Drag bar to reschedule · drag edges to resize · click to edit' : 'Click to view task details';
      nodes.push(hint);

      tooltipEl.replaceChildren.apply(tooltipEl, nodes);
      tooltipEl.classList.add('is-visible');
      positionTooltip(ev);
    }

    function positionTooltip(ev) {
      var pad = 14;
      var tw = tooltipEl.offsetWidth || 260;
      var th = tooltipEl.offsetHeight || 140;
      var x = ev.clientX + pad;
      var y = ev.clientY + pad;
      if (x + tw > window.innerWidth - 10) x = Math.max(10, ev.clientX - tw - pad);
      if (y + th > window.innerHeight - 10) y = Math.max(10, ev.clientY - th - pad);
      tooltipEl.style.left = x + 'px';
      tooltipEl.style.top = y + 'px';
    }

    function hideTooltip() {
      tooltipEl.classList.remove('is-visible');
    }

    function openEditModalForTask(task) {
      // Reuse the existing Edit Task button in the DOM if present so all listeners stay unified
      var existingBtn = document.querySelector('.btn-edit-task[data-task-id="' + task.id + '"]');
      if (existingBtn) {
        // Keep data attributes synced with any live Gantt drag changes
        existingBtn.setAttribute('data-task-start-date', task.explicitStart ? toIsoDate(task.explicitStart) : (task.start ? toIsoDate(task.start) : ''));
        existingBtn.setAttribute('data-task-due-date', task.explicitDue ? toIsoDate(task.explicitDue) : (task.end ? toIsoDate(task.end) : ''));
        existingBtn.setAttribute('data-task-progress-pct', String(task.progressPct));
        existingBtn.setAttribute('data-task-depends-on', task.dependsOnTaskId || '');
        existingBtn.click();
      }
    }

    async function persistTaskSchedule(task, nextStart, nextEnd) {
      var prevStart = task.start;
      var prevEnd = task.end;
      var prevExpStart = task.explicitStart;
      var prevExpEnd = task.explicitDue;
      var prevInferred = task.isInferred;
      var prevUnscheduled = task.isUnscheduled;

      task.start = nextStart;
      task.end = nextEnd;
      task.explicitStart = nextStart;
      task.explicitDue = nextEnd;
      task.isInferred = false;
      task.isUnscheduled = false;
      task.isSaving = true;
      render();

      try {
        var res = await fetch('/projects/' + encodeURIComponent(project.id) + '/tasks/' + encodeURIComponent(task.id) + '/schedule', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            startDate: toIsoDate(nextStart),
            dueDate: toIsoDate(nextEnd),
          }),
        });
        var data = await res.json();
        if (!res.ok || !data.success) {
          throw new Error((data && data.error) || 'Could not save task schedule.');
        }
        task.isSaving = false;
        render();
        notify('Scheduled "' + task.title + '": ' + fmtCompact(nextStart) + ' – ' + fmtShort(nextEnd), 'success');
      } catch (err) {
        task.isSaving = false;
        // Rollback optimistic update on failure
        task.start = prevStart;
        task.end = prevEnd;
        task.explicitStart = prevExpStart;
        task.explicitDue = prevExpEnd;
        task.isInferred = prevInferred;
        task.isUnscheduled = prevUnscheduled;
        render();
        notify((err && err.message) || 'Failed to update schedule.', 'error');
      }
    }

    function updateHealthStrip(visibleTasks, taskById) {
      var statsEl = document.getElementById('ganttHealthStats');
      if (!statsEl) return;
      var total = state.tasks.length;
      var done = state.tasks.filter(function (t) { return t.status === 'COMPLETED'; }).length;
      var overdue = state.tasks.filter(isTaskOverdue).length;
      var unscheduled = state.tasks.filter(function (t) { return t.isUnscheduled; }).length;
      var conflicts = 0;
      state.tasks.forEach(function (t) {
        if (t.dependsOnTaskId && taskById[t.dependsOnTaskId]) {
          var pred = taskById[t.dependsOnTaskId];
          if (pred.end && t.start && t.start < pred.end) conflicts++;
        }
      });

      var summarySpan = getProjectSummarySpan(state.tasks);
      var nodes = [];

      function addChip(iconCls, text, toneCls) {
        var span = document.createElement('span');
        span.className = 'gantt-health-chip' + (toneCls ? ' ' + toneCls : '');
        var ic = document.createElement('i');
        ic.className = iconCls;
        var txt = document.createElement('span');
        txt.textContent = text;
        span.appendChild(ic);
        span.appendChild(txt);
        nodes.push(span);
      }

      if (summarySpan) {
        var spanDays = diffDays(summarySpan.start, summarySpan.end) + 1;
        addChip('uil uil-calendar-alt', fmtCompact(summarySpan.start) + ' – ' + fmtShort(summarySpan.end) + ' (' + spanDays + 'd)');
      }
      var pct = total > 0 ? Math.round((done / total) * 100) : 0;
      addChip('uil uil-check-circle', done + '/' + total + ' completed (' + pct + '%)');
      if (overdue > 0) addChip('uil uil-exclamation-triangle', overdue + ' overdue', 'is-danger');
      if (conflicts > 0) addChip('uil uil-link-broken', conflicts + (conflicts === 1 ? ' dependency conflict' : ' dependency conflicts'), 'is-danger');
      if (unscheduled > 0) addChip('uil uil-clock', unscheduled + ' unscheduled', 'is-warning');
      if (visibleTasks.length !== total) {
        addChip('uil uil-filter', 'Showing ' + visibleTasks.length + ' of ' + total);
      }

      statsEl.replaceChildren.apply(statsEl, nodes);
    }

    function buildTimeHeader(canvasWidth) {
      var header = document.createElement('div');
      header.className = 'gantt-time-header';
      header.style.width = canvasWidth + 'px';

      var topTier = document.createElement('div');
      topTier.className = 'gantt-time-tier-top';
      var bottomTier = document.createElement('div');
      bottomTier.className = 'gantt-time-tier-bottom';

      var start = state.timelineStart;
      var end = state.timelineEnd;

      // Top tier: Months (for day/week/month zoom) or Years (for quarter zoom)
      if (state.zoom === 'quarter') {
        var curYear = start.getFullYear();
        var endYear = end.getFullYear();
        for (var yr = curYear; yr <= endYear; yr++) {
          var yStart = new Date(yr, 0, 1);
          var yEnd = new Date(yr, 11, 31);
          var clampedS = yStart < start ? start : yStart;
          var clampedE = yEnd > end ? end : yEnd;
          var x = dateToX(clampedS);
          var w = (diffDays(clampedS, clampedE) + 1) * state.pxPerDay;
          var yc = document.createElement('div');
          yc.className = 'gantt-tier-cell';
          yc.style.left = x + 'px';
          yc.style.width = w + 'px';
          yc.textContent = String(yr);
          topTier.appendChild(yc);
        }
      } else {
        var mCursor = new Date(start.getFullYear(), start.getMonth(), 1);
        while (mCursor <= end) {
          var mNext = new Date(mCursor.getFullYear(), mCursor.getMonth() + 1, 0);
          var cStart = mCursor < start ? start : mCursor;
          var cEnd = mNext > end ? end : mNext;
          var mx = dateToX(cStart);
          var mw = (diffDays(cStart, cEnd) + 1) * state.pxPerDay;
          var mc = document.createElement('div');
          mc.className = 'gantt-tier-cell';
          mc.style.left = mx + 'px';
          mc.style.width = mw + 'px';
          mc.textContent = SHORT_MONTHS[mCursor.getMonth()] + ' ' + mCursor.getFullYear();
          topTier.appendChild(mc);
          mCursor = new Date(mCursor.getFullYear(), mCursor.getMonth() + 1, 1);
        }
      }

      // Bottom tier & vertical gridlines metadata
      var gridCols = [];
      if (state.zoom === 'day') {
        for (var i = 0; i < state.totalDays; i++) {
          var d = addDays(start, i);
          var xPos = i * state.pxPerDay;
          var isWknd = d.getDay() === 0 || d.getDay() === 6;
          var isTd = toIsoDate(d) === todayIso;
          var cell = document.createElement('div');
          cell.className = 'gantt-tier-cell is-sub' + (isWknd ? ' is-weekend' : '') + (isTd ? ' is-today-col' : '');
          cell.style.left = xPos + 'px';
          cell.style.width = state.pxPerDay + 'px';
          cell.textContent = d.getDate() + ' ' + WEEKDAY_INITIALS[d.getDay()];
          bottomTier.appendChild(cell);
          gridCols.push({ x: xPos, w: state.pxPerDay, isWeekend: isWknd });
        }
      } else if (state.zoom === 'week') {
        // Align to Mondays
        var wCursor = new Date(start.getTime());
        var offsetToMon = (wCursor.getDay() + 6) % 7;
        wCursor = addDays(wCursor, -offsetToMon);
        while (wCursor <= end) {
          var wEnd = addDays(wCursor, 6);
          var ws = wCursor < start ? start : wCursor;
          var we = wEnd > end ? end : wEnd;
          var wx = dateToX(ws);
          var ww = (diffDays(ws, we) + 1) * state.pxPerDay;
          var wCell = document.createElement('div');
          wCell.className = 'gantt-tier-cell is-sub';
          wCell.style.left = wx + 'px';
          wCell.style.width = ww + 'px';
          wCell.textContent = fmtCompact(wCursor);
          bottomTier.appendChild(wCell);
          gridCols.push({ x: wx, w: ww, isWeekend: false });

          // Also add weekend shading bands inside each week
          var sat = addDays(wCursor, 5);
          var sun = addDays(wCursor, 6);
          if (sat <= end && sun >= start) {
            var ss = sat < start ? start : sat;
            var se = sun > end ? end : sun;
            gridCols.push({
              x: dateToX(ss),
              w: (diffDays(ss, se) + 1) * state.pxPerDay,
              isWeekend: true,
              noBorder: true,
            });
          }
          wCursor = addDays(wCursor, 7);
        }
      } else {
        // Month / Quarter zoom: monthly sub-columns
        var subM = new Date(start.getFullYear(), start.getMonth(), 1);
        while (subM <= end) {
          var subEnd = new Date(subM.getFullYear(), subM.getMonth() + 1, 0);
          var cs = subM < start ? start : subM;
          var ce = subEnd > end ? end : subEnd;
          var sx = dateToX(cs);
          var sw = (diffDays(cs, ce) + 1) * state.pxPerDay;
          var sc = document.createElement('div');
          sc.className = 'gantt-tier-cell is-sub';
          sc.style.left = sx + 'px';
          sc.style.width = sw + 'px';
          sc.textContent = state.zoom === 'quarter' ? SHORT_MONTHS[subM.getMonth()] : ('W1–' + subEnd.getDate());
          if (state.zoom === 'month') {
            sc.textContent = SHORT_MONTHS[subM.getMonth()];
          }
          bottomTier.appendChild(sc);
          gridCols.push({ x: sx, w: sw, isWeekend: false });
          subM = new Date(subM.getFullYear(), subM.getMonth() + 1, 1);
        }
      }

      header.appendChild(topTier);
      header.appendChild(bottomTier);
      return { header: header, gridCols: gridCols };
    }

    var currentShellEl = null;

    function scrollToToday(smooth) {
      if (!currentShellEl || !state.timelineStart) return;
      var leftPaneWidth = window.innerWidth <= 768 ? 165 : 270;
      var visibleCanvasW = Math.max(200, currentShellEl.clientWidth - leftPaneWidth);
      var targetX = dateToX(today) - visibleCanvasW * 0.35;
      currentShellEl.scrollTo({
        left: Math.max(0, targetX),
        behavior: smooth ? 'smooth' : 'auto',
      });
    }

    function fitProjectWindow() {
      var span = getProjectSummarySpan(state.tasks);
      if (span) {
        var days = Math.max(1, diffDays(span.start, span.end) + 1);
        if (days <= 21) state.zoom = 'day';
        else if (days <= 90) state.zoom = 'week';
        else if (days <= 240) state.zoom = 'month';
        else state.zoom = 'quarter';
        syncZoomButtons();
      }
      render();
      if (currentShellEl && span) {
        var targetX = Math.max(0, dateToX(span.start) - 48);
        currentShellEl.scrollTo({ left: targetX, behavior: 'smooth' });
      }
    }

    function syncZoomButtons() {
      root.querySelectorAll('[data-gantt-zoom]').forEach(function (btn) {
        var active = btn.getAttribute('data-gantt-zoom') === state.zoom;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    }

    function render() {
      var visibleTasks = getFilteredTasks();
      var taskById = {};
      state.tasks.forEach(function (t) { taskById[t.id] = t; });

      updateHealthStrip(visibleTasks, taskById);

      if (state.tasks.length === 0) {
        var empty = document.createElement('div');
        empty.className = 'gantt-empty';
        var h = document.createElement('p');
        h.className = 'proj-empty-title';
        h.textContent = 'No deliverables scheduled yet';
        var sub = document.createElement('p');
        sub.className = 'proj-empty-sub';
        sub.textContent = 'Add tasks with start and due dates to build an interactive project Gantt timeline.';
        empty.appendChild(h);
        empty.appendChild(sub);
        mount.replaceChildren(empty);
        return;
      }

      computeTimelineBounds(visibleTasks);
      var canvasWidth = Math.max(640, Math.round(state.totalDays * state.pxPerDay));
      var totalRows = visibleTasks.length + 1; // Row 0 = Project Summary Bar
      var canvasHeight = totalRows * ROW_HEIGHT;

      var shell = document.createElement('div');
      shell.className = 'gantt-shell';
      currentShellEl = shell;

      // ── Left Sticky Task Column ─────────────────────────
      var leftPane = document.createElement('div');
      leftPane.className = 'gantt-left-pane';

      var leftHead = document.createElement('div');
      leftHead.className = 'gantt-left-header';
      var lhTitle = document.createElement('span');
      lhTitle.textContent = 'Task / Deliverable';
      var lhDur = document.createElement('span');
      lhDur.textContent = 'Dur.';
      leftHead.appendChild(lhTitle);
      leftHead.appendChild(lhDur);
      leftPane.appendChild(leftHead);

      // Summary Row Left
      var summarySpan = getProjectSummarySpan(state.tasks);
      var completedCount = state.tasks.filter(function (t) { return t.status === 'COMPLETED'; }).length;
      var overallPct = state.tasks.length > 0 ? Math.round((completedCount / state.tasks.length) * 100) : 0;

      var sumLeftRow = document.createElement('div');
      sumLeftRow.className = 'gantt-left-row is-summary';
      var sumMain = document.createElement('div');
      sumMain.className = 'gantt-row-main';
      var sumDot = document.createElement('span');
      sumDot.className = 'gantt-status-dot status-project';
      var sumName = document.createElement('span');
      sumName.className = 'gantt-row-title-btn';
      sumName.textContent = (project.code ? project.code + ' · ' : '') + (project.name || 'Project Summary');
      sumName.title = sumName.textContent;
      sumMain.appendChild(sumDot);
      sumMain.appendChild(sumName);

      var sumRight = document.createElement('div');
      sumRight.className = 'gantt-row-right';
      var sumDur = document.createElement('span');
      sumDur.className = 'gantt-row-duration';
      sumDur.textContent = summarySpan ? (diffDays(summarySpan.start, summarySpan.end) + 1) + 'd' : '—';
      sumRight.appendChild(sumDur);
      sumLeftRow.appendChild(sumMain);
      sumLeftRow.appendChild(sumRight);
      leftPane.appendChild(sumLeftRow);

      // ── Right Timeline Area ─────────────────────────────
      var rightPane = document.createElement('div');
      rightPane.className = 'gantt-right-pane';
      rightPane.style.width = canvasWidth + 'px';

      var headerBuilt = buildTimeHeader(canvasWidth);
      rightPane.appendChild(headerBuilt.header);

      var canvas = document.createElement('div');
      canvas.className = 'gantt-canvas';
      canvas.style.width = canvasWidth + 'px';
      canvas.style.height = canvasHeight + 'px';

      // Grid background layer
      var gridLayer = document.createElement('div');
      gridLayer.className = 'gantt-grid-layer';
      headerBuilt.gridCols.forEach(function (c) {
        var col = document.createElement('div');
        col.className = 'gantt-grid-col' + (c.isWeekend ? ' is-weekend' : '');
        col.style.left = c.x + 'px';
        col.style.width = c.w + 'px';
        if (c.noBorder) col.style.borderRight = 'none';
        gridLayer.appendChild(col);
      });
      canvas.appendChild(gridLayer);

      // Today Vertical Marker
      if (today >= state.timelineStart && today <= state.timelineEnd) {
        var todayX = dateToX(today) + state.pxPerDay * 0.5;
        var todayLine = document.createElement('div');
        todayLine.className = 'gantt-today-line';
        todayLine.style.left = todayX + 'px';
        var todayPill = document.createElement('span');
        todayPill.className = 'gantt-today-pill';
        todayPill.textContent = 'Today';
        todayLine.appendChild(todayPill);
        canvas.appendChild(todayLine);
      }

      // Rows Layer
      var rowsLayer = document.createElement('div');
      rowsLayer.className = 'gantt-rows-layer';

      // Summary Row Track (Row 0)
      var sumTrack = document.createElement('div');
      sumTrack.className = 'gantt-track-row is-summary';
      if (summarySpan) {
        var sumX = dateToX(summarySpan.start);
        var sumW = Math.max(16, (diffDays(summarySpan.start, summarySpan.end) + 1) * state.pxPerDay);
        var sumBar = document.createElement('div');
        sumBar.className = 'gantt-summary-bar';
        sumBar.style.left = sumX + 'px';
        sumBar.style.width = sumW + 'px';
        var sumFill = document.createElement('div');
        sumFill.className = 'gantt-summary-fill';
        sumFill.style.width = overallPct + '%';
        var sumLbl = document.createElement('span');
        sumLbl.className = 'gantt-summary-label';
        sumLbl.textContent = overallPct + '% complete';
        sumBar.appendChild(sumFill);
        sumBar.appendChild(sumLbl);
        sumTrack.appendChild(sumBar);
      }
      rowsLayer.appendChild(sumTrack);

      // Track bar geometry for SVG dependency arrows
      var barGeometry = {};

      visibleTasks.forEach(function (task, rowIndex) {
        var overdue = isTaskOverdue(task);
        var statusCls = 'status-' + String(task.status || 'todo').toLowerCase();

        // Left pane row
        var lRow = document.createElement('div');
        lRow.className = 'gantt-left-row';
        var main = document.createElement('div');
        main.className = 'gantt-row-main';
        var dot = document.createElement('span');
        dot.className = 'gantt-status-dot ' + (overdue ? 'status-overdue' : statusCls);
        var titleBtn = document.createElement('button');
        titleBtn.type = 'button';
        titleBtn.className = 'gantt-row-title-btn' + (task.status === 'COMPLETED' ? ' is-done' : '');
        titleBtn.textContent = task.title;
        titleBtn.title = task.title + ' (' + (STATUS_LABELS[task.status] || task.status) + ')';
        titleBtn.addEventListener('click', function () {
          openEditModalForTask(task);
        });
        main.appendChild(dot);
        main.appendChild(titleBtn);

        var rMeta = document.createElement('div');
        rMeta.className = 'gantt-row-right';
        if (task.start && task.end) {
          var durEl = document.createElement('span');
          durEl.className = 'gantt-row-duration';
          durEl.textContent = (diffDays(task.start, task.end) + 1) + 'd';
          rMeta.appendChild(durEl);
        }
        if (task.assigneeInitials) {
          var av = document.createElement('span');
          av.className = 'gantt-row-avatar';
          av.textContent = task.assigneeInitials;
          av.title = task.assigneeName;
          rMeta.appendChild(av);
        }
        lRow.appendChild(main);
        lRow.appendChild(rMeta);
        leftPane.appendChild(lRow);

        // Right track row
        var trackRow = document.createElement('div');
        trackRow.className = 'gantt-track-row';

        // Hover row pairing
        lRow.addEventListener('mouseenter', function () { trackRow.classList.add('is-hovered'); });
        lRow.addEventListener('mouseleave', function () { trackRow.classList.remove('is-hovered'); });
        trackRow.addEventListener('mouseenter', function () { lRow.classList.add('is-hovered'); });
        trackRow.addEventListener('mouseleave', function () { lRow.classList.remove('is-hovered'); });

        if (task.isUnscheduled || !task.start || !task.end) {
          var schedBtn = document.createElement('button');
          schedBtn.type = 'button';
          schedBtn.className = 'gantt-unscheduled-cta';
          var ic = document.createElement('i');
          ic.className = 'uil uil-calendar-alt';
          var sp = document.createElement('span');
          sp.textContent = canEdit ? 'Click to schedule on timeline' : 'Unscheduled';
          schedBtn.appendChild(ic);
          schedBtn.appendChild(sp);
          if (canEdit) {
            schedBtn.addEventListener('click', function () {
              var defStart = projStart || today;
              var defEnd = addDays(defStart, 3);
              persistTaskSchedule(task, defStart, defEnd);
            });
          }
          trackRow.appendChild(schedBtn);
        } else {
          var barLeft = dateToX(task.start);
          var durDays = Math.max(1, diffDays(task.start, task.end) + 1);
          var isMilestone = !task.isInferred && durDays === 1 && task.explicitStart && task.explicitDue;
          var barWidth = isMilestone ? 18 : Math.max(22, durDays * state.pxPerDay);

          barGeometry[task.id] = {
            left: barLeft,
            right: barLeft + barWidth,
            centerY: (rowIndex + 1) * ROW_HEIGHT + ROW_HEIGHT / 2,
            task: task,
          };

          var bar = document.createElement('div');
          bar.className =
            'gantt-bar ' +
            statusCls +
            (overdue ? ' is-overdue' : '') +
            (isMilestone ? ' is-milestone' : '') +
            (canEdit ? ' is-draggable' : '') +
            (task.isSaving ? ' is-saving' : '');
          bar.style.left = barLeft + 'px';
          bar.style.width = barWidth + 'px';
          bar.setAttribute('data-gantt-task-id', task.id);

          if (!isMilestone && task.progressPct > 0) {
            var prog = document.createElement('div');
            prog.className = 'gantt-bar-progress' + (task.progressPct >= 100 ? ' is-full' : '');
            prog.style.width = task.progressPct + '%';
            bar.appendChild(prog);
          }

          var insideLabel = !isMilestone && barWidth >= 88;
          if (!isMilestone) {
            var lbl = document.createElement('span');
            lbl.className = insideLabel ? 'gantt-bar-label' : 'gantt-bar-label-out';
            lbl.textContent = task.title + (task.progressPct > 0 && task.status !== 'COMPLETED' ? ' · ' + task.progressPct + '%' : '');
            bar.appendChild(lbl);
          }

          if (canEdit && !isMilestone) {
            var hStart = document.createElement('div');
            hStart.className = 'gantt-handle gantt-handle-start';
            hStart.title = 'Drag to adjust start date';
            var hEnd = document.createElement('div');
            hEnd.className = 'gantt-handle gantt-handle-end';
            hEnd.title = 'Drag to adjust due date';
            bar.appendChild(hStart);
            bar.appendChild(hEnd);
          }

          bar.addEventListener('mouseenter', function (e) {
            if (!bar.classList.contains('is-dragging')) showTooltip(e, task, taskById);
          });
          bar.addEventListener('mousemove', function (e) {
            if (!bar.classList.contains('is-dragging')) positionTooltip(e);
          });
          bar.addEventListener('mouseleave', hideTooltip);

          // Direct pointer drag / resize + click-to-edit
          bar.addEventListener('mousedown', function (e) {
            if (e.button !== 0) return;
            var mode = 'move';
            if (e.target.classList.contains('gantt-handle-start')) mode = 'resize-start';
            else if (e.target.classList.contains('gantt-handle-end')) mode = 'resize-end';

            if (!canEdit) {
              openEditModalForTask(task);
              return;
            }

            e.preventDefault();
            var originX = e.clientX;
            var origStart = new Date(task.start.getTime());
            var origEnd = new Date(task.end.getTime());
            var moved = false;
            var latestStart = origStart;
            var latestEnd = origEnd;

            function onMove(moveEv) {
              var dx = moveEv.clientX - originX;
              if (!moved && Math.abs(dx) < 5) return;
              if (!moved) {
                moved = true;
                hideTooltip();
                bar.classList.add('is-dragging');
                dragBadgeEl.classList.remove('hidden');
              }

              var deltaDays = Math.round(dx / state.pxPerDay);
              if (mode === 'move') {
                latestStart = addDays(origStart, deltaDays);
                latestEnd = addDays(origEnd, deltaDays);
              } else if (mode === 'resize-start') {
                latestStart = addDays(origStart, deltaDays);
                if (latestStart > origEnd) latestStart = new Date(origEnd.getTime());
                latestEnd = origEnd;
              } else if (mode === 'resize-end') {
                latestStart = origStart;
                latestEnd = addDays(origEnd, deltaDays);
                if (latestEnd < origStart) latestEnd = new Date(origStart.getTime());
              }

              var newLeft = dateToX(latestStart);
              var newDur = Math.max(1, diffDays(latestStart, latestEnd) + 1);
              bar.style.left = newLeft + 'px';
              if (!isMilestone) {
                bar.style.width = Math.max(22, newDur * state.pxPerDay) + 'px';
              }

              dragBadgeEl.textContent = fmtCompact(latestStart) + ' – ' + fmtShort(latestEnd) + ' (' + newDur + 'd)';
              dragBadgeEl.style.left = Math.min(window.innerWidth - 200, moveEv.clientX + 14) + 'px';
              dragBadgeEl.style.top = Math.max(10, moveEv.clientY - 34) + 'px';
            }

            function onUp() {
              document.removeEventListener('mousemove', onMove);
              document.removeEventListener('mouseup', onUp);
              bar.classList.remove('is-dragging');
              dragBadgeEl.classList.add('hidden');

              if (!moved) {
                openEditModalForTask(task);
                return;
              }
              if (toIsoDate(latestStart) !== toIsoDate(origStart) || toIsoDate(latestEnd) !== toIsoDate(origEnd)) {
                persistTaskSchedule(task, latestStart, latestEnd);
              } else {
                render();
              }
            }

            document.addEventListener('mousemove', onMove);
            document.addEventListener('mouseup', onUp);
          });

          trackRow.appendChild(bar);
          if (isMilestone) {
            var msLbl = document.createElement('span');
            msLbl.className = 'gantt-milestone-label';
            msLbl.style.left = (barLeft + 26) + 'px';
            msLbl.textContent = task.title + ' (' + fmtCompact(task.end) + ')';
            trackRow.appendChild(msLbl);
          }
        }

        rowsLayer.appendChild(trackRow);
      });

      canvas.appendChild(rowsLayer);

      // ── SVG Dependency Arrows Layer ─────────────────────
      if (state.showDeps) {
        var svg = createSvgEl('svg', {
          class: 'gantt-deps-layer',
          width: canvasWidth,
          height: canvasHeight,
          viewBox: '0 0 ' + canvasWidth + ' ' + canvasHeight,
        });

        visibleTasks.forEach(function (task) {
          if (!task.dependsOnTaskId) return;
          var from = barGeometry[task.dependsOnTaskId];
          var to = barGeometry[task.id];
          if (!from || !to) return;

          var isConflict = from.task.end && to.task.start && to.task.start < from.task.end;
          var startX = from.right;
          var startY = from.centerY;
          var endX = to.left;
          var endY = to.centerY;
          var dirY = endY >= startY ? 1 : -1;

          var pathD;
          if (endX >= startX + 14) {
            var midX = startX + Math.min(18, (endX - startX) / 2);
            pathD =
              'M ' + startX + ' ' + startY +
              ' L ' + midX + ' ' + startY +
              ' L ' + midX + ' ' + endY +
              ' L ' + (endX - 5) + ' ' + endY;
          } else {
            // Wrap around cleanly when dependent starts before or right at predecessor end
            var bendY = startY + dirY * (ROW_HEIGHT * 0.48);
            var outX = startX + 10;
            var inX = endX - 12;
            pathD =
              'M ' + startX + ' ' + startY +
              ' L ' + outX + ' ' + startY +
              ' L ' + outX + ' ' + bendY +
              ' L ' + inX + ' ' + bendY +
              ' L ' + inX + ' ' + endY +
              ' L ' + (endX - 5) + ' ' + endY;
          }

          var path = createSvgEl('path', {
            d: pathD,
            class: 'gantt-dep-path' + (isConflict ? ' is-conflict' : ''),
          });
          var arrow = createSvgEl('polygon', {
            points: (endX - 6) + ',' + (endY - 4) + ' ' + endX + ',' + endY + ' ' + (endX - 6) + ',' + (endY + 4),
            class: 'gantt-dep-arrow' + (isConflict ? ' is-conflict' : ''),
          });
          svg.appendChild(path);
          svg.appendChild(arrow);
        });

        canvas.appendChild(svg);
      }

      rightPane.appendChild(canvas);
      shell.appendChild(leftPane);
      shell.appendChild(rightPane);
      mount.replaceChildren(shell);
    }

    // Bind Controls
    root.querySelectorAll('[data-gantt-zoom]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var nextZoom = btn.getAttribute('data-gantt-zoom');
        if (!ZOOM_CONFIG[nextZoom]) return;
        state.zoom = nextZoom;
        syncZoomButtons();
        render();
        scrollToToday(false);
      });
    });

    var btnToday = document.getElementById('btnGanttToday');
    if (btnToday) btnToday.addEventListener('click', function () { scrollToToday(true); });

    var btnFit = document.getElementById('btnGanttFit');
    if (btnFit) btnFit.addEventListener('click', fitProjectWindow);

    var btnExpand = document.getElementById('btnGanttExpandTab');
    if (btnExpand) {
      btnExpand.addEventListener('click', function () {
        var ganttTabBtn = document.querySelector('.proj-tab[data-proj-tab="gantt"]');
        if (ganttTabBtn) ganttTabBtn.click();
      });
    }

    var statusSel = document.getElementById('ganttStatusFilter');
    if (statusSel) {
      statusSel.addEventListener('change', function () {
        state.statusFilter = statusSel.value || 'ALL';
        render();
      });
    }

    var assigneeSel = document.getElementById('ganttAssigneeFilter');
    if (assigneeSel) {
      assigneeSel.addEventListener('change', function () {
        state.assigneeFilter = assigneeSel.value || 'ALL';
        render();
      });
    }

    var searchInp = document.getElementById('ganttSearchInput');
    if (searchInp) {
      searchInp.addEventListener('input', function () {
        state.search = searchInp.value || '';
        render();
      });
    }

    var depsToggle = document.getElementById('btnGanttToggleDeps');
    if (depsToggle) {
      depsToggle.addEventListener('click', function () {
        state.showDeps = !state.showDeps;
        depsToggle.classList.toggle('is-active', state.showDeps);
        depsToggle.setAttribute('aria-pressed', state.showDeps ? 'true' : 'false');
        render();
      });
    }

    // ── Downloads (rendered server-side so every format is print-accurate) ──
    var exportWrap = document.getElementById('ganttExportMenu');
    var exportBtn = document.getElementById('btnGanttExport');
    if (exportWrap && exportBtn) {
      var exportMenu = exportWrap.querySelector('.dropdown-menu');
      var exportBusy = false;

      function setMenuOpen(open) {
        exportMenu.classList.toggle('active', open);
        exportBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
      }

      exportBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        setMenuOpen(!exportMenu.classList.contains('active'));
      });
      exportMenu.addEventListener('click', function (e) { e.stopPropagation(); });
      document.addEventListener('click', function () { setMenuOpen(false); });
      document.addEventListener('keydown', function (e) { if (e.key === 'Escape') setMenuOpen(false); });

      function filenameFrom(res, fallback) {
        var cd = res.headers.get('Content-Disposition') || '';
        var star = /filename\*=UTF-8''([^;]+)/i.exec(cd);
        if (star) { try { return decodeURIComponent(star[1]); } catch (_e) { /* fall through */ } }
        var plain = /filename="?([^";]+)"?/i.exec(cd);
        return plain ? plain[1] : fallback;
      }

      exportMenu.querySelectorAll('[data-gantt-export]').forEach(function (item) {
        item.addEventListener('click', async function () {
          if (exportBusy) return;
          var format = item.getAttribute('data-gantt-export');
          var params = new URLSearchParams();
          params.set('format', format);
          params.set('tz', String(new Date().getTimezoneOffset()));
          var paper = item.getAttribute('data-paper');
          if (paper) params.set('paper', paper);
          var useFilters = document.getElementById('ganttExportUseFilters');
          if (!useFilters || useFilters.checked) {
            params.set('zoom', state.zoom);
            params.set('status', state.statusFilter);
            params.set('assignee', state.assigneeFilter);
            if (state.search.trim()) params.set('q', state.search.trim());
            params.set('deps', state.showDeps ? '1' : '0');
          }

          exportBusy = true;
          setMenuOpen(false);
          exportBtn.disabled = true;
          exportBtn.classList.add('is-loading');
          notify('Preparing your ' + item.querySelector('span').textContent + ' download…', 'info');
          try {
            var res = await fetch(exportWrap.getAttribute('data-export-url') + '?' + params.toString(), {
              credentials: 'same-origin',
            });
            if (!res.ok) {
              var msg = 'Export failed. Please try again.';
              try { msg = (await res.json()).error || msg; } catch (_e) { /* not JSON */ }
              throw new Error(msg);
            }
            var blob = await res.blob();
            var url = URL.createObjectURL(blob);
            var a = document.createElement('a');
            a.href = url;
            a.download = filenameFrom(res, 'gantt-chart');
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
          } catch (err) {
            notify((err && err.message) || 'Export failed.', 'error');
          } finally {
            exportBusy = false;
            exportBtn.disabled = false;
            exportBtn.classList.remove('is-loading');
          }
        });
      });
    }

    // Initial auto-fit render
    var initialSpan = getProjectSummarySpan(state.tasks);
    if (initialSpan) {
      var days = Math.max(1, diffDays(initialSpan.start, initialSpan.end) + 1);
      if (days <= 25) state.zoom = 'day';
      else if (days <= 95) state.zoom = 'week';
      else if (days <= 240) state.zoom = 'month';
      else state.zoom = 'quarter';
      syncZoomButtons();
    }
    render();
    if (currentShellEl && initialSpan) {
      currentShellEl.scrollLeft = Math.max(0, dateToX(initialSpan.start) - 44);
    }
  }

  document.addEventListener('DOMContentLoaded', initProjectGantt);
})();
