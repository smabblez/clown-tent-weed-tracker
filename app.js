(() => {
  "use strict";

  const config = window.TRACKER_CONFIG || {};
  const TRIMMINGS_PER_BOX = 15;
  const OWN_BOX_PRICE = 2000;
  const MEMBER_BOX_PRICE = 4000;
  const CUSTOMER_BOX_PRICE = 6500;
  const CUSTOMER_BOX_MIN_PRICE = 4000;
  const PAYOUT_RATES = Object.freeze({ grower: 0.70, gang: 0.15, seller: 0.15 });
  const MAX_MONEY_CENTS = Math.floor(Number.MAX_SAFE_INTEGER / 100);
  const state = { members: [], strains: [], grows: [], supplies: [], sales: [], corrections: [], weeks: [], activeWeek: null, accessCode: sessionStorage.getItem("ct_access") || "", adminCode: sessionStorage.getItem("ct_admin") || "", memberName: sessionStorage.getItem("ct_member") || "", pendingView: "", busy: false };
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const wholeMoney = new Intl.NumberFormat("en-US", { style: "currency", currency: config.CURRENCY || "USD", maximumFractionDigits: 0 });
  const decimalMoney = new Intl.NumberFormat("en-US", { style: "currency", currency: config.CURRENCY || "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const money = { format: function (value) { const amount = rounded(value); return (Number.isInteger(amount) ? wholeMoney : decimalMoney).format(amount); } };
  const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
  const trackerTime = window.TrackerTime;
  let toastTimer;
  let sessionGeneration = 0;
  let adminVerification = 0;
  let pendingSale = readPendingSale();
  let saleProduct = pendingSale ? "boxes" : "rosin";
  let restoredPendingSale = false;
  let saleLineSequence = 0;
  let boxStockMode = "auto", boxChosenGrowers = [];
  // Repeat-entry choices live only in this open tab, never in shared records.
  const entryDefaults = { members: {}, growStrain: "", saleStrain: "", salePrices: new Map() };
  const SNAPSHOT_KEY = "ct_snapshot_v1";
  let rosinTracker;
  let ordersTracker;
  let growMode = "harvest";
  const SNAPSHOT_MAX_AGE = 12 * 60 * 60 * 1000;
  let hasSnapshot = false;
  let snapshotConfirmed = false;
  let lastSyncedAt = 0;
  let lastResponseCached = false;
  let lastSyncServerGenerated = false;
  let busyControls = [];
  let busyNoticeTimer;
  const MAX_PAYOUT_ITEMS = 500;
  let displayedPayoutItems = [];
  let displayedPayoutGroups = new Map();
  let checkoutCorrection = null;
  let pendingCheckoutCorrection = readPendingCheckoutCorrection();
  let statementDeepLinkUsed = false;
  let statementRenderKey = "";

  function clearSnapshot() {
    try { sessionStorage.removeItem(SNAPSHOT_KEY); } catch (_) {}
  }
  function cacheSnapshot(data, sync) {
    lastSyncedAt = sync ? Date.parse(sync.generatedAt) : Date.now();
    lastResponseCached = Boolean(sync && sync.cached);
    lastSyncServerGenerated = Boolean(sync && sync.serverGenerated !== false);
    hasSnapshot = true;
    snapshotConfirmed = true;
    try {
      sessionStorage.setItem(SNAPSHOT_KEY, JSON.stringify({ api: config.API_URL, wave: config.WAVE_LABEL || "", savedAt: lastSyncedAt, serverGenerated: lastSyncServerGenerated, data: data }));
    } catch (_) { clearSnapshot(); }
  }
  function restoreSnapshot() {
    if (!state.accessCode) return false;
    try {
      const saved = JSON.parse(sessionStorage.getItem(SNAPSHOT_KEY) || "null");
      if (!saved || saved.api !== config.API_URL || saved.wave !== (config.WAVE_LABEL || "") ||
          !Number.isFinite(saved.savedAt) || Date.now() - saved.savedAt < -45000 || Date.now() - saved.savedAt > SNAPSHOT_MAX_AGE ||
          !saved.data || (rosinTracker && !saved.data.capabilities?.rosin) || !Array.isArray(saved.data.members) || !saved.data.members.every(function (member) { return typeof member === "string"; }) ||
          !["strains", "grows", "supplies", "sales", "weeks", "saleStock", "corrections"].every(function (key) { return Array.isArray(saved.data[key]) && saved.data[key].every(function (row) { return row && typeof row === "object" && !Array.isArray(row); }); })) {
        clearSnapshot(); return false;
      }
      if (saved.data.capabilities?.harvestStock === true && (!Array.isArray(saved.data.harvestStock) || !saved.data.harvestStock.every(row => row && typeof row.strain === "string" && Number.isSafeInteger(row.bags) && row.bags >= 0))) { clearSnapshot(); return false; }
      applyData(saved.data);
      lastSyncedAt = saved.savedAt;
      lastSyncServerGenerated = saved.serverGenerated === true;
      hasSnapshot = true;
      snapshotConfirmed = false;
      lastResponseCached = false;
      // Returning manager sessions must verify again before using manager controls.
      lockAdmin();
      renderAll();
      closeAccess();
      if (location.hash === "#manager") { state.pendingView = "manager"; showView("dashboard", false); }
      return true;
    } catch (_) {
      clearSnapshot();
      hasSnapshot = false;
      snapshotConfirmed = false;
      lastSyncedAt = 0;
      lastResponseCached = false;
      lastSyncServerGenerated = false;
      applyData({});
      return false;
    }
  }
  function syncNotice(message, kind) {
    const notice = $("[data-sync-notice]");
    notice.hidden = !message;
    notice.dataset.kind = kind || "pending";
    $("[data-sync-message]", notice).textContent = message || "";
    const refresh = $("button", notice);
    refresh.hidden = kind !== "error" && kind !== "cached";
    refresh.textContent = kind === "error" ? "Retry" : "Refresh now";
  }
  function updateSaveAvailability() {
    $$(".tracker-form button[type=submit], [data-action=settle-selected], [data-pay-member], [data-action=rollover-week]").forEach(function (button) {
      button.disabled = state.busy || !snapshotConfirmed;
    });
    if (!state.busy && snapshotConfirmed) updatePayoutSelection();
    updateSaleProduct();
    rosinTracker?.render();
    ordersTracker?.render();
    updateGrowMode();
    if (pendingCheckoutCorrection && checkoutCorrection && $("#correctionForm").recordType.value === "checkout") lockCheckoutFields(true);
  }
  function growPressPending() {
    const pending = rosinTracker?.pendingState?.();
    return pending?.action === "pressRosin" || pending?.action === "unknown";
  }
  function harvestStockEnabled() { return state.capabilities?.harvestStock === true; }
  function harvestBoxEntry() { return pendingSale ? pendingSale.harvestStock === true : harvestStockEnabled(); }
  function harvestInventory(growers) {
    const strains = new Map();
    const rows = growers === undefined ? state.harvestStock || [] : (state.harvestGrowerStock || []).filter(row => growers.includes(row.grower));
    rows.forEach(function (row) {
      if (row.strain && Number.isSafeInteger(Number(row.bags))) strains.set(row.strain, (strains.get(row.strain) || 0) + Math.max(0, Number(row.bags)));
    });
    return Array.from(strains, ([strain, bags]) => ({ strain: strain, bags: bags }));
  }
  // Orders have no strain until checkout. Only whole units of each strain count.
  function stockPlan(extraProduct, extraQuantity = 0, harvest) {
    if (!harvestStockEnabled() || !state.capabilities?.pendingOrders) return null;
    const inventory = harvestInventory();
    if (harvest) {
      const row = inventory.find(row => row.strain === harvest.strain);
      if (row) row.bags += harvest.bags;
      else inventory.push(harvest);
    }
    const capacity = inventory.reduce((sum, row) => sum + Math.floor(row.bags / 6), 0);
    const byStrain = inventory.map(row => Math.floor(row.bags / 60)).sort((a,b) => b - a);
    const boxCapacity = byStrain.reduce((sum, n) => sum + n, 0);
    const pickupBoxes = byStrain.slice(0,100).reduce((sum, n) => sum + n, 0);
    let boxes = extraProduct === "box" ? extraQuantity : 0;
    let rosin = extraProduct === "rosin" ? extraQuantity : 0;
    for (const order of state.orders || []) {
      if (order.status !== "open") continue;
      const remaining = Number(order.remainingQuantity);
      if (!Number.isSafeInteger(remaining) || remaining < 1) continue;
      if (order.product === "box") boxes += remaining;
      if (order.product === "rosin") rosin += remaining;
    }
    const demand = rosin + boxes * 10;
    const balance = capacity - demand;
    const missingBoxes = Math.max(0, boxes - boxCapacity);
    const boxWarning = missingBoxes ? "Short " + quantity(missingBoxes, "whole box", "whole boxes") + ". Each needs 60 bags of one strain." : "";
    const boxLimited = missingBoxes > 0 && balance >= 0;
    const balanceText = boxLimited ? "-" + quantity(missingBoxes, "box", "boxes") : number.format(balance) + " rosin";
    return { capacity, pickupBoxes, demand, balance, balanceText, boxDemand: boxes, spareBoxes: boxCapacity - boxes, boxWarning, short: balance < 0 || missingBoxes > 0 };
  }
  function selectedBoxGrowers() {
    if (!harvestBoxEntry() || !memberPurchaseActive()) return undefined;
    if (pendingSale) { const names = Array.from(new Set(pendingSale.lines.flatMap(line => line.preferredGrowers || []))); return names.length ? names : undefined; }
    if (boxStockMode === "my") return $("#saleForm").seller.value ? [$("#saleForm").seller.value] : [];
    return boxStockMode === "choose" ? boxChosenGrowers.slice() : undefined;
  }
  function harvestBoxStock() { return harvestInventory(selectedBoxGrowers()).map(row => ({ strain: row.strain, boxes: Math.floor(row.bags / 60) })); }
  function renderBoxStockChoice() {
    const panel = $("[data-box-member-stock]");
    if (!panel) return;
    const visible = harvestBoxEntry() && memberPurchaseActive();
    panel.hidden = !visible;
    const selected = selectedBoxGrowers();
    const mode = pendingSale ? selected ? "choose" : "auto" : boxStockMode;
    $$("[data-box-stock-mode]").forEach(button => { button.setAttribute("aria-pressed", String(button.dataset.boxStockMode === mode)); button.disabled = !!pendingSale || state.busy; });
    $("[data-box-stock-selection]").textContent = mode === "my" ? $("#saleForm").seller.value ? "Only " + $("#saleForm").seller.value + "’s harvest." : "Choose a buyer first." : mode === "choose" ? "Only checked growers will supply this purchase." : "Uses the oldest available harvest.";
    const list = $("[data-box-member-growers]"); list.hidden = mode !== "choose" || !visible;
    const growers = new Map();
    (state.harvestGrowerStock || []).forEach(row => { if (row.bags > 0) growers.set(row.grower, (growers.get(row.grower) || 0) + num(row.bags)); });
    (selected || []).forEach(name => { if (!growers.has(name)) growers.set(name, 0); });
    list.innerHTML = Array.from(growers).sort((a,b) => a[0].localeCompare(b[0])).map(([name,bags]) => '<label><input type="checkbox" data-box-member-preferred value="' + esc(name) + '"' + ((selected || []).includes(name) ? ' checked' : '') + (pendingSale || state.busy ? ' disabled' : '') + '><span>' + esc(name) + '<small>' + quantity(bags,"bag","bags") + ' in the ledger</small></span></label>').join("") || '<p>No unsold harvest recorded.</p>';
  }
  function chooseBoxStockMode(mode) {
    if (!["auto", "my", "choose"].includes(mode) || state.busy || pendingSale || !harvestBoxEntry() || !memberPurchaseActive()) return false;
    boxStockMode = mode; $("#saleForm").dataset.draftEdited = "true";
    refreshSaleLines(); updateSalePreview(); return true;
  }
  function chooseBoxGrowers(names) {
    if (state.busy || pendingSale || !harvestBoxEntry() || !memberPurchaseActive()) return false;
    boxChosenGrowers = Array.from(new Set(names)); $("#saleForm").dataset.draftEdited = "true";
    refreshSaleLines(); updateSalePreview(); return true;
  }
  function updateGrowMode() {
    const pending = rosinTracker?.pendingState?.();
    const lockedToPress = growPressPending();
    const simple = harvestStockEnabled();
    if (lockedToPress) growMode = "press";
    else if (simple) growMode = "harvest";
    const active = growMode;
    const harvest = $("#growForm"), press = $("#rosinPressForm");
    if (harvest) { harvest.hidden = active !== "harvest"; harvest.inert = active !== "harvest"; }
    if (press) { press.hidden = active !== "press"; press.inert = active !== "press"; }
    const switcher = $("[data-grow-mode-switch]");
    if (switcher) switcher.hidden = simple;
    $$("[data-grow-label]").forEach(node => { node.textContent = simple ? "Grow" : "Grow/Press"; });
    const growHelp = $("[data-grow-help]");
    if (growHelp) growHelp.textContent = simple ? "Log harvested trimmings" : "Trimmings or rosin";
    $$("[data-grow-mode]").forEach(function (button) {
      button.setAttribute("aria-pressed", String(button.dataset.growMode === active));
      button.disabled = state.busy || lockedToPress;
    });
    const notice = $("[data-grow-pending]");
    if (notice) {
      notice.hidden = !lockedToPress;
      notice.textContent = pending?.action === "unknown" ? "An unfinished entry could not be restored. Check History before adding another." : pending?.saving ? "Saving the press. Wait for confirmation." : "Check the previous press save before starting another entry.";
    }
    const shortcut = $("[data-after-grow]");
    if (shortcut) shortcut.disabled = state.busy || !snapshotConfirmed || !!pendingSale || !!rosinTracker?.pending();
  }
  function chooseGrowMode(mode) {
    if (!["harvest", "press"].includes(mode) || state.busy || growPressPending() || harvestStockEnabled() && mode === "press") return false;
    growMode = mode;
    updateGrowMode();
    return true;
  }
  function boxSalesAvailable() {
    const cap = state.capabilities || {};
    return cap.boxSales === true && cap.rawBagsPerBox === 60 && cap.rosinPerBox === 10 && num(cap.customerRosinPrice) > 0 && Math.round(num(cap.customerBoxPrice)*100) === Math.round(num(cap.customerRosinPrice)*100)*10;
  }
  function customerBoxPrice() {
    return boxSalesAvailable() ? num(state.capabilities.customerBoxPrice) : CUSTOMER_BOX_PRICE;
  }
  function currentPricingAvailable() { return state.capabilities?.customerRosinMinPrice === 400 && state.capabilities?.customerBoxMinPrice === CUSTOMER_BOX_MIN_PRICE; }
  function memberBoxPreviewPrice(value) { return [2000,3000,MEMBER_BOX_PRICE].includes(Number(value)); }
  function updateSaleProduct() {
    const rosinPending = !!rosinTracker?.pending();
    const product = pendingSale ? "boxes" : rosinPending ? "rosin" : saleProduct;
    const boxes = $("[data-legacy-box-sale]"), rosin = $("[data-rosin-sale]");
    if (boxes) { boxes.hidden = product !== "boxes"; boxes.inert = product !== "boxes"; }
    if (rosin) { rosin.hidden = product !== "rosin"; rosin.inert = product !== "rosin"; }
    $$("[data-sale-product]").forEach(function (button) {
      button.setAttribute("aria-pressed", String(button.dataset.saleProduct === product));
      button.disabled = state.busy || !!pendingSale || rosinPending || !!selectedSaleOrder() && button.dataset.saleProduct !== product;
    });
    $("[data-sale-product-pending]").hidden = !pendingSale && !rosinPending;
    const note = $("[data-box-connection]");
    note.hidden = boxSalesAvailable() && currentPricingAvailable() || !!pendingSale;
    note.textContent = "Refresh to load current sale prices before saving. Your draft stays here.";
    const pickup = selectedSaleOrder();
    const boxForm = $("#saleForm");
    const boxesOrdered = pickup && product === "boxes" && !pendingSale;
    const boxLines = saleLineValues();
    const invalidPickup = boxesOrdered && validateSaleOrder(pickup, "box", memberPurchaseActive(), boxForm.seller.value,
      boxLines.reduce((n,line) => n + num(line.boxes), 0));
    $("#saleForm button[type=submit]").disabled = state.busy || !snapshotConfirmed || rosinPending || product !== "boxes" || !!invalidPickup || (!pendingSale && (!boxSalesAvailable() || !currentPricingAvailable())) || pendingSale?.harvestStock === true && !harvestStockEnabled() || !pendingSale && harvestBoxEntry() && Boolean(harvestSaleShortage(boxLines));
    const cap = state.capabilities || {};
    const rosinPrice = num(cap.customerRosinPrice) || 650;
    $("[data-retail-equivalence]").textContent = "1 box = 10 rosin. Either costs " + money.format(rosinPrice * 10) + " at the standard customer price or $4,000 for members.";
    if (!pendingSale) $$(".sale-line", $("#saleLines")).forEach(function (line) {
      const price = $("[data-line-price]", line);
      if (!price.readOnly && price.dataset.suggested === "true" && !$("#saleForm").dataset.draftEdited && !$('[data-line-boxes]',line).value) price.value = customerBoxPrice();
      updateSaleLinePrice(line);
    });
  }
  function chooseSaleProduct(product) {
    if (!["rosin", "boxes"].includes(product) || state.busy || pendingSale || rosinTracker?.pending()) return false;
    const order = ordersTracker?.selectedOrder();
    if (order && product !== (order.product === "box" ? "boxes" : "rosin")) { toast("Clear the selected order before switching products."); return false; }
    if (product !== saleProduct) {
      const source = saleProduct === "boxes" ? $("#saleForm") : $("#rosinSaleForm");
      const mode = (source.elements.entryKind || source.elements.mode).value === "member" ? "member" : "customer";
      const seller = source.elements.seller.value;
      if (product === "rosin") rosinTracker?.inheritSaleContext?.({ mode: mode, seller: seller });
      else {
        const target = $("#saleForm");
        const rows = $$(".sale-line", $("#saleLines"));
        const edited = target.dataset.draftEdited || target.dataset.dateEdited || target.reference.value || rows.length > 1 || rows.some(line => $("[data-line-boxes]", line).value || $("[data-line-price]", line).dataset.suggested === "false");
        if (!edited) {
          target.elements.entryKind.value = mode;
          if (state.members.includes(seller)) { target.seller.value = seller; target.dataset.memberChosen = "true"; }
          refreshSaleLines();
          updateSalePreview();
        }
      }
    }
    saleProduct = product;
    updateSaveAvailability();
    return true;
  }
  function beginBusy(kind, form) {
    state.busy = true;
    state.refreshing = kind === "refresh";
    busyControls = [];
    const remember = function (element, text) {
      busyControls.push({ element: element, disabled: element.disabled, text: text === undefined ? null : element.textContent });
      element.disabled = true;
      if (text !== undefined) element.textContent = text;
    };
    $$("button[type=submit]").forEach(function (button) {
      const ownForm = button.closest("form");
      remember(button, ownForm === form ? (kind === "refresh" ? "Opening..." : "Saving...") : (kind === "refresh" && ownForm && ownForm.classList.contains("tracker-form") ? "Refreshing..." : undefined));
    });
    if (form && kind === "save") $$("input, select, textarea, button[type=button]", form).forEach(function (field) { remember(field); });
    if (form) form.setAttribute("aria-busy", "true");
    $$("[data-action=refresh]").forEach(function (button) { button.disabled = true; });
    updateSaveAvailability();
    busyNoticeTimer = setTimeout(function () {
      if (kind === "save" && form) setFormFeedback(form, "Still saving. Wait for confirmation before entering the next one.", "pending");
      else if (kind === "refresh") {
        if (hasSnapshot) syncNotice("Still checking the latest stock and payouts. You can browse while it loads.");
        else $("[data-startup-message]").textContent = "Still connecting. Your entries have not changed.";
        if ($("[data-access-dialog]").open) $("[data-access-error]").textContent = "Still connecting...";
      }
    }, 7000);
  }
  function endBusy() {
    clearTimeout(busyNoticeTimer);
    busyControls.forEach(function (item) {
      item.element.disabled = item.disabled;
      if (item.text !== null) item.element.textContent = item.text;
    });
    busyControls = [];
    $$("form[aria-busy=true]").forEach(function (form) { form.setAttribute("aria-busy", "false"); });
    state.busy = false;
    state.refreshing = false;
    $$("[data-action=refresh]").forEach(function (button) { button.disabled = false; });
    updateSaveAvailability();
    if (pendingSale) lockSaleDraft(true);
    updateSalePurchaseMode();
  }

  function esc(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (char) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char];
    });
  }
  function num(value) { const number = Number(value); return Number.isFinite(number) ? number : 0; }
  function rounded(value) { return Math.round((num(value) + Number.EPSILON) * 100) / 100; }
  function growTrimmings(grow) {
    return num(grow.trimmings) || num(grow.boxes) * TRIMMINGS_PER_BOX;
  }
  function quantity(value, singular, plural) {
    return number.format(value) + " " + (num(value) === 1 ? singular : plural);
  }
  function saleQuantity(row) {
    const units = row.harvestStock === true ? num(row.allocationBags) / (row.product === "rosin" ? 6 : 60) : row.product === "rosin" ? row.quantity : row.boxes;
    if (row.harvestStock === true && !Number.isInteger(units)) return quantity(row.allocationBags, "bag", "bags") + " toward " + (row.product === "rosin" ? "rosin" : "boxes");
    return row.product === "rosin" ? quantity(units, "rosin", "rosin") : quantity(units, "box", "boxes");
  }
  function formatDate(value) {
    return trackerTime.format(value);
  }
  function nowInput() {
    return trackerTime.input();
  }
  function setCurrentDate(field, instant = Date.now()) {
    field.value = trackerTime.input(instant);
    trackerTime.bindInput(field);
  }
  function dateInputValue(value) {
    // Older unconfirmed requests may contain a wall time. Display it verbatim;
    // its immutable retry payload is never reinterpreted or rewritten here.
    return trackerTime.input(value) || (/^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(String(value)) ? String(value).slice(0,16) : "");
  }
  function correctionDate(field, value) {
    field.value = dateInputValue(value);
    field.dataset.originalTimestamp = value;
    trackerTime.bindInput(field);
  }
  function revealDateError(field) {
    const details = field.closest?.("details");
    if (details) details.open = true;
    field.focus?.();
  }
  function splitSale(boxes, price, supplyBalance = supplySummary().outstanding, memberPurchase = false) {
    if (memberPurchase && !memberBoxPreviewPrice(price)) return null;
    const grossCents = previewTotalCents(boxes, price);
    if (grossCents === null) return null;
    const growerCents = Math.round(grossCents * 70 / 100);
    const sellerCents = memberPurchase ? 0 : Math.round(grossCents * 15 / 100);
    const gangCents = grossCents - growerCents - sellerCents;
    const recoveryCents = Math.min(gangCents, Math.max(0, Math.round(supplyBalance * 100)));
    return { gross: grossCents / 100, grower: growerCents / 100, seller: sellerCents / 100, supplyDeduction: recoveryCents / 100, gang: (gangCents - recoveryCents) / 100 };
  }
  function previewTotalCents(quantity, price) {
    const units = Number(quantity);
    const amount = Number(price);
    const cents = Math.round(amount * 100);
    const total = units * cents;
    if (!Number.isSafeInteger(units) || units < 0 || !Number.isFinite(amount) || amount < 0 ||
        !Number.isSafeInteger(cents) || cents > MAX_MONEY_CENTS || Math.abs(amount * 100 - cents) > 0.000001 ||
        !Number.isSafeInteger(total) || total > MAX_MONEY_CENTS) return null;
    return total;
  }
  function toast(message) {
    const element = $("[data-toast]");
    element.textContent = message;
    element.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { element.classList.remove("show"); }, 2800);
  }
  function setSync(status, label) {
    const holder = $(".storage-status");
    holder.classList.toggle("synced", status === "synced");
    holder.classList.toggle("error", status === "error");
    $("[data-sync-label]").textContent = label;
  }
  function unconfirmedSaveError(action) {
    const error = new Error(action === "addSaleBatch" ? "The save could not be confirmed. Choose Check previous save to confirm the existing entry." : "The save could not be confirmed. Refresh and check the ledger before trying again.");
    error.unconfirmedSave = true;
    return error;
  }
  async function request(action, payload) {
    if (!config.API_URL) throw new Error("The Google Sheet backend has not been connected yet.");
    const generation = sessionGeneration;
    const body = Object.assign({ action: action, accessCode: state.accessCode, adminCode: state.adminCode }, payload || {});
    const controller = new AbortController();
    const timeout = setTimeout(function () { controller.abort(); }, 45000);
    let result;
    try {
      const response = await fetch(config.API_URL, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify(body),
        redirect: "follow",
        signal: controller.signal
      });
      if (!response.ok) throw new Error("The sheet service could not be reached.");
      result = await response.json();
    } catch (error) {
      if (action === "bootstrap" || action === "verifyAdmin" || action === "previewHarvestSaleCorrection") throw new Error("The sheet service could not be reached. Please try again.");
      throw unconfirmedSaveError(action);
    } finally {
      clearTimeout(timeout);
    }
    if (generation !== sessionGeneration) throw new Error("This tracker session has ended.");
    if (!result.ok) throw result.unconfirmedSave === true ? unconfirmedSaveError(action) : new Error(result.error || "The sheet rejected this request.");
    return result;
  }
  function applyData(data) {
    if (state.accessCode && !pendingSale) { pendingSale = readPendingSale(); restoredPendingSale = false; if (pendingSale) saleProduct = "boxes"; }
    state.members = data.members || [];
    state.strains = data.strains || [];
    state.grows = data.grows || [];
    state.supplies = data.supplies || [];
    state.sales = data.sales || [];
    state.corrections = data.corrections || [];
    state.weeks = data.weeks || [];
    state.activeWeek = data.activeWeek || null;
    state.capabilities = data.capabilities || {};
    state.saleStock = data.saleStock || [];
    state.rosinStock = data.rosinStock || [];
    state.harvestStock = Array.isArray(data.harvestStock) ? data.harvestStock : [];
    state.harvestGrowerStock = Array.isArray(data.harvestGrowerStock) ? data.harvestGrowerStock : [];
    state.rosinPresses = data.rosinPresses || [];
    state.orders = data.orders || [];
    pruneEntryDefaults();
  }
  function canUseCachedBootstrap(showNotice, forceFresh) {
    return !showNotice && !forceFresh && !state.adminCode && state.pendingView !== "manager" && location.hash !== "#manager" && !pendingSale && !rosinTracker?.pending();
  }
  function bootstrapSync(result, allowCached) {
    // Older deployments always read fresh and do not send freshness metadata.
    if (result.sync === undefined) return { generatedAt: new Date().toISOString(), cached: false, maxAgeSeconds: 0, serverGenerated: false };
    const sync = result.sync;
    if (!sync || typeof sync.cached !== "boolean" || typeof sync.generatedAt !== "string" || !/^\d{4}-\d\d-\d\dT/.test(sync.generatedAt) || !Number.isFinite(Date.parse(sync.generatedAt))) return null;
    if (sync.cached) {
      const age = Date.now() - Date.parse(sync.generatedAt);
      if (!allowCached || sync.maxAgeSeconds !== 30 || age > 45000 || age < -45000) return null;
      if (lastSyncServerGenerated && Date.parse(sync.generatedAt) < lastSyncedAt) return null;
    }
    return Object.assign({}, sync, { serverGenerated: true });
  }
  async function loadData(showNotice, forceFresh) {
    if (state.busy) return false;
    const generation = sessionGeneration;
    beginBusy("refresh", $("[data-access-dialog]").open ? $("#accessForm") : null);
    setSync("loading", "Checking latest...");
    if (hasSnapshot) syncNotice("Showing the last update from " + formatDate(lastSyncedAt) + ". Checking latest stock and payouts...");
    try {
      const allowCached = canUseCachedBootstrap(showNotice, forceFresh);
      let result = await request("bootstrap", { allowCached: allowCached });
      if (generation !== sessionGeneration) return false;
      let sync = bootstrapSync(result, allowCached && canUseCachedBootstrap(showNotice, forceFresh));
      if (!sync) {
        result = await request("bootstrap", { allowCached: false });
        sync = bootstrapSync(result, false);
        if (!sync) throw new Error("A fresh sheet update could not be confirmed. Please refresh again.");
      }
      if (generation !== sessionGeneration) return false;
      applyData(result.data);
      cacheSnapshot(result.data, sync);
      setSync("synced", sync.cached ? "Recent sheet data" : "Up to date");
      if (sync.cached) syncNotice("Updated " + formatDate(lastSyncedAt) + ".", "cached");
      else syncNotice("");
      renderAll();
      closeAccess();
      if (state.pendingView) showView(state.pendingView);
      if (showNotice) toast("Latest sheet data loaded.");
      return true;
    } catch (error) {
      if (generation !== sessionGeneration) return false;
      setSync("error", "Sheet connection failed");
      snapshotConfirmed = false;
      if (/access|code|denied/i.test(error.message)) {
        lockTracker();
        openAccess(error.message);
      } else if (hasSnapshot) {
        syncNotice("Could not refresh. Showing the last update from " + formatDate(lastSyncedAt) + ". Your draft is still here. Retry before saving.", "error");
      } else openAccess(error.message);
      throw error;
    } finally {
      if (generation === sessionGeneration) endBusy();
    }
  }
  function openAccess(message) {
    $("[data-startup]").hidden = true;
    document.body.classList.add("tracker-locked");
    const dialog = $("[data-access-dialog]");
    $("[data-access-error]").textContent = message || "";
    if (!dialog.open) dialog.showModal();
  }
  function closeAccess() {
    $("[data-startup]").hidden = true;
    const dialog = $("[data-access-dialog]");
    if (dialog.open) dialog.close();
    $("#accessForm").elements.accessCode.value = "";
    $("[data-access-error]").textContent = "";
    document.body.classList.remove("tracker-locked");
  }
  function openAdmin(message) {
    const dialog = $("[data-admin-dialog]");
    $("[data-admin-error]").textContent = message || "";
    if (!dialog.open) dialog.showModal();
  }
  function closeAdmin() {
    const dialog = $("[data-admin-dialog]");
    if (dialog.open) dialog.close();
    $("[data-admin-error]").textContent = "";
  }
  function lockAdmin(message) {
    adminVerification += 1;
    sessionStorage.removeItem("ct_admin");
    state.adminCode = "";
    $("#adminForm").elements.adminCode.value = "";
    state.pendingView = "";
    if (message) toast(message);
  }
  function lockTracker() {
    // Ignore responses from this session, including writes already sent to the server.
    sessionGeneration += 1;
    endBusy();
    clearSnapshot();
    hasSnapshot = false;
    snapshotConfirmed = false;
    lastSyncedAt = 0;
    lastResponseCached = false;
    lastSyncServerGenerated = false;
    syncNotice("");
    sessionStorage.removeItem("ct_access");
    state.accessCode = "";
    rosinTracker?.reset();
    ordersTracker?.reset();
    const pricingForm = $("#pricingForm");
    if (pricingForm) { pricingForm.reset(); delete pricingForm.dataset.draftEdited; }
    growMode = "harvest";
    state.memberName = "";
    sessionStorage.removeItem("ct_member");
    clearEntryDefaults();
    // Retain an unconfirmed request ID for a safe retry after signing back in.
    pendingSale = null;
    saleProduct = "rosin";
    restoredPendingSale = false;
    lockSaleDraft(false);
    ["growForm", "supplyForm", "saleForm"].forEach(function (id) { resetEntryForm($("#" + id)); setFormFeedback($("#" + id), ""); });
    $("#accessForm").elements.accessCode.value = "";
    lockAdmin();
    closeAdmin();
    closeCorrection();
    applyData({});
    renderAll();
    $$("button[type=submit]").forEach(function (button) { button.disabled = false; });
    showView("dashboard");
    openAccess("Tracker locked.");
  }
  function payoutSummary() {
    const people = new Map();
    let gangTotal = 0;
    state.sales.forEach(function (sale) {
      gangTotal += num(sale.gangPayout);
      if (hasUnpaidShare(sale, "grower")) {
        const row = people.get(sale.grower) || { name: sale.grower, grower: 0, seller: 0, supplies: 0 };
        row.grower += num(sale.growerPayout);
        people.set(sale.grower, row);
      }
      if (hasUnpaidShare(sale, "seller")) {
        const row = people.get(sale.seller) || { name: sale.seller, grower: 0, seller: 0, supplies: 0 };
        row.seller += num(sale.sellerPayout);
        people.set(sale.seller, row);
      }
    });
    state.supplies.forEach(function (supply) {
      if (!supply.paidAt) {
        const row = people.get(supply.buyer) || { name: supply.buyer, grower: 0, seller: 0, supplies: 0 };
        row.supplies += num(supply.total || num(supply.quantity) * num(supply.unitCost));
        people.set(supply.buyer, row);
      }
    });
    const list = Array.from(people.values()).map(function (row) {
      row.grower = rounded(row.grower);
      row.seller = rounded(row.seller);
      row.supplies = rounded(row.supplies);
      row.total = rounded(row.grower + row.seller + row.supplies);
      return row;
    }).filter(function (row) { return row.total > 0; }).sort(function (a, b) { return b.total - a.total; });
    const suppliesDue = state.supplies.reduce(function (sum, supply) {
      return sum + (supply.paidAt ? 0 : num(supply.total || num(supply.quantity) * num(supply.unitCost)));
    }, 0);
    return { people: list, gangTotal: rounded(gangTotal), suppliesDue: rounded(suppliesDue) };
  }
  function supplySummary() {
    const purchased = state.supplies.reduce(function (sum, row) { return sum + num(row.total || num(row.quantity) * num(row.unitCost)); }, 0);
    const recovered = state.sales.reduce(function (sum, row) { return sum + num(row.supplyDeduction); }, 0);
    return { purchased: rounded(purchased), recovered: rounded(recovered), outstanding: Math.max(0, rounded(purchased - recovered)) };
  }
  function memberStatementDetails() {
    const people = new Map(), cents = value => Math.round(num(value) * 100);
    const person = name => {
      if (!people.has(name)) people.set(name,{name:name,earned:0,supplies:0,paid:0,due:0,sales:[],supplyItems:[]});
      return people.get(name);
    };
    const status = (paid,due) => due > 0 ? paid > 0 ? "partial" : "unpaid" : "paid";
    const groupKey = row => JSON.stringify([row.saleGroupId || row.id,row.weekId || ""]);
    const voided = new Set(state.sales.filter(row => row.deletedAt).map(groupKey));
    const weeks = new Map(state.weeks.map(row => [row.id,row.label]));
    groupedSales(state.sales.filter(row => !row.deletedAt)).forEach(function (group) {
      const lines = group.saleLines || [group], shares = new Map(), rosin = group.product === "rosin", divisor = rosin ? 6 : 60;
      const roleShare = (name,role,amount,paidAt) => {
        if (!name || amount <= 0) return;
        if (!shares.has(name)) shares.set(name,{grower:{earned:0,paid:0,due:0},seller:{earned:0,paid:0,due:0}});
        const share = shares.get(name)[role]; share.earned += amount; share[paidAt ? "paid" : "due"] += amount;
      };
      lines.forEach(row => { roleShare(row.grower,"grower",cents(row.growerPayout),row.growerPaidAt); roleShare(row.seller,"seller",cents(row.sellerPayout),row.sellerPaidAt); });
      const unitsFor = rows => rows.reduce((sum,row) => sum + (row.harvestStock === true ? num(row.allocationBags) / divisor : rosin ? num(row.quantity) : num(row.boxes)),0);
      const allHarvest = lines.every(row => row.harvestStock === true);
      const totalBags = allHarvest ? lines.reduce((sum,row) => sum + num(row.allocationBags),0) : 0;
      const units = allHarvest ? totalBags / divisor : unitsFor(lines);
      const unitLabel = rosin ? "rosin" : units === 1 ? "box" : "boxes";
      const gross = lines.reduce((sum,row) => sum + cents(row.gross),0) / 100;
      shares.forEach(function (roles,name) {
        const ownLines = lines.filter(row => row.grower === name);
        const ownBags = allHarvest ? ownLines.reduce((sum,row) => sum + num(row.allocationBags),0) : 0;
        const contributed = allHarvest ? ownBags / divisor : unitsFor(ownLines);
        const contributionText = !ownLines.length ? "" : allHarvest && !Number.isInteger(contributed) ? "Contributed " + quantity(ownBags,"bag","bags") + " of " + number.format(totalBags) + " used" : "Grew " + number.format(contributed) + " of " + number.format(units) + " " + unitLabel;
        const earned = roles.grower.earned + roles.seller.earned, paid = roles.grower.paid + roles.seller.paid, due = roles.grower.due + roles.seller.due;
        const item = {key:groupKey(group),saleGroupId:group.saleGroupId || group.id,timestamp:group.timestamp,weekId:group.weekId || "",weekLabel:weeks.get(group.weekId) || "",product:rosin ? "rosin" : "box",quantity:units,quantityText:quantity(units,rosin ? "rosin" : "box",rosin ? "rosin" : "boxes"),gross:gross,sellerName:group.seller,kind:saleKind(group),memberPurchase:group.memberPurchase === true,strain:group.strain,reference:group.reference || "",contributionText:contributionText,contributedQuantity:contributed,contributionBags:ownBags,allocationBags:totalBags,earned:earned/100,paid:paid/100,due:due/100,status:status(paid,due),remainingOnly:voided.has(groupKey(group)) || lines.some(row => num(row.requestRowCount) > lines.length)};
        ["grower","seller"].forEach(role => { item[role] = Object.fromEntries(Object.entries(roles[role]).map(([key,value]) => [key,value/100])); });
        const growerBasis = ownLines.reduce((sum,row) => sum + cents(row.gross),0), sellerBasis = lines.filter(row => row.seller === name).reduce((sum,row) => sum + cents(row.gross),0);
        item.growerBasis = growerBasis / 100; item.sellerBasis = sellerBasis / 100;
        item.growerRate = growerBasis > 0 && roles.grower.earned === Math.round(growerBasis * 70 / 100) ? 70 : null;
        item.sellerRate = sellerBasis > 0 && roles.seller.earned > 0 && roles.seller.earned === Math.round(sellerBasis * 15 / 100) ? 15 : null;
        if (allHarvest && !group.memberPurchase && !group.mixedPurchase) item.kind = "Customer sale";
        const row = person(name); row.earned += earned; row.paid += paid; row.due += due; row.sales.push(item);
      });
    });
    state.supplies.filter(row => !row.deletedAt).forEach(function (supply) {
      const amount = cents(supply.total === undefined || supply.total === null || supply.total === "" ? num(supply.quantity) * num(supply.unitCost) : supply.total);
      if (!supply.buyer || amount <= 0) return;
      const paid = supply.paidAt ? amount : 0, due = amount - paid, row = person(supply.buyer);
      row.supplies += amount; row.paid += paid; row.due += due;
      row.supplyItems.push({id:supply.id,timestamp:supply.timestamp,item:supply.item,quantity:num(supply.quantity),unitCost:num(supply.unitCost),notes:supply.notes || "",total:amount/100,paid:paid/100,due:due/100,status:status(paid,due)});
    });
    const order = (a,b) => Number(b.due > 0) - Number(a.due > 0) || (Date.parse(b.timestamp) || 0) - (Date.parse(a.timestamp) || 0);
    return Array.from(people.values()).map(function (row) {
      ["earned","supplies","paid","due"].forEach(key => { row[key] /= 100; }); row.sales.sort(order); row.supplyItems.sort(order); return row;
    }).sort((a,b) => b.due - a.due || b.earned - a.earned || a.name.localeCompare(b.name));
  }
  function memberStatements() {
    return memberStatementDetails().map(({name,earned,supplies,paid,due}) => ({name:name,earned:earned,supplies:supplies,paid:paid,due:due}));
  }
  function groupedSales(sales) {
    const groups = new Map();
    sales.forEach(function (sale) {
      const key = JSON.stringify([sale.saleGroupId || sale.id, sale.weekId || ""]);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(sale);
    });
    return Array.from(groups.values()).map(function (lines) {
      if (lines.length === 1) return Object.assign({}, lines[0], { saleLines: lines });
      const row = Object.assign({}, lines[0], { saleLines: lines });
      row.memberPurchase = lines.every(function (line) { return line.memberPurchase === true; });
      row.mixedPurchase = !row.memberPurchase && lines.some(function (line) { return line.memberPurchase === true; });
      ["grower", "seller", "strain", "reference"].forEach(function (key) { row[key] = Array.from(new Set(lines.map(function (line) { return line[key]; }).filter(Boolean))).join(", "); });
      ["gross", "growerPayout", "sellerPayout", "gangPayout", "supplyDeduction"].forEach(function (key) { row[key] = lines.reduce(function (sum, line) { return sum + Math.round(num(line[key]) * 100); }, 0) / 100; });
      row.boxes = lines.reduce(function (sum, line) { return sum + num(line.boxes); }, 0);
      if (row.product === "rosin") row.quantity = lines.reduce((sum, line) => sum + num(line.quantity), 0);
      row.harvestStock = lines.every(line => line.harvestStock === true);
      if (row.harvestStock) {
        row.allocationBags = lines.reduce((sum, line) => sum + num(line.allocationBags), 0);
        row.boxes = row.product === "rosin" ? 0 : row.allocationBags / 60;
        row.quantity = row.allocationBags / (row.product === "rosin" ? 6 : 60);
      }
      return row;
    });
  }
  function ledgerRows(grouped) {
    return state.grows.map(function (row) { return Object.assign({ type: "grow" }, row); })
      .concat((state.rosinPresses || []).map(row => Object.assign({}, row, { type: "press" })))
      .concat(state.supplies.map(function (row) { return Object.assign({ type: "supply" }, row); }))
      .concat((grouped ? groupedSales(state.sales) : state.sales).map(function (row) { return Object.assign({ type: "sale" }, row); }))
      .sort(function (a, b) { return new Date(b.timestamp) - new Date(a.timestamp); });
  }
  function gangEarnings() {
    const shareCents = state.sales.reduce(function (sum, sale) { return sum + Math.round(num(sale.gangPayout) * 100) + Math.round(num(sale.supplyDeduction) * 100); }, 0);
    let costCents = 0;
    let paidCents = 0;
    state.supplies.forEach(function (supply) {
      const cost = Math.round(num(supply.total) * 100);
      costCents += cost;
      if (supply.paidAt) paidCents += cost;
    });
    return { share: shareCents / 100, costs: costCents / 100, net: (shareCents - costCents) / 100, paid: paidCents / 100, unpaid: (costCents - paidCents) / 100 };
  }
  function renderGangEarnings() {
    const gang = gangEarnings();
    $("#gangEarningsMetrics").innerHTML = [
      metric("Gang share earned", money.format(gang.share), "Gang shares before supply costs"),
      metric("Supply costs", money.format(gang.costs), "Reimbursements paid or still owed"),
      metric("Net gang earnings", money.format(gang.net), gang.net < 0 ? "Supply costs exceed earnings so far" : "Gang share minus all supply costs")
    ].join("");
    $("#gangReimbursementStatus").textContent = "Supplies reimbursed: " + money.format(gang.paid) + ". Still owed: " + money.format(gang.unpaid) + ". Both are already included above.";
  }
  function metric(label, value, detail) {
    return '<article class="metric"><span>' + esc(label) + '</span><strong>' + esc(value) + '</strong><small>' + esc(detail || "") + '</small></article>';
  }
  function empty(message) { return '<div class="empty">' + esc(message) + "</div>"; }
  function table(headers, rows) {
    const head = headers.map(function (value, index) {
      return "<th" + (index >= headers.length - 2 ? ' class="num"' : "") + ">" + esc(value) + "</th>";
    }).join("");
    const body = rows.map(function (cells) {
      return "<tr>" + cells.map(function (cell) {
        if (cell && typeof cell === "object") return "<td" + (cell.num ? ' class="num"' : "") + ">" + (cell.raw ? cell.value : esc(cell.value)) + "</td>";
        return "<td>" + cell + "</td>";
      }).join("") + "</tr>";
    }).join("");
    return '<div class="table-wrap"><table><thead><tr>' + head + "</tr></thead><tbody>" + body + "</tbody></table></div>";
  }
  function activityHtml(row) {
    if (row.type === "press") return '<div class="activity"><span class="activity-badge">P</span><div><strong>' + esc(row.grower) + ' · ' + esc(row.strain) + '</strong><small>' + esc(formatDate(row.timestamp)) + '</small></div><b>Pressed ' + quantity(row.quantity, "rosin", "rosin") + '</b></div>';
    const grow = row.type === "grow";
    const supply = row.type === "supply";
    const amount = grow ? growTrimmings(row) : supply ? num(row.quantity) : num(row.boxes);
    const text = grow
      ? esc(row.grower) + " logged " + quantity(amount, "trimming", "trimmings") + " of " + esc(row.strain)
      : supply
        ? esc(row.buyer) + " bought " + quantity(amount, "item", "items") + " of " + esc(row.item)
        : esc(row.seller) + (isOwnSale(row) ? " kept " : row.memberPurchase === true ? " bought " : row.mixedPurchase ? " · sale / member purchase: " : " sold ") + saleQuantity(row) + " of " + esc(row.strain);
    const badge = grow ? "+" : supply ? "-" : "$";
    const value = grow ? "+" + number.format(amount) : supply ? "-" + money.format(row.total) : money.format(row.gross);
    return '<div class="activity ' + row.type + '"><span class="activity-badge">' + badge + "</span><div><strong>" + text + "</strong><small>" + esc(formatDate(row.timestamp)) + "</small></div><b>" + value + "</b></div>";
  }
  function renderDashboard() {
    const simple = harvestStockEnabled();
    const inventory = simple ? harvestInventory() : state.rosinStock || [];
    const payouts = payoutSummary();
    const supplies = supplySummary();
    const currentSales = state.sales.filter(function (sale) { return !state.activeWeek || sale.weekId === state.activeWeek.id; });
    const currentSupplies = state.supplies.filter(function (supply) { return !state.activeWeek || supply.weekId === state.activeWeek.id; });
    const bags = inventory.reduce((sum, row) => sum + num(row.bags), 0);
    const ready = simple ? inventory.reduce((sum, row) => sum + Math.floor(row.bags / 6), 0) : inventory.reduce((sum, row) => sum + num(row.ready), 0);
    const boxes = simple ? inventory.reduce((sum, row) => sum + Math.floor(row.bags / 60), 0) : 0;
    const gross = currentSales.reduce(function (sum, sale) { return sum + num(sale.gross); }, 0);
    const owed = payouts.people.reduce(function (sum, person) { return sum + person.total; }, 0);
    const plan = stockPlan();
    const capacityText = "Could make up to " + quantity(ready, "rosin", "rosin") + " or " + quantity(boxes, "box", "boxes");
    let stockMetric = simple ? metric("Unsold harvest", quantity(bags, "bag", "bags"), capacityText)
      : metric("Rosin ready to sell", number.format(ready), quantity(bags, "raw bag", "raw bags") + " on hand");
    const stockDetail = $("[data-inventory-balance]");
    stockDetail.hidden = !plan?.demand;
    if (plan?.demand) {
      const equivalent = Math.abs(plan.balance) / 10;
      const detail = plan.boxWarning || (plan.balance < 0 ? quantity(equivalent, "box", "boxes") + " short" :
        plan.balance === 0 ? "All stock spoken for" : number.format(plan.capacity) + " possible · " + number.format(plan.demand) + " ordered");
      stockMetric = metric("Stock after orders", plan.balanceText, detail);
      stockDetail.textContent = quantity(bags, "bag", "bags") + " on hand · up to " + quantity(boxes, "whole box", "whole boxes") + ". One box equals 10 rosin.";
    }
    $("#dashboardMetrics").innerHTML = [
      stockMetric,
      metric("Supply balance", money.format(supplies.outstanding), currentSupplies.length + " purchases this week"),
      metric("Sales this week", money.format(gross), quantity(groupedSales(currentSales).length, "recorded sale", "recorded sales")),
      metric("Member payouts due", money.format(owed), payouts.people.length + " members owed"),
    ].join("");
    $("#dashboardMetrics .metric").classList.toggle("stock-deficit", !!plan?.short);
    $("#inventoryTable").innerHTML = inventory.length ? table(
      simple ? ["Strain", "Bags in the ledger"] : ["Grower", "Strain", "Raw bags", "Ready rosin"],
      inventory.map(function (row) {
        return simple ? [esc(row.strain), { value: number.format(row.bags), num: true }] : [esc(row.grower), esc(row.strain), { value: number.format(row.bags), num: true }, { value: number.format(row.ready), num: true }];
      })
    ) : '<div class="empty"><strong>No stock recorded.</strong><p>Log a grow to add trimmings.</p><button class="button secondary" type="button" data-go="intake">Log a grow</button></div>';
    $("#dashboardPayouts").innerHTML = payouts.people.length ? payouts.people.slice(0, 6).map(function (person) {
      const max = payouts.people[0].total || 1;
      return '<div class="payout-row"><span>' + esc(person.name) + "</span><strong>" + money.format(person.total) + '</strong><div class="progress"><i style="width:' + Math.max(4, person.total / max * 100) + '%"></i></div></div>';
    }).join("") : empty("Nothing owed right now. Sales and supply purchases create member payouts.");
    const recent = ledgerRows(true).slice(0, 7);
    $("#recentActivity").innerHTML = recent.length ? recent.map(activityHtml).join("") : empty("Activity will appear here after the first grow, supply purchase, or sale.");
    $("[data-wave-start]").hidden = state.grows.length + state.supplies.length + state.sales.length + (state.orders || []).length > 0;
    $("[data-roster-count]").textContent = String(state.members.length);
    $("#crewRoster").innerHTML = state.members.map(function (name) {
      const initials = String(name).split(/\s+/).map(function (part) { return part[0] || ""; }).join("").slice(0, 2);
      return '<li><span class="crew-avatar" aria-hidden="true">' + esc(initials) + '</span><span>' + esc(name) + '</span></li>';
    }).join("");
  }
  function renderSupplies() {
    const summary = supplySummary();
    $("[data-supply-balance]").textContent = money.format(summary.outstanding);
    $("#supplyTable").innerHTML = state.supplies.length ? table(
      ["When", "Bought by", "Item", "Quantity", "Per item", "Total", "Reimbursement"],
      state.supplies.slice().sort(function (a, b) { return new Date(b.timestamp) - new Date(a.timestamp); }).map(function (row) {
        return [esc(formatDate(row.timestamp)), esc(row.buyer), esc(row.item), { value: number.format(row.quantity), num: true }, { value: money.format(row.unitCost), num: true }, { value: money.format(row.total), num: true }, row.paidAt ? '<span class="paid">Paid</span>' : '<span class="due">Owed</span>'];
      })
    ) : empty("No supply purchases yet.");
    updateSupplyPreview();
  }
  function saleKind(sale) { if (isOwnSale(sale)) return "Kept own grow"; return sale.mixedPurchase ? "Sale / member purchase" : sale.memberPurchase === true ? "Member purchase" : "Sale"; }
  function hasUnpaidShare(sale, role) { return num(sale[role + "Payout"]) > 0 && !sale[role + "PaidAt"]; }
  function selectedPayouts() {
    return $$('[data-payout-select]:checked').map(function (input) {
      return { id: input.dataset.id, role: input.dataset.role };
    });
  }
  function openPayoutItems() {
    const items = [];
    const seen = new Set();
    const add = function (row, role, member, amount, label) {
      const amountCents = Math.round(num(amount) * 100);
      const key = JSON.stringify([String(row.id), role]);
      if (row.deletedAt || amountCents <= 0 || seen.has(key)) return;
      seen.add(key);
      items.push({ id: String(row.id), role: role, member: String(member), amount: amountCents / 100, amountCents: amountCents, timestamp: row.timestamp, label: label });
    };
    state.sales.forEach(function (sale) {
      const label = saleQuantity(sale) + " · " + sale.strain + " · " + saleKind(sale);
      if (hasUnpaidShare(sale, "grower")) add(sale, "grower", sale.grower, sale.growerPayout, label);
      if (hasUnpaidShare(sale, "seller")) add(sale, "seller", sale.seller, sale.sellerPayout, label);
    });
    state.supplies.forEach(function (supply) {
      if (!supply.paidAt) add(supply, "supply", supply.buyer, supply.total || num(supply.quantity) * num(supply.unitCost), supply.item + " · reimbursement");
    });
    return items.sort(function (a, b) { return new Date(b.timestamp) - new Date(a.timestamp) || a.id.localeCompare(b.id) || a.role.localeCompare(b.role); });
  }
  function memberPayoutGroups(items = openPayoutItems()) {
    const people = new Map();
    items.forEach(function (item) {
      const person = people.get(item.member) || { name: item.member, growerCents: 0, sellerCents: 0, suppliesCents: 0, totalCents: 0, items: [] };
      const key = item.role === "supply" ? "suppliesCents" : item.role + "Cents";
      person[key] += item.amountCents;
      person.totalCents += item.amountCents;
      person.items.push(item);
      people.set(item.member, person);
    });
    return Array.from(people.values()).map(function (person) {
      return { name: person.name, grower: person.growerCents / 100, seller: person.sellerCents / 100, supplies: person.suppliesCents / 100, total: person.totalCents / 100, totalCents: person.totalCents, items: person.items };
    }).sort(function (a, b) { return b.totalCents - a.totalCents || a.name.localeCompare(b.name); });
  }
  function payoutSelectionSummary(items, openItems = openPayoutItems()) {
    const available = new Map(openItems.map(function (item) { return [JSON.stringify([item.id, item.role]), item]; }));
    const seen = new Set();
    const selected = [];
    let totalCents = 0;
    items.forEach(function (item) {
      const key = JSON.stringify([String(item.id), item.role]);
      const entry = available.get(key);
      if (!entry || seen.has(key)) return;
      seen.add(key);
      totalCents += entry.amountCents;
      selected.push({ id: entry.id, role: entry.role, expectedMember: entry.member, expectedAmount: entry.amountCents / 100 });
    });
    return { items: selected, total: totalCents / 100, totalCents: totalCents, count: selected.length };
  }
  function canMarkPayouts() {
    return Boolean(state.adminCode && snapshotConfirmed && !state.busy && state.capabilities && state.capabilities.payoutGuards);
  }
  async function markPayoutItemsPaid(items, member) {
    if (!canMarkPayouts()) {
      if (!state.busy) toast(state.adminCode ? "Refresh before marking payouts paid." : "Unlock Manager to mark payouts paid.");
      return false;
    }
    // Confirm and send the same displayed entries, owners, and cent amounts.
    const selection = payoutSelectionSummary(items, displayedPayoutItems);
    if (!selection.count) return false;
    if (selection.count > MAX_PAYOUT_ITEMS) { toast("Select up to 500 entries at a time in Breakdown."); return false; }
    const destination = member ? " to " + member : " in selected payouts";
    if (!confirm("Record " + money.format(selection.total) + destination + " as paid for " + quantity(selection.count, "entry", "entries") + "? Only mark this after paying them. This updates the ledger; it does not send money.")) return false;
    return mutateWith(function () { return request("settlePayouts", { items: selection.items }); }, member ? member + "'s payouts marked paid." : "Selected payouts marked paid.");
  }
  async function markMemberPaid(name) {
    const person = displayedPayoutGroups.get(name);
    return person ? markPayoutItemsPaid(person.items, person.name) : false;
  }
  async function markSelectedPaid() { return markPayoutItemsPaid(selectedPayouts()); }
  function updatePayoutSelection() {
    const selection = payoutSelectionSummary(selectedPayouts(), displayedPayoutItems);
    const button = $('[data-action="settle-selected"]');
    const status = $("[data-payout-selection]");
    const all = $$('[data-payout-select]');
    const selectAll = $("[data-select-all-payouts]");
    if (button) {
      button.disabled = !selection.count || selection.count > MAX_PAYOUT_ITEMS || !canMarkPayouts();
      button.textContent = selection.count ? "Mark selected paid · " + money.format(selection.total) : "Mark selected paid";
    }
    if (status) status.textContent = selection.count ? quantity(selection.count, "entry", "entries") + " · " + money.format(selection.total) + " selected" + (selection.count > MAX_PAYOUT_ITEMS ? ". Select up to 500 at a time." : "") : "No entries selected";
    const checked = all.filter(function (input) { return input.checked; }).length;
    if (selectAll) {
      selectAll.checked = Boolean(all.length && checked === all.length);
      selectAll.indeterminate = Boolean(checked && checked < all.length);
    }
    $$('[data-select-member]').forEach(function (input) {
      const own = all.filter(function (entry) { return entry.dataset.payoutMember === input.dataset.selectMember; });
      const chosen = own.filter(function (entry) { return entry.checked; }).length;
      input.checked = Boolean(own.length && chosen === own.length);
      input.indeterminate = Boolean(chosen && chosen < own.length);
    });
    $$('[data-pay-member]').forEach(function (button) {
      const person = displayedPayoutGroups.get(button.dataset.payMember);
      button.disabled = !canMarkPayouts() || !person || !person.items.length || person.items.length > MAX_PAYOUT_ITEMS;
    });
  }
  function renderManagerPayoutQueue() {
    displayedPayoutItems = [];
    displayedPayoutGroups = new Map();
    const holder = $("#managerPayoutQueue");
    if (!state.adminCode) { holder.innerHTML = empty("Unlock Manager to record payments."); return; }
    displayedPayoutItems = openPayoutItems();
    const people = memberPayoutGroups(displayedPayoutItems);
    displayedPayoutGroups = new Map(people.map(function (person) { return [person.name, person]; }));
    if (!people.length) { holder.innerHTML = empty("No unpaid sales or supply reimbursements."); return; }
    const total = people.reduce(function (sum, person) { return sum + person.totalCents; }, 0) / 100;
    const support = state.capabilities && state.capabilities.payoutGuards;
    const notice = support ? "" : '<p class="payout-refresh-note">Refresh to enable marking these payouts paid. <button class="text-button" type="button" data-action="refresh">Refresh</button></p>';
    holder.innerHTML = '<div class="manager-payout-overview"><div><span>Total owed</span><strong>' + money.format(total) + '</strong></div><p>' + quantity(people.length, "member", "members") + ' owed · includes previous weeks</p></div>' + notice +
      '<div class="bulk-payout-bar manager-payout-tools"><label class="bulk-select"><input type="checkbox" data-select-all-payouts><span>Select everyone</span></label><span class="selection-status" data-payout-selection role="status" aria-live="polite">No entries selected</span><button class="button primary" type="button" data-action="settle-selected" disabled>Mark selected paid</button></div>' +
      '<div class="manager-payout-list">' + people.map(function (person) {
        const name = esc(person.name);
        const rows = person.items.map(function (item) {
          const role = item.role === "supply" ? "Supplies" : item.role === "grower" ? "Grower" : "Seller";
          return '<label class="manager-payout-entry"><input type="checkbox" data-payout-select data-id="' + esc(item.id) + '" data-role="' + item.role + '" data-payout-member="' + name + '"><span><b>' + role + ' · ' + esc(item.label) + '</b><small>' + esc(formatDate(item.timestamp)) + '</small></span><strong>' + money.format(item.amount) + '</strong></label>';
        }).join("");
        return '<article class="manager-member-payout"><div class="manager-member-heading"><label class="manager-member-select"><input type="checkbox" data-select-member="' + name + '" aria-label="Select all payouts for ' + name + '"><span>' + name + '</span></label><div class="manager-member-total"><small>Total owed</small><strong>' + money.format(person.total) + '</strong></div></div>' +
          '<dl class="manager-payout-split"><div><dt>Grower</dt><dd>' + money.format(person.grower) + '</dd></div><div><dt>Seller</dt><dd>' + money.format(person.seller) + '</dd></div><div><dt>Supplies</dt><dd>' + money.format(person.supplies) + '</dd></div></dl>' +
          '<button class="button primary manager-mark-paid" type="button" data-pay-member="' + name + '" aria-label="Mark ' + name + "'s " + money.format(person.total) + ' as paid" disabled>Mark paid · ' + money.format(person.total) + '</button>' +
          '<a class="text-button statement-link" href="?member=' + encodeURIComponent(person.name) + '#payouts" data-view-statement="' + name + '">View statement</a>' +
          (person.items.length > MAX_PAYOUT_ITEMS ? '<p class="payout-limit-note">More than 500 entries. Select up to 500 in Breakdown.</p>' : "") +
          '<details class="manager-payout-breakdown"><summary>Breakdown · ' + quantity(person.items.length, "entry", "entries") + '</summary><div class="manager-entry-list">' + rows + '</div></details></article>';
      }).join("") + '</div>';
    updatePayoutSelection();
  }
  function statementSaleMarkup(item) {
    const partial = item.status === "partial", both = item.grower.earned > 0 && item.seller.earned > 0;
    const basis = role => {
      const amount = item[role + "Basis"], rate = item[role + "Rate"];
      return amount > 0 ? (rate ? rate + "% of " : "Recorded ") + money.format(amount) + (role === "grower" ? " in stock sales" : " in sales") : "";
    };
    const roleRow = (label,role,name) => role.earned <= 0 ? "" : '<div><dt>' + label + (basis(name) ? '<small>' + basis(name) + '</small>' : '') + (partial ? '<small>' + (role.paid > 0 ? 'Paid ' + money.format(role.paid) : '') + (role.paid > 0 && role.due > 0 ? ' · ' : '') + (role.due > 0 ? 'Still owed ' + money.format(role.due) : '') + '</small>' : '') + '</dt><dd>' + money.format(role.earned) + '</dd></div>';
    const roleName = item.grower.earned > 0 ? "grower" : "seller";
    const roles = both || partial ? '<dl class="statement-role-amounts">' + roleRow('Grower earnings',item.grower,"grower") + roleRow('Seller commission',item.seller,"seller") + '</dl>' : basis(roleName) ? '<p class="statement-note">' + (roleName === "grower" ? 'Grower share: ' : 'Seller commission: ') + basis(roleName) + '</p>' : '';
    const label = both ? "Earned" : roleName === "grower" ? "Grower earnings" : "Seller commission";
    const total = partial ? '<span>Earned <strong>' + money.format(item.earned) + '</strong> · Paid ' + money.format(item.paid) + '</span><span class="due">Still owed ' + money.format(item.due) + '</span>' : '<span class="' + (item.due > 0 ? 'due' : 'paid') + '">' + label + ' · ' + (item.due > 0 ? 'still owed ' : 'paid ') + '<strong>' + money.format(item.earned) + '</strong></span>';
    return '<article class="statement-entry" data-statement-sale="' + esc(item.key) + '"><div class="statement-entry-heading"><h4>' + esc(item.quantityText) + '</h4><strong>' + money.format(item.gross) + ' sale</strong></div><p class="statement-context">' + esc(formatDate(item.timestamp)) + (item.weekLabel ? ' · ' + esc(item.weekLabel) : '') + '<br>' + esc(item.kind) + ' · ' + (item.memberPurchase ? 'Buyer: ' : 'Seller: ') + esc(item.sellerName) + (item.strain ? ' · ' + esc(item.strain) : '') + '</p>' + (item.remainingOnly ? '<p class="statement-note">Remaining active entries after a void.</p>' : '') + (item.contributionText ? '<p class="statement-contribution">' + esc(item.contributionText) + '</p>' : '') + roles + (item.memberPurchase ? '<p class="statement-note">Member purchase · no seller commission.</p>' : '') + '<div class="statement-entry-total">' + total + '</div>' + (item.reference ? '<p class="statement-note">Reference: ' + esc(item.reference) + '</p>' : '') + '</article>';
  }
  function statementSupplyMarkup(item) {
    return '<article class="statement-entry statement-supply" data-statement-supply="' + esc(item.id) + '"><div class="statement-entry-heading"><h4>' + esc(item.item) + '</h4><strong>' + money.format(item.total) + '</strong></div><p class="statement-context">' + esc(formatDate(item.timestamp)) + ' · ' + number.format(item.quantity) + ' × ' + money.format(item.unitCost) + '</p><div class="statement-entry-total"><span>Supply reimbursement</span><span class="' + (item.due > 0 ? 'due' : 'paid') + '">' + (item.due > 0 ? 'Still owed ' + money.format(item.due) : 'Paid ' + money.format(item.paid)) + '</span></div>' + (item.notes ? '<p class="statement-note">' + esc(item.notes) + '</p>' : '') + '</article>';
  }
  function renderMemberStatements(statements,openMember) {
    const holder = $("#memberPayouts");
    let linked = openMember || "";
    if (!statementDeepLinkUsed && snapshotConfirmed && state.accessCode) {
      try { const name = new URLSearchParams(location.search || "").get("member"); if (name && statements.some(row => row.name === name)) { linked = linked || name; statementDeepLinkUsed = true; } } catch (_) {}
    }
    const key = JSON.stringify(statements);
    if (key === statementRenderKey) {
      if (linked) $$('[data-member-statement]',holder).forEach(node => { if (node.dataset.memberStatement === linked) node.open = true; });
      return;
    }
    const open = new Set($$('[data-member-statement]',holder).filter(node => node.open).map(node => node.dataset.memberStatement));
    if (linked) open.add(linked);
    const section = (row,unpaid) => {
      const sales = row.sales.filter(item => (item.due > 0) === unpaid), supplies = row.supplyItems.filter(item => (item.due > 0) === unpaid);
      if (!sales.length && !supplies.length) return "";
      return '<section class="statement-section"><h3>' + (unpaid ? 'Still owed' : 'Paid history') + '</h3>' + (sales.length ? '<p class="statement-category">Sales</p>' + sales.map(statementSaleMarkup).join('') : '') + (supplies.length ? '<p class="statement-category">Supplies</p>' + supplies.map(statementSupplyMarkup).join('') : '') + '</section>';
    };
    holder.innerHTML = statements.length ? '<div class="member-payout-cards member-statements">' + statements.map(function (row) {
      return '<details class="member-payout-card member-statement" data-member-statement="' + esc(row.name) + '"' + (open.has(row.name) ? ' open' : '') + '><summary><span class="statement-member-name"><strong>' + esc(row.name) + '</strong><small>Sales and supplies</small></span><span class="statement-balance"><small>' + (row.due > 0 ? 'Still owed' : 'Paid in full') + '</small><strong>' + money.format(row.due) + '</strong></span></summary><div class="member-statement-body"><dl class="statement-summary"><div><dt>Sales earned</dt><dd>' + money.format(row.earned) + '</dd></div><div><dt>Supply reimbursements</dt><dd>' + money.format(row.supplies) + '</dd></div><div><dt>Already paid</dt><dd>' + money.format(row.paid) + '</dd></div></dl>' + section(row,true) + section(row,false) + '</div></details>';
    }).join('') + '</div>' : empty("No recorded payouts yet.");
    statementRenderKey = key;
  }
  function openMemberStatement(name) {
    const statements = memberStatementDetails();
    if (!statements.some(row => row.name === name)) return false;
    showView("payouts");
    history.replaceState(null,"","?member=" + encodeURIComponent(name) + "#payouts");
    statementDeepLinkUsed = true;
    renderMemberStatements(statements,name);
    const details = $$('[data-member-statement]',$("#memberPayouts")).find(node => node.dataset.memberStatement === name);
    if (details) { $("summary",details)?.focus({preventScroll:true}); details.scrollIntoView({block:"start",behavior:"instant"}); }
    return true;
  }
  function renderPayouts() {
    const summary = payoutSummary();
    const statements = memberStatementDetails();
    const growerOwed = summary.people.reduce(function (sum, row) { return sum + row.grower; }, 0);
    const sellerOwed = summary.people.reduce(function (sum, row) { return sum + row.seller; }, 0);
    $("#payoutMetrics").innerHTML = [
      metric("Growers owed", money.format(growerOwed), "70% shares not marked paid"),
      metric("Sellers owed", money.format(sellerOwed), "Unpaid commission from normal sales"),
      metric("Supply reimbursements", money.format(summary.suppliesDue), "fronted costs not marked paid"),
      metric("Total owed to members", money.format(growerOwed + sellerOwed + summary.suppliesDue), summary.people.length + " members"),
      metric("Net gang earnings", money.format(gangEarnings().net), "Gang share minus all supply costs this wave")
    ].join("");
    renderMemberStatements(statements);
    renderManagerPayoutQueue();
  }
  function renderLedger() {
    const query = $("#ledgerSearch").value.trim().toLowerCase();
    const type = $("#ledgerType").value;
    const week = $("#ledgerWeek").value;
    const rows = ledgerRows(true).filter(function (row) {
      const text = [row.grower, row.seller, row.buyer, row.strain, row.item, row.product, row.type === "press" ? "press rosin" : "", row.reference, row.notes].join(" ").toLowerCase();
      return (type === "all" || row.type === type) && (week === "all" || row.weekId === week) && (!query || text.includes(query));
    });
    $("#ledgerTable").innerHTML = rows.length ? table(
      ["When", "Type", "Member / source", "Item / strain", "Quantity", "Value"],
      rows.map(function (row) {
        if (row.type === "press") return [esc(formatDate(row.timestamp)), "Press", esc(row.grower), esc(row.strain), { value: quantity(row.quantity, "rosin", "rosin"), num: true }, "—"];
        const grow = row.type === "grow";
        const supply = row.type === "supply";
        const trimmings = growTrimmings(row);
        return [
          esc(formatDate(row.timestamp)),
          grow ? '<span class="paid">Grow</span>' : supply ? '<span class="supply-label">Supply</span>' : esc(saleKind(row)),
          grow ? esc(row.grower) : supply ? esc(row.buyer) : "<strong>" + esc(row.seller) + "</strong><small>Stock: " + esc(row.grower) + "</small>",
          esc(supply ? row.item : row.strain),
          { value: grow ? quantity(trimmings, "trimming", "trimmings") : supply ? quantity(row.quantity, "item", "items") : saleQuantity(row), num: true },
          { value: supply ? "-" + money.format(row.total) : grow ? money.format(trimmings / TRIMMINGS_PER_BOX * num(row.unitPrice)) : money.format(row.gross), num: true }
        ];
      })
    ) : empty("No ledger records match that filter.");
  }
  function renderSettings() {
    const pricing = $("#pricingForm");
    if (pricing && !pricing.dataset.draftEdited) pricing.elements.customerRosinPrice.value = num(state.capabilities?.customerRosinPrice) || 650;
    updatePricingPreview();
    $("#memberList").innerHTML = state.members.map(function (name) {
      return '<span class="chip">' + esc(name) + '<button type="button" aria-label="Remove ' + esc(name) + '" data-remove-member="' + esc(name) + '">x</button></span>';
    }).join("");
    $("#strainList").innerHTML = state.strains.map(function (strain) {
      return '<div class="strain-item"><span>' + esc(strain.name) + "</span><strong>" + money.format(strain.price) + '</strong><button type="button" aria-label="Remove ' + esc(strain.name) + '" data-remove-strain="' + esc(strain.name) + '">x</button></div>';
    }).join("");
  }
  function correctionRow(type, row) {
    const isGrow = type === "grow";
    const label = isGrow
      ? esc(row.grower) + " - " + esc(row.strain)
      : esc(row.seller) + (isOwnSale(row) ? " kept " : row.memberPurchase === true ? " bought " : " sold ") + saleQuantity(row);
    const detail = isGrow
      ? quantity(growTrimmings(row), "trimming", "trimmings") + " - " + formatDate(row.timestamp)
      : esc(row.strain) + " - " + money.format(row.gross) + " - " + formatDate(row.timestamp);
    const deleteLabel = isGrow ? "Delete grow" : row.harvestStock === true ? "Void whole sale" : "Delete sale + payout";
    const payoutButtons = isGrow ? "" :
      (row.growerPaidAt ? '<button class="mini-button" type="button" data-reopen-payout="' + esc(row.id) + '" data-role="grower">Undo grower paid</button>' : "") +
      (num(row.sellerPayout) > 0 && row.sellerPaidAt ? '<button class="mini-button" type="button" data-reopen-payout="' + esc(row.id) + '" data-role="seller">Undo seller paid</button>' : "");
    const edit = row.product === "rosin" || row.harvestStock === true ? "" : '<button class="mini-button" type="button" data-edit-' + type + '="' + esc(row.id) + '">Edit</button>';
    return '<div class="correction-row"><div><strong>' + label + "</strong><small>" + detail + '</small></div><div class="correction-actions">' + edit + payoutButtons + '<button class="mini-button danger-mini" type="button" data-delete-' + type + '="' + esc(row.id) + '">' + deleteLabel + "</button></div></div>";
  }
  function supplyCorrectionRow(row) {
    const amount = num(row.total || num(row.quantity) * num(row.unitCost));
    const action = row.paidAt ? '<button class="mini-button" type="button" data-reopen-payout="' + esc(row.id) + '" data-role="supply">Undo reimbursement paid</button>' : '<span class="due">Owed</span>';
    return '<div class="correction-row"><div><strong>' + esc(row.item) + "</strong><small>" + esc(row.buyer) + " - " + money.format(amount) + " - " + formatDate(row.timestamp) + '</small></div><div class="correction-actions"><button class="mini-button" type="button" data-edit-supply="' + esc(row.id) + '">Edit</button>' + action + '<button class="mini-button danger-mini" type="button" data-delete-supply="' + esc(row.id) + '">Delete supply + reimbursement</button></div></div>';
  }
  function harvestCheckoutRows(id) {
    const first = state.sales.find(row => String(row.id) === String(id) && row.harvestStock === true && !row.deletedAt);
    if (!first) return [];
    return state.sales.filter(row => row.harvestStock === true && !row.deletedAt && (row.saleGroupId || row.id) === (first.saleGroupId || first.id) && (row.weekId || "") === (first.weekId || ""));
  }
  function managerSaleRecords(query) {
    const search = String(query || "").trim().toLowerCase();
    const active = state.sales.filter(row => !row.deletedAt);
    return groupedSales(active.filter(row => row.harvestStock === true)).concat(active.filter(row => row.harvestStock !== true)).filter(function (row) {
      return !search || [row.seller, row.grower, row.strain, row.reference, row.id, row.saleGroupId, saleKind(row), saleQuantity(row)].join(" ").toLowerCase().includes(search);
    }).sort((a,b) => new Date(b.timestamp) - new Date(a.timestamp));
  }
  function checkoutCorrectionRow(row) {
    const allocations = (row.saleLines || [row]).map(function (line) {
      const paid = (line.growerPaidAt ? '<button class="mini-button" type="button" data-reopen-payout="' + esc(line.id) + '" data-role="grower">Undo grower paid</button>' : "") +
        (num(line.sellerPayout) > 0 && line.sellerPaidAt ? '<button class="mini-button" type="button" data-reopen-payout="' + esc(line.id) + '" data-role="seller">Undo seller paid</button>' : "");
      return '<div class="correction-row"><div><strong>' + esc(line.grower) + ' · ' + esc(line.strain) + '</strong><small>' + quantity(line.allocationBags,"bag","bags") + ' · grower ' + money.format(line.growerPayout) + (line.growerPaidAt ? ' paid' : ' owed') + '</small></div><div class="correction-actions">' + paid + '</div></div>';
    }).join("");
    return '<article><div class="correction-row"><div><strong>' + esc(row.seller) + (row.memberPurchase ? ' bought ' : ' sold ') + saleQuantity(row) + '</strong><small>' + esc(row.strain) + ' · ' + money.format(row.gross) + ' · ' + esc(formatDate(row.timestamp)) + '</small></div><div class="correction-actions"><button class="mini-button" type="button" data-edit-sale-group="' + esc(row.id) + '" aria-label="Edit ' + esc(row.seller) + ' sale of ' + esc(saleQuantity(row)) + '">Edit sale</button><button class="mini-button danger-mini" type="button" data-delete-sale="' + esc(row.id) + '">Void whole sale</button></div></div><details class="form-details"><summary>Grower allocations and paid status</summary><div class="correction-list">' + allocations + '</div></details></article>';
  }
  function renderManagerSales() {
    if (!state.adminCode) { $("#managerSaleRecords").replaceChildren(); $("[data-manager-sale-count]").textContent = ""; return; }
    if ($('[data-view-panel="manager"]').hidden) return;
    const rows = managerSaleRecords($("#managerSaleSearch").value);
    $("[data-manager-sale-count]").textContent = quantity(rows.length,"sale","sales") + " found across this wave.";
    const pending = pendingCheckoutCorrection ? '<p class="correction-warning">A previous correction needs confirmation. <button type="button" class="mini-button" data-check-sale-correction>Check previous correction</button></p>' : "";
    $("#managerSaleRecords").innerHTML = pending + (rows.length ? '<div class="correction-list">' + rows.map(row => row.harvestStock ? checkoutCorrectionRow(row) : correctionRow("sale",row)).join("") + '</div>' : empty("No sales match that search."));
  }
  function renderCorrections() {
    const presses = (state.rosinPresses || []).slice().reverse();
    const pressList = $("#managerRosinPressRecords");
    if (pressList) pressList.innerHTML = presses.length ? presses.map(row =>
      '<div class="correction-row"><div><strong>' + esc(row.grower) + ' · ' + esc(row.strain) + '</strong><small>' + quantity(row.quantity, "rosin", "rosin") + ' · ' + esc(formatDate(row.timestamp)) + '</small></div>' + (harvestStockEnabled() ? '' : '<button type="button" class="mini-button" data-void-press="' + esc(row.id) + '">Undo press</button>') + '</div>'
    ).join("") : empty("No rosin pressed yet.");
    const grows = state.grows.slice().sort(function (a, b) { return new Date(b.timestamp) - new Date(a.timestamp); }).slice(0, 8);
    const supplies = state.supplies.slice().sort(function (a, b) { return new Date(b.timestamp) - new Date(a.timestamp); }).slice(0, 8);
    $("#managerGrowRecords").innerHTML = grows.length ? '<div class="correction-list">' + grows.map(function (row) { return correctionRow("grow", row); }).join("") + "</div>" : empty("No grows to correct.");
    renderManagerSales();
    $("#managerSupplyRecords").innerHTML = supplies.length ? '<div class="correction-list">' + supplies.map(supplyCorrectionRow).join("") + "</div>" : empty("No supply reimbursements yet.");
    const history = state.corrections.slice().sort(function (a, b) { return new Date(b.timestamp) - new Date(a.timestamp); }).slice(0, 10);
    $("#managerCorrectionHistory").innerHTML = history.length ? '<div class="history-list">' + history.map(function (row) {
      const actionName = String(row.action || "edit").toLowerCase();
      const action = actionName === "delete" ? "deleted" : actionName === "reopen" ? "reopened" : "corrected";
      return '<div class="history-item"><strong>' + esc(String(row.recordType || "record").toUpperCase()) + " " + action + "</strong><small>" + esc(row.reason) + " - " + esc(formatDate(row.timestamp)) + "</small></div>";
    }).join("") + "</div>" : empty("No corrections have been made yet.");
  }
  function setCorrectionGroup(group, active) {
    group.hidden = !active;
    $$("input, select, textarea", group).forEach(function (control) { control.disabled = !active; });
  }
  function setRecordSelectValue(select, value) {
    const exists = Array.from(select.options).some(function (option) { return option.value === String(value); });
    if (!exists && value) select.add(new Option(String(value) + " - archived", String(value)));
    select.value = value;
  }
  function correctionFeedback(message, kind) {
    const notice = $("[data-correction-feedback]");
    notice.textContent = message || ""; notice.hidden = !message; notice.dataset.kind = kind || "error";
  }
  function readPendingCheckoutCorrection() {
    try {
      const saved = JSON.parse(sessionStorage.getItem("ct_pending_checkout_correction") || "null");
      const payload = saved?.payload;
      if (!saved || saved.api !== config.API_URL || saved.wave !== (config.WAVE_LABEL || "") ||
          !payload || typeof payload.id !== "string" || typeof payload.expectedToken !== "string" || !payload.expectedToken ||
          typeof payload.reason !== "string" || !payload.reason.trim() || typeof payload.record?.memberPurchase !== "boolean" ||
          typeof payload.record.seller !== "string" || !payload.record.seller || (payload.record.unitPrice === undefined ? !payload.record.memberPurchase : !Number.isFinite(payload.record.unitPrice) || payload.record.unitPrice <= 0) ||
          !saved.context || !Number.isSafeInteger(saved.context.allocationBags) || saved.context.allocationBags <= 0) return null;
      return saved;
    } catch (_) { return null; }
  }
  function storeCheckoutCorrection(payload, group) {
    const context = {};
    ["product","quantity","boxes","allocationBags","strain","gross","growerPayout","sellerPayout","supplyDeduction","gangPayout","unitPrice","seller","memberPurchase","timestamp"].forEach(key => { context[key] = group[key]; });
    context.allocationBags = checkoutCorrection.rows.reduce((sum,row) => sum + num(row.allocationBags),0);
    const saved = { api: config.API_URL, wave: config.WAVE_LABEL || "", payload: payload, context: context };
    const json = JSON.stringify(saved);
    sessionStorage.setItem("ct_pending_checkout_correction",json);
    if (sessionStorage.getItem("ct_pending_checkout_correction") !== json) throw new Error("This tab cannot keep a safe correction retry. Enable browser storage before saving.");
    pendingCheckoutCorrection = saved; return saved;
  }
  function clearCheckoutCorrection(saved) {
    if (pendingCheckoutCorrection !== saved) return true;
    try { sessionStorage.removeItem("ct_pending_checkout_correction"); }
    catch (_) { return false; }
    pendingCheckoutCorrection = null; return true;
  }
  function lockCheckoutFields(locked) {
    const form = $("#correctionForm");
    [form.checkoutKind,form.checkoutPerson,form.checkoutPrice,form.reason].forEach(field => { field.disabled = locked; });
    const button = $('button[type="submit"]',form);
    if (button) {
      button.textContent = locked ? "Check previous correction" : "Save correction";
      button.disabled = state.busy || (locked ? !state.accessCode || !state.adminCode : !snapshotConfirmed);
    }
  }
  function openCheckoutCorrection(id) {
    if (state.busy) return false;
    if (!state.adminCode) { state.pendingView = "manager"; openAdmin(); return false; }
    if (!pendingCheckoutCorrection && !state.capabilities?.harvestSaleCorrection) { toast("Refresh the tracker to enable whole-sale editing."); return false; }
    if (pendingCheckoutCorrection && String(id) !== pendingCheckoutCorrection.payload.id) { toast("Check the previous correction before editing another sale."); return false; }
    const saved = pendingCheckoutCorrection;
    const rows = saved ? [Object.assign({},saved.context,{id:saved.payload.id,harvestStock:true})] : harvestCheckoutRows(id);
    if (!rows.length) { toast("That sale could not be found. Refresh the tracker."); return false; }
    const group = groupedSales(rows)[0], form = $("#correctionForm");
    checkoutCorrection = { id: rows[0].id, group: group, rows: rows.map(row => Object.assign({}, row)) };
    form.reset(); correctionFeedback("");
    lockCheckoutFields(false);
    form.recordType.value = "checkout"; form.recordId.value = rows[0].id;
    ["grow","sale","supply"].forEach(name => setCorrectionGroup($("[data-correction-" + name + "]"), false));
    setCorrectionGroup($("[data-correction-checkout]"), true);
    $("[data-correction-title]").textContent = "Edit whole sale";
    form.checkoutKind.value = group.memberPurchase ? "member" : "customer";
    setRecordSelectValue(form.checkoutPerson, rows[0].seller);
    const prices = Array.from(new Set(rows.map(row => Number(row.unitPrice))));
    form.checkoutPrice.value = prices.length === 1 ? String(prices[0]) : "";
    form.checkoutPrice.dataset.customerPrice = group.memberPurchase ? "" : form.checkoutPrice.value;
    form.checkoutPrice.dataset.previousKind = form.checkoutKind.value;
    $("[data-checkout-summary]").textContent = saleQuantity(group) + " · " + group.strain + " · " + formatDate(group.timestamp) + ". Recorded total " + money.format(group.gross) + ".";
    updateCheckoutPreview();
    if (saved) {
      form.checkoutKind.value = saved.payload.record.memberPurchase ? "member" : "customer";
      setRecordSelectValue(form.checkoutPerson,saved.payload.record.seller);
      form.checkoutPrice.dataset.previousKind = form.checkoutKind.value;
      form.checkoutPrice.value = saved.payload.record.unitPrice === undefined ? "" : String(saved.payload.record.unitPrice);
      form.reason.value = saved.payload.reason;
      updateCheckoutPreview(); lockCheckoutFields(true);
      correctionFeedback("This correction was already confirmed. Check its previous save using the same details.","pending");
    }
    const dialog = $("[data-correction-dialog]"); if (!dialog.open) dialog.showModal();
    form.checkoutKind.focus(); return true;
  }
  function updateCheckoutPreview() {
    if (!checkoutCorrection) return;
    const form = $("#correctionForm"), group = checkoutCorrection.group, price = form.checkoutPrice;
    const member = form.checkoutKind.value === "member", rosin = group.product === "rosin";
    const pendingRecord = pendingCheckoutCorrection?.payload.record;
    const preserveMember = member && (pendingRecord ? pendingRecord.unitPrice === undefined : group.memberPurchase === true);
    if (member) {
      if (price.dataset.previousKind !== "member") price.dataset.customerPrice = price.value;
      const originalPrices = Array.from(new Set(checkoutCorrection.rows.map(row => num(row.unitPrice))));
      price.value = pendingRecord ? pendingRecord.unitPrice === undefined ? "" : String(pendingRecord.unitPrice) : preserveMember ? originalPrices.length === 1 && originalPrices[0] > 0 ? String(originalPrices[0]) : "" : String(rosin ? 400 : MEMBER_BOX_PRICE);
    } else if (price.dataset.previousKind === "member") price.value = price.dataset.customerPrice || "";
    price.dataset.previousKind = form.checkoutKind.value; price.readOnly = member;
    price.required = !preserveMember; price.placeholder = preserveMember ? "Recorded member rates" : "Actual price";
    $("[data-checkout-person-label]").textContent = member ? "Buyer" : "Seller";
    $("[data-checkout-price-label]").textContent = "Price per " + (rosin ? "rosin" : "box");
    $("[data-checkout-price-help]").textContent = preserveMember ? "Recorded member prices are preserved. No seller commission." : member ? "Current member price is fixed. No seller commission." : "Enter the actual customer price. It applies to the whole checkout.";
    const units = checkoutCorrection.rows.reduce((sum,row) => sum + num(row.allocationBags),0) / (rosin ? 6 : 60);
    const cents = preserveMember ? Math.round(num(group.gross) * 100) : price.value.trim() ? previewTotalCents(units,price.value) : null;
    const valid = cents !== null && cents > 0;
    const grower = valid ? preserveMember && group.growerPayout !== undefined ? Math.round(num(group.growerPayout)*100) : Math.round(cents * 70 / 100) : 0, seller = valid && !member ? Math.round(cents * 15 / 100) : 0;
    $("[data-checkout-total]").textContent = valid ? money.format(cents / 100) : "Enter a valid price";
    $("[data-checkout-growers]").textContent = valid ? money.format(grower / 100) : "—";
    $("[data-checkout-commission-label]").textContent = member ? "Seller commission · none" : "Seller · 15%";
    $("[data-checkout-commission]").textContent = valid ? money.format(seller / 100) : "—";
    $("[data-checkout-gang]").textContent = valid ? money.format((cents - grower - seller) / 100) : "—";
    const paid = checkoutCorrection.rows.reduce((sum,row) => sum + (row.growerPaidAt ? Math.round(num(row.growerPayout)*100) : 0) + (row.sellerPaidAt ? Math.round(num(row.sellerPayout)*100) : 0),0) / 100;
    $("[data-checkout-paid-warning]").textContent = (paid ? money.format(paid) + " is already marked paid. " : "") + "An already-paid amount or recipient cannot change. Unchanged paid shares stay paid. The recorded stock quantity and grower sources stay the same.";
  }
  async function submitCheckoutCorrection(form) {
    if (state.busy || !checkoutCorrection) return;
    if (!state.adminCode) { openAdmin(); return; }
    if (pendingCheckoutCorrection) { await saveCheckoutCorrection(pendingCheckoutCorrection); return; }
    if (!snapshotConfirmed || !state.capabilities?.harvestSaleCorrection) { correctionFeedback("Refresh before saving this correction. Your draft is still here."); return; }
    const current = checkoutCorrection, generation = sessionGeneration;
    const kind = form.checkoutKind.value, seller = form.checkoutPerson.value, reason = form.reason.value.trim();
    if (!["customer","member"].includes(kind)) { correctionFeedback("Choose Customer sale or Member purchase."); return; }
    if (!seller || !state.members.includes(seller) && seller !== current.rows[0].seller) { correctionFeedback("Choose a current member."); return; }
    if (!reason) { correctionFeedback("Add a short correction reason."); return; }
    updateCheckoutPreview();
    const preserveMember = kind === "member" && current.group.memberPurchase === true;
    const priceText = form.checkoutPrice.value, unitPrice = Number(priceText), divisor = current.group.product === "rosin" ? 6 : 60;
    const units = current.rows.reduce((sum,row) => sum + num(row.allocationBags),0) / divisor;
    const cents = preserveMember ? Math.round(num(current.group.gross) * 100) : priceText.trim() ? previewTotalCents(units,unitPrice) : null;
    if (cents === null || cents <= 0) { correctionFeedback("Enter a positive price with no more than two decimal places."); return; }
    const payload = { id: current.id, record: Object.assign({ memberPurchase: kind === "member", seller: seller },preserveMember ? {} : {unitPrice:unitPrice}), reason: reason };
    let preview, approved = false;
    beginBusy("save",form); correctionFeedback("Checking the saved sale and paid amounts...","pending");
    try {
      const result = await request("previewHarvestSaleCorrection",payload);
      if (generation !== sessionGeneration || checkoutCorrection !== current || !state.adminCode || !$("[data-correction-dialog]").open) return;
      if (form.checkoutKind.value !== kind || form.checkoutPerson.value !== seller || form.reason.value.trim() !== reason || form.checkoutPrice.value !== priceText) throw new Error("The correction changed while it was being checked. Review it and save again.");
      preview = result.data;
      if (!preview?.expectedToken || !preview.before || !preview.after) throw new Error("The correction preview could not be confirmed. Refresh and try again.");
      const before = preview.before, after = preview.after;
      $("[data-checkout-total]").textContent = money.format(after.gross);
      $("[data-checkout-growers]").textContent = money.format(after.growerPayout);
      $("[data-checkout-commission]").textContent = money.format(after.sellerPayout);
      $("[data-checkout-gang]").textContent = money.format(num(after.gangPayout) + num(after.supplyDeduction));
      approved = confirm("Save this whole " + saleQuantity(current.group) + " correction?\n\nType: " + (current.group.memberPurchase ? "Member purchase" : "Customer sale") + " → " + (kind === "member" ? "Member purchase" : "Customer sale") + "\n" + (current.group.memberPurchase ? "Buyer: " : "Seller: ") + current.group.seller + " → " + (kind === "member" ? "Buyer: " : "Seller: ") + seller + "\nTotal: " + money.format(before.gross) + " → " + money.format(after.gross) + "\nGrowers: " + money.format(before.growerPayout) + " → " + money.format(after.growerPayout) + "\nSeller commission: " + money.format(before.sellerPayout) + " → " + money.format(after.sellerPayout) + "\nGang after supplies: " + money.format(before.gangPayout) + " → " + money.format(after.gangPayout) + "\nSupply recovery: " + money.format(before.supplyDeduction) + " → " + money.format(after.supplyDeduction) + "\n\nAlready-paid shares stay paid. Stock is unchanged.\nReason: " + reason);
      correctionFeedback(approved ? "" : "Nothing changed.","success");
    } catch (error) {
      if (generation === sessionGeneration) correctionFeedback(error.message);
    } finally { if (generation === sessionGeneration) endBusy(); }
    if (!approved || generation !== sessionGeneration || checkoutCorrection !== current || !state.adminCode) return;
    let saved;
    try { saved = storeCheckoutCorrection(Object.assign({},payload,{expectedToken:preview.expectedToken}),current.group); }
    catch (_) { correctionFeedback("This tab cannot keep a safe correction retry. Enable browser storage before saving."); return; }
    await saveCheckoutCorrection(saved);
  }
  async function saveCheckoutCorrection(saved) {
    if (state.busy || !state.adminCode || saved !== pendingCheckoutCorrection) return;
    const generation = sessionGeneration, current = checkoutCorrection, form = $("#correctionForm");
    lockCheckoutFields(true);
    const ok = await mutateWith(async function () {
      try { return await request("updateHarvestSaleGroup",saved.payload); }
      catch (error) {
        if (generation === sessionGeneration && error.unconfirmedSave) snapshotConfirmed = false;
        if (generation === sessionGeneration && !error.unconfirmedSave && !/access code denied|manager password denied|manager access is not configured|session has ended/i.test(error.message)) clearCheckoutCorrection(saved);
        throw error;
      }
    },"Whole sale corrected. Stock and unchanged paid shares were preserved.",form,saved);
    if (generation !== sessionGeneration) return;
    if (ok) {
      if (clearCheckoutCorrection(saved)) { if (checkoutCorrection === current) closeCorrection(); renderManagerSales(); }
      else { lockCheckoutFields(true); correctionFeedback("Correction saved. Reload this tab before another edit because its retry record could not be cleared."); }
    } else if (pendingCheckoutCorrection === saved) {
      lockCheckoutFields(true); correctionFeedback("The correction could not be confirmed. Use Check previous correction to finish the same save safely.");
    } else { lockCheckoutFields(false); updateCheckoutPreview(); }
  }
  function openCorrection(type, id) {
    if (!state.adminCode) { state.pendingView = "manager"; openAdmin(); return; }
    const isGrow = type === "grow";
    const isSupply = type === "supply";
    const record = (isGrow ? state.grows : isSupply ? state.supplies : state.sales).find(function (row) { return String(row.id) === String(id); });
    if (!record) { toast("That record could not be found."); return; }
    if (type === "sale" && record.harvestStock === true) { openCheckoutCorrection(id); return; }
    if (type === "sale" && record.product === "rosin") { toast("Delete the mistaken rosin sale, then log the corrected quantity."); return; }
    const dialog = $("[data-correction-dialog]");
    const form = $("#correctionForm");
    checkoutCorrection = null;
    form.reset();
    lockCheckoutFields(false);
    correctionFeedback("");
    form.dataset.ownGrow = record.ownGrow === true ? "true" : "false";
    form.recordType.value = type;
    form.recordId.value = id;
    setCorrectionGroup($("[data-correction-grow]"), isGrow);
    setCorrectionGroup($("[data-correction-supply]"), isSupply);
    setCorrectionGroup($("[data-correction-sale]"), !isGrow && !isSupply);
    setCorrectionGroup($("[data-correction-checkout]"), false);
    $("[data-correction-title]").textContent = isGrow ? "Correct grow entry" : isSupply ? "Correct supply purchase" : "Correct sale";
    if (isGrow) {
      correctionDate(form.growDate, record.timestamp);
      setRecordSelectValue(form.growGrower, record.grower);
      setRecordSelectValue(form.growStrain, record.strain);
      form.growTrimmings.value = growTrimmings(record);
      form.growPrice.value = num(record.unitPrice);
      form.growNotes.value = record.notes || "";
    } else if (isSupply) {
      correctionDate(form.supplyDate, record.timestamp);
      setRecordSelectValue(form.supplyBuyer, record.buyer);
      form.supplyItem.value = record.item || "";
      form.supplyQuantity.value = num(record.quantity);
      form.supplyUnitCost.value = num(record.unitCost);
      delete form.supplyUnitCost.dataset.paperLocked;
      delete form.supplyUnitCost.dataset.nonPaperCost;
      if (fixedPaperCost(record.item, record) !== null) {
        form.supplyUnitCost.dataset.paperLocked = "true";
        form.supplyUnitCost.dataset.nonPaperCost = "";
      }
      syncSupplyPrice(form, true);
      form.supplyNotes.value = record.notes || "";
    } else {
      correctionDate(form.saleDate, record.timestamp);
      setRecordSelectValue(form.saleSeller, record.seller);
      setRecordSelectValue(form.saleGrower, record.grower);
      setRecordSelectValue(form.saleStrain, record.strain);
      form.saleBoxes.value = num(record.boxes);
      form.salePrice.value = num(record.unitPrice);
      form.salePrice.dataset.memberPrice = record.memberPurchase ? num(record.unitPrice) : MEMBER_BOX_PRICE;
      form.saleReference.value = record.reference || "";
      form.saleMemberPurchase.checked = record.memberPurchase === true;
      form.salePrice.readOnly = false;
      delete form.salePrice.dataset.normalPrice;
      if (record.memberPurchase === true) form.salePrice.dataset.normalPrice = "";
      updateCorrectionPurchaseMode();
    }
    if (!dialog.open) dialog.showModal();
  }
  function closeCorrection() {
    checkoutCorrection = null;
    const dialog = $("[data-correction-dialog]");
    if (dialog.open) dialog.close();
  }
  function readPendingSale() {
    try {
      const saved = JSON.parse(sessionStorage.getItem("ct_pending_sale") || "null");
      return saved && typeof saved.requestId === "string" && Array.isArray(saved.lines) && saved.lines.length ? saved : null;
    } catch (_) { return null; }
  }
  function clearPendingSale() {
    try { sessionStorage.removeItem("ct_pending_sale"); }
    catch (_) { setFormFeedback($("#saleForm"), "This tab could not clear the saved retry record. Reload before entering another sale.", "error"); return false; }
    pendingSale = null;
    lockSaleDraft(false);
    updateSaveAvailability();
    return true;
  }
  function lockSaleDraft(locked) {
    $$("input, select, textarea, [data-add-sale-line], [data-remove-sale-line]", $("#saleForm")).forEach(function (element) { element.disabled = locked; });
    if (!locked) updateSaleLineLabels();
  }
  function checkedGrowers(line) {
    return $$("input:checked", line.growerField).map(input => input.value);
  }
  function saleLineValues() {
    return $$(".sale-line", $("#saleLines")).map(function (line) {
      const growers = harvestBoxEntry() ? selectedBoxGrowers() || [] : memberPurchaseActive() ? checkedGrowers(line) : [];
      return { strain: $("[data-line-strain]", line).value, preferredGrowers: growers.length ? growers : undefined, boxes: $("[data-line-boxes]", line).value, unitPrice: $("[data-line-price]", line).value };
    });
  }
  function ownGrowActive() {
    return pendingSale?.ownGrow === true;
  }
  function stockForEntry() {
    if (harvestBoxEntry()) return harvestBoxStock();
    const stock = state.saleStock || [];
    const buyer = $("#saleForm").seller.value;
    if (ownGrowActive()) return stock.filter(lot => lot.grower === buyer);
    if (memberPurchaseActive()) {
      const includeOwn = pendingSale ? pendingSale.memberOwnStock === true : state.capabilities?.memberOwnBox === true;
      return buyer ? (includeOwn ? stock : stock.filter(lot => lot.grower !== buyer)) : [];
    }
    return stock;
  }
  function memberPurchaseActive() {
    return pendingSale ? pendingSale.memberPurchase === true : $("#saleForm").elements.entryKind.value === "member";
  }
  function setLinePurchaseMode(line, memberPurchase) {
    $("[data-box-label]", line).textContent = memberPurchase ? "Boxes taken" : "Boxes sold";
    $("[data-price-label]", line).textContent = memberPurchase ? "Member price per box" : pendingSale ? "Recorded price per box" : "Sale price per box · minimum $4,000";
    const price = $("[data-line-price]", line);
    price.min = pendingSale ? "0.01" : String(CUSTOMER_BOX_MIN_PRICE);
    $("[data-sale-price-details]", line).hidden = memberPurchase;
    const strain = $("[data-line-strain]", line).value;
    if (memberPurchase) {
      if (!price.readOnly) { price.dataset.normalPrice = price.value; price.dataset.normalStrain = strain; }
      if (!pendingSale) price.value = ownGrowActive() ? OWN_BOX_PRICE : MEMBER_BOX_PRICE;
      price.readOnly = true;
    } else if (price.readOnly) {
      price.value = price.dataset.normalStrain === strain ? price.dataset.normalPrice : customerBoxPrice();
      price.readOnly = false;
      delete price.dataset.normalPrice;
      delete price.dataset.normalStrain;
    }
    updateSaleLinePrice(line);
  }
  function updateSaleLinePrice(line) {
    const value = $("[data-line-price]", line).value;
    const fixed = memberPurchaseActive() || ownGrowActive();
    const custom = !fixed && String(value).trim() !== "" && num(value) !== customerBoxPrice();
    $("[data-line-price-display]", line).textContent = String(value).trim() !== "" && Number.isFinite(Number(value))
      ? money.format(Number(value)) + " per box" + (memberPurchaseActive() ? " · no commission" : custom ? " · custom price" : "")
      : "Enter a price per box";
  }
  function updateSalePurchaseMode() {
    const form = $("#saleForm");
    const active = memberPurchaseActive();
    const own = ownGrowActive();
    form.elements.entryKind.value = own ? "own" : active ? "member" : "customer";
    const pickup = selectedSaleOrder();
    const locked = !!pendingSale || (state.busy && !state.refreshing);
    form.elements.entryKind.disabled = locked || pickup?.product === "box";
    form.seller.disabled = locked || (pickup?.product === "box" && pickup.memberPurchase);
    const ownOption = form.elements.entryKind.querySelector('[value="own"]');
    ownOption.hidden = !own; ownOption.disabled = !own;
    ownOption.textContent = "Kept my own grow · previous entry only";
    const memberOption = form.elements.entryKind.querySelector('[value="member"]');
    memberOption.disabled = !pendingSale && (state.capabilities?.memberBoxPrice !== MEMBER_BOX_PRICE || state.capabilities.memberOwnBox !== true);
    memberOption.textContent = memberOption.disabled ? "Member · refresh first" : "Member";
    $("#sales-title").textContent = "Boxes";
    $("[data-sale-help]").textContent = own ? "Use 60 of your own raw bags per box. Pay $2,000 and get $1,700 back in payouts: $300 final cost per box."
      : harvestBoxEntry() ? "Each box uses 60 bags of the selected strain. Growers are credited for the bags used automatically."
      : "Each box uses 60 raw bags from one grower and strain. Oldest stock is used first.";
    $("[data-box-member-hint]").hidden = !active || own;
    $("[data-box-member-hint]").textContent = harvestBoxEntry() ? "No seller commission. Grower payouts follow the bags used. Any share from your own harvest is paid back to you separately." : "No seller commission. Grower payouts follow the stock used. Any grower share from a member's own stock is paid separately.";
    $("[data-sale-person-label]").textContent = own ? "Grower" : active ? "Buyer" : "Seller";
    form.dataset.previousKind = form.elements.entryKind.value;
    $("[data-add-sale-line]").hidden = own;
    $("[data-dismiss-own]").hidden = !pendingSale?.ownGrow || !pendingSale.checkedMissing;
    if (!state.busy) form.querySelector('[type="submit"]').textContent = pendingSale ? "Check previous save" : own ? "Save kept boxes" : active ? "Save purchase" : "Save sale";
    $$(".sale-line", $("#saleLines")).forEach(function (line) { setLinePurchaseMode(line, active || own); });
    renderBoxStockChoice();
  }
  function updateCorrectionPurchaseMode() {
    const form = $("#correctionForm");
    const own = form.dataset.ownGrow === "true";
    const active = form.saleMemberPurchase.checked;
    form.saleMemberPurchase.disabled = own || !state.capabilities?.memberPurchase || (!active && state.capabilities.memberBoxPrice !== MEMBER_BOX_PRICE);
    $("[data-correction-person-label]").textContent = own ? "Grower who kept the boxes" : active ? "Buyer" : "Seller";
    $("[data-correction-own-hint]").hidden = !own;
    if (own) { form.saleMemberPurchase.checked = false; form.salePrice.value = OWN_BOX_PRICE; form.salePrice.readOnly = true; return; }
    if (active) {
      if (form.salePrice.dataset.normalPrice === undefined) form.salePrice.dataset.normalPrice = form.salePrice.value;
      form.salePrice.value = form.salePrice.dataset.memberPrice;
    } else if (form.salePrice.readOnly) {
      form.salePrice.value = form.salePrice.dataset.normalPrice || "";
      delete form.salePrice.dataset.normalPrice;
    }
    form.salePrice.readOnly = active;
  }
  function updateSaleLineLabels() {
    const rows = $$(".sale-line", $("#saleLines"));
    const fields = new Set(rows.map(row => row.growerField));
    $$("#saleOptions [data-owner-field]").forEach(field => { if (!fields.has(field)) field.remove(); });
    rows.forEach(function (row, index) {
      $("legend", row).textContent = "Stock line " + (index + 1);
      row.classList.toggle("single-sale-line", rows.length === 1);
      const strain = $("[data-line-strain]", row).value;
      const caption = rows.length === 1 ? "Whose boxes should sell first?" : "Growers for line " + (index + 1) + (strain ? " · " + strain : "");
      $("legend", row.growerField).textContent = caption;
      const remove = $("[data-remove-sale-line]", row);
      remove.hidden = rows.length === 1;
      remove.disabled = rows.length === 1 || !!pendingSale;
      remove.setAttribute("aria-label", "Remove stock line " + (index + 1));
    });
    $("[data-add-sale-line]").disabled = rows.length >= 100 || !!pendingSale;
  }
  function addSaleLine(values, focus) {
    const value = values || {};
    const line = document.createElement("fieldset");
    const key = ++saleLineSequence;
    line.className = "sale-line";
    line.innerHTML = '<legend>Strain</legend><div class="sale-line-heading"><button class="text-button" type="button" data-remove-sale-line>Remove</button></div>' +
      '<div class="box-stock-fields"><label><span>Strain</span><select name="strain' + key + '" data-line-strain required></select></label>' +
      '<label><span data-box-label>Boxes sold</span><input name="boxes' + key + '" data-line-boxes type="number" inputmode="numeric" min="1" step="1" placeholder="0" required></label></div>' +
      '<div class="sale-rate"><p data-line-price-display aria-live="polite"></p><details class="custom-price" data-sale-price-details><summary>Change price</summary><label><span data-price-label>Sale price per box</span><input name="price' + key + '" data-line-price type="number" inputmode="decimal" min="0" step="0.01" required></label></details></div>';
    const field = document.createElement("fieldset");
    field.dataset.ownerField = "";
    field.innerHTML = '<legend></legend><small>Check any growers to use first. The rest comes from the oldest stock of this strain.</small><div data-grower-options></div>';
    line.growerField = field;
    const options = $("#saleOptions");
    options.insertBefore(field, options.querySelector(":scope > label"));
    $("#saleLines").appendChild(line);
    $("[data-line-boxes]", line).value = value.boxes == null ? "" : value.boxes;
    $("[data-line-price]", line).value = value.unitPrice == null ? customerBoxPrice() : value.unitPrice;
    $("[data-line-price]", line).dataset.suggested = String(value.unitPrice == null || value.suggested === true);
    if (value.unitPrice != null && num(value.unitPrice) !== customerBoxPrice() && !memberPurchaseActive() && !ownGrowActive()) $("[data-sale-price-details]", line).open = true;
    refreshSaleLine(line, value.strain || "", value.preferredGrowers || [value.preferredGrower || value.grower].filter(Boolean));
    setLinePurchaseMode(line, memberPurchaseActive() || ownGrowActive());
    updateSaleLineLabels();
    if (focus) $("[data-line-strain]", line).focus();
  }
  function saleStockTotals(stock = harvestStockEnabled() ? harvestBoxStock() : state.saleStock || []) {
    const strains = new Map();
    stock.forEach(function (lot) { strains.set(lot.strain, (strains.get(lot.strain) || 0) + num(lot.boxes)); });
    return strains;
  }
  function growerStock(strain) {
    const growers = new Map();
    stockForEntry().forEach(function (lot) {
      if (lot.strain === strain && lot.boxes > 0) growers.set(lot.grower, (growers.get(lot.grower) || 0) + num(lot.boxes));
    });
    return growers;
  }
  function refreshGrowers(line, requested) {
    const groups = growerStock($("[data-line-strain]", line).value);
    const selected = new Set(requested === undefined ? checkedGrowers(line) : requested);
    const options = $("[data-grower-options]", line.growerField);
    options.replaceChildren();
    line.growerField.hidden = harvestBoxEntry() || ownGrowActive() || !groups.size || !memberPurchaseActive() && !pendingSale;
    if (line.growerField.hidden) return;
    Array.from(groups).sort((a, b) => a[0].localeCompare(b[0])).forEach(function ([name, boxes]) {
      const label = document.createElement("label");
      const input = document.createElement("input");
      input.type = "checkbox";
      input.value = name;
      input.checked = selected.has(name);
      input.disabled = !!pendingSale;
      label.append(input, document.createTextNode(name + " · " + quantity(boxes, "box", "boxes")));
      options.appendChild(label);
    });
  }
  function refreshSaleLine(line, selectedStrain, selectedGrower) {
    const select = $("[data-line-strain]", line);
    const strain = selectedStrain === undefined ? select.value : selectedStrain;
    const stock = new Map(Array.from(saleStockTotals(stockForEntry())).filter(entry => harvestBoxEntry() || entry[1] > 0));
    const bagStock = new Map(harvestInventory(selectedBoxGrowers()).map(row => [row.strain, row.bags]));
    select.innerHTML = '<option value="">Choose a strain</option>' + Array.from(stock).sort(function (a, b) { return a[0].localeCompare(b[0]); }).map(function (entry) { return '<option value="' + esc(entry[0]) + '">' + esc(entry[0]) + ' — ' + (harvestBoxEntry() ? quantity(bagStock.get(entry[0]), "bag", "bags") : quantity(entry[1], "box", "boxes")) + '</option>'; }).join("");
    if (strain && !stock.has(strain)) select.add(new Option(strain + " — no stock left", strain));
    select.value = strain;
    if (!strain && stock.size === 1 && stock.values().next().value > 0 && !pendingSale && !$("#saleForm").dataset.draftEdited && !$("[data-line-boxes]", line).value && $("[data-line-price]", line).dataset.suggested === "true") select.value = stock.keys().next().value;
    refreshGrowers(line, selectedGrower);
  }
  function refreshSaleLines() {
    if (!$("#saleLines").children.length) addSaleLine();
    $$(".sale-line", $("#saleLines")).forEach(function (line) { refreshSaleLine(line); });
    $("[data-no-sale-stock]").hidden = !!pendingSale || stockForEntry().some(function (row) { return row.boxes > 0; });
    const emptyStock = $("[data-box-stock-empty]");
    if (emptyStock) emptyStock.textContent = harvestBoxEntry() ? "The ledger has too little harvest for a full box. A box needs 60 bags of one strain. Log missing harvests in Grow." : "No complete boxes are available. One box needs 60 raw bags from the same grower and strain. Pressed rosin stays separate.";
    if (pendingSale && !restoredPendingSale) {
      $("#saleLines").replaceChildren();
      const form = $("#saleForm");
      if (!Array.from(form.seller.options).some(function (option) { return option.value === pendingSale.seller; })) form.seller.add(new Option(pendingSale.seller, pendingSale.seller));
      form.seller.value = pendingSale.seller;
      pendingSale.lines.forEach(function (line) { addSaleLine(line); });
      form.date.value = dateInputValue(pendingSale.timestamp);
      trackerTime.bindInput(form.date);
      form.reference.value = pendingSale.reference;
      form.elements.entryKind.value = pendingSale.ownGrow ? "own" : pendingSale.memberPurchase === true ? "member" : "customer";
      form.dataset.dateEdited = "true";
      form.dataset.memberChosen = "true";
      restoredPendingSale = true;
      setFormFeedback(form, "A previous save is unconfirmed. Choose Check previous save to confirm this entry.", "error");
    }
    lockSaleDraft(!!pendingSale);
    updateSalePurchaseMode();
  }
  function renderSelects() {
    const memberOptions = state.members.map(function (name) { return '<option value="' + esc(name) + '">' + esc(name) + "</option>"; }).join("");
    $$("[data-members]").forEach(function (select) {
      const current = select.value;
      select.innerHTML = '<option value="">Choose a member</option>' + memberOptions;
      if (state.members.includes(current)) select.value = current;
    });
    const strainOptions = state.strains.map(function (strain) { return '<option value="' + esc(strain.name) + '" data-price="' + num(strain.price) + '">' + esc(strain.name) + "</option>"; }).join("");
    $$("[data-strains]").forEach(function (select) {
      const current = select.value;
      select.innerHTML = '<option value="">Choose a strain</option>' + strainOptions;
      if (state.strains.some(function (strain) { return strain.name === current; })) select.value = current;
    });
    refreshSaleLines();
    renderMemberShortcut();
  }
  function clearEntryDefaults() {
    entryDefaults.members = {};
    entryDefaults.growStrain = "";
    entryDefaults.saleStrain = "";
    entryDefaults.salePrices.clear();
  }
  function pruneEntryDefaults() {
    Object.keys(entryDefaults.members).forEach(function (id) {
      if (!state.members.includes(entryDefaults.members[id])) delete entryDefaults.members[id];
    });
    const strains = new Set(state.strains.map(function (strain) { return strain.name; }));
    const stock = saleStockTotals();
    if (!strains.has(entryDefaults.growStrain)) entryDefaults.growStrain = "";
    if (!strains.has(entryDefaults.saleStrain) || !(stock.get(entryDefaults.saleStrain) > 0)) entryDefaults.saleStrain = "";
    entryDefaults.salePrices.forEach(function (_, strain) {
      if (!strains.has(strain) || !(stock.get(strain) > 0)) entryDefaults.salePrices.delete(strain);
    });
  }
  function rememberEntryDefaults(form, record) {
    if (form.id === "saleForm" && (record.memberPurchase || record.ownGrow)) return;
    const memberKey = { growForm: "grower", supplyForm: "buyer", saleForm: "seller" }[form.id];
    entryDefaults.members[form.id] = record[memberKey];
    if (form.id === "growForm") entryDefaults.growStrain = record.strain;
    if (form.id === "saleForm") {
      entryDefaults.saleStrain = record.lines[0] ? record.lines[0].strain : "";
      record.lines.forEach(function (line) { entryDefaults.salePrices.set(line.strain, line.unitPrice); });
    }
    pruneEntryDefaults();
  }
  function chooseHomeMember(name) {
    state.memberName = state.members.includes(name) ? name : "";
    if (state.memberName) sessionStorage.setItem("ct_member", state.memberName); else sessionStorage.removeItem("ct_member");
    ["growForm", "supplyForm", "saleForm"].forEach(function (id) { entryDefaults.members[id] = state.memberName; });
    renderMemberShortcut();
    rosinTracker?.render();
  }
  function repeatSaleLine() {
    const strain = entryDefaults.saleStrain;
    return { strain: strain, unitPrice: customerBoxPrice(), suggested: true };
  }
  function fillRememberedSalePrice(line) {
    if (pendingSale) return;
    const strain = $("[data-line-strain]", line).value;
    const price = $("[data-line-price]", line);
    const normalPrice = customerBoxPrice();
    price.dataset.suggested = "true";
    if (memberPurchaseActive() || ownGrowActive()) {
      price.dataset.normalPrice = normalPrice;
      price.dataset.normalStrain = strain;
      price.value = ownGrowActive() ? OWN_BOX_PRICE : MEMBER_BOX_PRICE;
    } else price.value = normalPrice;
  }
  function applyMemberDefaults() {
    [["growForm", "grower"], ["supplyForm", "buyer"], ["saleForm", "seller"]].forEach(function (pair) {
      const form = $("#" + pair[0]);
      const select = form.elements[pair[1]];
      if (form.dataset.memberChosen !== "true" && (!select.value || select.value === select.dataset.defaultMember)) {
        const member = entryDefaults.members[form.id] || state.memberName;
        select.value = state.members.includes(member) ? member : "";
        select.dataset.defaultMember = select.value;
      }
    });
  }
  function renderMemberShortcut() {
    const select = $("[data-session-member]");
    if (!state.members.includes(state.memberName)) { state.memberName = ""; sessionStorage.removeItem("ct_member"); }
    select.innerHTML = '<option value="">Choose a member (optional)</option>' + state.members.map(function (name) { return '<option value="' + esc(name) + '">' + esc(name) + '</option>'; }).join("");
    select.value = state.memberName;
    const due = $("[data-member-due]");
    due.hidden = !state.memberName;
    const person = payoutSummary().people.find(function (row) { return row.name === state.memberName; });
    due.textContent = state.memberName ? state.memberName + " is owed " + money.format(person ? person.total : 0) + "." : "";
    applyMemberDefaults();
  }
  function setFormFeedback(form, message, kind) {
    const notice = $("[data-form-feedback]", form);
    notice.textContent = message || "";
    notice.hidden = !message;
    notice.dataset.kind = kind || "success";
  }
  function resetEntryForm(form, successfulRecord) {
    if (successfulRecord) rememberEntryDefaults(form, successfulRecord);
    form.reset();
    if (form.id === "supplyForm") {
      delete form.unitCost.dataset.paperLocked;
      delete form.unitCost.dataset.nonPaperCost;
      form.unitCost.readOnly = false;
    }
    delete form.dataset.memberChosen;
    delete form.dataset.dateEdited;
    delete form.dataset.draftEdited;
    setCurrentDate(form.date);
    $$("details", form).forEach(function (details) { details.open = false; });
    applyMemberDefaults();
    if (form.id === "saleForm") { boxStockMode = "auto"; boxChosenGrowers = []; $("#saleLines").replaceChildren(); addSaleLine(repeatSaleLine()); updateSalePurchaseMode(); $("#saleReceipt").hidden = true; updateSalePreview(); }
    if (form.id === "supplyForm") updateSupplyPreview();
    if (form.id === "growForm") {
      const shortcut = $("[data-after-grow]");
      const harvestUnits = Math.floor(Number(successfulRecord?.trimmings || 0) * 4 / 6);
      shortcut.dataset.pressQuantity = String(harvestUnits);
      shortcut.hidden = harvestStockEnabled() ? !successfulRecord : !harvestUnits || !(state.rosinStock || []).some(lot => lot.grower === successfulRecord.grower && lot.strain === successfulRecord.strain && lot.bags >= 6);
      shortcut.textContent = harvestStockEnabled() ? "Go to Sell" : "Press this harvest";
      shortcut.dataset.grower = successfulRecord?.grower || "";
      shortcut.dataset.strain = successfulRecord?.strain || "";
      form.strain.value = entryDefaults.growStrain;
      const strain = state.strains.find(function (row) { return row.name === entryDefaults.growStrain; });
      form.price.value = strain ? num(strain.price) : 0;
      updateGrowPreview();
    }
  }
  function entryTimestamp(form) {
    if (form.dataset.dateEdited === "true") return trackerTime.fromField(form.date);
    const instant = new Date().toISOString();
    setCurrentDate(form.date, instant);
    return instant;
  }
  function updateGrowPreview() {
    const form = $("#growForm"), count = Number(form.trimmings.value);
    const message = Number.isSafeInteger(count) && count > 0
      ? quantity(count * 4, harvestStockEnabled() ? "bag" : "raw bag", harvestStockEnabled() ? "bags" : "raw bags") + " from " + quantity(count, "trimming", "trimmings") + "." + (harvestStockEnabled() ? " Sell as rosin or boxes." : "")
      : harvestStockEnabled() ? "1 trimming = 4 bags. Sales deduct the bags used automatically." : "1 trimming = 4 raw bags.";
    $("[data-grow-preview]").textContent = message;
    const preview = $("[data-grow-orders]");
    const plan = form.strain.value && count > 0 && Number.isSafeInteger(count) && Number.isSafeInteger(count * 4)
      ? stockPlan(null, 0, { strain: form.strain.value, bags: count * 4 }) : null;
    preview.hidden = !plan?.demand;
    if (!preview.hidden) {
      preview.classList.toggle("stock-shortage", plan.short);
      preview.textContent = plan.short ? "After this grow and open orders · " + plan.balanceText + ". " + plan.boxWarning
        : "After this grow, all orders are covered. " + (plan.balance ? plan.balanceText + " left over." : "No rosin left over.");
    }
  }
  function renderAll() {
    renderDashboard();
    renderGangEarnings();
    renderSupplies();
    renderPayouts();
    renderLedger();
    renderSettings();
    renderCorrections();
    renderSelects();
    renderWeeks();
    updateSalePreview();
    updateSupplyPreview();
    updateGrowPreview();
    $$("[data-sheet-link]").forEach(function (link) { link.href = config.SHEET_URL; });
    renderWaveDetails();
    updateSaveAvailability();
  }
  function renderWaveDetails() {
    $$("[data-wave-label]").forEach(function (element) { element.textContent = config.WAVE_LABEL || "New wave"; });
    $("[data-group-name]").textContent = config.GROUP_NAME || "The Clown Tent";
    const archiveUrl = String(config.ARCHIVE_URL || "");
    const validArchive = /^https:\/\/docs\.google\.com\/spreadsheets\/d\//.test(archiveUrl);
    $("[data-archive-panel]").hidden = !validArchive;
    if (validArchive) $("[data-archive-link]").href = archiveUrl;
  }
  function renderWeeks() {
    $("[data-active-week]").textContent = state.activeWeek ? state.activeWeek.label : "No active week";
    $("[data-manager-week]").textContent = state.activeWeek ? state.activeWeek.label : "No active week";
    const currentSales = state.sales.filter(function (sale) { return state.activeWeek && sale.weekId === state.activeWeek.id; });
    $("[data-week-summary]").textContent = quantity(groupedSales(currentSales).length, "sale", "sales") + " this week.";
    const select = $("#ledgerWeek");
    const current = select.value;
    select.innerHTML = '<option value="all">All weeks</option>' + state.weeks.slice().reverse().map(function (week) {
      return '<option value="' + esc(week.id) + '">' + esc(week.label) + (week.status === "active" ? " - active" : "") + "</option>";
    }).join("");
    if (state.weeks.some(function (week) { return week.id === current; })) select.value = current;
  }
  function showView(name, updateHash) {
    $("[data-more-nav]").open = false;
    if (name === "manager" && (!snapshotConfirmed || lastResponseCached)) {
      state.pendingView = "manager";
      if (!state.busy) return loadData(false, true).catch(function () { return false; });
      return;
    }
    if (name === "manager" && !state.adminCode) {
      state.pendingView = "manager";
      openAdmin();
      return;
    }
    $$("[data-view-panel]").forEach(function (panel) {
      panel.hidden = panel.dataset.viewPanel !== name;
      panel.classList.toggle("active", panel.dataset.viewPanel === name);
    });
    if (name === "manager") renderManagerSales();
    $$("[data-view]").forEach(function (button) {
      button.setAttribute("aria-current", button.dataset.view === name ? "page" : "false");
    });
    $("[data-more-nav]").classList.toggle("active", ["ledger", "manager"].includes(name));
    const form = { intake: $("#growForm"), supplies: $("#supplyForm"), sales: $("#saleForm") }[name];
    if (form && form.dataset.dateEdited !== "true" && !(form.id === "saleForm" && pendingSale)) setCurrentDate(form.date);
    if (updateHash !== false) history.replaceState(null, "", "#" + name);
    if (updateHash !== false) $("#app-main").focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: "instant" });
  }
  async function mutate(action, payload, successMessage, feedbackForm) {
    return mutateWith(function () { return request(action, payload); }, successMessage, feedbackForm);
  }
  async function mutateWith(operation, successMessage, feedbackForm, correctionRetry) {
    if (state.busy) return false;
    if (!snapshotConfirmed && !(correctionRetry && correctionRetry === pendingCheckoutCorrection && state.accessCode && state.adminCode)) {
      const message = "Refresh the tracker before saving. Your draft is still here.";
      if (feedbackForm) setFormFeedback(feedbackForm, message, "error"); else toast(message);
      return false;
    }
    const generation = sessionGeneration;
    beginBusy("save", feedbackForm);
    if (feedbackForm) setFormFeedback(feedbackForm, "Saving entry...", "pending");
    setSync("loading", "Saving to shared sheet...");
    try {
      const result = await operation();
      if (generation !== sessionGeneration) return false;
      applyData(result.data);
      cacheSnapshot(result.data, bootstrapSync(result, false) || undefined);
      setSync("synced", "Up to date");
      syncNotice("");
      renderAll();
      if (state.pendingView === "manager") showView("manager");
      toast(successMessage);
      if (feedbackForm) setFormFeedback(feedbackForm, successMessage, "success");
      return true;
    } catch (error) {
      if (generation !== sessionGeneration) return false;
      setSync("error", error.unconfirmedSave ? "Refresh to check save" : "Save failed");
      if (error.unconfirmedSave) clearSnapshot();
      if (/access code denied/i.test(error.message)) {
        lockTracker();
        openAccess(error.message);
        return false;
      }
      if (/^Manager (?:password denied|access is not configured)\.?$/i.test(error.message)) {
        lockAdmin();
        state.pendingView = "manager";
        openAdmin(error.message);
      }
      toast(error.message);
      if (feedbackForm) setFormFeedback(feedbackForm, error.message, "error");
      return false;
    } finally {
      if (generation === sessionGeneration) {
        endBusy();
      }
    }
  }
  function allocateSaleLines(lines, stock) {
    const lots = stock.map(lot => Object.assign({}, lot));
    const owners = lines.map(() => new Map());
    const needed = lines.map(line => Number(line.boxes));
    function take(index, growers) {
      const line = lines[index];
      for (const lot of lots) {
        if (!needed[index]) break;
        if (!lot.boxes || lot.strain !== line.strain || (growers && !growers.has(lot.grower))) continue;
        const count = Math.min(needed[index], lot.boxes);
        lot.boxes -= count;
        needed[index] -= count;
        const byGrower = owners[index];
        byGrower.set(lot.grower, (byGrower.get(lot.grower) || 0) + count);
      }
    }
    // Reserve named growers across the batch before filling remaining boxes in date order.
    lines.forEach((line, i) => { if (line.grower) take(i, new Set([line.grower])); });
    lines.forEach((line, i) => {
      const names = line.preferredGrowers || (line.preferredGrower ? [line.preferredGrower] : []);
      if (names.length) take(i, new Set(names));
    });
    const allocations = [];
    lines.forEach((line, i) => {
      if (!line.grower) take(i);
      if (needed[i]) throw new Error((line.grower || "The lockup") + " has " + (line.boxes - needed[i]) + " boxes of " + line.strain + " available for this line.");
      owners[i].forEach((boxes, grower) => allocations.push({strain: line.strain, unitPrice: line.unitPrice, grower, boxes}));
    });
    return allocations;
  }
  function previewSaleAllocation(lines, stock, supplyBalance, memberPurchase = false) {
    const totals = { gross: 0, grower: 0, seller: 0, supplyDeduction: 0, gang: 0 };
    const growers = new Map();
    let recovery = supplyBalance;
    if (lines.some(line => previewTotalCents(line.boxes, line.unitPrice) === null)) return null;
    let allocations;
    try { allocations = allocateSaleLines(lines, stock); } catch (_) { return null; }
    if ((pendingSale ? pendingSale.splitVersion : state.capabilities?.boxSplitVersion) === 2) {
      if (memberPurchase && lines.some(line => !memberBoxPreviewPrice(line.unitPrice))) return null;
      const shares = allocations.map(function (line) {
        const gross = previewTotalCents(line.boxes, line.unitPrice);
        totals.gross += gross;
        return { grower: line.grower, floor: Math.floor(gross * 70 / 100), remainder: gross * 70 % 100 };
      });
      if (!Number.isSafeInteger(totals.gross) || totals.gross > MAX_MONEY_CENTS) return null;
      totals.grower = Math.round(totals.gross * 70 / 100);
      totals.seller = memberPurchase ? 0 : Math.round(totals.gross * 15 / 100);
      const gangShare = totals.gross - totals.grower - totals.seller;
      totals.supplyDeduction = Math.min(gangShare, Math.max(0, Math.round(supplyBalance * 100)));
      totals.gang = gangShare - totals.supplyDeduction;

      // The server gives extra grower cents to the largest fractional shares.
      // Stable ties follow stock allocation order, even across repeated lines.
      const extra = totals.grower - shares.reduce((sum, share) => sum + share.floor, 0);
      const priority = shares.slice().sort((a, b) => b.remainder - a.remainder);
      for (let index = 0; index < extra; index++) priority[index].floor++;
      shares.forEach(function (share) {
        growers.set(share.grower, (growers.get(share.grower) || 0) + share.floor);
      });
      return { totals: totals, growers: growers };
    }
    for (const line of allocations) {
      const split = splitSale(line.boxes, line.unitPrice, recovery, memberPurchase);
      if (!split) return null;
      Object.keys(totals).forEach(function (key) { totals[key] += Math.round(split[key] * 100); });
      recovery = rounded(recovery - split.supplyDeduction);
      growers.set(line.grower, (growers.get(line.grower) || 0) + Math.round(split.grower * 100));
    }
    if (totals.gross > MAX_MONEY_CENTS) return null;
    return { totals: totals, growers: growers };
  }
  function harvestSaleShortage(lines) {
    const selected = selectedBoxGrowers();
    if (selected && !selected.length) return boxStockMode === "my" ? "Choose a buyer to use their harvest." : "Choose at least one grower, or use Oldest.";
    const stock = new Map(harvestInventory(selected).map(row => [row.strain, row.bags]));
    const needed = new Map();
    for (const line of lines) {
      if (line.strain && Number.isSafeInteger(Number(line.boxes)) && Number(line.boxes) > 0) {
        const bags = (needed.get(line.strain) || 0) + Number(line.boxes) * 60;
        if (!Number.isSafeInteger(bags)) return "Quantity is too large. Enter fewer boxes.";
        needed.set(line.strain, bags);
      }
    }
    for (const [strain, bags] of needed) {
      const missing = bags - (stock.get(strain) || 0);
      if (missing > 0) return quantity(Math.ceil(missing / 4), "more trimming", "more trimmings") + " of " + strain + " needed (" + quantity(missing, "bag", "bags") + " short).";
    }
    return "";
  }
  function previewHarvestSale(lines, supplyBalance, memberPurchase) {
    if (!pendingSale && harvestSaleShortage(lines)) return null;
    let gross = 0;
    for (const line of lines) {
      const cents = previewTotalCents(line.boxes, line.unitPrice);
      if (cents === null || memberPurchase && !memberBoxPreviewPrice(line.unitPrice)) return null;
      gross += cents;
    }
    if (!Number.isSafeInteger(gross) || gross > MAX_MONEY_CENTS) return null;
    const grower = Math.round(gross * 70 / 100), seller = memberPurchase ? 0 : Math.round(gross * 15 / 100);
    const gangShare = gross - grower - seller;
    const recovery = Math.min(gangShare, Math.max(0, Math.round(supplyBalance * 100)));
    return { totals: { gross: gross, grower: grower, seller: seller, supplyDeduction: recovery, gang: gangShare - recovery }, growers: new Map() };
  }
  function showOrderImpact(form, product, amount) {
    const hint = $("[data-order-impact]", form);
    const linked = selectedSaleOrder();
    if (linked) {
      hint.hidden = linked.product !== product || !!pendingSale || !!rosinTracker?.pending();
      if (hint.hidden) return;
      const member = (form.elements.entryKind || form.elements.mode).value === "member";
      const problem = validateSaleOrder(linked, product, member, form.elements.seller.value, amount);
      const remaining = Number(linked.remainingQuantity) - amount;
      const unit = product === "box" ? quantity(remaining,"box","boxes") : number.format(remaining) + " rosin";
      hint.classList.toggle("stock-shortage", !!problem);
      hint.hidden = !problem && (!Number.isSafeInteger(amount) || amount <= 0 || product === "box" && saleLineValues().some(line => !line.strain || !line.boxes));
      hint.textContent = problem || linked.customer + " · " + (remaining ? unit + " left after pickup" : "This pickup completes the order");
      return;
    }
    hint.classList.add("stock-shortage");
    // A linked sale reduces stock and outstanding demand by the same amount.
    const plan = Number.isSafeInteger(amount) && amount > 0 ? stockPlan() : null;
    hint.hidden = !plan?.demand;
    if (hint.hidden) return;
    const after = plan.balance - amount * (product === "box" ? 10 : 1);
    // Selling rosin of a specific strain can break up the last complete box.
    let boxesUsed = product === "box" ? amount : 0;
    if (product === "rosin" && plan.boxDemand && form.elements.strain.value) {
      const strain = harvestInventory().find(row => row.strain === form.elements.strain.value);
      if (strain) boxesUsed = Math.floor(strain.bags / 60) - Math.floor((strain.bags - amount * 6) / 60);
    }
    const insufficientBoxes = plan.boxDemand > 0 && plan.spareBoxes < boxesUsed;
    hint.hidden = after >= 0 && !insufficientBoxes;
    if (hint.hidden) return;
    const reason = after < 0 ? "Open orders would be short by " + number.format(-after) + " rosin." :
      "This sale would leave too few whole boxes for open orders.";
    hint.textContent = reason + " For a pickup, use Fill order above.";
  }
  function selectedSaleOrder() { return ordersTracker?.selectedOrder() || null; }
  function validateSaleOrder(order,product,memberPurchase,seller,units) {
    if (!order) return "";
    if (order.status !== "open" || !Number.isSafeInteger(Number(order.remainingQuantity)) || Number(order.remainingQuantity) < 1) return "This order is no longer open. Refresh or clear it before saving.";
    if (order.product !== product || order.memberPurchase !== memberPurchase) return "The sale product or type does not match the selected order. Switch back or clear the order.";
    if (memberPurchase && seller !== order.customer) return "Choose " + order.customer + " as the buyer for this order, or clear the order.";
    if (units > Number(order.remainingQuantity)) return "Only " + order.remainingQuantity + " remain on this order. Refresh and review the quantity.";
    return "";
  }
  function orderReceipt(record, data) {
    if (!record.orderId) return "";
    const order = data.orders?.find(row => row.id === record.orderId);
    if (!order) return "<p>Check Pending orders for the latest balance.</p>";
    const remaining = Number(order.remainingQuantity);
    const amount = order.product === "box" ? quantity(remaining, "box", "boxes") : number.format(remaining) + " rosin";
    const status = order.status === "complete" ? "Order complete" : order.status === "open" ? amount + " left to pick up" : "Order cancelled";
    return '<p class="pickup-result">' + esc(order.customer) + " · " + status + "</p>";
  }
  function startOrderSale(order, pickup) {
    if (state.busy || !snapshotConfirmed || pendingSale || rosinTracker?.pending() || !order || order.status !== "open" || !["rosin","box"].includes(order.product) || !Number.isSafeInteger(Number(order.remainingQuantity)) || Number(order.remainingQuantity) < 1) { toast("Finish the current save and refresh before filling this order."); return false; }
    if (order.memberPurchase && !state.members.includes(order.customer)) { toast("Choose a current member on this order before filling it."); return false; }
    if (order.product === "rosin") {
      if (!rosinTracker?.startOrderSale?.(order, pickup)) return false;
      if (!chooseSaleProduct("rosin")) return false;
    } else {
      const form = $("#saleForm"), edited = form.dataset.draftEdited || form.reference.value || saleLineValues().some(line => line.boxes);
      if (edited && !confirm("Replace the box draft with " + quantity(pickup, "box", "boxes") + " for " + order.customer + "?")) return false;
      if (!chooseSaleProduct("boxes")) return false;
      resetEntryForm(form);
      form.elements.entryKind.value = order.memberPurchase ? "member" : "customer";
      form.seller.value = order.memberPurchase ? order.customer : state.memberName || "";
      form.reference.value = ("Order: " + order.customer).slice(0,120);
      $("#saleLines").replaceChildren();
      const price = order.memberPurchase ? MEMBER_BOX_PRICE : customerBoxPrice();
      // Suggest the fewest strain rows. The seller can review or edit them before saving.
      let left = pickup;
      if (harvestBoxEntry()) {
        const stock = harvestBoxStock().filter(row => row.boxes > 0).sort((a,b) => b.boxes - a.boxes);
        for (const row of stock) {
          if (left <= 0 || $("#saleLines").childElementCount >= 100) break;
          const boxes = Math.min(left, row.boxes);
          addSaleLine({ strain:row.strain, boxes, unitPrice:price, suggested:true });
          left -= boxes;
        }
      }
      if (left && !$("#saleLines").childElementCount) addSaleLine({boxes:left,unitPrice:price,suggested:true});
      form.dataset.draftEdited = "true"; form.dataset.memberChosen = "true";
      updateSalePurchaseMode(); updateSalePreview(); setFormFeedback(form,"");
    }
    showView("sales"); return true;
  }
  function updatePricingPreview() {
    const form = $("#pricingForm"); if (!form) return;
    const cents = previewTotalCents(10,form.elements.customerRosinPrice.value);
    $("[data-pricing-box-price]").textContent = cents === null ? "Enter a valid price." : money.format(cents / 100) + " per box / 10 rosin";
    $("[data-pricing-connection]").hidden = state.capabilities?.pricingSettings === true;
  }
  function updateSalePreview() {
    $$(".sale-line", $("#saleLines")).forEach(updateSaleLinePrice);
    const lines = pendingSale ? pendingSale.lines : saleLineValues();
    const memberPurchase = memberPurchaseActive();
    const own = ownGrowActive();
    const preview = harvestBoxEntry() ? previewHarvestSale(lines, supplySummary().outstanding, memberPurchase) : previewSaleAllocation(lines, stockForEntry(), supplySummary().outstanding, memberPurchase);
    const shortage = !pendingSale && harvestBoxEntry() ? harvestSaleShortage(lines) : "";
    const shortageNode = $("[data-box-shortage]");
    if (shortageNode) { shortageNode.textContent = shortage; shortageNode.hidden = !shortage; }
    $("[data-preview-sale-label]").textContent = "Send to Clown of Chaos";
    const buyer = $("#saleForm").seller.value;
    const share = preview?.growers.get(buyer) || 0;
    const buyerShare = $("[data-buyer-share]");
    buyerShare.hidden = harvestBoxEntry() || !(memberPurchase || own) || !buyer || !preview?.totals.gross;
    buyerShare.textContent = own && preview ? buyer + " gets " + money.format((share + preview.totals.seller) / 100) + " back (85%). Your cost after payout is " + money.format((preview.totals.gross - share - preview.totals.seller) / 100) + "." : share
      ? buyer + " earns " + money.format(share / 100) + " back as a separate grower payout."
      : "This box is yours. Any personal resale is yours to keep.";
    $("[data-preview-seller-label]").textContent = memberPurchase ? "Seller · no commission" : "Seller · 15%";
    $("[data-preview-gang-label]").textContent = memberPurchase ? "Gang share · 30%" : "Gang share · 15%";
    const boxes = lines.reduce(function (sum, line) { return sum + num(line.boxes); }, 0);
    $("[data-sale-boxes-total]").textContent = quantity(boxes, "box", "boxes") + " total";
    showOrderImpact($("#saleForm"), "box", pendingSale || shortage ? 0 : boxes);
    $("[data-preview-gross]").textContent = preview ? money.format(preview.totals.gross / 100) : "Check stock and amounts";
    ["grower", "seller"].forEach(function (key) { $("[data-preview-" + key + "]").textContent = preview ? money.format(preview.totals[key] / 100) : "--"; });
    $("[data-preview-gang]").textContent = preview ? money.format((preview.totals.gang + preview.totals.supplyDeduction) / 100) : "--";
    $("#saleGrowerPreview").innerHTML = preview ? Array.from(preview.growers).map(function (entry) { return '<p><span>' + esc(entry[0]) + '</span><strong>' + money.format(entry[1] / 100) + '</strong></p>'; }).join("") : "";
    if (harvestBoxEntry()) updateSaleProduct();
  }
  function ownReference(record) {
    return "Kept#" + record.requestId.replace(/-/g, "") + (record.reference ? " " + record.reference : "");
  }
  function isOwnSale(sale) {
    return sale.product !== "rosin" && (sale.ownGrow === true || !sale.memberPurchase && Number(sale.unitPrice) === OWN_BOX_PRICE && sale.grower === sale.seller && /^Kept#[0-9a-f]{32}( |$)/i.test(sale.reference || ""));
  }
  function paymentReminder(amount, replayed = false) {
    if (!(amount > 0)) return "";
    const instruction = replayed ? "If you haven’t paid yet, send " : "Send ";
    return '<p class="receipt-transfer">' + instruction + '<strong>' + money.format(amount) +
      '</strong> to <strong>Clown of Chaos</strong>.<br>Friends Cash <strong>21284082</strong></p>';
  }
  function showSaleReceipt(record, result) {
    const legacyOwn = record.ownGrow && !record.ownBatch;
    const rows = state.sales.filter(row => !row.deletedAt && row.product !== "rosin" && (legacyOwn ? row.reference === ownReference(record) : row.requestId === record.requestId));
    const holder = $("#saleReceipt");
    holder.hidden = false;
    if (!rows.length) { holder.innerHTML = '<h3>Sale already recorded</h3><p>Its records have since changed. Check History for the current details.</p>'; return; }
    const growers = new Map();
    const sum = function (key) { return rows.reduce(function (total, row) { return total + Math.round(num(row[key]) * 100); }, 0) / 100; };
    rows.forEach(function (row) { growers.set(row.grower, (growers.get(row.grower) || 0) + Math.round(row.growerPayout * 100)); });
    const memberPurchase = rows.every(function (row) { return row.memberPurchase === true; });
    const mixedPurchase = !memberPurchase && rows.some(row => row.memberPurchase === true);
    const own = rows.every(isOwnSale);
    const gangLabel = mixedPurchase ? "Gang share" : memberPurchase ? "Gang share · 30%" : "Gang share · 15%";
    const kind = own ? "Own grow" : memberPurchase ? "Member purchase" : mixedPurchase ? "Sale / member purchase" : "Sale";
    const boxCount = rows.every(row => row.harvestStock === true) ? rows.reduce((total, row) => total + num(row.allocationBags), 0) / 60 : rows.reduce((total, row) => total + num(row.boxes), 0);
    holder.innerHTML = '<h3>' + kind + (result.saleBatch && result.saleBatch.replayed ? ' confirmed' : ' saved') + '</h3><p>' + quantity(boxCount, "box", "boxes") + '</p>' +
      (own ? '<p>You get <strong>' + money.format(sum("growerPayout") + sum("sellerPayout")) + '</strong> back in grower and seller payouts. Final cost after payouts: <strong>' + money.format(sum("gross") - sum("growerPayout") - sum("sellerPayout")) + '</strong>.</p>' : '') +
      (memberPurchase && growers.get(record.seller) ? '<p>' + esc(record.seller) + ' earns ' + money.format(growers.get(record.seller) / 100) + ' back as a separate grower payout.</p>' : '') + ((memberPurchase || own) ? '<p>These boxes are now yours. Any personal resale profit is yours to keep.</p>' : '') + '<details class="form-details"><summary>See payout breakdown</summary><dl>' +
      Array.from(growers).map(function (entry) { return '<div><dt>' + esc(entry[0]) + ' · grower</dt><dd>' + money.format(entry[1] / 100) + '</dd></div>'; }).join("") +
      (memberPurchase ? '<div><dt>Buyer</dt><dd>' + esc(Array.from(new Set(rows.map(function (row) { return row.seller; }))).join(", ")) + '</dd></div><div><dt>Seller commission</dt><dd>None</dd></div>' : '<div><dt>' + esc(Array.from(new Set(rows.filter(function (row) { return num(row.sellerPayout) > 0; }).map(function (row) { return row.seller; }))).join(", ")) + ' · seller commission</dt><dd>' + money.format(sum("sellerPayout")) + '</dd></div>') + '<div><dt>' + gangLabel + '</dt><dd>' + money.format(sum("gangPayout") + sum("supplyDeduction")) + '</dd></div></dl></details>' +
      paymentReminder(sum("gross"), result.saleBatch?.replayed);
    if (record.orderId) holder.querySelector("h3").insertAdjacentHTML("afterend", orderReceipt(record, result));
    holder.focus();
  }
  function isPaperItem(value) { return String(value || "").trim().toLowerCase() === "paper"; }
  function fixedPaperCost(item, originalRecord) {
    if (!isPaperItem(item)) return null;
    if (originalRecord && isPaperItem(originalRecord.item) && num(originalRecord.unitCost) !== 35) return null;
    return 35;
  }
  function syncSupplyPrice(form, correction) {
    const item = correction ? form.supplyItem : form.item;
    const cost = correction ? form.supplyUnitCost : form.unitCost;
    const original = correction ? state.supplies.find(row => String(row.id) === String(form.recordId.value)) : null;
    const fixed = fixedPaperCost(item.value, original);
    if (fixed !== null) {
      if (cost.dataset.paperLocked !== "true") cost.dataset.nonPaperCost = cost.value;
      cost.dataset.paperLocked = "true";
      cost.value = String(fixed);
    } else if (cost.dataset.paperLocked === "true") {
      cost.value = cost.dataset.nonPaperCost || "";
      delete cost.dataset.paperLocked;
      delete cost.dataset.nonPaperCost;
    }
    cost.readOnly = fixed !== null;
  }
  function updateSupplyPreview() {
    const form = $("#supplyForm");
    syncSupplyPrice(form);
    const cents = previewTotalCents(form.quantity.value, form.unitCost.value);
    if (cents === null) {
      $("[data-preview-supply-total]").textContent = "Check amounts";
      $("[data-preview-supply-balance]").textContent = "--";
      return;
    }
    const total = cents / 100;
    const outstanding = supplySummary().outstanding;
    $("[data-preview-supply-total]").textContent = money.format(total);
    $("[data-preview-supply-balance]").textContent = money.format(outstanding + total);
  }
  function download(filename, blob) {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    link.click();
    setTimeout(function () { URL.revokeObjectURL(link.href); }, 1000);
  }
  function csvDownload(filename, rows) {
    const csv = rows.map(function (row) {
      return row.map(function (cell) { return '"' + String(cell == null ? "" : cell).replace(/"/g, '""') + '"'; }).join(",");
    }).join("\r\n");
    download(filename, new Blob([csv], { type: "text/csv;charset=utf-8" }));
  }
  function exportData(type) {
    const stamp = trackerTime.fileDate();
    if (type === "backup") {
      const audit = { harvestStock: state.harvestStock || [], rosinPresses: state.rosinPresses || [], rosinStock: state.rosinStock || [], exportedAt: new Date().toISOString(), wave: config.WAVE_LABEL || "", members: state.members, strains: state.strains, grows: state.grows, supplies: state.supplies, sales: state.sales, corrections: state.corrections, weeks: state.weeks, activeWeek: state.activeWeek };
      download("clown-tent-audit-" + stamp + ".json", new Blob([JSON.stringify(audit, null, 2)], { type: "application/json" }));
      return;
    }
    if (type === "payouts") {
      csvDownload("clown-tent-payouts-" + stamp + ".csv", [["Member", "Grower due", "Seller due", "Supply reimbursements due", "Total due"]].concat(payoutSummary().people.map(function (row) { return [row.name, row.grower, row.seller, row.supplies, row.total]; })));
      return;
    }
    csvDownload("clown-tent-ledger-" + stamp + ".csv", [["Date (UTC ISO)", "Type", "Grower", "Seller / member buyer", "Supply buyer", "Item / strain", "Trimmings (grow)", "Supply quantity", "Boxes (sale)", "Unit price / cost", "Gross", "Supplies from gang share", "Grower payout", "Gang keeps", "Seller payout", "Reference / notes", "Sale group", "Sale type", "Rosin pressed", "Rosin sold", "Allocated bags"]].concat(ledgerRows().map(function (row) {
      return [row.timestamp, row.type, row.grower || "", row.seller || "", row.buyer || "", row.item || row.strain || "", row.type === "grow" ? growTrimmings(row) : "", row.type === "supply" ? row.quantity : "", row.type === "sale" && row.product !== "rosin" ? row.boxes : "", row.type === "supply" ? row.unitCost : row.unitPrice, row.gross || "", row.supplyDeduction || "", row.growerPayout || "", row.gangPayout || "", row.type === "sale" ? num(row.sellerPayout) : "", row.reference || row.notes || "", row.saleGroupId || "", row.type === "sale" ? saleKind(row) : "", row.type === "press" ? row.quantity : "", row.type === "sale" && row.product === "rosin" ? row.quantity : "", row.harvestStock === true ? row.allocationBags : ""];
    })));
  }

  $("#accessForm").addEventListener("submit", async function (event) {
    event.preventDefault();
    if (state.busy) return;
    const code = String(new FormData(event.currentTarget).get("accessCode") || "").trim();
    if (!code) return;
    if (code !== state.accessCode) clearSnapshot();
    state.accessCode = code;
    sessionStorage.setItem("ct_access", code);
    try { await loadData(); } catch (_) {}
  });
  $("#adminForm").addEventListener("submit", async function (event) {
    event.preventDefault();
    const form = event.currentTarget;
    const code = String(new FormData(form).get("adminCode") || "").trim();
    if (!code) return;
    const generation = sessionGeneration;
    const verification = ++adminVerification;
    $("[data-admin-error]").textContent = "";
    try {
      await request("verifyAdmin", { adminCode: code });
      if (generation !== sessionGeneration || verification !== adminVerification) return;
      state.adminCode = code;
      sessionStorage.setItem("ct_admin", code);
      closeAdmin();
      form.reset();
      const destination = state.pendingView || "manager";
      state.pendingView = "";
      renderAll();
      showView(destination);
    } catch (error) {
      if (generation !== sessionGeneration || verification !== adminVerification) return;
      lockAdmin();
      $("[data-admin-error]").textContent = error.message;
    }
  });
  $("#growForm").addEventListener("submit", async function (event) {
    event.preventDefault();
    if (state.busy || growPressPending()) return;
    const form = event.currentTarget;
    let timestamp;
    try { timestamp = entryTimestamp(form); }
    catch (error) { setFormFeedback(form,error.message,"error"); revealDateError(form.date); return; }
    const data = Object.fromEntries(new FormData(form));
    const trimmings = num(data.trimmings);
    if (!Number.isInteger(trimmings) || trimmings < 1) { setFormFeedback(form, "Enter a whole number of trimmings.", "error"); return; }
    const ok = await mutate("addGrow", { record: { timestamp: timestamp, grower: data.grower, strain: data.strain, trimmings: trimmings, unitPrice: num(data.price), notes: data.notes } }, "Saved " + quantity(trimmings, "trimming", "trimmings") + " of " + data.strain + " for " + data.grower + ".", form);
    if (ok) resetEntryForm(form, data);
  });
  $("#supplyForm").addEventListener("submit", async function (event) {
    event.preventDefault();
    const form = event.currentTarget;
    syncSupplyPrice(form);
    let timestamp;
    try { timestamp = entryTimestamp(form); }
    catch (error) { setFormFeedback(form,error.message,"error"); revealDateError(form.date); return; }
    const data = Object.fromEntries(new FormData(form));
    const quantity = num(data.quantity);
    const item = isPaperItem(data.item) ? "Paper" : data.item;
    const unitCost = fixedPaperCost(item) ?? num(data.unitCost);
    if (!Number.isInteger(quantity) || quantity < 1) { setFormFeedback(form, "Enter a whole supply quantity.", "error"); return; }
    if (unitCost < 0) { setFormFeedback(form, "Supply cost cannot be negative.", "error"); return; }
    const ok = await mutate("addSupply", { record: { timestamp: timestamp, buyer: data.buyer, item: item, quantity: quantity, unitCost: unitCost, notes: data.notes } }, "Saved supplies. " + data.buyer + " is owed " + money.format(quantity * unitCost) + " for this purchase.", form);
    if (ok) resetEntryForm(form, data);
  });
  $("#saleForm").addEventListener("submit", async function (event) {
    event.preventDefault();
    if (state.busy) return;
    const form = event.currentTarget;
    if (!snapshotConfirmed) { setFormFeedback(form, "Refresh the tracker before saving. Your draft is still here.", "error"); return; }
    if (pendingSale?.harvestStock === true && !harvestStockEnabled()) { setFormFeedback(form, "Refresh to reconnect this saved sale before retrying. Its details are unchanged.", "error"); return; }
    if (rosinTracker?.pending()) { setFormFeedback(form, "Check the unfinished rosin entry before recording boxes.", "error"); return; }
    if (!pendingSale && (saleProduct !== "boxes" || !boxSalesAvailable())) { setFormFeedback(form, "Choose Boxes and refresh to connect box sales before saving.", "error"); return; }
    if (!pendingSale && !currentPricingAvailable()) { setFormFeedback(form,"Refresh to load current sale prices before saving.","error"); return; }
    if (!state.capabilities.saleBatch) { setFormFeedback(form, "The sale update is not connected yet. Refresh the tracker and try again.", "error"); return; }
    if (memberPurchaseActive() && !pendingSale && (state.capabilities.memberBoxPrice !== MEMBER_BOX_PRICE || state.capabilities.memberOwnBox !== true)) { setFormFeedback(form, "Member purchases are not connected yet. Refresh before saving.", "error"); return; }
    if (!pendingSale) {
      if (!["customer", "member"].includes(form.elements.entryKind.value)) { setFormFeedback(form, "Choose a customer sale or member purchase.", "error"); return; }
      const lines = saleLineValues();
      if (!harvestBoxEntry() && !ownGrowActive() && !state.capabilities.chooseGrower) {
        setFormFeedback(form, "Refresh the tracker to load grower selection before saving.", "error"); return;
      }
      if (!harvestBoxEntry() && !ownGrowActive() && lines.some(line => !line.preferredGrowers) && !state.capabilities.autoGrower) {
        setFormFeedback(form, "Refresh the tracker to load oldest-first sales.", "error"); return;
      }
      if (!harvestBoxEntry() && !ownGrowActive() && lines.some(line => line.preferredGrowers) && !state.capabilities.multipleGrowers) {
        setFormFeedback(form, "Refresh the tracker to load grower preferences.", "error"); return;
      }
      const memberPurchase = memberPurchaseActive();
      let totalCents = 0;
      for (const line of lines) {
        const cents = previewTotalCents(line.boxes, line.unitPrice);
        if ((memberPurchase || ownGrowActive()) && Number(line.unitPrice) !== (memberPurchase ? MEMBER_BOX_PRICE : OWN_BOX_PRICE)) {
          setFormFeedback(form, "The box price changed. Refresh before saving.", "error"); return;
        }
        if (!memberPurchase && !ownGrowActive() && Number(line.unitPrice) < CUSTOMER_BOX_MIN_PRICE) { setFormFeedback(form,"Customer boxes must be at least " + money.format(CUSTOMER_BOX_MIN_PRICE) + " each.","error"); return; }
        if (!line.strain || !Number.isSafeInteger(Number(line.boxes)) || Number(line.boxes) < 1 || line.unitPrice === "" || cents === null) { setFormFeedback(form, "Complete every strain row with whole boxes and a valid sale price.", "error"); return; }
        totalCents += cents;
        if (totalCents > MAX_MONEY_CENTS) { setFormFeedback(form, "This sale total is too large.", "error"); return; }
      }
      try {
        if (harvestBoxEntry()) { const shortage = harvestSaleShortage(lines); if (shortage) throw Error(shortage); }
        else allocateSaleLines(lines, stockForEntry());
      }
      catch (error) { setFormFeedback(form, error.message, "error"); return; }
      if (!lines.length || lines.length > 100) { setFormFeedback(form, "Add between 1 and 100 strain rows.", "error"); return; }
      const order = selectedSaleOrder(), orderError = validateSaleOrder(order,"box",memberPurchase,form.seller.value,lines.reduce((sum,line) => sum + Number(line.boxes),0));
      if (orderError) { setFormFeedback(form,orderError,"error"); return; }
      let timestamp;
      try { timestamp = entryTimestamp(form); }
      catch (error) { setFormFeedback(form,error.message,"error"); revealDateError(form.date); return; }
      pendingSale = { timestamp: timestamp, seller: form.seller.value, reference: form.reference.value, requestId: crypto.randomUUID(), lines: lines.map(function (line) { return Object.assign({}, line, { boxes: Number(line.boxes), unitPrice: Number(line.unitPrice) }); }) };
      if (order) pendingSale.orderId = order.id;
      if (state.capabilities.boxSplitVersion === 2) pendingSale.splitVersion = 2;
      if (harvestStockEnabled()) pendingSale.harvestStock = true;
      if (memberPurchase) { pendingSale.memberPurchase = true; pendingSale.memberOwnStock = true; }
      try {
        const serialized = JSON.stringify(pendingSale);
        sessionStorage.setItem("ct_pending_sale", serialized);
        if (sessionStorage.getItem("ct_pending_sale") !== serialized) throw new Error("Retry storage unavailable");
      } catch (_) { pendingSale = null; setFormFeedback(form, "This tab cannot keep a safe retry record. Enable browser storage before saving.", "error"); return; }
    }
    const record = pendingSale;
    const legacyOwn = record.ownGrow && !record.ownBatch;
    const generation = sessionGeneration;
    form.dataset.memberChosen = "true";
    restoredPendingSale = true;
    lockSaleDraft(true);
    let saved;
    const boxes = record.lines.reduce(function (sum, line) { return sum + line.boxes; }, 0);
    const ok = await mutateWith(async function () {
      try {
        if (!legacyOwn) {
          const submitted = Object.assign({}, record); delete submitted.ownBatch;
          saved = await request("addSaleBatch", { record: submitted });
        } else {
          saved = await request("bootstrap", { allowCached: false });
          if (!saved.data.sales.some(row => row.reference === ownReference(record))) {
            record.checkedMissing = true;
            sessionStorage.setItem("ct_pending_sale", JSON.stringify(record));
            const error = new Error("This entry is not in the current ledger. Check History before clearing it or entering it again.");
            error.unconfirmedSave = true;
            throw error;
          }
        }
        return saved;
      }
      catch (error) { if (!legacyOwn && !error.unconfirmedSave && !/access code denied/i.test(error.message) && generation === sessionGeneration) clearPendingSale(); throw error; }
    }, (record.ownGrow ? "Saved kept boxes: " : record.memberPurchase === true ? "Saved member purchase: " : "Saved one sale: ") + quantity(boxes, "box", "boxes") + ". Stock and payouts are updated.", form);
    if (ok && clearPendingSale()) {
      if (record.orderId) ordersTracker?.clearSelection();
      resetEntryForm(form, record);
      showSaleReceipt(record, saved.data);
    } else if (generation === sessionGeneration) lockSaleDraft(!!pendingSale);
  });
  $("#correctionForm").addEventListener("submit", async function (event) {
    event.preventDefault();
    const form = event.currentTarget;
    if (form.recordType.value === "checkout") { await submitCheckoutCorrection(form); return; }
    if (form.recordType.value === "supply") syncSupplyPrice(form, true);
    const data = Object.fromEntries(new FormData(form));
    if (!String(data.reason || "").trim()) { toast("Add a short correction reason."); return; }
    const dateField = form.elements[data.recordType === "grow" ? "growDate" : data.recordType === "supply" ? "supplyDate" : "saleDate"];
    let timestamp;
    try { timestamp = trackerTime.fromField(dateField,dateField.dataset.originalTimestamp); }
    catch (error) { correctionFeedback(error.message); revealDateError(dateField); return; }
    if (data.recordType === "grow") {
      const trimmings = num(data.growTrimmings);
      if (!Number.isInteger(trimmings) || trimmings < 1) { toast("Enter a whole number of trimmings."); return; }
      const ok = await mutate("updateGrow", { id: data.recordId, reason: data.reason, record: { timestamp: timestamp, grower: data.growGrower, strain: data.growStrain, trimmings: trimmings, unitPrice: num(data.growPrice), notes: data.growNotes } }, "Grow correction saved to the audit history.");
      if (ok) closeCorrection();
      return;
    }
    if (data.recordType === "supply") {
      const quantity = num(data.supplyQuantity);
      const original = state.supplies.find(row => String(row.id) === String(data.recordId));
      const item = isPaperItem(data.supplyItem) ? "Paper" : data.supplyItem;
      const unitCost = fixedPaperCost(item, original) ?? num(data.supplyUnitCost);
      if (!Number.isInteger(quantity) || quantity < 1) { toast("Supply quantity must be a whole number."); return; }
      if (unitCost < 0) { toast("Supply cost cannot be negative."); return; }
      if (!confirm("Save this supply correction? Changing who paid or the amount will reopen its reimbursement.")) return;
      const ok = await mutate("updateSupply", { id: data.recordId, reason: data.reason, record: { timestamp: timestamp, buyer: data.supplyBuyer, item: item, quantity: quantity, unitCost: unitCost, notes: data.supplyNotes } }, "Supply correction saved to the audit history.");
      if (ok) closeCorrection();
      return;
    }
    const boxes = num(data.saleBoxes);
    if (!Number.isInteger(boxes) || boxes < 1) { toast("Sales must use whole boxes."); return; }
    const memberPurchase = form.saleMemberPurchase.checked;
    if (form.dataset.ownGrow === "true" && (memberPurchase || num(data.salePrice) !== OWN_BOX_PRICE || data.saleSeller !== data.saleGrower)) { toast("Own-grown boxes stay at $2,000, with the same person as grower and seller."); return; }
    if (memberPurchase && !state.capabilities.memberPurchase) { toast("Refresh before correcting a member purchase."); return; }
    if (!confirm("Save this correction? Affected payouts will reopen for manager confirmation.")) return;
    const ok = await mutate("updateSale", { id: data.recordId, reason: data.reason, record: { timestamp: timestamp, seller: data.saleSeller, grower: data.saleGrower, strain: data.saleStrain, boxes: boxes, unitPrice: num(data.salePrice), reference: data.saleReference, memberPurchase: memberPurchase } }, "Sale correction saved. Any affected payouts were reopened.");
    if (ok) closeCorrection();
  });
  $("#pricingForm").addEventListener("submit", async function (event) {
    event.preventDefault(); const form = event.currentTarget;
    if (!state.adminCode) { openAdmin(); return; }
    if (!state.capabilities?.pricingSettings) { setFormFeedback(form,"Refresh to connect pricing settings.","error"); return; }
    const value = Number(form.elements.customerRosinPrice.value), cents = previewTotalCents(10,value);
    if (cents === null || value < 400) { setFormFeedback(form,"Customer price must be at least $400 per rosin, with no more than two decimal places.","error"); return; }
    const ok = await mutate("updatePricing",{customerRosinPrice:value},"Customer price updated for new sales. Recorded sales keep their prices.",form);
    if (ok) { delete form.dataset.draftEdited; renderSettings(); }
  });
  $("#memberForm").addEventListener("submit", async function (event) {
    event.preventDefault();
    const form = event.currentTarget;
    const name = String(new FormData(form).get("name") || "").trim();
    if (await mutate("upsertConfig", { kind: "member", name: name }, name + " added to the roster.")) form.reset();
  });
  $("#strainForm").addEventListener("submit", async function (event) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = Object.fromEntries(new FormData(form));
    const name = String(data.name || "").trim();
    if (await mutate("upsertConfig", { kind: "strain", name: name, price: num(data.price) }, name + " added to the product list.")) form.reset();
  });
  document.addEventListener("click", async function (event) {
    const statementLink = event.target.closest("[data-view-statement]");
    if (statementLink) { event.preventDefault?.(); openMemberStatement(statementLink.dataset.viewStatement); return; }
    const visibilityButton = event.target.closest("[data-password-toggle]");
    if (visibilityButton) {
      const input = document.getElementById(visibilityButton.dataset.passwordToggle);
      const visible = input.type === "password";
      input.type = visible ? "text" : "password";
      visibilityButton.textContent = visible ? "Hide" : "Show";
      visibilityButton.setAttribute("aria-pressed", String(visible));
      visibilityButton.setAttribute("aria-label", (visible ? "Hide " : "Show ") + visibilityButton.dataset.passwordLabel);
      return;
    }
    const productButton = event.target.closest("[data-sale-product]");
    if (productButton) { chooseSaleProduct(productButton.dataset.saleProduct); return; }
    const stockButton = event.target.closest("[data-box-stock-mode]");
    if (stockButton) {
      chooseBoxStockMode(stockButton.dataset.boxStockMode); return;
    }
    const growButton = event.target.closest("[data-grow-mode]");
    if (growButton) { chooseGrowMode(growButton.dataset.growMode); return; }
    const paperButton = event.target.closest("[data-supply-paper]");
    if (paperButton) {
      if (state.busy) return;
      const form = $("#supplyForm");
      form.item.value = "Paper";
      setFormFeedback(form, "");
      updateSupplyPreview();
      form.quantity.focus();
      form.quantity.select();
      return;
    }
    const harvestShortcut = event.target.closest("[data-after-grow]");
    if (harvestShortcut) {
      if (state.busy) return;
      if (harvestStockEnabled()) { showView("sales"); return; }
      if (rosinTracker?.pressStock(harvestShortcut.dataset.grower, harvestShortcut.dataset.strain, Number(harvestShortcut.dataset.pressQuantity))) {
        growMode = "press";
        updateGrowMode();
        showView("intake");
        $("#rosinPressForm").elements.quantity.focus();
      } else {
        if (growPressPending()) { updateGrowMode(); showView("intake"); }
        toast("Refresh and check the stock or unfinished entry before pressing this harvest.");
      }
      return;
    }
    const viewButton = event.target.closest("[data-view], [data-go]");
    if (viewButton) {
      showView(viewButton.dataset.view || viewButton.dataset.go);
    }
    const actionElement = event.target.closest("[data-action]");
    const action = actionElement && actionElement.dataset.action;
    if (action === "refresh") { try { await loadData(true); } catch (_) {} }
    if (action === "sign-out") lockTracker();
    if (action === "admin-lock") { closeCorrection(); lockAdmin("Manager controls locked."); showView("dashboard"); }
    if (action === "close-correction") closeCorrection();
    if (action === "rollover-week") {
      const suggested = "Week of " + trackerTime.weekDate();
      const label = prompt("Name the new tracking week. Shelf trimmings, supply costs, and unpaid balances will carry forward.", suggested);
      if (label && confirm("Close " + (state.activeWeek ? state.activeWeek.label : "the current week") + " and start " + label + "? No inventory or payout history will be deleted.")) {
        await mutate("rolloverWeek", { label: label }, "New tracking week started. Stock, supply costs, and balances carried forward.");
      }
    }
    if (action === "settle-selected") await markSelectedPaid();
    const payMember = event.target.closest("[data-pay-member]");
    if (payMember) await markMemberPaid(payMember.dataset.payMember);
    const selectAllPayouts = event.target.closest("[data-select-all-payouts]");
    if (selectAllPayouts) {
      $$('[data-payout-select]').forEach(function (input) { input.checked = selectAllPayouts.checked; });
      updatePayoutSelection();
    }
    const selectMember = event.target.closest("[data-select-member]");
    if (selectMember) {
      $$('[data-payout-select]').forEach(function (input) {
        if (input.dataset.payoutMember === selectMember.dataset.selectMember) input.checked = selectMember.checked;
      });
      updatePayoutSelection();
    }
    if (event.target.closest("[data-payout-select]")) updatePayoutSelection();
    const settle = event.target.closest("[data-settle]");
    if (settle && state.adminCode) {
      const settleAction = settle.dataset.role === "supply" ? "settleSupply" : "settleSale";
      await mutate(settleAction, { id: settle.dataset.settle, role: settle.dataset.role }, settle.dataset.role === "supply" ? "Supply reimbursement marked paid." : "Payout status updated.");
    }
    const editGrow = event.target.closest("[data-edit-grow]");
    if (editGrow) openCorrection("grow", editGrow.dataset.editGrow);
    const editCheckout = event.target.closest("[data-edit-sale-group]");
    if (editCheckout) { openCheckoutCorrection(editCheckout.dataset.editSaleGroup); return; }
    const checkCheckout = event.target.closest("[data-check-sale-correction]");
    if (checkCheckout && pendingCheckoutCorrection) { openCheckoutCorrection(pendingCheckoutCorrection.payload.id); return; }
    const editSale = event.target.closest("[data-edit-sale]");
    if (editSale) openCorrection("sale", editSale.dataset.editSale);
    const editSupply = event.target.closest("[data-edit-supply]");
    if (editSupply) openCorrection("supply", editSupply.dataset.editSupply);
    const voidPress = event.target.closest("[data-void-press]");
    if (voidPress && state.adminCode && !state.busy && !harvestStockEnabled()) {
      const press = (state.rosinPresses || []).find(row => row.id === voidPress.dataset.voidPress);
      if (press) {
        const reason = prompt("Why undo " + quantity(press.quantity, "rosin", "rosin") + " from " + press.grower + "’s " + press.strain + " press? This returns its raw bags to stock.");
        if (reason?.trim()) await mutate("deleteRosinPress", {id: press.id, reason: reason.trim()}, "Press undone. Its bags are available again.");
      }
    }
    const deleteGrow = event.target.closest("[data-delete-grow]");
    if (deleteGrow && state.adminCode) {
      const row = state.grows.find(function (grow) { return String(grow.id) === String(deleteGrow.dataset.deleteGrow); });
      const reason = prompt("Why should this grow be deleted? The reason will stay in the audit history.");
      if (reason && confirm("Delete " + (row ? row.grower + "'s " + row.strain + " grow" : "this grow") + "? Its stock will be removed. The deletion will be blocked if recorded sales need that stock.")) {
        await mutate("deleteGrow", { id: deleteGrow.dataset.deleteGrow, reason: reason }, "Mistaken grow removed. The deletion remains in the audit history.");
      }
    }
    const deleteSale = event.target.closest("[data-delete-sale]");
    if (deleteSale && state.adminCode) {
      const row = state.sales.find(function (sale) { return String(sale.id) === String(deleteSale.dataset.deleteSale); });
      const whole = row?.harvestStock === true;
      const group = whole ? groupedSales(state.sales.filter(sale => sale.harvestStock === true && sale.saleGroupId === row.saleGroupId))[0] : row;
      const reason = prompt(whole ? "Why should this whole sale be voided? All its grower allocations and payouts will be removed. The reason stays in History." : "Why should this sale and payout be deleted? The reason will stay in the audit history.");
      const message = whole ? "Void the whole " + saleQuantity(group) + " sale for " + money.format(group.gross) + "? All of its payouts will be removed and its bags returned to stock." : "Delete " + (row ? row.seller + "'s " + money.format(row.gross) + " sale and its payout" : "this sale and payout") + "? This returns the " + (row?.product === "rosin" ? "finished rosin" : "box stock") + " to inventory.";
      if (reason && confirm(message)) {
        await mutate("deleteSale", { id: deleteSale.dataset.deleteSale, reason: reason }, whole ? "Whole sale voided. Bags returned and payouts removed." : "Mistaken sale and payout removed. Inventory and totals were restored.");
      }
    }
    const deleteSupply = event.target.closest("[data-delete-supply]");
    if (deleteSupply && state.adminCode) {
      const row = state.supplies.find(function (supply) { return String(supply.id) === String(deleteSupply.dataset.deleteSupply); });
      const reason = prompt("Why should this supply purchase be deleted? The reason will stay in the audit history.");
      if (reason && confirm("Delete " + (row ? row.item + " for " + money.format(num(row.total || num(row.quantity) * num(row.unitCost))) : "this supply purchase") + "? It will stop affecting supply recovery and reimbursements.")) {
        await mutate("deleteSupply", { id: deleteSupply.dataset.deleteSupply, reason: reason }, "Mistaken supply purchase removed from active totals and reimbursement balances.");
      }
    }
    const reopenPayout = event.target.closest("[data-reopen-payout]");
    if (reopenPayout && state.adminCode) {
      const row = state.sales.find(function (sale) { return String(sale.id) === String(reopenPayout.dataset.reopenPayout); });
      const role = reopenPayout.dataset.role;
      const person = row ? (role === "grower" ? row.grower : row.seller) : role;
      const reason = prompt("Why should " + person + "'s payout be marked unpaid again? The reason will stay in the audit history.");
      if (reason && confirm("Reopen " + person + "'s payout? It will return to the amount-due totals and Manager payout queue.")) {
        await mutate("reopenPayout", { id: reopenPayout.dataset.reopenPayout, role: role, reason: reason }, person + "'s payout was reopened.");
      }
    }
    const removeMemberElement = event.target.closest("[data-remove-member]");
    const removeMember = removeMemberElement && removeMemberElement.dataset.removeMember;
    if (removeMember && confirm("Remove " + removeMember + " from future forms? Existing records stay intact.")) await mutate("removeConfig", { kind: "member", name: removeMember }, "Member removed.");
    const removeStrainElement = event.target.closest("[data-remove-strain]");
    const removeStrain = removeStrainElement && removeStrainElement.dataset.removeStrain;
    if (removeStrain && confirm("Remove " + removeStrain + " from future forms? Existing records stay intact.")) await mutate("removeConfig", { kind: "strain", name: removeStrain }, "Strain removed.");
    const exportElement = event.target.closest("[data-export]");
    if (exportElement) exportData(exportElement.dataset.export);
  });
  $("[data-add-sale-line]").addEventListener("click", function () {
    if ((state.busy && !state.refreshing) || pendingSale || $("#saleLines").children.length >= 100) return;
    addSaleLine({}, true);
    updateSalePreview();
  });
  $("#saleLines").addEventListener("click", function (event) {
    const button = event.target.closest("[data-remove-sale-line]");
    if (!button || (state.busy && !state.refreshing) || pendingSale || $("#saleLines").children.length < 2) return;
    button.closest(".sale-line").remove();
    updateSaleLineLabels();
    updateSalePreview();
    $("[data-add-sale-line]").focus();
  });
  $("#saleLines").addEventListener("change", function (event) {
    if (event.target.matches("[data-line-strain]")) {
      const line = event.target.closest(".sale-line");
      refreshGrowers(line, []);
      updateSaleLineLabels();
      fillRememberedSalePrice(line);
    }
    updateSalePreview();
  });
  $("[data-strains]").addEventListener("change", function (event) {
    $("#growForm").price.value = event.target.selectedOptions[0] && event.target.selectedOptions[0].dataset.price || "";
  });
  $("[data-dismiss-own]").addEventListener("click", function () {
    if (state.busy || !pendingSale?.ownGrow || !pendingSale.checkedMissing) return;
    if (!confirm("Clear this unconfirmed entry? Check History before recording these boxes again.")) return;
    if (!clearPendingSale()) return;
    resetEntryForm($("#saleForm"));
    setFormFeedback($("#saleForm"), "");
  });
  $("#saleForm").addEventListener("input", function (event) { if (event.target.matches("[data-line-price]")) event.target.dataset.suggested = "false"; this.dataset.draftEdited = "true"; $("#saleReceipt").hidden = true; updateSalePreview(); });
  $("#saleForm").addEventListener("change", function (event) {
    if (event.target.matches("[data-box-member-preferred]")) chooseBoxGrowers($$("[data-box-member-preferred]:checked").map(input => input.value));
    if (event.target.name === "entryKind" && event.target.value !== "member" && !pendingSale) { boxStockMode = "auto"; boxChosenGrowers = []; }
    if (event.target.name === "entryKind" && ownGrowActive() && saleLineValues().length > 1) {
      if (!confirm("Keep one strain at a time. Remove the extra strain rows?")) {
        this.elements.entryKind.value = this.dataset.previousKind || "customer";
      } else {
        $$(".sale-line", $("#saleLines")).slice(1).forEach(line => line.remove());
        updateSaleLineLabels();
      }
    }
    if (event.target.name === "entryKind" || (event.target.name === "seller" && (ownGrowActive() || memberPurchaseActive()))) {
      $$(".sale-line", $("#saleLines")).forEach(function (line) {
        const strain = $("[data-line-strain]", line).value;
        refreshSaleLine(line, harvestBoxEntry() || saleStockTotals(stockForEntry()).has(strain) ? strain : "");
      });
      updateSalePurchaseMode();
    }
    updateSalePreview();
  });
  $("#correctionForm").saleMemberPurchase.addEventListener("change", updateCorrectionPurchaseMode);
  $("#correctionForm").checkoutKind.addEventListener("change", updateCheckoutPreview);
  $("#correctionForm").checkoutPrice.addEventListener("input", updateCheckoutPreview);
  $("#correctionForm").supplyItem.addEventListener("input", function () { syncSupplyPrice($("#correctionForm"), true); });
  $("#correctionForm").supplyItem.addEventListener("change", function () { syncSupplyPrice($("#correctionForm"), true); });
  $("#supplyForm").addEventListener("input", updateSupplyPreview);
  $("#supplyForm").addEventListener("change", updateSupplyPreview);
  $("#growForm").addEventListener("input", function () {
    $("[data-after-grow]").hidden = true;
    updateGrowPreview();
  });
  $("[data-session-member]").addEventListener("change", function (event) {
    chooseHomeMember(event.target.value);
  });
  [["growForm", "grower"], ["supplyForm", "buyer"], ["saleForm", "seller"]].forEach(function (pair) {
    const form = $("#" + pair[0]);
    form.elements[pair[1]].addEventListener("change", function () { form.dataset.memberChosen = "true"; });
    form.date.addEventListener("input", function () { form.dataset.dateEdited = "true"; });
    form.addEventListener("input", function () {
      const notice = $("[data-form-feedback]", form);
      if (notice.dataset.kind === "success") setFormFeedback(form, "");
    });
    form.addEventListener("invalid", function (event) {
      const details = event.target.closest("details");
      if (details) details.open = true;
      const label = event.target.closest("label");
      const fieldName = label && $("span", label);
      setFormFeedback(form, (fieldName ? fieldName.textContent + ": " : "") + event.target.validationMessage, "error");
    }, true);
  });
  $("#ledgerSearch").addEventListener("input", renderLedger);
  $("#managerSaleSearch").addEventListener("input", renderManagerSales);
  $("#pricingForm").addEventListener("input",function () { this.dataset.draftEdited = "true"; updatePricingPreview(); });
  $("#ledgerType").addEventListener("change", renderLedger);
  $("#ledgerWeek").addEventListener("change", renderLedger);
  $("[data-access-dialog]").addEventListener("cancel", function (event) { event.preventDefault(); });
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden && state.accessCode && hasSnapshot && !state.busy && Date.now() - lastSyncedAt > 60000) loadData().catch(function () {});
  });

  rosinTracker = window.createRosinTracker({
    request, mutateWith, getState: () => state, esc, money, quantity, nowInput, toast, paymentReminder,
    onPendingChange: updateSaveAvailability,
    showOrderImpact, orderReceipt, getSelectedOrder: selectedSaleOrder, validateOrder: validateSaleOrder, onSaleSaved: record => { if (record.orderId) ordersTracker?.clearSelection(); },
    canWrite: () => Boolean(state.accessCode && !state.busy && snapshotConfirmed && state.capabilities?.rosin && !pendingSale)
  });
  if (window.createOrdersTracker) ordersTracker = window.createOrdersTracker({
    getState: () => state, canWrite: () => Boolean(state.accessCode && !state.busy && snapshotConfirmed),
    request, mutateWith, startSale: startOrderSale, stockPlan, esc, toast,
    discardPickup: () => {
      if (pendingSale || rosinTracker.pending()) { toast("Check the unfinished save first."); return false; }
      if (saleProduct === "rosin") rosinTracker.discardPickup();
      else { resetEntryForm($("#saleForm")); setFormFeedback($("#saleForm"),""); }
      return true;
    },
    onUnlink: () => { updateSalePurchaseMode(); updateSalePreview(); rosinTracker.render(); updateSaleProduct(); }
  });
  addSaleLine();
  renderWaveDetails();
  setCurrentDate($("#growForm").date);
  setCurrentDate($("#supplyForm").date);
  setCurrentDate($("#saleForm").date);
  const initialView = location.hash.slice(1);
  let requestedView = $$("[data-view]").some(function (button) { return button.dataset.view === initialView; }) ? initialView : "dashboard";
  if (["dashboard", "intake", "sales"].includes(requestedView)) {
    if (pendingSale) requestedView = "sales";
    else if (growPressPending()) requestedView = "intake";
    else if (rosinTracker.pending()) requestedView = "sales";
  }
  if (requestedView === "manager" && !state.accessCode) {
    state.pendingView = "manager";
    showView("dashboard", false);
  } else showView(requestedView, Boolean(initialView && initialView !== requestedView));
  if (state.accessCode) {
    restoreSnapshot();
    loadData().catch(function () {});
  }
  else openAccess(config.API_URL ? "" : "The sheet connection is being finished. The interface is ready.");
})();
