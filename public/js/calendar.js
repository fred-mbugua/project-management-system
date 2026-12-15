/**
 * ══════════════════════════════════════════════════════════════════════
 * Operations Calendar Interactive Controller
 * Month / Week / Agenda views, dynamic range fetching, Day Inspector,
 * Custom Event CRUD, and Google Calendar / iCal integration controls.
 * Strictly DOM-safe: zero innerHTML, outerHTML, or insertAdjacentHTML.
 * ══════════════════════════════════════════════════════════════════════
 */

(function () {
  'use strict';

  var WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var WEEKDAYS_SHORT = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
  var MONTHS = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ];
  var CATEGORY_DOT_CLASS = {
    PROJECT: 'cal-dot-project',
    TASK: 'cal-dot-task',
    INVOICE: 'cal-dot-invoice',
    MAINTENANCE: 'cal-dot-maintenance',
    CUSTOM: 'cal-dot-custom',
  };

  var state = {
    view: 'month',
    cursor: new Date(),
    selectedIso: toIsoDate(new Date()),
    category: 'ALL',
    search: '',
    events: [],
    activeEvent: null,
  };

  function toIsoDate(d) {
    var y = d.getFullYear();
    var m = String(d.getMonth() + 1).padStart(2, '0');
    var day = String(d.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + day;
  }

  function parseEventDate(ev) {
    return new Date(ev.dateIso || ev.date);
  }

  function formatDisplayDate(d, includeTime) {
    if (!d || isNaN(d.getTime())) return '—';
    var opts = { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' };
    if (includeTime) {
      opts.hour = '2-digit';
      opts.minute = '2-digit';
    }
    return d.toLocaleDateString('en-GB', opts);
  }

  function typeClass(type) {
    return 'type-' + String(type || 'custom').toLowerCase();
  }

  function openModal(id) {
    var el = document.getElementById(id);
    if (el) {
      el.classList.add('active');
      document.body.style.overflow = 'hidden';
    }
  }

  function closeModal(id) {
    var el = document.getElementById(id);
    if (el) {
      el.classList.remove('active');
      if (!document.querySelector('.modal-overlay.active')) {
        document.body.style.overflow = '';
      }
    }
  }

  function notify(msg, type) {
    if (window.PlatformUI && window.PlatformUI.toast) {
      window.PlatformUI.toast(msg, type || 'info');
    }
  }

  function setLoading(isLoading) {
    var strip = document.getElementById('calLoadingStrip');
    if (strip) strip.classList.toggle('is-visible', Boolean(isLoading));
  }

  function getVisibleRange() {
    var y = state.cursor.getFullYear();
    var m = state.cursor.getMonth();
    if (state.view === 'year') {
      return {
        start: new Date(y, 0, 1, 0, 0, 0),
        end: new Date(y, 11, 31, 23, 59, 59, 999),
      };
    }
    if (state.view === 'month') {
      return {
        start: new Date(y, m, 1 - 7),
        end: new Date(y, m + 1, 7, 23, 59, 59),
      };
    }
    if (state.view === 'week') {
      var start = new Date(state.cursor);
      start.setDate(start.getDate() - start.getDay());
      var end = new Date(start);
      end.setDate(start.getDate() + 6);
      end.setHours(23, 59, 59, 999);
      return { start: start, end: end };
    }
    return {
      start: new Date(y, m - 1, 1),
      end: new Date(y, m + 3, 0, 23, 59, 59),
    };
  }

  function syncYearSelect() {
    var sel = document.getElementById('calYearSelect');
    if (!sel) return;
    var y = state.cursor.getFullYear();
    var hasOption = false;
    for (var i = 0; i < sel.options.length; i++) {
      if (Number(sel.options[i].value) === y) {
        hasOption = true;
        break;
      }
    }
    if (!hasOption) {
      var minY = Math.max(1970, y - 5);
      var maxY = Math.min(2100, y + 5);
      var opts = [];
      for (var yr = minY; yr <= maxY; yr++) {
        var opt = document.createElement('option');
        opt.value = String(yr);
        opt.textContent = String(yr);
        opts.push(opt);
      }
      sel.replaceChildren.apply(sel, opts);
    }
    sel.value = String(y);
    if (window.PlatformUI) window.PlatformUI.syncSelect(sel);
  }

  function setActiveView(viewName) {
    state.view = viewName || 'month';
    document.querySelectorAll('[data-cal-view]').forEach(function (b) {
      var active = b.getAttribute('data-cal-view') === state.view;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-selected', active ? 'true' : 'false');
    });
  }

  function jumpToYear(targetYear) {
    var yr = Math.max(1970, Math.min(2100, Number(targetYear)));
    if (isNaN(yr)) return;
    var m = state.cursor.getMonth();
    var maxDay = new Date(yr, m + 1, 0).getDate();
    var d = Math.min(state.cursor.getDate(), maxDay);
    state.cursor = new Date(yr, m, d);
    state.selectedIso = toIsoDate(state.cursor);
    syncYearSelect();
    fetchEvents();
  }

  function getFilteredEvents() {
    var q = state.search.trim().toLowerCase();
    return state.events.filter(function (ev) {
      if (state.category !== 'ALL' && ev.type !== state.category) return false;
      if (!q) return true;
      var hay = [ev.title, ev.detail, ev.clientName, ev.projectCode, ev.location]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.indexOf(q) !== -1;
    });
  }

  function updateSummaryCards(metrics) {
    if (!metrics) return;
    var ov = document.getElementById('calStatOverdue');
    var td = document.getElementById('calStatToday');
    var n7 = document.getElementById('calStatNext7');
    var mo = document.getElementById('calStatMonth');
    if (ov) {
      ov.textContent = String(metrics.overdueCount || 0);
      ov.classList.toggle('is-danger', (metrics.overdueCount || 0) > 0);
    }
    if (td) td.textContent = String(metrics.todayCount || 0);
    if (n7) n7.textContent = String(metrics.next7DaysCount || 0);
    if (mo) mo.textContent = String(metrics.thisMonthCount || 0);
  }

  async function fetchEvents() {
    setLoading(true);
    try {
      var range = getVisibleRange();
      var url =
        '/calendar/api/events?start=' +
        encodeURIComponent(range.start.toISOString()) +
        '&end=' +
        encodeURIComponent(range.end.toISOString());
      var res = await fetch(url, { headers: { Accept: 'application/json' } });
      var data = await res.json();
      if (data && data.success) {
        state.events = Array.isArray(data.events) ? data.events : [];
        if (data.metrics) updateSummaryCards(data.metrics);
        renderAll();
      }
    } catch (_err) {
      notify('Could not refresh calendar events.', 'error');
    } finally {
      setLoading(false);
    }
  }

  function updatePeriodTitle() {
    var titleEl = document.getElementById('calPeriodTitle');
    syncYearSelect();
    if (!titleEl) return;
    if (state.view === 'year') {
      titleEl.textContent = String(state.cursor.getFullYear());
      return;
    }
    if (state.view === 'week') {
      var start = new Date(state.cursor);
      start.setDate(start.getDate() - start.getDay());
      var end = new Date(start);
      end.setDate(start.getDate() + 6);
      var opts = { month: 'short', day: 'numeric' };
      titleEl.textContent =
        start.toLocaleDateString('en-US', opts) +
        ' – ' +
        end.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
      return;
    }
    titleEl.textContent = MONTHS[state.cursor.getMonth()] + ' ' + state.cursor.getFullYear();
  }

  // dayEvents (optional): every item on the same day; when there are several,
  // the modal shows a switcher so each one can be viewed without closing it.
  function openEventDetail(ev, dayEvents) {
    state.activeEvent = ev;
    renderDaySwitcher(ev, dayEvents || []);
    var titleEl = document.getElementById('eventDetailTitle');
    var catEl = document.getElementById('detailCategory');
    var dateEl = document.getElementById('detailDate');
    var descEl = document.getElementById('detailDescription');
    var googleEl = document.getElementById('detailGoogleLink');
    var outlookEl = document.getElementById('detailOutlookLink');
    var icsEl = document.getElementById('detailIcsLink');
    var openRecEl = document.getElementById('detailOpenRecordLink');
    var delBtn = document.getElementById('btnDeleteCustomEvent');

    if (titleEl) titleEl.textContent = ev.title || 'Event';
    if (catEl) catEl.textContent = ev.categoryLabel || ev.type || 'Event';
    if (dateEl) dateEl.textContent = formatDisplayDate(parseEventDate(ev), !ev.allDay);
    if (descEl) descEl.textContent = ev.detail || ev.description || 'No additional notes.';
    if (googleEl) googleEl.href = ev.googleAddUrl || '#';
    if (outlookEl) outlookEl.href = ev.outlookAddUrl || '#';
    if (icsEl) icsEl.href = ev.icsDownloadUrl || '#';
    if (openRecEl) {
      openRecEl.href = ev.link || '/calendar';
      openRecEl.classList.toggle('hidden', !ev.link || ev.link === '/calendar');
    }
    if (delBtn) {
      delBtn.classList.toggle('hidden', !(ev.type === 'CUSTOM' && ev.canDelete));
    }

    openModal('modalEventDetail');
  }

  function renderDaySwitcher(activeEv, dayEvents) {
    var wrap = document.getElementById('detailDaySwitcher');
    if (!wrap) return;
    if (dayEvents.length < 2) {
      wrap.classList.add('hidden');
      wrap.replaceChildren();
      return;
    }
    var nodes = dayEvents.map(function (item) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cal-event-chip ' + typeClass(item.type);
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', item === activeEv ? 'true' : 'false');
      if (item === activeEv) btn.classList.add('is-active');
      btn.textContent = item.shortTitle || item.title;
      btn.title = item.title;
      btn.addEventListener('click', function () {
        openEventDetail(item, dayEvents);
      });
      return btn;
    });
    wrap.replaceChildren.apply(wrap, nodes);
    wrap.classList.remove('hidden');
  }

  function renderMonthView(container, filtered) {
    var byDay = {};
    filtered.forEach(function (ev) {
      var iso = toIsoDate(parseEventDate(ev));
      if (!byDay[iso]) byDay[iso] = [];
      byDay[iso].push(ev);
    });

    var weekdaysRow = document.createElement('div');
    weekdaysRow.className = 'cal-month-weekdays';
    WEEKDAYS.forEach(function (wd) {
      var cell = document.createElement('div');
      cell.className = 'cal-weekday-cell';
      cell.textContent = wd;
      weekdaysRow.appendChild(cell);
    });

    var grid = document.createElement('div');
    grid.className = 'cal-month-grid';

    var year = state.cursor.getFullYear();
    var month = state.cursor.getMonth();
    var firstDay = new Date(year, month, 1);
    var startOffset = firstDay.getDay();
    var gridStart = new Date(year, month, 1 - startOffset);
    var todayIso = toIsoDate(new Date());

    for (var i = 0; i < 42; i++) {
      var cellDate = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
      let iso = toIsoDate(cellDate);
      let dayEvents = byDay[iso] || [];

      var cell = document.createElement('div');
      cell.className = 'cal-day-cell';
      if (cellDate.getMonth() !== month) cell.classList.add('is-outside');
      if (iso === todayIso) cell.classList.add('is-today');
      if (iso === state.selectedIso) cell.classList.add('is-selected');

      (function (capturedIso) {
        cell.addEventListener('click', function () {
          state.selectedIso = capturedIso;
          renderAll();
        });
      })(iso);

      var head = document.createElement('div');
      head.className = 'cal-day-header';
      var num = document.createElement('span');
      num.className = 'cal-day-num';
      num.textContent = String(cellDate.getDate());
      head.appendChild(num);
      cell.appendChild(head);

      var list = document.createElement('div');
      list.className = 'cal-day-events';
      var maxChips = 3;
      dayEvents.slice(0, maxChips).forEach(function (ev) {
        var chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'cal-event-chip ' + typeClass(ev.type);
        chip.textContent = ev.shortTitle || ev.title;
        chip.title = ev.title;
        chip.addEventListener('click', function (e) {
          e.stopPropagation();
          state.selectedIso = iso;
          openEventDetail(ev, dayEvents);
        });
        list.appendChild(chip);
      });

      if (dayEvents.length > maxChips) {
        var more = document.createElement('button');
        more.type = 'button';
        more.className = 'cal-more-link';
        more.textContent = '+' + (dayEvents.length - maxChips) + ' more';
        more.addEventListener('click', function (e) {
          e.stopPropagation();
          state.selectedIso = iso;
          renderAll();
        });
        list.appendChild(more);
      }

      cell.appendChild(list);
      grid.appendChild(cell);
    }

    container.replaceChildren(weekdaysRow, grid);
  }

  function renderWeekView(container, filtered) {
    var byDay = {};
    filtered.forEach(function (ev) {
      var iso = toIsoDate(parseEventDate(ev));
      if (!byDay[iso]) byDay[iso] = [];
      byDay[iso].push(ev);
    });

    var start = new Date(state.cursor);
    start.setDate(start.getDate() - start.getDay());
    var todayIso = toIsoDate(new Date());

    var grid = document.createElement('div');
    grid.className = 'cal-week-grid';

    for (var i = 0; i < 7; i++) {
      var d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
      let iso = toIsoDate(d);
      var col = document.createElement('div');
      col.className = 'cal-week-col';

      var head = document.createElement('div');
      head.className = 'cal-week-col-header' + (iso === todayIso ? ' is-today' : '');
      var wd = document.createElement('div');
      wd.className = 'text-xs text-muted font-semibold';
      wd.textContent = WEEKDAYS[d.getDay()];
      var num = document.createElement('div');
      num.className = 'text-base font-bold';
      num.textContent = String(d.getDate());
      head.appendChild(wd);
      head.appendChild(num);
      col.appendChild(head);

      var body = document.createElement('div');
      body.className = 'cal-week-col-body';
      let dayEvents = byDay[iso] || [];
      if (dayEvents.length === 0) {
        var empty = document.createElement('span');
        empty.className = 'text-xs text-muted';
        empty.textContent = 'No items';
        body.appendChild(empty);
      } else {
        dayEvents.forEach(function (ev) {
          var card = document.createElement('button');
          card.type = 'button';
          card.className = 'cal-week-card ' + typeClass(ev.type);
          var t = document.createElement('span');
          t.className = 'cal-week-card-title';
          t.textContent = ev.shortTitle || ev.title;
          var sub = document.createElement('span');
          sub.className = 'cal-week-card-sub';
          sub.textContent = ev.categoryLabel + (ev.clientName ? ' · ' + ev.clientName : '');
          card.appendChild(t);
          card.appendChild(sub);
          card.addEventListener('click', function () {
            state.selectedIso = iso;
            openEventDetail(ev, dayEvents);
          });
          body.appendChild(card);
        });
      }
      col.appendChild(body);
      grid.appendChild(col);
    }

    container.replaceChildren(grid);
  }

  function renderYearView(container, filtered) {
    var year = state.cursor.getFullYear();
    var today = new Date();
    var todayIso = toIsoDate(today);
    var byDay = {};
    var monthCounts = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    var totalInYear = 0;

    filtered.forEach(function (ev) {
      var dt = parseEventDate(ev);
      if (isNaN(dt.getTime()) || dt.getFullYear() !== year) return;
      var iso = toIsoDate(dt);
      if (!byDay[iso]) byDay[iso] = [];
      byDay[iso].push(ev);
      monthCounts[dt.getMonth()] += 1;
      totalInYear += 1;
    });

    var activeMonths = monthCounts.filter(function (c) { return c > 0; }).length;

    var summaryBar = document.createElement('div');
    summaryBar.className = 'cal-year-summary';

    var summaryLeft = document.createElement('span');
    summaryLeft.className = 'cal-year-summary-text';
    if (totalInYear === 0) {
      summaryLeft.textContent = year + ' Overview · No scheduled items match current filters';
    } else {
      summaryLeft.textContent =
        year +
        ' Overview · ' +
        totalInYear +
        (totalInYear === 1 ? ' scheduled item' : ' scheduled items') +
        ' across ' +
        activeMonths +
        (activeMonths === 1 ? ' month' : ' months');
    }

    var summaryHint = document.createElement('span');
    summaryHint.className = 'cal-year-summary-hint';
    summaryHint.textContent = 'Click a highlighted date for details · click a month to open';

    summaryBar.appendChild(summaryLeft);
    summaryBar.appendChild(summaryHint);

    var grid = document.createElement('div');
    grid.className = 'cal-year-grid';

    for (var m = 0; m < 12; m++) {
      var monthCard = document.createElement('div');
      monthCard.className = 'cal-year-month';
      if (year === today.getFullYear() && m === today.getMonth()) {
        monthCard.classList.add('is-current-month');
      }

      var head = document.createElement('div');
      head.className = 'cal-year-month-head';

      var monthBtn = document.createElement('button');
      monthBtn.type = 'button';
      monthBtn.className = 'cal-year-month-btn';
      monthBtn.title = 'Open ' + MONTHS[m] + ' ' + year;

      var monthLabel = document.createElement('span');
      monthLabel.className = 'cal-year-month-name';
      monthLabel.textContent = MONTHS[m];
      monthBtn.appendChild(monthLabel);

      if (monthCounts[m] > 0) {
        var countBadge = document.createElement('span');
        countBadge.className = 'cal-year-month-count';
        countBadge.textContent = String(monthCounts[m]);
        monthBtn.appendChild(countBadge);
      }

      (function (capturedMonth) {
        monthBtn.addEventListener('click', function () {
          var isCurrentMonth = year === today.getFullYear() && capturedMonth === today.getMonth();
          var targetDate = isCurrentMonth ? new Date(year, capturedMonth, today.getDate()) : new Date(year, capturedMonth, 1);
          state.cursor = targetDate;
          state.selectedIso = toIsoDate(targetDate);
          setActiveView('month');
          fetchEvents();
        });
      })(m);

      head.appendChild(monthBtn);
      monthCard.appendChild(head);

      var wkRow = document.createElement('div');
      wkRow.className = 'cal-year-weekdays';
      WEEKDAYS_SHORT.forEach(function (letter) {
        var wkCell = document.createElement('span');
        wkCell.className = 'cal-year-weekday';
        wkCell.textContent = letter;
        wkRow.appendChild(wkCell);
      });
      monthCard.appendChild(wkRow);

      var daysGrid = document.createElement('div');
      daysGrid.className = 'cal-year-days';

      var firstWeekday = new Date(year, m, 1).getDay();
      var daysInMonth = new Date(year, m + 1, 0).getDate();

      for (var pad = 0; pad < firstWeekday; pad++) {
        var spacer = document.createElement('span');
        spacer.className = 'cal-year-day is-empty';
        spacer.setAttribute('aria-hidden', 'true');
        daysGrid.appendChild(spacer);
      }

      for (var day = 1; day <= daysInMonth; day++) {
        var d = new Date(year, m, day);
        var iso = toIsoDate(d);
        var dayEvents = byDay[iso] || [];

        var dayBtn = document.createElement('button');
        dayBtn.type = 'button';
        dayBtn.className = 'cal-year-day';
        dayBtn.setAttribute('data-iso', iso);
        if (iso === todayIso) dayBtn.classList.add('is-today');
        if (iso === state.selectedIso) dayBtn.classList.add('is-selected');
        if (dayEvents.length > 0) dayBtn.classList.add('has-events');

        var displayLabel = day + ' ' + MONTHS[m].slice(0, 3) + ' ' + year;
        if (dayEvents.length > 0) {
          var previewTitles = dayEvents
            .slice(0, 3)
            .map(function (ev) { return ev.shortTitle || ev.title; })
            .join(', ');
          dayBtn.title =
            displayLabel +
            ' — ' +
            dayEvents.length +
            (dayEvents.length === 1 ? ' item: ' : ' items: ') +
            previewTitles +
            (dayEvents.length > 3 ? ' (+' + (dayEvents.length - 3) + ' more)' : '');
        } else {
          dayBtn.title = displayLabel;
        }

        var numSpan = document.createElement('span');
        numSpan.className = 'cal-year-day-num';
        numSpan.textContent = String(day);
        dayBtn.appendChild(numSpan);

        if (dayEvents.length > 0) {
          var dotsWrap = document.createElement('span');
          dotsWrap.className = 'cal-year-dots';
          dotsWrap.setAttribute('aria-hidden', 'true');
          var seenTypes = {};
          var dotTypes = [];
          dayEvents.forEach(function (ev) {
            var t = ev.type || 'CUSTOM';
            if (!seenTypes[t]) {
              seenTypes[t] = true;
              dotTypes.push(t);
            }
          });
          dotTypes.slice(0, 3).forEach(function (t) {
            var dot = document.createElement('span');
            dot.className = 'cal-year-dot ' + (CATEGORY_DOT_CLASS[t] || 'cal-dot-custom');
            dotsWrap.appendChild(dot);
          });
          dayBtn.appendChild(dotsWrap);
        }

        (function (capturedIso, capturedMonth, capturedDay, capturedEvents) {
          dayBtn.addEventListener('click', function () {
            state.selectedIso = capturedIso;
            state.cursor = new Date(year, capturedMonth, capturedDay);
            renderAll();
            // Days with items open the same detail modal as the month view.
            if (capturedEvents.length > 0) openEventDetail(capturedEvents[0], capturedEvents);
          });
          // Double-click jumps to the month view; skipped on days with items,
          // where the first click already opened the detail modal.
          dayBtn.addEventListener('dblclick', function () {
            if (capturedEvents.length > 0) return;
            state.selectedIso = capturedIso;
            state.cursor = new Date(year, capturedMonth, capturedDay);
            setActiveView('month');
            fetchEvents();
          });
        })(iso, m, day, dayEvents);

        daysGrid.appendChild(dayBtn);
      }

      monthCard.appendChild(daysGrid);
      grid.appendChild(monthCard);
    }

    container.replaceChildren(summaryBar, grid);
  }

  function renderAgendaView(container, filtered) {
    if (filtered.length === 0) {
      var emptyWrap = document.createElement('div');
      emptyWrap.className = 'empty-state';
      var iconWrap = document.createElement('div');
      iconWrap.className = 'empty-state-icon';
      var ic = document.createElement('i');
      ic.className = 'uil uil-calendar-slash';
      iconWrap.appendChild(ic);
      var h4 = document.createElement('h4');
      h4.className = 'empty-state-title';
      h4.textContent = 'No scheduled items match your filters';
      var p = document.createElement('p');
      p.className = 'empty-state-text';
      p.textContent = 'Try switching categories, clearing search, or navigating to another month.';
      emptyWrap.appendChild(iconWrap);
      emptyWrap.appendChild(h4);
      emptyWrap.appendChild(p);
      container.replaceChildren(emptyWrap);
      return;
    }

    var todayIso = toIsoDate(new Date());
    var list = document.createElement('div');
    list.className = 'cal-agenda-list';

    var buckets = [
      { key: 'OVERDUE', label: 'Overdue', items: [] },
      { key: 'TODAY', label: 'Today', items: [] },
      { key: 'UPCOMING', label: 'Upcoming', items: [] },
    ];

    filtered.forEach(function (ev) {
      var iso = toIsoDate(parseEventDate(ev));
      if (ev.isOverdue) buckets[0].items.push(ev);
      else if (iso === todayIso) buckets[1].items.push(ev);
      else buckets[2].items.push(ev);
    });

    buckets.forEach(function (bucket) {
      if (bucket.items.length === 0) return;
      var header = document.createElement('div');
      header.className = 'cal-agenda-group-header';
      header.textContent = bucket.label + ' (' + bucket.items.length + ')';
      list.appendChild(header);

      bucket.items.forEach(function (ev) {
        var dt = parseEventDate(ev);
        var row = document.createElement('div');
        row.className = 'cal-agenda-row';

        var left = document.createElement('div');
        left.className = 'cal-agenda-left';

        var dateBox = document.createElement('div');
        dateBox.className = 'cal-agenda-date';
        var mon = document.createElement('div');
        mon.className = 'cal-agenda-date-mon';
        var showYear = dt.getFullYear() !== new Date().getFullYear();
        mon.textContent = dt.toLocaleDateString('en-US', { month: 'short' }) + (showYear ? ' ' + String(dt.getFullYear()).slice(-2) : '');
        var day = document.createElement('div');
        day.className = 'cal-agenda-date-day';
        day.textContent = String(dt.getDate());
        dateBox.appendChild(mon);
        dateBox.appendChild(day);

        var info = document.createElement('div');
        info.className = 'cal-agenda-info';
        var titleBtn = document.createElement('button');
        titleBtn.type = 'button';
        titleBtn.className = 'cal-agenda-title';
        titleBtn.textContent = ev.title;
        titleBtn.addEventListener('click', function () {
          openEventDetail(ev);
        });
        var detail = document.createElement('div');
        detail.className = 'cal-agenda-detail';
        detail.textContent = ev.detail || ev.categoryLabel;
        info.appendChild(titleBtn);
        info.appendChild(detail);

        left.appendChild(dateBox);
        left.appendChild(info);

        var actions = document.createElement('div');
        actions.className = 'cal-agenda-actions';
        var icsBtn = document.createElement('a');
        icsBtn.href = ev.icsDownloadUrl || '#';
        icsBtn.className = 'btn btn-xs btn-secondary';
        icsBtn.title = 'Download .ics';
        var icsIcon = document.createElement('i');
        icsIcon.className = 'uil uil-import';
        icsBtn.appendChild(icsIcon);

        var viewBtn = document.createElement('a');
        viewBtn.href = ev.link || '/calendar';
        viewBtn.className = 'btn btn-xs btn-secondary';
        viewBtn.textContent = 'Open';
        actions.appendChild(icsBtn);
        if (ev.link && ev.link !== '/calendar') actions.appendChild(viewBtn);

        row.appendChild(left);
        row.appendChild(actions);
        list.appendChild(row);
      });
    });

    container.replaceChildren(list);
  }

  function renderDayInspector(filtered) {
    var titleEl = document.getElementById('calInspectorTitle');
    var subEl = document.getElementById('calInspectorSubtitle');
    var listEl = document.getElementById('calInspectorList');
    if (!listEl) return;

    var parts = state.selectedIso.split('-');
    var selDate = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    var dayEvents = filtered.filter(function (ev) {
      return toIsoDate(parseEventDate(ev)) === state.selectedIso;
    });

    if (titleEl) {
      titleEl.textContent = selDate.toLocaleDateString('en-GB', {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      });
    }
    if (subEl) {
      subEl.textContent =
        dayEvents.length === 0
          ? 'No deadlines on this date.'
          : dayEvents.length + (dayEvents.length === 1 ? ' scheduled item' : ' scheduled items');
    }

    if (dayEvents.length === 0) {
      var empty = document.createElement('p');
      empty.className = 'text-xs text-muted m-0';
      empty.textContent = 'Select another highlighted date or add a custom event for this day.';
      listEl.replaceChildren(empty);
      return;
    }

    var nodes = dayEvents.map(function (ev) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cal-inspector-item ' + typeClass(ev.type);
      btn.addEventListener('click', function () {
        openEventDetail(ev, dayEvents);
      });

      var top = document.createElement('div');
      top.className = 'cal-inspector-item-top';
      var cat = document.createElement('span');
      cat.className = 'cal-inspector-item-cat';
      cat.textContent = ev.categoryLabel;
      top.appendChild(cat);

      var title = document.createElement('span');
      title.className = 'cal-inspector-item-title';
      title.textContent = ev.shortTitle || ev.title;

      var det = document.createElement('span');
      det.className = 'cal-inspector-item-detail';
      det.textContent = ev.detail || '';

      btn.appendChild(top);
      btn.appendChild(title);
      btn.appendChild(det);
      return btn;
    });

    listEl.replaceChildren.apply(listEl, nodes);
  }

  function renderAll() {
    updatePeriodTitle();
    var container = document.getElementById('calViewContainer');
    if (!container) return;
    var filtered = getFilteredEvents();

    if (state.view === 'month') renderMonthView(container, filtered);
    else if (state.view === 'week') renderWeekView(container, filtered);
    else if (state.view === 'year') renderYearView(container, filtered);
    else renderAgendaView(container, filtered);

    renderDayInspector(filtered);
  }

  async function runGoogleSync(btn) {
    var feedback = document.getElementById('googleSyncFeedback');
    if (window.PlatformUI && btn) window.PlatformUI.setButtonLoading(btn, true, 'Syncing...');
    else if (btn) btn.disabled = true;

    try {
      var res = await fetch('/calendar/integrations/google/sync', {
        method: 'POST',
        headers: { Accept: 'application/json' },
      });
      var data = await res.json();
      notify(data.message || (data.success ? 'Google Calendar synced.' : 'Sync failed.'), data.success ? 'success' : 'error');
      if (feedback) {
        feedback.className = 'notice-banner ' + (data.success ? 'notice-banner-success' : 'notice-banner-danger');
        var p = document.createElement('p');
        p.className = 'text-xs m-0';
        p.textContent = data.message || '';
        feedback.replaceChildren(p);
      }
    } catch (_err) {
      notify('Could not reach Google Calendar sync endpoint.', 'error');
    } finally {
      if (window.PlatformUI && btn) window.PlatformUI.setButtonLoading(btn, false);
      else if (btn) btn.disabled = false;
    }
  }

  function bindEvents() {
    var prevBtn = document.getElementById('btnCalPrev');
    var nextBtn = document.getElementById('btnCalNext');
    var todayBtn = document.getElementById('btnCalToday');
    var prevYearBtn = document.getElementById('btnCalPrevYear');
    var nextYearBtn = document.getElementById('btnCalNextYear');
    var yearSelect = document.getElementById('calYearSelect');

    if (prevBtn) {
      prevBtn.addEventListener('click', function () {
        if (state.view === 'year') {
          jumpToYear(state.cursor.getFullYear() - 1);
          return;
        }
        if (state.view === 'week') state.cursor.setDate(state.cursor.getDate() - 7);
        else state.cursor = new Date(state.cursor.getFullYear(), state.cursor.getMonth() - 1, 1);
        fetchEvents();
      });
    }
    if (nextBtn) {
      nextBtn.addEventListener('click', function () {
        if (state.view === 'year') {
          jumpToYear(state.cursor.getFullYear() + 1);
          return;
        }
        if (state.view === 'week') state.cursor.setDate(state.cursor.getDate() + 7);
        else state.cursor = new Date(state.cursor.getFullYear(), state.cursor.getMonth() + 1, 1);
        fetchEvents();
      });
    }
    if (prevYearBtn) {
      prevYearBtn.addEventListener('click', function () {
        jumpToYear(state.cursor.getFullYear() - 1);
      });
    }
    if (nextYearBtn) {
      nextYearBtn.addEventListener('click', function () {
        jumpToYear(state.cursor.getFullYear() + 1);
      });
    }
    if (yearSelect) {
      yearSelect.addEventListener('change', function () {
        jumpToYear(Number(yearSelect.value));
      });
    }
    if (todayBtn) {
      todayBtn.addEventListener('click', function () {
        state.cursor = new Date();
        state.selectedIso = toIsoDate(state.cursor);
        syncYearSelect();
        fetchEvents();
      });
    }

    document.querySelectorAll('[data-cal-view]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        setActiveView(btn.getAttribute('data-cal-view') || 'month');
        fetchEvents();
      });
    });

    document.querySelectorAll('[data-cal-cat]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.category = btn.getAttribute('data-cal-cat') || 'ALL';
        document.querySelectorAll('[data-cal-cat]').forEach(function (b) {
          b.classList.toggle('is-active', b === btn);
        });
        renderAll();
      });
    });

    var searchEl = document.getElementById('calSearchInput');
    if (searchEl) {
      searchEl.addEventListener('input', function () {
        state.search = searchEl.value || '';
        renderAll();
      });
    }

    document.querySelectorAll('#btnOpenIntegrations, [data-open-integrations="true"]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        openModal('modalCalendarIntegrations');
      });
    });

    function openNewEventForDate(isoDate) {
      var dateInput = document.getElementById('evStartDate');
      if (dateInput) dateInput.value = isoDate || state.selectedIso;
      openModal('modalNewEvent');
    }

    var newEvBtn = document.getElementById('btnOpenNewEvent');
    if (newEvBtn) newEvBtn.addEventListener('click', function () { openNewEventForDate(state.selectedIso); });

    var addSelBtn = document.getElementById('btnAddOnSelectedDay');
    if (addSelBtn) addSelBtn.addEventListener('click', function () { openNewEventForDate(state.selectedIso); });

    document.querySelectorAll('[data-close-cal-modal]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        closeModal(btn.getAttribute('data-close-cal-modal'));
      });
    });

    document.querySelectorAll('.modal-overlay').forEach(function (ov) {
      ov.addEventListener('click', function (e) {
        if (e.target === ov) closeModal(ov.id);
      });
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        closeModal('modalEventDetail');
        closeModal('modalNewEvent');
        closeModal('modalCalendarIntegrations');
      }
    });

    // New Event Form Submission
    var newForm = document.getElementById('newCalendarEventForm');
    if (newForm) {
      newForm.addEventListener('submit', async function (e) {
        e.preventDefault();
        var submitBtn = document.getElementById('btnSubmitNewEvent');
        if (window.PlatformUI && submitBtn) window.PlatformUI.setButtonLoading(submitBtn, true, 'Saving...');

        try {
          var payload = {
            title: (document.getElementById('evTitle') || {}).value || '',
            eventType: (document.getElementById('evType') || {}).value || 'MEETING',
            startDate: (document.getElementById('evStartDate') || {}).value || '',
            startTime: (document.getElementById('evStartTime') || {}).value || '',
            endTime: (document.getElementById('evEndTime') || {}).value || '',
            allDay: Boolean((document.getElementById('evAllDay') || {}).checked),
            clientId: (document.getElementById('evClientId') || {}).value || '',
            projectId: (document.getElementById('evProjectId') || {}).value || '',
            location: (document.getElementById('evLocation') || {}).value || '',
            description: (document.getElementById('evDescription') || {}).value || '',
          };

          var res = await fetch('/calendar/events', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(payload),
          });
          var data = await res.json();
          if (data.success) {
            notify(data.message || 'Event added.', 'success');
            newForm.reset();
            closeModal('modalNewEvent');
            fetchEvents();
          } else {
            notify(data.message || 'Could not create event.', 'error');
          }
        } catch (_err) {
          notify('Failed to save event.', 'error');
        } finally {
          if (window.PlatformUI && submitBtn) window.PlatformUI.setButtonLoading(submitBtn, false);
        }
      });
    }

    // Delete Custom Event
    var delBtn = document.getElementById('btnDeleteCustomEvent');
    if (delBtn) {
      delBtn.addEventListener('click', async function () {
        if (!state.activeEvent || state.activeEvent.type !== 'CUSTOM') return;
        if (window.PlatformUI) window.PlatformUI.setButtonLoading(delBtn, true, 'Removing...');
        try {
          var res = await fetch('/calendar/events/' + encodeURIComponent(state.activeEvent.id) + '/delete', {
            method: 'POST',
            headers: { Accept: 'application/json' },
          });
          var data = await res.json();
          if (data.success) {
            notify('Event removed.', 'success');
            closeModal('modalEventDetail');
            fetchEvents();
          } else {
            notify(data.message || 'Could not remove event.', 'error');
          }
        } catch (_err) {
          notify('Failed to delete event.', 'error');
        } finally {
          if (window.PlatformUI) window.PlatformUI.setButtonLoading(delBtn, false);
        }
      });
    }

    // Copy iCal URL buttons
    function copyText(text, label) {
      if (!text || !navigator.clipboard) return;
      navigator.clipboard.writeText(text).then(function () {
        notify(label + ' copied to clipboard.', 'success');
      }).catch(function () {});
    }

    var copyModalBtn = document.getElementById('btnCopyIcalUrl');
    if (copyModalBtn) {
      copyModalBtn.addEventListener('click', function () {
        var inp = document.getElementById('icalFeedUrlInput');
        if (inp) copyText(inp.value, 'iCal subscription URL');
      });
    }

    var copyRailBtn = document.getElementById('btnRailCopyIcal');
    if (copyRailBtn) {
      copyRailBtn.addEventListener('click', function () {
        copyText(copyRailBtn.getAttribute('data-ical-url') || '', 'iCal subscription URL');
      });
    }

    // Rotate iCal token
    var rotateBtn = document.getElementById('btnRotateIcalToken');
    if (rotateBtn) {
      rotateBtn.addEventListener('click', async function () {
        if (window.PlatformUI) window.PlatformUI.setButtonLoading(rotateBtn, true, 'Regenerating...');
        try {
          var res = await fetch('/calendar/integrations/ical/rotate', {
            method: 'POST',
            headers: { Accept: 'application/json' },
          });
          var data = await res.json();
          if (data.success && data.icalHttpsUrl) {
            var inp = document.getElementById('icalFeedUrlInput');
            if (inp) inp.value = data.icalHttpsUrl;
            var railCopy = document.getElementById('btnRailCopyIcal');
            if (railCopy) railCopy.setAttribute('data-ical-url', data.icalHttpsUrl);
            var appleLink = document.getElementById('linkAppleCalSubscribe');
            if (appleLink && data.icalWebcalUrl) appleLink.href = data.icalWebcalUrl;
            notify(data.message || 'iCal feed URL regenerated.', 'success');
          } else {
            notify(data.message || 'Could not regenerate URL.', 'error');
          }
        } catch (_err) {
          notify('Failed to regenerate iCal feed URL.', 'error');
        } finally {
          if (window.PlatformUI) window.PlatformUI.setButtonLoading(rotateBtn, false);
        }
      });
    }

    // iCal Feed category preferences
    document.querySelectorAll('.cal-feed-pref').forEach(function (chk) {
      chk.addEventListener('change', async function () {
        var body = {};
        document.querySelectorAll('.cal-feed-pref').forEach(function (c) {
          body[c.getAttribute('data-pref')] = Boolean(c.checked);
        });
        try {
          var res = await fetch('/calendar/integrations/ical/preferences', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
          });
          var data = await res.json();
          if (data.success) notify('iCal feed preferences saved.', 'success');
        } catch (_err) {
          notify('Could not save feed preferences.', 'error');
        }
      });
    });

    // Google Calendar Sync & Disconnect
    var railSync = document.getElementById('btnRailGoogleSync');
    if (railSync) railSync.addEventListener('click', function () { runGoogleSync(railSync); });

    var modalSync = document.getElementById('btnModalGoogleSync');
    if (modalSync) modalSync.addEventListener('click', function () { runGoogleSync(modalSync); });

    var discBtn = document.getElementById('btnGoogleDisconnect');
    if (discBtn) {
      discBtn.addEventListener('click', async function () {
        if (window.PlatformUI) window.PlatformUI.setButtonLoading(discBtn, true, 'Disconnecting...');
        try {
          var res = await fetch('/calendar/integrations/google/disconnect', {
            method: 'POST',
            headers: { Accept: 'application/json' },
          });
          var data = await res.json();
          if (data.success) {
            notify('Google Calendar disconnected.', 'success');
            window.location.reload();
          }
        } catch (_err) {
          notify('Failed to disconnect Google Calendar.', 'error');
        } finally {
          if (window.PlatformUI) window.PlatformUI.setButtonLoading(discBtn, false);
        }
      });
    }
  }

  document.addEventListener('DOMContentLoaded', function () {
    bindEvents();
    fetchEvents();
  });
})();
