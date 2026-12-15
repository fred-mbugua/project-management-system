/**
 * ══════════════════════════════════════════════════════════════════════
 * PM & ERP SaaS - Core Client-Side JavaScript
 * Sidebar toggle, theme switcher, dropdown menus, alert dismissal
 * ══════════════════════════════════════════════════════════════════════
 */

(function () {
  'use strict';

  // ──────────────────────────────────────────────
  // Theme Manager
  // ──────────────────────────────────────────────

  const ThemeManager = {
    STORAGE_KEY: 'pmerp-theme',

    init: function () {
      const saved = localStorage.getItem(this.STORAGE_KEY);
      const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      const theme = saved || (prefersDark ? 'dark' : 'light');
      this.apply(theme);

      const toggleBtn = document.getElementById('themeToggle');
      if (toggleBtn) {
        toggleBtn.addEventListener('click', function () {
          const current = document.documentElement.getAttribute('data-theme');
          const next = current === 'dark' ? 'light' : 'dark';
          ThemeManager.apply(next);
          localStorage.setItem(ThemeManager.STORAGE_KEY, next);
        });
      }
    },

    apply: function (theme) {
      document.documentElement.setAttribute('data-theme', theme);
      // Keep the mobile status bar in step with the top bar (--bg-primary),
      // overriding the media-based defaults when the user picks a theme.
      var color = theme === 'dark' ? '#161513' : '#FFFFFF';
      var metas = document.querySelectorAll('meta[name="theme-color"]');
      metas.forEach(function (m) {
        m.setAttribute('content', color);
        m.removeAttribute('media');
      });
    },
  };

  // ──────────────────────────────────────────────
  // Sidebar Manager
  // ──────────────────────────────────────────────

  const SidebarManager = {
    init: function () {
      var sidebar = document.getElementById('sidebar');
      var overlay = document.getElementById('sidebarOverlay');
      var toggleBtn = document.getElementById('sidebarToggleBtn');
      var closeBtn = document.getElementById('sidebarCloseBtn');

      if (!sidebar) return;

      if (toggleBtn) {
        toggleBtn.addEventListener('click', function () {
          SidebarManager.toggle(sidebar, overlay);
        });
      }

      if (closeBtn) {
        closeBtn.addEventListener('click', function () {
          SidebarManager.close(sidebar, overlay);
        });
      }

      if (overlay) {
        overlay.addEventListener('click', function () {
          SidebarManager.close(sidebar, overlay);
        });
      }

      // Close sidebar on Escape key
      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && sidebar.classList.contains('open')) {
          SidebarManager.close(sidebar, overlay);
        }
      });

      // Auto-close sidebar on mobile when any link is clicked
      var navLinks = sidebar.querySelectorAll('.sidebar-link');
      navLinks.forEach(function (link) {
        link.addEventListener('click', function () {
          if (window.innerWidth <= 1024) {
            SidebarManager.close(sidebar, overlay);
          }
        });
      });
    },

    toggle: function (sidebar, overlay) {
      sidebar.classList.toggle('open');
      if (overlay) overlay.classList.toggle('active');
      document.body.style.overflow = sidebar.classList.contains('open') ? 'hidden' : '';
    },

    close: function (sidebar, overlay) {
      sidebar.classList.remove('open');
      if (overlay) overlay.classList.remove('active');
      document.body.style.overflow = '';
    },
  };

  // ──────────────────────────────────────────────
  // Dropdown Manager
  // ──────────────────────────────────────────────

  const DropdownManager = {
    init: function () {
      var userMenuBtn = document.getElementById('userMenuBtn');
      var userDropdown = document.getElementById('userDropdown');

      if (userMenuBtn && userDropdown) {
        userMenuBtn.addEventListener('click', function (e) {
          e.stopPropagation();
          userDropdown.classList.toggle('active');
        });
      }

      // Close dropdowns on outside click
      document.addEventListener('click', function (e) {
        var dropdowns = document.querySelectorAll('.user-dropdown.active, .dropdown-menu.active');
        dropdowns.forEach(function (dropdown) {
          if (!dropdown.contains(e.target) && !dropdown.previousElementSibling?.contains(e.target)) {
            dropdown.classList.remove('active');
          }
        });
      });
    },
  };

  // ──────────────────────────────────────────────
  // Alert Manager
  // ──────────────────────────────────────────────

  const AlertManager = {
    AUTO_DISMISS_MS: 6000,

    init: function () {
      // Close buttons
      var closeButtons = document.querySelectorAll('.alert-close');
      closeButtons.forEach(function (btn) {
        btn.addEventListener('click', function () {
          AlertManager.dismiss(btn.closest('.alert'));
        });
      });

      // Auto-dismiss after delay
      var alerts = document.querySelectorAll('.alert');
      alerts.forEach(function (alert) {
        setTimeout(function () {
          AlertManager.dismiss(alert);
        }, AlertManager.AUTO_DISMISS_MS);
      });
    },

    dismiss: function (alertEl) {
      if (!alertEl) return;
      alertEl.style.opacity = '0';
      alertEl.style.transform = 'translateX(100%)';
      alertEl.style.transition = 'all 300ms ease';
      setTimeout(function () {
        alertEl.remove();
      }, 300);
    },
  };

  // ──────────────────────────────────────────────
  // Password Toggle
  // ──────────────────────────────────────────────

  const PasswordToggle = {
    init: function () {
      var toggleButtons = document.querySelectorAll('.input-toggle-password');
      toggleButtons.forEach(function (btn) {
        btn.addEventListener('click', function () {
          var targetId = btn.getAttribute('data-target');
          var input = document.getElementById(targetId);
          if (!input) return;

          var isPassword = input.type === 'password';
          input.type = isPassword ? 'text' : 'password';

          var eyeOpen = btn.querySelector('.eye-open');
          var eyeClosed = btn.querySelector('.eye-closed');
          if (eyeOpen && eyeClosed) {
            eyeOpen.style.display = isPassword ? 'none' : 'block';
            eyeClosed.style.display = isPassword ? 'block' : 'none';
          }
        });
      });
    },
  };

  // ──────────────────────────────────────────────
  // Form Submission Guard (prevent double-submit)
  // ──────────────────────────────────────────────

  // Form submission loading states are handled globally by ui-components.js (LoadingForms)
  const FormGuard = {
    init: function () {},
  };

  // ──────────────────────────────────────────────
  // Dynamic Invoice & Quotation Line Items Calculator
  // ──────────────────────────────────────────────

  const CalculationManager = {
    init: function () {
      this.initInvoiceCalculator();
      this.initQuotationCalculator();
    },

    getActiveCurrency: function () {
      var sel = document.getElementById('documentCurrency');
      var code = sel && sel.value ? String(sel.value).trim().toUpperCase() : '';
      return /^[A-Z]{3}$/.test(code) ? code : 'KES';
    },

    formatMoney: function (amount, currency) {
      var code = (currency || CalculationManager.getActiveCurrency() || 'KES').toUpperCase();
      return code + ' ' + Number(amount || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    },

    formatKES: function (amount) {
      return CalculationManager.formatMoney(amount, CalculationManager.getActiveCurrency());
    },

    roundCurrency: function (amount) {
      return Math.round(((Number(amount) || 0) + Number.EPSILON) * 100) / 100;
    },

    computeTaxBreakdown: function (enteredAmount, taxType, pricingMode) {
      var raw = Math.max(0, Number(enteredAmount) || 0);
      var type = String(taxType || 'VAT_16').toUpperCase();
      var mode = String(pricingMode || 'EXCLUSIVE').toUpperCase() === 'INCLUSIVE' ? 'INCLUSIVE' : 'EXCLUSIVE';

      if (type === 'VAT_16') {
        if (mode === 'INCLUSIVE') {
          var inclTotal = CalculationManager.roundCurrency(raw);
          var inclBase = CalculationManager.roundCurrency(inclTotal / 1.16);
          var inclTax = CalculationManager.roundCurrency(inclTotal - inclBase);
          return { subtotal: inclBase, tax: inclTax, total: inclTotal, taxType: 'VAT_16', pricingMode: 'INCLUSIVE' };
        }
        var exclBase = CalculationManager.roundCurrency(raw);
        var exclTax = CalculationManager.roundCurrency(exclBase * 0.16);
        var exclTotal = CalculationManager.roundCurrency(exclBase + exclTax);
        return { subtotal: exclBase, tax: exclTax, total: exclTotal, taxType: 'VAT_16', pricingMode: 'EXCLUSIVE' };
      }

      var zeroBase = CalculationManager.roundCurrency(raw);
      return {
        subtotal: zeroBase,
        tax: 0,
        total: zeroBase,
        taxType: type === 'NON_VAT' ? 'NON_VAT' : 'EXEMPT',
        pricingMode: mode,
      };
    },

    updateTaxConfigVisuals: function (taxType, pricingMode, prefix) {
      var p = prefix || '';
      var type = String(taxType || 'VAT_16').toUpperCase();
      var mode = String(pricingMode || 'EXCLUSIVE').toUpperCase() === 'INCLUSIVE' ? 'INCLUSIVE' : 'EXCLUSIVE';
      var isVat16 = type === 'VAT_16';
      var isInclusive = isVat16 && mode === 'INCLUSIVE';

      var toggleEl = document.getElementById(p + 'pricing-mode-toggle');
      if (toggleEl) {
        toggleEl.classList.toggle('is-zero-rate', !isVat16);
      }

      var hintEl = document.getElementById(p + 'tax-config-hint');
      if (hintEl) {
        var cur = CalculationManager.getActiveCurrency();
        if (isVat16 && isInclusive) {
          hintEl.textContent = 'Tax inclusive: unit price already includes 16% VAT (e.g. ' + cur + ' 11,600 total = ' + cur + ' 10,000 base + ' + cur + ' 1,600 VAT).';
        } else if (isVat16) {
          hintEl.textContent = 'Tax exclusive: unit price entered is before tax (e.g. ' + cur + ' 10,000 + 16% VAT = ' + cur + ' 11,600).';
        } else if (type === 'NON_VAT') {
          hintEl.textContent = 'Non-VAT (0%): No VAT is applied. Used for non-VAT registered businesses or pass-through vendor costs.';
        } else {
          hintEl.textContent = 'Exempt (0%): No VAT is applied. Revenue is tracked separately as exempt supplies for tax reporting.';
        }
      }

      var badgeWrap = document.getElementById(p + 'vat-mode-badge');
      if (badgeWrap) {
        var badge = document.createElement('span');
        var icon = document.createElement('i');
        var txt = document.createElement('span');

        if (isVat16 && isInclusive) {
          badge.className = 'badge badge-info';
          icon.className = 'uil uil-receipt';
          txt.textContent = '16% VAT (Inclusive)';
        } else if (isVat16) {
          badge.className = 'badge badge-success';
          icon.className = 'uil uil-check-circle';
          txt.textContent = '16% VAT (Exclusive)';
        } else if (type === 'NON_VAT') {
          badge.className = 'badge badge-subtle';
          icon.className = 'uil uil-ban';
          txt.textContent = 'Non-VAT (0%)';
        } else {
          badge.className = 'badge badge-subtle';
          icon.className = 'uil uil-file-shield-alt';
          txt.textContent = 'Exempt (0%, reported separately)';
        }

        badge.appendChild(icon);
        badge.appendChild(txt);
        badgeWrap.replaceChildren(badge);
      }
    },

    initInvoiceCalculator: function () {
      var container = document.getElementById('line-items-container');
      var addBtn = document.getElementById('btn-add-line-item');
      if (!container) return;

      var taxTypeSelect = document.getElementById('taxType');
      var pricingModeRadios = document.querySelectorAll('input[name="pricingMode"]');
      var legacyVatCheckbox = document.getElementById('includeVat');
      var currencySelect = document.getElementById('documentCurrency');

      function syncCurrencyLabels() {
        var cur = CalculationManager.getActiveCurrency();
        document.querySelectorAll('.js-currency-code').forEach(function (el) {
          el.textContent = cur;
        });
      }

      function getActiveTaxConfig() {
        var taxType = 'VAT_16';
        if (taxTypeSelect) {
          taxType = taxTypeSelect.value || 'VAT_16';
        } else if (legacyVatCheckbox) {
          taxType = legacyVatCheckbox.checked ? 'VAT_16' : 'EXEMPT';
        }
        var checkedMode = document.querySelector('input[name="pricingMode"]:checked');
        var pricingMode = checkedMode ? checkedMode.value : 'EXCLUSIVE';
        return { taxType: taxType, pricingMode: pricingMode };
      }

      function updateInvoiceTotals() {
        var rows = container.querySelectorAll('.line-item-row');
        var cfg = getActiveTaxConfig();
        var totalSubtotal = 0;
        var totalTax = 0;
        var totalGrand = 0;

        rows.forEach(function (row) {
          var qtyInput = row.querySelector('input[name="itemQuantities"]');
          var priceInput = row.querySelector('input[name="itemUnitPrices"]');
          var qty = parseFloat(qtyInput ? qtyInput.value : 0) || 0;
          var price = parseFloat(priceInput ? priceInput.value : 0) || 0;
          var lineCalc = CalculationManager.computeTaxBreakdown(qty * price, cfg.taxType, cfg.pricingMode);
          totalSubtotal = CalculationManager.roundCurrency(totalSubtotal + lineCalc.subtotal);
          totalTax = CalculationManager.roundCurrency(totalTax + lineCalc.tax);
          totalGrand = CalculationManager.roundCurrency(totalGrand + lineCalc.total);
        });

        var isVat16 = cfg.taxType === 'VAT_16';
        var isInclusive = isVat16 && cfg.pricingMode === 'INCLUSIVE';

        CalculationManager.updateTaxConfigVisuals(cfg.taxType, cfg.pricingMode, '');

        var subtotalLabelEl = document.getElementById('live-subtotal-label');
        var subtotalEl = document.getElementById('live-subtotal');
        var vatEl = document.getElementById('live-vat');
        var grandTotalEl = document.getElementById('live-grand-total');
        var vatLabelEl = document.getElementById('live-vat-label');

        var activeCur = CalculationManager.getActiveCurrency();
        syncCurrencyLabels();

        if (subtotalLabelEl) {
          subtotalLabelEl.textContent = isInclusive ? 'Subtotal (base / excl. tax):' : 'Subtotal (net):';
        }
        if (subtotalEl) subtotalEl.textContent = CalculationManager.formatMoney(totalSubtotal, activeCur);
        if (vatLabelEl) {
          if (isVat16) {
            vatLabelEl.textContent = isInclusive ? 'VAT (16% Included):' : 'VAT (16% Standard):';
          } else if (cfg.taxType === 'NON_VAT') {
            vatLabelEl.textContent = 'Non-VAT (0%):';
          } else {
            vatLabelEl.textContent = 'VAT (0% Exempt):';
          }
        }
        if (vatEl) {
          if (isVat16) {
            vatEl.textContent = CalculationManager.formatMoney(totalTax, activeCur);
          } else if (cfg.taxType === 'NON_VAT') {
            vatEl.textContent = activeCur + ' 0.00 (Non-VAT)';
          } else {
            vatEl.textContent = activeCur + ' 0.00 (Exempt)';
          }
        }
        if (grandTotalEl) grandTotalEl.textContent = CalculationManager.formatMoney(totalGrand, activeCur);
      }

      if (currencySelect) {
        currencySelect.addEventListener('change', updateInvoiceTotals);
        currencySelect.addEventListener('input', updateInvoiceTotals);
      }

      if (taxTypeSelect) {
        taxTypeSelect.addEventListener('change', updateInvoiceTotals);
        taxTypeSelect.addEventListener('input', updateInvoiceTotals);
      }
      pricingModeRadios.forEach(function (radio) {
        radio.addEventListener('change', updateInvoiceTotals);
      });
      if (legacyVatCheckbox) {
        legacyVatCheckbox.addEventListener('change', updateInvoiceTotals);
      }

      container.addEventListener('input', function (e) {
        if (e.target.name === 'itemQuantities' || e.target.name === 'itemUnitPrices') {
          updateInvoiceTotals();
        }
      });

      if (addBtn) {
        addBtn.addEventListener('click', function () {
          var newRow = document.createElement('div');
          newRow.className = 'line-item-row';

          var grid = document.createElement('div');
          grid.className = 'line-item-grid';

          function buildField(labelText, inputAttrs) {
            var group = document.createElement('div');
            group.className = 'form-group';
            var label = document.createElement('label');
            label.className = 'form-label';
            label.textContent = labelText;
            var input = document.createElement('input');
            input.className = 'form-input';
            Object.keys(inputAttrs).forEach(function (k) {
              input.setAttribute(k, inputAttrs[k]);
            });
            group.appendChild(label);
            group.appendChild(input);
            return group;
          }

          grid.appendChild(buildField('Item / Description *', {
            type: 'text',
            name: 'itemDescriptions',
            required: '',
            placeholder: 'Service or equipment description',
          }));
          grid.appendChild(buildField('Quantity *', {
            type: 'number',
            step: '1',
            min: '1',
            name: 'itemQuantities',
            value: '1',
            required: '',
          }));
          var unitPriceGroup = document.createElement('div');
          unitPriceGroup.className = 'form-group';
          var unitPriceLabel = document.createElement('label');
          unitPriceLabel.className = 'form-label';
          unitPriceLabel.appendChild(document.createTextNode('Unit Price ('));
          var curSpan = document.createElement('span');
          curSpan.className = 'js-currency-code';
          curSpan.textContent = CalculationManager.getActiveCurrency();
          unitPriceLabel.appendChild(curSpan);
          unitPriceLabel.appendChild(document.createTextNode(') *'));
          var unitPriceInput = document.createElement('input');
          unitPriceInput.className = 'form-input';
          unitPriceInput.setAttribute('type', 'number');
          unitPriceInput.setAttribute('step', '0.01');
          unitPriceInput.setAttribute('min', '0');
          unitPriceInput.setAttribute('name', 'itemUnitPrices');
          unitPriceInput.setAttribute('required', '');
          unitPriceInput.setAttribute('placeholder', '0.00');
          unitPriceGroup.appendChild(unitPriceLabel);
          unitPriceGroup.appendChild(unitPriceInput);
          grid.appendChild(unitPriceGroup);

          var removeWrap = document.createElement('div');
          removeWrap.className = 'line-item-remove-wrapper';
          var removeBtn = document.createElement('button');
          removeBtn.type = 'button';
          removeBtn.className = 'btn btn-sm btn-ghost btn-remove-item';
          removeBtn.setAttribute('aria-label', 'Remove item');
          removeBtn.setAttribute('title', 'Remove item');
          var trashIcon = document.createElement('i');
          trashIcon.className = 'uil uil-trash-alt';
          removeBtn.appendChild(trashIcon);
          removeWrap.appendChild(removeBtn);
          grid.appendChild(removeWrap);

          newRow.appendChild(grid);
          container.appendChild(newRow);

          updateInvoiceTotals();
        });
      }

      // Handle existing and dynamic remove buttons
      container.addEventListener('click', function (e) {
        var removeBtn = e.target.closest('.btn-remove-item');
        if (removeBtn) {
          var row = removeBtn.closest('.line-item-row');
          var allRows = container.querySelectorAll('.line-item-row');
          if (allRows.length > 1) {
            row.remove();
            updateInvoiceTotals();
          } else if (window.PlatformUI) {
            window.PlatformUI.toast('At least one line item is required.', 'warning');
          }
        }
      });

      // Run on initial load
      updateInvoiceTotals();
    },

    initQuotationCalculator: function () {
      var qtyInput = document.getElementById('itemQty');
      var priceInput = document.getElementById('itemPrice');
      var previewTotal = document.getElementById('quote-preview-total');
      if (!qtyInput || !priceInput || !previewTotal) return;

      function updateQuoteTotal() {
        var qty = parseFloat(qtyInput.value) || 0;
        var price = parseFloat(priceInput.value) || 0;
        var subtotal = qty * price;
        var vat = subtotal * 0.16;
        var total = subtotal + vat;
        previewTotal.textContent = CalculationManager.formatKES(total);
      }

      qtyInput.addEventListener('input', updateQuoteTotal);
      priceInput.addEventListener('input', updateQuoteTotal);
      updateQuoteTotal();
    }
  };

  // ──────────────────────────────────────────────
  // Document Styler & Template Engine
  // ──────────────────────────────────────────────

  const DocumentStyler = {
    init: function () {
      var customizer = document.querySelector('.doc-customizer-bar');
      var sheet = document.querySelector('.document-sheet, .invoice-sheet, .quotation-sheet');
      if (!customizer || !sheet) return;

      var templateBtns = customizer.querySelectorAll('.template-btn');
      var swatches = customizer.querySelectorAll('.color-swatch');
      var colorInput = customizer.querySelector('.color-picker-input');

      var currentTpl = 'modern';
      var currentColor = '#4F46E5';
      var invoiceId = sheet.getAttribute('data-invoice-id') || '';
      var persistTimer = null;

      function persistInvoiceTheme() {
        if (!invoiceId) return;
        clearTimeout(persistTimer);
        persistTimer = setTimeout(function () {
          fetch('/invoices/' + encodeURIComponent(invoiceId) + '/customize', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ template: currentTpl, customColor: currentColor }),
          }).catch(function () {});
        }, 350);
      }

      function syncDownloadPdfLinks() {
        var pdfButtons = [
          document.getElementById('btn-download-pdf'),
          document.getElementById('btn-download-quote-pdf'),
          document.getElementById('btn-download-full-receipt'),
          document.getElementById('btn-timeline-full-receipt'),
        ];
        document.querySelectorAll('.js-payment-receipt-link').forEach(function (el) {
          pdfButtons.push(el);
        });

        pdfButtons.forEach(function (btn) {
          if (!btn || !btn.getAttribute('href')) return;
          var baseHref = btn.getAttribute('data-base-href');
          if (!baseHref) {
            baseHref = btn.getAttribute('href').split('?')[0];
            btn.setAttribute('data-base-href', baseHref);
          }
          btn.setAttribute('href', baseHref + '?template=' + encodeURIComponent(currentTpl) + '&color=' + encodeURIComponent(currentColor));
        });

        sheet.setAttribute('data-active-template', currentTpl);
        sheet.setAttribute('data-active-color', currentColor);
      }

      function applyTemplate(tplName, shouldPersist) {
        var allTemplates = [
          'template-modern', 'template-corporate', 'template-classic', 'template-creative',
          'template-executive', 'template-compact', 'template-minimal', 'template-bold'
        ];
        allTemplates.forEach(function (t) {
          sheet.classList.remove(t);
        });
        sheet.classList.add('template-' + tplName);

        templateBtns.forEach(function (btn) {
          if (btn.getAttribute('data-template') === tplName) {
            btn.classList.add('active');
          } else {
            btn.classList.remove('active');
          }
        });

        currentTpl = tplName;
        localStorage.setItem('pm_doc_template', tplName);
        syncDownloadPdfLinks();
        if (shouldPersist) persistInvoiceTheme();
      }

      function applyColor(hexColor, shouldPersist) {
        if (!hexColor) return;
        sheet.style.setProperty('--doc-accent', hexColor);

        swatches.forEach(function (s) {
          if (s.getAttribute('data-color') && s.getAttribute('data-color').toLowerCase() === hexColor.toLowerCase()) {
            s.classList.add('active');
          } else {
            s.classList.remove('active');
          }
        });

        if (colorInput) {
          colorInput.value = hexColor;
        }

        currentColor = hexColor;
        localStorage.setItem('pm_doc_color', hexColor);
        syncDownloadPdfLinks();
        if (shouldPersist) persistInvoiceTheme();
      }

      templateBtns.forEach(function (btn) {
        btn.addEventListener('click', function () {
          var tpl = btn.getAttribute('data-template');
          applyTemplate(tpl, true);
        });
      });

      swatches.forEach(function (swatch) {
        swatch.addEventListener('click', function () {
          var color = swatch.getAttribute('data-color');
          applyColor(color, true);
        });
      });

      if (colorInput) {
        colorInput.addEventListener('input', function (e) {
          applyColor(e.target.value, true);
        });
      }

      var savedDocTpl = sheet.getAttribute('data-saved-template');
      var savedDocColor = sheet.getAttribute('data-saved-color');
      var savedTpl = savedDocTpl || localStorage.getItem('pm_doc_template') || sheet.getAttribute('data-default-template') || 'modern';
      var savedColor = savedDocColor || localStorage.getItem('pm_doc_color') || sheet.getAttribute('data-default-color') || '#4F46E5';

      applyTemplate(savedTpl, false);
      applyColor(savedColor, false);
    }
  };

  // ──────────────────────────────────────────────
  // Generic Action Handlers (Print, Payment, etc.)
  // ──────────────────────────────────────────────

  const ActionHandlers = {
    init: function () {
      document.querySelectorAll('[data-action="print"]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          window.print();
        });
      });

      document.querySelectorAll('[data-action="mpesa-pay"]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var amount = btn.getAttribute('data-amount') || '';
          if (window.PlatformUI) {
            window.PlatformUI.toast('M-Pesa STK Push initiated for KES ' + amount, 'info');
          }
        });
      });

      // Settings brand color pickers sync
      ['primaryColor', 'secondaryColor', 'accentColor'].forEach(function (name) {
        var picker = document.getElementById(name);
        var text = document.getElementById(name + 'Text');
        if (picker && text) {
          picker.addEventListener('input', function (e) {
            text.value = e.target.value;
          });
          text.addEventListener('input', function (e) {
            if (/^#[0-9A-Fa-f]{6}$/.test(e.target.value)) {
              picker.value = e.target.value;
            }
          });
        }
      });
    }
  };

  // ──────────────────────────────────────────────
  // Logo Uploader & Document Live Preview Manager
  // ──────────────────────────────────────────────

  const LogoUploader = {
    init: function () {
      var dropzone = document.getElementById('logoDropzone');
      var fileInput = document.getElementById('logo');
      var statusDot = document.getElementById('statusIndicatorDot');
      var statusTitle = document.getElementById('statusTitle');
      var statusSubtitle = document.getElementById('statusSubtitle');
      var btnBrowse = document.getElementById('btnBrowseLogo');
      var btnClear = document.getElementById('btnClearSelectedLogo');
      var previewImg = document.getElementById('mockupLogoImg');
      var placeholder = document.getElementById('mockupLogoPlaceholder');
      var previewBadge = document.getElementById('previewBadge');
      var removeCheckbox = document.getElementById('removeLogoCheckbox');

      if (!dropzone || !fileInput) return;

      var initialLogoSrc = previewImg ? previewImg.getAttribute('src') : '';
      var hasInitialLogo = Boolean(initialLogoSrc && initialLogoSrc.trim() !== '');

      function formatBytes(bytes) {
        if (!bytes || bytes === 0) return '0 B';
        var k = 1024;
        var sizes = ['B', 'KB', 'MB', 'GB'];
        var i = Math.floor(Math.log(bytes) / Math.log(k));
        return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
      }

      function handleFile(file) {
        if (!file) return;

        // Validation: Must be image
        if (!file.type.match(/^image\//)) {
          if (window.PlatformUI) {
            window.PlatformUI.toast('Please select a valid image file (PNG, JPG, SVG, or WebP).', 'error');
          }
          fileInput.value = '';
          return;
        }

        // Validation: Max 5MB
        if (file.size > 5 * 1024 * 1024) {
          if (window.PlatformUI) {
            window.PlatformUI.toast('Selected image exceeds 5 MB. Choose a smaller file.', 'error');
          }
          fileInput.value = '';
          return;
        }

        // If remove checkbox is checked, uncheck it
        if (removeCheckbox && removeCheckbox.checked) {
          removeCheckbox.checked = false;
        }

        // Instant preview using URL.createObjectURL
        var objectUrl = URL.createObjectURL(file);
        if (previewImg) {
          previewImg.src = objectUrl;
          previewImg.classList.remove('hidden');
          previewImg.style.opacity = '1';
        }
        if (placeholder) {
          placeholder.classList.add('hidden');
        }

        // Dynamic status bar styling
        if (statusDot) {
          statusDot.className = 'status-indicator-dot status-selected';
          statusDot.style.background = '';
        }

        if (statusTitle) {
          statusTitle.textContent = file.name;
        }

        if (statusSubtitle) {
          statusSubtitle.textContent = formatBytes(file.size) + ' • Ready to save on update';
        }

        if (previewBadge) {
          previewBadge.textContent = 'Preview';
        }

        if (btnClear) {
          btnClear.classList.remove('hidden');
        }
      }

      function resetSelection() {
        fileInput.value = '';

        if (hasInitialLogo) {
          if (previewImg) {
            previewImg.src = initialLogoSrc;
            previewImg.classList.remove('hidden');
            previewImg.style.opacity = '1';
          }
          if (placeholder) {
            placeholder.classList.add('hidden');
          }
          if (statusDot) {
            statusDot.className = 'status-indicator-dot status-active';
            statusDot.style.background = '';
          }
          if (statusTitle) {
            statusTitle.textContent = 'Logo active';
          }
          if (statusSubtitle) {
            statusSubtitle.textContent = 'Active on all issued invoices, quotations, and headers';
          }
          if (previewBadge) {
            previewBadge.textContent = 'Active logo';
          }
        } else {
          if (previewImg) {
            previewImg.src = '';
            previewImg.classList.add('hidden');
          }
          if (placeholder) {
            placeholder.classList.remove('hidden');
          }
          if (statusDot) {
            statusDot.className = 'status-indicator-dot status-ready';
            statusDot.style.background = '';
          }
          if (statusTitle) {
            statusTitle.textContent = 'Ready to upload';
          }
          if (statusSubtitle) {
            statusSubtitle.textContent = 'Choose a PNG, JPG, or SVG image to preview';
          }
          if (previewBadge) {
            previewBadge.textContent = 'Mockup';
          }
        }

        if (btnClear) {
          btnClear.classList.add('hidden');
        }
      }

      // Input change event
      fileInput.addEventListener('change', function (e) {
        var file = e.target.files && e.target.files[0];
        if (file) {
          handleFile(file);
        } else {
          resetSelection();
        }
      });

      // Status Bar Browse button
      if (btnBrowse) {
        btnBrowse.addEventListener('click', function (e) {
          e.stopPropagation();
          fileInput.click();
        });
      }

      // Status Bar Cancel / Clear button
      if (btnClear) {
        btnClear.addEventListener('click', function (e) {
          e.stopPropagation();
          resetSelection();
        });
      }

      // Drag and drop events
      ['dragenter', 'dragover'].forEach(function (eventName) {
        dropzone.addEventListener(eventName, function (e) {
          e.preventDefault();
          e.stopPropagation();
          dropzone.classList.add('drag-over');
        });
      });

      ['dragleave', 'dragend'].forEach(function (eventName) {
        dropzone.addEventListener(eventName, function (e) {
          e.preventDefault();
          e.stopPropagation();
          dropzone.classList.remove('drag-over');
        });
      });

      dropzone.addEventListener('drop', function (e) {
        e.preventDefault();
        e.stopPropagation();
        dropzone.classList.remove('drag-over');

        var dt = e.dataTransfer;
        var files = dt && dt.files;
        if (files && files.length > 0) {
          try {
            fileInput.files = files;
          } catch (err) {
            // Some browsers don't allow reassigning fileInput.files directly; DataTransfer fallback
            var container = new DataTransfer();
            container.items.add(files[0]);
            fileInput.files = container.files;
          }
          handleFile(files[0]);
        }
      });

      // Remove logo checkbox behavior
      if (removeCheckbox) {
        removeCheckbox.addEventListener('change', function () {
          if (removeCheckbox.checked) {
            if (previewImg) {
              previewImg.style.opacity = '0.25';
            }
            if (statusDot) {
              statusDot.className = 'status-indicator-dot';
            }
            if (statusTitle) {
              statusTitle.textContent = 'Marked for removal';
            }
            if (statusSubtitle) {
              statusSubtitle.textContent = 'The logo is removed when you save settings';
            }
            if (previewBadge) {
              previewBadge.textContent = 'To be removed';
            }
          } else {
            if (statusDot) {
              statusDot.style.background = '';
              statusDot.style.boxShadow = '';
            }
            if (fileInput.files && fileInput.files.length > 0) {
              handleFile(fileInput.files[0]);
            } else {
              resetSelection();
            }
          }
        });
      }
    }
  };

  // Date pickers & presets are initialized by Flowbite Datepicker in ui-components.js
  const DateFilterManager = {
    init: function () {},
  };

  // ──────────────────────────────────────────────
  // Initialize on DOM Ready
  // ──────────────────────────────────────────────

  document.addEventListener('DOMContentLoaded', function () {
    ThemeManager.init();
    SidebarManager.init();
    DropdownManager.init();
    AlertManager.init();
    PasswordToggle.init();
    FormGuard.init();
    CalculationManager.init();
    DocumentStyler.init();
    ActionHandlers.init();
    LogoUploader.init();
    DateFilterManager.init();
  });
})();


