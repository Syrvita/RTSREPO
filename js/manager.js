/**
 * ROVER FLEET SYSTEMS - LIVE FLEET GPS CORRIDOR TELEMETRY (js/manager.js)
 * Metro Manila & Luzon Corridor Telemetry & Available Vehicle Monitoring
 * Zero-Trust Supabase Auth + Live Telemetry Queries
 */

(function () {
    "use strict";

    function computeTelemetryKpis(telemetryList) {
        var list = Array.isArray(telemetryList) ? telemetryList : [];
        var totalCount = list.length;
        var availableCount = list.filter(function (u) { return u.telemetryCategory === "available"; }).length;
        var inTransitCount = list.filter(function (u) { return u.telemetryCategory === "intransit"; }).length;
        var stagedCount = list.filter(function (u) { return u.telemetryCategory === "staged"; }).length;
        var maintenanceCount = list.filter(function (u) { return u.telemetryCategory === "maintenance"; }).length;
        var onlineCount = list.filter(function (u) { return u.transponderOnline; }).length;
        var onlineRatePct = totalCount > 0 ? Math.round((onlineCount / totalCount) * 100) : 0;

        return {
            totalCount: totalCount,
            availableCount: availableCount,
            inTransitCount: inTransitCount,
            stagedCount: stagedCount,
            maintenanceCount: maintenanceCount,
            onlineCount: onlineCount,
            onlineRatePct: onlineRatePct
        };
    }

    window.ROVER_PB011 = {
        computeTelemetryKpis: computeTelemetryKpis
    };

    if (typeof document === "undefined") return;

    document.addEventListener("DOMContentLoaded", async function () {
        // 1. Server-Verified RBAC (Manager or Admin)
        var sessionCtx = await window.RoverDB.requireAuth(["manager", "admin"]);
        if (!sessionCtx) return;
        if (window.RoverProfileSettings) window.RoverProfileSettings.init(sessionCtx.profile, sessionCtx.driver);

        // Adapt sidebar safely for Admin oversight
        if (sessionCtx.profile.role === "admin") {
            var subtext = document.getElementById("sidebarSubtext");
            if (subtext) subtext.textContent = "ADMIN PORTAL \u2022 FLEET SYSTEMS";
            var nav = document.getElementById("sidebarNav");
            if (nav) {
                nav.textContent = "";
                var adminLinks = [
                    { href: "admin.html", label: "KYC Verification" },
                    { href: "admin-service-orders.html", label: "Dispatch Confirmation" },
                    { href: "billing-review.html", label: "Billing Review" },
                    { href: "admin.html?tab=payments", label: "Payment Verification" },
                    { href: "manager.html", label: "Fleet Telemetry", active: true },
                    { href: "fleet-registry.html", label: "Fleet Registry" },
                    { href: "users.html", label: "User Management" },
                    { href: "forecasting.html", label: "Demand Forecasting" }
                ];
                adminLinks.forEach(function (item) {
                    var a = document.createElement("a");
                    a.href = item.href;
                    a.className = "nav-item" + (item.active ? " active" : "") + (item.upcoming ? " nav-item-upcoming" : "");
                    a.textContent = item.label;
                    nav.appendChild(a);
                });
            }
        }

        var telemetryCache = [];
        var currentFilter = "all";
        var currentHub = "all";
        var currentSearch = "";
        var telemetryPage = 1;
        var selectedUnitId = null;

        var corridorMap = null;
        var corridorInfoWindow = null;
        var corridorMarkers = [];
        var corridorPolylines = [];
        var modalMap = null;
        var modalMarkers = [];
        var modalPolylines = [];

        function getCategoryPinColor(category) {
            if (category === "intransit") return "#0284C7";
            if (category === "staged") return "#D97706";
            if (category === "maintenance") return "#D32F2F";
            return "#10B981";
        }

        function buildVehicleInfoNode(u) {
            var wrap = document.createElement("div");
            wrap.className = "rover-map-infowindow";

            var title = document.createElement("div");
            title.className = "rover-map-iw-title";
            title.textContent = u.displayId + " (" + u.plate + ")";
            wrap.appendChild(title);

            var line1 = document.createElement("div");
            line1.className = "rover-map-iw-meta";
            line1.textContent = u.model + " \u2022 " + u.operationalStatus;
            wrap.appendChild(line1);

            var line2 = document.createElement("div");
            line2.className = "rover-map-iw-meta";
            line2.textContent = u.corridor + " \u2022 " + u.speedKmh + " km/h";
            wrap.appendChild(line2);

            var line3 = document.createElement("div");
            line3.className = "rover-map-iw-meta";
            line3.textContent = "Driver: " + u.driverDisplay;
            wrap.appendChild(line3);

            var btn = document.createElement("button");
            btn.type = "button";
            btn.className = "btn btn-table-action btn-sm";
            btn.style.marginTop = "6px";
            btn.textContent = "Inspect Telemetry";
            btn.addEventListener("click", function () {
                selectedUnitId = u.id;
                openTelemetryModal(u.id);
            });
            wrap.appendChild(btn);
            return wrap;
        }

        function clearCorridorMapOverlays() {
            corridorMarkers.forEach(function (m) {
                if (m && typeof m.setMap === "function") m.setMap(null);
            });
            corridorMarkers = [];
            corridorPolylines.forEach(function (p) {
                if (p && typeof p.setMap === "function") p.setMap(null);
            });
            corridorPolylines = [];
        }

        function clearModalMapOverlays() {
            modalMarkers.forEach(function (m) {
                if (m && typeof m.setMap === "function") m.setMap(null);
            });
            modalMarkers = [];
            modalPolylines.forEach(function (p) {
                if (p && typeof p.setMap === "function") p.setMap(null);
            });
            modalPolylines = [];
        }

        function setText(id, val) {
            var el = document.getElementById(id);
            if (el) el.textContent = val === null || val === undefined ? "" : String(val);
        }

        function formatPingTime(isoStr) {
            if (!isoStr) return "\u2014";
            var dt = new Date(isoStr);
            if (Number.isNaN(dt.getTime())) return String(isoStr);
            return dt.toLocaleTimeString("en-PH", {
                hour: "2-digit",
                minute: "2-digit",
                second: "2-digit",
                hour12: true
            });
        }

        function showToast(msg) {
            var banner = document.getElementById("telemetryToastBanner");
            var msgEl = document.getElementById("telemetryToastMessage");
            if (!banner || !msgEl) return;
            msgEl.textContent = msg;
            banner.hidden = false;
            window.clearTimeout(banner._timer);
            banner._timer = window.setTimeout(function () {
                banner.hidden = true;
            }, 4500);
        }

        function buildStatusPill(category, label) {
            var pill = document.createElement("span");
            pill.className = "pill-status " + (
                category === "intransit" ? "pill-intransit"
                : category === "staged" ? "pill-staged"
                : category === "maintenance" ? "pill-maintenance"
                : "pill-available"
            );
            var dot = document.createElement("span");
            dot.className = "pill-dot";
            pill.appendChild(dot);
            pill.appendChild(document.createTextNode(label));
            return pill;
        }

        function filterTelemetryList(list) {
            var q = currentSearch.trim().toLowerCase();
            return list.filter(function (u) {
                if (currentFilter !== "all" && u.telemetryCategory !== currentFilter) return false;
                if (currentHub !== "all" && u.gpsHub !== currentHub) return false;
                if (q) {
                    var hay = [
                        u.displayId,
                        u.model,
                        u.plate,
                        u.gpsHub,
                        u.corridor,
                        u.driverDisplay,
                        u.operationalStatus,
                        u.slotLabel || "",
                        u.activeTrip ? u.activeTrip.displayId : ""
                    ].join(" ").toLowerCase();
                    if (!hay.includes(q)) return false;
                }
                return true;
            });
        }

        function renderKpis(allUnits) {
            var kpis = computeTelemetryKpis(allUnits);
            setText("kpiTelemetryAvailable", kpis.availableCount);
            setText("kpiTelemetryInTransit", kpis.inTransitCount);
            setText("kpiTelemetryOnlineRate", kpis.onlineRatePct + "%");
            setText("kpiTelemetryOnlineMeta", kpis.onlineCount + " / " + kpis.totalCount + " Transponders");
            setText("kpiTelemetryMaintenance", kpis.maintenanceCount);
            setText("kpiMaintenanceSub", kpis.maintenanceCount === 0 ? "Zero Signal Loss" : (kpis.maintenanceCount + " Flagged"));
        }

        async function renderGoogleCorridorMap(filteredUnits) {
            var mapEl = document.getElementById("managerCorridorGoogleMap");
            if (!mapEl) return;

            if (!window.RoverMaps || !window.RoverMaps.isConfigured()) {
                corridorMap = null;
                window.RoverMaps && window.RoverMaps.renderFallbackNotice(
                    mapEl,
                    "Google Maps API key not configured in js/maps-config.js. Vehicle telemetry rows below remain fully active."
                );
                return;
            }

            try {
                if (!corridorMap) {
                    corridorMap = await window.RoverMaps.createMap(mapEl, {
                        center: window.RoverMaps.METRO_MANILA_CENTER,
                        zoom: 10
                    });
                    if (window.google && window.google.maps && window.google.maps.InfoWindow) {
                        corridorInfoWindow = new window.google.maps.InfoWindow();
                    }
                }
                clearCorridorMapOverlays();
                var myToken = ++corridorRenderToken;

                var validUnits = filteredUnits.filter(function (u) {
                    return window.RoverMaps.hasValidCoords(u.lat, u.lng);
                });

                for (var i = 0; i < validUnits.length; i++) {
                    (function (unit) {
                        return window.RoverMaps.createMarker(corridorMap, {
                            position: { lat: Number(unit.lat), lng: Number(unit.lng) },
                            title: unit.displayId + " (" + unit.plate + ")",
                            label: String(unit.plate || unit.displayId).slice(-2),
                            color: getCategoryPinColor(unit.telemetryCategory),
                            scale: selectedUnitId === unit.id ? 13 : 10
                        }).then(function (mw) {
                            if (myToken !== corridorRenderToken) {
                                if (mw && typeof mw.setMap === "function") mw.setMap(null);
                                return;
                            }
                            mw.addClickListener(function () {
                                selectedUnitId = unit.id;
                                if (corridorInfoWindow) {
                                    corridorInfoWindow.setContent(buildVehicleInfoNode(unit));
                                    corridorInfoWindow.open({ map: corridorMap, anchor: mw.raw });
                                }
                                drawSelectedTripPolylineOnCorridor(unit);
                            });
                            corridorMarkers.push(mw);
                        });
                    })(validUnits[i]);
                }

                var selectedUnit = selectedUnitId ? validUnits.find(function (x) { return x.id === selectedUnitId; }) : null;
                if (selectedUnit) {
                    await drawSelectedTripPolylineOnCorridor(selectedUnit);
                }
            } catch (_err) {
                corridorMap = null;
                window.RoverMaps.renderFallbackNotice(
                    mapEl,
                    "Unable to initialize Google Maps corridor view. Telemetry table remains active."
                );
            }
        }

        var corridorRenderToken = 0;

        async function drawSelectedTripPolylineOnCorridor(unit) {
            if (!corridorMap || !window.RoverMaps || !unit || !unit.activeTrip) return;
            var trip = unit.activeTrip;
            if (!window.RoverMaps.hasValidCoords(trip.pickup_lat, trip.pickup_lng) ||
                !window.RoverMaps.hasValidCoords(trip.destination_lat, trip.destination_lng)) {
                return;
            }
            var stopCoords = Array.isArray(trip.route_stops)
                ? trip.route_stops.filter(function (s) {
                    return s && window.RoverMaps.hasValidCoords(s.lat, s.lng);
                }).map(function (s) {
                    return { lat: Number(s.lat), lng: Number(s.lng) };
                })
                : [];
            try {
                var res = await window.RoverMaps.computeAndDrawRoute(
                    corridorMap,
                    corridorPolylines,
                    { lat: Number(trip.pickup_lat), lng: Number(trip.pickup_lng) },
                    { lat: Number(trip.destination_lat), lng: Number(trip.destination_lng) },
                    stopCoords
                );
                corridorPolylines = res.polylines || [];
            } catch (_e) {
                // Keep vehicle markers intact if route lookup fails
            }
        }

        function renderCorridorMap(filteredUnits) {
            var rosterList = document.getElementById("telemetryMapRosterList");
            setText("mapVisibleUnitCount", filteredUnits.length + (filteredUnits.length === 1 ? " Unit Plotted" : " Units Plotted"));
            setText("rosterCountBadge", filteredUnits.length + " Units");

            renderGoogleCorridorMap(filteredUnits);

            if (rosterList) {
                rosterList.textContent = "";
                if (filteredUnits.length === 0) {
                    var emptyDiv = document.createElement("div");
                    emptyDiv.className = "empty-table-cell";
                    emptyDiv.textContent = "No units match this filter.";
                    rosterList.appendChild(emptyDiv);
                    return;
                }
                filteredUnits.forEach(function (u) {
                    var rowBtn = document.createElement("button");
                    rowBtn.type = "button";
                    rowBtn.className = "roster-unit-row" + (selectedUnitId === u.id ? " selected" : "");

                    var left = document.createElement("div");
                    left.className = "roster-row-left";
                    var idDiv = document.createElement("div");
                    idDiv.className = "roster-unit-id";
                    idDiv.textContent = u.displayId + " \u2022 " + u.plate;
                    var hubDiv = document.createElement("div");
                    hubDiv.className = "roster-unit-hub";
                    hubDiv.textContent = u.slotLabel ? (u.corridor + " \u2022 " + u.slotLabel) : u.corridor;
                    left.appendChild(idDiv);
                    left.appendChild(hubDiv);

                    var right = document.createElement("div");
                    right.className = "roster-row-right";
                    var dot = document.createElement("span");
                    dot.className = "legend-dot dot-" + u.telemetryCategory;
                    var spd = document.createElement("span");
                    spd.className = "roster-speed";
                    spd.textContent = u.speedKmh + " km/h";
                    right.appendChild(dot);
                    right.appendChild(spd);

                    rowBtn.appendChild(left);
                    rowBtn.appendChild(right);
                    rowBtn.addEventListener("click", function () {
                        selectedUnitId = u.id;
                        openTelemetryModal(u.id);
                    });
                    rosterList.appendChild(rowBtn);
                });
            }
        }

        function renderTelemetryTable(filteredUnits, totalCount) {
            var tbody = document.getElementById("telemetryFeedTableBody");
            setText("telemetryFeedCountLabel", "Showing " + filteredUnits.length + " of " + totalCount + " units");
            if (!tbody) return;
            tbody.textContent = "";

            var pagEl = document.getElementById("telemetryPaginationBar");
            var pageState = window.RoverPagination
                ? window.RoverPagination.paginate(filteredUnits, telemetryPage, 10)
                : { pageItems: filteredUnits, currentPage: 1, totalPages: 1, totalItems: filteredUnits.length, startIdx: 0, endIdx: filteredUnits.length };
            telemetryPage = pageState.currentPage;
            if (pagEl && window.RoverPagination) {
                window.RoverPagination.renderBar(pagEl, pageState, function (nextPage) {
                    telemetryPage = nextPage;
                    renderTelemetryTable(filteredUnits, totalCount);
                });
            }

            if (filteredUnits.length === 0) {
                var tr = document.createElement("tr");
                var td = document.createElement("td");
                td.colSpan = 6;
                td.className = "empty-table-cell";
                td.textContent = "No fleet units match the selected corridor or status filter.";
                tr.appendChild(td);
                tbody.appendChild(tr);
                return;
            }

            pageState.pageItems.forEach(function (u) {
                var tr = document.createElement("tr");

                // 1. Vehicle & Plate
                var tdUnit = document.createElement("td");
                var unitIdEl = document.createElement("div");
                unitIdEl.className = "cell-unit-id";
                unitIdEl.textContent = u.displayId + " \u2022 " + u.model;
                var plateSub = document.createElement("div");
                plateSub.className = "cell-subtext";
                var plateBadge = document.createElement("span");
                plateBadge.className = "plate-badge";
                plateBadge.textContent = u.plate;
                plateSub.appendChild(document.createTextNode("Plate: "));
                plateSub.appendChild(plateBadge);
                tdUnit.appendChild(unitIdEl);
                tdUnit.appendChild(plateSub);
                tr.appendChild(tdUnit);

                // 2. Corridor & Coordinates
                var tdCorr = document.createElement("td");
                var corrMain = document.createElement("div");
                corrMain.style.cssText = "font-weight: 600; color: #1E293B;";
                corrMain.textContent = u.corridor;
                var coordsSub = document.createElement("div");
                coordsSub.className = "cell-subtext mono-value";
                coordsSub.textContent = Number(u.lat).toFixed(4) + "\u00B0N, " + Number(u.lng).toFixed(4) + "\u00B0E";
                tdCorr.appendChild(corrMain);
                tdCorr.appendChild(coordsSub);
                tr.appendChild(tdCorr);

                // 3. Telemetry & Ping
                var tdTel = document.createElement("td");
                var spdMain = document.createElement("div");
                spdMain.className = "mono-value";
                spdMain.style.fontWeight = "700";
                spdMain.textContent = u.speedKmh + " km/h \u2022 " + u.ignitionStatus;
                var pingSub = document.createElement("div");
                pingSub.className = "cell-subtext mono-value";
                pingSub.textContent = formatPingTime(u.lastPing) + " \u2022 " + (u.transponderOnline ? "4G LTE-M Online" : "Offline / Service");
                tdTel.appendChild(spdMain);
                tdTel.appendChild(pingSub);
                tr.appendChild(tdTel);

                // 4. Assigned Driver & Trip
                var tdDriver = document.createElement("td");
                var drvMain = document.createElement("div");
                drvMain.style.fontWeight = "600";
                drvMain.textContent = u.driverDisplay;
                var tripSub = document.createElement("div");
                tripSub.className = "cell-subtext";
                tripSub.textContent = u.activeTrip ? ((u.slotLabel || ("Trip " + u.activeTrip.displayId)) + " \u2022 " + u.activeTrip.client) : "Ready for Dispatch";
                tdDriver.appendChild(drvMain);
                tdDriver.appendChild(tripSub);
                tr.appendChild(tdDriver);

                // 5. Operational Status
                var tdStatus = document.createElement("td");
                tdStatus.appendChild(buildStatusPill(u.telemetryCategory, u.operationalStatus));
                tr.appendChild(tdStatus);

                // 6. Actions
                var tdAct = document.createElement("td");
                var inspectBtn = document.createElement("button");
                inspectBtn.type = "button";
                inspectBtn.className = "btn btn-table-action btn-sm btn-inspect-gps";
                inspectBtn.textContent = "Inspect GPS";
                inspectBtn.addEventListener("click", function () {
                    selectedUnitId = u.id;
                    openTelemetryModal(u.id);
                });
                tdAct.appendChild(inspectBtn);
                tr.appendChild(tdAct);

                tbody.appendChild(tr);
            });
        }

        function openTelemetryModal(unitId) {
            var u = telemetryCache.find(function (item) { return item.id === unitId; });
            if (!u) return;

            renderCorridorMap(filterTelemetryList(telemetryCache));

            setText("modalTelemetryUnitId", u.displayId);
            setText("modalTelemetryModel", u.model + " (" + u.capacity + " Seats)");
            setText("modalTelemetryPlate", "LTO " + u.plate);
            setText("modalTelemetryCoords", Number(u.lat).toFixed(4) + "\u00B0 N, " + Number(u.lng).toFixed(4) + "\u00B0 E");
            setText("modalTelemetryCorridor", u.gpsHub + " \u2014 " + u.corridor);
            setText("modalTelemetrySpeed", u.speedKmh + " km/h \u2022 " + u.ignitionStatus);
            setText("modalTelemetryOdometer", Number(u.odometerKm).toLocaleString() + " km");

            var pillEl = document.getElementById("modalTelemetryStatusPill");
            if (pillEl) {
                var newPill = buildStatusPill(u.telemetryCategory, u.operationalStatus);
                newPill.id = "modalTelemetryStatusPill";
                pillEl.replaceWith(newPill);
            }

            if (u.activeTrip) {
                setText("modalAssignmentTag", (u.slotLabel || u.activeTrip.displayId) + " \u2022 " + u.operationalStatus);
                setText(
                    "modalAssignmentDetails",
                    (u.slotLabel ? ("Manifest " + u.slotLabel + ": ") : "") +
                    "Assigned to " + u.driverDisplay + " for " + u.activeTrip.client +
                    " on route " + u.activeTrip.route + " (" + u.activeTrip.schedule + ")."
                );
            } else if (u.telemetryCategory === "maintenance") {
                setText("modalAssignmentTag", "Maintenance Hold");
                setText("modalAssignmentDetails", "Unit is offline for scheduled preventive maintenance.");
            } else {
                setText("modalAssignmentTag", "Available for Dispatch");
                setText("modalAssignmentDetails", "Available at " + u.gpsHub + " with standby telemetry and ready for assignment.");
            }

            var pingListEl = document.getElementById("modalPingLogList");
            setText("modalPingCount", "Latest Telemetry Ping");
            if (pingListEl) {
                pingListEl.textContent = "";
                var li = document.createElement("li");
                li.className = "ping-log-item";

                var top = document.createElement("div");
                top.className = "ping-log-top";
                var loc = document.createElement("span");
                loc.textContent = u.corridor;
                var ts = document.createElement("span");
                ts.textContent = formatPingTime(u.lastPing);
                top.appendChild(loc);
                top.appendChild(ts);

                var meta = document.createElement("div");
                meta.className = "ping-log-meta";
                meta.textContent =
                    Number(u.lat).toFixed(4) + "\u00B0N, " +
                    Number(u.lng).toFixed(4) + "\u00B0E \u2022 " +
                    u.speedKmh + " km/h \u2022 " +
                    u.ignitionStatus;

                li.appendChild(top);
                li.appendChild(meta);
                pingListEl.appendChild(li);
            }

            setText(
                "modalTelemetryFooterHint",
                u.transponderOnline
                    ? ("Transponder Signal: 4G LTE-M Online \u2022 Last Ping " + formatPingTime(u.lastPing))
                    : "Transponder Signal: Offline (Maintenance Mode)"
            );

            var actionBtn = document.getElementById("modalContextualActionBtn");
            if (actionBtn) {
                actionBtn.textContent = u.telemetryCategory === "available"
                    ? "Stage for Dispatch"
                    : "Open Dispatch Queue";
            }

            var modal = document.getElementById("gpsTelemetryModal");
            if (modal) modal.classList.add("active");
            renderTelemetryModalMap(u);
        }

        async function renderTelemetryModalMap(u) {
            var mapEl = document.getElementById("modalTelemetryRouteMap");
            var metaEl = document.getElementById("modalTelemetryRouteMeta");
            if (!mapEl) return;

            var trip = u.activeTrip;
            var hasRouteCoords = Boolean(
                trip &&
                window.RoverMaps &&
                window.RoverMaps.hasValidCoords(trip.pickup_lat, trip.pickup_lng) &&
                window.RoverMaps.hasValidCoords(trip.destination_lat, trip.destination_lng)
            );
            var hasUnitCoords = Boolean(window.RoverMaps && window.RoverMaps.hasValidCoords(u.lat, u.lng));

            if (metaEl) {
                if (hasRouteCoords && trip.estimated_distance_km) {
                    metaEl.textContent = trip.estimated_distance_km + " km \u2022 " + (trip.estimated_duration_text || "Active Route");
                } else if (trip) {
                    metaEl.textContent = trip.route + " (Saved route coordinates unavailable)";
                } else {
                    metaEl.textContent = u.gpsHub + " (" + Number(u.lat).toFixed(4) + ", " + Number(u.lng).toFixed(4) + ")";
                }
            }

            if (!window.RoverMaps || !window.RoverMaps.isConfigured()) {
                modalMap = null;
                window.RoverMaps && window.RoverMaps.renderFallbackNotice(
                    mapEl,
                    "Configure a Google Maps API key in js/maps-config.js to display the live unit map."
                );
                return;
            }

            if (!hasUnitCoords && !hasRouteCoords) {
                modalMap = null;
                window.RoverMaps.renderFallbackNotice(
                    mapEl,
                    "Coordinates unavailable for this unit or dispatch record."
                );
                return;
            }

            try {
                var center = hasUnitCoords
                    ? { lat: Number(u.lat), lng: Number(u.lng) }
                    : window.RoverMaps.METRO_MANILA_CENTER;

                if (!modalMap) {
                    modalMap = await window.RoverMaps.createMap(mapEl, {
                        center: center,
                        zoom: 13
                    });
                } else {
                    if (window.google && window.google.maps && window.google.maps.event) {
                        window.google.maps.event.trigger(modalMap, "resize");
                    }
                    modalMap.setCenter(center);
                    modalMap.setZoom(13);
                }

                clearModalMapOverlays();

                if (hasUnitCoords) {
                    var unitMarker = await window.RoverMaps.createMarker(modalMap, {
                        position: center,
                        title: u.displayId + " (" + u.plate + ")",
                        label: "U",
                        color: getCategoryPinColor(u.telemetryCategory)
                    });
                    modalMarkers.push(unitMarker);
                }

                if (hasRouteCoords) {
                    var pMarker = await window.RoverMaps.createMarker(modalMap, {
                        position: { lat: Number(trip.pickup_lat), lng: Number(trip.pickup_lng) },
                        title: "Pickup: " + trip.origin,
                        label: "A",
                        color: "#15803D"
                    });
                    var dMarker = await window.RoverMaps.createMarker(modalMap, {
                        position: { lat: Number(trip.destination_lat), lng: Number(trip.destination_lng) },
                        title: "Destination: " + trip.destination,
                        label: "B",
                        color: "#B91C1C"
                    });
                    modalMarkers.push(pMarker, dMarker);

                    var stopCoordsModal = [];
                    var tripStops = Array.isArray(trip.route_stops) ? trip.route_stops : [];
                    for (var ms = 0; ms < tripStops.length; ms++) {
                        var stItem = tripStops[ms];
                        if (stItem && window.RoverMaps.hasValidCoords(stItem.lat, stItem.lng)) {
                            var sPos = { lat: Number(stItem.lat), lng: Number(stItem.lng) };
                            stopCoordsModal.push(sPos);
                            var sMk = await window.RoverMaps.createMarker(modalMap, {
                                position: sPos,
                                title: "Stop " + (ms + 1) + (stItem.address ? (": " + stItem.address) : ""),
                                label: String(ms + 1),
                                color: "#0284C7"
                            });
                            modalMarkers.push(sMk);
                        }
                    }

                    var routeRes = await window.RoverMaps.computeAndDrawRoute(
                        modalMap,
                        modalPolylines,
                        { lat: Number(trip.pickup_lat), lng: Number(trip.pickup_lng) },
                        { lat: Number(trip.destination_lat), lng: Number(trip.destination_lng) },
                        stopCoordsModal
                    );
                    modalPolylines = routeRes.polylines || [];
                    if (metaEl && routeRes.distanceKm !== null) {
                        metaEl.textContent = routeRes.distanceKm + " km \u2022 " + (routeRes.durationText || "--");
                    }
                }
            } catch (_err) {
                modalMap = null;
                window.RoverMaps.renderFallbackNotice(
                    mapEl,
                    "Unable to render unit location map right now."
                );
            }
        }

        function closeTelemetryModal() {
            var modal = document.getElementById("gpsTelemetryModal");
            if (modal) modal.classList.remove("active");
        }

        function renderAll() {
            var filtered = filterTelemetryList(telemetryCache);
            renderKpis(telemetryCache);
            renderCorridorMap(filtered);
            renderTelemetryTable(filtered, telemetryCache.length);
        }

        async function loadTelemetry() {
            try {
                telemetryCache = await window.RoverDB.getFleetTelemetry();
                renderAll();
            } catch (err) {
                if (window.ROVER_UI) {
                    window.ROVER_UI.showToast(window.RoverDB.sanitizeError(err, "Unable to load fleet GPS telemetry."), "error");
                }
            }
        }

        document.querySelectorAll("#telemetryStatusFilters .filter-btn").forEach(function (btn) {
            btn.addEventListener("click", function () {
                document.querySelectorAll("#telemetryStatusFilters .filter-btn").forEach(function (b) { b.classList.remove("active"); });
                btn.classList.add("active");
                currentFilter = btn.getAttribute("data-filter") || "all";
                telemetryPage = 1;
                renderAll();
            });
        });

        var hubSelect = document.getElementById("telemetryHubFilter");
        if (hubSelect) {
            hubSelect.addEventListener("change", function (e) {
                currentHub = e.target.value || "all";
                telemetryPage = 1;
                renderAll();
            });
        }

        var searchInput = document.getElementById("telemetrySearchInput");
        if (searchInput) {
            searchInput.addEventListener("input", function (e) {
                currentSearch = e.target.value || "";
                telemetryPage = 1;
                renderAll();
            });
        }

        var refreshPingBtn = document.getElementById("refreshGpsPingBtn");
        if (refreshPingBtn) {
            refreshPingBtn.addEventListener("click", async function () {
                refreshPingBtn.disabled = true;
                try {
                    var summary = await window.RoverDB.refreshGpsPing();
                    setText("telemetryClockDisplay", "Last Poll: " + formatPingTime(summary.timestamp));
                    await loadTelemetry();
                    showToast("GPS ping synchronized: " + summary.updatedCount + " transponders updated (" + summary.movingCount + " moving in corridor).");
                } catch (err) {
                    if (window.ROVER_UI) {
                        window.ROVER_UI.showToast(window.RoverDB.sanitizeError(err, "GPS ping synchronization failed."), "error");
                    }
                } finally {
                    refreshPingBtn.disabled = false;
                }
            });
        }

        var exportBtn = document.getElementById("exportTelemetryBtn");
        if (exportBtn) {
            exportBtn.addEventListener("click", function () {
                var rows = [
                    ["Unit ID", "Model", "LTO Plate", "GPS Hub", "Corridor", "Lat", "Lng", "Speed (km/h)", "Ignition", "Odometer (km)", "Status", "Driver"]
                ];
                telemetryCache.forEach(function (u) {
                    rows.push([
                        u.displayId, u.model, u.plate, u.gpsHub, u.corridor,
                        Number(u.lat).toFixed(4), Number(u.lng).toFixed(4), u.speedKmh,
                        window.RoverFormat ? window.RoverFormat.formatLabel(u.ignition_status) : u.ignitionStatus,
                        u.odometerKm,
                        window.RoverFormat ? window.RoverFormat.formatLabel(u.operationalStatus) : u.operationalStatus,
                        u.driverDisplay
                    ].map(function (v) { return '"' + String(v).replace(/"/g, '""') + '"'; }));
                });
                var csvContent = rows.map(function (r) { return r.join(","); }).join("\n");
                var blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
                var url = URL.createObjectURL(blob);
                var link = document.createElement("a");
                link.href = url;
                link.download = "rover_telemetry_" + Date.now() + ".csv";
                link.click();
            });
        }

        var dispatchTargetHref = String((sessionCtx.profile && sessionCtx.profile.role) || "").trim().toLowerCase() === "admin"
            ? "admin-service-orders.html"
            : "service-orders.html";
        var stageHeaderBtn = document.getElementById("stageDispatchHeaderBtn");
        if (stageHeaderBtn) {
            stageHeaderBtn.addEventListener("click", function () {
                window.location.href = dispatchTargetHref;
            });
        }

        var closeBtn = document.getElementById("closeTelemetryModalBtn");
        var cancelBtn = document.getElementById("cancelTelemetryModalBtn");
        var contextualBtn = document.getElementById("modalContextualActionBtn");
        var modalOverlay = document.getElementById("gpsTelemetryModal");

        if (closeBtn) closeBtn.addEventListener("click", closeTelemetryModal);
        if (cancelBtn) cancelBtn.addEventListener("click", closeTelemetryModal);
        if (contextualBtn) {
            contextualBtn.addEventListener("click", function () {
                window.location.href = dispatchTargetHref;
            });
        }
        if (modalOverlay) {
            modalOverlay.addEventListener("click", function (e) {
                if (e.target === modalOverlay) closeTelemetryModal();
            });
        }
        document.addEventListener("keydown", function (e) {
            if (e.key === "Escape" && modalOverlay && modalOverlay.classList.contains("active")) {
                closeTelemetryModal();
            }
        });

        await loadTelemetry();
    });
})();
