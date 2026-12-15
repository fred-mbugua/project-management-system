/**
 * ══════════════════════════════════════════════════════════════════════
 * Notifications page: inbox list + settings (auto-saved)
 * Depends on /js/notifications.js (window.PMNotifications, window.PMPush)
 * ══════════════════════════════════════════════════════════════════════
 */
(function () {
  'use strict';

  var page = document.getElementById('notifPage');
  if (!page || !window.PMNotifications || !window.PMPush) return;

  var N = window.PMNotifications;
  var Push = window.PMPush;

  function toast(message, type) {
    if (window.PlatformUI && typeof window.PlatformUI.toast === 'function') window.PlatformUI.toast(message, type);
  }

  // ──────────────────────────────────────────────
  // Tabs
  // ──────────────────────────────────────────────

  var tabs = page.querySelectorAll('.notif-tab');
  var panels = page.querySelectorAll('.notif-panel');

  function showTab(name, push) {
    tabs.forEach(function (t) {
      var on = t.getAttribute('data-tab') === name;
      t.classList.toggle('active', on);
      t.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    panels.forEach(function (p) {
      p.classList.toggle('hidden', p.getAttribute('data-panel') !== name);
    });
    if (push && window.history && window.history.replaceState) {
      var url = name === 'settings' ? '/notifications?tab=settings' : '/notifications';
      window.history.replaceState(null, '', url);
    }
  }

  tabs.forEach(function (t) {
    t.addEventListener('click', function () { showTab(t.getAttribute('data-tab'), true); });
  });

  // ──────────────────────────────────────────────
  // Inbox
  // ──────────────────────────────────────────────

  var listEl = document.getElementById('inboxList');
  var moreWrap = document.getElementById('inboxMoreWrap');
  var moreBtn = document.getElementById('inboxLoadMore');
  var tabCount = document.getElementById('notifTabCount');
  var filter = 'all';
  var offset = 0;
  var PAGE = 20;

  function emptyState() {
    var box = document.createElement('div');
    box.className = 'notif-empty notif-empty-lg';
    var i = document.createElement('i');
    i.className = 'uil uil-bell-slash';
    box.appendChild(i);
    var t = document.createElement('span');
    t.textContent = filter === 'unread' ? 'No unread notifications.' : 'No notifications yet.';
    box.appendChild(t);
    return box;
  }

  function loadInbox(reset) {
    if (reset) offset = 0;
    var url = '/notifications/feed?limit=' + PAGE + '&offset=' + offset + (filter === 'unread' ? '&unread=1' : '');
    return N.api('GET', url).then(function (json) {
      if (reset) listEl.innerHTML = '';
      (json.items || []).forEach(function (item) {
        listEl.appendChild(N.renderItem(item, { withActions: true }));
      });
      if (!listEl.children.length) listEl.appendChild(emptyState());
      offset += (json.items || []).length;
      moreWrap.classList.toggle('hidden', !json.hasMore);
      updateTabCount(json.unreadCount || 0);
    }).catch(function () {
      if (reset) {
        listEl.innerHTML = '';
        var err = document.createElement('div');
        err.className = 'notif-empty';
        err.textContent = 'Could not load notifications.';
        listEl.appendChild(err);
      }
    });
  }

  function updateTabCount(count) {
    if (!tabCount) return;
    tabCount.textContent = count > 99 ? '99+' : String(count);
    tabCount.classList.toggle('hidden', !count);
  }

  page.querySelectorAll('.notif-filter-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      page.querySelectorAll('.notif-filter-btn').forEach(function (b) { b.classList.remove('active'); });
      btn.classList.add('active');
      filter = btn.getAttribute('data-filter');
      loadInbox(true);
    });
  });

  moreBtn.addEventListener('click', function () { loadInbox(false); });

  listEl.addEventListener('click', function (e) {
    var btn = e.target.closest ? e.target.closest('[data-action]') : null;
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    var row = btn.closest('.notif-item');
    var id = row && row.getAttribute('data-id');
    if (!id) return;
    var action = btn.getAttribute('data-action');
    var url = '/notifications/' + encodeURIComponent(id) + (action === 'delete' ? '/delete' : '/read');
    N.api('POST', url, {}).then(function () {
      if (action === 'delete' || filter === 'unread') {
        row.remove();
        if (!listEl.children.length) listEl.appendChild(emptyState());
      } else {
        row.classList.remove('is-unread');
        var dot = row.querySelector('.notif-item-dot');
        if (dot) dot.remove();
        btn.remove();
      }
      N.refreshCount();
    }).catch(function (err) { toast(err.message, 'error'); });
  });

  document.getElementById('inboxMarkAll').addEventListener('click', function () {
    N.api('POST', '/notifications/read-all', {}).then(function () {
      loadInbox(true);
      N.refreshCount();
    });
  });

  document.getElementById('inboxClearRead').addEventListener('click', function () {
    N.api('POST', '/notifications/clear-read', {}).then(function (json) {
      toast(json.removed ? 'Removed ' + json.removed + ' read notification' + (json.removed === 1 ? '' : 's') + '.' : 'No read notifications to clear.', 'info');
      loadInbox(true);
    });
  });

  document.addEventListener('pm:unread-changed', function (e) { updateTabCount(e.detail.count); });
  document.addEventListener('pm:notifications-changed', function () { loadInbox(true); });

  loadInbox(true);

  // ──────────────────────────────────────────────
  // Push on this device
  // ──────────────────────────────────────────────

  var statusTitle = document.getElementById('pushStatusTitle');
  var statusDesc = document.getElementById('pushStatusDesc');
  var statusBox = document.getElementById('pushStatusBox');
  var enableBtn = document.getElementById('pushEnableBtn');
  var disableBtn = document.getElementById('pushDisableBtn');
  var testBtn = document.getElementById('pushTestBtn');
  var iosHelp = document.getElementById('pushIosHelp');
  var deniedHelp = document.getElementById('pushDeniedHelp');

  var STATUS_TEXT = {
    'enabled': ['Push is on for this device', 'Alerts arrive here even when the app is closed.', 'is-on'],
    'available': ['Push is off for this device', 'Turn it on to get alerts on this phone, browser or computer.', ''],
    'denied': ['Notifications are blocked', 'Your browser is blocking notifications from this site.', 'is-warn'],
    'install-required': ['Install the app to get push on iPhone/iPad', 'Apple only allows web push from apps added to the Home Screen.', 'is-warn'],
    'unsupported': ['This browser cannot receive push', 'Try a current version of Chrome, Edge, Firefox or Safari, or install the app.', 'is-warn'],
    'not-configured': ['Push is not set up yet', 'An administrator needs to add the Firebase settings on the server. In-app notifications still work.', 'is-warn'],
  };

  function renderStatus() {
    Push.status().then(function (status) {
      var info = STATUS_TEXT[status] || STATUS_TEXT.unsupported;
      statusTitle.textContent = info[0];
      statusDesc.textContent = info[1];
      statusBox.className = 'notif-device-status ' + info[2];
      enableBtn.classList.toggle('hidden', status !== 'available');
      disableBtn.classList.toggle('hidden', status !== 'enabled');
      testBtn.classList.toggle('hidden', status !== 'enabled');
      iosHelp.classList.toggle('hidden', status !== 'install-required');
      deniedHelp.classList.toggle('hidden', status !== 'denied');
    });
  }

  function busy(btn, on) {
    btn.disabled = on;
    btn.classList.toggle('is-loading', on);
  }

  enableBtn.addEventListener('click', function () {
    busy(enableBtn, true);
    Push.enable()
      .then(function () {
        toast('Push notifications are on for this device.', 'success');
        setTimeout(function () { window.location.reload(); }, 900);
      })
      .catch(function (err) { toast(err.message || 'Could not turn on push.', 'warning'); })
      .then(function () { busy(enableBtn, false); renderStatus(); });
  });

  disableBtn.addEventListener('click', function () {
    busy(disableBtn, true);
    Push.disable()
      .then(function () {
        toast('Push turned off for this device.', 'info');
        setTimeout(function () { window.location.reload(); }, 900);
      })
      .then(function () { busy(disableBtn, false); renderStatus(); });
  });

  testBtn.addEventListener('click', function () {
    busy(testBtn, true);
    Push.sendTest()
      .then(function (json) {
        if (!json.pushServerReady) toast('Saved to your inbox, but push is not configured on the server.', 'warning');
        else if (json.pushed) toast('Test sent. It should appear in a few seconds.', 'success');
        else toast('Saved to your inbox, but no device received it. Push may be paused, in quiet hours, or turned off.', 'warning');
        loadInbox(true);
      })
      .catch(function (err) { toast(err.message, 'error'); })
      .then(function () { busy(testBtn, false); });
  });

  document.addEventListener('pm:push-status-changed', renderStatus);
  renderStatus();

  // ──────────────────────────────────────────────
  // Preferences (auto-save)
  // ──────────────────────────────────────────────

  var masterEl = document.getElementById('prefNotificationsEnabled');
  var pushEl = document.getElementById('prefPushEnabled');
  var snoozeEl = document.getElementById('prefSnooze');
  var snoozeStatus = document.getElementById('snoozeStatus');
  var quietEl = document.getElementById('prefQuietEnabled');
  var quietStart = document.getElementById('prefQuietStart');
  var quietEnd = document.getElementById('prefQuietEnd');
  var quietFields = document.getElementById('quietFields');
  var tzInput = document.getElementById('prefTimezone');
  var tzLabel = document.getElementById('prefTimezoneLabel');

  var browserTz = '';
  try { browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) { /* ignore */ }

  function save(patch, quiet) {
    return N.api('POST', '/notifications/preferences', patch)
      .then(function (json) {
        if (!quiet) toast('Notification settings saved.', 'success');
        applySnooze(json.preferences.mutedUntil);
        return json;
      })
      .catch(function (err) { toast(err.message || 'Could not save settings.', 'error'); });
  }

  function applySnooze(mutedUntil) {
    snoozeStatus.setAttribute('data-muted-until', mutedUntil || '');
    if (mutedUntil) {
      var d = new Date(mutedUntil);
      snoozeStatus.textContent = 'Paused until ' + d.toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' }) + '.';
      snoozeStatus.classList.add('is-paused');
    } else {
      snoozeStatus.textContent = 'Pause push for a while; notifications still collect in the bell.';
      snoozeStatus.classList.remove('is-paused');
      snoozeEl.value = '';
    }
  }

  function syncDisabledState() {
    var on = masterEl.checked;
    page.querySelectorAll('[data-panel="settings"] .notif-settings-list, [data-panel="settings"] .notif-type-table').forEach(function (block) {
      block.classList.toggle('is-muted', !on);
    });
    masterEl.closest('.notif-setting-row').classList.remove('is-muted');
    var quietOn = quietEl.checked;
    quietFields.classList.toggle('is-disabled', !quietOn);
    quietStart.disabled = !quietOn;
    quietEnd.disabled = !quietOn;
  }

  masterEl.addEventListener('change', function () { syncDisabledState(); save({ notificationsEnabled: masterEl.checked }); });
  pushEl.addEventListener('change', function () { save({ pushEnabled: pushEl.checked }); });
  snoozeEl.addEventListener('change', function () { save({ snoozeHours: snoozeEl.value ? Number(snoozeEl.value) : 0 }); });

  quietEl.addEventListener('change', function () {
    syncDisabledState();
    var patch = { quietHoursEnabled: quietEl.checked };
    if (browserTz) patch.timezone = browserTz;
    save(patch).then(function () { if (browserTz) { tzInput.value = browserTz; tzLabel.textContent = browserTz; } });
  });
  [quietStart, quietEnd].forEach(function (input) {
    input.addEventListener('change', function () {
      if (!/^\d{2}:\d{2}$/.test(input.value)) return;
      save({ quietHoursStart: quietStart.value, quietHoursEnd: quietEnd.value, timezone: browserTz || tzInput.value });
    });
  });

  page.querySelectorAll('.notif-type-table tr[data-type] input[data-channel]').forEach(function (input) {
    input.addEventListener('change', function () {
      var type = input.closest('tr').getAttribute('data-type');
      var typeSettings = {};
      typeSettings[type] = {};
      typeSettings[type][input.getAttribute('data-channel')] = input.checked;
      save({ typeSettings: typeSettings });
    });
  });

  // Keep the stored time zone in step with this device so quiet hours follow the user.
  if (browserTz && tzInput.value !== browserTz) {
    save({ timezone: browserTz }, true).then(function () {
      tzInput.value = browserTz;
      tzLabel.textContent = browserTz;
    });
  }

  applySnooze(snoozeStatus.getAttribute('data-muted-until'));
  syncDisabledState();

  // ──────────────────────────────────────────────
  // Devices
  // ──────────────────────────────────────────────

  page.querySelectorAll('.js-time-ago').forEach(function (node) {
    node.textContent = N.timeAgo(node.getAttribute('data-time')).toLowerCase();
  });

  var thisDeviceId = Push.currentDeviceId();
  page.querySelectorAll('[data-device-id]').forEach(function (row) {
    if (thisDeviceId && row.getAttribute('data-device-id') === thisDeviceId) {
      var name = row.querySelector('.notif-device-name strong');
      if (name) {
        var tag = document.createElement('span');
        tag.className = 'badge badge-primary notif-this-device';
        tag.textContent = 'This device';
        name.appendChild(tag);
      }
    }
  });

  page.querySelectorAll('.js-remove-device').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var row = btn.closest('[data-device-id]');
      var id = row.getAttribute('data-device-id');
      btn.disabled = true;
      // Removing the device we're on also deletes its local token, so it isn't silently re-added.
      var request = id === thisDeviceId
        ? Push.disable()
        : N.api('POST', '/notifications/devices/remove', { id: id });
      request
        .then(function () {
          row.remove();
          toast('Device removed. It will no longer receive push.', 'info');
          renderStatus();
        })
        .catch(function (err) { btn.disabled = false; toast(err.message, 'error'); });
    });
  });

  // ──────────────────────────────────────────────
  // Email subscriptions
  // ──────────────────────────────────────────────

  var emailCard = page.querySelector('[data-email-prefs]');
  if (emailCard) {
    var allEl = emailCard.querySelector('[data-email-all]');
    var syncEmailMuted = function () {
      emailCard.querySelectorAll('[data-email-row]').forEach(function (row) { row.classList.toggle('is-muted', !allEl.checked); });
    };
    var saveEmail = function (patch, input, message) {
      if (input) input.disabled = true;
      return N.api('POST', '/notifications/email-preferences', patch)
        .then(function () { toast(message, 'success'); return true; })
        .catch(function (err) {
          if (input) input.checked = !input.checked;
          toast(err.message || 'Could not save your email settings.', 'error');
          return false;
        })
        .then(function (ok) { if (input) input.disabled = false; syncEmailMuted(); return ok; });
    };

    allEl.addEventListener('change', function () {
      saveEmail({ all: allEl.checked }, allEl, allEl.checked ? 'Optional emails are switched back on.' : 'You will only get billing emails and maintenance notices.');
    });
    emailCard.querySelectorAll('[data-email-stream]').forEach(function (input) {
      input.addEventListener('change', function () {
        var label = input.closest('.notif-setting-row').querySelector('strong').textContent;
        saveEmail({ stream: input.getAttribute('data-email-stream'), subscribed: input.checked }, input,
          (input.checked ? 'You will receive ' : 'You will no longer receive ') + label.toLowerCase() + '.');
      });
    });
    emailCard.querySelectorAll('[data-email-org]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        btn.disabled = true;
        N.api('POST', '/notifications/email-preferences', { stream: 'ORG', tenantId: btn.getAttribute('data-email-org'), subscribed: true })
          .then(function () {
            var li = btn.closest('li');
            var list = li.parentNode;
            li.remove();
            if (!list.children.length) list.closest('.notif-setting-row').remove();
            toast('You will receive emails from this organization again.', 'success');
          })
          .catch(function (err) { btn.disabled = false; toast(err.message, 'error'); });
      });
    });
  }
})();
