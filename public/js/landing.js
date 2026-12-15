(function () {
  'use strict';

  var CURRENCY_COOKIE = 'pmerp_pricing_currency';

  function persistPricingCurrency(currency) {
    var val = currency === 'USD' ? 'USD' : 'KES';
    var secureAttr = window.location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = CURRENCY_COOKIE + '=' + val + '; Path=/; Max-Age=2592000; SameSite=Lax' + secureAttr;
  }

  function applyPricingCurrency(currency, shouldPersist) {
    var active = currency === 'USD' ? 'USD' : 'KES';
    if (document.body) {
      document.body.setAttribute('data-pricing-currency', active);
    }

    document.querySelectorAll('[data-price-kes][data-price-usd]').forEach(function (el) {
      var nextText = active === 'USD' ? el.getAttribute('data-price-usd') : el.getAttribute('data-price-kes');
      if (nextText !== null) {
        el.textContent = nextText;
      }
    });

    document.querySelectorAll('[data-copy-kes][data-copy-usd]').forEach(function (el) {
      var nextCopy = active === 'USD' ? el.getAttribute('data-copy-usd') : el.getAttribute('data-copy-kes');
      if (nextCopy !== null) {
        el.textContent = nextCopy;
      }
    });

    document.querySelectorAll('[data-set-pricing-currency]').forEach(function (btn) {
      var btnCur = btn.getAttribute('data-set-pricing-currency');
      var isSelected = btnCur === active;
      btn.classList.toggle('is-active', isSelected);
      btn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
    });

    if (shouldPersist) {
      persistPricingCurrency(active);
    }
  }

  document.addEventListener('DOMContentLoaded', function () {
    var mobileToggle = document.getElementById('mobileNavToggle');
    var mobileDrawer = document.getElementById('mobileNavDrawer');
    if (mobileToggle && mobileDrawer) {
      mobileToggle.addEventListener('click', function () {
        var isOpen = mobileDrawer.classList.toggle('is-open');
        mobileToggle.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
        var icon = mobileToggle.querySelector('i');
        if (icon) icon.className = isOpen ? 'uil uil-times' : 'uil uil-bars';
      });
    }

    document.querySelectorAll('.faq-question').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var item = btn.closest('.faq-item');
        if (!item) return;
        var answer = item.querySelector('.faq-answer');
        if (!answer) return;
        var icon = btn.querySelector('i');
        var isCollapsed = answer.classList.toggle('is-collapsed');
        if (icon) {
          icon.className = isCollapsed ? 'uil uil-angle-down' : 'uil uil-angle-up';
        }
      });
    });

    // Global KES / USD switcher pill buttons
    document.querySelectorAll('[data-set-pricing-currency]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var targetCur = btn.getAttribute('data-set-pricing-currency');
        if (targetCur === 'KES' || targetCur === 'USD') {
          applyPricingCurrency(targetCur, true);
        }
      });
    });

    // Client-side timezone hint fallback when neither cookie nor Cloudflare geo header was present
    if (document.body && document.body.getAttribute('data-needs-tz-hint') === 'true') {
      try {
        var tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
        if (tz && tz !== 'Africa/Nairobi') {
          applyPricingCurrency('USD', true);
        }
      } catch (_err) {
        // Ignore environments without Intl timezone metadata
      }
    }

    // ── Interactive Screenshot Tab Switchers ──────────────────────────
    document.querySelectorAll('.shot-switcher').forEach(function (switcher) {
      var tabs = switcher.querySelectorAll('[data-shot-tab]');
      var panels = switcher.querySelectorAll('[data-shot-panel]');
      tabs.forEach(function (tab) {
        tab.addEventListener('click', function () {
          var targetKey = tab.getAttribute('data-shot-tab');
          tabs.forEach(function (t) {
            var isOn = t === tab;
            t.classList.toggle('is-active', isOn);
            t.setAttribute('aria-selected', isOn ? 'true' : 'false');
          });
          panels.forEach(function (panel) {
            var isMatch = panel.getAttribute('data-shot-panel') === targetKey;
            panel.hidden = !isMatch;
          });
        });
      });
    });

    // ── Accessible Click-to-Zoom Screenshot Lightbox ──────────────────
    var lightbox = document.getElementById('shotLightbox');
    var lbStage = document.getElementById('shotLightboxStage');
    var lbImg = document.getElementById('shotLightboxImg');
    var lbTitle = document.getElementById('shotLightboxTitle');
    var lbCounter = document.getElementById('shotLightboxCounter');
    var lbCaption = document.getElementById('shotLightboxCaption');
    var lbZoom = document.getElementById('shotLightboxZoom');
    var lbPrev = document.getElementById('shotLightboxPrev');
    var lbNext = document.getElementById('shotLightboxNext');
    var lbClose = document.getElementById('shotLightboxClose');

    var triggers = Array.prototype.slice.call(document.querySelectorAll('[data-lightbox-src]'));
    var currentIndex = -1;
    var lastFocusedEl = null;

    function isSafeLocalScreenshot(src) {
      return typeof src === 'string' && /^\/images\/screenshots\/[a-zA-Z0-9._-]+(?:\?v=[a-zA-Z0-9._%-]+)?$/.test(src);
    }

    function setLightboxZoomed(zoomed) {
      if (!lbStage || !lbZoom) return;
      var isOn = Boolean(zoomed);
      lbStage.classList.toggle('is-zoomed', isOn);
      lbZoom.setAttribute('aria-pressed', isOn ? 'true' : 'false');
      var icon = lbZoom.querySelector('i');
      if (icon) icon.className = isOn ? 'uil uil-search-minus' : 'uil uil-search-plus';
      if (!isOn) {
        lbStage.scrollTop = 0;
        lbStage.scrollLeft = 0;
      }
    }

    function renderLightboxSlide(index) {
      if (!lightbox || !lbImg || triggers.length === 0) return;
      var safeIdx = ((index % triggers.length) + triggers.length) % triggers.length;
      currentIndex = safeIdx;
      setLightboxZoomed(false);
      var trigger = triggers[safeIdx];
      var src = trigger.getAttribute('data-lightbox-src') || '';
      if (!isSafeLocalScreenshot(src)) return;

      var title = trigger.getAttribute('data-lightbox-title') || 'Application screenshot';
      var caption = trigger.getAttribute('data-lightbox-caption') || '';
      var imgEl = trigger.querySelector('img');
      var altText = (imgEl && imgEl.getAttribute('alt')) ? imgEl.getAttribute('alt') : title;

      lbImg.setAttribute('src', src);
      lbImg.setAttribute('alt', altText);
      if (lbTitle) lbTitle.textContent = title;
      if (lbCaption) lbCaption.textContent = caption;
      if (lbCounter) lbCounter.textContent = (safeIdx + 1) + ' / ' + triggers.length;
      if (lbPrev) lbPrev.disabled = triggers.length <= 1;
      if (lbNext) lbNext.disabled = triggers.length <= 1;
    }

    function openLightbox(index, opener) {
      if (!lightbox || triggers.length === 0) return;
      lastFocusedEl = opener || document.activeElement;
      renderLightboxSlide(index);
      lightbox.hidden = false;
      document.body.style.overflow = 'hidden';
      if (lbClose) lbClose.focus();
    }

    function closeLightbox() {
      if (!lightbox || lightbox.hidden) return;
      setLightboxZoomed(false);
      lightbox.hidden = true;
      document.body.style.overflow = '';
      if (lastFocusedEl && typeof lastFocusedEl.focus === 'function') {
        lastFocusedEl.focus();
      }
      lastFocusedEl = null;
    }

    if (lightbox && triggers.length > 0) {
      triggers.forEach(function (btn, idx) {
        btn.addEventListener('click', function () {
          openLightbox(idx, btn);
        });
      });

      document.querySelectorAll('[data-lightbox-open-sibling]').forEach(function (expandBtn) {
        expandBtn.addEventListener('click', function () {
          var card = expandBtn.closest('.shot-card');
          var targetTrigger = card ? card.querySelector('[data-lightbox-src]') : null;
          var idx = targetTrigger ? triggers.indexOf(targetTrigger) : -1;
          if (idx >= 0) {
            openLightbox(idx, expandBtn);
          }
        });
      });

      if (lbZoom) {
        lbZoom.addEventListener('click', function () {
          setLightboxZoomed(!lbStage || !lbStage.classList.contains('is-zoomed'));
        });
      }
      if (lbImg) {
        lbImg.addEventListener('click', function () {
          setLightboxZoomed(!lbStage || !lbStage.classList.contains('is-zoomed'));
        });
      }
      if (lbClose) {
        lbClose.addEventListener('click', closeLightbox);
      }
      if (lbPrev) {
        lbPrev.addEventListener('click', function () {
          renderLightboxSlide(currentIndex - 1);
        });
      }
      if (lbNext) {
        lbNext.addEventListener('click', function () {
          renderLightboxSlide(currentIndex + 1);
        });
      }

      lightbox.addEventListener('click', function (e) {
        if (e.target === lightbox) {
          closeLightbox();
        }
      });

      document.addEventListener('keydown', function (e) {
        if (lightbox.hidden) return;
        if (e.key === 'Escape') {
          closeLightbox();
        } else if (e.key === 'ArrowLeft' && triggers.length > 1) {
          renderLightboxSlide(currentIndex - 1);
        } else if (e.key === 'ArrowRight' && triggers.length > 1) {
          renderLightboxSlide(currentIndex + 1);
        }
      });
    }

    // ── Navigation Loading States on Primary Auth CTAs ────────────────
    var loadingLinks = Array.prototype.slice.call(document.querySelectorAll('[data-loading-link]'));
    loadingLinks.forEach(function (link) {
      link.addEventListener('click', function (e) {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        if (link.classList.contains('is-link-loading')) return;
        var label = link.getAttribute('data-loading-link') || 'Opening…';
        var span = link.querySelector('span');
        var icon = link.querySelector('i');
        if (span && !link.hasAttribute('data-orig-label')) {
          link.setAttribute('data-orig-label', span.textContent || '');
        }
        if (icon && !link.hasAttribute('data-orig-icon')) {
          link.setAttribute('data-orig-icon', icon.className || '');
        }
        link.classList.add('is-link-loading');
        link.setAttribute('aria-busy', 'true');
        if (span) span.textContent = label;
        if (icon) icon.className = 'uil uil-spinner-alt mk-spin';
      });
    });

    window.addEventListener('pageshow', function () {
      loadingLinks.forEach(function (link) {
        link.classList.remove('is-link-loading');
        link.removeAttribute('aria-busy');
        var origLabel = link.getAttribute('data-orig-label');
        var origIcon = link.getAttribute('data-orig-icon');
        var span = link.querySelector('span');
        var icon = link.querySelector('i');
        if (origLabel !== null && span) span.textContent = origLabel;
        if (origIcon !== null && icon) icon.className = origIcon;
      });
    });
  });
})();
