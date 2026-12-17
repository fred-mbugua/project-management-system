/**
 * ══════════════════════════════════════════════════════════════════════
 * PM & ERP SaaS - Top-bar global search
 *  - Suggestions while typing, grouped by module
 *  - Arrow keys + Enter open a result; Enter alone opens /search
 * Without JavaScript the form still submits to /search.
 * ══════════════════════════════════════════════════════════════════════
 */
(function () {
  'use strict';

  var MIN_LENGTH = 2;
  var DEBOUNCE_MS = 250;

  var form = document.getElementById('globalSearchForm');
  var input = document.getElementById('globalSearch');
  var panel = document.getElementById('globalSearchResults');
  if (!form || !input || !panel) return;

  var timer = null;
  var controller = null;
  var links = [];
  var active = -1;

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function humanize(value) {
    var text = String(value || '').replace(/_/g, ' ').trim().toLowerCase();
    return text ? text.charAt(0).toUpperCase() + text.slice(1) : '';
  }

  function term() {
    return input.value.replace(/\s+/g, ' ').trim();
  }

  function open() {
    panel.classList.remove('hidden');
    input.setAttribute('aria-expanded', 'true');
  }

  function close() {
    panel.classList.add('hidden');
    input.setAttribute('aria-expanded', 'false');
    setActive(-1);
  }

  function cancel() {
    clearTimeout(timer);
    if (controller) controller.abort();
    controller = null;
  }

  function setActive(index) {
    if (links[active]) {
      links[active].classList.remove('is-active');
      links[active].setAttribute('aria-selected', 'false');
    }
    active = index;
    if (links[active]) {
      links[active].classList.add('is-active');
      links[active].setAttribute('aria-selected', 'true');
      links[active].scrollIntoView({ block: 'nearest' });
      input.setAttribute('aria-activedescendant', links[active].id);
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  }

  function addLink(node, url) {
    node.href = url;
    node.id = 'globalSearchOption' + links.length;
    node.tabIndex = -1;
    node.setAttribute('role', 'option');
    node.setAttribute('aria-selected', 'false');
    links.push(node);
    return node;
  }

  function reset() {
    setActive(-1);
    links = [];
    panel.textContent = '';
  }

  function showMessage(text) {
    reset();
    panel.appendChild(el('div', 'global-search-empty', text));
    open();
  }

  function render(data, q) {
    reset();
    if (!data.groups.length) {
      showMessage(data.failed ? 'Search is unavailable right now. Please try again.' : 'Nothing matches “' + q + '”');
      return;
    }
    data.groups.forEach(function (group) {
      var section = el('div', 'global-search-group');
      section.setAttribute('role', 'group');
      section.setAttribute('aria-label', group.label);
      section.appendChild(el('div', 'global-search-group-title', group.label));
      group.items.forEach(function (item) {
        var row = addLink(el('a', 'global-search-item'), item.url);
        row.appendChild(el('i', 'uil ' + group.icon));
        var text = el('span', 'global-search-text');
        text.appendChild(el('span', 'global-search-title', item.title));
        if (item.subtitle) text.appendChild(el('span', 'global-search-subtitle', item.subtitle));
        row.appendChild(text);
        if (item.status) row.appendChild(el('span', 'global-search-status', humanize(item.status)));
        section.appendChild(row);
      });
      panel.appendChild(section);
    });
    var label = data.total === 1 ? 'See 1 result' : 'See all ' + data.total + ' results';
    panel.appendChild(addLink(el('a', 'global-search-all', label), '/search?q=' + encodeURIComponent(q)));
    open();
  }

  function load() {
    var q = term();
    cancel();
    if (q.length < MIN_LENGTH) {
      close();
      return;
    }
    var current = new AbortController();
    controller = current;
    fetch('/search/suggest?q=' + encodeURIComponent(q), {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      signal: current.signal,
    })
      .then(function (res) {
        if ((res.headers.get('content-type') || '').indexOf('application/json') === -1) throw new Error('Unexpected response');
        return res.json().then(function (data) {
          if (current !== controller) return;
          if (!res.ok) showMessage(data.message || 'Search is unavailable right now.');
          else render(data, q);
        });
      })
      .catch(function () {
        if (current !== controller) return; // superseded by a newer search
        showMessage('Could not search. Check your connection and try again.');
      });
  }

  input.addEventListener('input', function () {
    cancel();
    if (term().length < MIN_LENGTH) {
      close();
      return;
    }
    timer = setTimeout(load, DEBOUNCE_MS);
  });

  input.addEventListener('focus', function () {
    if (term().length >= MIN_LENGTH && panel.classList.contains('hidden')) load();
  });

  input.addEventListener('keydown', function (e) {
    if (e.isComposing) return;
    var isOpen = !panel.classList.contains('hidden');
    if (e.key === 'Escape') {
      cancel();
      close();
    } else if (isOpen && links.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      var step = e.key === 'ArrowDown' ? 1 : -1;
      setActive(active === -1 && step === -1 ? links.length - 1 : (active + step + links.length) % links.length);
    } else if (isOpen && e.key === 'Enter' && links[active]) {
      e.preventDefault();
      links[active].click();
    }
  });

  form.addEventListener('submit', function (e) {
    if (!term()) e.preventDefault();
    cancel();
  });

  document.addEventListener('click', function (e) {
    if (!form.contains(e.target)) {
      cancel();
      close();
    }
  });
  form.addEventListener('focusout', function (e) {
    if (e.relatedTarget && !form.contains(e.relatedTarget)) close();
  });
})();
