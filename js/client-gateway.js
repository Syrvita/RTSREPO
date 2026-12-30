/**
 * ROVER FLEET SYSTEMS - CLIENT GATEWAY CONTROLLER (js/client-gateway.js)
 * Scoped Multi-Page Architecture (MPA)
 * Handles Multi-Vehicle Corporate Shuttle Booking & Client Dashboard
 */

document.addEventListener("DOMContentLoaded", async function () {
    // 1. Server-Verified RBAC Route Protection (Client only)
    var sessionCtx = await window.RoverDB.requireAuth("client");
    if (!sessionCtx) return;
    if (window.RoverProfileSettings) window.RoverProfileSettings.init(sessionCtx.profile, sessionCtx.driver);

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

    var routeState = {
        pickupLat: null,
        pickupLng: null,
        destinationLat: null,
        destinationLng: null,
        estimatedDistanceKm: null,
        estimatedDurationText: null
    };
    var routeStops = [];
    var MAX_ROUTE_STOPS = 5;
    var reservationRouteMap = null;
    var pickupRouteMarker = null;
    var destRouteMarker = null;
    var reservationRoutePolylines = [];
    var routeWidgetsReady = false;
    var routeWidgetsInitializing = false;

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
        disabledBtn.setAttribute("aria-disabled", "true");
        disabledBtn.title = "Cancellations must be submitted at least 24 hours before scheduled pickup";
        disabledBtn.setAttribute("aria-label", "Cancel Booking \u2014 Cancellations must be submitted at least 24 hours before scheduled pickup");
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
                    freshCancelBtn.setAttribute("aria-disabled", "false");
                    freshCancelBtn.classList.remove("btn-cutoff-disabled");
                    freshCancelBtn.style.marginRight = "auto";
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
                    freshCancelBtn.setAttribute("aria-disabled", "true");
                    freshCancelBtn.classList.add("btn-cutoff-disabled");
                    freshCancelBtn.title = "Cancellations must be submitted at least 24 hours before scheduled pickup";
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

    // Redesigned New Reservation Request Modal, Custom Calendar & Cascading Fleet Builder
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
    var totalCapacityLabel = document.getElementById("bookingTotalCapacityLabel");
    var estRateLabel = document.getElementById("bookingEstRateLabel");
    var scheduleAvailabilityStripEl = document.getElementById("scheduleAvailabilityStrip");
    var vehicleBuilderBoxEl = document.querySelector("#reservationForm .vehicle-builder-box");

    var pickupDateTriggerEl = document.getElementById("pickupDateTrigger");
    var pickupDateDisplayEl = document.getElementById("pickupDateDisplay");
    var pickupDateValueEl = document.getElementById("pickupDateValue");
    var pickupCalendarPopoverEl = document.getElementById("pickupCalendarPopover");
    var pickupHourSelectEl = document.getElementById("pickupHourSelect");
    var pickupMinuteSelectEl = document.getElementById("pickupMinuteSelect");
    var pickupPeriodSelectEl = document.getElementById("pickupPeriodSelect");

    var returnDateTriggerEl = document.getElementById("returnDateTrigger");
    var returnDateDisplayEl = document.getElementById("returnDateDisplay");
    var returnDateValueEl = document.getElementById("returnDateValue");
    var returnCalendarPopoverEl = document.getElementById("returnCalendarPopover");
    var returnHourSelectEl = document.getElementById("returnHourSelect");
    var returnMinuteSelectEl = document.getElementById("returnMinuteSelect");
    var returnPeriodSelectEl = document.getElementById("returnPeriodSelect");

    var calendarViewState = {
        pickup: { open: false, year: 2026, month: 0 },
        return: { open: false, year: 2026, month: 0 }
    };

    function pad2(n) {
        return (n < 10 ? "0" : "") + n;
    }

    function getTomorrowLocalStart() {
        var now = new Date();
        return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 0);
    }

    function formatYmd(dateObj) {
        return dateObj.getFullYear() + "-" + pad2(dateObj.getMonth() + 1) + "-" + pad2(dateObj.getDate());
    }

    function parseYmd(ymd) {
        var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || "").trim());
        if (!m) return null;
        var y = parseInt(m[1], 10);
        var mo = parseInt(m[2], 10) - 1;
        var d = parseInt(m[3], 10);
        var dt = new Date(y, mo, d, 0, 0, 0, 0);
        if (dt.getFullYear() !== y || dt.getMonth() !== mo || dt.getDate() !== d) return null;
        return dt;
    }

    function formatHumanDate(ymd) {
        var dt = parseYmd(ymd);
        if (!dt) return "Select date";
        return dt.toLocaleDateString("en-PH", {
            weekday: "short",
            month: "short",
            day: "numeric",
            year: "numeric"
        });
    }

    function getMinSelectableDate(which) {
        var tomorrow = getTomorrowLocalStart();
        if (which === "return") {
            var pDate = parseYmd(pickupDateValueEl ? pickupDateValueEl.value : "");
            if (pDate && pDate.getTime() > tomorrow.getTime()) {
                return pDate;
            }
        }
        return tomorrow;
    }

    function setPickerYmd(which, ymd) {
        var valEl = which === "pickup" ? pickupDateValueEl : returnDateValueEl;
        var dispEl = which === "pickup" ? pickupDateDisplayEl : returnDateDisplayEl;
        var dt = parseYmd(ymd);
        if (valEl) valEl.value = dt ? formatYmd(dt) : "";
        if (dispEl) dispEl.textContent = dt ? formatHumanDate(ymd) : (which === "pickup" ? "Select pickup date" : "Select return date");
        if (dt) {
            calendarViewState[which].year = dt.getFullYear();
            calendarViewState[which].month = dt.getMonth();
        }
    }

    function setScheduleFromDate(which, dtObj) {
        var hSel = which === "pickup" ? pickupHourSelectEl : returnHourSelectEl;
        var mSel = which === "pickup" ? pickupMinuteSelectEl : returnMinuteSelectEl;
        var pSel = which === "pickup" ? pickupPeriodSelectEl : returnPeriodSelectEl;
        if (!dtObj || Number.isNaN(dtObj.getTime())) return;

        setPickerYmd(which, formatYmd(dtObj));

        var rawH = dtObj.getHours();
        var period = rawH >= 12 ? "PM" : "AM";
        var h12 = rawH % 12;
        if (h12 === 0) h12 = 12;
        var snappedMin = Math.floor(dtObj.getMinutes() / 10) * 10;

        if (hSel) hSel.value = pad2(h12);
        if (mSel) mSel.value = pad2(snappedMin);
        if (pSel) pSel.value = period;
    }

    function composeScheduleDateTime(which) {
        var valEl = which === "pickup" ? pickupDateValueEl : returnDateValueEl;
        var hSel = which === "pickup" ? pickupHourSelectEl : returnHourSelectEl;
        var mSel = which === "pickup" ? pickupMinuteSelectEl : returnMinuteSelectEl;
        var pSel = which === "pickup" ? pickupPeriodSelectEl : returnPeriodSelectEl;

        var dateOnly = parseYmd(valEl ? valEl.value : "");
        if (!dateOnly) return null;

        var h12 = parseInt(hSel ? hSel.value : "8", 10);
        var min = parseInt(mSel ? mSel.value : "0", 10);
        var period = pSel ? pSel.value : "AM";

        if (!Number.isFinite(h12) || h12 < 1 || h12 > 12) return null;
        if (!Number.isFinite(min) || min % 10 !== 0 || min < 0 || min > 50) return null;

        var h24 = h12 % 12;
        if (period === "PM") h24 += 12;

        return new Date(dateOnly.getFullYear(), dateOnly.getMonth(), dateOnly.getDate(), h24, min, 0, 0);
    }

    function closeAllCalendars() {
        calendarViewState.pickup.open = false;
        calendarViewState.return.open = false;
        if (pickupCalendarPopoverEl) pickupCalendarPopoverEl.style.display = "none";
        if (returnCalendarPopoverEl) returnCalendarPopoverEl.style.display = "none";
        if (pickupDateTriggerEl) pickupDateTriggerEl.setAttribute("aria-expanded", "false");
        if (returnDateTriggerEl) returnDateTriggerEl.setAttribute("aria-expanded", "false");
    }

    function renderCalendarPopover(which) {
        var pop = which === "pickup" ? pickupCalendarPopoverEl : returnCalendarPopoverEl;
        if (!pop) return;
        clearElement(pop);

        var st = calendarViewState[which];
        var minDate = getMinSelectableDate(which);
        if (st.year < minDate.getFullYear() || (st.year === minDate.getFullYear() && st.month < minDate.getMonth())) {
            st.year = minDate.getFullYear();
            st.month = minDate.getMonth();
        }

        var selectedYmd = (which === "pickup" ? pickupDateValueEl : returnDateValueEl)?.value || "";

        var header = document.createElement("div");
        header.className = "rover-cal-header";

        var prevBtn = document.createElement("button");
        prevBtn.type = "button";
        prevBtn.className = "rover-cal-nav-btn";
        prevBtn.setAttribute("aria-label", "Previous month");
        prevBtn.textContent = "\u2039";
        var canGoPrev = st.year > minDate.getFullYear() || (st.year === minDate.getFullYear() && st.month > minDate.getMonth());
        prevBtn.disabled = !canGoPrev;
        prevBtn.addEventListener("click", function (e) {
            e.stopPropagation();
            if (!canGoPrev) return;
            st.month -= 1;
            if (st.month < 0) { st.month = 11; st.year -= 1; }
            renderCalendarPopover(which);
        });

        var monthTitle = document.createElement("div");
        monthTitle.className = "rover-cal-month-label";
        var headerDt = new Date(st.year, st.month, 1);
        monthTitle.textContent = headerDt.toLocaleDateString("en-PH", { month: "long", year: "numeric" });

        var nextBtn = document.createElement("button");
        nextBtn.type = "button";
        nextBtn.className = "rover-cal-nav-btn";
        nextBtn.setAttribute("aria-label", "Next month");
        nextBtn.textContent = "\u203A";
        nextBtn.addEventListener("click", function (e) {
            e.stopPropagation();
            st.month += 1;
            if (st.month > 11) { st.month = 0; st.year += 1; }
            renderCalendarPopover(which);
        });

        header.appendChild(prevBtn);
        header.appendChild(monthTitle);
        header.appendChild(nextBtn);
        pop.appendChild(header);

        var weekdays = document.createElement("div");
        weekdays.className = "rover-cal-weekdays";
        ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].forEach(function (wd) {
            var sp = document.createElement("span");
            sp.textContent = wd;
            weekdays.appendChild(sp);
        });
        pop.appendChild(weekdays);

        var grid = document.createElement("div");
        grid.className = "rover-cal-grid";

        var firstDayOfWeek = new Date(st.year, st.month, 1).getDay();
        for (var blank = 0; blank < firstDayOfWeek; blank++) {
            var emptyCell = document.createElement("div");
            emptyCell.className = "rover-cal-empty";
            grid.appendChild(emptyCell);
        }

        var daysInMonth = new Date(st.year, st.month + 1, 0).getDate();
        for (var d = 1; d <= daysInMonth; d++) {
            (function (dayNum) {
                var cellDt = new Date(st.year, st.month, dayNum, 0, 0, 0, 0);
                var ymd = formatYmd(cellDt);
                var isDisabled = cellDt.getTime() < minDate.getTime();
                var btn = document.createElement("button");
                btn.type = "button";
                btn.className = "rover-cal-day" + (isDisabled ? " is-disabled" : "") + (!isDisabled && ymd === selectedYmd ? " is-selected" : "");
                btn.textContent = String(dayNum);
                btn.setAttribute("data-date", ymd);
                if (isDisabled) {
                    btn.disabled = true;
                    btn.title = "Unavailable date";
                } else {
                    btn.addEventListener("click", function (e) {
                        e.stopPropagation();
                        setPickerYmd(which, ymd);
                        if (which === "pickup") {
                            var curRet = parseYmd(returnDateValueEl ? returnDateValueEl.value : "");
                            if (!curRet || curRet.getTime() < cellDt.getTime()) {
                                setPickerYmd("return", ymd);
                            }
                        }
                        closeAllCalendars();
                        updateBuilderSummary();
                        scheduleAvailabilityEvaluation();
                    });
                }
                grid.appendChild(btn);
            })(d);
        }

        pop.appendChild(grid);
    }

    function toggleCalendarPopover(which) {
        var wasOpen = calendarViewState[which].open;
        closeAllCalendars();
        if (wasOpen) return;
        calendarViewState[which].open = true;
        renderCalendarPopover(which);
        var pop = which === "pickup" ? pickupCalendarPopoverEl : returnCalendarPopoverEl;
        var trig = which === "pickup" ? pickupDateTriggerEl : returnDateTriggerEl;
        if (pop) pop.style.display = "block";
        if (trig) trig.setAttribute("aria-expanded", "true");
    }

    if (pickupDateTriggerEl) {
        pickupDateTriggerEl.addEventListener("click", function (e) {
            e.stopPropagation();
            toggleCalendarPopover("pickup");
        });
    }
    if (returnDateTriggerEl) {
        returnDateTriggerEl.addEventListener("click", function (e) {
            e.stopPropagation();
            toggleCalendarPopover("return");
        });
    }
    document.addEventListener("click", function (e) {
        if (!e.target || !e.target.closest) {
            closeAllCalendars();
            return;
        }
        if (!e.target.closest(".schedule-composite-group")) {
            closeAllCalendars();
        }
    });
    document.addEventListener("keydown", function (e) {
        if (e.key === "Escape") closeAllCalendars();
    });

    function getRawTotalRequestedUnits() {
        if (!linesContainer) return 1;
        var rows = Array.prototype.slice.call(linesContainer.querySelectorAll(".vehicle-line-card"));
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
            var rows = Array.prototype.slice.call(linesContainer.querySelectorAll(".vehicle-line-card"));
            rows.forEach(function (row) {
                var baseSel = row.querySelector(".booking-line-base-model");
                var varSel = row.querySelector(".booking-line-variant");
                var qty = row.querySelector(".booking-line-qty");
                var rm = row.querySelector(".btn-remove-booking-line");
                if (baseSel) {
                    baseSel.disabled = isFull;
                    baseSel.classList.toggle("schedule-full-disabled", isFull);
                }
                if (varSel) {
                    varSel.disabled = isFull;
                    varSel.classList.toggle("schedule-full-disabled", isFull);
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
        var startDt = composeScheduleDateTime("pickup");
        var endDt = composeScheduleDateTime("return");
        if (!startDt || !endDt || endDt.getTime() <= startDt.getTime()) {
            applyScheduleAvailabilityUi(null);
            return null;
        }

        var tomorrowStart = getTomorrowLocalStart();
        if (startDt.getTime() < tomorrowStart.getTime()) {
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
            if (avail && currentEditId && Array.isArray(reservationsCache)) {
                var editedRes = reservationsCache.find(function (r) { return r.id === currentEditId; });
                if (editedRes && window.RoverAvailability && typeof window.RoverAvailability.windowsOverlap === "function" &&
                    window.RoverAvailability.windowsOverlap(startDt.toISOString(), endDt.toISOString(), editedRes.start_datetime, editedRes.end_datetime, 0)) {
                    var ownUnits = (editedRes.activeAllocations && editedRes.activeAllocations.length > 0)
                        ? editedRes.activeAllocations.length
                        : (Number(editedRes.unitCount) || 1);
                    var adjustedRem = Number(avail.remaining_capacity || 0) + ownUnits;
                    if (Number.isFinite(Number(avail.total_capacity)) && Number(avail.total_capacity) > 0) {
                        adjustedRem = Math.min(Number(avail.total_capacity), adjustedRem);
                    }
                    avail = Object.assign({}, avail, {
                        remaining_capacity: adjustedRem,
                        is_full: adjustedRem <= 0
                    });
                }
            }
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
        var rows = linesContainer.querySelectorAll(".vehicle-line-card");
        rows.forEach(function (row) {
            var rmBtn = row.querySelector(".btn-remove-booking-line");
            if (rmBtn) {
                rmBtn.disabled = isFull || rows.length <= 1;
            }
        });
    }

    function readVehicleLinesFromBuilder() {
        var cat = window.RoverVehicleCatalog;
        if (!linesContainer) {
            var defVar = cat ? cat.getVariants("Toyota HiAce")[0] : null;
            return [{
                baseModel: "Toyota HiAce",
                canonicalModel: "Toyota HiAce Commuter",
                model: "Toyota HiAce Commuter",
                variantLabel: defVar ? defVar.label : "Commuter (Standard \u2014 15 Seats)",
                variantFullLabel: defVar ? defVar.fullLabel : "Toyota HiAce \u2014 Commuter (Standard \u2014 15 Seats)",
                capacity: defVar ? defVar.capacity : 15,
                dailyRatePhp: defVar ? defVar.dailyRatePhp : 5500,
                quantity: 1
            }];
        }
        var rows = Array.prototype.slice.call(linesContainer.querySelectorAll(".vehicle-line-card"));
        return rows.map(function (row) {
            var baseSel = row.querySelector(".booking-line-base-model");
            var varSel = row.querySelector(".booking-line-variant");
            var qtyEl = row.querySelector(".booking-line-qty");
            var baseVal = baseSel ? baseSel.value : "Toyota HiAce";
            var varIdOrLbl = varSel ? varSel.value : "";
            var variant = cat ? cat.findVariant(baseVal, varIdOrLbl) : null;
            var qty = Math.max(1, Math.min(10, parseInt(qtyEl ? qtyEl.value : "1", 10) || 1));
            return {
                baseModel: baseVal,
                canonicalModel: variant ? variant.canonicalModel : window.RoverDB.resolveCanonicalModel(baseVal),
                model: variant ? variant.canonicalModel : window.RoverDB.resolveCanonicalModel(baseVal),
                variantLabel: variant ? variant.label : varIdOrLbl,
                variantFullLabel: variant ? variant.fullLabel : baseVal,
                capacity: variant ? variant.capacity : 14,
                dailyRatePhp: variant ? variant.dailyRatePhp : 5500,
                quantity: qty
            };
        });
    }

    function updateBuilderSummary() {
        var lines = readVehicleLinesFromBuilder();
        var totalUnits = 0;
        var totalCap = 0;
        var dailyRateSum = 0;

        if (linesContainer) {
            var cards = Array.prototype.slice.call(linesContainer.querySelectorAll(".vehicle-line-card"));
            cards.forEach(function (card, idx) {
                var ln = lines[idx];
                var badge = card.querySelector(".vehicle-line-meta-badge");
                if (badge && ln) {
                    var lineCap = ln.capacity * ln.quantity;
                    badge.textContent = lineCap + (lineCap === 1 ? " Seat" : " Seats") + " (" + ln.capacity + "/unit) \u2022 Est. Rate: " + fmt.formatCurrencyPhp(ln.dailyRatePhp) + " / day";
                }
            });
        }

        lines.forEach(function (line) {
            totalUnits += line.quantity;
            totalCap += line.capacity * line.quantity;
            dailyRateSum += line.dailyRatePhp * line.quantity;
        });

        var pDt = composeScheduleDateTime("pickup");
        var rDt = composeScheduleDateTime("return");
        var days = window.RoverDB.computeBillableDays(
            pDt ? pDt.toISOString() : null,
            rDt ? rDt.toISOString() : null
        );
        var estTotal = Math.round(dailyRateSum * days * 100) / 100;

        if (totalUnitsLabel) {
            totalUnitsLabel.textContent = totalUnits + " " + (totalUnits === 1 ? "Unit" : "Units");
        }
        if (totalCapacityLabel) {
            totalCapacityLabel.textContent = totalCap + (totalCap === 1 ? " Seat" : " Seats");
        }
        if (estRateLabel) {
            estRateLabel.textContent = fmt.formatCurrencyPhp(estTotal) + " (" + days + (days === 1 ? " day)" : " days)");
        }
        return { lines: lines, totalUnits: totalUnits, totalCap: totalCap, estTotal: estTotal };
    }

    function populateVariantSelectOptions(varSel, baseModel, selectedVariantVal) {
        if (!varSel) return;
        clearElement(varSel);
        var cat = window.RoverVehicleCatalog;
        var variants = cat ? cat.getVariants(baseModel) : [];
        variants.forEach(function (v) {
            var opt = document.createElement("option");
            opt.value = v.label;
            opt.textContent = v.label;
            varSel.appendChild(opt);
        });
        if (selectedVariantVal && cat) {
            var match = cat.findVariant(baseModel, selectedVariantVal);
            if (match) varSel.value = match.label;
        }
    }

    function appendVehicleLineRow(baseModelVal, variantLabelVal, qtyValue) {
        if (!linesContainer) return;
        var cat = window.RoverVehicleCatalog;
        var card = document.createElement("div");
        card.className = "vehicle-line-card";

        var controls = document.createElement("div");
        controls.className = "vehicle-line-controls";

        var baseField = document.createElement("div");
        baseField.className = "vehicle-line-field";
        function setLabelWithRequired(labelEl, text, isRequired) {
            if (!labelEl) return;
            labelEl.textContent = isRequired ? (text + " ") : text;
            if (isRequired) {
                var star = document.createElement("span");
                star.className = "required-asterisk";
                star.setAttribute("aria-hidden", "true");
                star.textContent = "*";
                labelEl.appendChild(star);
            }
        }

        var baseLbl = document.createElement("label");
        baseLbl.className = "modal-label";
        setLabelWithRequired(baseLbl, "Base Model", true);
        var baseSel = document.createElement("select");
        baseSel.className = "booking-line-base-model modal-input";
        (cat ? cat.getBaseModels() : ["Toyota HiAce", "Nissan NV350 Urvan", "Hyundai Grand Starex / Staria", "Mitsubishi L300", "Isuzu Traviz"]).forEach(function (bm) {
            var opt = document.createElement("option");
            opt.value = bm;
            opt.textContent = bm;
            baseSel.appendChild(opt);
        });
        if (baseModelVal) baseSel.value = baseModelVal;
        baseField.appendChild(baseLbl);
        baseField.appendChild(baseSel);

        var varField = document.createElement("div");
        varField.className = "vehicle-line-field";
        var varLbl = document.createElement("label");
        varLbl.className = "modal-label";
        setLabelWithRequired(varLbl, "Specific Variant", true);
        var varSel = document.createElement("select");
        varSel.className = "booking-line-variant modal-input";
        populateVariantSelectOptions(varSel, baseSel.value, variantLabelVal);
        varField.appendChild(varLbl);
        varField.appendChild(varSel);

        var qtyField = document.createElement("div");
        qtyField.className = "vehicle-line-field";
        var qtyLbl = document.createElement("label");
        qtyLbl.className = "modal-label";
        setLabelWithRequired(qtyLbl, "Qty", true);
        var qty = document.createElement("input");
        qty.type = "number";
        qty.className = "booking-line-qty modal-input";
        qty.min = "1";
        qty.max = (currentScheduleAvailability && Number(currentScheduleAvailability.remaining_capacity) > 0)
            ? String(currentScheduleAvailability.remaining_capacity)
            : "10";
        qty.value = String(Math.max(1, Math.min(10, parseInt(qtyValue || 1, 10) || 1)));
        qty.setAttribute("aria-label", "Unit quantity");
        qtyField.appendChild(qtyLbl);
        qtyField.appendChild(qty);

        var rmBtn = document.createElement("button");
        rmBtn.type = "button";
        rmBtn.className = "btn btn-danger-outline btn-sm btn-remove-booking-line";
        rmBtn.textContent = "Remove";

        var metaBadge = document.createElement("div");
        metaBadge.className = "vehicle-line-meta-badge";

        baseSel.addEventListener("change", function () {
            populateVariantSelectOptions(varSel, baseSel.value, null);
            updateBuilderSummary();
        });
        varSel.addEventListener("change", updateBuilderSummary);
        qty.addEventListener("input", function () {
            updateBuilderSummary();
            validateRequestedCapacity();
        });
        rmBtn.addEventListener("click", function () {
            if (linesContainer.querySelectorAll(".vehicle-line-card").length <= 1) return;
            card.remove();
            syncRemoveButtonsState();
            updateBuilderSummary();
            validateRequestedCapacity();
        });

        controls.appendChild(baseField);
        controls.appendChild(varField);
        controls.appendChild(qtyField);
        controls.appendChild(rmBtn);
        card.appendChild(controls);
        card.appendChild(metaBadge);
        linesContainer.appendChild(card);

        syncRemoveButtonsState();
        updateBuilderSummary();
        if (currentScheduleAvailability) {
            applyScheduleAvailabilityUi(currentScheduleAvailability);
        }
    }

    if (addLineBtn) {
        addLineBtn.addEventListener("click", function () {
            appendVehicleLineRow("Nissan NV350 Urvan", null, 1);
        });
    }

    [pickupHourSelectEl, pickupMinuteSelectEl, pickupPeriodSelectEl, returnHourSelectEl, returnMinuteSelectEl, returnPeriodSelectEl].forEach(function (sel) {
        if (!sel) return;
        sel.addEventListener("change", function () {
            updateBuilderSummary();
            scheduleAvailabilityEvaluation();
        });
    });

    var pickupLocEl = document.getElementById("pickupLocationInput");
    var destLocEl = document.getElementById("destinationInput");
    var pickupAutocompleteHostEl = document.getElementById("pickupAutocompleteHost");
    var destAutocompleteHostEl = document.getElementById("destinationAutocompleteHost");
    var pickupSelectedReadoutEl = document.getElementById("pickupSelectedReadout");
    var destSelectedReadoutEl = document.getElementById("destinationSelectedReadout");
    var reservationRouteMapEl = document.getElementById("reservationRouteMap");
    var estDistanceTextEl = document.getElementById("reservationEstDistanceText");
    var estDurationTextEl = document.getElementById("reservationEstDurationText");
    var routeStopsContainerEl = document.getElementById("routeStopsContainer");
    var addRouteStopBtnEl = document.getElementById("btnAddRouteStop");

    function updateRouteSummaryBar(distKm, durText) {
        routeState.estimatedDistanceKm = (distKm !== null && distKm !== undefined && Number.isFinite(Number(distKm)))
            ? Number(distKm) : null;
        routeState.estimatedDurationText = durText ? String(durText).trim() : null;
        if (estDistanceTextEl) {
            estDistanceTextEl.textContent = routeState.estimatedDistanceKm !== null
                ? (routeState.estimatedDistanceKm.toFixed(1) + " km")
                : "-- km";
        }
        if (estDurationTextEl) {
            estDurationTextEl.textContent = routeState.estimatedDurationText || "--";
        }
    }

    function syncReadoutText(which, text) {
        var readoutEl = which === "pickup" ? pickupSelectedReadoutEl : destSelectedReadoutEl;
        if (!readoutEl) return;
        var clean = String(text || "").trim();
        if (routeWidgetsReady && clean) {
            readoutEl.textContent = "Selected: " + clean;
            readoutEl.style.display = "block";
        } else {
            readoutEl.textContent = "";
            readoutEl.style.display = "none";
        }
    }

    function clearRouteVisuals() {
        if (pickupRouteMarker && typeof pickupRouteMarker.setMap === "function") {
            pickupRouteMarker.setMap(null);
            pickupRouteMarker = null;
        }
        if (destRouteMarker && typeof destRouteMarker.setMap === "function") {
            destRouteMarker.setMap(null);
            destRouteMarker = null;
        }
        routeStops.forEach(function (st) {
            if (st.marker && typeof st.marker.setMap === "function") {
                st.marker.setMap(null);
                st.marker = null;
            }
        });
        if (Array.isArray(reservationRoutePolylines)) {
            reservationRoutePolylines.forEach(function (poly) {
                if (poly && typeof poly.setMap === "function") poly.setMap(null);
            });
        }
        reservationRoutePolylines = [];
    }

    function syncStopButtonsAndLabels() {
        routeStops.forEach(function (st, idx) {
            var numLabel = String(idx + 1);
            if (st.badgeEl) st.badgeEl.textContent = numLabel;
            if (st.inputEl) st.inputEl.placeholder = "Stop " + numLabel + " address...";
            if (st.readoutEl) {
                if (routeWidgetsReady && st.address) {
                    st.readoutEl.textContent = "Stop " + numLabel + ": " + st.address;
                    st.readoutEl.style.display = "block";
                } else {
                    st.readoutEl.textContent = "";
                    st.readoutEl.style.display = "none";
                }
            }
        });
        if (addRouteStopBtnEl) {
            addRouteStopBtnEl.disabled = routeStops.length >= MAX_ROUTE_STOPS;
        }
    }

    function clearAllRouteStops() {
        routeStops.forEach(function (st) {
            if (st.marker && typeof st.marker.setMap === "function") {
                st.marker.setMap(null);
            }
        });
        routeStops = [];
        clearElement(routeStopsContainerEl);
        syncStopButtonsAndLabels();
    }

    async function mountAutocompleteOnStop(st, idx) {
        if (!st || !st.hostEl || !window.RoverMaps || !routeWidgetsReady || st.autocompleteMounted) return;
        st.autocompleteMounted = true;
        try {
            await window.RoverMaps.createAutocomplete(
                st.hostEl,
                "Search Philippine stop " + (idx + 1) + " address...",
                function (sel) {
                    st.address = sel.address;
                    st.lat = sel.lat;
                    st.lng = sel.lng;
                    if (st.inputEl) st.inputEl.value = sel.address;
                    syncStopButtonsAndLabels();
                    syncMapMarkersAndRoute(true);
                }
            );
            st.hostEl.style.display = "block";
            if (st.inputEl) st.inputEl.style.display = "none";
            syncStopButtonsAndLabels();
        } catch (_err) {
            st.autocompleteMounted = false;
            st.hostEl.style.display = "none";
            if (st.inputEl) st.inputEl.style.display = "";
        }
    }

    function addRouteStopRow(initialStop) {
        if (!routeStopsContainerEl || routeStops.length >= MAX_ROUTE_STOPS) return;
        var st = {
            address: initialStop && initialStop.address ? String(initialStop.address) : "",
            lat: (initialStop && window.RoverMaps && window.RoverMaps.hasValidCoords(initialStop.lat, initialStop.lng)) ? Number(initialStop.lat) : null,
            lng: (initialStop && window.RoverMaps && window.RoverMaps.hasValidCoords(initialStop.lat, initialStop.lng)) ? Number(initialStop.lng) : null,
            marker: null,
            autocompleteMounted: false,
            rowEl: null,
            badgeEl: null,
            hostEl: null,
            inputEl: null,
            readoutEl: null
        };

        var row = document.createElement("div");
        row.className = "rover-stop-row";

        var badge = document.createElement("span");
        badge.className = "rover-stop-badge";
        badge.title = "Intermediate Stop";

        var col = document.createElement("div");
        col.className = "rover-stop-input-col";

        var host = document.createElement("div");
        host.className = "rover-autocomplete-host";
        host.style.display = "none";

        var input = document.createElement("input");
        input.type = "text";
        input.className = "modal-input";
        input.value = st.address;
        input.addEventListener("input", function () {
            st.address = input.value.trim();
        });

        var readout = document.createElement("div");
        readout.className = "rover-selected-address";
        readout.style.display = "none";

        col.appendChild(host);
        col.appendChild(input);
        col.appendChild(readout);

        var rmBtn = document.createElement("button");
        rmBtn.type = "button";
        rmBtn.className = "btn btn-danger-outline btn-sm";
        rmBtn.textContent = "Remove";
        rmBtn.addEventListener("click", function () {
            if (st.marker && typeof st.marker.setMap === "function") {
                st.marker.setMap(null);
            }
            var i = routeStops.indexOf(st);
            if (i !== -1) routeStops.splice(i, 1);
            row.remove();
            clearRouteVisuals();
            syncStopButtonsAndLabels();
            syncMapMarkersAndRoute(false);
        });

        row.appendChild(badge);
        row.appendChild(col);
        row.appendChild(rmBtn);
        routeStopsContainerEl.appendChild(row);

        st.rowEl = row;
        st.badgeEl = badge;
        st.hostEl = host;
        st.inputEl = input;
        st.readoutEl = readout;
        routeStops.push(st);
        syncStopButtonsAndLabels();

        if (routeWidgetsReady) {
            mountAutocompleteOnStop(st, routeStops.length - 1);
        }
    }

    if (addRouteStopBtnEl) {
        addRouteStopBtnEl.addEventListener("click", function () {
            addRouteStopRow(null);
        });
    }

    async function placeOrMoveStopMarker(st, idx) {
        if (!reservationRouteMap || !window.RoverMaps || !window.RoverMaps.hasValidCoords(st.lat, st.lng)) return;
        var pos = { lat: Number(st.lat), lng: Number(st.lng) };
        var numLabel = String(idx + 1);
        if (st.marker) {
            st.marker.setPosition(pos);
            st.marker.setMap(reservationRouteMap);
            return;
        }
        var markerWrap = await window.RoverMaps.createMarker(reservationRouteMap, {
            position: pos,
            title: "Stop " + numLabel,
            label: numLabel,
            color: "#0284C7",
            draggable: true
        });
        markerWrap.addDragEndListener(async function (newPos) {
            if (!newPos) return;
            st.lat = newPos.lat;
            st.lng = newPos.lng;
            var resolvedAddr = await window.RoverMaps.reverseGeocode(newPos.lat, newPos.lng);
            if (resolvedAddr) {
                st.address = resolvedAddr;
                if (st.inputEl) st.inputEl.value = resolvedAddr;
                syncStopButtonsAndLabels();
            }
            await syncMapMarkersAndRoute(false);
        });
        st.marker = markerWrap;
    }

    function getSerializedRouteStops() {
        return routeStops.map(function (st) {
            var addr = (st.inputEl && st.inputEl.value.trim()) || st.address || "";
            var hasC = window.RoverMaps && window.RoverMaps.hasValidCoords(st.lat, st.lng);
            if (!addr && !hasC) return null;
            return {
                address: addr,
                lat: hasC ? Number(st.lat) : null,
                lng: hasC ? Number(st.lng) : null
            };
        }).filter(Boolean);
    }

    async function placeOrMoveRouteMarker(which, lat, lng) {
        if (!reservationRouteMap || !window.RoverMaps || !window.RoverMaps.hasValidCoords(lat, lng)) return;
        var pos = { lat: Number(lat), lng: Number(lng) };
        var isPickup = which === "pickup";
        var existing = isPickup ? pickupRouteMarker : destRouteMarker;
        if (existing) {
            existing.setPosition(pos);
            existing.setMap(reservationRouteMap);
            return;
        }
        var markerWrap = await window.RoverMaps.createMarker(reservationRouteMap, {
            position: pos,
            title: isPickup ? "Pickup Location (A)" : "Destination (B)",
            label: isPickup ? "A" : "B",
            color: isPickup ? "#15803D" : "#B91C1C",
            draggable: true
        });
        markerWrap.addDragEndListener(async function (newPos) {
            if (!newPos) return;
            if (isPickup) {
                routeState.pickupLat = newPos.lat;
                routeState.pickupLng = newPos.lng;
            } else {
                routeState.destinationLat = newPos.lat;
                routeState.destinationLng = newPos.lng;
            }
            var resolvedAddr = await window.RoverMaps.reverseGeocode(newPos.lat, newPos.lng);
            if (resolvedAddr) {
                if (isPickup && pickupLocEl) pickupLocEl.value = resolvedAddr;
                if (!isPickup && destLocEl) destLocEl.value = resolvedAddr;
                syncReadoutText(which, resolvedAddr);
            }
            await syncMapMarkersAndRoute(false);
        });
        if (isPickup) pickupRouteMarker = markerWrap;
        else destRouteMarker = markerWrap;
    }

    async function syncMapMarkersAndRoute(recenterIfSingle) {
        if (!window.RoverMaps) return;
        var hasPickup = window.RoverMaps.hasValidCoords(routeState.pickupLat, routeState.pickupLng);
        var hasDest = window.RoverMaps.hasValidCoords(routeState.destinationLat, routeState.destinationLng);

        if (!reservationRouteMap) {
            updateRouteSummaryBar(routeState.estimatedDistanceKm, routeState.estimatedDurationText);
            return;
        }

        if (hasPickup) {
            await placeOrMoveRouteMarker("pickup", routeState.pickupLat, routeState.pickupLng);
        } else if (pickupRouteMarker) {
            pickupRouteMarker.setMap(null);
            pickupRouteMarker = null;
        }

        if (hasDest) {
            await placeOrMoveRouteMarker("destination", routeState.destinationLat, routeState.destinationLng);
        } else if (destRouteMarker) {
            destRouteMarker.setMap(null);
            destRouteMarker = null;
        }

        var intermediateCoords = [];
        for (var sIdx = 0; sIdx < routeStops.length; sIdx++) {
            var st = routeStops[sIdx];
            if (window.RoverMaps.hasValidCoords(st.lat, st.lng)) {
                await placeOrMoveStopMarker(st, sIdx);
                intermediateCoords.push({ lat: Number(st.lat), lng: Number(st.lng) });
            } else if (st.marker) {
                st.marker.setMap(null);
                st.marker = null;
            }
        }

        if (hasPickup && hasDest) {
            try {
                var routeInfo = await window.RoverMaps.computeAndDrawRoute(
                    reservationRouteMap,
                    reservationRoutePolylines,
                    { lat: routeState.pickupLat, lng: routeState.pickupLng },
                    { lat: routeState.destinationLat, lng: routeState.destinationLng },
                    intermediateCoords
                );
                reservationRoutePolylines = routeInfo.polylines || [];
                updateRouteSummaryBar(routeInfo.distanceKm, routeInfo.durationText);
            } catch (_routeErr) {
                updateRouteSummaryBar(routeState.estimatedDistanceKm, routeState.estimatedDurationText);
            }
        } else {
            if (Array.isArray(reservationRoutePolylines)) {
                reservationRoutePolylines.forEach(function (poly) {
                    if (poly && typeof poly.setMap === "function") poly.setMap(null);
                });
            }
            reservationRoutePolylines = [];
            updateRouteSummaryBar(null, null);
            if (recenterIfSingle) {
                if (hasPickup) {
                    reservationRouteMap.setCenter({ lat: routeState.pickupLat, lng: routeState.pickupLng });
                    reservationRouteMap.setZoom(14);
                } else if (hasDest) {
                    reservationRouteMap.setCenter({ lat: routeState.destinationLat, lng: routeState.destinationLng });
                    reservationRouteMap.setZoom(14);
                } else {
                    reservationRouteMap.setCenter(window.RoverMaps.METRO_MANILA_CENTER);
                    reservationRouteMap.setZoom(11);
                }
            }
        }
    }

    async function ensureReservationRouteWidgets() {
        if (!reservationRouteMapEl) return;
        if (routeWidgetsReady && reservationRouteMap) {
            if (window.google && window.google.maps && window.google.maps.event) {
                window.google.maps.event.trigger(reservationRouteMap, "resize");
            }
            return;
        }
        if (routeWidgetsInitializing) return;
        routeWidgetsInitializing = true;

        try {
            if (!window.RoverMaps || !window.RoverMaps.isConfigured()) {
                if (window.RoverMaps) {
                    window.RoverMaps.renderFallbackNotice(
                        reservationRouteMapEl,
                        "Google Maps API key not configured. Enter Pickup and Destination addresses directly in the fields above."
                    );
                }
                return;
            }

            reservationRouteMap = await window.RoverMaps.createMap(reservationRouteMapEl, {
                center: window.RoverMaps.METRO_MANILA_CENTER,
                zoom: 11
            });

            if (pickupAutocompleteHostEl && destAutocompleteHostEl) {
                await Promise.all([
                    window.RoverMaps.createAutocomplete(
                        pickupAutocompleteHostEl,
                        "Search Philippine pickup address...",
                        function (sel) {
                            if (pickupLocEl) pickupLocEl.value = sel.address;
                            routeState.pickupLat = sel.lat;
                            routeState.pickupLng = sel.lng;
                            syncReadoutText("pickup", sel.address);
                            syncMapMarkersAndRoute(true);
                        }
                    ),
                    window.RoverMaps.createAutocomplete(
                        destAutocompleteHostEl,
                        "Search Philippine destination address...",
                        function (sel) {
                            if (destLocEl) destLocEl.value = sel.address;
                            routeState.destinationLat = sel.lat;
                            routeState.destinationLng = sel.lng;
                            syncReadoutText("destination", sel.address);
                            syncMapMarkersAndRoute(true);
                        }
                    )
                ]);
                pickupAutocompleteHostEl.style.display = "block";
                destAutocompleteHostEl.style.display = "block";
                if (pickupLocEl) pickupLocEl.style.display = "none";
                if (destLocEl) destLocEl.style.display = "none";
                routeWidgetsReady = true;
                syncReadoutText("pickup", pickupLocEl ? pickupLocEl.value : "");
                syncReadoutText("destination", destLocEl ? destLocEl.value : "");
                await Promise.all(routeStops.map(function (st, idx) {
                    return mountAutocompleteOnStop(st, idx);
                }));
            }
        } catch (_mapsErr) {
            routeWidgetsReady = false;
            reservationRouteMap = null;
            if (pickupAutocompleteHostEl) pickupAutocompleteHostEl.style.display = "none";
            if (destAutocompleteHostEl) destAutocompleteHostEl.style.display = "none";
            if (pickupLocEl) pickupLocEl.style.display = "";
            if (destLocEl) destLocEl.style.display = "";
            if (window.RoverMaps) {
                window.RoverMaps.renderFallbackNotice(
                    reservationRouteMapEl,
                    "Interactive map preview is temporarily unavailable. Enter Pickup and Destination addresses directly."
                );
            }
        } finally {
            routeWidgetsInitializing = false;
        }
    }

    function openModal() {
        currentEditId = null;
        availabilitySeq++;
        closeAllCalendars();
        if (modalTitle) modalTitle.textContent = "New Reservation Request";
        if (submitBtn) submitBtn.textContent = "Submit Request";
        if (deleteBtn) deleteBtn.style.display = "none";
        if (errorDiv) errorDiv.style.display = "none";
        var form = document.getElementById("reservationForm");
        if (form) form.reset();

        var tomorrow = getTomorrowLocalStart();
        var defaultStart = new Date(tomorrow.getFullYear(), tomorrow.getMonth(), tomorrow.getDate(), 8, 0, 0, 0);
        var defaultEnd = new Date(tomorrow.getFullYear(), tomorrow.getMonth(), tomorrow.getDate(), 18, 0, 0, 0);
        setScheduleFromDate("pickup", defaultStart);
        setScheduleFromDate("return", defaultEnd);

        clearElement(linesContainer);
        applyScheduleAvailabilityUi(null);
        appendVehicleLineRow("Toyota HiAce", null, 1);

        routeState = {
            pickupLat: null,
            pickupLng: null,
            destinationLat: null,
            destinationLng: null,
            estimatedDistanceKm: null,
            estimatedDurationText: null
        };
        clearRouteVisuals();
        clearAllRouteStops();
        updateRouteSummaryBar(null, null);
        syncReadoutText("pickup", "");
        syncReadoutText("destination", "");

        if (modal) modal.style.display = "flex";
        runScheduleAvailabilityCheck();
        ensureReservationRouteWidgets().then(function () {
            syncMapMarkersAndRoute(true);
        });
    }

    function openModalForEdit(res) {
        currentEditId = res.id;
        availabilitySeq++;
        closeAllCalendars();
        if (modalTitle) modalTitle.textContent = "Revise Reservation Request: " + res.displayId;
        if (submitBtn) submitBtn.textContent = res.statusCode === "needs_correction" ? "Resubmit Request" : "Save Changes";
        if (deleteBtn) {
            var editElig = window.RoverDB.evaluateCancellationEligibility(res);
            deleteBtn.style.display = editElig.showButton ? "inline-flex" : "none";
            deleteBtn.disabled = !editElig.allowed;
            deleteBtn.setAttribute("aria-disabled", editElig.allowed ? "false" : "true");
            deleteBtn.classList.toggle("btn-cutoff-disabled", editElig.withinCutoff);
            deleteBtn.title = editElig.withinCutoff ? "Cancellations must be submitted at least 24 hours before scheduled pickup" : "Cancel Reservation";
            deleteBtn.textContent = editElig.withinCutoff ? "Cancel Booking (Within 24h Cutoff)" : "Cancel Reservation";
        }
        if (errorDiv) errorDiv.style.display = "none";

        var pickupLoc = document.getElementById("pickupLocationInput");
        var destLoc = document.getElementById("destinationInput");
        var notes = document.getElementById("tripNotesInput");
        var disclaimer = document.getElementById("disclaimerCheckbox");

        var startDt = res.start_datetime ? new Date(res.start_datetime) : getTomorrowLocalStart();
        var endDt = res.end_datetime ? new Date(res.end_datetime) : getTomorrowLocalStart();
        var tomorrow = getTomorrowLocalStart();
        if (Number.isNaN(startDt.getTime()) || startDt.getTime() < tomorrow.getTime()) {
            startDt = new Date(tomorrow.getFullYear(), tomorrow.getMonth(), tomorrow.getDate(), 8, 0, 0, 0);
        }
        if (Number.isNaN(endDt.getTime()) || endDt.getTime() <= startDt.getTime()) {
            endDt = new Date(startDt.getFullYear(), startDt.getMonth(), startDt.getDate(), 18, 0, 0, 0);
        }
        setScheduleFromDate("pickup", startDt);
        setScheduleFromDate("return", endDt);

        var costCenterInputEl = document.getElementById("costCenterInput");
        if (costCenterInputEl) costCenterInputEl.value = res.costCenter || "";
        if (pickupLoc) pickupLoc.value = res.origin || "";
        if (destLoc) destLoc.value = res.destination || "";
        if (notes) {
            var cleanedNotes = stripLegacyPreferencePrefix(res.notes || "");
            cleanedNotes = cleanedNotes.replace(/^Cost Center:\s*[^|\n;]+(?:\s*\|\s*)?/i, "").trim();
            notes.value = cleanedNotes;
        }
        if (disclaimer) disclaimer.checked = true;

        routeState = {
            pickupLat: (window.RoverMaps && window.RoverMaps.hasValidCoords(res.pickup_lat, res.pickup_lng)) ? Number(res.pickup_lat) : null,
            pickupLng: (window.RoverMaps && window.RoverMaps.hasValidCoords(res.pickup_lat, res.pickup_lng)) ? Number(res.pickup_lng) : null,
            destinationLat: (window.RoverMaps && window.RoverMaps.hasValidCoords(res.destination_lat, res.destination_lng)) ? Number(res.destination_lat) : null,
            destinationLng: (window.RoverMaps && window.RoverMaps.hasValidCoords(res.destination_lat, res.destination_lng)) ? Number(res.destination_lng) : null,
            estimatedDistanceKm: (res.estimated_distance_km !== null && res.estimated_distance_km !== undefined) ? Number(res.estimated_distance_km) : null,
            estimatedDurationText: res.estimated_duration_text || null
        };
        clearRouteVisuals();
        clearAllRouteStops();
        if (Array.isArray(res.route_stops)) {
            res.route_stops.slice(0, MAX_ROUTE_STOPS).forEach(function (st) {
                addRouteStopRow(st);
            });
        }
        updateRouteSummaryBar(routeState.estimatedDistanceKm, routeState.estimatedDurationText);
        syncReadoutText("pickup", res.origin || "");
        syncReadoutText("destination", res.destination || "");

        clearElement(linesContainer);
        applyScheduleAvailabilityUi(null);
        var allocs = Array.isArray(res.allocations) ? res.allocations.filter(function (a) {
            return a.unitStatusCode !== "cancelled";
        }) : [];

        var cat = window.RoverVehicleCatalog;
        if (allocs.length > 0 && cat) {
            var grouped = {};
            var order = [];
            allocs.forEach(function (a) {
                var resolved = cat.resolveSelectionFromStored(a.requestedModel || a.vehicleModel, a.dispatchNotes);
                var key = resolved.baseModel + "::" + (resolved.variant ? resolved.variant.label : "");
                if (!grouped[key]) {
                    grouped[key] = { baseModel: resolved.baseModel, variantLabel: resolved.variant ? resolved.variant.label : null, count: 0 };
                    order.push(key);
                }
                grouped[key].count += 1;
            });
            order.forEach(function (k) {
                var entry = grouped[k];
                var remaining = entry.count;
                while (remaining > 0) {
                    var chunk = Math.min(10, remaining);
                    appendVehicleLineRow(entry.baseModel, entry.variantLabel, chunk);
                    remaining -= chunk;
                }
            });
        } else {
            appendVehicleLineRow("Toyota HiAce", null, 1);
        }

        if (modal) modal.style.display = "flex";
        runScheduleAvailabilityCheck();
        ensureReservationRouteWidgets().then(function () {
            syncReadoutText("pickup", res.origin || "");
            syncReadoutText("destination", res.destination || "");
            syncMapMarkersAndRoute(true);
        });
    }

    function closeModal() {
        closeAllCalendars();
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
            var pickupDt = composeScheduleDateTime("pickup");
            var returnDt = composeScheduleDateTime("return");
            var pickupLoc = document.getElementById("pickupLocationInput") ? document.getElementById("pickupLocationInput").value.trim() : "";
            var destLoc = document.getElementById("destinationInput") ? document.getElementById("destinationInput").value.trim() : "";
            var costCenter = document.getElementById("costCenterInput") ? document.getElementById("costCenterInput").value.trim() : "";
            var userNotes = stripLegacyPreferencePrefix(document.getElementById("tripNotesInput") ? document.getElementById("tripNotesInput").value.trim() : "");
            var disclaimer = document.getElementById("disclaimerCheckbox") ? document.getElementById("disclaimerCheckbox").checked : true;

            var summary = updateBuilderSummary();

            if (!pickupDt || !returnDt || !pickupLoc || !destLoc || !disclaimer) {
                if (errorDiv) {
                    errorDiv.textContent = "Please complete all required schedule, route fields, and accept the Master Service Agreement.";
                    errorDiv.style.display = "block";
                }
                return;
            }

            try {
                window.RoverDB.validateFutureScheduleWindow(pickupDt, returnDt);
            } catch (schedErr) {
                if (errorDiv) {
                    errorDiv.textContent = window.RoverDB.sanitizeError(schedErr, "Invalid reservation schedule.");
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
                        pickup_lat: routeState.pickupLat,
                        pickup_lng: routeState.pickupLng,
                        destination_lat: routeState.destinationLat,
                        destination_lng: routeState.destinationLng,
                        estimated_distance_km: routeState.estimatedDistanceKm,
                        estimated_duration_text: routeState.estimatedDurationText,
                        route_stops: getSerializedRouteStops(),
                        start_datetime: pickupDt.toISOString(),
                        end_datetime: returnDt.toISOString(),
                        dispatch_notes: finalNotes,
                        total_capacity: summary.totalCap,
                        vehicleLines: summary.lines
                    });
                    closeModal();
                    await loadClientData();
                    notify("Reservation " + updated.displayId + " updated (" + updated.unitSummary + ").", "success");
                } else {
                    var created = await window.RoverDB.createReservation({
                        origin: pickupLoc,
                        destination: destLoc,
                        pickup_lat: routeState.pickupLat,
                        pickup_lng: routeState.pickupLng,
                        destination_lat: routeState.destinationLat,
                        destination_lng: routeState.destinationLng,
                        estimated_distance_km: routeState.estimatedDistanceKm,
                        estimated_duration_text: routeState.estimatedDurationText,
                        route_stops: getSerializedRouteStops(),
                        start_datetime: pickupDt.toISOString(),
                        end_datetime: returnDt.toISOString(),
                        dispatch_notes: finalNotes,
                        total_capacity: summary.totalCap,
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

    function setPaymentLabelRequired(labelEl, text, isRequired) {
        if (!labelEl) return;
        labelEl.textContent = isRequired ? (text + " ") : text;
        if (isRequired) {
            var star = document.createElement("span");
            star.className = "required-asterisk";
            star.setAttribute("aria-hidden", "true");
            star.textContent = "*";
            labelEl.appendChild(star);
        }
    }

    function syncPaymentMethodRequirements() {
        var m = paymentMethodSelectEl ? paymentMethodSelectEl.value : "online_deposit";
        var isCash = m === "cash";
        setPaymentLabelRequired(
            paymentReferenceLabelEl,
            isCash ? "Reference / Check / OR Number (Optional for Cash)" : "Reference / Check / OR Number",
            !isCash
        );
        setPaymentLabelRequired(
            paymentProofLabelEl,
            isCash ? "Payment Proof Upload (.JPG, .PNG, .PDF \u2022 Optional for Cash)" : "Payment Proof Upload (.JPG, .PNG, .PDF \u2022 Max 5 MB)",
            !isCash
        );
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

    var paymentFormEl = document.getElementById("clientPaymentForm");
    if (paymentFormEl && confirmPaymentSubmitBtn) {
        paymentFormEl.addEventListener("submit", function (e) {
            e.preventDefault();
            if (!confirmPaymentSubmitBtn.disabled) confirmPaymentSubmitBtn.click();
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
