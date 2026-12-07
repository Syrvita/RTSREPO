/**
 * ROVER FLEET SYSTEMS - CLIENT GATEWAY CONTROLLER (js/client-gateway.js)
 * Scoped Multi-Page Architecture (MPA)
 * Handles Multi-Vehicle Corporate Shuttle Booking & Client Dashboard (PB-005 / PB-006)
 */

document.addEventListener("DOMContentLoaded", async function () {
    // 1. Server-Verified RBAC Route Protection (Client only)
    var sessionCtx = await window.RoverDB.requireAuth("client");
    if (!sessionCtx) return;

    var reservationsCache = [];
    var notificationsCache = [];
    var currentEditId = null;

    var fmt = window.RoverFormat || {
        formatLabel: function (v) { return String(v || ""); },
        formatCurrencyPhp: function (v) { return "\u20B1" + Number(v || 0).toFixed(2); }
    };

    function notify(msg, type) {
        if (window.ROVER_UI && typeof window.ROVER_UI.showToast === "function") {
            window.ROVER_UI.showToast(msg, type || "info");
        }
    }

    function clearElement(el) {
        if (!el) return;
        while (el.firstChild) {
            el.removeChild(el.firstChild);
        }
    }

    function toLocalDatetimeInput(iso) {
        if (!iso) return "";
        var d = new Date(iso);
        if (Number.isNaN(d.getTime())) return "";
        var off = d.getTimezoneOffset();
        var local = new Date(d.getTime() - off * 60000);
        return local.toISOString().slice(0, 16);
    }

    function stripLegacyPreferencePrefix(notes) {
        return String(notes || "").replace(/^\[Preference:[^\]]*\]\s*/i, "").trim();
    }

    function buildStatusPill(statusCode) {
        var code = String(statusCode || "submitted").toLowerCase();
        var label = fmt.formatLabel(code);
        var pill = document.createElement("span");
        pill.className = "rover-pill";

        if (code === "cancelled" || code === "needs_correction") {
            pill.classList.add("rover-pill-crimson");
        } else if (code === "completed") {
            pill.classList.add("rover-pill-neutral");
        } else if (code === "en_route" || code === "in_transit") {
            pill.classList.add("rover-pill-blue");
        } else if (code === "confirmed" || code === "driver_assigned") {
            pill.classList.add("rover-pill-green");
        } else {
            pill.classList.add("rover-pill-amber");
        }
        pill.textContent = label;
        return pill;
    }

    function syncClientNoticeBanner() {
        var banner = document.getElementById("clientDispatchNoticeBanner");
        if (!banner) return;

        var badgeEl = document.getElementById("clientNoticeBadge");
        var textEl = document.getElementById("clientNoticeText");
        var latestUnread = notificationsCache.find(function (n) { return n && !n.is_read; });

        if (latestUnread) {
            if (badgeEl) badgeEl.textContent = (latestUnread.title || "DISPATCH NOTICE").toUpperCase();
            if (textEl) textEl.textContent = latestUnread.message || "";
            banner.style.display = "flex";
        } else {
            banner.style.display = "none";
        }
    }

    // In-Page Multi-Unit Booking Detail Modal
    var detailModal = document.getElementById("clientBookingDetailModal");
    var closeDetailBtn = document.getElementById("closeClientDetailModalBtn");
    var dismissDetailBtn = document.getElementById("dismissClientDetailModalBtn");

    function closeDetailModal() {
        if (detailModal) detailModal.style.display = "none";
    }

    function openDetailModal(res) {
        if (!detailModal || !res) return;
        var heading = document.getElementById("detailModalHeading");
        var subtitle = document.getElementById("detailModalSubtitle");
        var routeEl = document.getElementById("detailModalRoute");
        var schedEl = document.getElementById("detailModalSchedule");
        var bodyEl = document.getElementById("detailModalAllocationsBody");
        var linkEl = document.getElementById("detailModalManifestLink");

        if (heading) heading.textContent = "Reservation Units: " + res.displayId;
        if (subtitle) subtitle.textContent = res.unitSummary + " \u2022 Status: " + fmt.formatLabel(res.statusCode);
        if (routeEl) routeEl.textContent = res.route;
        if (schedEl) schedEl.textContent = res.schedule;
        if (linkEl) linkEl.href = "reservation-details.html?id=" + encodeURIComponent(res.id);

        if (bodyEl) {
            clearElement(bodyEl);
            var allocs = Array.isArray(res.allocations) ? res.allocations : [];
            if (allocs.length === 0) {
                var emptyBox = document.createElement("div");
                emptyBox.className = "allocation-slot-status";
                emptyBox.textContent = "No unit allocation slots recorded for this reservation.";
                bodyEl.appendChild(emptyBox);
            } else {
                allocs.forEach(function (alloc) {
                    var card = document.createElement("div");
                    card.className = "allocation-slot-card";

                    var topRow = document.createElement("div");
                    topRow.className = "allocation-slot-header";
                    var titleEl = document.createElement("span");
                    titleEl.className = "allocation-slot-title";
                    titleEl.textContent = alloc.slotLabel + " \u2022 " + alloc.requestedModel;
                    topRow.appendChild(titleEl);
                    topRow.appendChild(buildStatusPill(alloc.unitStatusCode));
                    card.appendChild(topRow);

                    var grid = document.createElement("div");
                    grid.className = "allocation-slot-grid";

                    var vehBox = document.createElement("div");
                    var vehLbl = document.createElement("div");
                    vehLbl.className = "detail-label";
                    vehLbl.textContent = "Assigned Vehicle";
                    var vehVal = document.createElement("div");
                    vehVal.style.cssText = "font-size: 0.875rem; font-weight: 600; color: #1E293B; margin-top: 2px;";
                    vehVal.textContent = alloc.vehicle
                        ? (alloc.vehicle.model + " (" + alloc.vehicle.plate_number + ")")
                        : "Pending Vehicle Assignment";
                    vehBox.appendChild(vehLbl);
                    vehBox.appendChild(vehVal);

                    var drvBox = document.createElement("div");
                    var drvLbl = document.createElement("div");
                    drvLbl.className = "detail-label";
                    drvLbl.textContent = "Assigned Driver";
                    var drvVal = document.createElement("div");
                    drvVal.style.cssText = "font-size: 0.875rem; font-weight: 600; color: #1E293B; margin-top: 2px;";
                    drvVal.textContent = alloc.driverName
                        ? (alloc.driverName + (alloc.driverLicense ? " (" + alloc.driverLicense + ")" : ""))
                        : "Pending Driver Assignment";
                    drvBox.appendChild(drvLbl);
                    drvBox.appendChild(drvVal);

                    grid.appendChild(vehBox);
                    grid.appendChild(drvBox);
                    card.appendChild(grid);
                    bodyEl.appendChild(card);
                });
            }
        }

        detailModal.style.display = "flex";
    }

    if (closeDetailBtn) closeDetailBtn.addEventListener("click", closeDetailModal);
    if (dismissDetailBtn) dismissDetailBtn.addEventListener("click", closeDetailModal);
    if (detailModal) {
        detailModal.addEventListener("click", function (e) {
            if (e.target === detailModal) closeDetailModal();
        });
    }

    function matchesSearchQuery(r, q) {
        if (!q) return true;
        return (
            r.displayId.toLowerCase().includes(q) ||
            r.route.toLowerCase().includes(q) ||
            r.origin.toLowerCase().includes(q) ||
            r.destination.toLowerCase().includes(q) ||
            r.unitSummary.toLowerCase().includes(q) ||
            fmt.formatLabel(r.statusCode).toLowerCase().includes(q)
        );
    }

    function matchesStatusFilter(r, filterCode) {
        var f = String(filterCode || "all").toLowerCase();
        if (!f || f === "all") return true;
        return r.statusCode === f;
    }

    function renderAll() {
        var myId = sessionCtx.user.id;
        var reservations = reservationsCache.filter(function (r) {
            return r.client_id === myId;
        });

        syncClientNoticeBanner();

        var totalBookings = reservations.length;
        var pendingCount = reservations.filter(function (r) {
            return r.statusCode === "submitted" || r.statusCode === "needs_correction" || r.statusCode === "pending_dispatch";
        }).length;
        var activeOrDispatched = reservations.filter(function (r) {
            return ["confirmed", "pending_dispatch", "driver_assigned", "en_route", "in_transit"].indexOf(r.statusCode) !== -1;
        });
        var inTransitNow = activeOrDispatched.filter(function (r) {
            return r.statusCode === "in_transit" || r.statusCode === "en_route";
        }).length;
        var confirmedCount = reservations.filter(function (r) {
            return ["confirmed", "driver_assigned", "en_route", "in_transit", "completed"].indexOf(r.statusCode) !== -1;
        }).length;

        var metricTotal = document.getElementById("metricTotalBookings");
        var metricPending = document.getElementById("metricPendingReviews") || document.getElementById("metricPendingReview");
        var metricConfirmed = document.getElementById("metricConfirmedShuttles");
        var sidebarBadge = document.getElementById("sidebarActiveBookingsCount");

        if (metricTotal) metricTotal.textContent = String(totalBookings);
        if (metricPending) metricPending.textContent = String(pendingCount);
        if (metricConfirmed) metricConfirmed.textContent = String(confirmedCount);
        if (sidebarBadge) sidebarBadge.textContent = String(activeOrDispatched.length);

        var dashActiveCountEl = document.getElementById("clientDashActiveCount");
        var dashActiveSubEl = document.getElementById("clientDashActiveSub");
        if (dashActiveCountEl) dashActiveCountEl.textContent = String(activeOrDispatched.length);
        if (dashActiveSubEl) {
            dashActiveSubEl.textContent = inTransitNow + " In Transit / " + Math.max(0, activeOrDispatched.length - inTransitNow) + " Confirmed or Assigned";
        }

        // Request Service Table (request-service.html)
        var tbody = document.getElementById("clientReservationTableBody") || document.getElementById("clientReservationsTableBody");
        if (tbody) {
            var searchInput = document.getElementById("reservationSearchInput");
            var filterSelect = document.getElementById("statusFilterSelect");
            var q = searchInput ? searchInput.value.toLowerCase().trim() : "";
            var filterVal = filterSelect ? filterSelect.value : "all";

            var filtered = reservations.filter(function (r) {
                return matchesStatusFilter(r, filterVal) && matchesSearchQuery(r, q);
            });

            var recordCountBadge = document.getElementById("recordCountBadge");
            if (recordCountBadge) recordCountBadge.textContent = reservations.length + " records";

            var paginationInfo = document.getElementById("paginationInfo");
            if (paginationInfo) {
                paginationInfo.textContent = filtered.length === 0
                    ? "Showing 0 of " + reservations.length + " requests"
                    : "Showing 1 to " + filtered.length + " of " + reservations.length + " requests";
            }

            clearElement(tbody);
            if (filtered.length === 0) {
                var emptyTr = document.createElement("tr");
                var emptyTd = document.createElement("td");
                emptyTd.colSpan = 7;
                emptyTd.style.cssText = "text-align: center; color: #64748B; padding: 2rem;";
                emptyTd.textContent = "No reservation records match the selected filter or search criteria.";
                emptyTr.appendChild(emptyTd);
                tbody.appendChild(emptyTr);
            } else {
                filtered.forEach(function (r) {
                    var tr = document.createElement("tr");
                    tr.style.borderBottom = "1px solid #E2E8F0";
                    var paramId = encodeURIComponent(r.id);

                    var tdId = document.createElement("td");
                    tdId.style.cssText = "padding: 14px 18px; font-weight: 700; white-space: nowrap;";
                    var idLink = document.createElement("a");
                    idLink.href = "reservation-details.html?id=" + paramId;
                    idLink.style.cssText = "color: #D32F2F; text-decoration: none; font-weight: 700;";
                    idLink.className = "tabular-nums";
                    idLink.textContent = r.displayId;
                    tdId.appendChild(idLink);

                    var tdVeh = document.createElement("td");
                    tdVeh.style.padding = "14px 18px";
                    var vehMain = document.createElement("div");
                    vehMain.style.cssText = "font-weight: 600; color: #1E293B;";
                    vehMain.textContent = r.unitSummary;
                    var vehSub = document.createElement("div");
                    vehSub.style.cssText = "font-size: 0.75rem; color: #64748B; margin-top: 2px;";
                    vehSub.textContent = r.assignmentProgressText;
                    tdVeh.appendChild(vehMain);
                    tdVeh.appendChild(vehSub);

                    var tdPickup = document.createElement("td");
                    tdPickup.style.cssText = "padding: 14px 18px; color: #1E293B;";
                    tdPickup.textContent = r.origin;

                    var tdDest = document.createElement("td");
                    tdDest.style.cssText = "padding: 14px 18px; color: #1E293B;";
                    tdDest.textContent = r.destination;

                    var tdSched = document.createElement("td");
                    tdSched.style.cssText = "padding: 14px 18px; font-size: 0.8125rem; color: #1E293B;";
                    var schedMain = document.createElement("div");
                    schedMain.style.fontWeight = "600";
                    schedMain.textContent = r.schedule;
                    tdSched.appendChild(schedMain);
                    if (r.return && r.return !== "\u2014") {
                        var schedRet = document.createElement("div");
                        schedRet.style.cssText = "color: #64748B; font-size: 0.75rem; margin-top: 2px;";
                        schedRet.textContent = "Return: " + r.return;
                        tdSched.appendChild(schedRet);
                    }

                    var tdStatus = document.createElement("td");
                    tdStatus.style.cssText = "padding: 14px 18px; white-space: nowrap;";
                    tdStatus.appendChild(buildStatusPill(r.statusCode));

                    var tdActions = document.createElement("td");
                    tdActions.style.cssText = "padding: 14px 18px; white-space: nowrap;";
                    var actWrap = document.createElement("div");
                    actWrap.className = "table-actions-cell";

                    var detailBtn = document.createElement("button");
                    detailBtn.type = "button";
                    detailBtn.className = "btn-table-outline";
                    detailBtn.textContent = "Units (" + r.unitCount + ")";
                    detailBtn.addEventListener("click", function () {
                        openDetailModal(r);
                    });
                    actWrap.appendChild(detailBtn);

                    if (r.statusCode === "submitted" || r.statusCode === "needs_correction") {
                        var editBtn = document.createElement("button");
                        editBtn.type = "button";
                        editBtn.className = r.statusCode === "needs_correction" ? "btn-table-crimson" : "btn-table-outline";
                        editBtn.textContent = r.statusCode === "needs_correction" ? "Revise & Resubmit" : "Edit";
                        editBtn.addEventListener("click", function () {
                            openModalForEdit(r);
                        });
                        actWrap.appendChild(editBtn);
                    }

                    var viewLink = document.createElement("a");
                    viewLink.href = "reservation-details.html?id=" + paramId;
                    viewLink.className = "btn btn-ghost btn-sm";
                    viewLink.textContent = "Manifest";
                    actWrap.appendChild(viewLink);
                    tdActions.appendChild(actWrap);

                    tr.appendChild(tdId);
                    tr.appendChild(tdVeh);
                    tr.appendChild(tdPickup);
                    tr.appendChild(tdDest);
                    tr.appendChild(tdSched);
                    tr.appendChild(tdStatus);
                    tr.appendChild(tdActions);
                    tbody.appendChild(tr);
                });
            }
        }

        // Dashboard Recent Requests Table (client.html)
        var dashTbody = document.getElementById("clientDashboardTableBody");
        if (dashTbody) {
            var dashSearch = document.getElementById("clientDashSearchInput");
            var dashFilter = document.getElementById("clientDashStatusFilter");
            var dq = dashSearch ? dashSearch.value.toLowerCase().trim() : "";
            var df = dashFilter ? dashFilter.value : "all";

            var dashRows = reservations.filter(function (r) {
                return matchesStatusFilter(r, df) && matchesSearchQuery(r, dq);
            }).slice(0, 8);

            clearElement(dashTbody);
            if (dashRows.length === 0) {
                var trE = document.createElement("tr");
                var tdE = document.createElement("td");
                tdE.colSpan = 5;
                tdE.style.cssText = "padding: 1.75rem; text-align: center; color: #64748B;";
                tdE.textContent = "No recent corporate reservations match the selected filter.";
                trE.appendChild(tdE);
                dashTbody.appendChild(trE);
            } else {
                dashRows.forEach(function (r) {
                    var tr = document.createElement("tr");
                    var paramId = encodeURIComponent(r.id);

                    var tdId = document.createElement("td");
                    tdId.style.cssText = "padding: 14px 18px; border-bottom: 1px solid #E2E8F0;";
                    var strongId = document.createElement("strong");
                    strongId.className = "tabular-nums";
                    strongId.style.color = "#D32F2F";
                    strongId.textContent = r.displayId;
                    tdId.appendChild(strongId);

                    var tdRoute = document.createElement("td");
                    tdRoute.style.cssText = "padding: 14px 18px; border-bottom: 1px solid #E2E8F0; color: #1E293B;";
                    var vTitle = document.createElement("div");
                    vTitle.style.fontWeight = "600";
                    vTitle.textContent = r.unitSummary;
                    var rSub = document.createElement("div");
                    rSub.style.cssText = "font-size: 0.75rem; color: #64748B;";
                    rSub.textContent = r.route;
                    tdRoute.appendChild(vTitle);
                    tdRoute.appendChild(rSub);

                    var tdDate = document.createElement("td");
                    tdDate.style.cssText = "padding: 14px 18px; border-bottom: 1px solid #E2E8F0; color: #1E293B;";
                    var dMain = document.createElement("div");
                    dMain.style.fontWeight = "600";
                    dMain.textContent = r.schedule;
                    var dSub = document.createElement("div");
                    dSub.style.cssText = "font-size: 0.75rem; color: #64748B;";
                    dSub.textContent = r.assignmentProgressText;
                    tdDate.appendChild(dMain);
                    tdDate.appendChild(dSub);

                    var tdStat = document.createElement("td");
                    tdStat.style.cssText = "padding: 14px 18px; border-bottom: 1px solid #E2E8F0;";
                    tdStat.appendChild(buildStatusPill(r.statusCode));

                    var tdAct = document.createElement("td");
                    tdAct.style.cssText = "padding: 14px 18px; border-bottom: 1px solid #E2E8F0;";
                    var actWrap = document.createElement("div");
                    actWrap.className = "table-actions-cell";

                    var unitsBtn = document.createElement("button");
                    unitsBtn.type = "button";
                    unitsBtn.className = "btn-table-outline";
                    unitsBtn.textContent = "Units (" + r.unitCount + ")";
                    unitsBtn.addEventListener("click", function () {
                        openDetailModal(r);
                    });
                    actWrap.appendChild(unitsBtn);

                    var link = document.createElement("a");
                    link.href = "reservation-details.html?from=client&id=" + paramId;
                    link.className = "btn btn-ghost btn-sm";
                    link.textContent = "Manifest";
                    actWrap.appendChild(link);

                    tdAct.appendChild(actWrap);

                    tr.appendChild(tdId);
                    tr.appendChild(tdRoute);
                    tr.appendChild(tdDate);
                    tr.appendChild(tdStat);
                    tr.appendChild(tdAct);
                    dashTbody.appendChild(tr);
                });
            }
        }
    }

    async function loadClientData() {
        try {
            var res = await Promise.all([
                window.RoverDB.getReservations(),
                window.RoverDB.getNotifications()
            ]);
            reservationsCache = res[0];
            notificationsCache = res[1];
            renderAll();
        } catch (err) {
            notify(window.RoverDB.sanitizeError(err, "Unable to synchronize client reservation records."), "error");
        }
    }

    // Multi-Vehicle Builder Modal Controls (PB-005)
    var modal = document.getElementById("reservationModal");
    var openBtn = document.getElementById("openReservationModalBtn");
    var closeBtn = document.getElementById("closeReservationModalBtn");
    var cancelBtn = document.getElementById("cancelReservationBtn");
    var submitBtn = document.getElementById("submitReservationBtn");
    var deleteBtn = document.getElementById("modalDeleteResBtn");
    var errorDiv = document.getElementById("reservationModalError");
    var modalTitle = document.getElementById("reservationModalTitle");
    var linesContainer = document.getElementById("bookingVehicleLinesContainer");
    var addLineBtn = document.getElementById("btnAddBookingVehicleLine");
    var totalUnitsLabel = document.getElementById("bookingTotalUnitsLabel");
    var estRateLabel = document.getElementById("bookingEstRateLabel");
    var estimatedPaxInputEl = document.getElementById("estimatedPaxInput");
    var pickupDateInputEl = document.getElementById("pickupDateTimeInput");
    var returnDateInputEl = document.getElementById("returnDateTimeInput");

    function syncRemoveButtonsState() {
        if (!linesContainer) return;
        var rows = linesContainer.querySelectorAll(".vehicle-line-row");
        rows.forEach(function (row) {
            var rmBtn = row.querySelector(".btn-remove-booking-line");
            if (rmBtn) {
                rmBtn.disabled = rows.length <= 1;
            }
        });
    }

    function readVehicleLinesFromBuilder() {
        if (!linesContainer) return [{ model: "Toyota HiAce Commuter", quantity: 1 }];
        var rows = Array.prototype.slice.call(linesContainer.querySelectorAll(".vehicle-line-row"));
        return rows.map(function (row) {
            var sel = row.querySelector(".booking-line-model");
            var qtyEl = row.querySelector(".booking-line-qty");
            return {
                model: sel ? sel.value : "Toyota HiAce Commuter",
                quantity: Math.max(1, Math.min(10, parseInt(qtyEl ? qtyEl.value : "1", 10) || 1))
            };
        });
    }

    function updateBuilderSummary() {
        var lines = readVehicleLinesFromBuilder();
        var totalUnits = 0;
        var totalCap = 0;
        var dailyRateSum = 0;

        lines.forEach(function (line) {
            var meta = window.RoverDB.inferVehicleMeta(line.model);
            totalUnits += line.quantity;
            totalCap += meta.capacity * line.quantity;
            dailyRateSum += meta.dailyRatePhp * line.quantity;
        });

        var days = window.RoverDB.computeBillableDays(
            pickupDateInputEl ? pickupDateInputEl.value : null,
            returnDateInputEl ? returnDateInputEl.value : null
        );
        var estTotal = Math.round(dailyRateSum * days * 100) / 100;

        if (totalUnitsLabel) {
            totalUnitsLabel.textContent = "Total Requested: " + totalUnits + " " + (totalUnits === 1 ? "Unit" : "Units");
        }
        if (estRateLabel) {
            estRateLabel.textContent = "Est. Base Rate: " + fmt.formatCurrencyPhp(estTotal) + " (" + days + " day charter)";
        }
        if (estimatedPaxInputEl) {
            estimatedPaxInputEl.max = totalCap;
            if (!estimatedPaxInputEl.value || parseInt(estimatedPaxInputEl.value, 10) > totalCap) {
                estimatedPaxInputEl.value = totalCap;
            }
        }
        return { lines: lines, totalUnits: totalUnits, totalCap: totalCap, estTotal: estTotal };
    }

    function appendVehicleLineRow(modelValue, qtyValue) {
        if (!linesContainer) return;
        var row = document.createElement("div");
        row.className = "vehicle-line-row";

        var sel = document.createElement("select");
        sel.className = "booking-line-model modal-input";
        (window.RoverDB.APPROVED_VEHICLE_MODELS || []).forEach(function (modelName) {
            var meta = window.RoverDB.inferVehicleMeta(modelName);
            var opt = document.createElement("option");
            opt.value = modelName;
            opt.textContent = modelName + " (" + meta.capacity + " Seats \u2022 " + fmt.formatCurrencyPhp(meta.dailyRatePhp) + "/day)";
            sel.appendChild(opt);
        });
        if (modelValue) {
            var canonical = window.RoverDB.resolveCanonicalModel(modelValue);
            if (canonical) sel.value = canonical;
        }

        var qty = document.createElement("input");
        qty.type = "number";
        qty.className = "booking-line-qty modal-input";
        qty.min = "1";
        qty.max = "10";
        qty.value = String(Math.max(1, Math.min(10, parseInt(qtyValue || 1, 10) || 1)));
        qty.setAttribute("aria-label", "Unit quantity");

        var rmBtn = document.createElement("button");
        rmBtn.type = "button";
        rmBtn.className = "btn-danger-outline btn-remove-booking-line";
        rmBtn.textContent = "Remove";

        sel.addEventListener("change", updateBuilderSummary);
        qty.addEventListener("input", updateBuilderSummary);
        rmBtn.addEventListener("click", function () {
            if (linesContainer.querySelectorAll(".vehicle-line-row").length <= 1) return;
            row.remove();
            syncRemoveButtonsState();
            updateBuilderSummary();
        });

        row.appendChild(sel);
        row.appendChild(qty);
        row.appendChild(rmBtn);
        linesContainer.appendChild(row);
        syncRemoveButtonsState();
        updateBuilderSummary();
    }

    if (addLineBtn) {
        addLineBtn.addEventListener("click", function () {
            appendVehicleLineRow("Nissan NV350 Urvan", 1);
        });
    }
    if (pickupDateInputEl) pickupDateInputEl.addEventListener("change", updateBuilderSummary);
    if (returnDateInputEl) returnDateInputEl.addEventListener("change", updateBuilderSummary);

    function openModal() {
        currentEditId = null;
        if (modalTitle) modalTitle.textContent = "New Reservation Request";
        if (submitBtn) submitBtn.textContent = "Submit Request";
        if (deleteBtn) deleteBtn.style.display = "none";
        if (errorDiv) errorDiv.style.display = "none";
        var form = document.getElementById("reservationForm");
        if (form) form.reset();
        clearElement(linesContainer);
        appendVehicleLineRow("Toyota HiAce Commuter", 1);
        if (modal) modal.style.display = "flex";
    }

    function openModalForEdit(res) {
        currentEditId = res.id;
        if (modalTitle) modalTitle.textContent = "Revise Reservation Request: " + res.displayId;
        if (submitBtn) submitBtn.textContent = res.statusCode === "needs_correction" ? "Resubmit Request" : "Save Changes";
        if (deleteBtn) deleteBtn.style.display = "inline-flex";
        if (errorDiv) errorDiv.style.display = "none";

        var pickupLoc = document.getElementById("pickupLocationInput");
        var destLoc = document.getElementById("destinationInput");
        var notes = document.getElementById("tripNotesInput");
        var disclaimer = document.getElementById("disclaimerCheckbox");

        if (pickupDateInputEl) pickupDateInputEl.value = toLocalDatetimeInput(res.start_datetime);
        if (returnDateInputEl) returnDateInputEl.value = toLocalDatetimeInput(res.end_datetime);
        if (pickupLoc) pickupLoc.value = res.origin || "";
        if (destLoc) destLoc.value = res.destination || "";
        if (notes) notes.value = stripLegacyPreferencePrefix(res.notes || "");
        if (disclaimer) disclaimer.checked = true;

        clearElement(linesContainer);
        var allocs = Array.isArray(res.allocations) ? res.allocations.filter(function (a) {
            return a.unitStatusCode !== "cancelled";
        }) : [];

        if (allocs.length > 0) {
            var grouped = {};
            var order = [];
            allocs.forEach(function (a) {
                var modelName = window.RoverDB.resolveCanonicalModel(a.requestedModel || a.vehicleModel) || "Toyota HiAce Commuter";
                if (!grouped[modelName]) {
                    grouped[modelName] = 0;
                    order.push(modelName);
                }
                grouped[modelName] += 1;
            });
            order.forEach(function (m) {
                var remaining = grouped[m];
                while (remaining > 0) {
                    var chunk = Math.min(10, remaining);
                    appendVehicleLineRow(m, chunk);
                    remaining -= chunk;
                }
            });
        } else {
            appendVehicleLineRow("Toyota HiAce Commuter", 1);
        }

        if (modal) modal.style.display = "flex";
    }

    function closeModal() {
        if (modal) modal.style.display = "none";
        var form = document.getElementById("reservationForm");
        if (form) form.reset();
        currentEditId = null;
    }

    var reservationForm = document.getElementById("reservationForm");
    if (reservationForm) {
        reservationForm.addEventListener("submit", function (e) { e.preventDefault(); });
    }

    if (openBtn) openBtn.addEventListener("click", openModal);
    if (closeBtn) closeBtn.addEventListener("click", closeModal);
    if (cancelBtn) cancelBtn.addEventListener("click", closeModal);
    if (modal) {
        modal.addEventListener("click", function (e) {
            if (e.target === modal) closeModal();
        });
    }

    if (deleteBtn) {
        deleteBtn.addEventListener("click", async function () {
            if (!currentEditId) return;
            var confirmed = window.confirm("Cancel this reservation request?");
            if (!confirmed) return;
            deleteBtn.disabled = true;
            try {
                await window.RoverDB.cancelReservation(currentEditId, "Client Cancelled Prior to Dispatch");
                closeModal();
                await loadClientData();
                notify("Reservation cancelled.", "info");
            } catch (err) {
                notify(window.RoverDB.sanitizeError(err, "Unable to cancel reservation."), "error");
            } finally {
                deleteBtn.disabled = false;
            }
        });
    }

    if (submitBtn) {
        submitBtn.addEventListener("click", async function () {
            if (errorDiv) errorDiv.style.display = "none";
            var pickupDate = pickupDateInputEl ? pickupDateInputEl.value : "";
            var returnDate = returnDateInputEl ? returnDateInputEl.value : "";
            var pickupLoc = document.getElementById("pickupLocationInput") ? document.getElementById("pickupLocationInput").value.trim() : "";
            var destLoc = document.getElementById("destinationInput") ? document.getElementById("destinationInput").value.trim() : "";
            var estimatedPax = parseInt(estimatedPaxInputEl ? estimatedPaxInputEl.value : "0", 10) || 14;
            var costCenter = document.getElementById("costCenterInput") ? document.getElementById("costCenterInput").value.trim() : "";
            var userNotes = stripLegacyPreferencePrefix(document.getElementById("tripNotesInput") ? document.getElementById("tripNotesInput").value.trim() : "");
            var disclaimer = document.getElementById("disclaimerCheckbox") ? document.getElementById("disclaimerCheckbox").checked : true;

            var summary = updateBuilderSummary();

            if (!pickupDate || !returnDate || !pickupLoc || !destLoc || !disclaimer) {
                if (errorDiv) {
                    errorDiv.textContent = "Please complete all required route/time fields and accept the legal disclaimer.";
                    errorDiv.style.display = "block";
                }
                return;
            }
            if (estimatedPax > summary.totalCap) {
                if (errorDiv) {
                    errorDiv.textContent = "Passenger count (" + estimatedPax + ") exceeds maximum fleet capacity (" + summary.totalCap + " PAX).";
                    errorDiv.style.display = "block";
                }
                return;
            }

            var finalNotes = userNotes;
            if (costCenter && !finalNotes.includes(costCenter)) {
                finalNotes = finalNotes ? ("Cost Center: " + costCenter + " | " + finalNotes) : ("Cost Center: " + costCenter);
            }

            submitBtn.disabled = true;
            var origLabel = submitBtn.textContent;
            submitBtn.textContent = "Submitting...";

            try {
                if (currentEditId) {
                    var updated = await window.RoverDB.updateClientReservation(currentEditId, {
                        origin: pickupLoc,
                        destination: destLoc,
                        start_datetime: pickupDate,
                        end_datetime: returnDate,
                        dispatch_notes: finalNotes,
                        vehicleLines: summary.lines
                    });
                    closeModal();
                    await loadClientData();
                    notify("Reservation " + updated.displayId + " updated (" + updated.unitSummary + ").", "success");
                } else {
                    var created = await window.RoverDB.createReservation({
                        origin: pickupLoc,
                        destination: destLoc,
                        start_datetime: pickupDate,
                        end_datetime: returnDate,
                        dispatch_notes: finalNotes,
                        vehicleLines: summary.lines
                    });
                    closeModal();
                    await loadClientData();
                    notify("Reservation " + created.displayId + " submitted (" + created.unitSummary + ").", "success");
                }
            } catch (err) {
                if (errorDiv) {
                    errorDiv.textContent = window.RoverDB.sanitizeError(err, "Unable to save reservation.");
                    errorDiv.style.display = "block";
                }
            } finally {
                submitBtn.disabled = false;
                submitBtn.textContent = origLabel;
            }
        });
    }

    var searchInput = document.getElementById("reservationSearchInput");
    if (searchInput) searchInput.addEventListener("input", renderAll);

    var filterSelect = document.getElementById("statusFilterSelect");
    if (filterSelect) filterSelect.addEventListener("change", renderAll);

    var dashSearchInput = document.getElementById("clientDashSearchInput");
    if (dashSearchInput) dashSearchInput.addEventListener("input", renderAll);

    var dashStatusFilter = document.getElementById("clientDashStatusFilter");
    if (dashStatusFilter) dashStatusFilter.addEventListener("change", renderAll);

    var dismissNoticeBtn = document.getElementById("dismissClientNoticeBtn");
    if (dismissNoticeBtn) {
        dismissNoticeBtn.addEventListener("click", async function () {
            var banner = document.getElementById("clientDispatchNoticeBanner");
            if (banner) banner.style.display = "none";
            var unreadIds = notificationsCache.filter(function (n) { return !n.is_read; }).map(function (n) { return n.id; });
            if (unreadIds.length > 0) {
                await window.RoverDB.markNotificationsRead(unreadIds).catch(function () {});
            }
        });
    }

    function exportClientReservationsCsv() {
        var myId = sessionCtx.user.id;
        var rows = reservationsCache.filter(function (r) { return r.client_id === myId; });
        var csv = "REQUEST ID,UNITS REQUESTED,ASSIGNMENT PROGRESS,ORIGIN,DESTINATION,SCHEDULE,STATUS\n";
        rows.forEach(function (r) {
            csv += "\"" + r.displayId + "\",\"" + r.unitSummary + "\",\"" + r.assignmentProgressText + "\",\"" + r.origin + "\",\"" + r.destination + "\",\"" + r.schedule + "\",\"" + fmt.formatLabel(r.statusCode) + "\"\n";
        });
        var blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
        var url = window.URL.createObjectURL(blob);
        var a = document.createElement("a");
        a.href = url;
        a.download = "rover_client_reservations_" + Date.now() + ".csv";
        a.click();
        notify("Client reservation manifest exported to CSV.", "success");
    }

    var exportBtn = document.getElementById("exportCsvBtn");
    if (exportBtn) exportBtn.addEventListener("click", exportClientReservationsCsv);

    var dashExportBtn = document.getElementById("clientDashExportBtn");
    if (dashExportBtn) dashExportBtn.addEventListener("click", exportClientReservationsCsv);

    await loadClientData();
});
