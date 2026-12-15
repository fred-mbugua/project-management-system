// ══════════════════════════════════════════════════════════════════════
// Platform maintenance banner (loaded only when a banner is shown)
//  - shows start / end times in the viewer's own time zone (with its name)
//  - lets users dismiss the advance notice (remembered per window)
//  - during a lockdown (data-lock="1"), disables create / edit / delete in
//    the page so users learn up front that maintenance is underway. The
//    server enforces the same rule; this only spares a round trip.
//  - when the lockdown ends, lifts the UI lock and offers a refresh
// ══════════════════════════════════════════════════════════════════════
(function () {
  'use strict';

  var banner = document.getElementById('platformMaintenanceBanner');
  if (!banner || banner._pmBound) return;
  banner._pmBound = true;

  var id = banner.getAttribute('data-maintenance-id') || '';
  var state = banner.getAttribute('data-maintenance-state');
  var startsAt = new Date(banner.getAttribute('data-starts-at') || '');
  var endsAt = new Date(banner.getAttribute('data-ends-at') || '');
  var DISMISS_KEY = 'pm-maintenance-dismissed:' + id + ':' + startsAt.getTime();

  function toast(message, type) {
    if (window.PlatformUI && window.PlatformUI.toast) window.PlatformUI.toast(message, type || 'warning');
    else window.alert(message);
  }

  // ── Local times ───────────────────────────────────────────────────
  banner.querySelectorAll('[data-local-time]').forEach(function (el) {
    var d = new Date(el.getAttribute('data-local-time'));
    if (isNaN(d.getTime())) return;
    el.title = el.textContent;
    el.textContent = d.toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' });
  });

  // ── Dismiss the advance notice ────────────────────────────────────
  if (state === 'upcoming') {
    try {
      if (window.localStorage.getItem(DISMISS_KEY)) banner.classList.add('hidden');
    } catch (e) { /* storage unavailable */ }
    var dismiss = banner.querySelector('[data-dismiss-maintenance]');
    if (dismiss) {
      dismiss.addEventListener('click', function () {
        banner.classList.add('hidden');
        try { window.localStorage.setItem(DISMISS_KEY, '1'); } catch (e) { /* ignore */ }
      });
    }
  }

  if (banner.getAttribute('data-lock') !== '1') return;

  // ── Lockdown: block create / edit / delete in the page ────────────
  var message = 'Platform maintenance is underway. Creating, editing and deleting are paused until it ends; you can still view your data.';
  var ALLOWED_POSTS = [/^\/auth\/(login|logout)$/, /^\/notifications(\/|$)/, /^\/analytics\/consent$/, /^\/e\//];
  var FORM_PAGE = /\/(new|create|edit)$/i;
  var locked = true;

  function pathOf(url) {
    try {
      var u = new URL(url, window.location.href);
      if (u.origin !== window.location.origin) return null;
      return u.pathname.replace(/\/+$/, '') || '/';
    } catch (e) {
      return null;
    }
  }

  function isBlockedForm(form) {
    var method = (form.getAttribute('method') || 'GET').toUpperCase();
    var path = pathOf(form.getAttribute('action') || window.location.href);
    if (path === null) return false;
    if (method === 'GET') return false;
    return !ALLOWED_POSTS.some(function (re) { return re.test(path); });
  }

  function isBlockedLink(a) {
    var href = a.getAttribute('href');
    if (!href || href.charAt(0) === '#' || /^(mailto|tel|javascript):/i.test(href)) return false;
    var path = pathOf(href);
    return path !== null && path.indexOf('/auth/') !== 0 && FORM_PAGE.test(path);
  }

  function markDisabled() {
    document.querySelectorAll('form').forEach(function (form) {
      if (!isBlockedForm(form)) return;
      form.classList.add('pm-locked');
      form.querySelectorAll('button[type="submit"], button:not([type]), input[type="submit"]').forEach(function (btn) {
        btn.setAttribute('aria-disabled', 'true');
        btn.title = message;
      });
    });
    document.querySelectorAll('a[href]').forEach(function (a) {
      if (!isBlockedLink(a)) return;
      a.classList.add('pm-locked-link');
      a.setAttribute('aria-disabled', 'true');
      a.title = message;
    });
  }

  function unmark() {
    document.querySelectorAll('.pm-locked, .pm-locked-link').forEach(function (el) {
      el.classList.remove('pm-locked', 'pm-locked-link');
      el.removeAttribute('aria-disabled');
    });
    document.querySelectorAll('[aria-disabled="true"][title]').forEach(function (el) {
      if (el.title === message) {
        el.removeAttribute('aria-disabled');
        el.removeAttribute('title');
      }
    });
  }

  // Capture phase: runs before page scripts and the shared submit/confirm handlers.
  document.addEventListener('submit', function (e) {
    if (!locked) return;
    var form = e.target;
    if (!form || form.tagName !== 'FORM' || !isBlockedForm(form)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    toast(message, 'warning');
  }, true);

  document.addEventListener('click', function (e) {
    if (!locked) return;
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a || !isBlockedLink(a)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    toast(message, 'warning');
  }, true);

  // Background requests (drag & drop, inline edits) are refused by the server with 503
  // and X-Platform-Maintenance; tell the user why, whatever the page script does with it.
  if (window.fetch && !window.fetch._pmWrapped) {
    var origFetch = window.fetch;
    var lastToast = 0;
    var wrapped = function () {
      return origFetch.apply(this, arguments).then(function (res) {
        if (res && res.status === 503 && res.headers && res.headers.get('X-Platform-Maintenance') === '1' && Date.now() - lastToast > 4000) {
          lastToast = Date.now();
          toast(message, 'warning');
        }
        return res;
      });
    };
    wrapped._pmWrapped = true;
    window.fetch = wrapped;
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', markDisabled);
  else markDisabled();
  // Content added later (modals, lazy panels)
  if (window.MutationObserver) {
    var pending = false;
    new MutationObserver(function () {
      if (!locked || pending) return;
      pending = true;
      setTimeout(function () { pending = false; if (locked) markDisabled(); }, 200);
    }).observe(document.documentElement, { childList: true, subtree: true });
  }

  // ── Lift the lock in the page when the window ends ────────────────
  var endTimer = null;
  var pollTimer = null;

  function scheduleEnd(at) {
    clearTimeout(endTimer);
    var remaining = at.getTime() - Date.now();
    if (isNaN(remaining) || remaining >= 2147483647) return;
    endTimer = setTimeout(lift, Math.max(0, remaining) + 5000);
  }

  function lift() {
    if (!locked) return;
    locked = false;
    clearTimeout(endTimer);
    clearInterval(pollTimer);
    unmark();
    banner.classList.remove('notice-banner-danger', 'notice-banner-warning');
    banner.classList.add('notice-banner-success');
    var title = banner.querySelector('.notice-banner-title');
    var text = banner.querySelector('.notice-banner-text');
    if (title) title.textContent = 'Maintenance should now be complete';
    if (text) {
      text.textContent = 'Refresh the page to continue working. ';
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-sm btn-primary';
      btn.textContent = 'Refresh';
      btn.addEventListener('click', function () { window.location.reload(); });
      text.appendChild(btn);
    }
  }

  scheduleEnd(endsAt);

  // The admin may end, cancel or extend the maintenance: check now and then.
  pollTimer = setInterval(function () {
    if (!locked || document.hidden) return;
    fetch('/platform-status', { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) {
        if (!data) return;
        if (!data.lockdown) lift();
        else if (data.lockdownEndsAt) scheduleEnd(new Date(data.lockdownEndsAt));
      })
      .catch(function () { /* offline: keep the current state */ });
  }, 60000);
})();
