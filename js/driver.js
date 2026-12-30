/**
 * ROVER FLEET SYSTEMS - DRIVER OPERATIONS TERMINAL (js/driver.js)
 * Assigned Unit Allocations & Sequential Trip-Status Update Workflow
 * Zero-Trust Supabase Auth + Server-Scoped reservation_allocations & trip_status_logs
 */

(function () {
    "use strict";

    function normalizeTripStage(status) {
        var s = String(status || "").trim().toLowerCase();
        if (s.includes("cancel") || s.includes("reject")) return -1;
        if (s.includes("complet")) return 3;
        if (s === "in_transit" || s.includes("in transit")) return 2;
        if (s === "en_route" || s.includes("en route")) return 1;
        if (s === "driver_assigned" || s.includes("driver assigned")) return 0;
        return -2;
    }

    function getDisplayStatusLabel(status) {
        return window.RoverFormat ? window.RoverFormat.formatLabel(status || "driver_assigned") : String(status || "Driver Assigned");
    }

    function getAllowedNextTransition(currentStatus) {
        var stage = normalizeTripStage(currentStatus);
        if (stage === 0) return { code: "en_route", label: "En Route to Pickup" };
        if (stage === 1) return { code: "in_transit", label: "In Transit" };
        if (stage === 2) return { code: "completed", label: "Completed" };
        return null;
    }

    function getNextStatusDescription(nextCode) {
        if (nextCode === "en_route") return "Logs departure from hub toward the client pickup corridor.";
        if (nextCode === "in_transit") return "Confirms passenger or cargo boarding and live corridor transit.";
        if (nextCode === "completed") return "Concludes this vehicle unit manifest and triggers fleet availability & odometer sync.";
        return "This unit manifest has reached a terminal state and can no longer be modified.";
    }

    window.ROVER_PB010 = {
        normalizeTripStage: normalizeTripStage,
        getDisplayStatusLabel: getDisplayStatusLabel,
        getAllowedNextTransition: getAllowedNextTransition
    };

    if (typeof document === "undefined") return;

    document.addEventListener("DOMContentLoaded", async function () {
        var sessionCtx = await window.RoverDB.requireAuth("driver");
        if (!sessionCtx) return;
        if (window.RoverProfileSettings) window.RoverProfileSettings.init(sessionCtx.profile, sessionCtx.driver);

        var driverRecord = sessionCtx.driver;
        var profile = sessionCtx.profile;
        var allocationsCache = [];
        var currentView = "assigned";
        var currentFilter = "all";
        var currentSearch = "";
        var driverPage = 1;
        var activeModalAllocationId = null;
        var driverRouteMap = null;
        var driverRouteMarkers = [];
        var driverRoutePolylines = [];

        function clearDriverMapOverlays() {
            driverRouteMarkers.forEach(function (m) {
                if (m && typeof m.setMap === "function") m.setMap(null);
            });
            driverRouteMarkers = [];
            driverRoutePolylines.forEach(function (p) {
                if (p && typeof p.setMap === "function") p.setMap(null);
            });
            driverRoutePolylines = [];
        }

        async function renderDriverTripRoutePreview(alloc) {
            var mapEl = document.getElementById("driverTripRouteMap");
            var metaEl = document.getElementById("driverRouteMetaText");
            var openLink = document.getElementById("driverOpenGoogleMapsLink");
            if (!alloc) return;

            var hasCoords = Boolean(
                window.RoverMaps &&
                window.RoverMaps.hasValidCoords(alloc.pickup_lat, alloc.pickup_lng) &&
                window.RoverMaps.hasValidCoords(alloc.destination_lat, alloc.destination_lng)
            );

            if (openLink && window.RoverMaps) {
                openLink.href = window.RoverMaps.buildGoogleMapsDirectionsUrl(
                    alloc.pickup_lat,
                    alloc.pickup_lng,
                    alloc.destination_lat,
                    alloc.destination_lng,
                    alloc.origin,
                    alloc.destination,
                    alloc.route_stops
                );
            }

            if (metaEl) {
                var parts = [];
                if (alloc.estimated_distance_km !== null && alloc.estimated_distance_km !== undefined) {
                    parts.push(Number(alloc.estimated_distance_km).toFixed(1) + " km");
                }
                if (alloc.estimated_duration_text) {
                    parts.push(alloc.estimated_duration_text);
                }
                metaEl.textContent = parts.length > 0
                    ? ("Estimated: " + parts.join(" \u2022 "))
                    : (hasCoords ? "Route coordinates verified" : "Coordinates unavailable for this trip");
            }

            if (!mapEl) return;

            if (!hasCoords) {
                driverRouteMap = null;
                clearDriverMapOverlays();
                window.RoverMaps && window.RoverMaps.renderFallbackNotice(
                    mapEl,
                    "Saved pickup and destination coordinates are unavailable for this trip. Use Open in Google Maps for address navigation."
                );
                return;
            }

            if (!window.RoverMaps || !window.RoverMaps.isConfigured()) {
                driverRouteMap = null;
                window.RoverMaps && window.RoverMaps.renderFallbackNotice(
                    mapEl,
                    "Interactive route preview requires a Google Maps API key in js/maps-config.js. Use Open in Google Maps above."
                );
                return;
            }

            try {
                var originPos = { lat: Number(alloc.pickup_lat), lng: Number(alloc.pickup_lng) };
                var destPos = { lat: Number(alloc.destination_lat), lng: Number(alloc.destination_lng) };

                if (!driverRouteMap) {
                    driverRouteMap = await window.RoverMaps.createMap(mapEl, {
                        center: originPos,
                        zoom: 12,
                        gestureHandling: "greedy",
                        draggable: true,
                        scrollwheel: true,
                        disableDoubleClickZoom: false,
                        disableDefaultUI: false,
                        zoomControl: true,
                        fullscreenControl: true,
                        mapTypeControl: true,
                        streetViewControl: false
                    });
                } else {
                    if (window.google && window.google.maps && window.google.maps.event) {
                        window.google.maps.event.trigger(driverRouteMap, "resize");
                    }
                }

                clearDriverMapOverlays();
                var pMarker = await window.RoverMaps.createMarker(driverRouteMap, {
                    position: originPos,
                    title: "Pickup: " + alloc.origin,
                    label: "A",
                    color: "#15803D"
                });
                var dMarker = await window.RoverMaps.createMarker(driverRouteMap, {
                    position: destPos,
                    title: "Destination: " + alloc.destination,
                    label: "B",
                    color: "#B91C1C"
                });
                driverRouteMarkers.push(pMarker, dMarker);

                var stopCoords = [];
                var stops = Array.isArray(alloc.route_stops) ? alloc.route_stops : [];
                for (var idx = 0; idx < stops.length; idx++) {
                    var st = stops[idx];
                    if (st && window.RoverMaps.hasValidCoords(st.lat, st.lng)) {
                        var sPos = { lat: Number(st.lat), lng: Number(st.lng) };
                        stopCoords.push(sPos);
                        var sMarker = await window.RoverMaps.createMarker(driverRouteMap, {
                            position: sPos,
                            title: "Stop " + (idx + 1) + (st.address ? (": " + st.address) : ""),
                            label: String(idx + 1),
                            color: "#0284C7"
                        });
                        driverRouteMarkers.push(sMarker);
                    }
                }

                var routeRes = await window.RoverMaps.computeAndDrawRoute(
                    driverRouteMap,
                    driverRoutePolylines,
                    originPos,
                    destPos,
                    stopCoords
                );
                driverRoutePolylines = routeRes.polylines || [];
                if (metaEl && routeRes.distanceKm !== null) {
                    metaEl.textContent = "Estimated: " + routeRes.distanceKm + " km \u2022 " + (routeRes.durationText || "--");
                }
            } catch (_err) {
                driverRouteMap = null;
                window.RoverMaps.renderFallbackNotice(
                    mapEl,
                    "Unable to render route map preview. Use Open in Google Maps above for directions."
                );
            }
        }

        function setText(id, value) {
            var el = document.getElementById(id);
            if (el) el.textContent = value === null || value === undefined ? "" : String(value);
        }

        function updateDriverClock() {
            var now = new Date();
            setText("driverTerminalClock", now.toLocaleString("en-PH", {
                month: "short",
                day: "numeric",
                year: "numeric",
                hour: "2-digit",
                minute: "2-digit",
                hour12: true
            }) + " \u2022 PHT");
        }

        function formatTimestampShort(isoStr) {
            if (!isoStr) return "\u2014";
            var dt = new Date(isoStr);
            if (Number.isNaN(dt.getTime())) return String(isoStr);
            return dt.toLocaleString("en-PH", {
                month: "short",
                day: "2-digit",
                hour: "2-digit",
                minute: "2-digit",
                hour12: true
            });
        }

        function showToast(message, isErr) {
            if (isErr && window.ROVER_UI) {
                window.ROVER_UI.showToast(message, "error");
            }
            var banner = document.getElementById("driverToastBanner");
            var msgEl = document.getElementById("driverToastMessage");
            if (!banner || !msgEl) return;
            msgEl.textContent = message;
            banner.hidden = false;
            window.clearTimeout(banner._hideTimer);
            banner._hideTimer = window.setTimeout(function () {
                banner.hidden = true;
            }, 5000);
        }

        function hydrateDriverIdentity() {
            var fullName = (driverRecord && driverRecord.name) || profile.full_name || profile.email || "ROVER Driver";
            var driverCode = driverRecord ? driverRecord.displayId : "UNLINKED";
            var rating = driverRecord && driverRecord.rating ? driverRecord.rating : "4.9 / 5.0";
            var licenseNo = driverRecord ? driverRecord.license : "LTO Verified";
            var dutyCode = driverRecord ? driverRecord.duty_status : "available";
            var dutyLabel = window.RoverFormat.formatLabel(dutyCode);

            var nameParts = fullName.split(" ").filter(Boolean);
            var initials = nameParts.length > 1
                ? (nameParts[0][0] + nameParts[nameParts.length - 1][0]).toUpperCase()
                : fullName.substring(0, 2).toUpperCase();

            if (!profile.avatar_url) {
                setText("userAvatarInitials", initials);
            }
            setText("driverName", fullName);
            setText("sidebarDriverId", driverCode + " \u2022 DRIVER");
            setText("topDriverName", fullName);
            setText("topDriverId", driverCode);
            setText("topDriverLicense", "Professional RC 1,2,3 (" + licenseNo + ")");
            setText("driverDutyText", dutyLabel + " \u2022 Telemetry Live");
            setText("kpiDriverHub", "Manila Hub");
            setText("kpiDriverRating", rating);
            setText("placeholderDriverHub", "Manila Hub");
            setText("placeholderDriverId", driverCode);
        }

        function buildStatusPill(statusText) {
            var stage = normalizeTripStage(statusText);
            var label = getDisplayStatusLabel(statusText);

            var pill = document.createElement("span");
            pill.className = "pill-status " + (
                stage === 3 ? "pill-completed"
                : stage === 2 ? "pill-intransit"
                : stage === 1 ? "pill-enroute"
                : stage === -1 ? "pill-cancelled"
                : "pill-assigned"
            );

            var dot = document.createElement("span");
            dot.className = "status-dot-sm";
            pill.appendChild(dot);
            pill.appendChild(document.createTextNode(label));
            return pill;
        }

        function renderKpis(driverAllocs) {
            var activeTrips = driverAllocs.filter(function (t) {
                var st = normalizeTripStage(t.unitStatusCode);
                return st === 0 || st === 1 || st === 2;
            });
            var inTransitTrips = driverAllocs.filter(function (t) {
                return normalizeTripStage(t.unitStatusCode) === 2;
            });
            var completedTrips = driverAllocs.filter(function (t) {
                return normalizeTripStage(t.unitStatusCode) === 3;
            });

            var upcomingTrips = driverAllocs
                .filter(function (t) {
                    var st = normalizeTripStage(t.unitStatusCode);
                    return st === 0 || st === 1;
                })
                .sort(function (a, b) {
                    var ta = a.startTime ? new Date(a.startTime).getTime() : Number.MAX_SAFE_INTEGER;
                    var tb = b.startTime ? new Date(b.startTime).getTime() : Number.MAX_SAFE_INTEGER;
                    return ta - tb;
                });

            setText("kpiAssignedTrips", activeTrips.length);
            setText("kpiInTransit", inTransitTrips.length);
            setText("kpiCompletedTrips", completedTrips.length);

            if (upcomingTrips.length > 0) {
                var nextTrip = upcomingTrips[0];
                setText("kpiNextDispatch", nextTrip.manifestTitle + " \u2022 " + nextTrip.schedule);
                setText("kpiNextDispatchRoute", nextTrip.route);
            } else if (inTransitTrips.length > 0) {
                var liveTrip = inTransitTrips[0];
                setText("kpiNextDispatch", liveTrip.manifestTitle + " (Live Now)");
                setText("kpiNextDispatchRoute", liveTrip.route);
            } else {
                setText("kpiNextDispatch", "All Clear");
                setText("kpiNextDispatchRoute", "No pending scheduled dispatches");
            }

            var quickBtn = document.getElementById("quickUpdateActiveBtn");
            if (quickBtn) quickBtn.disabled = activeTrips.length === 0;
        }

        function renderTripsTable(driverAllocs) {
            var tbody = document.getElementById("driverTripsTableBody");
            if (!tbody) return;
            tbody.textContent = "";

            var searchLower = currentSearch.trim().toLowerCase();
            var filtered = driverAllocs.filter(function (t) {
                var stage = normalizeTripStage(t.unitStatusCode);
                if (currentView === "assigned") {
                    if (stage === 3 || stage === -1) return false;
                    if (currentFilter === "assigned" && stage !== 0) return false;
                    if (currentFilter === "enroute" && stage !== 1) return false;
                    if (currentFilter === "intransit" && stage !== 2) return false;
                } else if (currentView === "history") {
                    if (stage !== 3 && stage !== -1) return false;
                }

                if (searchLower) {
                    var hay = [
                        t.manifestTitle,
                        t.displayId,
                        t.slotLabel,
                        t.client,
                        t.route,
                        t.origin,
                        t.destination,
                        t.schedule,
                        t.vehicleModel,
                        t.vehiclePlate,
                        t.unitStatusLabel
                    ].join(" ").toLowerCase();
                    if (!hay.includes(searchLower)) return false;
                }
                return true;
            });

            var pagEl = document.getElementById("driverTripsPaginationBar");
            var pageState = window.RoverPagination
                ? window.RoverPagination.paginate(filtered, driverPage, 10)
                : { pageItems: filtered, currentPage: 1, totalPages: 1, totalItems: filtered.length, startIdx: 0, endIdx: filtered.length };
            driverPage = pageState.currentPage;
            if (pagEl && window.RoverPagination) {
                window.RoverPagination.renderBar(pagEl, pageState, function (nextPage) {
                    driverPage = nextPage;
                    renderTripsTable(driverAllocs);
                });
            }

            if (filtered.length === 0) {
                var tr = document.createElement("tr");
                var td = document.createElement("td");
                td.colSpan = 6;
                td.className = "empty-table-cell";
                td.textContent = !driverRecord
                    ? "Driver roster profile is not yet linked to your account. Contact ROVER Admin."
                    : currentView === "history"
                        ? "No completed or archived unit trips match the current filter."
                        : "No active assigned unit trips match the current filter.";
                tr.appendChild(td);
                tbody.appendChild(tr);
                return;
            }

            pageState.pageItems.forEach(function (alloc) {
                var tr = document.createElement("tr");
                var stage = normalizeTripStage(alloc.unitStatusCode);

                var tdId = document.createElement("td");
                var idSpan = document.createElement("span");
                idSpan.className = "cell-booking-id";
                idSpan.textContent = alloc.manifestTitle;
                tdId.appendChild(idSpan);
                tr.appendChild(tdId);

                var tdClient = document.createElement("td");
                var clientName = document.createElement("div");
                clientName.className = "cell-primary-text";
                clientName.textContent = alloc.client;
                tdClient.appendChild(clientName);
                var slotSub = document.createElement("div");
                slotSub.className = "cell-secondary-text";
                slotSub.textContent = alloc.slotLabel + " Charter Unit";
                tdClient.appendChild(slotSub);
                tr.appendChild(tdClient);

                var tdRoute = document.createElement("td");
                var routeText = document.createElement("div");
                routeText.className = "cell-primary-text";
                routeText.textContent = alloc.route;
                tdRoute.appendChild(routeText);
                var schedText = document.createElement("div");
                schedText.className = "cell-secondary-text";
                schedText.textContent = alloc.schedule;
                tdRoute.appendChild(schedText);
                tr.appendChild(tdRoute);

                var tdUnit = document.createElement("td");
                var unitLine = document.createElement("div");
                unitLine.className = "cell-primary-text";
                unitLine.textContent = alloc.slotLabel + " \u2022 " + alloc.vehicleModel;
                tdUnit.appendChild(unitLine);
                var plateBadge = document.createElement("span");
                plateBadge.className = "plate-badge";
                plateBadge.textContent = "LTO " + alloc.vehiclePlate;
                tdUnit.appendChild(plateBadge);
                tr.appendChild(tdUnit);

                var tdStatus = document.createElement("td");
                tdStatus.appendChild(buildStatusPill(alloc.unitStatusCode));
                tr.appendChild(tdStatus);

                var tdAction = document.createElement("td");
                var actionBtn = document.createElement("button");
                actionBtn.type = "button";
                if (stage === 3 || stage === -1) {
                    actionBtn.className = "btn btn-secondary btn-sm";
                    actionBtn.textContent = "View Manifest";
                } else {
                    actionBtn.className = "btn btn-table-action btn-sm";
                    actionBtn.textContent = "Update Status";
                }
                actionBtn.addEventListener("click", function () { openTripModal(alloc.allocationId); });
                tdAction.appendChild(actionBtn);
                tr.appendChild(tdAction);

                tbody.appendChild(tr);
            });
        }

        function renderAll() {
            hydrateDriverIdentity();
            renderKpis(allocationsCache);
            renderTripsTable(allocationsCache);
        }

        async function loadDriverTrips() {
            try {
                if (!driverRecord) {
                    allocationsCache = [];
                } else {
                    allocationsCache = await window.RoverDB.getDriverAllocations(driverRecord.id);
                }
                renderAll();
            } catch (err) {
                showToast(window.RoverDB.sanitizeError(err, "Unable to load assigned driver manifests."), true);
            }
        }

        function openTripModal(allocationId) {
            var alloc = allocationsCache.find(function (a) { return a.allocationId === allocationId; });
            if (!alloc) return;

            activeModalAllocationId = alloc.allocationId;
            var currentCode = alloc.unitStatusCode;
            var currentLabel = getDisplayStatusLabel(currentCode);
            var stage = normalizeTripStage(currentCode);
            var allowedNext = getAllowedNextTransition(currentCode);
            var bareBooking = String(alloc.displayId || "").replace(/^#/, "");

            setText("modalTripBookingId", alloc.manifestTitle);
            setText("modalClientEntity", alloc.client);
            setText("modalRouteCorridor", alloc.route);
            setText("modalScheduleWindow", alloc.schedule);
            setText("modalVehicleUnit", alloc.slotLabel + " \u2022 " + alloc.vehicleModel + " (" + alloc.vehiclePlate + ")");
            setText("modalGatePassRef", "GP-" + bareBooking);
            setText("modalDispatchNotes", alloc.dispatchNotes || "Follow standard ROVER safety and expressway protocol.");

            var pillContainer = document.getElementById("modalCurrentStatusPill");
            if (pillContainer) {
                var newPill = buildStatusPill(currentCode);
                newPill.id = "modalCurrentStatusPill";
                pillContainer.replaceWith(newPill);
            }

            var stepperNodes = document.querySelectorAll("#modalStatusStepper .step-node");
            stepperNodes.forEach(function (node) {
                var stepIdx = Number(node.getAttribute("data-step"));
                node.classList.remove("completed", "current");
                if (stage === -1) return;
                if (stepIdx < stage || (stage === 3 && stepIdx === 3)) node.classList.add("completed");
                else if (stepIdx === stage) node.classList.add("current");
            });

            var selectEl = document.getElementById("nextTripStatusSelect");
            var odometerInput = document.getElementById("tripOdometerInput");
            var remarksInput = document.getElementById("tripRemarksInput");
            var confirmBtn = document.getElementById("confirmTripStatusBtn");
            var alertBox = document.getElementById("driverModalAlertBox");
            var hintEl = document.getElementById("driverModalStatusHint");

            if (odometerInput) {
                var prefillOdo = alloc.endOdometerKm !== null && alloc.endOdometerKm !== undefined
                    ? alloc.endOdometerKm
                    : (alloc.startOdometerKm !== null && alloc.startOdometerKm !== undefined ? alloc.startOdometerKm : "");
                odometerInput.value = prefillOdo === "" ? "" : String(prefillOdo);
            }
            if (remarksInput) remarksInput.value = "";

            if (selectEl) {
                selectEl.textContent = "";
                if (allowedNext) {
                    var opt = document.createElement("option");
                    opt.value = allowedNext.code;
                    opt.textContent = allowedNext.label + (
                        allowedNext.code === "in_transit" ? " (Passenger/Cargo Onboard)"
                        : allowedNext.code === "completed" ? " (Trip Concluded)"
                        : " (Departing Hub)"
                    );
                    selectEl.appendChild(opt);
                    selectEl.disabled = false;
                } else {
                    var lockedOpt = document.createElement("option");
                    lockedOpt.value = "";
                    lockedOpt.textContent = "Terminal State Reached (" + currentLabel + ")";
                    selectEl.appendChild(lockedOpt);
                    selectEl.disabled = true;
                }
            }

            setText("nextStatusHelperText", getNextStatusDescription(allowedNext ? allowedNext.code : null));
            if (odometerInput) odometerInput.disabled = !allowedNext;
            if (remarksInput) remarksInput.disabled = !allowedNext;
            if (confirmBtn) {
                confirmBtn.disabled = !allowedNext;
                confirmBtn.textContent = "Log Status Transition";
            }

            if (alertBox) {
                if (!allowedNext) {
                    alertBox.hidden = false;
                    alertBox.className = "modal-alert-box info-locked";
                    alertBox.textContent = "This unit manifest is marked " + currentLabel + ". Forward progression is closed to preserve audit integrity.";
                } else {
                    alertBox.hidden = true;
                    alertBox.className = "modal-alert-box";
                    alertBox.textContent = "";
                }
            }

            if (hintEl) {
                hintEl.textContent = allowedNext
                    ? ("Next authorized transition: " + currentLabel + " \u2192 " + allowedNext.label)
                    : ("Manifest locked (" + currentLabel + ")");
            }

            var historyList = document.getElementById("modalStatusHistoryList");
            var history = Array.isArray(alloc.statusHistory) ? alloc.statusHistory : [];
            setText("modalAuditCount", history.length + (history.length === 1 ? " Entry" : " Entries"));

            if (historyList) {
                historyList.textContent = "";
                if (history.length === 0) {
                    var emptyLi = document.createElement("li");
                    emptyLi.className = "audit-history-item";
                    emptyLi.textContent = "No status transition entries recorded yet.";
                    historyList.appendChild(emptyLi);
                } else {
                    history.slice().reverse().forEach(function (entry) {
                        var li = document.createElement("li");
                        li.className = "audit-history-item";

                        var topRow = document.createElement("div");
                        topRow.className = "audit-history-top";
                        var stSpan = document.createElement("span");
                        stSpan.textContent = window.RoverFormat.formatLabel(entry.rawStatus || entry.status || "status_update");
                        var tsSpan = document.createElement("span");
                        tsSpan.className = "audit-history-meta";
                        tsSpan.textContent = formatTimestampShort(entry.timestamp);
                        topRow.appendChild(stSpan);
                        topRow.appendChild(tsSpan);
                        li.appendChild(topRow);

                        var metaLine = document.createElement("div");
                        metaLine.className = "audit-history-meta";
                        var odoText = (entry.odometer !== null && entry.odometer !== undefined)
                            ? (" \u2022 Odometer: " + Number(entry.odometer).toLocaleString() + " km")
                            : "";
                        metaLine.textContent = "Logged milestone" + odoText;
                        li.appendChild(metaLine);

                        if (entry.remarks) {
                            var remLine = document.createElement("div");
                            remLine.className = "audit-history-remarks";
                            remLine.textContent = entry.remarks;
                            li.appendChild(remLine);
                        }

                        historyList.appendChild(li);
                    });
                }
            }

            var modal = document.getElementById("driverTripUpdateModal");
            if (modal) modal.classList.add("active");
            renderDriverTripRoutePreview(alloc);
        }

        function closeTripModal() {
            var modal = document.getElementById("driverTripUpdateModal");
            if (modal) modal.classList.remove("active");
            activeModalAllocationId = null;
        }

        async function handleConfirmStatusUpdate() {
            if (!activeModalAllocationId) return;
            var selectEl = document.getElementById("nextTripStatusSelect");
            var odometerInput = document.getElementById("tripOdometerInput");
            var remarksInput = document.getElementById("tripRemarksInput");
            var alertBox = document.getElementById("driverModalAlertBox");
            var confirmBtn = document.getElementById("confirmTripStatusBtn");

            var nextStatus = selectEl ? selectEl.value : "";
            var odometerRaw = odometerInput ? odometerInput.value.trim() : "";
            var remarksRaw = remarksInput ? remarksInput.value.trim() : "";

            if (!nextStatus) return;

            if (confirmBtn) {
                confirmBtn.disabled = true;
                confirmBtn.textContent = "Saving Milestone...";
            }

            try {
                var currentAlloc = allocationsCache.find(function (a) { return a.allocationId === activeModalAllocationId; });
                await window.RoverDB.advanceAllocationTripStatus({
                    allocationId: activeModalAllocationId,
                    nextStatus: nextStatus,
                    odometerKm: odometerRaw === "" ? null : odometerRaw,
                    remarks: remarksRaw
                });
                var labelUsed = currentAlloc ? currentAlloc.manifestTitle : "Unit";
                closeTripModal();
                await loadDriverTrips();
                var releasedMsg = nextStatus === "completed" ? " Vehicle availability synced." : "";
                showToast(labelUsed + " progressed to " + window.RoverFormat.formatLabel(nextStatus) + "." + releasedMsg, false);
            } catch (err) {
                if (alertBox) {
                    alertBox.hidden = false;
                    alertBox.className = "modal-alert-box";
                    alertBox.textContent = window.RoverDB.sanitizeError(err, "Unable to update trip status.");
                }
            } finally {
                if (confirmBtn) {
                    confirmBtn.disabled = false;
                    confirmBtn.textContent = "Log Status Transition";
                }
            }
        }

        function switchSidebarView(viewName) {
            currentView = viewName;
            driverPage = 1;
            document.querySelectorAll("#driverSidebarNav .nav-item").forEach(function (link) {
                link.classList.toggle("active", link.getAttribute("data-view") === viewName);
            });

            var manifestsSection = document.getElementById("driverManifestsSection");
            var incidentSection = document.getElementById("incidentPlaceholderSection");
            var filterGroup = document.getElementById("driverStatusFilterGroup");

            if (viewName === "incident") {
                setText("driverPageTitle", "Report Damage / Incident");
                setText("driverPageSubtitle", "Pre-trip defect logging and incident telemetry module (Scheduled for upcoming release).");
                setText("driverBreadcrumb", "OPERATIONS / DRIVER TERMINAL / INCIDENT REPORTING");
                if (manifestsSection) manifestsSection.hidden = true;
                if (incidentSection) incidentSection.hidden = false;
            } else if (viewName === "history") {
                setText("driverPageTitle", "Completed Trip History");
                setText("driverPageSubtitle", "Inspect concluded manifests, odometer logs, and signed-off status audit trails.");
                setText("driverBreadcrumb", "OPERATIONS / DRIVER TERMINAL / TRIP HISTORY");
                setText("manifestTableHeading", "Concluded & Archived Dispatches");
                if (manifestsSection) manifestsSection.hidden = false;
                if (incidentSection) incidentSection.hidden = true;
                if (filterGroup) filterGroup.style.display = "none";
                renderAll();
            } else {
                setText("driverPageTitle", "Assigned Trip Manifests");
                setText("driverPageSubtitle", "Review your rostered unit dispatches, inspect gate pass instructions, and log sequential trip-status milestones.");
                setText("driverBreadcrumb", "OPERATIONS / DRIVER TERMINAL");
                setText("manifestTableHeading", "Active & Scheduled Dispatches");
                if (manifestsSection) manifestsSection.hidden = false;
                if (incidentSection) incidentSection.hidden = true;
                if (filterGroup) filterGroup.style.display = "flex";
                renderAll();
            }
        }

        document.querySelectorAll("#driverSidebarNav .nav-item").forEach(function (link) {
            link.addEventListener("click", function (e) {
                e.preventDefault();
                var view = link.getAttribute("data-view");
                if (view) switchSidebarView(view);
            });
        });

        var returnBtn = document.getElementById("returnToAssignedTripsBtn");
        if (returnBtn) returnBtn.addEventListener("click", function () { switchSidebarView("assigned"); });

        var searchInput = document.getElementById("driverTripSearchInput");
        if (searchInput) {
            searchInput.addEventListener("input", function (e) {
                currentSearch = e.target.value || "";
                driverPage = 1;
                renderAll();
            });
        }

        document.querySelectorAll("#driverStatusFilterGroup .filter-btn").forEach(function (btn) {
            btn.addEventListener("click", function () {
                document.querySelectorAll("#driverStatusFilterGroup .filter-btn").forEach(function (b) { b.classList.remove("active"); });
                btn.classList.add("active");
                currentFilter = btn.getAttribute("data-filter") || "all";
                driverPage = 1;
                renderAll();
            });
        });

        var refreshBtn = document.getElementById("refreshDriverManifestsBtn");
        if (refreshBtn) {
            refreshBtn.addEventListener("click", async function () {
                await loadDriverTrips();
                showToast("Driver manifests synced with live database.");
            });
        }

        var quickUpdateBtn = document.getElementById("quickUpdateActiveBtn");
        if (quickUpdateBtn) {
            quickUpdateBtn.addEventListener("click", function () {
                var liveTrip = allocationsCache.find(function (t) {
                    var st = normalizeTripStage(t.unitStatusCode);
                    return st === 2 || st === 1;
                }) || allocationsCache.find(function (t) { return normalizeTripStage(t.unitStatusCode) === 0; });
                if (liveTrip) openTripModal(liveTrip.allocationId);
            });
        }

        var closeBtn = document.getElementById("closeDriverTripModalBtn");
        var cancelBtn = document.getElementById("cancelDriverTripModalBtn");
        var confirmBtn = document.getElementById("confirmTripStatusBtn");
        var modalOverlay = document.getElementById("driverTripUpdateModal");

        if (closeBtn) closeBtn.addEventListener("click", closeTripModal);
        if (cancelBtn) cancelBtn.addEventListener("click", closeTripModal);
        if (confirmBtn) confirmBtn.addEventListener("click", handleConfirmStatusUpdate);
        if (modalOverlay) {
            modalOverlay.addEventListener("click", function (e) {
                if (e.target === modalOverlay) closeTripModal();
            });
        }
        document.addEventListener("keydown", function (e) {
            if (e.key === "Escape" && modalOverlay && modalOverlay.classList.contains("active")) {
                closeTripModal();
            }
        });

        updateDriverClock();
        window.setInterval(updateDriverClock, 30000);
        await loadDriverTrips();
    });
})();
