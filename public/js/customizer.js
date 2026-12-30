(function () {
  'use strict';

  const FIELD_MAP = {
    design: { errorId: 'design-error', targetId: 'flowers-heading' },
    size: { errorId: 'size-error', targetId: 'flowers-heading' },
    wrappingColor: { errorId: 'wrapping-error', targetId: 'wrapping-heading' },
    ribbonId: { errorId: 'ribbon-error', targetId: 'wrapping-heading' },
    name: { errorId: 'name-error', inputId: 'customer-name' },
    contact: { errorId: 'contact-error', inputId: 'customer-contact' },
    dateNeeded: { errorId: 'date-needed-error', inputId: 'date-needed' },
    note: { errorId: 'note-error', inputId: 'note' },
    giftCardMessage: { errorId: 'gift-card-message-error', inputId: 'gift-card-message' },
  };

  const FALLBACK_SWATCHES = {
    red: '#D64550',
    pink: '#F29BB2',
    yellow: '#F6D55C',
    white: '#FFFFFF',
    kraft: '#C49A6C',
    black: '#3A2318',
    orange: '#F6A44A',
    lilac: '#C8A2C8',
    blush: '#F4C2C2',
    'deep pink': '#C74375',
    peach: '#F5CBA7',
    blue: '#6FA8DC',
    green: '#8FBC8F',
    cream: '#FFFDD0',
    rust: '#B7410E',
    purple: '#9B7EBD',
    sage: '#8FBC8F',
  };

  function swatchColor(colorName) {
    if (window.BouquetPreview && typeof window.BouquetPreview.swatchColor === 'function') {
      return window.BouquetPreview.swatchColor(colorName);
    }
    const key = String(colorName).toLowerCase();
    if (FALLBACK_SWATCHES[key]) {
      return FALLBACK_SWATCHES[key];
    }
    let hash = 0;
    for (let i = 0; i < key.length; i += 1) {
      hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
    }
    return `hsl(${hash % 360} 55% 72%)`;
  }

  function createEl(tag, className, text) {
    const el = document.createElement(tag);
    if (className) {
      el.className = className;
    }
    if (text !== undefined) {
      el.textContent = text;
    }
    return el;
  }

  function createDoodle(symbolId, className) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', className || 'doodle');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `#${symbolId}`);
    svg.appendChild(use);
    return svg;
  }

  function flowerIconId(flowerId) {
    if (flowerId === 'rose') return 'doodle-rose';
    if (flowerId === 'tulip') return 'doodle-tulip';
    return 'doodle-flower';
  }

  function init() {
    const bootstrapEl = document.getElementById('customizer-bootstrap');
    if (!bootstrapEl || !window.BouquetPricing) {
      return;
    }

    const bootstrap = JSON.parse(bootstrapEl.textContent);
    const { catalog, limits, earliestDate, earliestDateFormatted } = bootstrap;
    const { calculateLiveQuote, formatMoney, resolveSize } = window.BouquetPricing;

    const sizeOptions = limits.sizeOptions || catalog.size_options;
    const defaultSize = sizeOptions.find((s) => s.id === 'medium') || sizeOptions[0];

    const quantityByKey = new Map();
    for (const flower of catalog.flowers) {
      for (const color of flower.colors) {
        quantityByKey.set(`${flower.id}\u0000${color}`, 0);
      }
    }
    for (const item of bootstrap.initialDesign.items || []) {
      const key = `${item.flowerId}\u0000${item.color}`;
      if (quantityByKey.has(key)) {
        quantityByKey.set(key, item.quantity);
      }
    }

    let selectedSize = bootstrap.initialDesign.size
      ? sizeOptions.find((s) => s.id === bootstrap.initialDesign.size)?.id || defaultSize.id
      : defaultSize.id;
    let selectedWrapping = catalog.wrapping.colors.includes(bootstrap.initialDesign.wrappingColor)
      ? bootstrap.initialDesign.wrappingColor
      : catalog.wrapping.colors[0];
    let selectedRibbon = catalog.ribbons.some((ribbon) => ribbon.id === bootstrap.initialDesign.ribbonId)
      ? bootstrap.initialDesign.ribbonId
      : catalog.ribbons[0].id;

    let isSubmitting = false;

    const flowerOptionsEl = document.getElementById('flower-options');
    const sizeOptionsEl = document.getElementById('size-options');
    const wrappingOptionsEl = document.getElementById('wrapping-options');
    const ribbonOptionsEl = document.getElementById('ribbon-options');
    const flowerSearchEl = document.getElementById('flower-search');
    const summaryEmptyEl = document.getElementById('summary-empty');
    const summaryLinesEl = document.getElementById('summary-lines');
    const summaryWrappingLabel = document.getElementById('summary-wrapping-label');
    const summaryWrappingCost = document.getElementById('summary-wrapping-cost');
    const summaryRibbonLabel = document.getElementById('summary-ribbon-label');
    const summaryRibbonCost = document.getElementById('summary-ribbon-cost');
    const liveTotalEl = document.getElementById('live-total');
    const summaryStemsEl = document.getElementById('summary-stems');
    const summarySizeNameEl = document.getElementById('summary-size-name');
    const summarySizeLimitEl = document.getElementById('summary-size-limit');
    const summarySizeEl = document.getElementById('summary-size');
    const limitHintEl = document.getElementById('limit-hint');
    const limitFeedbackEl = document.getElementById('limit-feedback');
    const sizeErrorEl = document.getElementById('size-error');
    const wrappingUnitCostEl = document.getElementById('wrapping-unit-cost');
    const bouquetPreviewEl = document.getElementById('bouquet-preview');

    const orderFormSection = document.getElementById('order-form-section');
    const customizerLayout = document.querySelector('.customizer-layout');
    const orderForm = document.getElementById('order-form');
    const errorSummary = document.getElementById('form-error-summary');
    const errorList = document.getElementById('form-error-list');
    const submitButton = document.getElementById('submit-order');

    const nameInput = document.getElementById('customer-name');
    const contactInput = document.getElementById('customer-contact');
    const dateInput = document.getElementById('date-needed');
    const noteInput = document.getElementById('note');
    const giftInput = document.getElementById('gift-card-message');

    const confirmationSection = document.getElementById('order-confirmation');
    const confirmationTitle = document.getElementById('confirmation-title');

    const rowRefs = [];
    const choiceLabels = [];
    const cardRefs = [];
    let expandedCardId = null;

    limitHintEl.textContent = `Pick at least ${limits.minTotalStems} stem and up to ${limits.maxTotalStems} stems in total (up to ${limits.maxQuantityPerOption} of one flower color).`;
    wrappingUnitCostEl.textContent = formatMoney(catalog.wrapping.cost, catalog.currency);
    dateInput.min = earliestDate;

    function totalStems() {
      let sum = 0;
      for (const qty of quantityByKey.values()) sum += qty;
      return sum;
    }

    function currentMaxStems() {
      const size = sizeOptions.find((s) => s.id === selectedSize);
      return size ? size.max_stems : limits.maxTotalStems;
    }

    function renderSizeControls() {
      sizeOptionsEl.replaceChildren();
      sizeOptions.forEach((size) => {
        const label = createEl('label', 'choice-label');
        const radio = document.createElement('input');
        radio.type = 'radio';
        radio.name = 'bouquetSize';
        radio.value = size.id;
        radio.checked = size.id === selectedSize;

        const card = createEl('span', 'choice-card size-choice-card');
        card.append(
          createEl('strong', '', size.name),
          createEl('small', '', `up to ${size.max_stems} stems`),
        );
        label.append(radio, card);

        label.classList.toggle('is-selected', radio.checked);
        radio.addEventListener('change', () => {
          if (radio.checked) {
            requestSizeChange(size.id);
          }
        });
        sizeOptionsEl.appendChild(label);
      });
    }

    function requestSizeChange(newSizeId) {
      if (newSizeId === selectedSize) return;
      const newMax = sizeOptions.find((s) => s.id === newSizeId)?.max_stems;
      const current = totalStems();
      if (newMax !== undefined && current > newMax) {
        sizeErrorEl.textContent = `You have ${current} stems selected. Remove ${current - newMax} more before switching to ${newSizeId === 'small' ? 'Small' : newSizeId === 'medium' ? 'Medium' : 'Large'}.`;
        sizeErrorEl.hidden = false;
        // Revert radio selection in DOM
        const radios = sizeOptionsEl.querySelectorAll('input[name="bouquetSize"]');
        for (const r of radios) {
          r.checked = r.value === selectedSize;
        }
        return;
      }
      selectedSize = newSizeId;
      sizeErrorEl.hidden = true;
      sizeErrorEl.textContent = '';
      for (const label of sizeOptionsEl.querySelectorAll('label.choice-label')) {
        const r = label.querySelector('input');
        label.classList.toggle('is-selected', r.value === selectedSize);
      }
      updateSummary();
    }

    function renderFlowerControls() {
      flowerOptionsEl.replaceChildren();
      rowRefs.length = 0;
      cardRefs.length = 0;

      const searchTerm = (flowerSearchEl.value || '').toLowerCase().trim();

      catalog.flowers.forEach((flower, flowerIndex) => {
        if (searchTerm && !flower.name.toLowerCase().includes(searchTerm)) {
          return;
        }

        const card = createEl('article', 'flower-card flower-card-collapsed');
        card.id = `flower-card-${flower.id}`;
        card.setAttribute('aria-label', flower.name);

        const header = createEl('div', 'flower-card-header');
        header.setAttribute('role', 'button');
        header.setAttribute('tabindex', '0');
        header.setAttribute('aria-expanded', 'false');
        header.setAttribute('aria-controls', `flower-colors-${flower.id}`);
        header.id = `flower-group-${flowerIndex}`;
        card.setAttribute('aria-labelledby', header.id);

        header.appendChild(createDoodle(flowerIconId(flower.id), 'doodle flower-card-icon'));
        const titleWrap = createEl('div', 'flower-title-text');
        const heading = createEl('h3', '', flower.name);
        const unitPill = createEl('span', 'unit-price-pill', `${formatMoney(flower.unit_price, catalog.currency)} each`);
        titleWrap.append(heading, unitPill);
        const expandBtn = createEl('button', 'flower-expand-btn', 'Choose colors');
        expandBtn.type = 'button';
        expandBtn.setAttribute('aria-label', `Choose ${flower.name} colors`);
        header.appendChild(titleWrap, expandBtn);
        card.appendChild(header);

        const colorsBody = createEl('div', 'flower-colors-body');
        colorsBody.id = `flower-colors-${flower.id}`;
        colorsBody.hidden = true;

        flower.colors.forEach((color, colorIndex) => {
          const key = `${flower.id}\u0000${color}`;
          const inputId = `qty-${flowerIndex}-${colorIndex}`;
          const row = createEl('div', 'color-qty-row');

          const label = createEl('label', 'color-label');
          label.htmlFor = inputId;
          const dot = createEl('span', 'swatch-dot');
          dot.style.backgroundColor = swatchColor(color);
          dot.setAttribute('aria-hidden', 'true');
          const textStack = createEl('span', 'color-name-stack');
          textStack.append(
            createEl('span', 'color-name', color),
            createEl('span', 'option-unit', formatMoney(flower.unit_price, catalog.currency)),
          );
          label.append(dot, textStack);

          const stepper = createEl('div', 'stepper');
          const minusBtn = createEl('button', 'stepper-btn', '−');
          minusBtn.type = 'button';
          minusBtn.setAttribute('aria-label', `Decrease ${flower.name} (${color}) quantity`);
          minusBtn.dataset.flowerId = flower.id;
          minusBtn.dataset.color = color;
          minusBtn.dataset.action = 'decrease';

          const input = createEl('input', 'qty-input');
          input.type = 'number';
          input.id = inputId;
          input.name = inputId;
          input.min = '0';
          input.max = String(limits.maxQuantityPerOption);
          input.step = '1';
          input.inputMode = 'numeric';
          input.value = String(quantityByKey.get(key) || 0);
          input.setAttribute('aria-label', `${flower.name}, ${color} quantity`);

          const plusBtn = createEl('button', 'stepper-btn', '+');
          plusBtn.type = 'button';
          plusBtn.setAttribute('aria-label', `Increase ${flower.name} (${color}) quantity`);
          plusBtn.dataset.flowerId = flower.id;
          plusBtn.dataset.color = color;
          plusBtn.dataset.action = 'increase';

          stepper.append(minusBtn, input, plusBtn);
          const lineTotalEl = createEl('div', 'line-total');
          row.append(label, stepper, lineTotalEl);
          colorsBody.appendChild(row);

          const ref = { key, flower, color, input, minusBtn, plusBtn, lineTotalEl };
          rowRefs.push(ref);

          minusBtn.addEventListener('click', () => changeQuantityByStep(key, -1));
          plusBtn.addEventListener('click', () => changeQuantityByStep(key, 1));

          input.addEventListener('input', () => {
            const raw = input.value.trim();
            if (raw === '') {
              quantityByKey.set(key, 0);
              updateSummary();
              return;
            }
            if (!/^\d+$/.test(raw)) {
              return;
            }
            const requested = Number(raw);
            const clamped = clampQuantity(key, requested);
            quantityByKey.set(key, clamped);
            if (clamped !== requested) {
              showLimitMessage(`Maximum ${limits.maxQuantityPerOption} per flower color and ${currentMaxStems()} stems total for ${selectedSize.charAt(0).toUpperCase() + selectedSize.slice(1)} size.`);
            } else {
              limitFeedbackEl.textContent = '';
            }
            clearFieldError('design');
            updateSummary();
          });

          const normalizeInput = () => {
            input.value = String(quantityByKey.get(key) || 0);
          };
          input.addEventListener('change', normalizeInput);
          input.addEventListener('blur', normalizeInput);
        });

        header.addEventListener('click', () => toggleCard(flower.id));
        header.addEventListener('keydown', (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            toggleCard(flower.id);
          }
        });

        cardRefs.push({ flowerId: flower.id, card, header, colorsBody, expandBtn });
        card.appendChild(colorsBody);
        flowerOptionsEl.appendChild(card);
      });
    }

    function toggleCard(flowerId) {
      if (expandedCardId === flowerId) {
        collapseCard(flowerId);
      } else {
        if (expandedCardId) {
          collapseCard(expandedCardId);
        }
        expandCard(flowerId);
      }
    }

    function expandCard(flowerId) {
      const ref = cardRefs.find((r) => r.flowerId === flowerId);
      if (!ref) return;
      ref.card.classList.remove('flower-card-collapsed');
      ref.card.classList.add('flower-card-expanded');
      ref.header.setAttribute('aria-expanded', 'true');
      ref.colorsBody.hidden = false;
      ref.expandBtn.textContent = 'Collapse';
      expandedCardId = flowerId;
    }

    function collapseCard(flowerId) {
      const ref = cardRefs.find((r) => r.flowerId === flowerId);
      if (!ref) return;
      ref.card.classList.remove('flower-card-expanded');
      ref.card.classList.add('flower-card-collapsed');
      ref.header.setAttribute('aria-expanded', 'false');
      ref.colorsBody.hidden = true;
      ref.expandBtn.textContent = 'Choose colors';
      expandedCardId = null;
    }

    function clampQuantity(key, requested) {
      const currentQty = quantityByKey.get(key) || 0;
      let otherStems = 0;
      for (const [otherKey, qty] of quantityByKey.entries()) {
        if (otherKey !== key) {
          otherStems += qty;
        }
      }
      const maxAllowedForThisRow = Math.max(0, Math.min(limits.maxQuantityPerOption, currentMaxStems() - otherStems));
      const safeInteger = Number.isInteger(requested) ? requested : currentQty;
      return Math.min(maxAllowedForThisRow, Math.max(0, safeInteger));
    }

    function changeQuantityByStep(key, delta) {
      const current = quantityByKey.get(key) || 0;
      const requested = current + delta;
      const clamped = clampQuantity(key, requested);
      quantityByKey.set(key, clamped);

      if (delta > 0 && clamped === current) {
        const sizeName = sizeOptions.find((s) => s.id === selectedSize)?.name || selectedSize;
        showLimitMessage(
          current >= limits.maxQuantityPerOption
            ? `You can choose up to ${limits.maxQuantityPerOption} of one flower color.`
            : `A ${sizeName} bouquet can have up to ${currentMaxStems()} stems in total.`,
        );
      } else {
        limitFeedbackEl.textContent = '';
        clearFieldError('design');
      }

      for (const ref of rowRefs) {
        ref.input.value = String(quantityByKey.get(ref.key) || 0);
      }
      updateSummary();
    }

    function showLimitMessage(message) {
      limitFeedbackEl.textContent = message;
    }

    flowerSearchEl.addEventListener('input', () => {
      renderFlowerControls();
      if (expandedCardId) {
        const ref = cardRefs.find((r) => r.flowerId === expandedCardId);
        if (ref && !ref.colorsBody.hidden) {
          expandCard(expandedCardId);
        }
      }
    });

    function renderChoiceControls() {
      wrappingOptionsEl.replaceChildren();
      catalog.wrapping.colors.forEach((color) => {
        const label = createEl('label', 'choice-label');
        const radio = document.createElement('input');
        radio.type = 'radio';
        radio.name = 'wrappingColor';
        radio.value = color;
        radio.checked = color === selectedWrapping;

        const card = createEl('span', 'choice-card');
        const dot = createEl('span', 'swatch-dot swatch-dot-lg');
        dot.style.backgroundColor = swatchColor(color);
        dot.setAttribute('aria-hidden', 'true');
        const textWrap = createEl('span', 'choice-text');
        textWrap.append(createEl('strong', '', color), createEl('small', '', 'Wrapping'));
        card.append(dot, textWrap);
        label.append(radio, card);

        label.classList.toggle('is-selected', radio.checked);
        radio.addEventListener('change', () => {
          if (radio.checked) {
            selectedWrapping = color;
            clearFieldError('wrappingColor');
            updateChoiceSelectedState();
            updateSummary();
          }
        });

        choiceLabels.push({ radio, label });
        wrappingOptionsEl.appendChild(label);
      });

      ribbonOptionsEl.replaceChildren();
      catalog.ribbons.forEach((ribbon) => {
        const label = createEl('label', 'choice-label');
        const radio = document.createElement('input');
        radio.type = 'radio';
        radio.name = 'ribbonId';
        radio.value = ribbon.id;
        radio.checked = ribbon.id === selectedRibbon;

        const card = createEl('span', 'choice-card');
        card.appendChild(createDoodle('doodle-bow', 'doodle doodle-xs'));
        const textWrap = createEl('span', 'choice-text');
        textWrap.append(
          createEl('strong', '', ribbon.name),
          createEl('small', '', formatMoney(ribbon.cost, catalog.currency)),
        );
        card.appendChild(textWrap);
        label.append(radio, card);

        label.classList.toggle('is-selected', radio.checked);
        radio.addEventListener('change', () => {
          if (radio.checked) {
            selectedRibbon = ribbon.id;
            clearFieldError('ribbonId');
            updateChoiceSelectedState();
            updateSummary();
          }
        });

        choiceLabels.push({ radio, label });
        ribbonOptionsEl.appendChild(label);
      });
    }

    function updateChoiceSelectedState() {
      for (const entry of choiceLabels) {
        entry.label.classList.toggle('is-selected', entry.radio.checked);
      }
    }

    function currentDesign() {
      const items = [];
      for (const flower of catalog.flowers) {
        for (const color of flower.colors) {
          const qty = quantityByKey.get(`${flower.id}\u0000${color}`) || 0;
          if (qty > 0) {
            items.push({ flowerId: flower.id, color, quantity: qty });
          }
        }
      }
      return { size: selectedSize, items, wrappingColor: selectedWrapping, ribbonId: selectedRibbon };
    }

    function appendSummaryLine(listEl, nameText, priceText) {
      const li = createEl('li', 'summary-line');
      li.append(
        createEl('span', 'summary-line-name', nameText),
        createEl('span', 'summary-line-price', priceText),
      );
      listEl.appendChild(li);
    }

    let previewRenderId = 0;

    function renderBouquet(design) {
      const renderId = ++previewRenderId;
      if (window.BouquetPreview && typeof window.BouquetPreview.render === 'function') {
        window.BouquetPreview.render(bouquetPreviewEl, design, catalog);
      }
      if (window.Bouquet3D && typeof window.Bouquet3D.render === 'function') {
        Promise.resolve(window.Bouquet3D.render(bouquetPreviewEl, design, catalog))
          .then((used3d) => {
            if (!used3d && renderId === previewRenderId && window.BouquetPreview) {
              window.BouquetPreview.render(bouquetPreviewEl, design, catalog);
            }
          })
          .catch(() => {
            if (renderId === previewRenderId && window.BouquetPreview) {
              window.BouquetPreview.render(bouquetPreviewEl, design, catalog);
            }
          });
      }
    }

    function updateSummary() {
      const design = currentDesign();
      const quote = calculateLiveQuote(design, catalog);
      renderBouquet(design);

      summaryEmptyEl.hidden = quote.items.length > 0;
      summaryLinesEl.replaceChildren();
      for (const item of quote.items) {
        appendSummaryLine(
          summaryLinesEl,
          `${item.flowerName} (${item.color}) × ${item.quantity}`,
          formatMoney(item.lineTotal, quote.currency),
        );
      }

      summaryWrappingLabel.textContent = `Wrapping (${quote.wrappingColor})`;
      summaryWrappingCost.textContent = formatMoney(quote.wrappingCost, quote.currency);
      summaryRibbonLabel.textContent = `Ribbon (${quote.ribbonName})`;
      summaryRibbonCost.textContent = formatMoney(quote.ribbonCost, quote.currency);
      liveTotalEl.textContent = formatMoney(quote.total, quote.currency);
      summaryStemsEl.textContent = String(quote.totalStems);

      const size = sizeOptions.find((s) => s.id === quote.size) || defaultSize;
      summarySizeNameEl.textContent = size.name;
      summarySizeLimitEl.textContent = `(max ${size.max_stems} stems)`;
      summarySizeEl.hidden = false;

      const stemsUsed = quote.totalStems;
      const maxStems = quote.sizeMaxStems || limits.maxTotalStems;
      limitHintEl.textContent = `${stemsUsed}/${maxStems} stems (${size.name} size). Up to ${limits.maxQuantityPerOption} of one flower color.`;

      for (const ref of rowRefs) {
        const qty = quantityByKey.get(ref.key) || 0;
        ref.lineTotalEl.textContent = formatMoney(ref.flower.unit_price * qty, quote.currency);
        ref.minusBtn.disabled = isSubmitting || qty === 0;
        ref.plusBtn.disabled = isSubmitting
          || qty >= limits.maxQuantityPerOption
          || stemsUsed >= maxStems;
        ref.input.disabled = isSubmitting;
      }

      for (const entry of choiceLabels) {
        entry.radio.disabled = isSubmitting;
      }

      return quote;
    }

    function clearFieldError(fieldKey) {
      const config = FIELD_MAP[fieldKey];
      if (!config) return;
      const errorEl = document.getElementById(config.errorId);
      if (errorEl) {
        errorEl.hidden = true;
        errorEl.textContent = '';
      }
      if (config.inputId) {
        const input = document.getElementById(config.inputId);
        if (input) input.removeAttribute('aria-invalid');
      }
    }

    function clearAllErrors() {
      Object.keys(FIELD_MAP).forEach(clearFieldError);
      errorSummary.hidden = true;
      errorList.replaceChildren();
    }

    function showErrors(fieldErrors, fallbackMessage) {
      clearAllErrors();
      const summaryItems = [];
      const source = fieldErrors && typeof fieldErrors === 'object' ? fieldErrors : {};
      const handledKeys = new Set();

      for (const [fieldKey, message] of Object.entries(source)) {
        if (typeof message !== 'string' || !message.trim()) {
          continue;
        }
        const config = FIELD_MAP[fieldKey];
        handledKeys.add(fieldKey);

        if (config) {
          const errorEl = document.getElementById(config.errorId);
          if (errorEl) {
            errorEl.textContent = message;
            errorEl.hidden = false;
          }
          if (config.inputId) {
            const input = document.getElementById(config.inputId);
            if (input) input.setAttribute('aria-invalid', 'true');
          }

          const targetId = config.inputId || config.targetId;
          const li = document.createElement('li');
          const link = createEl('a', '', message);
          link.href = `#${targetId}`;
          link.addEventListener('click', (event) => {
            event.preventDefault();
            const target = document.getElementById(targetId);
            if (target) {
              if (!target.matches('input, textarea, button') && !target.hasAttribute('tabindex')) {
                target.setAttribute('tabindex', '-1');
              }
              target.focus();
            }
          });
          li.appendChild(link);
          summaryItems.push(li);
        }
      }

      for (const [fieldKey, message] of Object.entries(source)) {
        if (!handledKeys.has(fieldKey) && typeof message === 'string' && message.trim()) {
          summaryItems.push(createEl('li', '', message));
        }
      }

      if (summaryItems.length === 0 && fallbackMessage) {
        summaryItems.push(createEl('li', '', fallbackMessage));
      }

      if (summaryItems.length > 0) {
        errorList.replaceChildren(...summaryItems);
        errorSummary.hidden = false;
        errorSummary.focus();
      }
    }

    function clientPrecheck(design, customer, quote) {
      const fieldErrors = {};
      if (quote.totalStems < limits.minTotalStems) {
        fieldErrors.design = 'Please choose at least one flower for your bouquet.';
      }
      if (!customer.name || customer.name.length > 80) {
        fieldErrors.name = 'Enter your name (up to 80 characters).';
      }
      if (customer.contact.length < 3 || customer.contact.length > 100) {
        fieldErrors.contact = 'Enter a valid phone number or social handle.';
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(customer.dateNeeded) || customer.dateNeeded < earliestDate) {
        fieldErrors.dateNeeded = `Choose ${earliestDateFormatted} or later (earliest delivery date).`;
      }
      if (customer.note.length > 500) {
        fieldErrors.note = 'Note must be 500 characters or fewer.';
      }
      if (customer.giftCardMessage.length > 200) {
        fieldErrors.giftCardMessage = 'Gift card message must be 200 characters or fewer.';
      }
      return fieldErrors;
    }

    noteInput.addEventListener('input', () => {
      document.getElementById('note-count').textContent = `${noteInput.value.length} / 500`;
      clearFieldError('note');
    });
    giftInput.addEventListener('input', () => {
      document.getElementById('gift-card-count').textContent = `${giftInput.value.length} / 200`;
      clearFieldError('giftCardMessage');
    });
    nameInput.addEventListener('input', () => clearFieldError('name'));
    contactInput.addEventListener('input', () => clearFieldError('contact'));
    dateInput.addEventListener('input', () => clearFieldError('dateNeeded'));

    orderForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (isSubmitting) return;

      const customer = {
        name: nameInput.value.trim(),
        contact: contactInput.value.trim(),
        dateNeeded: dateInput.value.trim(),
        note: noteInput.value,
        giftCardMessage: giftInput.value,
      };
      const design = currentDesign();
      const quote = calculateLiveQuote(design, catalog);

      const precheckErrors = clientPrecheck(design, customer, quote);
      if (Object.keys(precheckErrors).length > 0) {
        showErrors(precheckErrors);
        return;
      }

      clearAllErrors();
      isSubmitting = true;
      submitButton.disabled = true;
      submitButton.textContent = 'Saving your order…';
      orderForm.setAttribute('aria-busy', 'true');
      updateSummary();

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 20000);

      try {
        const response = await fetch('/api/orders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ design, customer }),
          signal: controller.signal,
        });
        const data = await response.json().catch(() => null);

        if (!response.ok || !data || !data.ok) {
          const message = data && data.error ? data.error : 'We could not save your order. Please try again.';
          showErrors(data ? data.fieldErrors : {}, message);
          return;
        }

        showConfirmation(data);
      } catch (error) {
        const message = error && error.name === 'AbortError'
          ? 'Saving took too long. Please check your connection and try again.'
          : 'Could not reach the server. Please check your connection and try again.';
        showErrors({}, message);
      } finally {
        clearTimeout(timeoutId);
        isSubmitting = false;
        submitButton.disabled = false;
        submitButton.textContent = 'Place order';
        orderForm.removeAttribute('aria-busy');
        updateSummary();
      }
    });

    function showConfirmation(data) {
      document.getElementById('confirmed-order-code').textContent = data.orderCode;
      document.getElementById('confirmed-date').textContent = data.dateNeededFormatted;
      document.getElementById('confirmed-size').textContent = data.quote.sizeName;
      document.getElementById('confirmed-total').textContent = data.totalFormatted;
      document.getElementById('confirmed-stems').textContent = String(data.quote.totalStems);

      const linesEl = document.getElementById('confirmed-lines');
      linesEl.replaceChildren();
      for (const item of data.quote.items) {
        appendSummaryLine(
          linesEl,
          `${item.flowerName} (${item.color}) × ${item.quantity}`,
          formatMoney(item.lineTotal, data.currency),
        );
      }

      document.getElementById('confirmed-wrapping-ribbon').textContent = [
        `Wrapping: ${data.quote.wrappingColor} (${formatMoney(data.quote.wrappingCost, data.currency)})`,
        `Ribbon: ${data.quote.ribbonName} (${formatMoney(data.quote.ribbonCost, data.currency)})`,
      ].join('  •  ');

      const giftText = giftInput.value.trim();
      const giftWrap = document.getElementById('confirmed-gift-wrap');
      giftWrap.hidden = !giftText;
      document.getElementById('confirmed-gift-text').textContent = giftText;

      const absoluteUrl = new URL(data.reopenUrl, window.location.origin).href;
      document.getElementById('reopen-url-input').value = absoluteUrl;
      document.getElementById('reopen-link-anchor').href = data.reopenUrl;
      document.getElementById('copy-feedback').textContent = '';

      customizerLayout.hidden = true;
      orderFormSection.hidden = true;
      confirmationSection.hidden = false;
      confirmationTitle.focus();
      confirmationSection.scrollIntoView({ block: 'start' });
    }

    document.getElementById('start-new-btn').addEventListener('click', () => {
      for (const key of quantityByKey.keys()) {
        quantityByKey.set(key, 0);
      }
      for (const ref of rowRefs) {
        ref.input.value = '0';
      }

      selectedSize = defaultSize.id;
      selectedWrapping = catalog.wrapping.colors[0];
      selectedRibbon = catalog.ribbons[0].id;

      renderSizeControls();
      renderChoiceControls();
      updateChoiceSelectedState();

      orderForm.reset();
      document.getElementById('note-count').textContent = '0 / 500';
      document.getElementById('gift-card-count').textContent = '0 / 200';
      clearAllErrors();
      updateSummary();

      confirmationSection.hidden = true;
      customizerLayout.hidden = false;
      orderFormSection.hidden = false;
      document.getElementById('customizer-title').focus();
      window.scrollTo({ top: 0 });
    });

    async function copyTextToClipboard(text, successMessage) {
      const feedbackEl = document.getElementById('copy-feedback');
      try {
        if (navigator.clipboard && window.isSecureContext) {
          await navigator.clipboard.writeText(text);
        } else {
          const helper = document.createElement('textarea');
          helper.value = text;
          helper.setAttribute('readonly', '');
          helper.style.position = 'fixed';
          helper.style.opacity = '0';
          document.body.appendChild(helper);
          helper.select();
          const copied = document.execCommand('copy');
          document.body.removeChild(helper);
          if (!copied) throw new Error('Copy command failed');
        }
        feedbackEl.textContent = successMessage;
      } catch {
        feedbackEl.textContent = 'Could not copy automatically. Please select the text and copy it manually.';
      }
    }

    document.getElementById('copy-code-btn').addEventListener('click', () => {
      const code = document.getElementById('confirmed-order-code').textContent;
      copyTextToClipboard(code, 'Order code copied!');
    });

    document.getElementById('copy-link-btn').addEventListener('click', () => {
      const url = document.getElementById('reopen-url-input').value;
      copyTextToClipboard(url, 'Bouquet design link copied!');
    });

    renderSizeControls();
    renderFlowerControls();
    renderChoiceControls();
    updateSummary();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
