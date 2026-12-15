// ══════════════════════════════════════════════════════════════════════
// RichEditor: a small dependency-free WYSIWYG editor for email content.
//  - toolbar: block style, bold/italic/underline/strike, colours,
//    alignment, lists, indent, links, CTA buttons, images, divider,
//    personalisation tokens, clear formatting, undo/redo, HTML source
//  - pasted content is cleaned (scripts, classes, Office markup removed)
//  - keeps a hidden <textarea data-target> in sync for normal form posts
// The server sanitises the HTML again before it is stored or sent.
// Usage: <div data-rich-editor data-target="textareaId"> … </div>
// ══════════════════════════════════════════════════════════════════════
(function () {
  'use strict';

  var ALLOWED_TAGS = {
    H1: 1, H2: 1, H3: 1, H4: 1, P: 1, BR: 1, HR: 1, DIV: 1, SPAN: 1, STRONG: 1, B: 1, EM: 1, I: 1, U: 1, S: 1, STRIKE: 1,
    SUB: 1, SUP: 1, A: 1, UL: 1, OL: 1, LI: 1, BLOCKQUOTE: 1, PRE: 1, CODE: 1, IMG: 1, TABLE: 1, THEAD: 1, TBODY: 1,
    TR: 1, TH: 1, TD: 1, FONT: 1, SMALL: 1,
  };
  var DROP_WITH_CONTENT = { SCRIPT: 1, STYLE: 1, IFRAME: 1, OBJECT: 1, EMBED: 1, META: 1, LINK: 1, TITLE: 1, HEAD: 1, svg: 1, SVG: 1 };
  var ALLOWED_ATTRS = { href: 1, src: 1, alt: 1, title: 1, style: 1, width: 1, height: 1, colspan: 1, rowspan: 1, align: 1, color: 1, 'data-button': 1, target: 1 };

  function safeUrl(url, forImage) {
    var u = String(url || '').trim();
    if (/^https?:\/\//i.test(u) || /^mailto:/i.test(u) || /^tel:/i.test(u)) return u;
    if (forImage && /^data:image\/(png|jpe?g|gif|webp);base64,/i.test(u)) return u;
    return '';
  }

  /** Clean a DOM subtree in place: unknown tags are unwrapped, dangerous ones removed, attributes filtered. */
  function cleanNode(root) {
    var walker = Array.prototype.slice.call(root.querySelectorAll('*'));
    walker.forEach(function (el) {
      if (!el.parentNode) return;
      var tag = el.tagName;
      if (DROP_WITH_CONTENT[tag]) {
        el.parentNode.removeChild(el);
        return;
      }
      if (!ALLOWED_TAGS[tag]) {
        while (el.firstChild) el.parentNode.insertBefore(el.firstChild, el);
        el.parentNode.removeChild(el);
        return;
      }
      Array.prototype.slice.call(el.attributes).forEach(function (attr) {
        var name = attr.name.toLowerCase();
        if (!ALLOWED_ATTRS[name] || name.indexOf('on') === 0) {
          el.removeAttribute(attr.name);
          return;
        }
        if (name === 'href' || name === 'src') {
          var clean = safeUrl(attr.value, name === 'src');
          if (clean) el.setAttribute(name, clean);
          else el.removeAttribute(attr.name);
        }
        if (name === 'style' && /expression|url\s*\(|javascript:/i.test(attr.value)) el.removeAttribute('style');
      });
    });
    // Strip Office comments
    var it = document.createNodeIterator(root, NodeFilter.SHOW_COMMENT);
    var c;
    var comments = [];
    while ((c = it.nextNode())) comments.push(c);
    comments.forEach(function (n) { n.parentNode && n.parentNode.removeChild(n); });
    return root;
  }

  function cleanHtml(html) {
    var tpl = document.createElement('template');
    tpl.innerHTML = String(html || '');
    cleanNode(tpl.content);
    var div = document.createElement('div');
    div.appendChild(tpl.content.cloneNode(true));
    return div.innerHTML;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function RichEditor(container) {
    this.container = container;
    this.surface = container.querySelector('.rich-surface');
    this.source = container.querySelector('.rich-source');
    this.toolbar = container.querySelector('.rich-toolbar');
    this.wordCount = container.querySelector('[data-word-count]');
    this.target = document.getElementById(container.getAttribute('data-target'));
    this.sourceMode = false;
    this.savedRange = null;
    this.init();
  }

  RichEditor.prototype.init = function () {
    var self = this;
    try {
      document.execCommand('defaultParagraphSeparator', false, 'p');
      document.execCommand('styleWithCSS', false, true);
    } catch (e) { /* older browsers */ }

    this.surface.innerHTML = cleanHtml(this.target ? this.target.value : '') || '<p><br></p>';

    this.toolbar.addEventListener('mousedown', function (e) {
      // Keep the text selection while clicking toolbar buttons.
      if (e.target.closest('button')) e.preventDefault();
    });
    this.toolbar.addEventListener('click', function (e) {
      var btn = e.target.closest('button');
      if (!btn) return;
      var cmd = btn.getAttribute('data-cmd');
      var action = btn.getAttribute('data-action');
      if (cmd) self.exec(cmd, null);
      else if (action) self.runAction(action, btn);
    });
    // Remember the caret / selection inside the editor as it changes, so toolbar controls that
    // take focus (searchable dropdowns, colour pickers) still apply to the text the user picked.
    document.addEventListener('selectionchange', function () { self.saveSelection(); });

    this.toolbar.querySelectorAll('select[data-cmd], input[type="color"][data-cmd]').forEach(function (el) {
      el.addEventListener('focus', function () { self.saveSelection(); });
      el.addEventListener('change', function () {
        self.restoreSelection();
        var cmd = el.getAttribute('data-cmd');
        var value = el.value;
        if (cmd === 'formatBlock') value = '<' + value + '>';
        self.exec(cmd, value);
        if (el._searchableSelect) el._searchableSelect.sync();
      });
    });
    var tokenSel = this.toolbar.querySelector('select[data-action="token"]');
    if (tokenSel) {
      tokenSel.addEventListener('focus', function () { self.saveSelection(); });
      tokenSel.addEventListener('change', function () {
        if (!tokenSel.value) return;
        self.restoreSelection();
        self.exec('insertText', tokenSel.value);
        tokenSel.value = '';
        if (tokenSel._searchableSelect) tokenSel._searchableSelect.sync();
      });
    }

    this.surface.addEventListener('paste', function (e) {
      var data = e.clipboardData;
      if (!data) return;
      e.preventDefault();
      var html = data.getData('text/html');
      if (html) {
        self.exec('insertHTML', cleanHtml(html));
      } else {
        var text = data.getData('text/plain') || '';
        var paragraphs = text.split(/\r?\n\r?\n/).map(function (p) {
          return '<p>' + escapeHtml(p).replace(/\r?\n/g, '<br>') + '</p>';
        });
        self.exec('insertHTML', paragraphs.join(''));
      }
    });

    this.surface.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        self.runAction('link');
      }
    });

    ['input', 'keyup', 'mouseup', 'blur'].forEach(function (evt) {
      self.surface.addEventListener(evt, function () {
        self.sync();
        self.updateState();
      });
    });
    document.addEventListener('selectionchange', function () {
      if (document.activeElement === self.surface) self.updateState();
    });

    var form = this.container.closest('form');
    if (form) form.addEventListener('submit', function () { self.sync(); });
    this.sync();
  };

  RichEditor.prototype.saveSelection = function () {
    var sel = window.getSelection();
    if (sel && sel.rangeCount && this.surface.contains(sel.anchorNode)) this.savedRange = sel.getRangeAt(0).cloneRange();
  };

  RichEditor.prototype.restoreSelection = function () {
    this.surface.focus();
    if (!this.savedRange) return;
    var sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(this.savedRange);
  };

  RichEditor.prototype.exec = function (cmd, value) {
    if (this.sourceMode) return;
    this.surface.focus();
    document.execCommand(cmd, false, value);
    this.sync();
    this.updateState();
  };

  RichEditor.prototype.runAction = function (action, btn) {
    var self = this;
    this.saveSelection();
    if (action === 'link') {
      var url = window.prompt('Link address (https://…)', 'https://');
      if (!url) return;
      var clean = safeUrl(url, false);
      if (!clean) { window.alert('Use a full address starting with https://, mailto: or tel:'); return; }
      this.restoreSelection();
      var sel = window.getSelection();
      if (sel && sel.isCollapsed) this.exec('insertHTML', '<a href="' + escapeHtml(clean) + '">' + escapeHtml(clean) + '</a>');
      else this.exec('createLink', clean);
    } else if (action === 'button') {
      var label = window.prompt('Button text', 'Learn more');
      if (!label) return;
      var href = safeUrl(window.prompt('Button link (https://…)', 'https://') || '', false);
      if (!href) { window.alert('Use a full address starting with https://'); return; }
      this.restoreSelection();
      this.exec('insertHTML', '<p style="text-align: center"><a href="' + escapeHtml(href) + '" data-button="1">' + escapeHtml(label) + '</a></p><p><br></p>');
    } else if (action === 'image') {
      var src = safeUrl(window.prompt('Image address (https://…)', 'https://') || '', true);
      if (!src) { window.alert('Use a full image address starting with https://'); return; }
      var alt = window.prompt('Describe the image (for screen readers)', '') || '';
      this.restoreSelection();
      this.exec('insertHTML', '<p><img src="' + escapeHtml(src) + '" alt="' + escapeHtml(alt) + '" style="max-width: 100%; height: auto"></p>');
    } else if (action === 'source') {
      this.toggleSource(btn);
    }
    void self;
  };

  RichEditor.prototype.toggleSource = function (btn) {
    if (!this.source) return;
    if (!this.sourceMode) {
      this.source.value = this.surface.innerHTML;
      this.source.classList.remove('hidden');
      this.surface.classList.add('hidden');
      this.sourceMode = true;
      this.container.classList.add('is-source');
      this.source.focus();
    } else {
      this.surface.innerHTML = cleanHtml(this.source.value) || '<p><br></p>';
      this.source.classList.add('hidden');
      this.surface.classList.remove('hidden');
      this.sourceMode = false;
      this.container.classList.remove('is-source');
      this.surface.focus();
    }
    if (btn) btn.setAttribute('aria-pressed', this.sourceMode ? 'true' : 'false');
    this.sync();
  };

  RichEditor.prototype.getHtml = function () {
    var html = this.sourceMode ? cleanHtml(this.source.value) : this.surface.innerHTML;
    return html === '<p><br></p>' ? '' : html;
  };

  RichEditor.prototype.sync = function () {
    if (this.target) this.target.value = this.getHtml();
    if (this.wordCount) {
      var text = (this.sourceMode ? cleanHtml(this.source.value) : this.surface.innerText || '').replace(/<[^>]+>/g, ' ');
      var words = text.trim() ? text.trim().split(/\s+/).length : 0;
      this.wordCount.textContent = words + (words === 1 ? ' word' : ' words');
    }
  };

  RichEditor.prototype.updateState = function () {
    this.toolbar.querySelectorAll('button[data-cmd]').forEach(function (btn) {
      var cmd = btn.getAttribute('data-cmd');
      var active = false;
      try { active = document.queryCommandState(cmd); } catch (e) { active = false; }
      btn.classList.toggle('is-active', Boolean(active));
    });
  };

  window.RichEditor = {
    cleanHtml: cleanHtml,
    instances: [],
  };

  document.querySelectorAll('[data-rich-editor]').forEach(function (el) {
    window.RichEditor.instances.push(new RichEditor(el));
  });
})();
