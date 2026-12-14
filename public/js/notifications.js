/**
 * ══════════════════════════════════════════════════════════════════════
 * PM & ERP SaaS - In-app Notifications & Firebase Push Registration
 *  - Navbar bell: unread badge, recent list, mark as read
 *  - window.PMPush: enable / disable push on this device via Firebase
 *    Cloud Messaging, using the app's own service worker (/sw.js) so it
 *    works the same in browsers, installed desktop PWAs, Android and
 *    iOS 16.4+ home-screen apps.
 * ══════════════════════════════════════════════════════════════════════
 */
(function () {
  'use strict';

  var FIREBASE_VERSION = '10.14.1';
  var FIREBASE_BASE = 'https://www.gstatic.com/firebasejs/' + FIREBASE_VERSION + '/';
  var TOKEN_KEY = 'pm-push-token';
  var TOKEN_REFRESHED_KEY = 'pm-push-token-refreshed-at';
  var DEVICE_ID_KEY = 'pm-push-device-id';
  var CTA_DISMISSED_KEY = 'pm-push-cta-dismissed';
  var POLL_MS = 60000;

  // ──────────────────────────────────────────────
  // Small helpers
  // ──────────────────────────────────────────────

  function api(method, url, body) {
    var opts = {
      method: method,
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    };
    if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    return fetch(url, opts).then(function (res) {
      var type = res.headers.get('content-type') || '';
      if (type.indexOf('application/json') === -1) throw new Error('Unexpected response (' + res.status + ')');
      return res.json().then(function (json) {
        if (!res.ok) throw new Error((json && json.error) || 'Request failed (' + res.status + ')');
        return json;
      });
    });
  }

  function toast(message, type) {
    if (window.PlatformUI && typeof window.PlatformUI.toast === 'function') {
      window.PlatformUI.toast(message, type);
    }
  }

  function timeAgo(iso) {
    var then = new Date(iso).getTime();
    var secs = Math.max(0, Math.round((Date.now() - then) / 1000));
    if (secs < 60) return 'Just now';
    var mins = Math.round(secs / 60);
    if (mins < 60) return mins + ' min ago';
    var hrs = Math.round(mins / 60);
    if (hrs < 24) return hrs + ' h ago';
    var days = Math.round(hrs / 24);
    if (days < 7) return days + ' d ago';
    return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  }

  var TYPE_ICONS = {
    PAYMENT_RECEIVED: 'uil-money-bill',
    RECURRING_INVOICE_SENT: 'uil-repeat',
    TASK_ASSIGNED: 'uil-clipboard-notes',
    TASK_DUE_REMINDER: 'uil-clock',
    PROJECT_DEADLINE_REMINDER: 'uil-calendar-alt',
    SYSTEM: 'uil-bell',
  };

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function safeUrl(url) {
    try {
      var u = new URL(url || '/notifications', window.location.origin);
      return u.origin === window.location.origin ? u.pathname + u.search + u.hash : '/notifications';
    } catch (e) {
      return '/notifications';
    }
  }

  /** Render one notification row; shared by the bell and the inbox page. */
  function renderItem(item, opts) {
    opts = opts || {};
    var row = el('a', 'notif-item' + (item.read ? '' : ' is-unread'));
    row.href = safeUrl(item.url);
    row.setAttribute('data-id', item.id);

    var icon = el('span', 'notif-item-icon notif-type-' + String(item.type || 'SYSTEM').toLowerCase());
    icon.appendChild(el('i', 'uil ' + (TYPE_ICONS[item.type] || 'uil-bell')));
    row.appendChild(icon);

    var main = el('span', 'notif-item-main');
    main.appendChild(el('span', 'notif-item-title', item.title));
    if (item.body) main.appendChild(el('span', 'notif-item-body', item.body));
    main.appendChild(el('span', 'notif-item-time', timeAgo(item.createdAt)));
    row.appendChild(main);

    if (!item.read) row.appendChild(el('span', 'notif-item-dot'));

    if (opts.withActions) {
      var actions = el('span', 'notif-item-actions');
      if (!item.read) {
        var readBtn = el('button', 'notif-icon-action');
        readBtn.type = 'button';
        readBtn.title = 'Mark as read';
        readBtn.setAttribute('aria-label', 'Mark as read');
        readBtn.setAttribute('data-action', 'read');
        readBtn.appendChild(el('i', 'uil uil-check'));
        actions.appendChild(readBtn);
      }
      var delBtn = el('button', 'notif-icon-action');
      delBtn.type = 'button';
      delBtn.title = 'Delete';
      delBtn.setAttribute('aria-label', 'Delete notification');
      delBtn.setAttribute('data-action', 'delete');
      delBtn.appendChild(el('i', 'uil uil-trash-alt'));
      actions.appendChild(delBtn);
      row.appendChild(actions);
    }

    row.addEventListener('click', function (e) {
      var actionBtn = e.target.closest ? e.target.closest('[data-action]') : null;
      if (actionBtn) return; // handled by the page script
      if (!item.read) {
        // keepalive lets the request finish while we navigate away
        try {
          fetch('/notifications/' + encodeURIComponent(item.id) + '/read', {
            method: 'POST',
            credentials: 'same-origin',
            keepalive: true,
          });
        } catch (err) { /* ignore */ }
      }
    });
    return row;
  }

  // ──────────────────────────────────────────────
  // Platform detection
  // ──────────────────────────────────────────────

  var ua = navigator.userAgent || '';
  var isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var isAndroid = /Android/i.test(ua);
  var isStandalone =
    (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
    window.navigator.standalone === true;

  function deviceLabel() {
    var browser = /Edg\//.test(ua) ? 'Edge'
      : /OPR\//.test(ua) ? 'Opera'
      : /SamsungBrowser/.test(ua) ? 'Samsung Internet'
      : /Firefox\//.test(ua) ? 'Firefox'
      : /Chrome\//.test(ua) ? 'Chrome'
      : /Safari\//.test(ua) ? 'Safari'
      : 'Browser';
    var os = isIOS ? (/iPad/.test(ua) || navigator.maxTouchPoints > 1 && !/iPhone/.test(ua) ? 'iPad' : 'iPhone')
      : isAndroid ? 'Android'
      : /Windows/.test(ua) ? 'Windows'
      : /Mac OS X/.test(ua) ? 'macOS'
      : /CrOS/.test(ua) ? 'ChromeOS'
      : /Linux/.test(ua) ? 'Linux'
      : 'device';
    return (isStandalone ? 'App' : browser) + ' on ' + os;
  }

  function devicePlatform() {
    // Browser-based tokens are all Web Push; "desktop" only marks installed desktop PWAs for the device list.
    return isStandalone && !isIOS && !isAndroid ? 'desktop' : 'web';
  }

  // ──────────────────────────────────────────────
  // Firebase push manager
  // ──────────────────────────────────────────────

  var configPromise = null;
  var sdkPromise = null;

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var existing = document.querySelector('script[data-src="' + src + '"]');
      if (existing) {
        if (existing.getAttribute('data-loaded') === '1') return resolve();
        existing.addEventListener('load', function () { resolve(); });
        existing.addEventListener('error', function () { reject(new Error('Failed to load ' + src)); });
        return;
      }
      var s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.setAttribute('data-src', src);
      s.onload = function () { s.setAttribute('data-loaded', '1'); resolve(); };
      s.onerror = function () { reject(new Error('Failed to load ' + src)); };
      document.head.appendChild(s);
    });
  }

  function getConfig() {
    if (!configPromise) {
      configPromise = api('GET', '/notifications/push-config').catch(function (err) {
        configPromise = null;
        throw err;
      });
    }
    return configPromise;
  }

  function loadFirebase(config) {
    if (!sdkPromise) {
      sdkPromise = loadScript(FIREBASE_BASE + 'firebase-app-compat.js')
        .then(function () { return loadScript(FIREBASE_BASE + 'firebase-messaging-compat.js'); })
        .then(function () {
          var fb = window.firebase;
          if (!fb) throw new Error('Firebase SDK unavailable');
          var app = fb.apps && fb.apps.length ? fb.app() : fb.initializeApp({
            apiKey: config.apiKey,
            authDomain: config.authDomain,
            projectId: config.projectId,
            messagingSenderId: config.messagingSenderId,
            appId: config.appId,
          });
          // The compat SDK returns a plain boolean here (the modular SDK returns a Promise); accept both.
          return Promise.resolve(fb.messaging.isSupported()).then(function (ok) {
            if (!ok) throw new Error('unsupported');
            return fb.messaging(app);
          });
        })
        .catch(function (err) {
          sdkPromise = null;
          throw err;
        });
    }
    return sdkPromise;
  }

  function swRegistration() {
    if (!('serviceWorker' in navigator)) return Promise.reject(new Error('unsupported'));
    return navigator.serviceWorker.getRegistration('/').then(function (reg) {
      if (reg) return navigator.serviceWorker.ready;
      return navigator.serviceWorker.register('/sw.js', { scope: '/' }).then(function () {
        return navigator.serviceWorker.ready;
      });
    });
  }

  var PMPush = {
    /** Can this browser receive web push at all? */
    isSupported: function () {
      return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
    },

    /** iOS/iPadOS only allows web push from a home-screen installed app. */
    needsInstallFirst: function () {
      return isIOS && !isStandalone;
    },

    permission: function () {
      return 'Notification' in window ? Notification.permission : 'unsupported';
    },

    currentDeviceId: function () {
      try { return localStorage.getItem(DEVICE_ID_KEY); } catch (e) { return null; }
    },

    currentToken: function () {
      try { return localStorage.getItem(TOKEN_KEY); } catch (e) { return null; }
    },

    /**
     * Status for UI: 'unsupported' | 'install-required' | 'not-configured' | 'denied' | 'enabled' | 'available'
     */
    status: function () {
      if (PMPush.needsInstallFirst()) return Promise.resolve('install-required');
      if (!PMPush.isSupported()) return Promise.resolve('unsupported');
      return getConfig().then(function (cfg) {
        if (!cfg.enabled) return 'not-configured';
        var perm = PMPush.permission();
        if (perm === 'denied') return 'denied';
        if (perm === 'granted' && PMPush.currentToken()) return 'enabled';
        return 'available';
      }).catch(function () { return 'not-configured'; });
    },

    /** Must be called from a click/tap handler (browsers require a user gesture). */
    enable: function () {
      if (PMPush.needsInstallFirst()) {
        return Promise.reject(new Error('On iPhone and iPad, add this app to your Home Screen first (Share → Add to Home Screen), then turn on notifications from the installed app.'));
      }
      if (!PMPush.isSupported()) {
        return Promise.reject(new Error('This browser does not support push notifications.'));
      }
      // Ask for permission first, synchronously inside the gesture (Safari is strict about this).
      var permissionPromise = Notification.permission === 'granted'
        ? Promise.resolve('granted')
        : new Promise(function (resolve) {
            var maybe = Notification.requestPermission(resolve);
            if (maybe && typeof maybe.then === 'function') maybe.then(resolve);
          });

      return permissionPromise.then(function (perm) {
        if (perm !== 'granted') {
          throw new Error(perm === 'denied'
            ? 'Notifications are blocked for this site. Allow them in your browser or system settings, then try again.'
            : 'Permission was not granted.');
        }
        return PMPush.register(true);
      });
    },

    /** Get an FCM token and save it on the server. */
    register: function (force) {
      return getConfig().then(function (cfg) {
        if (!cfg.enabled || !cfg.config) throw new Error('Push notifications are not configured on the server yet.');
        return Promise.all([loadFirebase(cfg.config), swRegistration()]).then(function (res) {
          var messaging = res[0];
          var reg = res[1];
          return messaging.getToken({ vapidKey: cfg.config.vapidKey, serviceWorkerRegistration: reg });
        });
      }).then(function (token) {
        if (!token) throw new Error('Could not get a push token for this device.');
        var previous = PMPush.currentToken();
        var lastRefresh = 0;
        try { lastRefresh = parseInt(localStorage.getItem(TOKEN_REFRESHED_KEY) || '0', 10); } catch (e) { /* ignore */ }
        var stale = Date.now() - lastRefresh > 24 * 3600 * 1000;
        if (!force && previous === token && !stale) return token;

        var save = api('POST', '/notifications/devices', {
          token: token,
          platform: devicePlatform(),
          deviceLabel: deviceLabel(),
        });
        var dropOld = previous && previous !== token
          ? api('POST', '/notifications/devices/remove', { token: previous }).catch(function () {})
          : Promise.resolve();
        return Promise.all([save, dropOld]).then(function (results) {
          try {
            if (results[0] && results[0].deviceId) localStorage.setItem(DEVICE_ID_KEY, results[0].deviceId);
            localStorage.setItem(TOKEN_KEY, token);
            localStorage.setItem(TOKEN_REFRESHED_KEY, String(Date.now()));
          } catch (e) { /* ignore */ }
          document.dispatchEvent(new CustomEvent('pm:push-status-changed'));
          return token;
        });
      });
    },

    /** Stop push on this device only (other devices keep theirs). */
    disable: function () {
      var token = PMPush.currentToken();
      var serverDrop = token
        ? api('POST', '/notifications/devices/remove', { token: token }).catch(function () {})
        : Promise.resolve();
      var fcmDrop = getConfig().then(function (cfg) {
        if (!cfg.enabled || !cfg.config) return;
        return loadFirebase(cfg.config).then(function (messaging) { return messaging.deleteToken(); });
      }).catch(function () {});
      return Promise.all([serverDrop, fcmDrop]).then(function () {
        try {
          localStorage.removeItem(TOKEN_KEY);
          localStorage.removeItem(TOKEN_REFRESHED_KEY);
          localStorage.removeItem(DEVICE_ID_KEY);
        } catch (e) { /* ignore */ }
        document.dispatchEvent(new CustomEvent('pm:push-status-changed'));
      });
    },

    sendTest: function () {
      return api('POST', '/notifications/test', {});
    },
  };

  window.PMPush = PMPush;

  // Keep a granted device's token fresh (FCM rotates tokens; we re-save at most daily).
  function refreshTokenSilently() {
    if (!PMPush.isSupported() || PMPush.needsInstallFirst()) return;
    if (PMPush.permission() !== 'granted' || !PMPush.currentToken()) return;
    PMPush.register(false).catch(function () { /* silent */ });
  }

  // ──────────────────────────────────────────────
  // Navbar bell
  // ──────────────────────────────────────────────

  var bellBtn, bellCount, dropdown, listEl, markAllBtn, ctaEl, ctaBtn, ctaDesc;
  var lastUnread = -1;

  function setBadge(count) {
    if (!bellCount) return;
    lastUnread = count;
    if (count > 0) {
      bellCount.textContent = count > 99 ? '99+' : String(count);
      bellCount.classList.remove('hidden');
      bellBtn.setAttribute('aria-label', 'Notifications, ' + count + ' unread');
    } else {
      bellCount.textContent = '';
      bellCount.classList.add('hidden');
      bellBtn.setAttribute('aria-label', 'Notifications');
    }
    if (navigator.setAppBadge) {
      (count > 0 ? navigator.setAppBadge(count) : navigator.clearAppBadge()).catch(function () {});
    }
    document.dispatchEvent(new CustomEvent('pm:unread-changed', { detail: { count: count } }));
  }

  function refreshCount() {
    return api('GET', '/notifications/unread-count')
      .then(function (json) { setBadge(json.unreadCount || 0); })
      .catch(function () {});
  }

  function loadDropdown() {
    if (!listEl) return;
    api('GET', '/notifications/feed?limit=8')
      .then(function (json) {
        setBadge(json.unreadCount || 0);
        listEl.innerHTML = '';
        if (!json.items || !json.items.length) {
          var empty = el('div', 'notif-empty');
          empty.appendChild(el('i', 'uil uil-bell-slash'));
          empty.appendChild(el('span', '', "You're all caught up."));
          listEl.appendChild(empty);
          return;
        }
        json.items.forEach(function (item) { listEl.appendChild(renderItem(item)); });
      })
      .catch(function () {
        listEl.innerHTML = '';
        listEl.appendChild(el('div', 'notif-empty', 'Could not load notifications.'));
      });
  }

  function updateCta() {
    if (!ctaEl) return;
    PMPush.status().then(function (status) {
      var dismissedAt = 0;
      try { dismissedAt = parseInt(localStorage.getItem(CTA_DISMISSED_KEY) || '0', 10); } catch (e) { /* ignore */ }
      var show = (status === 'available' || status === 'install-required') && Date.now() - dismissedAt > 7 * 86400000;
      ctaEl.classList.toggle('hidden', !show);
      if (status === 'install-required' && ctaDesc && ctaBtn) {
        ctaDesc.textContent = 'On iPhone/iPad, tap Share → Add to Home Screen, then open the app to turn on alerts.';
        ctaBtn.textContent = 'How?';
      }
    });
  }

  function openDropdown() {
    dropdown.classList.add('active');
    bellBtn.setAttribute('aria-expanded', 'true');
    loadDropdown();
    updateCta();
  }

  function closeDropdown() {
    dropdown.classList.remove('active');
    bellBtn.setAttribute('aria-expanded', 'false');
  }

  function initBell() {
    bellBtn = document.getElementById('notifBellBtn');
    bellCount = document.getElementById('notifBellCount');
    dropdown = document.getElementById('notifDropdown');
    listEl = document.getElementById('notifDropdownList');
    markAllBtn = document.getElementById('notifMarkAllBtn');
    ctaEl = document.getElementById('notifPushCta');
    ctaBtn = document.getElementById('notifPushCtaBtn');
    ctaDesc = document.getElementById('notifPushCtaDesc');
    if (!bellBtn || !dropdown) return;

    bellBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      if (dropdown.classList.contains('active')) closeDropdown();
      else openDropdown();
    });
    document.addEventListener('click', function (e) {
      if (dropdown.classList.contains('active') && !dropdown.contains(e.target) && !bellBtn.contains(e.target)) {
        closeDropdown();
      }
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && dropdown.classList.contains('active')) {
        closeDropdown();
        bellBtn.focus();
      }
    });

    if (markAllBtn) {
      markAllBtn.addEventListener('click', function () {
        api('POST', '/notifications/read-all', {}).then(function () {
          loadDropdown();
          document.dispatchEvent(new CustomEvent('pm:notifications-changed'));
        });
      });
    }

    if (ctaBtn) {
      ctaBtn.addEventListener('click', function () {
        if (PMPush.needsInstallFirst()) {
          window.location.href = '/notifications?tab=settings#push';
          return;
        }
        ctaBtn.disabled = true;
        PMPush.enable()
          .then(function () {
            toast('Push notifications are on for this device.', 'success');
            ctaEl.classList.add('hidden');
          })
          .catch(function (err) {
            toast(err.message || 'Could not turn on push notifications.', 'warning');
            try { localStorage.setItem(CTA_DISMISSED_KEY, String(Date.now())); } catch (e) { /* ignore */ }
            ctaEl.classList.add('hidden');
          })
          .then(function () { ctaBtn.disabled = false; });
      });
    }

    refreshCount();
    setInterval(function () {
      if (document.visibilityState === 'visible') refreshCount();
    }, POLL_MS);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') refreshCount();
    });
  }

  // Service worker relays pushes to open pages so the badge updates instantly.
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', function (event) {
      var msg = event.data || {};
      if (msg.type === 'PUSH_RECEIVED') {
        refreshCount();
        if (dropdown && dropdown.classList.contains('active')) loadDropdown();
        document.dispatchEvent(new CustomEvent('pm:notifications-changed'));
      } else if (msg.type === 'PUSH_SUBSCRIPTION_CHANGED') {
        PMPush.register(true).catch(function () {});
      }
    });
  }

  document.addEventListener('pm:notifications-changed', function () { refreshCount(); });

  // Expose the renderer for the inbox page
  window.PMNotifications = { renderItem: renderItem, api: api, refreshCount: refreshCount, timeAgo: timeAgo };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { initBell(); setTimeout(refreshTokenSilently, 3000); });
  } else {
    initBell();
    setTimeout(refreshTokenSilently, 3000);
  }
})();
