/**
 * ROVER FLEET SYSTEMS - CLIENT GATEWAY CONTROLLER (js/client-gateway.js)
 * Scoped Multi-Page Architecture (MPA)
 * Handles Multi-Vehicle Corporate Shuttle Booking & Client Dashboard
 */

document.addEventListener("DOMContentLoaded", async function () {
    // 1. Server-Verified RBAC Route Protection (Client only)
    var sessionCtx = await window.RoverDB.requireAuth("client");
    if (!sessionCtx) return;

    var reservationsCache = [];
    var notificationsCache = [];
    var billingDataCache = {
        rows: [],
        payments: [],
        kpis: {
            totalReleasedCount: 0,
            pendingPaymentCount: 0,
            underVerificationCount: 0,
            totalPaidPhp: 0
        }
    };
    var currentEditId = null;
    var historyPage = 1;
    var dashPage = 1;
    var billingPage = 1;
    var activePaymentRow = null;
    var currentScheduleAvailability = null;
    var availabilityTimer = null;
    var availabilitySeq = 0;

    function buildCutoffCancelControl(booking, onCancelledCb) {
        var elig = window.RoverDB.evaluateCancellationEligibility(booking);
        if (!elig.showButton) return null;

        if (elig.allowed) {
            var cancelRowBtn = document.createElement("button");
            cancelRowBtn.type = "button";
            cancelRowBtn.className = "btn btn-danger-outline btn-sm";
            cancelRowBtn.textContent = "Cancel Booking";
            cancelRowBtn.addEventListener("click", function () {
                if (window.RoverUIHelpers && typeof window.RoverUIHelpers.openCancelReservationModal === "function") {
                    window.RoverUIHelpers.openCancelReservationModal(booking, async function (updated) {
                        currentScheduleAvailability = null;
                        if (typeof onCancelledCb === "function") {
                            await onCancelledCb(updated);
                        }
                        if (typeof runScheduleAvailabilityCheck === "function") {
                            await runScheduleAvailabilityCheck();
                        }
                    });
                }
            });
            return cancelRowBtn;
        }

        var cutoffWrap = document.createElement("span");
        cutoffWrap.style.cssText = "display: inline-flex; align-items: center; gap: 6px;";
        var disabledBtn = document.createElement("button");
        disabledBtn.type = "button";
        disabledBtn.className = "btn btn-danger-outline btn-sm btn-cutoff-disabled";
        disabledBtn.disabled = true;
        disabledBtn.title = "Within 24h Cutoff";
        disabledBtn.setAttribute("aria-label", "Cancel Booking — Within 24h Cutoff");
        disabledBtn.textContent = "Cancel Booking";
        var badge = document.createElement("span");
        badge.className = "cutoff-inline-badge";
        badge.textContent = "Within 24h Cutoff";
        cutoffWrap.appendChild(disabledBtn);
        cutoffWrap.appendChild(badge);
        return cutoffWrap;
    }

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
        var cancelCalloutEl = document.getElementById("detailModalCancellationCallout");
        var detailCancelBtn = document.getElementById("detailModalCancelBookingBtn");

        if (heading) heading.textContent = "Reservation Units: " + res.displayId;
        if (subtitle) subtitle.textContent = res.unitSummary + " \u2022 Status: " + fmt.formatLabel(res.statusCode);
        if (routeEl) routeEl.textContent = res.route;
        if (schedEl) schedEl.textContent = res.schedule;
        if (linkEl) linkEl.href = "reservation-details.html?id=" + encodeURIComponent(res.id);

        if (cancelCalloutEl) {
            if (res.statusCode === "cancelled") {
                cancelCalloutEl.textContent = "Cancellation Reason: " + (res.cancellationReason || "Cancelled by corporate client.");
                cancelCalloutEl.style.display = "block";
            } else {
                cancelCalloutEl.textContent = "";
                cancelCalloutEl.style.display = "none";
            }
        }

        if (detailCancelBtn) {
            var eligDetail = window.RoverDB.evaluateCancellationEligibility(res);
            var existingTag = document.getElementById("detailModalCutoffTag");
            if (existingTag && typeof existingTag.remove === "function") {
                existingTag.remove();
            }

            if (eligDetail.showButton) {
                var freshCancelBtn = detailCancelBtn.cloneNode(true);
                detailCancelBtn.parentNode.replaceChild(freshCancelBtn, detailCancelBtn);
                freshCancelBtn.style.display = "inline-flex";
                if (eligDetail.allowed) {
                    freshCancelBtn.disabled = false;
                    freshCancelBtn.classList.remove("btn-cutoff-disabled");
                    freshCancelBtn.title = "Cancel this reservation";
                    freshCancelBtn.textContent = "Cancel Booking";
                    freshCancelBtn.addEventListener("click", function () {
                        closeDetailModal();
                        if (window.RoverUIHelpers && typeof window.RoverUIHelpers.openCancelReservationModal === "function") {
                            window.RoverUIHelpers.openCancelReservationModal(res, async function (updated) {
                                currentScheduleAvailability = null;
                                await loadClientData(updated);
                                await runScheduleAvailabilityCheck();
                            });
                        }
                    });
                } else {
                    freshCancelBtn.disabled = true;
                    freshCancelBtn.classList.add("btn-cutoff-disabled");
                    freshCancelBtn.title = "Within 24h Cutoff";
                    freshCancelBtn.textContent = "Cancel Booking";
                    var cutoffTag = document.createElement("span");
                    cutoffTag.id = "detailModalCutoffTag";
                    cutoffTag.className = "cutoff-inline-badge";
                    cutoffTag.style.marginRight = "auto";
                    cutoffTag.textContent = "Within 24h Cutoff";
                    freshCancelBtn.style.marginRight = "0";
                    freshCancelBtn.parentNode.insertBefore(cutoffTag, freshCancelBtn.nextSibling);
                }
            } else {
                detailCancelBtn.style.display = "none";
                detailCancelBtn.disabled = true;
            }
        }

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

            var historyPagEl = document.getElementById("clientHistoryPaginationBar");
            var pageState = window.RoverPagination
                ? window.RoverPagination.paginate(filtered, historyPage, 10)
                : { pageItems: filtered, currentPage: 1, totalPages: 1, totalItems: filtered.length, startIdx: 0, endIdx: filtered.length };
            historyPage = pageState.currentPage;
            if (historyPagEl && window.RoverPagination) {
                window.RoverPagination.renderBar(historyPagEl, pageState, function (nextPage) {
                    historyPage = nextPage;
                    renderAll();
                });
            }

            var paginationInfo = document.getElementById("paginationInfo");
            if (paginationInfo) {
                paginationInfo.textContent = filtered.length === 0
                    ? "Showing 0 of " + reservations.length + " requests"
                    : "Showing " + pageState.startIdx + " to " + pageState.endIdx + " of " + filtered.length + " requests";
            }

            clearElement(tbody);
            if (filtered.length === 0) {
                var emptyTr = document.createElement("tr");
                var emptyTd = document.createElement("td");
                emptyTd.colSpan = 5;
                emptyTd.style.cssText = "text-align: center; color: #64748B; padding: 2rem;";
                emptyTd.textContent = "No reservation records match the selected filter or search criteria.";
                emptyTr.appendChild(emptyTd);
                tbody.appendChild(emptyTr);
            } else {
                pageState.pageItems.forEach(function (r) {
                    var tr = document.createElement("tr");
                    tr.style.borderBottom = "1px solid #E2E8F0";
                    var paramId = encodeURIComponent(r.id);

                    // 1. Booking & Schedule
                    var tdBooking = document.createElement("td");
                    tdBooking.style.padding = "14px 18px";
                    var idLink = document.createElement("a");
                    idLink.href = "reservation-details.html?id=" + paramId;
                    idLink.style.cssText = "color: #D32F2F; text-decoration: none; font-weight: 700;";
                    idLink.className = "tabular-nums";
                    idLink.textContent = r.displayId;
                    var schedSub = document.createElement("div");
                    schedSub.className = "cell-subtext";
                    schedSub.textContent = r.schedule;
                    tdBooking.appendChild(idLink);
                    tdBooking.appendChild(schedSub);

                    // 2. Vehicle & Allocation
                    var tdVeh = document.createElement("td");
                    tdVeh.style.padding = "14px 18px";
                    var vehMain = document.createElement("div");
                    vehMain.style.cssText = "font-weight: 600; color: #1E293B;";
                    vehMain.textContent = r.unitSummary;
                    var vehSub = document.createElement("div");
                    vehSub.className = "cell-subtext";
                    vehSub.textContent = r.assignmentProgressText;
                    tdVeh.appendChild(vehMain);
                    tdVeh.appendChild(vehSub);

                    // 3. Route Corridor
                    var tdRoute = document.createElement("td");
                    tdRoute.style.padding = "14px 18px";
                    var routeMain = document.createElement("div");
                    routeMain.style.cssText = "font-weight: 500; color: #1E293B;";
                    routeMain.textContent = r.origin + " \u2192 " + r.destination;
                    tdRoute.appendChild(routeMain);
                    if (r.return && r.return !== "\u2014") {
                        var schedRet = document.createElement("div");
                        schedRet.className = "cell-subtext";
                        schedRet.textContent = "Return: " + r.return;
                        tdRoute.appendChild(schedRet);
                    }

                    // 4. Status
                    var tdStatus = document.createElement("td");
                    tdStatus.style.cssText = "padding: 14px 18px; white-space: nowrap;";
                    tdStatus.appendChild(buildStatusPill(r.statusCode));

                    // 5. Actions
                    var tdActions = document.createElement("td");
                    tdActions.style.cssText = "padding: 14px 18px;";
                    var actWrap = document.createElement("div");
                    actWrap.className = "table-actions-cell";
                    actWrap.style.flexWrap = "wrap";

                    var detailBtn = document.createElement("button");
                    detailBtn.type = "button";
                    detailBtn.className = "btn btn-secondary btn-sm";
                    detailBtn.textContent = "Units (" + r.unitCount + ")";
                    detailBtn.addEventListener("click", function () {
                        openDetailModal(r);
                    });
                    actWrap.appendChild(detailBtn);

                    if (r.statusCode === "submitted" || r.statusCode === "needs_correction") {
                        var editBtn = document.createElement("button");
                        editBtn.type = "button";
                        editBtn.className = r.statusCode === "needs_correction" ? "btn btn-table-action btn-sm" : "btn btn-secondary btn-sm";
                        editBtn.textContent = r.statusCode === "needs_correction" ? "Revise & Resubmit" : "Edit";
                        editBtn.addEventListener("click", function () {
                            openModalForEdit(r);
                        });
                        actWrap.appendChild(editBtn);
                    }

                    var viewLink = document.createElement("a");
                    viewLink.href = "reservation-details.html?id=" + paramId;
                    viewLink.className = "btn btn-secondary btn-sm";
                    viewLink.textContent = "Manifest";
                    actWrap.appendChild(viewLink);

                    var cancelControl = buildCutoffCancelControl(r, loadClientData);
                    if (cancelControl) {
                        actWrap.appendChild(cancelControl);
                    }

                    tdActions.appendChild(actWrap);

                    tr.appendChild(tdBooking);
                    tr.appendChild(tdVeh);
                    tr.appendChild(tdRoute);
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

            var dashFiltered = reservations.filter(function (r) {
                return matchesStatusFilter(r, df) && matchesSearchQuery(r, dq);
            });

            var dashPagEl = document.getElementById("clientDashPaginationBar");
            var dashPageState = window.RoverPagination
                ? window.RoverPagination.paginate(dashFiltered, dashPage, 10)
                : { pageItems: dashFiltered, currentPage: 1, totalPages: 1, totalItems: dashFiltered.length, startIdx: 0, endIdx: dashFiltered.length };
            dashPage = dashPageState.currentPage;
            if (dashPagEl && window.RoverPagination) {
                window.RoverPagination.renderBar(dashPagEl, dashPageState, function (nextPage) {
                    dashPage = nextPage;
                    renderAll();
                });
            }

            clearElement(dashTbody);
            if (dashFiltered.length === 0) {
                var trE = document.createElement("tr");
                var tdE = document.createElement("td");
                tdE.colSpan = 5;
                tdE.style.cssText = "padding: 1.75rem; text-align: center; color: #64748B;";
                tdE.textContent = "No recent corporate reservations match the selected filter.";
                trE.appendChild(tdE);
                dashTbody.appendChild(trE);
            } else {
                dashPageState.pageItems.forEach(function (r) {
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
                    rSub.className = "cell-subtext";
                    rSub.textContent = r.route;
                    tdRoute.appendChild(vTitle);
                    tdRoute.appendChild(rSub);

                    var tdDate = document.createElement("td");
                    tdDate.style.cssText = "padding: 14px 18px; border-bottom: 1px solid #E2E8F0; color: #1E293B;";
                    var dMain = document.createElement("div");
                    dMain.style.fontWeight = "600";
                    dMain.textContent = r.schedule;
                    var dSub = document.createElement("div");
                    dSub.className = "cell-subtext";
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
                    unitsBtn.className = "btn btn-secondary btn-sm";
                    unitsBtn.textContent = "Units (" + r.unitCount + ")";
                    unitsBtn.addEventListener("click", function () {
                        openDetailModal(r);
                    });
                    actWrap.appendChild(unitsBtn);

                    var link = document.createElement("a");
                    link.href = "reservation-details.html?from=client&id=" + paramId;
                    link.className = "btn btn-secondary btn-sm";
                    link.textContent = "Manifest";
                    actWrap.appendChild(link);

                    var dashCancelControl = buildCutoffCancelControl(r, loadClientData);
                    if (dashCancelControl) {
                        actWrap.appendChild(dashCancelControl);
                    }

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

        renderClientBillingPanel();
    }

    function buildPaymentStatusPill(statusCode) {
        var code = String(statusCode || "unpaid").toLowerCase();
        var span = document.createElement("span");
        span.className = "rover-pill";
        if (code === "verified") span.classList.add("rover-pill-green");
        else if (code === "submitted") span.classList.add("rover-pill-blue");
        else if (code === "failed") span.classList.add("rover-pill-crimson");
        else span.classList.add("rover-pill-amber");
        span.textContent = fmt.formatLabel(code);
        return span;
    }

    function renderClientBillingPanel() {
        var billingTbody = document.getElementById("clientBillingTableBody");
        if (!billingTbody) return;

        var kpis = (billingDataCache && billingDataCache.kpis) || {
            totalReleasedCount: 0,
            pendingPaymentCount: 0,
            underVerificationCount: 0,
            totalPaidPhp: 0
        };

        var elTotalInv = document.getElementById("kpiClientTotalInvoices");
        var elPendingPay = document.getElementById("kpiClientPendingPayment");
        var elUnderVer = document.getElementById("kpiClientUnderVerification");
        var elTotalPaid = document.getElementById("kpiClientTotalPaid");

        if (elTotalInv) elTotalInv.textContent = String(kpis.totalReleasedCount);
        if (elPendingPay) elPendingPay.textContent = String(kpis.pendingPaymentCount);
        if (elUnderVer) elUnderVer.textContent = String(kpis.underVerificationCount);
        if (elTotalPaid) elTotalPaid.textContent = fmt.formatCurrencyPhp(kpis.totalPaidPhp);

        var bSearch = document.getElementById("clientBillingSearchInput");
        var bFilter = document.getElementById("clientBillingStatusFilter");
        var bq = bSearch ? bSearch.value.trim().toLowerCase() : "";
        var bf = bFilter ? bFilter.value : "all";

        var allRows = (billingDataCache && Array.isArray(billingDataCache.rows)) ? billingDataCache.rows : [];
        var filteredRows = allRows.filter(function (row) {
            if (bf !== "all" && row.paymentStatusCode !== bf) return false;
            if (!bq) return true;
            var inv = row.invoice;
            var pay = row.activePayment;
            var hay = [
                inv ? inv.displayId : "",
                inv ? inv.reservationId : "",
                inv ? inv.route : "",
                row.paymentStatusLabel || "",
                pay ? pay.referenceNumber : ""
            ].join(" ").toLowerCase();
            return hay.indexOf(bq) !== -1;
        });

        var pagEl = document.getElementById("clientBillingPaginationBar");
        var pageState = window.RoverPagination
            ? window.RoverPagination.paginate(filteredRows, billingPage, 10)
            : { pageItems: filteredRows, currentPage: 1, totalPages: 1, totalItems: filteredRows.length, startIdx: 0, endIdx: filteredRows.length };
        billingPage = pageState.currentPage;
        if (pagEl && window.RoverPagination) {
            window.RoverPagination.renderBar(pagEl, pageState, function (nextPage) {
                billingPage = nextPage;
                renderClientBillingPanel();
            });
        }

        clearElement(billingTbody);
        if (filteredRows.length === 0) {
            var emptyTr = document.createElement("tr");
            var emptyTd = document.createElement("td");
            emptyTd.colSpan = 5;
            emptyTd.style.cssText = "padding: 2rem; text-align: center; color: #475569;";
            emptyTd.textContent = "No released invoices match the selected filter.";
            emptyTr.appendChild(emptyTd);
            billingTbody.appendChild(emptyTr);
            return;
        }

        pageState.pageItems.forEach(function (row) {
            var inv = row.invoice;
            var pay = row.activePayment;
            var tr = document.createElement("tr");

            // 1. Invoice ID
            var tdInv = document.createElement("td");
            var invStrong = document.createElement("strong");
            invStrong.className = "tabular-nums";
            invStrong.style.color = "#0F172A";
            invStrong.textContent = inv.displayId;
            var invSub = document.createElement("div");
            invSub.className = "cell-subtext";
            invSub.textContent = inv.reviewedAt
                ? ("Released " + window.RoverDB.formatSingleDateTime(inv.reviewedAt))
                : "Audited & Released";
            tdInv.appendChild(invStrong);
            tdInv.appendChild(invSub);

            // 2. Booking Reference & Corridor
            var tdBook = document.createElement("td");
            var bookMain = document.createElement("div");
            bookMain.style.cssText = "font-weight: 600; color: #0F172A;";
            bookMain.textContent = inv.reservationId + " \u2022 " + inv.vehicleModel;
            var bookSub = document.createElement("div");
            bookSub.className = "cell-subtext";
            bookSub.textContent = inv.route;
            tdBook.appendChild(bookMain);
            tdBook.appendChild(bookSub);

            // 3. Billing Breakdown (Net Total PHP)
            var tdNet = document.createElement("td");
            var netMain = document.createElement("div");
            netMain.className = "tabular-nums";
            netMain.style.cssText = "font-weight: 700; color: #0F172A;";
            netMain.textContent = fmt.formatCurrencyPhp(inv.netTotal);
            var netSub = document.createElement("div");
            netSub.className = "tabular-nums cell-subtext";
            netSub.textContent = "Base " + fmt.formatCurrencyPhp(inv.baseRate) + " + VAT " + fmt.formatCurrencyPhp(inv.vatAmount);
            tdNet.appendChild(netMain);
            tdNet.appendChild(netSub);

            // 4. Payment Status
            var tdStat = document.createElement("td");
            tdStat.appendChild(buildPaymentStatusPill(row.paymentStatusCode));
            if (row.paymentStatusCode === "failed" && pay && pay.verificationNotes) {
                var failNote = document.createElement("div");
                failNote.className = "cell-subtext";
                failNote.style.cssText = "color: #991B1B; margin-top: 4px; max-width: 240px;";
                failNote.textContent = "Reason: " + pay.verificationNotes;
                tdStat.appendChild(failNote);
            } else if (pay && pay.paymentMethodLabel) {
                var methodSub = document.createElement("div");
                methodSub.className = "cell-subtext";
                methodSub.style.marginTop = "4px";
                methodSub.textContent = pay.paymentMethodLabel + (pay.referenceNumber ? (" \u2022 " + pay.referenceNumber) : "");
                tdStat.appendChild(methodSub);
            }

            // 5. Actions
            var tdAct = document.createElement("td");
            var actWrap = document.createElement("div");
            actWrap.className = "table-actions-cell";

            if (row.paymentStatusCode === "unpaid" || row.paymentStatusCode === "failed") {
                var payBtn = document.createElement("button");
                payBtn.type = "button";
                payBtn.className = "btn btn-table-action btn-sm";
                payBtn.textContent = "Submit Payment";
                payBtn.addEventListener("click", function () {
                    openClientPaymentModal(row);
                });
                actWrap.appendChild(payBtn);
            } else if (row.paymentStatusCode === "submitted" && pay) {
                var proofBtn = document.createElement("button");
                proofBtn.type = "button";
                proofBtn.className = "btn btn-secondary btn-sm";
                proofBtn.textContent = "View Proof";
                proofBtn.addEventListener("click", function () {
                    openClientProofPreviewModal(row);
                });
                actWrap.appendChild(proofBtn);
            } else if (row.paymentStatusCode === "verified" && pay) {
                var orBtn = document.createElement("button");
                orBtn.type = "button";
                orBtn.className = "btn btn-table-action btn-sm";
                orBtn.textContent = "Official Receipt";
                orBtn.addEventListener("click", function () {
                    if (window.RoverUIHelpers && typeof window.RoverUIHelpers.openOfficialReceiptModal === "function") {
                        window.RoverUIHelpers.openOfficialReceiptModal(inv, pay);
                    }
                });
                actWrap.appendChild(orBtn);
            }

            var viewInvBtn = document.createElement("button");
            viewInvBtn.type = "button";
            viewInvBtn.className = "btn btn-secondary btn-sm";
            viewInvBtn.textContent = "View Invoice";
            viewInvBtn.addEventListener("click", function () {
                if (window.RoverUIHelpers && typeof window.RoverUIHelpers.openInvoiceBreakdownModal === "function") {
                    window.RoverUIHelpers.openInvoiceBreakdownModal(inv);
                }
            });
            actWrap.appendChild(viewInvBtn);

            tdAct.appendChild(actWrap);

            tr.appendChild(tdInv);
            tr.appendChild(tdBook);
            tr.appendChild(tdNet);
            tr.appendChild(tdStat);
            tr.appendChild(tdAct);
            billingTbody.appendChild(tr);
        });
    }

    async function loadClientData() {
        try {
            var tasks = [
                window.RoverDB.getReservations(),
                window.RoverDB.getNotifications()
            ];
            var hasBillingDom = !!document.getElementById("clientBillingTableBody");
            if (hasBillingDom) {
                tasks.push(window.RoverDB.getClientBillingAndPayments());
            }
            var res = await Promise.all(tasks);
            reservationsCache = res[0];
            notificationsCache = res[1];
            if (hasBillingDom && res[2]) {
                billingDataCache = res[2];
            }
            renderAll();
        } catch (err) {
            notify(window.RoverDB.sanitizeError(err, "Unable to synchronize client portal records."), "error");
        }
    }

    // Multi-Vehicle Builder Modal Controls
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
    var scheduleAvailabilityStripEl = document.getElementById("scheduleAvailabilityStrip");
    var vehicleBuilderBoxEl = document.querySelector("#reservationForm .vehicle-builder-box");

    function getRawTotalRequestedUnits() {
        if (!linesContainer) return 1;
        var rows = Array.prototype.slice.call(linesContainer.querySelectorAll(".vehicle-line-row"));
        return rows.reduce(function (sum, row) {
            var qtyEl = row.querySelector(".booking-line-qty");
            var val = parseInt(qtyEl ? qtyEl.value : "1", 10);
            return sum + (Number.isFinite(val) && val > 0 ? val : 0);
        }, 0);
    }

    function applyScheduleAvailabilityUi(avail) {
        currentScheduleAvailability = avail || null;
        var isFull = Boolean(avail && (avail.is_full || Number(avail.remaining_capacity) <= 0));
        var remCap = avail ? Math.max(0, Number(avail.remaining_capacity || 0)) : null;

        if (vehicleBuilderBoxEl) {
            vehicleBuilderBoxEl.classList.toggle("vehicle-builder-disabled", isFull);
        }

        if (linesContainer) {
            var rows = Array.prototype.slice.call(linesContainer.querySelectorAll(".vehicle-line-row"));
            rows.forEach(function (row) {
                var sel = row.querySelector(".booking-line-model");
                var qty = row.querySelector(".booking-line-qty");
                var rm = row.querySelector(".btn-remove-booking-line");
                if (sel) {
                    sel.disabled = isFull;
                    sel.classList.toggle("schedule-full-disabled", isFull);
                }
                if (qty) {
                    qty.disabled = isFull;
                    qty.classList.toggle("schedule-full-disabled", isFull);
                    qty.max = remCap && remCap > 0 ? String(remCap) : "10";
                }
                if (rm) {
                    rm.disabled = isFull || rows.length <= 1;
                }
            });
        }

        if (addLineBtn) {
            addLineBtn.disabled = isFull;
            addLineBtn.classList.toggle("schedule-full-disabled", isFull);
        }
        if (submitBtn) {
            submitBtn.disabled = isFull;
        }

        if (scheduleAvailabilityStripEl) {
            if (!avail) {
                scheduleAvailabilityStripEl.style.display = "none";
                scheduleAvailabilityStripEl.className = "schedule-availability-strip";
                scheduleAvailabilityStripEl.textContent = "";
            } else if (isFull) {
                scheduleAvailabilityStripEl.style.display = "flex";
                scheduleAvailabilityStripEl.className = "schedule-availability-strip strip-full";
                scheduleAvailabilityStripEl.textContent = "Fully Booked \u2014 0 Units Available for This Schedule";
            } else {
                scheduleAvailabilityStripEl.style.display = "flex";
                scheduleAvailabilityStripEl.className = "schedule-availability-strip strip-available";
                scheduleAvailabilityStripEl.textContent = remCap + (remCap === 1 ? " Unit" : " Units") + " Available for Selected Schedule";
            }
        }

        validateRequestedCapacity();
    }

    function validateRequestedCapacity() {
        if (!currentScheduleAvailability) return true;
        if (currentScheduleAvailability.is_full || Number(currentScheduleAvailability.remaining_capacity) <= 0) {
            if (submitBtn) submitBtn.disabled = true;
            return false;
        }
        var rawUnits = getRawTotalRequestedUnits();
        var remCap = Number(currentScheduleAvailability.remaining_capacity);
        if (rawUnits > remCap) {
            if (errorDiv) {
                errorDiv.textContent = "Requested units (" + rawUnits + ") exceed available fleet capacity (" + remCap + (remCap === 1 ? " unit" : " units") + " available for this schedule).";
                errorDiv.style.display = "block";
            }
            if (submitBtn) submitBtn.disabled = true;
            return false;
        }
        if (errorDiv && String(errorDiv.textContent || "").indexOf("exceed available fleet capacity") !== -1) {
            errorDiv.style.display = "none";
        }
        if (submitBtn) submitBtn.disabled = false;
        return true;
    }

    async function runScheduleAvailabilityCheck() {
        if (!pickupDateInputEl || !returnDateInputEl) return null;
        var startVal = pickupDateInputEl.value;
        var endVal = returnDateInputEl.value;
        if (!startVal || !endVal) {
            applyScheduleAvailabilityUi(null);
            return null;
        }
        var startDt = new Date(startVal);
        var endDt = new Date(endVal);
        if (Number.isNaN(startDt.getTime()) || Number.isNaN(endDt.getTime()) || endDt.getTime() <= startDt.getTime()) {
            applyScheduleAvailabilityUi(null);
            return null;
        }

        var seq = ++availabilitySeq;
        if (scheduleAvailabilityStripEl) {
            scheduleAvailabilityStripEl.style.display = "flex";
            scheduleAvailabilityStripEl.className = "schedule-availability-strip";
            scheduleAvailabilityStripEl.textContent = "Checking schedule unit availability...";
        }

        try {
            var avail = await window.RoverDB.getScheduleAvailability(startDt.toISOString(), endDt.toISOString());
            if (seq !== availabilitySeq) return avail;
            applyScheduleAvailabilityUi(avail);
            return avail;
        } catch (err) {
            if (seq !== availabilitySeq) return null;
            currentScheduleAvailability = null;
            if (scheduleAvailabilityStripEl) {
                scheduleAvailabilityStripEl.style.display = "flex";
                scheduleAvailabilityStripEl.className = "schedule-availability-strip strip-full";
                scheduleAvailabilityStripEl.textContent = window.RoverDB.sanitizeError(err, "Unable to verify schedule availability.");
            }
            return null;
        }
    }

    function scheduleAvailabilityEvaluation() {
        if (availabilityTimer) window.clearTimeout(availabilityTimer);
        availabilityTimer = window.setTimeout(function () {
            runScheduleAvailabilityCheck();
        }, 300);
    }

    function syncRemoveButtonsState() {
        if (!linesContainer) return;
        var isFull = Boolean(currentScheduleAvailability && (currentScheduleAvailability.is_full || Number(currentScheduleAvailability.remaining_capacity) <= 0));
        var rows = linesContainer.querySelectorAll(".vehicle-line-row");
        rows.forEach(function (row) {
            var rmBtn = row.querySelector(".btn-remove-booking-line");
            if (rmBtn) {
                rmBtn.disabled = isFull || rows.length <= 1;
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
        qty.max = (currentScheduleAvailability && Number(currentScheduleAvailability.remaining_capacity) > 0)
            ? String(currentScheduleAvailability.remaining_capacity)
            : "10";
        qty.value = String(Math.max(1, Math.min(10, parseInt(qtyValue || 1, 10) || 1)));
        qty.setAttribute("aria-label", "Unit quantity");

        var rmBtn = document.createElement("button");
        rmBtn.type = "button";
        rmBtn.className = "btn btn-danger-outline btn-sm btn-remove-booking-line";
        rmBtn.textContent = "Remove";

        sel.addEventListener("change", updateBuilderSummary);
        qty.addEventListener("input", function () {
            updateBuilderSummary();
            validateRequestedCapacity();
        });
        rmBtn.addEventListener("click", function () {
            if (linesContainer.querySelectorAll(".vehicle-line-row").length <= 1) return;
            row.remove();
            syncRemoveButtonsState();
            updateBuilderSummary();
            validateRequestedCapacity();
        });

        row.appendChild(sel);
        row.appendChild(qty);
        row.appendChild(rmBtn);
        linesContainer.appendChild(row);
        syncRemoveButtonsState();
        updateBuilderSummary();
        if (currentScheduleAvailability) {
            applyScheduleAvailabilityUi(currentScheduleAvailability);
        }
    }

    if (addLineBtn) {
        addLineBtn.addEventListener("click", function () {
            appendVehicleLineRow("Nissan NV350 Urvan", 1);
        });
    }
    if (pickupDateInputEl) {
        pickupDateInputEl.addEventListener("change", function () {
            updateBuilderSummary();
            scheduleAvailabilityEvaluation();
        });
        pickupDateInputEl.addEventListener("input", scheduleAvailabilityEvaluation);
    }
    if (returnDateInputEl) {
        returnDateInputEl.addEventListener("change", function () {
            updateBuilderSummary();
            scheduleAvailabilityEvaluation();
        });
        returnDateInputEl.addEventListener("input", scheduleAvailabilityEvaluation);
    }

    function openModal() {
        currentEditId = null;
        availabilitySeq++;
        if (modalTitle) modalTitle.textContent = "New Reservation Request";
        if (submitBtn) submitBtn.textContent = "Submit Request";
        if (deleteBtn) deleteBtn.style.display = "none";
        if (errorDiv) errorDiv.style.display = "none";
        var form = document.getElementById("reservationForm");
        if (form) form.reset();
        clearElement(linesContainer);
        applyScheduleAvailabilityUi(null);
        appendVehicleLineRow("Toyota HiAce Commuter", 1);
        if (modal) modal.style.display = "flex";
    }

    function openModalForEdit(res) {
        currentEditId = res.id;
        availabilitySeq++;
        if (modalTitle) modalTitle.textContent = "Revise Reservation Request: " + res.displayId;
        if (submitBtn) submitBtn.textContent = res.statusCode === "needs_correction" ? "Resubmit Request" : "Save Changes";
        if (deleteBtn) {
            var editElig = window.RoverDB.evaluateCancellationEligibility(res);
            deleteBtn.style.display = editElig.showButton ? "inline-flex" : "none";
            deleteBtn.disabled = !editElig.allowed;
            deleteBtn.classList.toggle("btn-cutoff-disabled", editElig.withinCutoff);
            deleteBtn.title = editElig.withinCutoff ? "Within 24h Cutoff" : "Cancel Reservation";
            deleteBtn.textContent = editElig.withinCutoff ? "Cancel Booking (Within 24h Cutoff)" : "Cancel Reservation";
        }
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
        applyScheduleAvailabilityUi(null);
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
        runScheduleAvailabilityCheck();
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
        deleteBtn.addEventListener("click", function () {
            if (!currentEditId || deleteBtn.disabled) return;
            var targetRes = reservationsCache.find(function (r) { return r.id === currentEditId; });
            if (!targetRes) return;
            var editElig = window.RoverDB.evaluateCancellationEligibility(targetRes);
            if (!editElig.allowed) return;
            closeModal();
            if (window.RoverUIHelpers && typeof window.RoverUIHelpers.openCancelReservationModal === "function") {
                window.RoverUIHelpers.openCancelReservationModal(targetRes, async function (updated) {
                    currentScheduleAvailability = null;
                    await loadClientData(updated);
                });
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
            if (currentScheduleAvailability && (currentScheduleAvailability.is_full || Number(currentScheduleAvailability.remaining_capacity) <= 0)) {
                if (errorDiv) {
                    errorDiv.textContent = "Fully Booked \u2014 0 Units Available for This Schedule.";
                    errorDiv.style.display = "block";
                }
                return;
            }
            if (!validateRequestedCapacity()) {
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
    if (searchInput) {
        searchInput.addEventListener("input", function () {
            historyPage = 1;
            renderAll();
        });
    }

    var filterSelect = document.getElementById("statusFilterSelect");
    if (filterSelect) {
        filterSelect.addEventListener("change", function () {
            historyPage = 1;
            renderAll();
        });
    }

    var dashSearchInput = document.getElementById("clientDashSearchInput");
    if (dashSearchInput) {
        dashSearchInput.addEventListener("input", function () {
            dashPage = 1;
            renderAll();
        });
    }

    var dashStatusFilter = document.getElementById("clientDashStatusFilter");
    if (dashStatusFilter) {
        dashStatusFilter.addEventListener("change", function () {
            dashPage = 1;
            renderAll();
        });
    }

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

    // =========================================================================
    // BILLING & PAYMENTS TAB NAVIGATION + PAYMENT SUBMISSION MODALS
    // =========================================================================

    var dashboardPanelEl = document.getElementById("clientDashboardPanel");
    var billingPanelEl = document.getElementById("clientBillingPanel");
    var navDashboardEl = document.getElementById("clientNavDashboard");
    var navBillingEl = document.getElementById("clientNavBilling");

    function switchClientTab(tabName) {
        if (!dashboardPanelEl || !billingPanelEl) return;
        var isBilling = tabName === "billing";
        dashboardPanelEl.style.display = isBilling ? "none" : "block";
        billingPanelEl.style.display = isBilling ? "block" : "none";
        if (navDashboardEl) navDashboardEl.classList.toggle("active", !isBilling);
        if (navBillingEl) navBillingEl.classList.toggle("active", isBilling);
        if (window.history && typeof window.history.replaceState === "function") {
            window.history.replaceState(null, "", isBilling ? "client.html?tab=billing" : "client.html");
        }
    }

    if (navDashboardEl && billingPanelEl) {
        navDashboardEl.addEventListener("click", function (e) {
            e.preventDefault();
            switchClientTab("dashboard");
        });
    }
    if (navBillingEl && billingPanelEl) {
        navBillingEl.addEventListener("click", function (e) {
            e.preventDefault();
            switchClientTab("billing");
        });
    }

    if (billingPanelEl) {
        var initParams = new URLSearchParams(window.location.search);
        if (initParams.get("tab") === "billing" || window.location.hash === "#billing") {
            switchClientTab("billing");
        }
    }

    var clientBillingSearchEl = document.getElementById("clientBillingSearchInput");
    if (clientBillingSearchEl) {
        clientBillingSearchEl.addEventListener("input", function () {
            billingPage = 1;
            renderClientBillingPanel();
        });
    }
    var clientBillingStatusEl = document.getElementById("clientBillingStatusFilter");
    if (clientBillingStatusEl) {
        clientBillingStatusEl.addEventListener("change", function () {
            billingPage = 1;
            renderClientBillingPanel();
        });
    }
    var refreshClientBillingBtn = document.getElementById("refreshClientBillingBtn");
    if (refreshClientBillingBtn) {
        refreshClientBillingBtn.addEventListener("click", async function () {
            await loadClientData();
            notify("Billing & Payments ledger synchronized.", "info");
        });
    }
    var exportClientBillingBtn = document.getElementById("exportClientBillingBtn");
    if (exportClientBillingBtn) {
        exportClientBillingBtn.addEventListener("click", function () {
            var rows = (billingDataCache && billingDataCache.rows) || [];
            var csv = "INVOICE ID,BOOKING REFERENCE,CORRIDOR,NET TOTAL PHP,PAYMENT STATUS,PAYMENT METHOD,REFERENCE NUMBER\n";
            rows.forEach(function (r) {
                var inv = r.invoice;
                var pay = r.activePayment;
                csv += "\"" + inv.displayId + "\",\"" + inv.reservationId + "\",\"" + inv.route + "\",\"" + Number(inv.netTotal || 0).toFixed(2) + "\",\"" + r.paymentStatusLabel + "\",\"" + (pay ? pay.paymentMethodLabel : "") + "\",\"" + (pay ? pay.referenceNumber : "") + "\"\n";
            });
            var blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
            var url = window.URL.createObjectURL(blob);
            var a = document.createElement("a");
            a.href = url;
            a.download = "rover_client_billing_" + Date.now() + ".csv";
            a.click();
            notify("Billing & Payments ledger exported to CSV.", "success");
        });
    }

    var paymentModalEl = document.getElementById("clientPaymentModal");
    var closePaymentModalBtn = document.getElementById("closeClientPaymentModalBtn");
    var cancelPaymentModalBtn = document.getElementById("cancelClientPaymentModalBtn");
    var confirmPaymentSubmitBtn = document.getElementById("confirmClientPaymentSubmitBtn");
    var paymentMethodSelectEl = document.getElementById("paymentMethodSelect");
    var paymentReferenceInputEl = document.getElementById("paymentReferenceInput");
    var paymentReferenceLabelEl = document.getElementById("paymentReferenceLabel");
    var paymentAmountInputEl = document.getElementById("paymentAmountInput");
    var paymentProofInputEl = document.getElementById("paymentProofInput");
    var paymentProofLabelEl = document.getElementById("paymentProofLabel");
    var paymentProofFileHintEl = document.getElementById("paymentProofFileHint");
    var paymentErrorEl = document.getElementById("clientPaymentModalError");

    function syncPaymentMethodRequirements() {
        var m = paymentMethodSelectEl ? paymentMethodSelectEl.value : "online_deposit";
        var isCash = m === "cash";
        if (paymentReferenceLabelEl) {
            paymentReferenceLabelEl.textContent = isCash
                ? "Reference / Check / OR Number (Optional for Cash)"
                : "Reference / Check / OR Number *";
        }
        if (paymentProofLabelEl) {
            paymentProofLabelEl.textContent = isCash
                ? "Payment Proof Upload (.JPG, .PNG, .PDF \u2022 Optional for Cash)"
                : "Payment Proof Upload (.JPG, .PNG, .PDF \u2022 Max 5 MB) *";
        }
        if (paymentProofFileHintEl) {
            paymentProofFileHintEl.textContent = isCash
                ? "Cash settlement proof is optional if settled at the ROVER cashier desk."
                : ("Required for " + fmt.formatLabel(m) + " (JPG, PNG, or PDF up to 5 MB).");
            paymentProofFileHintEl.title = "";
        }
    }

    if (paymentMethodSelectEl) {
        paymentMethodSelectEl.addEventListener("change", syncPaymentMethodRequirements);
    }

    if (paymentProofInputEl) {
        paymentProofInputEl.addEventListener("change", function () {
            var f = paymentProofInputEl.files && paymentProofInputEl.files[0];
            if (!f) return;
            try {
                window.RoverDB.validatePaymentProofFile(f);
                if (paymentErrorEl) paymentErrorEl.style.display = "none";
                if (paymentProofFileHintEl) {
                    var cleanStaged = (fmt && typeof fmt.cleanFileName === "function")
                        ? fmt.cleanFileName(f.name)
                        : f.name;
                    paymentProofFileHintEl.textContent = "Staged: " + cleanStaged + " (" + Math.max(1, Math.round(f.size / 1024)) + " KB)";
                    paymentProofFileHintEl.title = cleanStaged;
                }
            } catch (err) {
                paymentProofInputEl.value = "";
                if (paymentErrorEl) {
                    paymentErrorEl.textContent = window.RoverDB.sanitizeError(err, "Invalid payment proof file.");
                    paymentErrorEl.style.display = "block";
                }
            }
        });
    }

    function openClientPaymentModal(row) {
        if (!paymentModalEl || !row || !row.invoice) return;
        activePaymentRow = row;
        var inv = row.invoice;
        var pay = row.activePayment;

        var titleEl = document.getElementById("clientPaymentModalTitle");
        var invIdEl = document.getElementById("payModalInvoiceId");
        var bookRefEl = document.getElementById("payModalBookingRef");
        var netTotEl = document.getElementById("payModalNetTotal");
        var rejCallout = document.getElementById("paymentRejectionCallout");
        var rejText = document.getElementById("paymentRejectionReasonText");

        if (titleEl) {
            titleEl.textContent = (row.paymentStatusCode === "failed" ? "Resubmit Payment: " : "Submit Payment: ") + inv.displayId;
        }
        if (invIdEl) invIdEl.textContent = inv.displayId;
        if (bookRefEl) bookRefEl.textContent = inv.reservationId;
        if (netTotEl) netTotEl.textContent = fmt.formatCurrencyPhp(inv.netTotal);

        if (rejCallout && rejText) {
            if (row.paymentStatusCode === "failed" && pay) {
                rejText.textContent = pay.verificationNotes || "Administrator requested corrected remittance proof or reference details.";
                rejCallout.style.display = "block";
            } else {
                rejText.textContent = "";
                rejCallout.style.display = "none";
            }
        }

        if (paymentMethodSelectEl) paymentMethodSelectEl.value = (pay && pay.paymentMethodCode) || "online_deposit";
        if (paymentReferenceInputEl) paymentReferenceInputEl.value = "";
        if (paymentAmountInputEl) paymentAmountInputEl.value = Number(inv.netTotal || inv.net_total_php || 0).toFixed(2);
        if (paymentProofInputEl) paymentProofInputEl.value = "";
        if (paymentErrorEl) {
            paymentErrorEl.textContent = "";
            paymentErrorEl.style.display = "none";
        }
        syncPaymentMethodRequirements();
        paymentModalEl.style.display = "flex";
    }

    function closeClientPaymentModal() {
        if (paymentModalEl) paymentModalEl.style.display = "none";
        activePaymentRow = null;
    }

    if (closePaymentModalBtn) closePaymentModalBtn.addEventListener("click", closeClientPaymentModal);
    if (cancelPaymentModalBtn) cancelPaymentModalBtn.addEventListener("click", closeClientPaymentModal);
    if (paymentModalEl) {
        paymentModalEl.addEventListener("click", function (e) {
            if (e.target === paymentModalEl) closeClientPaymentModal();
        });
    }

    if (confirmPaymentSubmitBtn) {
        confirmPaymentSubmitBtn.addEventListener("click", async function () {
            if (!activePaymentRow || !activePaymentRow.invoice) return;
            var inv = activePaymentRow.invoice;
            var method = paymentMethodSelectEl ? paymentMethodSelectEl.value : "online_deposit";
            var refNo = paymentReferenceInputEl ? paymentReferenceInputEl.value.trim() : "";
            var amtVal = paymentAmountInputEl ? parseFloat(paymentAmountInputEl.value) : 0;
            var proofFile = (paymentProofInputEl && paymentProofInputEl.files && paymentProofInputEl.files[0]) || null;

            if (paymentErrorEl) paymentErrorEl.style.display = "none";
            confirmPaymentSubmitBtn.disabled = true;
            var origText = confirmPaymentSubmitBtn.textContent;
            confirmPaymentSubmitBtn.textContent = "Submitting...";

            try {
                await window.RoverDB.submitClientPayment({
                    invoiceId: inv.id,
                    reservationId: inv.reservationUuid || inv.reservation_id,
                    paymentMethod: method,
                    referenceNumber: refNo,
                    amountPhp: amtVal,
                    proofFile: proofFile
                });
                closeClientPaymentModal();
                await loadClientData();
                notify("Payment for Invoice " + inv.displayId + " submitted for Administrator verification.", "success");
            } catch (err) {
                if (paymentErrorEl) {
                    paymentErrorEl.textContent = window.RoverDB.sanitizeError(err, "Unable to submit payment.");
                    paymentErrorEl.style.display = "block";
                }
            } finally {
                confirmPaymentSubmitBtn.disabled = false;
                confirmPaymentSubmitBtn.textContent = origText;
            }
        });
    }

    // Proof Preview Modal for Submitted payments
    var proofModalEl = document.getElementById("clientProofPreviewModal");
    var closeProofModalBtn = document.getElementById("closeClientProofModalBtn");
    var dismissProofModalBtn = document.getElementById("dismissClientProofModalBtn");

    function closeClientProofModal() {
        if (proofModalEl) proofModalEl.style.display = "none";
    }
    if (closeProofModalBtn) closeProofModalBtn.addEventListener("click", closeClientProofModal);
    if (dismissProofModalBtn) dismissProofModalBtn.addEventListener("click", closeClientProofModal);
    if (proofModalEl) {
        proofModalEl.addEventListener("click", function (e) {
            if (e.target === proofModalEl) closeClientProofModal();
        });
    }

    async function openClientProofPreviewModal(row) {
        if (!proofModalEl || !row || !row.activePayment) return;
        var inv = row.invoice;
        var pay = row.activePayment;
        var titleEl = document.getElementById("clientProofModalTitle");
        var subEl = document.getElementById("clientProofModalSub");
        var metaGrid = document.getElementById("clientProofMetaGrid");
        var viewerBox = document.getElementById("clientProofViewerBox");

        if (titleEl) titleEl.textContent = "Submitted Payment: " + inv.displayId;
        if (subEl) subEl.textContent = "Status: " + pay.verificationStatusLabel + " \u2022 Booking " + inv.reservationId;

        if (metaGrid) {
            clearElement(metaGrid);
            var addMeta = function (lbl, val) {
                var d = document.createElement("div");
                var l = document.createElement("div");
                l.className = "modal-label";
                l.textContent = lbl;
                var v = document.createElement("div");
                v.style.cssText = "font-size: 0.9375rem; font-weight: 600; color: #0F172A;";
                v.textContent = val || "\u2014";
                d.appendChild(l);
                d.appendChild(v);
                metaGrid.appendChild(d);
            };
            addMeta("Payment Method", pay.paymentMethodLabel);
            addMeta("Reference / Check / OR No.", pay.referenceNumber || "Cash Settlement");
            addMeta("Submitted Amount (PHP)", fmt.formatCurrencyPhp(pay.amountPhp));
            addMeta("Submitted At", window.RoverDB.formatSingleDateTime(pay.submittedAt));
        }

        if (viewerBox) {
            clearElement(viewerBox);
            if (!pay.proofPath) {
                var noProof = document.createElement("div");
                noProof.style.cssText = "color: #475569; padding: 1.5rem 1rem; font-weight: 500;";
                noProof.textContent = "No file uploaded \u2014 Cash settlement";
                viewerBox.appendChild(noProof);
            } else {
                var loadingEl = document.createElement("div");
                loadingEl.style.cssText = "color: #475569; padding: 1.5rem 1rem;";
                loadingEl.textContent = "Generating signed proof preview...";
                viewerBox.appendChild(loadingEl);

                try {
                    var signedUrl = await window.RoverDB.getPaymentProofSignedUrl(pay.proofPath);
                    clearElement(viewerBox);
                    var cleanProofName = (fmt && typeof fmt.cleanFileName === "function")
                        ? fmt.cleanFileName(pay.proofPath)
                        : (String(pay.proofPath || "").split("/").pop() || "attachment");
                    var proofDocCard = document.createElement("div");
                    proofDocCard.className = "rover-doc-card";
                    proofDocCard.style.marginBottom = "12px";
                    proofDocCard.title = cleanProofName;

                    var pIcon = document.createElement("span");
                    pIcon.className = "rover-doc-icon";
                    pIcon.setAttribute("aria-hidden", "true");
                    var svgNs = "http://www.w3.org/2000/svg";
                    var pSvg = document.createElementNS(svgNs, "svg");
                    pSvg.setAttribute("width", "16");
                    pSvg.setAttribute("height", "16");
                    pSvg.setAttribute("viewBox", "0 0 24 24");
                    pSvg.setAttribute("fill", "none");
                    pSvg.setAttribute("stroke", "currentColor");
                    pSvg.setAttribute("stroke-width", "2");
                    var pp1 = document.createElementNS(svgNs, "path");
                    pp1.setAttribute("d", "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z");
                    var ppl1 = document.createElementNS(svgNs, "polyline");
                    ppl1.setAttribute("points", "14 2 14 8 20 8");
                    pSvg.appendChild(pp1);
                    pSvg.appendChild(ppl1);
                    pIcon.appendChild(pSvg);

                    var pDetails = document.createElement("div");
                    pDetails.className = "rover-doc-details";
                    var pTitle = document.createElement("span");
                    pTitle.className = "rover-doc-title";
                    pTitle.textContent = "Uploaded Settlement Proof";
                    var pName = document.createElement("span");
                    pName.className = "rover-doc-filename";
                    pName.textContent = cleanProofName;
                    pName.title = cleanProofName;
                    var pAccess = document.createElement("span");
                    pAccess.className = "rover-doc-access";
                    pAccess.textContent = "\u2022 Signed Access";
                    pDetails.appendChild(pTitle);
                    pDetails.appendChild(pName);
                    pDetails.appendChild(pAccess);
                    proofDocCard.appendChild(pIcon);
                    proofDocCard.appendChild(pDetails);
                    viewerBox.appendChild(proofDocCard);

                    if (/\.(png|jpe?g|webp)$/i.test(pay.proofPath)) {
                        var img = document.createElement("img");
                        img.src = signedUrl;
                        img.alt = "Uploaded payment proof";
                        img.style.cssText = "max-width: 100%; max-height: 320px; border-radius: 6px; border: 1px solid #CBD5E1; display: block; margin: 0 auto 10px auto;";
                        viewerBox.appendChild(img);
                    }
                    var link = document.createElement("a");
                    link.href = signedUrl;
                    link.target = "_blank";
                    link.rel = "noopener noreferrer";
                    link.className = "btn btn-secondary btn-sm";
                    link.textContent = /\.pdf$/i.test(pay.proofPath) ? "Open Signed PDF Proof" : "Open Full-Size Proof";
                    viewerBox.appendChild(link);
                } catch (err) {
                    clearElement(viewerBox);
                    var errP = document.createElement("div");
                    errP.style.color = "#991B1B";
                    errP.textContent = window.RoverDB.sanitizeError(err, "Unable to load signed proof preview.");
                    viewerBox.appendChild(errP);
                }
            }
        }

        proofModalEl.style.display = "flex";
    }

    await loadClientData();
});
