(function () {
  "use strict";

  window.createOrdersTracker = function ({ getState, canWrite, request, mutateWith, startSale, stockPlan, onUnlink, esc, toast }) {
    const panel = document.querySelector("[data-orders-panel]");
    const find = selector => panel.querySelector(selector);
    const form = find("[data-order-form]");
    const fields = form.elements;
    const addButton = find("[data-order-new]");
    const home = document.querySelector("[data-orders-home]");
    const pendingKey = "ct_pending_order_v1";
    const count = new Intl.NumberFormat("en-US");
    let pending = null;
    let selectedId = "";
    let lastRoster = "";
    let lastList = "";
    let restored = false;
    let showAll = false;

    function units(n, product) {
      return count.format(n) + " " + (product === "rosin" ? "rosin" : n === 1 ? "box" : "boxes");
    }
    function orders() { return getState().orders || []; }
    const planViews = document.querySelectorAll("[data-stock-plan]");
    function renderPlan(plan) {
      for (const view of planViews) {
        view.hidden = !plan?.demand;
        if (view.hidden) { view.replaceChildren(); continue; }
        view.classList.toggle("stock-deficit", plan.short);
        view.innerHTML = '<div>Can make<strong>' + units(plan.capacity, "rosin") + '</strong></div>' +
          '<div>On order<strong>' + units(plan.demand, "rosin") + '</strong></div>' +
          '<div>After orders<strong>' + esc(plan.balanceText) + '</strong></div>' +
          (plan.boxWarning ? '<p>' + esc(plan.boxWarning) + '</p>' : '');
      }
    }
    function previewOrder() {
      const preview = find("[data-order-preview]");
      const quantity = Number(fields.quantity.value);
      const valid = !pending && Number.isSafeInteger(quantity * 10) && quantity > 0 && Number.isInteger(quantity);
      const plan = valid ? stockPlan(fields.product.value, quantity) : null;
      preview.classList.toggle("stock-shortage", !!plan?.short);
      preview.textContent = plan ? "Stock after this order would be " + plan.balanceText + ". " + plan.boxWarning :
        pending ? "Check the previous save before entering another order." :
        "Orders count toward demand. Log a sale when the order is picked up.";
    }
    function selectedOrder() {
      if (!selectedId) return null;
      return orders().find(order => order.id === selectedId) || {id:selectedId,status:"missing"};
    }
    function revealForm(show) {
      form.hidden = !show;
      addButton.setAttribute("aria-expanded", String(show));
      if (show) previewOrder();
      if (show && !pending) fields.kind.focus();
    }
    function formControls() {
      const isMember = fields.kind.value === "member";
      find("[data-order-member]").hidden = !isMember;
      find("[data-order-customer]").hidden = isMember;
      for (const name of ["kind","quantity","product","notes","customer","buyer"]) {
        fields[name].disabled = !!pending || (name === "customer" && isMember) || (name === "buyer" && !isMember);
      }
      fields.customer.required = !isMember;
      fields.buyer.required = isMember;
      const save = form.querySelector("button[type=submit]");
      save.disabled = !canWrite();
      save.textContent = pending ? "Check saved order" : "Save order";
    }
    function forgetRequest() {
      pending = null;
      try { sessionStorage.removeItem(pendingKey); } catch (_) {}
    }
    function restoreRequest() {
      if (restored) return;
      restored = true;
      try {
        const saved = JSON.parse(sessionStorage.getItem(pendingKey) || "null");
        if (saved && typeof saved.requestId === "string" && typeof saved.customer === "string" &&
            typeof saved.memberPurchase === "boolean" && ["box","rosin"].includes(saved.product) &&
            Number.isSafeInteger(saved.quantity) && saved.quantity > 0 && typeof saved.timestamp === "string") {
          pending = saved;
        }
      } catch (_) {}
      if (pending) {
        fields.kind.value = pending.memberPurchase ? "member" : "customer";
        (pending.memberPurchase ? fields.buyer : fields.customer).value = pending.customer;
        fields.product.value = pending.product;
        fields.quantity.value = String(pending.quantity);
        fields.notes.value = pending.notes || "";
        revealForm(true);
      }
    }
    function card(order) {
      const id = esc(order.id);
      const disabled = canWrite() ? "" : " disabled";
      const placed = window.TrackerTime.format(order.timestamp);
      const filled = count.format(order.fulfilledQuantity) + " of " + units(order.quantity, order.product) + " filled";
      return '<article class="order-item"><div class="order-item-head"><h3>' + esc(order.customer) +
        '</h3><strong>' + units(order.remainingQuantity, order.product) + ' left</strong></div><p class="order-meta">' +
        (order.memberPurchase ? 'Member' : 'Customer') + (placed ? ' · ' + esc(placed) : '') + ' · ' + filled + '</p>' +
        (order.notes ? '<p class="order-note">' + esc(order.notes) + '</p>' : '') +
        '<div class="order-actions"><button type="button" class="button secondary" data-order-fill="' + id + '"' + disabled + '>Fill order</button>' +
        '<button type="button" class="text-button" data-order-cancel="' + id + '"' + disabled + '>Cancel order</button></div></article>';
    }
    function render() {
      const state = getState();
      panel.hidden = !state.accessCode || state.capabilities?.pendingOrders !== true;
      renderPlan(panel.hidden ? null : stockPlan());
      if (panel.hidden) { if (home) home.textContent = "Rosin or boxes"; return; }
      const roster = JSON.stringify(state.members || []);
      if (lastRoster !== roster) {
        const previous = fields.buyer.value;
        fields.buyer.innerHTML = '<option value="">Choose a member</option>' + (state.members || []).map(name =>
          '<option value="' + esc(name) + '">' + esc(name) + '</option>').join("");
        fields.buyer.value = previous;
        lastRoster = roster;
      }
      restoreRequest();
      if (pending && orders().some(order => order.id === pending.requestId)) {
        forgetRequest(); form.reset(); revealForm(false);
      }
      addButton.disabled = !canWrite();
      formControls();
      if (!form.hidden) previewOrder();
      const open = orders().filter(order => order.status === "open");
      // A box equals ten rosin; the largest remaining orders are easy to find.
      const size = order => order.remainingQuantity * (order.product === "box" ? 10 : 1);
      open.sort((a,b) => size(b) - size(a) || String(a.timestamp).localeCompare(String(b.timestamp)));
      const outstanding = ["rosin","box"].map(product => {
        const n = open.reduce((sum,order) => sum + (order.product === product ? Number(order.remainingQuantity) : 0), 0);
        return n ? units(n,product) : "";
      }).filter(Boolean).join(" + ");
      const openLabel = count.format(open.length) + (open.length === 1 ? " pending order" : " pending orders");
      find("[data-orders-summary]").textContent = open.length ? openLabel + " · " + outstanding + " left to fill" : "No pending orders.";
      if (home) home.textContent = open.length ? openLabel + " · " + outstanding : "Rosin or boxes";
      const closed = orders().filter(order => order.status !== "open").sort((a,b) => String(b.timestamp).localeCompare(String(a.timestamp)));
      const listKey = JSON.stringify([open,closed,showAll,canWrite()]);
      if (listKey !== lastList) {
        const visible = showAll ? open : open.slice(0,3);
        find("[data-order-list]").innerHTML = visible.map(card).join("") + (open.length > 3 ?
          '<button type="button" class="text-button" data-order-more>' + (showAll ? 'Show fewer orders' : 'Show all ' + open.length + ' orders') + '</button>' : '');
        find("[data-order-history]").hidden = !closed.length;
        find("[data-order-closed]").innerHTML = closed.map(order => '<p><strong>' + esc(order.customer) + '</strong> · ' +
          count.format(order.fulfilledQuantity) + ' of ' + units(order.quantity,order.product) + ' filled · ' +
          (order.status === "complete" ? "Complete" : "Cancelled") + '</p>').join("");
        lastList = listKey;
      }
      const selected = selectedOrder();
      find("[data-order-selected]").hidden = !selected;
      if (selected) find("[data-order-selected-label]").textContent = selected.status === "open"
        ? "Filling " + selected.customer + "’s order · " + units(selected.remainingQuantity,selected.product) + " left"
        : "This order is no longer open. Switch to a regular sale to continue.";
      find("[data-order-unlink]").disabled = !canWrite();
    }
    function clearSelection() { selectedId = ""; render(); onUnlink(); }
    function reset() {
      // An uncertain create is retryable after the same tab signs back in.
      pending = null; selectedId = ""; lastList = ""; lastRoster = ""; restored = false; showAll = false;
      form.reset(); revealForm(false); panel.hidden = true;
      if (home) home.textContent = "Rosin or boxes";
    }
    fields.quantity.addEventListener("input", previewOrder);
    fields.product.addEventListener("change", previewOrder);
    fields.kind.addEventListener("change", formControls);
    addButton.addEventListener("click", () => revealForm(form.hidden));
    find("[data-order-dismiss]").addEventListener("click", () => revealForm(false));
    find("[data-order-unlink]").addEventListener("click", () => {
      if (canWrite()) { clearSelection(); toast("Switched to a regular sale."); }
    });
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (!canWrite()) return;
      if (!pending) {
        const member = fields.kind.value === "member";
        const customer = (member ? fields.buyer.value : fields.customer.value).trim();
        const quantity = Number(fields.quantity.value);
        if (!customer || !Number.isSafeInteger(quantity) || quantity < 1) { toast("Enter a name and a whole quantity."); return; }
        const record = {requestId:crypto.randomUUID(),timestamp:new Date().toISOString(),customer:customer,product:fields.product.value,
          quantity:quantity,memberPurchase:member,notes:fields.notes.value.trim()};
        try { sessionStorage.setItem(pendingKey, JSON.stringify(record)); }
        catch (_) { toast("This tab could not keep the order for a safe retry. Open the tracker in a new tab."); return; }
        pending = record;
      }
      const record = pending;
      await mutateWith(async () => {
        try { return await request("addOrder",{record:record}); }
        catch (error) { if (!error.unconfirmedSave && getState().accessCode) forgetRequest(); throw error; }
      }, "Order added.", form);
      render();
    });
    panel.addEventListener("click", async event => {
      if (event.target.closest("[data-order-more]")) { showAll = !showAll; render(); return; }
      const fill = event.target.closest("[data-order-fill]"), cancel = event.target.closest("[data-order-cancel]");
      if ((!fill && !cancel) || !canWrite()) return;
      const id = fill ? fill.dataset.orderFill : cancel.dataset.orderCancel;
      const order = orders().find(row => row.id === id && row.status === "open");
      if (!order) return;
      if (fill) {
        const previous = selectedId;
        selectedId = id;
        const started = startSale(order);
        if (!started) selectedId = previous;
        render();
        if (started) {
          const checkout = document.getElementById(order.product === "rosin" ? "rosinSaleForm" : "saleForm");
          if (checkout) {
            checkout.setAttribute("tabindex","-1");
            checkout.focus({preventScroll:true});
            checkout.scrollIntoView({block:"start"});
          }
        }
      } else if (window.confirm("Cancel the remaining " + units(order.remainingQuantity,order.product) + " for " + order.customer + "?")) {
        const saved = await mutateWith(() => request("cancelOrder",{id:id,expectedFulfilledQuantity:order.fulfilledQuantity,reason:"Cancelled from Pending orders"}),"Order cancelled.");
        if (saved && selectedId === id) clearSelection();
      }
    });
    return {render:render,reset:reset,selectedOrder:selectedOrder,clearSelection:clearSelection};
  };
})();
