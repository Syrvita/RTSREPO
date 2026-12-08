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

        function renderCorridorMap(filteredUnits) {
            var markerLayer = document.getElementById("corridorMapMarkers");
            var rosterList = document.getElementById("telemetryMapRosterList");
            setText("mapVisibleUnitCount", filteredUnits.length + (filteredUnits.length === 1 ? " Unit Plotted" : " Units Plotted"));
            setText("rosterCountBadge", filteredUnits.length + " Units");

            if (markerLayer) {
                markerLayer.textContent = "";
                filteredUnits.forEach(function (u) {
                    var pin = document.createElement("button");
                    pin.type = "button";
                    pin.className = "map-vehicle-pin pin-" + u.telemetryCategory + (selectedUnitId === u.id ? " selected" : "");
                    pin.style.left = u.mapX + "%";
                    pin.style.top = u.mapY + "%";
                    pin.title = u.displayId + " (" + u.plate + ") \u2014 " + u.corridor + " \u2022 " + u.speedKmh + " km/h";
                    pin.setAttribute("data-unit-id", u.id);
                    pin.textContent = u.plate.slice(-3);
                    pin.addEventListener("click", function () {
                        selectedUnitId = u.id;
                        openTelemetryModal(u.id);
                    });
                    markerLayer.appendChild(pin);
                });
            }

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

        var stageHeaderBtn = document.getElementById("stageDispatchHeaderBtn");
        if (stageHeaderBtn) {
            stageHeaderBtn.addEventListener("click", function () {
                window.location.href = "service-orders.html";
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
                window.location.href = "service-orders.html";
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
