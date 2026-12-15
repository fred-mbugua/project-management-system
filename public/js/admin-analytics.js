/* ══════════════════════════════════════════════════════════════════════
   Platform Analytics charts (dependency-free SVG)
   - Line chart with crosshair tooltip (website traffic)
   - Bar chart with per-bar tooltip (app usage)
   - Stacked bar chart with per-bar tooltip (platform revenue)
   Colours come from CSS classes (.s1/.s2/.s3) so light/dark themes apply.
   Data is read from <script type="application/json" id="analyticsChartData">.
   ══════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var intFmt = new Intl.NumberFormat('en-KE', { maximumFractionDigits: 0 });
  var moneyFmt = new Intl.NumberFormat('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  var compactFmt = new Intl.NumberFormat('en-KE', { notation: 'compact', maximumFractionDigits: 1 });

  function el(name, attrs, parent) {
    var node = document.createElementNS(SVG_NS, name);
    if (attrs) Object.keys(attrs).forEach(function (k) { node.setAttribute(k, attrs[k]); });
    if (parent) parent.appendChild(node);
    return node;
  }

  function parseYmd(s) {
    var p = String(s).split('-');
    return { y: +p[0], m: +p[1] - 1, d: +p[2] };
  }

  function bucketLabel(s, granularity, long) {
    var p = parseYmd(s);
    if (granularity === 'month') return MONTHS[p.m] + ' ' + p.y;
    var base = p.d + ' ' + MONTHS[p.m] + (long ? ' ' + p.y : '');
    return granularity === 'week' ? (long ? 'Week of ' : '') + base : base;
  }

  function niceMax(v) {
    if (v <= 0) return 4;
    var exp = Math.pow(10, Math.floor(Math.log10(v)));
    var f = v / exp;
    var nice = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
    var max = nice * exp;
    // Keep 4 whole-number steps for small integer counts
    if (max < 4) max = 4;
    return max;
  }

  function setupFrame(container, opts) {
    container.innerHTML = '';
    var width = Math.max(container.clientWidth, 280);
    var height = container.clientHeight || 260;
    var m = { top: 12, right: opts.rightPad || 16, bottom: 26, left: opts.leftPad || 44 };
    var svg = el('svg', { viewBox: '0 0 ' + width + ' ' + height, preserveAspectRatio: 'none', 'aria-hidden': 'true' }, container);
    var tooltip = document.createElement('div');
    tooltip.className = 'viz-tooltip';
    container.appendChild(tooltip);
    return { svg: svg, tooltip: tooltip, width: width, height: height, m: m, iw: width - m.left - m.right, ih: height - m.top - m.bottom };
  }

  function drawYAxis(f, max, fmt) {
    var steps = 4;
    for (var i = 0; i <= steps; i++) {
      var v = (max / steps) * i;
      var y = f.m.top + f.ih - (v / max) * f.ih;
      el('line', { x1: f.m.left, x2: f.m.left + f.iw, y1: y, y2: y, class: i === 0 ? 'baseline' : 'grid-line' }, f.svg);
      var t = el('text', { x: f.m.left - 8, y: y + 4, 'text-anchor': 'end', class: 'axis-label' }, f.svg);
      t.textContent = fmt(v);
    }
  }

  function drawXLabels(f, points, xFor, granularity) {
    var maxLabels = Math.max(2, Math.floor(f.iw / 72));
    var every = Math.max(1, Math.ceil(points.length / maxLabels));
    points.forEach(function (p, i) {
      if (i % every !== 0 && i !== points.length - 1) return;
      if (i === points.length - 1 && i % every !== 0 && points.length - 1 - (i - (i % every)) < every / 2) return;
      var t = el('text', { x: xFor(i), y: f.height - 6, 'text-anchor': 'middle', class: 'axis-label' }, f.svg);
      t.textContent = bucketLabel(p.bucket, granularity, false);
    });
  }

  function showTooltip(f, html, x, y) {
    f.tooltip.innerHTML = html;
    f.tooltip.classList.add('is-visible');
    var tw = f.tooltip.offsetWidth;
    var th = f.tooltip.offsetHeight;
    var left = x + 14;
    if (left + tw > f.width) left = x - tw - 14;
    var top = Math.max(0, Math.min(y - th / 2, f.height - th));
    f.tooltip.style.left = Math.max(0, left) + 'px';
    f.tooltip.style.top = top + 'px';
  }

  function hideTooltip(f) { f.tooltip.classList.remove('is-visible'); }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function tooltipHtml(title, rows) {
    return '<div class="viz-tooltip-title">' + escapeHtml(title) + '</div>' + rows.map(function (r) {
      return '<div class="viz-tooltip-row"><span>' + (r.swatch ? '<span class="chart-swatch ' + r.swatch + '"></span>' : '') +
        escapeHtml(r.label) + '</span><strong>' + escapeHtml(r.value) + '</strong></div>';
    }).join('');
  }

  function emptyState(container, message) {
    var d = document.createElement('div');
    d.className = 'viz-empty';
    d.textContent = message;
    container.appendChild(d);
  }

  // ── Line chart ────────────────────────────────────────────────────────
  function lineChart(container, points, series, granularity, emptyMessage) {
    var f = setupFrame(container, { rightPad: 16 });
    var maxVal = 0;
    points.forEach(function (p) { series.forEach(function (s) { maxVal = Math.max(maxVal, p[s.key]); }); });
    var max = niceMax(maxVal);
    drawYAxis(f, max, function (v) { return compactFmt.format(v); });

    var n = points.length;
    var xFor = function (i) { return f.m.left + (n <= 1 ? f.iw / 2 : (i / (n - 1)) * f.iw); };
    var yFor = function (v) { return f.m.top + f.ih - (v / max) * f.ih; };
    drawXLabels(f, points, xFor, granularity);

    if (maxVal === 0) { emptyState(container, emptyMessage); return; }

    series.forEach(function (s, si) {
      var d = points.map(function (p, i) { return (i ? 'L' : 'M') + xFor(i).toFixed(1) + ' ' + yFor(p[s.key]).toFixed(1); }).join(' ');
      if (si === 0 && n > 1) {
        el('path', { d: d + ' L' + xFor(n - 1).toFixed(1) + ' ' + yFor(0) + ' L' + xFor(0).toFixed(1) + ' ' + yFor(0) + ' Z', class: 'series-area ' + s.cls }, f.svg);
      }
      el('path', { d: d, class: 'series-line ' + s.cls }, f.svg);
    });

    var cross = el('line', { y1: f.m.top, y2: f.m.top + f.ih, class: 'crosshair', visibility: 'hidden' }, f.svg);
    var dots = series.map(function (s) { return el('circle', { r: 4.5, class: 'hover-dot ' + s.cls, visibility: 'hidden' }, f.svg); });
    var hit = el('rect', { x: f.m.left, y: f.m.top, width: f.iw, height: f.ih, fill: 'transparent' }, f.svg);

    function onMove(evt) {
      var rect = f.svg.getBoundingClientRect();
      var scaleX = f.width / rect.width;
      var px = (evt.clientX - rect.left) * scaleX;
      var i = n <= 1 ? 0 : Math.round(((px - f.m.left) / f.iw) * (n - 1));
      i = Math.max(0, Math.min(n - 1, i));
      var x = xFor(i);
      cross.setAttribute('x1', x); cross.setAttribute('x2', x); cross.setAttribute('visibility', 'visible');
      series.forEach(function (s, si) {
        dots[si].setAttribute('cx', x); dots[si].setAttribute('cy', yFor(points[i][s.key])); dots[si].setAttribute('visibility', 'visible');
      });
      showTooltip(f, tooltipHtml(bucketLabel(points[i].bucket, granularity, true), series.map(function (s) {
        return { swatch: s.cls, label: s.label, value: intFmt.format(points[i][s.key]) };
      })), x / scaleX, yFor(points[i][series[0].key]) / (f.height / rect.height));
    }
    function onLeave() {
      cross.setAttribute('visibility', 'hidden');
      dots.forEach(function (d) { d.setAttribute('visibility', 'hidden'); });
      hideTooltip(f);
    }
    hit.addEventListener('pointermove', onMove);
    hit.addEventListener('pointerdown', onMove);
    hit.addEventListener('pointerleave', onLeave);
  }

  // ── Bar / stacked bar chart ───────────────────────────────────────────
  function roundedTopPath(x, y, w, h, r) {
    r = Math.min(r, w / 2, h);
    return 'M' + x + ' ' + (y + h) + ' L' + x + ' ' + (y + r) + ' Q' + x + ' ' + y + ' ' + (x + r) + ' ' + y +
      ' L' + (x + w - r) + ' ' + y + ' Q' + (x + w) + ' ' + y + ' ' + (x + w) + ' ' + (y + r) +
      ' L' + (x + w) + ' ' + (y + h) + ' Z';
  }

  function barChart(container, points, series, granularity, opts) {
    var f = setupFrame(container, { leftPad: opts.money ? 56 : 44 });
    var totals = points.map(function (p) { return series.reduce(function (a, s) { return a + (p[s.key] || 0); }, 0); });
    var maxVal = Math.max.apply(null, totals.concat([0]));
    var max = niceMax(maxVal);
    drawYAxis(f, max, function (v) { return compactFmt.format(v); });

    var n = points.length;
    var band = f.iw / Math.max(n, 1);
    var barW = Math.max(2, Math.min(28, band * 0.7));
    var xFor = function (i) { return f.m.left + band * i + band / 2; };
    var yFor = function (v) { return f.m.top + f.ih - (v / max) * f.ih; };
    drawXLabels(f, points, xFor, granularity);

    if (maxVal === 0) { emptyState(container, opts.emptyMessage); return; }

    var GAP = 2; // surface gap between stacked segments
    points.forEach(function (p, i) {
      var g = el('g', { class: 'bar-group' }, f.svg);
      var x = xFor(i) - barW / 2;
      var acc = 0;
      var visible = series.filter(function (s) { return (p[s.key] || 0) > 0; });
      visible.forEach(function (s, vi) {
        var v = p[s.key];
        var y0 = yFor(acc);
        var y1 = yFor(acc + v);
        var h = Math.max(1, y0 - y1 - (vi > 0 ? GAP : 0));
        var isTop = vi === visible.length - 1;
        if (isTop) {
          el('path', { d: roundedTopPath(x, y0 - h - (vi > 0 ? GAP : 0), barW, h, 4), class: 'bar ' + s.cls }, g);
        } else {
          el('rect', { x: x, y: y0 - h - (vi > 0 ? GAP : 0), width: barW, height: h, class: 'bar ' + s.cls }, g);
        }
        acc += v;
      });
      // Hit target spans the full band height so small bars are easy to hover
      var hit = el('rect', { x: f.m.left + band * i, y: f.m.top, width: band, height: f.ih, class: 'bar-hit' }, g);
      function onMove() {
        g.classList.add('is-hover');
        var rect = f.svg.getBoundingClientRect();
        var rows = series.map(function (s) { return { swatch: s.cls, label: s.label, value: opts.format(p[s.key] || 0) }; });
        if (opts.extra) rows = rows.concat(opts.extra(p));
        if (series.length > 1) rows.push({ label: 'Total', value: opts.format(totals[i]) });
        showTooltip(f, tooltipHtml(bucketLabel(p.bucket, granularity, true), rows),
          xFor(i) / (f.width / rect.width), yFor(totals[i]) / (f.height / rect.height));
      }
      hit.addEventListener('pointerenter', onMove);
      hit.addEventListener('pointerdown', onMove);
      hit.addEventListener('pointerleave', function () { g.classList.remove('is-hover'); hideTooltip(f); });
    });
  }

  // ── Boot ──────────────────────────────────────────────────────────────
  function render(data) {
    var web = document.getElementById('chart-web');
    if (web) {
      lineChart(web, data.web, [
        { key: 'views', label: 'Page views', cls: 's1' },
        { key: 'visitors', label: 'Unique visitors', cls: 's2' }
      ], data.granularity, 'No website visits recorded in this period yet.');
    }
    var app = document.getElementById('chart-app');
    if (app) {
      barChart(app, data.app, [{ key: 'views', label: 'Page views', cls: 's1' }], data.granularity, {
        format: function (v) { return intFmt.format(v); },
        extra: function (p) { return [{ label: 'Active users', value: intFmt.format(p.visitors) }]; },
        emptyMessage: 'No signed-in activity recorded in this period yet.'
      });
    }
    var rev = document.getElementById('chart-revenue');
    if (rev) {
      barChart(rev, data.revenue, [
        { key: 'subscription', label: 'Subscriptions', cls: 's1' },
        { key: 'ppdInvoice', label: 'Pay-per-doc invoices', cls: 's2' },
        { key: 'ppdQuotation', label: 'Pay-per-doc quotations', cls: 's3' }
      ], data.granularity, {
        money: true,
        format: function (v) { return 'KES ' + moneyFmt.format(v); },
        emptyMessage: 'No platform revenue collected in this period.'
      });
    }
  }

  function applyMeterWidths() {
    document.querySelectorAll('.meter-fill[data-width]').forEach(function (fill) {
      var pct = Math.max(0, Math.min(100, parseFloat(fill.getAttribute('data-width')) || 0));
      fill.style.width = pct + '%';
    });
  }

  function init() {
    applyMeterWidths();
    var node = document.getElementById('analyticsChartData');
    if (!node) return;
    var data;
    try { data = JSON.parse(node.getAttribute('data-chart') || '{}'); } catch (e) { return; }
    render(data);

    var timer = null;
    var lastWidth = window.innerWidth;
    window.addEventListener('resize', function () {
      if (window.innerWidth === lastWidth) return;
      lastWidth = window.innerWidth;
      clearTimeout(timer);
      timer = setTimeout(function () { render(data); }, 150);
    });

    // Keep custom ranges in sync with the preset selector
    var form = document.getElementById('analyticsFilters');
    if (form) {
      var preset = form.querySelector('[name="preset"]');
      form.querySelectorAll('input[type="date"]').forEach(function (input) {
        input.addEventListener('change', function () { if (preset) preset.value = 'custom'; });
      });
      if (preset) {
        preset.addEventListener('change', function () {
          if (preset.value !== 'custom') form.submit();
        });
      }

      // A new country invalidates the chosen state / region: drop it and reload
      var country = form.querySelector('[data-geo-country]');
      if (country) {
        country.addEventListener('change', function () {
          var region = form.querySelector('[name="region"]');
          if (region) region.value = '';
          form.submit();
        });
      }
    }

    initGeoSearch();
  }

  // Filters the location table as you type; submitting the form still searches server-side
  function initGeoSearch() {
    document.querySelectorAll('[data-geo-search]').forEach(function (input) {
      var table = document.querySelector(input.getAttribute('data-geo-search'));
      if (!table) return;
      var rows = Array.prototype.slice.call(table.querySelectorAll('tbody tr[data-search]'));
      var noMatch = table.querySelector('tbody tr.geo-no-match');
      function fold(s) {
        return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
      }
      function apply() {
        var needle = fold(input.value);
        var shown = 0;
        rows.forEach(function (row) {
          var match = !needle || fold(row.getAttribute('data-search')).indexOf(needle) !== -1;
          row.hidden = !match;
          if (match) shown++;
        });
        if (noMatch) noMatch.hidden = shown > 0 || rows.length === 0;
      }
      input.addEventListener('input', apply);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
