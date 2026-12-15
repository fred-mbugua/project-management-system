// ══════════════════════════════════════════════════════════════════════
// Messaging reports: size CSS bar charts and progress bars from data-*
// attributes (views carry no inline style attributes).
//   data-h="40"  -> height: 40%    data-w="40" -> width: 40%
//   data-grow="3" -> flex-grow: 3
// ══════════════════════════════════════════════════════════════════════
(function () {
  'use strict';
  function num(v) {
    var n = parseFloat(v);
    return isFinite(n) && n >= 0 ? n : 0;
  }
  document.querySelectorAll('[data-h]').forEach(function (el) {
    el.style.height = Math.min(100, num(el.getAttribute('data-h'))) + '%';
  });
  document.querySelectorAll('[data-w]').forEach(function (el) {
    el.style.width = Math.min(100, num(el.getAttribute('data-w'))) + '%';
  });
  document.querySelectorAll('[data-grow]').forEach(function (el) {
    el.style.flexGrow = String(num(el.getAttribute('data-grow')));
  });
})();
