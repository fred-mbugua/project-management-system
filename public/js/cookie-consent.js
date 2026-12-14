/* ══════════════════════════════════════════════════════════════════════
   Cookie consent notice
   - Shows the notice when no choice has been stored (works on cached pages)
   - Saves the choice via POST /analytics/consent
   - Any element with [data-cookie-settings] reopens the notice
   ══════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  var COOKIE = 'pm_cookie_consent';

  function readChoice() {
    var match = document.cookie.match(new RegExp('(?:^|; )' + COOKIE + '=([^;]*)'));
    return match ? decodeURIComponent(match[1]) : '';
  }

  function init() {
    var banner = document.getElementById('cookieConsent');
    if (!banner) return;

    var choice = readChoice();
    if (choice !== 'accepted' && choice !== 'declined') {
      banner.hidden = false;
    }

    banner.addEventListener('click', function (event) {
      var btn = event.target.closest('[data-cookie-choice]');
      if (!btn) return;
      var value = btn.getAttribute('data-cookie-choice');
      var buttons = banner.querySelectorAll('button');
      buttons.forEach(function (b) { b.disabled = true; });

      fetch('/analytics/consent', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ choice: value })
      })
        .catch(function () {
          // Offline / blocked: remember the choice client-side so the notice does not nag
          var maxAge = 365 * 24 * 60 * 60;
          document.cookie = COOKIE + '=' + value + '; Max-Age=' + maxAge + '; Path=/; SameSite=Lax' +
            (location.protocol === 'https:' ? '; Secure' : '');
        })
        .finally(function () {
          banner.hidden = true;
          buttons.forEach(function (b) { b.disabled = false; });
        });
    });

    document.addEventListener('click', function (event) {
      var trigger = event.target.closest('[data-cookie-settings]');
      if (!trigger) return;
      event.preventDefault();
      banner.hidden = false;
      var focusTarget = banner.querySelector('.cookie-accept');
      if (focusTarget) focusTarget.focus();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
