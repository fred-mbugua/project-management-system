/* ═══════════════════════════════════════════════════════════════════
   Help Centre: instant search, keyboard shortcuts, mobile topic menu
   and "On this page" highlighting. Works without JS via /docs/search.
   ═══════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  var searchForm = document.querySelector('[data-docs-search][data-index-url]');
  var INDEX_URL = (searchForm && searchForm.getAttribute('data-index-url')) || '/docs/search-index.json';
  var MAX_RESULTS = 8;
  var indexPromise = null;

  function loadIndex() {
    if (!indexPromise) {
      indexPromise = fetch(INDEX_URL, { credentials: 'same-origin' })
        .then(function (r) { return r.ok ? r.json() : []; })
        .then(function (items) {
          return items.map(function (it) {
            return {
              t: it.t, u: it.u, d: it.d, c: it.c, x: it.x,
              lt: it.t.toLowerCase(), lk: (it.k || '').toLowerCase(), lh: (it.h || '').toLowerCase(),
              ld: it.d.toLowerCase(), lx: it.x.toLowerCase()
            };
          });
        })
        .catch(function () { indexPromise = null; return []; });
    }
    return indexPromise;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function escapeRegExp(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

  function highlight(text, terms) {
    if (!terms.length) return escapeHtml(text);
    var re = new RegExp('(' + terms.map(escapeRegExp).join('|') + ')', 'gi');
    return text.split(re).map(function (piece, i) {
      return i % 2 === 1 ? '<mark>' + escapeHtml(piece) + '</mark>' : escapeHtml(piece);
    }).join('');
  }

  function snippet(item, terms) {
    var pos = -1;
    terms.forEach(function (t) {
      var p = item.lx.indexOf(t);
      if (p >= 0 && (pos < 0 || p < pos)) pos = p;
    });
    if (pos < 0) return highlight(item.d, terms);
    var start = Math.max(0, pos - 50);
    var end = Math.min(item.x.length, pos + 110);
    return (start > 0 ? '…' : '') + highlight(item.x.slice(start, end), terms) + (end < item.x.length ? '…' : '');
  }

  function search(items, query) {
    var q = query.toLowerCase().trim();
    var terms = q.split(/\s+/).filter(function (t) { return t.length > 1; });
    if (!terms.length) return { results: [], terms: [] };
    var scored = [];
    items.forEach(function (it) {
      var score = 0;
      var all = true;
      terms.forEach(function (t) {
        var s = 0;
        if (it.lt.indexOf(t) >= 0) s += 10;
        if (it.lk.indexOf(t) >= 0) s += 6;
        if (it.lh.indexOf(t) >= 0) s += 4;
        if (it.ld.indexOf(t) >= 0) s += 3;
        if (it.lx.indexOf(t) >= 0) s += 1;
        if (!s) all = false;
        score += s;
      });
      if (it.lt.indexOf(q) >= 0) score += 15;
      if (it.lk.indexOf(q) >= 0) score += 8;
      if (!all) score = Math.floor(score / 3);
      if (score > 0) scored.push({ item: it, score: score });
    });
    scored.sort(function (a, b) { return b.score - a.score; });
    return { results: scored.slice(0, MAX_RESULTS).map(function (s) { return s.item; }), terms: terms };
  }

  function initSearch(form) {
    var input = form.querySelector('[data-docs-search-input]');
    var panel = form.querySelector('[data-docs-search-results]');
    if (!input || !panel) return;
    var activeIndex = -1;
    var debounce = null;

    function options() { return panel.querySelectorAll('[data-docs-option]'); }

    function close() {
      panel.hidden = true;
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
      activeIndex = -1;
    }

    function setActive(i) {
      var opts = options();
      if (!opts.length) return;
      activeIndex = (i + opts.length) % opts.length;
      for (var k = 0; k < opts.length; k++) {
        var on = k === activeIndex;
        opts[k].classList.toggle('is-active', on);
        opts[k].setAttribute('aria-selected', on ? 'true' : 'false');
        if (on) {
          input.setAttribute('aria-activedescendant', opts[k].id);
          opts[k].scrollIntoView({ block: 'nearest' });
        }
      }
    }

    function render(query) {
      var q = query.trim();
      if (q.length < 2) { close(); return; }
      loadIndex().then(function (items) {
        if (input.value.trim() !== q) return;
        var out = search(items, q);
        var html = '';
        var base = input.id + '-opt-';
        if (!out.results.length) {
          html = '<span class="docs-search-empty">No guides found for “' + escapeHtml(q) + '”.</span>';
        } else {
          out.results.forEach(function (r, i) {
            html += '<a class="docs-search-option" role="option" aria-selected="false" id="' + base + i + '" data-docs-option href="' + escapeHtml(r.u) + '">' +
              '<span class="docs-search-option-cat">' + escapeHtml(r.c) + '</span>' +
              '<span class="docs-search-option-title">' + highlight(r.t, out.terms) + '</span>' +
              '<span class="docs-search-option-snippet">' + snippet(r, out.terms) + '</span></a>';
          });
        }
        html += '<a class="docs-search-all" role="option" aria-selected="false" id="' + base + 'all" data-docs-option href="/docs/search?q=' +
          encodeURIComponent(q) + '">See all results for “' + escapeHtml(q) + '” →</a>';
        panel.innerHTML = html;
        panel.hidden = false;
        input.setAttribute('aria-expanded', 'true');
        activeIndex = -1;
      });
    }

    input.addEventListener('focus', function () {
      loadIndex();
      if (input.value.trim().length >= 2) render(input.value);
    });
    input.addEventListener('input', function () {
      clearTimeout(debounce);
      debounce = setTimeout(function () { render(input.value); }, 80);
    });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') { e.preventDefault(); if (panel.hidden) render(input.value); else setActive(activeIndex + 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(activeIndex - 1); }
      else if (e.key === 'Escape') { if (!panel.hidden) { e.preventDefault(); close(); } else { input.blur(); } }
      else if (e.key === 'Enter' && activeIndex >= 0) {
        var opt = options()[activeIndex];
        if (opt) { e.preventDefault(); window.location.href = opt.getAttribute('href'); }
      }
    });
    document.addEventListener('click', function (e) {
      if (!form.contains(e.target)) close();
    });
  }

  function initShortcuts() {
    document.addEventListener('keydown', function (e) {
      var tag = (e.target && e.target.tagName) || '';
      var typing = /INPUT|TEXTAREA|SELECT/.test(tag) || (e.target && e.target.isContentEditable);
      var isSlash = e.key === '/' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey;
      var isCmdK = (e.key === 'k' || e.key === 'K') && (e.ctrlKey || e.metaKey);
      if (!isSlash && !isCmdK) return;
      var inputs = document.querySelectorAll('[data-docs-search-input]');
      for (var i = 0; i < inputs.length; i++) {
        if (inputs[i].offsetParent !== null) {
          e.preventDefault();
          inputs[i].focus();
          inputs[i].select();
          return;
        }
      }
    });
  }

  function initNavToggle() {
    var btn = document.querySelector('[data-docs-nav-toggle]');
    var nav = document.getElementById('docsNav');
    if (!btn || !nav) return;
    btn.addEventListener('click', function () {
      var open = nav.classList.toggle('is-open');
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
  }

  function initTocSpy() {
    var links = document.querySelectorAll('[data-docs-toc-link]');
    if (!links.length || !('IntersectionObserver' in window)) return;
    var map = {};
    var headings = [];
    links.forEach(function (a) {
      var id = decodeURIComponent(a.getAttribute('href').slice(1));
      var h = document.getElementById(id);
      if (h) { map[id] = a; headings.push(h); }
    });
    var visible = {};
    var observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) { visible[en.target.id] = en.isIntersecting; });
      var current = null;
      for (var i = 0; i < headings.length; i++) {
        if (visible[headings[i].id]) { current = headings[i].id; break; }
      }
      if (!current) {
        // Nothing in view: keep the last heading above the viewport active.
        for (var j = headings.length - 1; j >= 0; j--) {
          if (headings[j].getBoundingClientRect().top < 120) { current = headings[j].id; break; }
        }
      }
      links.forEach(function (a) { a.classList.remove('is-active'); });
      if (current && map[current]) map[current].classList.add('is-active');
    }, { rootMargin: '-80px 0px -60% 0px', threshold: 0 });
    headings.forEach(function (h) { observer.observe(h); });
  }

  function init() {
    document.querySelectorAll('[data-docs-search]').forEach(initSearch);
    initShortcuts();
    initNavToggle();
    initTocSpy();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
