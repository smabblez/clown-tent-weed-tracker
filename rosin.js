(() => {
  "use strict";
  window.createRosinTracker = function createRosinTracker(deps) {
    const { request, mutateWith, getState, canWrite, esc, money, nowInput, paymentReminder } = deps;
    const trackerTime = window.TrackerTime;
    const $ = (selector, root = document) => root.querySelector(selector);
    const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
    const pressForm = $("#rosinPressForm"), saleForm = $("#rosinSaleForm");
    const forms = [pressForm, saleForm];
    const KEY = "ct_pending_rosin_v1", MEMBER_PRICE = 400, CUSTOMER_PRICE = 650, CUSTOMER_MIN_PRICE = 400;
    const MAX_CENTS = Math.floor(Number.MAX_SAFE_INTEGER / 100);
    const config = window.TRACKER_CONFIG || {};
    let generation = 0, saving = false, savedPending = null, storageError = "", customerPrice = String(CUSTOMER_PRICE), lastHomeMember = "";
    let stockMode = "auto", chosenGrowers = [];
    const integer = value => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : 0;
    const suggestedCustomerPrice = () => { const value = Number(getState().capabilities?.customerRosinPrice); return Number.isFinite(value) && value > 0 ? value : CUSTOMER_PRICE; };
    function validMoney(value, units = 1) {
      if (String(value).trim() === "") return null;
      const n = Number(value), cents = Math.round(n * 100);
      return Number.isFinite(n) && n > 0 && Math.abs(n * 100 - cents) < 0.00001 && Number.isSafeInteger(cents * units) && cents * units <= MAX_CENTS ? cents : null;
    }
    function feedback(form, message, kind = "error") {
      const node = $("[data-form-feedback]", form);
      node.textContent = message || ""; node.hidden = !message; node.dataset.kind = kind;
    }
    function validPending(value) {
      if (!value || !["pressRosin", "addRosinSale"].includes(value.action)) return false;
      const r = value.record;
      if (!r || typeof r.requestId !== "string" || !/^[a-f0-9-]{36}$/i.test(r.requestId) || !integer(r.quantity) || !Number.isFinite(Date.parse(r.timestamp))) return false;
      if (value.action === "pressRosin") return typeof r.strain === "string" && !!r.strain && (r.grower === undefined || typeof r.grower === "string");
      return (r.strain === undefined || typeof r.strain === "string") && typeof r.seller === "string" && !!r.seller && typeof r.memberPurchase === "boolean" && validMoney(r.unitPrice, r.quantity) !== null && (!r.memberPurchase || [300,MEMBER_PRICE].includes(r.unitPrice)) && (r.preferredGrowers === undefined || Array.isArray(r.preferredGrowers) && r.preferredGrowers.every(name => typeof name === "string"));
    }
    function readPending() {
      try {
        const raw = sessionStorage.getItem(KEY);
        if (!raw) return null;
        const saved = JSON.parse(raw);
        if (saved.api !== config.API_URL || saved.wave !== (config.WAVE_LABEL || "") || !validPending(saved.pending)) throw Error("Invalid pending entry");
        return saved.pending;
      } catch (_) { storageError = "An unfinished rosin entry could not be restored. Check History before entering it again."; return null; }
    }
    function persistPending(value) {
      const serialized = JSON.stringify({ api: config.API_URL, wave: config.WAVE_LABEL || "", pending: value });
      try {
        sessionStorage.setItem(KEY, serialized);
        if (sessionStorage.getItem(KEY) !== serialized) throw Error("Storage unavailable");
      } catch (_) { throw Error("This tab cannot keep a safe retry record. Enable browser storage before saving."); }
      savedPending = value;
      deps.onPendingChange?.();
    }
    function clearPending() {
      try { sessionStorage.removeItem(KEY); }
      catch (_) { storageError = "The entry was saved, but this tab could not clear its retry record. Reload before adding another entry."; return false; }
      savedPending = null; deps.onPendingChange?.(); return true;
    }
    savedPending = readPending();
    const pendingForm = () => savedPending && (savedPending.action === "pressRosin" ? pressForm : saleForm);
    const harvestEnabled = () => getState().capabilities?.harvestStock === true;
    const harvestSale = () => savedPending?.action === "addRosinSale" ? savedPending.record.harvestStock === true : harvestEnabled();
    function selectedGrowers() {
      if (!harvestSale() || saleForm.elements.mode.value !== "member") return undefined;
      if (savedPending?.action === "addRosinSale") return savedPending.record.preferredGrowers;
      if (stockMode === "my") return saleForm.elements.seller.value ? [saleForm.elements.seller.value] : [];
      return stockMode === "choose" ? chosenGrowers.slice() : undefined;
    }
    function harvestRows(strain) {
      const selected = selectedGrowers(), groups = new Map();
      const rows = selected === undefined ? getState().harvestStock || [] : (getState().harvestGrowerStock || []).filter(row => selected.includes(row.grower));
      rows.filter(row => !strain || row.strain === strain).forEach(row => groups.set(row.strain, (groups.get(row.strain) || 0) + Math.max(0, Number(row.bags) || 0)));
      return Array.from(groups, ([strain, bags]) => ({strain, bags}));
    }
    function selectionMessage() {
      const selected = selectedGrowers();
      return selected && !selected.length ? stockMode === "my" ? "Choose a buyer to use their harvest." : "Choose at least one grower, or use Oldest." : "";
    }
    function renderMemberStockChoice() {
      const visible = harvestSale() && saleForm.elements.mode.value === "member";
      $("[data-rosin-member-stock]").hidden = !visible;
      const selected = selectedGrowers();
      const mode = savedPending?.action === "addRosinSale" ? selected ? "choose" : "auto" : stockMode;
      $$("[data-rosin-stock-mode]").forEach(button => { button.setAttribute("aria-pressed", String(button.dataset.rosinStockMode === mode)); button.disabled = !!savedPending || saving; });
      $("[data-rosin-stock-selection]").textContent = mode === "my" ? saleForm.elements.seller.value ? "Only " + saleForm.elements.seller.value + "’s harvest." : "Choose a buyer first." : mode === "choose" ? "Only checked growers will supply this purchase." : "Uses the oldest available harvest.";
      const list = $("[data-rosin-member-growers]"); list.hidden = !visible || mode !== "choose";
      const growers = new Map();
      (getState().harvestGrowerStock || []).forEach(row => { if (row.bags > 0 && (!saleForm.elements.strain.value || row.strain === saleForm.elements.strain.value)) growers.set(row.grower, (growers.get(row.grower) || 0) + Number(row.bags)); });
      (selected || []).forEach(name => { if (!growers.has(name)) growers.set(name, 0); });
      list.innerHTML = Array.from(growers).sort((a,b) => a[0].localeCompare(b[0])).map(([name,bags]) => '<label><input type="checkbox" data-rosin-member-preferred value="' + esc(name) + '"' + ((selected || []).includes(name) ? ' checked' : '') + (savedPending || saving ? ' disabled' : '') + '><span>' + esc(name) + '<small>' + bags.toLocaleString("en-US") + ' bags in the ledger</small></span></label>').join("") || '<p>No unsold harvest recorded.</p>';
    }
    function availableBags(strain) { return harvestRows(strain).reduce((sum, row) => sum + Math.max(0, Number(row.bags) || 0), 0); }
    function stock(strain) { return (getState().rosinStock || []).filter(row => row.strain === strain); }
    function pressCapacity(strain, grower) { return stock(strain).filter(row => !grower || row.grower === grower).reduce((sum, row) => sum + Math.floor(Math.max(0, Number(row.bags) || 0) / 6), 0); }
    function saleStock(strain) { return strain ? stock(strain) : (getState().rosinStock || []); }
    function readyCount(strain) { return harvestSale() ? harvestRows(strain).reduce((sum, row) => sum + Math.floor(Math.max(0, Number(row.bags) || 0) / 6), 0) : saleStock(strain).reduce((sum, row) => sum + Math.max(0, Number(row.ready) || 0), 0); }
    function shortageMessage(strain, count) {
      if (!Number.isSafeInteger(count * 6)) return "Quantity is too large. Enter fewer rosin.";
      if (!strain) return "Ledger harvest could make up to " + readyCount("").toLocaleString("en-US") + " rosin. Each needs 6 bags of one strain. Log missing harvests in Grow.";
      const missing = count * 6 - availableBags(strain);
      const trimmings = Math.ceil(missing / 4);
      return missing > 0 ? trimmings + " more " + (trimmings === 1 ? "trimming" : "trimmings") + (strain ? " of " + strain : "") + " needed (" + missing + " bags short)." : "";
    }
    function options(select, values, placeholder, forced) {
      const current = forced === undefined ? select.value : forced;
      const names = Array.from(new Set(values.filter(Boolean)));
      if (forced && !names.includes(forced)) names.push(forced);
      select.innerHTML = '<option value="">' + esc(placeholder) + '</option>' + names.map(name => '<option value="' + esc(name) + '">' + esc(name) + '</option>').join("");
      select.value = names.includes(current) ? current : "";
    }
    function restoreFields() {
      if (!savedPending) return;
      const form = pendingForm(), r = savedPending.record;
      for (const name of ["quantity", "unitPrice", "reference"]) if (form.elements[name]) form.elements[name].value = r[name] === undefined ? "" : String(r[name]);
      setDateDisplay(form, trackerTime.input(r.timestamp) || String(r.timestamp).slice(0,16));
      form.dataset.dateEdited = "true";
      if (form === saleForm) {
        form.elements.mode.value = r.memberPurchase ? "member" : "customer";
        if (!r.memberPurchase && Number(r.unitPrice) !== suggestedCustomerPrice()) $("[data-rosin-price-details]").open = true;
      }
    }
    function renderChoices() {
      const state = getState(), pendingPress = savedPending?.action === "pressRosin" ? savedPending.record : null, pendingSale = savedPending?.action === "addRosinSale" ? savedPending.record : null;
      const rows = state.rosinStock || [];
      options(pressForm.elements.strain, rows.filter(row => Number(row.bags) > 0).map(row => row.strain), "Choose a strain", pendingPress?.strain);
      const eligiblePressStrains = Array.from(new Set(rows.filter(row => Number(row.bags) >= 6).map(row => row.strain)));
      if (!pendingPress && !pressForm.elements.strain.value && eligiblePressStrains.length === 1) pressForm.elements.strain.value = eligiblePressStrains[0];
      const saleRows = harvestSale() ? harvestRows().filter(row => Number(row.bags) > 0) : rows.filter(row => Number(row.ready) > 0);
      options(saleForm.elements.strain, saleRows.map(row => row.strain), harvestSale() ? "Any strain" : "Any ready rosin", pendingSale ? pendingSale.strain || "" : harvestSale() ? saleForm.elements.strain.value || undefined : undefined);
      options(pressForm.elements.grower, stock(pressForm.elements.strain.value).filter(row => Number(row.bags) > 0).map(row => row.grower), "Use available growers", pendingPress?.grower);
      options(saleForm.elements.seller, state.members || [], "Choose a member", pendingSale?.seller);
      if (!pendingSale && !deps.getSelectedOrder?.() && (state.memberName !== lastHomeMember || !saleForm.elements.seller.value && !saleForm.dataset.memberChosen) && (state.members || []).includes(state.memberName)) saleForm.elements.seller.value = state.memberName;
      lastHomeMember = state.memberName || "";
      const selected = pendingSale?.preferredGrowers || $$("[data-rosin-preferred]:checked", saleForm).map(node => node.value);
      const eligible = saleStock(saleForm.elements.strain.value).filter(row => Number(row.ready) > 0);
      const growers = new Map();
      eligible.forEach(row => growers.set(row.grower, (growers.get(row.grower) || 0) + Number(row.ready)));
      if (pendingSale) selected.forEach(name => { if (!growers.has(name)) growers.set(name, 0); });
      $("[data-rosin-growers]", saleForm).innerHTML = growers.size ? Array.from(growers, ([name, ready]) => '<label><input type="checkbox" data-rosin-preferred value="' + esc(name) + '"' + (selected.includes(name) ? " checked" : "") + '><span>' + esc(name) + '<small>' + ready + ' ready</small></span></label>').join("") : '<p class="entry-hint">Choose a strain with finished rosin.</p>';
      $("[data-rosin-growers]", saleForm).hidden = harvestSale() || saleForm.elements.mode.value !== "member" && !pendingSale;
      renderMemberStockChoice();
      if (!pendingPress && !pressForm.dataset.quantityEdited) pressForm.elements.quantity.value = pressCapacity(pressForm.elements.strain.value, pressForm.elements.grower.value) || "";
    }
    function updatePreviews() {
      const press = pressForm.elements, sale = saleForm.elements, capacity = pressCapacity(press.strain.value, press.grower.value), units = integer(press.quantity.value);
      if (!savedPending && !saleForm.dataset.customerPriceEdited && !saleForm.dataset.draftEdited) { customerPrice = String(suggestedCustomerPrice()); if (sale.mode.value === "customer") sale.unitPrice.value = customerPrice; }
      const rawRows = stock(press.strain.value).filter(row => !press.grower.value || row.grower === press.grower.value);
      const raw = rawRows.reduce((sum, row) => sum + Math.max(0, Number(row.bags) || 0), 0);
      const loose = rawRows.reduce((sum, row) => sum + Math.max(0, Number(row.bags) || 0) % 6, 0);
      $("[data-rosin-press-preview]").textContent = !press.strain.value ? "Choose a strain to see how much you can press." : capacity + " rosin can be pressed from " + raw + " raw bags. " + (units && units <= capacity ? "This uses " + units*6 + " bags and leaves " + (raw-units*6) + "." : loose + " loose bags stay with their growers.");
      const member = sale.mode.value === "member", count = integer(sale.quantity.value), ready = readyCount(sale.strain.value);
      sale.unitPrice.readOnly = member;
      sale.unitPrice.min = savedPending ? "0.01" : String(CUSTOMER_MIN_PRICE);
      if (member && !savedPending) sale.unitPrice.value = String(MEMBER_PRICE);
      const cents = validMoney(sale.unitPrice.value, count || 1);
      $("[data-rosin-price-details]").hidden = member;
      $("[data-rosin-price-label]").textContent = savedPending ? "Recorded price per rosin" : member ? "Member price per rosin" : "Price per rosin · minimum $400";
      $("[data-rosin-price-display]").textContent = cents !== null ? money.format(cents / 100) + " per rosin" + (member ? " · no commission" : Number(sale.unitPrice.value) !== suggestedCustomerPrice() ? " · custom price" : "") : "Enter a price per rosin";
      $("[data-rosin-person-label]").textContent = member ? "Buyer" : "Seller";
      $("[data-rosin-member-note]").hidden = !member;
      $("[data-rosin-member-note]").textContent = harvestSale() ? "No seller commission. Growers are credited for the bags used. Any share from your own harvest is paid back to you separately." : "No seller commission. Grower payouts follow the stock used. Any grower share from a member's own stock is paid separately.";
      const stockHelp = $("[data-rosin-stock-help]");
      if (stockHelp) stockHelp.textContent = harvestSale() ? "Each rosin uses 6 bags of one strain. Growers are paid for the bags used." : member ? "Oldest finished stock is used first. Choose growers below to use their stock first." : "Oldest finished stock is used first.";
      $("[data-rosin-seller-label]").textContent = member ? "Seller commission · none" : "Seller · 15%";
      $("[data-rosin-gang-label]").textContent = member ? "Gang share · 30%" : "Gang share · 15%";
      $("[data-rosin-sale-stock]").textContent = harvestSale() ? count > ready ? shortageMessage(sale.strain.value, count) : availableBags(sale.strain.value).toLocaleString("en-US") + " bags in the ledger · enough for up to " + ready.toLocaleString("en-US") + " rosin" + (!ready ? ". Log missing harvests in Grow." : count ? ". Uses " + (count * 6).toLocaleString("en-US") + " bags." : "") : ready + " ready" + (sale.strain.value ? " · " + sale.strain.value : "") + (!ready ? ". Press raw bags before selling." : count > ready ? ". Enter a smaller quantity or press more stock." : "");
      $("[data-rosin-sale-stock]").classList.toggle("stock-shortage", harvestSale() && count > ready);
      if (selectionMessage()) $("[data-rosin-sale-stock]").textContent = selectionMessage();
      deps.showOrderImpact(saleForm, "rosin", savedPending || count > ready ? 0 : count);
      const gross = count && cents !== null ? count*cents : 0, grower = Math.round(gross*70/100), seller = member ? 0 : Math.round(gross*15/100);
      for (const [name, amount] of Object.entries({gross, grower, seller, gang:gross-grower-seller})) $("[data-rosin-" + name + "]").textContent = money.format(amount/100);
    }
    function availability() {
      const state = getState(), allowed = Boolean(canWrite() && state.capabilities?.rosin && !saving && !storageError);
      forms.forEach(form => {
        const ownPending = pendingForm() === form;
        const lock = !state.accessCode || saving || !!savedPending || !!storageError;
        $$("input,select,textarea,button[type=button]", form).forEach(field => { field.disabled = lock; });
        const button = $("button[type=submit]", form);
        let valid = true;
        if (!savedPending) {
          const f = form.elements, count = integer(f.quantity.value);
          valid = count > 0 && (form === pressForm ? !!f.strain.value && count <= pressCapacity(f.strain.value, f.grower.value) : !!f.seller.value && !selectionMessage() && count <= readyCount(f.strain.value) && validMoney(f.unitPrice.value, count) !== null && Number(f.unitPrice.value) >= CUSTOMER_MIN_PRICE && state.capabilities.customerRosinMinPrice === CUSTOMER_MIN_PRICE && (f.mode.value !== "member" || state.capabilities.memberRosinPrice === MEMBER_PRICE));
          const pickup = form === saleForm && deps.getSelectedOrder?.();
          if (pickup?.product === "rosin") {
            f.mode.disabled = true;
            if (pickup.memberPurchase) f.seller.disabled = true;
            if (deps.validateOrder(pickup, "rosin", f.mode.value === "member", f.seller.value, count)) valid = false;
          }
        }
        const missingHarvestApi = ownPending && savedPending.record.harvestStock === true && !harvestEnabled();
        const retiredPress = form === pressForm && harvestEnabled() && !ownPending;
        button.disabled = !allowed || !!savedPending && !ownPending || !valid || missingHarvestApi || retiredPress;
        button.textContent = saving && ownPending ? "Saving..." : ownPending ? "Check previous save" : form === pressForm ? "Save pressed rosin" : form.elements.mode.value === "member" ? "Save member purchase" : "Save rosin sale";
        const hint = $("[data-rosin-connection]", form);
        const message = storageError || (missingHarvestApi ? "Refresh to reconnect this saved sale before retrying. Its details are unchanged." : retiredPress ? "Harvests are ready to sell. No press entry is needed." : !state.capabilities?.rosin ? "Refresh to connect rosin stock and sales." : form === saleForm && !ownPending && (state.capabilities.customerRosinMinPrice !== CUSTOMER_MIN_PRICE || form.elements.mode.value === "member" && state.capabilities.memberRosinPrice !== MEMBER_PRICE) ? "Refresh to load current prices before saving. Members pay $400 per rosin." : form === saleForm && !ownPending && form.elements.mode.value !== "member" && Number(form.elements.unitPrice.value) < CUSTOMER_MIN_PRICE ? "Customer rosin must be at least $400 each." : savedPending && !ownPending ? "Check the unfinished rosin entry before starting another." : "");
        hint.textContent = message; hint.hidden = !message;
      });
    }
    function render() {
      if (!getState().accessCode) { availability(); return; }
      restoreFields(); renderChoices(); updatePreviews(); availability();
      if (savedPending && !saving) feedback(pendingForm(), "A previous save is unconfirmed. Check it below; the same entry will be retried safely.", "pending");
    }
    function setDateDisplay(form, value = nowInput()) {
      form.elements.date.value = value;
      trackerTime.bindInput(form.elements.date);
    }
    function timestamp(form) {
      if (form.dataset.dateEdited === "true") {
        try { return trackerTime.fromField(form.elements.date); }
        catch (error) {
          const details = form.elements.date.closest?.("details");
          if (details) details.open = true;
          form.elements.date.focus?.();
          throw error;
        }
      }
      const instant = new Date().toISOString();
      setDateDisplay(form, trackerTime.input(instant));
      return instant;
    }
    function newRecord(form) {
      const f = form.elements, count = integer(f.quantity.value);
      if (!count || form === pressForm && !f.strain.value) throw Error("Enter a whole number of rosin and choose a strain when pressing.");
      const record = { timestamp: timestamp(form), quantity:count, requestId:crypto.randomUUID() };
      if (f.strain.value) record.strain = f.strain.value;
      if (form === pressForm) {
        if (count > pressCapacity(record.strain, f.grower.value)) throw Error("There are not enough raw bags from eligible growers. Refresh and review the quantity.");
        if (f.grower.value) record.grower = f.grower.value;
      } else {
        if (getState().capabilities.customerRosinMinPrice !== CUSTOMER_MIN_PRICE) throw Error("Refresh to load current prices before saving.");
        if (!(getState().members || []).includes(f.seller.value)) throw Error("Choose a current member.");
        if (selectionMessage()) throw Error(selectionMessage());
        if (count > readyCount(record.strain)) throw Error(harvestSale() ? shortageMessage(record.strain, count) : "There is not enough finished rosin. Press more stock first.");
        if (harvestSale()) record.harvestStock = true;
        record.memberPurchase = f.mode.value === "member";
        if (record.memberPurchase && getState().capabilities.memberRosinPrice !== MEMBER_PRICE) throw Error("Refresh to load the member price before saving.");
        record.unitPrice = record.memberPurchase ? MEMBER_PRICE : Number(f.unitPrice.value);
        if (!record.memberPurchase && record.unitPrice < CUSTOMER_MIN_PRICE) throw Error("Customer rosin must be at least $400 each.");
        if (validMoney(record.unitPrice, count) === null) throw Error("Enter a positive price with no more than two decimal places.");
        record.seller = f.seller.value; record.reference = f.reference.value.trim();
        const preferred = harvestSale() ? selectedGrowers() || [] : record.memberPurchase ? $$("[data-rosin-preferred]:checked", form).map(node => node.value) : [];
        if (preferred.length) record.preferredGrowers = preferred;
        const order = deps.getSelectedOrder?.();
        if (order) {
          const error = deps.validateOrder?.(order,"rosin",record.memberPurchase,record.seller,count);
          if (error) throw Error(error);
          record.orderId = order.id;
        }
      }
      if (!Number.isFinite(Date.parse(record.timestamp))) throw Error("Enter a valid date and time.");
      return record;
    }
    function receipt(record, data) {
      const rows = (data.sales || []).filter(row => !row.deletedAt && row.product === "rosin" && row.requestId === record.requestId);
      const sum = field => rows.reduce((total, row) => total + Math.round(Number(row[field] || 0)*100), 0)/100;
      const node = $("[data-rosin-receipt]");
      if (!rows.length) { node.innerHTML = '<h3>Previous entry checked</h3><p>This entry has no active sales. Check History before entering it again.</p>'; node.hidden = false; return; }
      const growers = new Map(); rows.forEach(row => growers.set(row.grower, (growers.get(row.grower) || 0) + Math.round(Number(row.growerPayout || 0)*100)));
      const units = rows.every(row => row.harvestStock === true) ? rows.reduce((total, row) => total + Number(row.allocationBags || 0), 0) / 6 : rows.reduce((total,row) => total + Number(row.quantity || 0),0), members = Array.from(new Set(rows.map(row => row.seller)));
      node.innerHTML = '<h3>Rosin entry saved</h3><p>' + esc(units + ' rosin recorded' + (units !== record.quantity ? ' after corrections' : '')) + '</p><details class="form-details"><summary>See payout breakdown</summary><dl>' + Array.from(growers, ([name, cents]) => '<div><dt>' + esc(name) + ' · grower</dt><dd>' + money.format(cents/100) + '</dd></div>').join("") + '<div><dt>' + esc(members.join(", ")) + ' · seller commission</dt><dd>' + money.format(sum("sellerPayout")) + '</dd></div><div><dt>Gang share before supplies</dt><dd>' + money.format(sum("gangPayout")+sum("supplyDeduction")) + '</dd></div></dl></details>' + (rows.every(row => row.memberPurchase) ? '<p>Your personal resale profit is yours to keep.</p>' : '') +
        paymentReminder(sum("gross"), data.rosinSale?.replayed);
      if (record.orderId) node.querySelector("h3").insertAdjacentHTML("afterend", deps.orderReceipt(record, data));
      node.hidden = false;
      node.focus();
    }
    async function submit(form) {
      if (saving || !canWrite() || !getState().capabilities?.rosin || storageError) return;
      if (savedPending && pendingForm() !== form) return;
      if (savedPending?.record.harvestStock === true && !harvestEnabled() || form === pressForm && harvestEnabled() && !savedPending) { availability(); return; }
      try { if (!savedPending) persistPending({action:form === pressForm ? "pressRosin" : "addRosinSale", record:newRecord(form)}); }
      catch (error) { feedback(form,error.message); return; }
      const operation = savedPending, currentGeneration = generation;
      saving = true; availability();
      let result;
      const ok = await mutateWith(async () => {
        try { result = await request(operation.action, {record:operation.record}); return result; }
        catch (error) {
          if (currentGeneration === generation && !error.unconfirmedSave && !/access code denied|session has ended/i.test(error.message)) clearPending();
          throw error;
        }
      }, operation.action === "pressRosin" ? "Saved pressed rosin. Finished stock is ready to sell." : "Saved rosin entry. Stock and payouts are updated.", form);
      if (currentGeneration !== generation) return;
      saving = false;
      if (ok && clearPending()) {
        form.elements.quantity.value = "";
        if (form.elements.reference) form.elements.reference.value = "";
        delete form.dataset.dateEdited; setDateDisplay(form);
        form.dataset.quantityEdited = "true";
        $$("details", form).forEach(node => { node.open = false; });
        if (form === saleForm) {
          stockMode = "auto"; chosenGrowers = [];
          delete form.dataset.draftEdited; delete form.dataset.customerPriceEdited; customerPrice = String(suggestedCustomerPrice());
          form.elements.mode.value = "customer"; form.elements.unitPrice.value = customerPrice;
          if (operation.record.memberPurchase) form.elements.seller.value = getState().memberName || "";
          receipt(operation.record, result.data);
          deps.onSaleSaved?.(operation.record);
        }
      }
      render();
      if (savedPending || storageError) deps.onPendingChange?.();
    }
    forms.forEach(form => {
      setDateDisplay(form);
      form.addEventListener("submit", event => { event.preventDefault(); submit(form); });
      form.addEventListener("input", event => {
        if (savedPending || saving) return;
        if (form === saleForm) form.dataset.draftEdited = "true";
        if (event.target.name === "date") form.dataset.dateEdited = "true";
        if (event.target.name === "quantity") form.dataset.quantityEdited = "true";
        if (form === saleForm && event.target.name === "unitPrice" && form.elements.mode.value === "customer") { customerPrice = event.target.value; form.dataset.customerPriceEdited = "true"; }
        if ($("[data-form-feedback]", form).dataset.kind === "success") feedback(form, "");
        if (form === saleForm) $("[data-rosin-receipt]").hidden = true;
        updatePreviews(); availability();
      });
      form.addEventListener("invalid", event => { const details = event.target.closest("details"); if (details) details.open = true; }, true);
      form.addEventListener("change", event => {
        if (savedPending || saving) return;
        if (form === saleForm) form.dataset.draftEdited = "true";
        if (form === saleForm && event.target.name === "seller") form.dataset.memberChosen = "true";
        if (form === saleForm && event.target.name === "mode") { form.elements.unitPrice.value = form.elements.mode.value === "member" ? String(MEMBER_PRICE) : customerPrice; if (form.elements.mode.value !== "member") { stockMode = "auto"; chosenGrowers = []; } }
        if (form === saleForm && event.target.matches?.("[data-rosin-member-preferred]")) chosenGrowers = $$("[data-rosin-member-preferred]:checked", saleForm).map(input => input.value);
        if (form === pressForm && ["strain","grower"].includes(event.target.name)) delete form.dataset.quantityEdited;
        if (form === saleForm && event.target.name === "strain") $$("[data-rosin-preferred]", form).forEach(node => { node.checked = false; });
        render();
      });
    });
    $("[data-rosin-use-all]").addEventListener("click", () => { if (savedPending || saving) return; delete pressForm.dataset.quantityEdited; render(); });
    $("[data-rosin-ten]").addEventListener("click", () => { if (savedPending || saving) return; saleForm.dataset.draftEdited = "true"; saleForm.elements.quantity.value = "10"; updatePreviews(); availability(); });
    $$("[data-rosin-stock-mode]").forEach(button => button.addEventListener("click", () => { if (savedPending || saving || !harvestSale() || saleForm.elements.mode.value !== "member") return; stockMode = button.dataset.rosinStockMode; saleForm.dataset.draftEdited = "true"; render(); }));
    function reset() {
      generation++; saving = false; lastHomeMember = ""; customerPrice = String(suggestedCustomerPrice()); stockMode = "auto"; chosenGrowers = [];
      forms.forEach(form => { form.reset(); delete form.dataset.draftEdited; delete form.dataset.quantityEdited; delete form.dataset.dateEdited; delete form.dataset.customerPriceEdited; delete form.dataset.memberChosen; feedback(form, ""); $$("select", form).forEach(select => { if (select.name !== "mode") select.innerHTML = '<option value=""></option>'; }); setDateDisplay(form); });
      $("[data-rosin-growers]").replaceChildren(); $("[data-rosin-receipt]").replaceChildren(); $("[data-rosin-receipt]").hidden = true;
      $("[data-rosin-press-preview]").textContent = ""; $("[data-rosin-sale-stock]").textContent = "";
      for (const name of ["gross","grower","seller","gang"]) $("[data-rosin-" + name + "]").textContent = money.format(0);
      availability();
    }
    function pressStock(grower, strain, maxUnits) {
      if (savedPending || saving || storageError || getState().busy || !canWrite() || harvestEnabled()) return false;
      // A stale harvest shortcut must never fall back to another owner or strain.
      if (!grower || !strain || !stock(strain).some(row => row.grower === grower && Number(row.bags) >= 6)) return false;
      const available = pressCapacity(strain, grower);
      if (!available || maxUnits !== undefined && !integer(maxUnits)) return false;
      render(); pressForm.elements.strain.value = strain; renderChoices(); pressForm.elements.grower.value = grower;
      pressForm.elements.quantity.value = (maxUnits === undefined ? available : Math.min(available, integer(maxUnits))) || "";
      pressForm.dataset.quantityEdited = "true"; render();
      return true;
    }
    function inheritSaleContext(context) {
      if (savedPending || saving || storageError || saleForm.dataset.draftEdited || saleForm.dataset.customerPriceEdited || saleForm.dataset.dateEdited || saleForm.elements.quantity.value || saleForm.elements.reference.value || saleForm.elements.strain.value || $$("[data-rosin-preferred]:checked", saleForm).length) return false;
      const state = getState();
      saleForm.elements.mode.value = context.mode === "member" ? "member" : "customer";
      if ((state.members || []).includes(context.seller)) saleForm.elements.seller.value = context.seller;
      lastHomeMember = state.memberName || "";
      saleForm.elements.unitPrice.value = context.mode === "member" ? String(MEMBER_PRICE) : customerPrice;
      render();
      return true;
    }
    function discardPickup() {
      const form = saleForm;
      form.reset();
      form.elements.seller.value = getState().memberName || "";
      form.elements.quantity.value = ""; form.elements.reference.value = ""; form.elements.strain.value = "";
      stockMode = "auto"; chosenGrowers = []; customerPrice = String(suggestedCustomerPrice());
      for (const name of ["dateEdited","customerPriceEdited","draftEdited","quantityEdited","memberChosen"]) delete form.dataset[name];
      setDateDisplay(form);
      $$("details", form).forEach(node => { node.open = false; });
      feedback(form,"");
    }
    function startOrderSale(order, pickup) {
      if (savedPending || saving || storageError || !canWrite() || order.product !== "rosin" || order.status !== "open" || !integer(order.remainingQuantity)) return false;
      const f = saleForm.elements;
      if ((saleForm.dataset.draftEdited || f.quantity.value || f.reference.value) && !confirm("Replace the rosin draft with " + pickup + " rosin for " + order.customer + "?")) return false;
      f.mode.value = order.memberPurchase ? "member" : "customer";
      f.seller.value = order.memberPurchase ? order.customer : getState().memberName || "";
      stockMode = "auto"; chosenGrowers = []; f.strain.value = ""; f.quantity.value = String(pickup);
      customerPrice = String(suggestedCustomerPrice()); f.unitPrice.value = order.memberPurchase ? String(MEMBER_PRICE) : customerPrice;
      f.reference.value = ("Order: " + order.customer).slice(0,80); setDateDisplay(saleForm);
      delete saleForm.dataset.dateEdited; delete saleForm.dataset.customerPriceEdited;
      saleForm.dataset.draftEdited = "true"; saleForm.dataset.quantityEdited = "true"; saleForm.dataset.memberChosen = "true";
      feedback(saleForm,""); $("[data-rosin-receipt]").hidden = true; render(); return true;
    }
    return { render, reset, pressStock, inheritSaleContext, startOrderSale, discardPickup, pending:() => Boolean(savedPending || storageError), pendingState:() => ({ action:savedPending?.action || (storageError ? "unknown" : ""), saving, blocked:Boolean(savedPending || storageError) }) };
  };
})();
