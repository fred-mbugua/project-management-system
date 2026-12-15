/**
 * ══════════════════════════════════════════════════════════════════════
 * PM & ERP SaaS - Platform UI Components
 * Flowbite Datepicker, Flowbite Timepicker, Searchable Dropdown Selects,
 * Global Loading States, Toasts, and Mobile Table Label Hydration
 * Strict DOM Safety: zero innerHTML / outerHTML / insertAdjacentHTML
 * ══════════════════════════════════════════════════════════════════════
 */

(function () {
  'use strict';

  function createIcon(className) {
    var icon = document.createElement('i');
    icon.className = className;
    icon.setAttribute('aria-hidden', 'true');
    return icon;
  }

  function formatDateISO(date) {
    var y = date.getFullYear();
    var m = String(date.getMonth() + 1).padStart(2, '0');
    var d = String(date.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + d;
  }

  // ──────────────────────────────────────────────
  // 1. Toast Notifications (Non-blocking UI)
  // ──────────────────────────────────────────────

  function showToast(message, type) {
    var kind = type || 'info';
    var container = document.getElementById('alertsContainer');
    if (!container) {
      container = document.createElement('div');
      container.id = 'alertsContainer';
      container.className = 'alerts-container';
      document.body.appendChild(container);
    }

    var iconMap = {
      success: 'uil uil-check-circle alert-icon',
      error: 'uil uil-times-circle alert-icon',
      warning: 'uil uil-exclamation-triangle alert-icon',
      info: 'uil uil-info-circle alert-icon',
    };

    var alertEl = document.createElement('div');
    alertEl.className = 'alert alert-' + (iconMap[kind] ? kind : 'info');
    alertEl.setAttribute('role', 'alert');

    var content = document.createElement('div');
    content.className = 'alert-content';
    content.appendChild(createIcon(iconMap[kind] || iconMap.info));

    var msgSpan = document.createElement('span');
    msgSpan.className = 'alert-message';
    msgSpan.textContent = String(message || '');
    content.appendChild(msgSpan);

    var closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'alert-close';
    closeBtn.setAttribute('aria-label', 'Close notification');
    closeBtn.appendChild(createIcon('uil uil-times'));

    function dismiss() {
      if (!alertEl.parentNode) return;
      alertEl.style.opacity = '0';
      alertEl.style.transform = 'translateX(100%)';
      setTimeout(function () {
        if (alertEl.parentNode) alertEl.remove();
      }, 240);
    }

    closeBtn.addEventListener('click', dismiss);
    alertEl.appendChild(content);
    alertEl.appendChild(closeBtn);
    container.appendChild(alertEl);

    setTimeout(dismiss, 5500);
  }

  // ──────────────────────────────────────────────
  // 2. Global Loading States (Page Bar & Buttons)
  // ──────────────────────────────────────────────

  const PageLoader = {
    bar: null,

    ensureBar: function () {
      if (this.bar) return this.bar;
      var existing = document.getElementById('pageLoadingBar');
      if (existing) {
        this.bar = existing;
        return existing;
      }
      var el = document.createElement('div');
      el.id = 'pageLoadingBar';
      el.className = 'page-loading-bar';
      el.setAttribute('aria-hidden', 'true');
      document.body.appendChild(el);
      this.bar = el;
      return el;
    },

    start: function () {
      var bar = this.ensureBar();
      bar.classList.remove('is-complete');
      void bar.offsetWidth;
      bar.classList.add('is-active');
    },

    done: function () {
      if (!this.bar) return;
      this.bar.classList.remove('is-active');
      this.bar.classList.add('is-complete');
      var self = this;
      setTimeout(function () {
        if (self.bar) self.bar.classList.remove('is-complete');
      }, 320);
    },

    init: function () {
      var self = this;

      // Navigation links trigger subtle top progress bar
      document.addEventListener('click', function (e) {
        if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        var link = e.target.closest('a[href]');
        if (!link) return;
        var href = link.getAttribute('href') || '';
        if (
          !href ||
          href.startsWith('#') ||
          href.startsWith('mailto:') ||
          href.startsWith('tel:') ||
          href.startsWith('javascript:') ||
          link.hasAttribute('download') ||
          link.getAttribute('target') === '_blank'
        ) {
          return;
        }
        try {
          var url = new URL(link.href, window.location.origin);
          if (url.origin === window.location.origin && url.href !== window.location.href) {
            self.start();
          }
        } catch (_err) {
          // ignore malformed href
        }
      });

      // Reset states when returning via browser Back/Forward cache
      window.addEventListener('pageshow', function () {
        self.done();
        document.querySelectorAll('.btn.is-loading').forEach(function (btn) {
          setButtonLoading(btn, false);
        });
      });
    },
  };

  function setButtonLoading(btn, isLoading, loadingText) {
    if (!btn) return;
    if (isLoading) {
      if (btn.classList.contains('is-loading')) return;
      var btnText = btn.querySelector('.btn-text');
      var btnLoader = btn.querySelector('.btn-loader');

      btn.classList.add('is-loading');
      btn.setAttribute('aria-busy', 'true');
      btn.disabled = true;

      if (btnText && btnLoader) {
        btnText.style.display = 'none';
        btnLoader.style.display = 'inline-flex';
      } else {
        if (!btn._savedNodes) {
          btn._savedNodes = Array.prototype.slice.call(btn.childNodes);
        }
        var spinner = createIcon('uil uil-spinner-alt btn-inline-spinner');
        var label = document.createElement('span');
        label.textContent = loadingText || (btn.textContent.trim() ? 'Processing...' : '');
        if (label.textContent) {
          btn.replaceChildren(spinner, label);
        } else {
          btn.replaceChildren(spinner);
        }
      }
    } else {
      btn.classList.remove('is-loading');
      btn.removeAttribute('aria-busy');
      btn.disabled = false;

      var t = btn.querySelector('.btn-text');
      var l = btn.querySelector('.btn-loader');
      if (t && l) {
        t.style.display = '';
        l.style.display = 'none';
      } else if (btn._savedNodes) {
        btn.replaceChildren.apply(btn, btn._savedNodes);
        delete btn._savedNodes;
      }
    }
  }

  const LoadingForms = {
    init: function () {
      var lastClickedSubmit = null;

      document.addEventListener('click', function (e) {
        var btn = e.target.closest('button[type="submit"], button:not([type]), input[type="submit"]');
        if (btn && btn.form) {
          lastClickedSubmit = btn;
        }
      });

      document.addEventListener('submit', function (e) {
        if (e.defaultPrevented) return;
        var form = e.target;
        if (!form || form.tagName !== 'FORM') return;

        // Sync any paired datetime hidden inputs before submit
        form.querySelectorAll('[data-datetime-pair]').forEach(function (pair) {
          DateTimePair.syncPair(pair);
        });

        PageLoader.start();

        var submitBtn =
          (e.submitter && form.contains(e.submitter) ? e.submitter : null) ||
          (lastClickedSubmit && form.contains(lastClickedSubmit) ? lastClickedSubmit : null) ||
          form.querySelector('button[type="submit"], input[type="submit"]');

        if (submitBtn && submitBtn.tagName === 'BUTTON') {
          var customLabel = submitBtn.getAttribute('data-loading-text') || null;
          setButtonLoading(submitBtn, true, customLabel);
          setTimeout(function () {
            setButtonLoading(submitBtn, false);
            PageLoader.done();
          }, 12000);
        }
      });

      // Loading states on redirect / OAuth links tagged with data-loading-link
      document.addEventListener('click', function (e) {
        if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        var link = e.target && e.target.closest ? e.target.closest('a[data-loading-link]') : null;
        if (!link) return;
        if (link.classList.contains('is-loading')) {
          e.preventDefault();
          return;
        }
        link.classList.add('is-loading');
        link.setAttribute('aria-busy', 'true');
        PageLoader.start();

        var customLabel = link.getAttribute('data-loading-link');
        var arrow = link.querySelector('.reg-oauth-arrow');
        if (arrow) {
          arrow.className = 'uil uil-spinner-alt btn-inline-spinner reg-oauth-arrow';
        } else if (customLabel) {
          link._savedLinkNodes = Array.prototype.slice.call(link.childNodes);
          var spinner = createIcon('uil uil-spinner-alt btn-inline-spinner');
          var lbl = document.createElement('span');
          lbl.textContent = customLabel;
          link.replaceChildren(spinner, lbl);
        }
      });

      // Reset stuck loading states when returning via browser back/forward cache
      window.addEventListener('pageshow', function () {
        PageLoader.done();
        document.querySelectorAll('button.is-loading').forEach(function (btn) {
          setButtonLoading(btn, false);
        });
        document.querySelectorAll('a[data-loading-link].is-loading').forEach(function (link) {
          link.classList.remove('is-loading');
          link.removeAttribute('aria-busy');
          var arrow = link.querySelector('.reg-oauth-arrow');
          if (arrow) {
            arrow.className = 'uil uil-angle-right reg-oauth-arrow';
          } else if (link._savedLinkNodes) {
            link.replaceChildren.apply(link, link._savedLinkNodes);
            delete link._savedLinkNodes;
          }
        });
      });
    },
  };

  // ──────────────────────────────────────────────
  // 3. Flowbite Datepicker Manager
  // ──────────────────────────────────────────────

  const DatePickerManager = {
    instances: [],
    globalListenersBound: false,

    bindGlobalListeners: function () {
      if (this.globalListenersBound) return;
      this.globalListenersBound = true;

      document.addEventListener('mousedown', function (e) {
        DatePickerManager.instances.forEach(function (entry) {
          var dp = entry.dp;
          var input = entry.input;
          if (!dp || !dp.picker || !dp.picker.active) return;
          var wrap = input.closest('.fb-datepicker-wrap');
          var pickerEl = dp.picker.element;
          var clickedInput = input.contains(e.target) || (wrap && wrap.contains(e.target));
          var clickedPicker = pickerEl && pickerEl.contains(e.target);
          if (!clickedInput && !clickedPicker) {
            dp.hide();
          }
        });
      });

      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') {
          DatePickerManager.hideAll();
        }
      });
    },

    hideAll: function (exceptDp) {
      this.instances.forEach(function (entry) {
        if (entry.dp && entry.dp !== exceptDp && entry.dp.picker && entry.dp.picker.active) {
          entry.dp.hide();
        }
      });
    },

    init: function (root) {
      if (typeof window.Datepicker === 'undefined') return;
      this.bindGlobalListeners();
      var scope = root || document;

      var inputs = scope.querySelectorAll(
        'input[type="date"], input[data-datepicker], input.flatpickr-date'
      );

      inputs.forEach(function (input) {
        DatePickerManager.enhanceInput(input);
      });

      // Quick date range presets inside .date-filter-group
      scope.querySelectorAll('.date-filter-group').forEach(function (group) {
        DatePickerManager.attachPresets(group);
      });
    },

    enhanceInput: function (input) {
      if (!input || input._flowbiteDatepicker) return;

      var initialVal = input.value || '';
      var nameOrId = (input.name || input.id || '').toLowerCase();
      var placeholder = input.getAttribute('placeholder');

      if (!placeholder || placeholder.includes('YYYY-MM-DD') || placeholder.startsWith('e.g. 202')) {
        if (nameOrId.includes('start') || nameOrId.includes('from')) {
          placeholder = 'Start date';
        } else if (nameOrId.includes('end') || nameOrId.includes('to')) {
          placeholder = 'End date';
        } else if (nameOrId.includes('due') || nameOrId.includes('valid')) {
          placeholder = 'Select due date';
        } else {
          placeholder = 'Select date';
        }
      }

      input.type = 'text';
      input.setAttribute('autocomplete', 'off');
      input.setAttribute('placeholder', placeholder);
      input.setAttribute('data-datepicker', '');
      input.value = initialVal;

      // Wrap in Flowbite icon container
      var wrap = input.closest('.fb-datepicker-wrap');
      if (!wrap) {
        wrap = document.createElement('div');
        wrap.className = 'fb-datepicker-wrap';
        input.parentNode.insertBefore(wrap, input);

        var iconWrap = document.createElement('span');
        iconWrap.className = 'fb-picker-icon';
        iconWrap.appendChild(createIcon('uil uil-calendar-alt'));
        wrap.appendChild(iconWrap);
        wrap.appendChild(input);

        if (!input.disabled && !input.readOnly) {
          var clearBtn = document.createElement('button');
          clearBtn.type = 'button';
          clearBtn.className = 'fb-picker-clear';
          clearBtn.setAttribute('aria-label', 'Clear date');
          clearBtn.setAttribute('title', 'Clear date');
          clearBtn.appendChild(createIcon('uil uil-times'));
          clearBtn.addEventListener('click', function (e) {
            e.preventDefault();
            e.stopPropagation();
            DatePickerManager.clearDate(input);
          });
          wrap.appendChild(clearBtn);
        }
      }

      var dp = new window.Datepicker(input, {
        format: 'yyyy-mm-dd',
        autohide: true,
        todayBtn: true,
        todayBtnMode: 1,
        clearBtn: true,
        todayHighlight: true,
        container: 'body',
        prevArrow: '‹',
        nextArrow: '›',
      });

      input._flowbiteDatepicker = dp;
      DatePickerManager.instances.push({ input: input, dp: dp });

      // Ensure only one calendar is open at a time
      input.addEventListener('show', function () {
        DatePickerManager.hideAll(dp);
        if (TimePickerManager && TimePickerManager.activeInstance) {
          TimePickerManager.activeInstance.close();
        }
        if (SearchableSelect && SearchableSelect.activeInstance) {
          SearchableSelect.activeInstance.close();
        }
      });

      function syncHasValue() {
        wrap.classList.toggle('has-value', Boolean(input.value && input.value.trim() !== ''));
      }
      syncHasValue();

      // Forward Flowbite changeDate to standard DOM events
      input.addEventListener('changeDate', function () {
        syncHasValue();
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      });

      input.addEventListener('input', syncHasValue);
      input.addEventListener('change', syncHasValue);
    },

    setDate: function (input, dateStr, silent) {
      if (!input) return;
      var val = dateStr ? String(dateStr).trim().slice(0, 10) : '';
      if (input._flowbiteDatepicker) {
        if (val) {
          input._flowbiteDatepicker.setDate(val, { clear: true });
        } else {
          input._flowbiteDatepicker.setDate({ clear: true });
        }
      } else {
        input.value = val;
      }
      var wrap = input.closest('.fb-datepicker-wrap');
      if (wrap) wrap.classList.toggle('has-value', Boolean(input.value && input.value.trim() !== ''));

      if (!silent) {
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }
    },

    clearDate: function (input) {
      this.setDate(input, '', false);
    },

    attachPresets: function (group) {
      if (group.hasAttribute('data-no-presets') || group.querySelector('.date-filter-presets')) return;

      var startInput = group.querySelector('input[name="startDate"]');
      var endInput = group.querySelector('input[name="endDate"]');
      if (!startInput || !endInput) return;

      var presetsContainer = document.createElement('div');
      presetsContainer.className = 'date-filter-presets';

      var presets = [
        { label: 'Today', key: 'today' },
        { label: '7D', key: '7d' },
        { label: '30D', key: '30d' },
        { label: 'This month', key: 'month' },
        { label: 'Quarter', key: 'quarter' },
        { label: 'This year', key: 'year' },
        { label: 'All', key: 'all' },
      ];

      presets.forEach(function (p) {
        var pill = document.createElement('button');
        pill.type = 'button';
        pill.className = 'preset-pill';
        pill.textContent = p.label;
        pill.setAttribute('data-preset', p.key);

        pill.addEventListener('click', function (e) {
          e.preventDefault();
          DatePickerManager.applyPreset(p.key, startInput, endInput, group);
        });

        presetsContainer.appendChild(pill);
      });

      group.appendChild(presetsContainer);
    },

    applyPreset: function (preset, startInput, endInput, group) {
      var today = new Date();
      var start = null;
      var end = null;

      if (preset === 'today') {
        start = new Date(today);
        end = new Date(today);
      } else if (preset === '7d') {
        start = new Date(today);
        start.setDate(today.getDate() - 7);
        end = new Date(today);
      } else if (preset === '30d') {
        start = new Date(today);
        start.setDate(today.getDate() - 30);
        end = new Date(today);
      } else if (preset === 'month') {
        start = new Date(today.getFullYear(), today.getMonth(), 1);
        end = new Date(today.getFullYear(), today.getMonth() + 1, 0);
      } else if (preset === 'quarter') {
        var qm = Math.floor(today.getMonth() / 3) * 3;
        start = new Date(today.getFullYear(), qm, 1);
        end = new Date(today.getFullYear(), qm + 3, 0);
      } else if (preset === 'year') {
        start = new Date(today.getFullYear(), 0, 1);
        end = new Date(today.getFullYear(), 11, 31);
      }

      if (start && end) {
        DatePickerManager.setDate(startInput, formatDateISO(start), true);
        DatePickerManager.setDate(endInput, formatDateISO(end), true);
      } else {
        DatePickerManager.setDate(startInput, '', true);
        DatePickerManager.setDate(endInput, '', true);
      }

      group.querySelectorAll('.preset-pill').forEach(function (pill) {
        pill.classList.toggle('active', pill.getAttribute('data-preset') === preset && preset !== 'all');
      });

      var form = group.closest('form');
      if (form) {
        PageLoader.start();
        form.submit();
      }
    },
  };

  // ──────────────────────────────────────────────
  // 4. Flowbite-Styled Timepicker Manager
  // ──────────────────────────────────────────────

  const TimePickerManager = {
    activeInstance: null,

    init: function (root) {
      var scope = root || document;
      var inputs = scope.querySelectorAll('input[type="time"], input[data-timepicker]');
      inputs.forEach(function (input) {
        TimePickerManager.enhanceInput(input);
      });

      if (!TimePickerManager._globalBound) {
        TimePickerManager._globalBound = true;
        document.addEventListener('click', function (e) {
          if (!TimePickerManager.activeInstance) return;
          var inst = TimePickerManager.activeInstance;
          if (!inst.popover.contains(e.target) && !inst.wrap.contains(e.target)) {
            inst.close();
          }
        });
        document.addEventListener('keydown', function (e) {
          if (e.key === 'Escape' && TimePickerManager.activeInstance) {
            TimePickerManager.activeInstance.close();
          }
        });
        window.addEventListener('resize', function () {
          if (TimePickerManager.activeInstance) {
            TimePickerManager.activeInstance.position();
          }
        });
        window.addEventListener('scroll', function () {
          if (TimePickerManager.activeInstance) {
            TimePickerManager.activeInstance.position();
          }
        }, true);
      }
    },

    enhanceInput: function (input) {
      if (!input || input._flowbiteTimepicker) return;

      var initialVal = input.value || '';
      var placeholder = input.getAttribute('placeholder') || 'Select time';

      input.type = 'text';
      input.setAttribute('autocomplete', 'off');
      input.setAttribute('placeholder', placeholder);
      input.setAttribute('data-timepicker', '');
      input.setAttribute('inputmode', 'numeric');
      input.value = initialVal;

      var wrap = input.closest('.fb-timepicker-wrap');
      if (!wrap) {
        wrap = document.createElement('div');
        wrap.className = 'fb-timepicker-wrap';
        input.parentNode.insertBefore(wrap, input);

        var iconWrap = document.createElement('span');
        iconWrap.className = 'fb-picker-icon';
        iconWrap.appendChild(createIcon('uil uil-clock'));
        wrap.appendChild(iconWrap);
        wrap.appendChild(input);

        if (!input.disabled && !input.readOnly) {
          var clearBtn = document.createElement('button');
          clearBtn.type = 'button';
          clearBtn.className = 'fb-picker-clear';
          clearBtn.setAttribute('aria-label', 'Clear time');
          clearBtn.setAttribute('title', 'Clear time');
          clearBtn.appendChild(createIcon('uil uil-times'));
          clearBtn.addEventListener('click', function (e) {
            e.preventDefault();
            e.stopPropagation();
            instance.setValue('');
          });
          wrap.appendChild(clearBtn);
        }
      }

      // Build Flowbite-styled Timepicker popover
      var popover = document.createElement('div');
      popover.className = 'fb-timepicker-popover';
      popover.setAttribute('role', 'dialog');
      popover.setAttribute('aria-label', 'Select time');

      var header = document.createElement('div');
      header.className = 'fb-timepicker-header';
      var titleSpan = document.createElement('span');
      titleSpan.textContent = 'Select time (24h)';
      header.appendChild(titleSpan);
      popover.appendChild(header);

      var customRow = document.createElement('div');
      customRow.className = 'fb-timepicker-custom-row';
      var hourInput = document.createElement('input');
      hourInput.type = 'number';
      hourInput.min = '0';
      hourInput.max = '23';
      hourInput.className = 'fb-timepicker-num';
      hourInput.setAttribute('aria-label', 'Hour');
      hourInput.placeholder = 'HH';

      var sep = document.createElement('span');
      sep.className = 'fb-timepicker-sep';
      sep.textContent = ':';

      var minInput = document.createElement('input');
      minInput.type = 'number';
      minInput.min = '0';
      minInput.max = '59';
      minInput.className = 'fb-timepicker-num';
      minInput.setAttribute('aria-label', 'Minute');
      minInput.placeholder = 'MM';

      customRow.appendChild(hourInput);
      customRow.appendChild(sep);
      customRow.appendChild(minInput);
      popover.appendChild(customRow);

      var slotsGrid = document.createElement('div');
      slotsGrid.className = 'fb-timepicker-slots';

      // Quick intervals: business hours first (08:00-18:30), then evening & early morning
      var slots = [];
      for (var h = 8; h < 20; h++) {
        slots.push(String(h).padStart(2, '0') + ':00');
        slots.push(String(h).padStart(2, '0') + ':30');
      }
      for (var h2 = 20; h2 < 24; h2++) {
        slots.push(String(h2).padStart(2, '0') + ':00');
        slots.push(String(h2).padStart(2, '0') + ':30');
      }
      for (var h3 = 0; h3 < 8; h3++) {
        slots.push(String(h3).padStart(2, '0') + ':00');
        slots.push(String(h3).padStart(2, '0') + ':30');
      }

      var slotButtons = [];
      slots.forEach(function (timeStr) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'fb-timepicker-slot';
        btn.textContent = timeStr;
        btn.setAttribute('data-time', timeStr);
        btn.addEventListener('click', function () {
          instance.setValue(timeStr);
          instance.close();
        });
        slotsGrid.appendChild(btn);
        slotButtons.push(btn);
      });
      popover.appendChild(slotsGrid);

      var footer = document.createElement('div');
      footer.className = 'fb-timepicker-footer';
      var nowBtn = document.createElement('button');
      nowBtn.type = 'button';
      nowBtn.className = 'fb-timepicker-now';
      nowBtn.textContent = 'Now';
      nowBtn.addEventListener('click', function () {
        var now = new Date();
        var hh = String(now.getHours()).padStart(2, '0');
        var mm = String(now.getMinutes()).padStart(2, '0');
        instance.setValue(hh + ':' + mm);
        instance.close();
      });

      var clrBtn = document.createElement('button');
      clrBtn.type = 'button';
      clrBtn.className = 'fb-timepicker-clear';
      clrBtn.textContent = 'Clear';
      clrBtn.addEventListener('click', function () {
        instance.setValue('');
        instance.close();
      });

      footer.appendChild(nowBtn);
      footer.appendChild(clrBtn);
      popover.appendChild(footer);

      document.body.appendChild(popover);

      function applyCustomTime() {
        var hVal = parseInt(hourInput.value, 10);
        var mVal = parseInt(minInput.value, 10);
        if (Number.isNaN(hVal)) hVal = 0;
        if (Number.isNaN(mVal)) mVal = 0;
        hVal = Math.max(0, Math.min(23, hVal));
        mVal = Math.max(0, Math.min(59, mVal));
        instance.setValue(String(hVal).padStart(2, '0') + ':' + String(mVal).padStart(2, '0'), true);
      }

      hourInput.addEventListener('change', applyCustomTime);
      minInput.addEventListener('change', applyCustomTime);

      var instance = {
        input: input,
        wrap: wrap,
        popover: popover,

        syncUI: function () {
          var val = (input.value || '').trim();
          wrap.classList.toggle('has-value', Boolean(val));
          var parts = val.match(/^(\d{1,2}):(\d{2})$/);
          if (parts) {
            hourInput.value = String(parseInt(parts[1], 10)).padStart(2, '0');
            minInput.value = parts[2];
          } else {
            hourInput.value = '';
            minInput.value = '';
          }
          slotButtons.forEach(function (btn) {
            btn.classList.toggle('is-selected', btn.getAttribute('data-time') === val);
          });
        },

        setValue: function (val, keepOpen) {
          input.value = val || '';
          this.syncUI();
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
          if (!keepOpen) this.close();
        },

        position: function () {
          var rect = wrap.getBoundingClientRect();
          var popHeight = popover.offsetHeight || 320;
          var popWidth = popover.offsetWidth || 244;
          var spaceBelow = window.innerHeight - rect.bottom;
          var top = spaceBelow >= popHeight + 8 || spaceBelow >= rect.top
            ? rect.bottom + 6
            : Math.max(8, rect.top - popHeight - 6);
          var left = Math.min(window.innerWidth - popWidth - 8, Math.max(8, rect.left));
          popover.style.top = top + 'px';
          popover.style.left = left + 'px';
        },

        open: function () {
          if (input.disabled || input.readOnly) return;
          if (TimePickerManager.activeInstance && TimePickerManager.activeInstance !== this) {
            TimePickerManager.activeInstance.close();
          }
          this.syncUI();
          popover.classList.add('is-open');
          this.position();
          TimePickerManager.activeInstance = this;
        },

        close: function () {
          popover.classList.remove('is-open');
          if (TimePickerManager.activeInstance === this) {
            TimePickerManager.activeInstance = null;
          }
        },
      };

      input.addEventListener('focus', function () {
        instance.open();
      });
      input.addEventListener('click', function () {
        instance.open();
      });
      input.addEventListener('input', function () {
        instance.syncUI();
      });

      instance.syncUI();
      input._flowbiteTimepicker = instance;
    },
  };

  // ──────────────────────────────────────────────
  // 5. Paired Date + Time Helper ([data-datetime-pair])
  // ──────────────────────────────────────────────

  const DateTimePair = {
    init: function (root) {
      var scope = root || document;
      scope.querySelectorAll('[data-datetime-pair]').forEach(function (pair) {
        if (pair._dtBound) return;
        pair._dtBound = true;
        var dateInput = pair.querySelector('[data-dt-date]');
        var timeInput = pair.querySelector('[data-dt-time]');
        if (dateInput) {
          dateInput.addEventListener('change', function () {
            DateTimePair.syncPair(pair);
          });
          dateInput.addEventListener('input', function () {
            DateTimePair.syncPair(pair);
          });
        }
        if (timeInput) {
          timeInput.addEventListener('change', function () {
            DateTimePair.syncPair(pair);
          });
          timeInput.addEventListener('input', function () {
            DateTimePair.syncPair(pair);
          });
        }
        DateTimePair.syncPair(pair);
      });
    },

    syncPair: function (pair) {
      var hidden = pair.querySelector('[data-dt-hidden]');
      var dateInput = pair.querySelector('[data-dt-date]');
      var timeInput = pair.querySelector('[data-dt-time]');
      if (!hidden || !dateInput) return;

      var d = (dateInput.value || '').trim();
      var t = timeInput ? (timeInput.value || '').trim() : '';

      if (!d) {
        hidden.value = '';
      } else if (t && /^\d{2}:\d{2}$/.test(t)) {
        hidden.value = d + 'T' + t;
      } else {
        hidden.value = d;
      }
    },

    setDateTime: function (hiddenInput, isoOrDateStr) {
      if (!hiddenInput) return;
      var pair = hiddenInput.closest('[data-datetime-pair]');
      if (!pair) {
        hiddenInput.value = isoOrDateStr || '';
        return;
      }
      var dateInput = pair.querySelector('[data-dt-date]');
      var timeInput = pair.querySelector('[data-dt-time]');

      var datePart = '';
      var timePart = '';
      if (isoOrDateStr) {
        var raw = String(isoOrDateStr).trim();
        var m = raw.match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}))?/);
        if (m) {
          datePart = m[1];
          if (m[2] && m[2] !== '00:00') {
            timePart = m[2];
          }
        }
      }

      if (dateInput) DatePickerManager.setDate(dateInput, datePart, true);
      if (timeInput) {
        if (timeInput._flowbiteTimepicker) {
          timeInput._flowbiteTimepicker.setValue(timePart, true);
        } else {
          timeInput.value = timePart;
        }
      }
      DateTimePair.syncPair(pair);
    },
  };

  // ──────────────────────────────────────────────
  // 6. Searchable Dropdown Select (.ss-*)
  // ──────────────────────────────────────────────

  const SearchableSelect = {
    activeInstance: null,

    init: function (root) {
      var scope = root || document;
      var selects = scope.querySelectorAll('select:not([data-no-search]):not([multiple])');
      selects.forEach(function (sel) {
        SearchableSelect.enhance(sel);
      });

      if (!SearchableSelect._globalBound) {
        SearchableSelect._globalBound = true;
        document.addEventListener('click', function (e) {
          if (!SearchableSelect.activeInstance) return;
          var inst = SearchableSelect.activeInstance;
          if (!inst.dropdown.contains(e.target) && !inst.wrapper.contains(e.target)) {
            inst.close(false);
          }
        });
        window.addEventListener('resize', function () {
          if (SearchableSelect.activeInstance) {
            SearchableSelect.activeInstance.position();
          }
        });
        window.addEventListener('scroll', function (e) {
          if (!SearchableSelect.activeInstance) return;
          if (SearchableSelect.activeInstance.dropdown.contains(e.target)) return;
          SearchableSelect.activeInstance.position();
        }, true);
      }
    },

    enhance: function (selectEl) {
      if (!selectEl || selectEl._searchableSelect) return;

      var wrapper = document.createElement('div');
      wrapper.className = 'ss-wrapper';
      if (selectEl.classList.contains('form-select-sm') || selectEl.classList.contains('filter-select')) {
        wrapper.classList.add('ss-sm');
      }
      if (selectEl.classList.contains('task-status-select') || selectEl.classList.contains('gantt-filter-select')) {
        wrapper.classList.add('ss-compact', 'ss-inline');
      }

      selectEl.parentNode.insertBefore(wrapper, selectEl);
      wrapper.appendChild(selectEl);
      selectEl.classList.add('ss-native-select');
      selectEl.setAttribute('tabindex', '-1');
      selectEl.setAttribute('aria-hidden', 'true');

      var trigger = document.createElement('button');
      trigger.type = 'button';
      trigger.className = 'ss-trigger';
      trigger.setAttribute('role', 'combobox');
      trigger.setAttribute('aria-haspopup', 'listbox');
      trigger.setAttribute('aria-expanded', 'false');
      if (selectEl.disabled) trigger.disabled = true;

      var labelId = selectEl.getAttribute('aria-label');
      if (labelId) {
        trigger.setAttribute('aria-label', labelId);
      } else if (selectEl.id) {
        var assocLabel = document.querySelector('label[for="' + CSS.escape(selectEl.id) + '"]');
        if (assocLabel) {
          assocLabel.addEventListener('click', function (e) {
            e.preventDefault();
            trigger.focus();
            instance.toggle();
          });
        }
      }

      var valueSpan = document.createElement('span');
      valueSpan.className = 'ss-value';
      trigger.appendChild(valueSpan);

      var chevron = document.createElement('span');
      chevron.className = 'ss-chevron';
      chevron.appendChild(createIcon('uil uil-angle-down'));
      trigger.appendChild(chevron);

      wrapper.appendChild(trigger);

      // Portal dropdown mounted on document.body so cards/modals never clip it
      var dropdown = document.createElement('div');
      dropdown.className = 'ss-dropdown';

      var searchWrap = document.createElement('div');
      searchWrap.className = 'ss-search-wrap';
      var searchIcon = createIcon('uil uil-search ss-search-icon');
      var searchInput = document.createElement('input');
      searchInput.type = 'text';
      searchInput.className = 'ss-search-input';
      searchInput.placeholder = selectEl.getAttribute('data-search-placeholder') || 'Search options...';
      searchInput.setAttribute('autocomplete', 'off');
      searchInput.setAttribute('aria-label', searchInput.placeholder);

      var searchClear = document.createElement('button');
      searchClear.type = 'button';
      searchClear.className = 'ss-search-clear';
      searchClear.setAttribute('aria-label', 'Clear search');
      searchClear.appendChild(createIcon('uil uil-times'));

      searchWrap.appendChild(searchIcon);
      searchWrap.appendChild(searchInput);
      searchWrap.appendChild(searchClear);
      dropdown.appendChild(searchWrap);

      var listEl = document.createElement('ul');
      listEl.className = 'ss-options';
      listEl.setAttribute('role', 'listbox');
      dropdown.appendChild(listEl);

      document.body.appendChild(dropdown);

      var highlightedIndex = -1;
      var visibleOptionEls = [];

      function optionMatchesQuery(opt, groupLabel, tokens) {
        if (!tokens || tokens.length === 0) return true;
        var haystack = [
          opt.textContent || '',
          opt.value || '',
          opt.getAttribute('data-keywords') || '',
          groupLabel || '',
        ].join(' ').toLowerCase();
        for (var i = 0; i < tokens.length; i++) {
          if (haystack.indexOf(tokens[i]) === -1) return false;
        }
        return true;
      }

      function buildOptions(filterText) {
        var q = (filterText || '').trim().toLowerCase();
        var tokens = q ? q.split(/\s+/).filter(Boolean) : [];
        listEl.replaceChildren();
        visibleOptionEls = [];
        highlightedIndex = -1;

        var currentValue = selectEl.value;
        var children = Array.prototype.slice.call(selectEl.children);

        function appendOption(opt) {
          var text = (opt.textContent || '').trim();
          var groupLabel = opt.parentElement && opt.parentElement.tagName === 'OPTGROUP'
            ? (opt.parentElement.label || '')
            : '';

          if (tokens.length > 0 && !optionMatchesQuery(opt, groupLabel, tokens)) {
            return false;
          }

          var li = document.createElement('li');
          li.className = 'ss-option';
          li.setAttribute('role', 'option');
          li.setAttribute('data-value', opt.value);

          var isSelected = opt.value === currentValue;
          if (isSelected) {
            li.classList.add('is-selected');
            li.setAttribute('aria-selected', 'true');
          } else {
            li.setAttribute('aria-selected', 'false');
          }

          if (opt.disabled) {
            li.classList.add('is-disabled');
          }

          var textNode = document.createElement('span');
          textNode.textContent = text;
          li.appendChild(textNode);

          if (isSelected) {
            var chk = createIcon('uil uil-check ss-option-check');
            li.appendChild(chk);
          }

          if (!opt.disabled) {
            li.addEventListener('click', function (e) {
              e.preventDefault();
              e.stopPropagation();
              selectValue(opt.value);
            });
            visibleOptionEls.push(li);
          }

          listEl.appendChild(li);
          return true;
        }

        children.forEach(function (child) {
          if (child.tagName === 'OPTGROUP') {
            var opts = Array.prototype.slice.call(child.querySelectorAll('option'));
            var matching = opts.filter(function (o) {
              return optionMatchesQuery(o, child.label || '', tokens);
            });
            if (matching.length > 0) {
              var groupHeader = document.createElement('li');
              groupHeader.className = 'ss-optgroup';
              groupHeader.textContent = child.label || '';
              listEl.appendChild(groupHeader);
              matching.forEach(appendOption);
            }
          } else if (child.tagName === 'OPTION') {
            appendOption(child);
          }
        });

        if (visibleOptionEls.length === 0) {
          var empty = document.createElement('li');
          empty.className = 'ss-empty';
          empty.textContent = 'No matching options';
          listEl.appendChild(empty);
        } else {
          // Highlight currently selected item or first visible match
          var selIdx = visibleOptionEls.findIndex(function (el) {
            return el.classList.contains('is-selected');
          });
          setHighlight(selIdx >= 0 ? selIdx : 0);
        }
      }

      function setHighlight(idx) {
        visibleOptionEls.forEach(function (el, i) {
          el.classList.toggle('is-highlighted', i === idx);
        });
        highlightedIndex = idx;
        if (visibleOptionEls[idx]) {
          visibleOptionEls[idx].scrollIntoView({ block: 'nearest' });
        }
      }

      function selectValue(val) {
        var changed = selectEl.value !== val;
        selectEl.value = val;
        trigger.classList.remove('is-invalid');
        instance.sync();
        instance.close(true);
        if (changed) {
          selectEl.dispatchEvent(new Event('change', { bubbles: true }));
          selectEl.dispatchEvent(new Event('input', { bubbles: true }));
        }
      }

      selectEl.addEventListener('invalid', function (e) {
        e.preventDefault();
        trigger.classList.add('is-invalid');
        wrapper.scrollIntoView({ behavior: 'smooth', block: 'center' });
        instance.open();
        var fieldLabel = selectEl.getAttribute('data-label') || 'an option';
        showToast('Please select ' + fieldLabel + ' before continuing.', 'warning');
      });

      var instance = {
        select: selectEl,
        wrapper: wrapper,
        trigger: trigger,
        dropdown: dropdown,

        sync: function () {
          var selectedOpt = selectEl.options[selectEl.selectedIndex];
          var label = selectedOpt ? (selectedOpt.textContent || '').trim() : 'Select option';
          valueSpan.textContent = label;
          valueSpan.classList.toggle('is-placeholder', !selectedOpt || selectedOpt.value === '');
          trigger.disabled = selectEl.disabled;
        },

        position: function () {
          var rect = trigger.getBoundingClientRect();
          var width = Math.max(rect.width, 210);
          dropdown.style.width = Math.min(width, window.innerWidth - 16) + 'px';

          var ddHeight = dropdown.offsetHeight || 290;
          var spaceBelow = window.innerHeight - rect.bottom;
          var top = spaceBelow >= ddHeight + 6 || spaceBelow >= rect.top
            ? rect.bottom + 4
            : Math.max(8, rect.top - ddHeight - 4);
          var left = Math.min(window.innerWidth - dropdown.offsetWidth - 8, Math.max(8, rect.left));
          dropdown.style.top = top + 'px';
          dropdown.style.left = left + 'px';
        },

        open: function () {
          if (selectEl.disabled) return;
          if (SearchableSelect.activeInstance && SearchableSelect.activeInstance !== this) {
            SearchableSelect.activeInstance.close(false);
          }
          searchInput.value = '';
          searchClear.classList.remove('is-visible');
          buildOptions('');
          wrapper.classList.add('is-open');
          trigger.setAttribute('aria-expanded', 'true');
          dropdown.classList.add('is-open');
          this.position();
          SearchableSelect.activeInstance = this;
          setTimeout(function () {
            searchInput.focus();
          }, 15);
        },

        close: function (returnFocus) {
          wrapper.classList.remove('is-open');
          trigger.setAttribute('aria-expanded', 'false');
          dropdown.classList.remove('is-open');
          if (SearchableSelect.activeInstance === this) {
            SearchableSelect.activeInstance = null;
          }
          if (returnFocus) {
            trigger.focus();
          }
        },

        toggle: function () {
          if (dropdown.classList.contains('is-open')) {
            this.close(true);
          } else {
            this.open();
          }
        },
      };

      trigger.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        instance.toggle();
      });

      trigger.addEventListener('keydown', function (e) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          instance.open();
        }
      });

      searchInput.addEventListener('input', function () {
        var val = searchInput.value;
        searchClear.classList.toggle('is-visible', val.length > 0);
        buildOptions(val);
        instance.position();
      });

      searchClear.addEventListener('click', function (e) {
        e.preventDefault();
        searchInput.value = '';
        searchClear.classList.remove('is-visible');
        buildOptions('');
        searchInput.focus();
      });

      searchInput.addEventListener('keydown', function (e) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          if (visibleOptionEls.length > 0) {
            setHighlight((highlightedIndex + 1) % visibleOptionEls.length);
          }
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          if (visibleOptionEls.length > 0) {
            setHighlight((highlightedIndex - 1 + visibleOptionEls.length) % visibleOptionEls.length);
          }
        } else if (e.key === 'Home') {
          e.preventDefault();
          if (visibleOptionEls.length > 0) setHighlight(0);
        } else if (e.key === 'End') {
          e.preventDefault();
          if (visibleOptionEls.length > 0) setHighlight(visibleOptionEls.length - 1);
        } else if (e.key === 'Enter') {
          e.preventDefault();
          if (highlightedIndex >= 0 && visibleOptionEls[highlightedIndex]) {
            selectValue(visibleOptionEls[highlightedIndex].getAttribute('data-value'));
          }
        } else if (e.key === 'Escape') {
          e.preventDefault();
          instance.close(true);
        } else if (e.key === 'Tab') {
          instance.close(false);
        }
      });

      // Keep UI synced if native select changes or gets repopulated
      selectEl.addEventListener('change', function () {
        instance.sync();
      });

      // Intercept programmatic select.value = '...' assignments cleanly
      var protoDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
      if (protoDesc && protoDesc.set && protoDesc.get) {
        try {
          Object.defineProperty(selectEl, 'value', {
            configurable: true,
            get: function () {
              return protoDesc.get.call(this);
            },
            set: function (v) {
              protoDesc.set.call(this, v);
              instance.sync();
            },
          });
        } catch (_err) {
          // Fallback to manual PlatformUI.syncSelect
        }
      }

      instance.sync();
      selectEl._searchableSelect = instance;
    },

    sync: function (selectEl) {
      if (selectEl && selectEl._searchableSelect) {
        selectEl._searchableSelect.sync();
      }
    },
  };

  // ──────────────────────────────────────────────
  // 7. Mobile Table Data-Label Hydration
  // ──────────────────────────────────────────────

  // Column headers whose values must not wrap (numbers, codes, money, dates)
  const NOWRAP_HEADER = /(#|\bnumber\b|\bcode\b|\btotal\b|\bpaid\b|\bbalance\b|\bamount\b|\bgross\b|\bnet\b|\bvat\b|\bbudget\b|\brate\b|\bprice\b|\bdate\b|\bdue\b|\bissued\b|\bcreated\b|\bvalid until\b|\btimestamp\b|\bretainer\b)/i;
  // Values that look like doc numbers (INV-2026-0010, PRJ-006) or money (KES 5,000.00, $120)
  const NOWRAP_VALUE = /^(?:[A-Z]{2,6}(?:-[A-Z0-9]+)+|(?:[A-Z]{3}|[$€£¥₹])\s?-?[\d,]+(?:\.\d+)?|-?[\d,]+(?:\.\d+)?\s?[A-Z]{3})$/;

  // ═══════════════════════════════════════════════════════
  // Secret fields: an eye toggle on every password / key input
  // that does not already have one (opt out with data-no-reveal)
  // ═══════════════════════════════════════════════════════
  const SecretFields = {
    hydrate: function (root) {
      var scope = root || document;
      scope.querySelectorAll('input[type="password"]').forEach(function (input) {
        if (input.dataset.revealReady === 'true' || input.hasAttribute('data-no-reveal')) return;
        if (input.classList.contains('has-password-toggle')) return;
        var parent = input.parentElement;
        if (!parent || parent.querySelector('.input-toggle-password, [data-toggle-secret]')) return;
        input.dataset.revealReady = 'true';

        var wrapper = parent.classList.contains('secret-input-wrapper') ? parent : document.createElement('div');
        if (wrapper !== parent) {
          wrapper.className = 'secret-input-wrapper';
          parent.insertBefore(wrapper, input);
          wrapper.appendChild(input);
        }

        var labelEl = input.id ? document.querySelector('label[for="' + input.id + '"]') : null;
        var name = labelEl ? labelEl.textContent.replace(/\s+/g, ' ').replace(/\*/g, '').trim() : 'value';
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'input-toggle-password';
        btn.setAttribute('data-reveal-secret', '');
        btn.setAttribute('aria-label', 'Show ' + name);
        btn.setAttribute('aria-pressed', 'false');
        btn.title = 'Show value';
        var icon = document.createElement('i');
        icon.className = 'uil uil-eye';
        icon.setAttribute('aria-hidden', 'true');
        btn.appendChild(icon);
        wrapper.appendChild(btn);
      });
    },
    init: function () {
      document.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-reveal-secret]');
        if (!btn) return;
        var input = btn.parentElement && btn.parentElement.querySelector('input');
        if (!input) return;
        var reveal = input.type === 'password';
        input.type = reveal ? 'text' : 'password';
        btn.setAttribute('aria-pressed', reveal ? 'true' : 'false');
        btn.title = reveal ? 'Hide value' : 'Show value';
        btn.setAttribute('aria-label', (reveal ? 'Hide ' : 'Show ') + btn.getAttribute('aria-label').replace(/^(Show|Hide) /, ''));
        var icon = btn.querySelector('i');
        if (icon) icon.className = reveal ? 'uil uil-eye-slash' : 'uil uil-eye';
      });
      SecretFields.hydrate(document);
    },
  };

  const MobileTables = {
    hydrate: function (root) {
      var scope = root || document;
      var tables = scope.querySelectorAll('table.table:not(.invoice-table):not(.doc-preview-table), table.data-table');

      tables.forEach(function (table) {
        var headers = Array.prototype.map.call(table.querySelectorAll('thead th'), function (th) {
          return (th.textContent || '').replace(/\s+/g, ' ').trim();
        });
        // Columns marked <th data-mobile="hide"> are left out of the compact mobile rows
        var hiddenOnMobile = Array.prototype.map.call(table.querySelectorAll('thead th'), function (th) {
          return th.getAttribute('data-mobile') === 'hide';
        });
        if (!headers.length) return;

        var rows = table.querySelectorAll('tbody tr');
        rows.forEach(function (tr) {
          var cells = tr.querySelectorAll('td');
          var hasStatusCell = false;
          cells.forEach(function (td, idx) {
            if (td.hasAttribute('colspan')) return;
            if (!td.getAttribute('data-label') && headers[idx]) {
              td.setAttribute('data-label', headers[idx]);
            }
            if (hiddenOnMobile[idx]) td.classList.add('hide-sm');

            // Keep document numbers, codes, amounts and dates on one line
            var cellText = (td.textContent || '').replace(/\s+/g, ' ').trim();
            if (NOWRAP_HEADER.test(headers[idx] || '') || (cellText.length <= 28 && NOWRAP_VALUE.test(cellText))) {
              td.classList.add('cell-nowrap');
            }
            if (idx === 0) return;

            // Cell with interactive controls and no other text: actions row on mobile
            var controls = td.querySelectorAll('a.btn, button, form, .table-actions, .action-buttons');
            var textOutsideControls = Array.prototype.reduce.call(td.childNodes, function (acc, node) {
              if (node.nodeType === 3) return acc + node.textContent.trim();
              if (node.nodeType === 1 && !node.matches('a.btn, button, form, .table-actions, .action-buttons, .btn-group, .flex, .inline-flex, [class*="actions"]')) {
                return acc + (node.textContent || '').trim();
              }
              return acc;
            }, '');
            if (controls.length > 0 && !textOutsideControls) {
              td.classList.add('cell-actions');
              var actionHeader = table.querySelectorAll('thead th')[idx];
              if (actionHeader) actionHeader.classList.add('cell-actions');
              return;
            }

            // Cell holding just one status tag: shown beside the title on mobile
            var badges = td.querySelectorAll('.badge, .status-badge');
            if (!hasStatusCell && badges.length === 1 && (td.textContent || '').trim() === (badges[0].textContent || '').trim()) {
              td.classList.add('cell-status');
              hasStatusCell = true;
            }
          });
          // Respect a title cell the template already chose; otherwise the first cell is the title
          var hasPrimaryCell = Array.prototype.some.call(cells, function (c) { return c.classList.contains('cell-primary'); });
          if (!hasPrimaryCell && cells.length > 0 && !cells[0].hasAttribute('colspan')) {
            cells[0].classList.add('cell-primary');
          }
        });
      });
    },
  };

  // ──────────────────────────────────────────────
  // 8. Non-Blocking Confirmation Modal & Delegated Helpers
  // ──────────────────────────────────────────────

  const ConfirmDialog = {
    ask: function (message, options) {
      var opts = options || {};
      return new Promise(function (resolve) {
        var existing = document.getElementById('platformConfirmOverlay');
        if (existing && existing.parentNode) {
          existing.parentNode.removeChild(existing);
        }

        var overlay = document.createElement('div');
        overlay.id = 'platformConfirmOverlay';
        overlay.className = 'modal-overlay active platform-confirm-overlay';
        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-modal', 'true');
        overlay.setAttribute('aria-labelledby', 'platformConfirmTitle');

        var dialog = document.createElement('div');
        dialog.className = 'modal modal-sm platform-confirm-modal';

        var header = document.createElement('div');
        header.className = 'modal-header';
        var titleEl = document.createElement('h3');
        titleEl.className = 'modal-title';
        titleEl.id = 'platformConfirmTitle';
        titleEl.textContent = opts.title || 'Please Confirm';
        var closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'modal-close';
        closeBtn.setAttribute('aria-label', 'Close confirmation');
        closeBtn.appendChild(createIcon('uil uil-times'));
        header.appendChild(titleEl);
        header.appendChild(closeBtn);

        var body = document.createElement('div');
        body.className = 'modal-body';
        var msgEl = document.createElement('p');
        msgEl.className = 'platform-confirm-message';
        msgEl.textContent = String(message || 'Are you sure you want to continue?');
        body.appendChild(msgEl);

        var footer = document.createElement('div');
        footer.className = 'modal-footer';
        var cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'btn btn-secondary';
        cancelBtn.textContent = opts.cancelText || 'Cancel';

        var okBtn = document.createElement('button');
        okBtn.type = 'button';
        okBtn.className = opts.danger === false ? 'btn btn-primary' : 'btn btn-danger';
        okBtn.textContent = opts.confirmText || 'Confirm';

        footer.appendChild(cancelBtn);
        footer.appendChild(okBtn);

        dialog.appendChild(header);
        dialog.appendChild(body);
        dialog.appendChild(footer);
        overlay.appendChild(dialog);
        document.body.appendChild(overlay);
        document.body.style.overflow = 'hidden';

        var settled = false;
        function finish(result) {
          if (settled) return;
          settled = true;
          document.removeEventListener('keydown', onKeyDown);
          if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
          if (!document.querySelector('.modal-overlay.active')) {
            document.body.style.overflow = '';
          }
          resolve(result);
        }

        function onKeyDown(e) {
          if (e.key === 'Escape') {
            e.preventDefault();
            finish(false);
          }
        }

        closeBtn.addEventListener('click', function () { finish(false); });
        cancelBtn.addEventListener('click', function () { finish(false); });
        okBtn.addEventListener('click', function () { finish(true); });
        overlay.addEventListener('click', function (e) {
          if (e.target === overlay) finish(false);
        });
        document.addEventListener('keydown', onKeyDown);
        setTimeout(function () { okBtn.focus(); }, 20);
      });
    },

    init: function () {
      document.addEventListener('submit', function (e) {
        var form = e.target;
        if (!form || !form.getAttribute) return;
        var msg = form.getAttribute('data-confirm');
        if (!msg) return;
        if (form.dataset.confirmBypass === 'true') {
          delete form.dataset.confirmBypass;
          return;
        }
        e.preventDefault();
        e.stopImmediatePropagation();
        var title = form.getAttribute('data-confirm-title') || 'Please Confirm';
        var confirmText = form.getAttribute('data-confirm-ok') || 'Confirm';
        var isDanger = form.getAttribute('data-confirm-tone') !== 'primary';
        ConfirmDialog.ask(msg, { title: title, confirmText: confirmText, danger: isDanger }).then(function (ok) {
          if (!ok) return;
          form.dataset.confirmBypass = 'true';
          if (typeof form.requestSubmit === 'function') {
            form.requestSubmit();
          } else {
            form.submit();
          }
        });
      }, true);

      document.addEventListener('click', function (e) {
        var trigger = e.target && e.target.closest ? e.target.closest('[data-confirm]:not(form)') : null;
        if (!trigger) return;
        if (trigger.dataset.confirmBypass === 'true') {
          delete trigger.dataset.confirmBypass;
          return;
        }
        var msg = trigger.getAttribute('data-confirm');
        if (!msg) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        var title = trigger.getAttribute('data-confirm-title') || 'Please Confirm';
        var confirmText = trigger.getAttribute('data-confirm-ok') || 'Confirm';
        var isDanger = trigger.getAttribute('data-confirm-tone') !== 'primary';
        ConfirmDialog.ask(msg, { title: title, confirmText: confirmText, danger: isDanger }).then(function (ok) {
          if (!ok) return;
          if (trigger.tagName === 'A' && trigger.getAttribute('href')) {
            window.location.href = trigger.getAttribute('href');
          } else {
            trigger.dataset.confirmBypass = 'true';
            trigger.click();
          }
        });
      }, true);
    },
  };

  // ──────────────────────────────────────────────
  // 9. Auto-Submit Controls & Dynamic Safe Style Hydration
  // ──────────────────────────────────────────────

  const DelegatedUIHelpers = {
    isValidHexColor: function (val) {
      return /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(String(val || '').trim());
    },

    hydrateStyles: function (root) {
      var scope = root || document;

      scope.querySelectorAll('[data-width-pct]').forEach(function (el) {
        var num = parseFloat(el.getAttribute('data-width-pct') || '');
        if (Number.isFinite(num)) {
          el.style.width = Math.max(0, Math.min(100, num)) + '%';
        }
      });

      scope.querySelectorAll('[data-doc-accent]').forEach(function (el) {
        var color = String(el.getAttribute('data-doc-accent') || '').trim();
        if (DelegatedUIHelpers.isValidHexColor(color)) {
          el.style.setProperty('--doc-accent', color);
        }
      });

      scope.querySelectorAll('[data-bg-color]').forEach(function (el) {
        var color = String(el.getAttribute('data-bg-color') || '').trim();
        if (DelegatedUIHelpers.isValidHexColor(color)) {
          el.style.backgroundColor = color;
        }
      });

      scope.querySelectorAll('[data-border-color]').forEach(function (el) {
        var color = String(el.getAttribute('data-border-color') || '').trim();
        if (DelegatedUIHelpers.isValidHexColor(color)) {
          el.style.borderColor = color;
        }
      });

      scope.querySelectorAll('[data-text-color]').forEach(function (el) {
        var color = String(el.getAttribute('data-text-color') || '').trim();
        if (DelegatedUIHelpers.isValidHexColor(color)) {
          el.style.color = color;
        }
      });
    },

    init: function () {
      this.hydrateStyles(document);

      document.addEventListener('change', function (e) {
        var el = e.target;
        if (!el || !el.hasAttribute || !el.hasAttribute('data-auto-submit')) return;
        var form = el.form || (el.closest ? el.closest('form') : null);
        if (form) {
          PageLoader.start();
          form.submit();
        }
      });
    },
  };

  // ──────────────────────────────────────────────
  // Public API & Initialization
  // ──────────────────────────────────────────────

  window.PlatformUI = {
    toast: showToast,
    ask: function (message, options) { return ConfirmDialog.ask(message, options); },
    // Older name kept for any cached page script that still calls it.
    confirm: function (message, options) { return ConfirmDialog.ask(message, options); },
    setButtonLoading: setButtonLoading,
    startPageLoading: function () { PageLoader.start(); },
    stopPageLoading: function () { PageLoader.done(); },
    setDate: function (input, dateStr, silent) { DatePickerManager.setDate(input, dateStr, silent); },
    clearDate: function (input) { DatePickerManager.clearDate(input); },
    setDateTime: function (hiddenInput, isoOrDateStr) { DateTimePair.setDateTime(hiddenInput, isoOrDateStr); },
    syncSelect: function (selectEl) { SearchableSelect.sync(selectEl); },
    initDatePickers: function (root) { DatePickerManager.init(root); },
    initTimePickers: function (root) { TimePickerManager.init(root); },
    initSearchableSelects: function (root) { SearchableSelect.init(root); },
    hydrateMobileTables: function (root) { MobileTables.hydrate(root); },
    hydrateSecretFields: function (root) { SecretFields.hydrate(root); },
    hydrateDynamicStyles: function (root) { DelegatedUIHelpers.hydrateStyles(root); },
  };

  document.addEventListener('DOMContentLoaded', function () {
    var steps = [
      function () { PageLoader.init(); },
      function () { LoadingForms.init(); },
      function () { ConfirmDialog.init(); },
      function () { DelegatedUIHelpers.init(); },
      function () { DatePickerManager.init(document); },
      function () { TimePickerManager.init(document); },
      function () { DateTimePair.init(document); },
      function () { SearchableSelect.init(document); },
      function () { MobileTables.hydrate(document); },
      function () { SecretFields.init(); },
    ];
    steps.forEach(function (fn) {
      try { fn(); } catch (err) { console.error('[PlatformUI]', err); }
    });
  });
})();
