/* ══════════════════════════════════════════════════════════════════════
   New quotation: offer the selected project's costs that are flagged
   "Include in quotation". Adding one appends a line item carrying a hidden
   costRefs value, so the server links the cost to this quotation and it is
   not offered again. Removing the line removes the reference with it.
   ══════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  function init() {
    var panel = document.getElementById('quotable-costs');
    var list = document.getElementById('quotable-costs-list');
    var projectSelect = document.getElementById('projectId');
    var container = document.getElementById('line-items-container');
    var addBtn = document.getElementById('btn-add-line-item');
    if (!panel || !list || !projectSelect || !container || !addBtn) return;

    var endpoint = panel.getAttribute('data-endpoint');
    var requestSeq = 0;

    function refKey(line) {
      return line.sourceType + ':' + line.id;
    }

    function isAdded(key) {
      var inputs = container.querySelectorAll('input[name="costRefs"]');
      for (var i = 0; i < inputs.length; i++) {
        if (inputs[i].value === key) return true;
      }
      return false;
    }

    function emptyRow() {
      var rows = container.querySelectorAll('.line-item-row');
      var last = rows[rows.length - 1];
      if (!last) return null;
      var desc = last.querySelector('input[name="itemDescriptions"]');
      var price = last.querySelector('input[name="itemUnitPrices"]');
      return desc && !desc.value.trim() && price && !price.value ? last : null;
    }

    function addLine(line, button) {
      var key = refKey(line);
      if (isAdded(key)) return;
      var row = emptyRow();
      if (!row) {
        addBtn.click();
        var rows = container.querySelectorAll('.line-item-row');
        row = rows[rows.length - 1];
      }
      if (!row) return;
      row.querySelector('input[name="itemDescriptions"]').value = line.description;
      row.querySelector('input[name="itemQuantities"]').value = line.quantity;
      row.querySelector('input[name="itemUnitPrices"]').value = Number(line.unitPrice).toFixed(2);

      var ref = document.createElement('input');
      ref.type = 'hidden';
      ref.name = 'costRefs';
      ref.value = key;
      row.appendChild(ref);

      ['input', 'change'].forEach(function (type) {
        row.querySelector('input[name="itemUnitPrices"]').dispatchEvent(new Event(type, { bubbles: true }));
      });
      button.disabled = true;
      button.textContent = 'Added';
    }

    function render(lines) {
      list.textContent = '';
      if (!lines.length) {
        panel.classList.add('hidden');
        return;
      }
      lines.forEach(function (line) {
        var item = document.createElement('div');
        item.className = 'flex items-center justify-between';

        var text = document.createElement('div');
        var title = document.createElement('strong');
        title.textContent = line.description;
        var meta = document.createElement('span');
        meta.className = 'text-xs text-muted block';
        meta.textContent = line.detail + ' · ' + line.quantity + ' × ' +
          Number(line.unitPrice).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        text.appendChild(title);
        text.appendChild(meta);

        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-sm btn-secondary';
        btn.textContent = isAdded(refKey(line)) ? 'Added' : 'Add to quote';
        btn.disabled = isAdded(refKey(line));
        btn.addEventListener('click', function () { addLine(line, btn); });

        item.appendChild(text);
        item.appendChild(btn);
        list.appendChild(item);
      });
      panel.classList.remove('hidden');
    }

    function load() {
      var projectId = projectSelect.value;
      var seq = ++requestSeq;
      // Lines from another project's costs cannot be linked; drop their refs.
      container.querySelectorAll('input[name="costRefs"]').forEach(function (el) { el.remove(); });
      if (!projectId) {
        render([]);
        return;
      }
      fetch(endpoint + '?projectId=' + encodeURIComponent(projectId), {
        headers: { Accept: 'application/json' },
        credentials: 'same-origin',
      })
        .then(function (res) { return res.ok ? res.json() : { lines: [] }; })
        .then(function (data) {
          if (seq === requestSeq) render(Array.isArray(data.lines) ? data.lines : []);
        })
        .catch(function () {
          if (seq === requestSeq) render([]);
        });
    }

    projectSelect.addEventListener('change', load);
    load();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
