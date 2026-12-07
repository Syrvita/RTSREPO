/**
 * ROVER FLEET SYSTEMS - ACTIVE BOOKINGS CONTROLLER (js/active-bookings.js)
 * Form PB-005 / PB-006 / PB-017: Active Bookings & Live Dispatches Module
 * Scoped Multi-Page Architecture (MPA)
 */

document.addEventListener("DOMContentLoaded", async function () {
    var sessionCtx = await window.RoverDB.requireAuth(["client", "admin"]);
    if (!sessionCtx) return;

    var fmt = window.RoverFormat || {
        formatLabel: function (v) { return String(v || ""); }
    };

    var reservationsCache = [];
    var currentFilter = "all";

    var tbody = document.getElementById("activeBookingsTableBody");
    var searchInput = document.getElementById("activeBookingsSearchInput");
    var paginationInfo = document.getElementById("activePaginationInfo");

    function clearElement(el) {
        if (!el) return;
        while (el.firstChild) {
            el.removeChild(el.firstChild);
        }
    }

    function syncFeaturedTracker(activeTrips) {
        var card = document.getElementById("featuredLiveTrackerCard");
        var liveTrip = activeTrips.find(function (t) { return t.category === "in-transit"; }) || activeTrips[0];
        if (!liveTrip) {
            if (card) card.style.display = "none";
            return;
        }
        if (card) card.style.display = "block";

        var setText = function (id, txt) {
            var el = document.getElementById(id);
            if (el) el.textContent = txt;
        };

        setText("featuredTrackerTitle", "Trip " + liveTrip.displayId + " \u2022 " + liveTrip.corridor);
        setText("featuredTrackerWindow", liveTrip.schedule);
        setText("featuredTrackerOrigin", liveTrip.origin);
        setText("featuredTrackerPickupTime", "Pickup: " + liveTrip.startFormatted);
        setText("featuredTrackerStatusText", liveTrip.statusLabel);
        setText("featuredTrackerDest", liveTrip.destination);
        setText("featuredTrackerReturnTime", "Return: " + liveTrip.returnFormatted);
        setText("featuredTrackerCoords", liveTrip.gpsCoordsText);
        setText("featuredTrackerCorridorTag", liveTrip.corridorTagText);
        setText("featuredTrackerAsset", liveTrip.unitSummary);
        setText("featuredTrackerPlate", liveTrip.vehicleTag);
        setText("featuredTrackerUnitTag", liveTrip.progressText);
        setText("featuredTrackerDriverName", liveTrip.driver);
        setText("featuredTrackerDriverMeta", liveTrip.driverTag);
        setText("featuredTrackerDriverRating", liveTrip.driverRatingText);

        var drvInitEl = document.getElementById("featuredTrackerDriverInitials");
        if (drvInitEl) drvInitEl.textContent = liveTrip.driverInitials;

        var barEl = document.getElementById("telemetryProgressBar");
        var speedPillEl = document.getElementById("telemetrySpeedPill");
        var pct = liveTrip.statusCode === "in_transit" ? "65%" : (liveTrip.statusCode === "en_route" ? "35%" : "12%");
        if (barEl) barEl.style.width = pct;
        if (speedPillEl) speedPillEl.textContent = liveTrip.statusLabel + " \u2022 " + liveTrip.speedText;

        var inspectBtn = document.getElementById("inspectManifestBtn");
        if (inspectBtn) {
            inspectBtn.href = "reservation-details.html?from=active-bookings&id=" + encodeURIComponent(liveTrip.rawId);
        }
    }

    function renderActiveTable() {
        if (!tbody) return;

        var isAdmin = sessionCtx.profile.role === "admin";
        var myId = sessionCtx.user.id;

        var tripData = reservationsCache
            .filter(function (r) {
                if (!isAdmin && r.client_id !== myId) return false;
                return ["confirmed", "pending_dispatch", "driver_assigned", "en_route", "in_transit"].indexOf(r.statusCode) !== -1;
            })
            .map(function (r) {
                var isInTransit = r.statusCode === "in_transit" || r.statusCode === "en_route";
                var allocs = r.activeAllocations || [];
                var firstAlloc = allocs[0] || null;
                var leadVehicle = (firstAlloc && firstAlloc.vehicle) || r.vehicle;
                var leadDriver = (firstAlloc && firstAlloc.driver) || r.driver;

                var platesList = allocs
                    .filter(function (a) { return !!a.vehicle; })
                    .map(function (a) { return a.vehicle.plate_number; });
                var driversList = allocs
                    .filter(function (a) { return !!a.driverName; })
                    .map(function (a) { return a.driverName; });

                var driverMain = driversList.length > 0
                    ? (driversList.length > 1 ? driversList[0] + " (+" + (driversList.length - 1) + " more)" : driversList[0])
                    : "Pending Pilot Assignment";
                var drvParts = driverMain.split(" ").filter(Boolean);
                var drvInit = drvParts.length > 1 ? (drvParts[0][0] + drvParts[1][0]).toUpperCase() : "RV";

                return {
                    rawId: r.id,
                    displayId: r.displayId,
                    unitSummary: r.unitSummary,
                    progressText: r.assignmentProgressText,
                    vehicleTag: platesList.length > 0 ? ("Plates: " + platesList.join(", ")) : "Pending Vehicle Staging",
                    driver: driverMain,
                    driverTag: leadDriver ? (leadDriver.displayId + " \u2022 Lic: " + leadDriver.license) : "Roster Assignment",
                    driverRatingText: leadDriver ? leadDriver.rating : "4.9 / 5.0",
                    driverInitials: drvInit,
                    origin: r.origin,
                    destination: r.destination,
                    corridor: r.route,
                    corridorSub: r.notes || "Corporate Shuttle Dispatch",
                    schedule: r.schedule,
                    startFormatted: r.start,
                    returnFormatted: r.return,
                    gpsCoordsText: leadVehicle ? (Number(leadVehicle.lat).toFixed(4) + " N, " + Number(leadVehicle.lng).toFixed(4) + " E") : "Telemetry Mesh Standby",
                    corridorTagText: leadVehicle ? leadVehicle.corridor : "Corridor Staging",
                    speedText: leadVehicle && Number(leadVehicle.speedKmh) > 0 ? (leadVehicle.speedKmh + " km/h") : "Standby",
                    statusLabel: fmt.formatLabel(r.statusCode),
                    statusCode: r.statusCode,
                    category: isInTransit ? "in-transit" : "staged",
                    passengers: r.estimatedPax || 14,
                    actionType: isInTransit ? "track" : "manifest"
                };
            });

        syncFeaturedTracker(tripData);

        var inTransitCount = tripData.filter(function (t) { return t.category === "in-transit"; }).length;
        var stagedCount = tripData.filter(function (t) { return t.category === "staged"; }).length;
        var totalPax = tripData.reduce(function (sum, t) { return sum + (Number(t.passengers) || 0); }, 0);

        var elInTransit = document.getElementById("metricLiveInTransit");
        var elStaged = document.getElementById("metricConfirmedStaged");
        var elPax = document.getElementById("metricActivePassengers");

        if (elInTransit) elInTransit.textContent = inTransitCount + " Trip" + (inTransitCount === 1 ? "" : "s");
        if (elStaged) elStaged.textContent = stagedCount + " Trip" + (stagedCount === 1 ? "" : "s");
        if (elPax) elPax.textContent = totalPax + " Pax";

        var elLiveSub = document.getElementById("metricLiveSubtext");
        var elStagedSub = document.getElementById("metricStagedSubtext");
        if (elLiveSub) elLiveSub.textContent = inTransitCount > 0 ? "Active corridor telemetry live" : "No shuttles currently in transit";
        if (elStagedSub) elStagedSub.textContent = stagedCount + " confirmed or assigned awaiting departure";

        var tabAllEl = document.getElementById("tabAllActive");
        var tabTransitEl = document.getElementById("tabInTransit");
        var tabStagedEl = document.getElementById("tabStaged");

        if (tabAllEl) tabAllEl.textContent = "All Active (" + tripData.length + ")";
        if (tabTransitEl) tabTransitEl.textContent = "In Transit (" + inTransitCount + ")";
        if (tabStagedEl) tabStagedEl.textContent = "Staged (" + stagedCount + ")";

        var sidebarBadge = document.getElementById("sidebarActiveBookingsCount");
        if (sidebarBadge) sidebarBadge.textContent = String(tripData.length);

        var countBadge = document.getElementById("headerManifestBadge");
        if (countBadge) countBadge.textContent = tripData.length + " Active Manifest" + (tripData.length === 1 ? "" : "s");

        var query = searchInput ? searchInput.value.toLowerCase().trim() : "";
        var filtered = tripData.filter(function (item) {
            var matchesQuery = !query ||
                item.displayId.toLowerCase().includes(query) ||
                item.unitSummary.toLowerCase().includes(query) ||
                item.driver.toLowerCase().includes(query) ||
                item.corridor.toLowerCase().includes(query) ||
                item.statusLabel.toLowerCase().includes(query);

            if (!matchesQuery) return false;
            if (currentFilter === "in-transit") return item.category === "in-transit";
            if (currentFilter === "staged") return item.category === "staged";
            return true;
        });

        clearElement(tbody);

        if (filtered.length === 0) {
            var emptyTr = document.createElement("tr");
            var emptyTd = document.createElement("td");
            emptyTd.colSpan = 7;
            emptyTd.style.cssText = "text-align: center; color: #64748B; padding: 2.5rem;";
            emptyTd.textContent = "No active fleet manifests match the current filter or search criteria.";
            emptyTr.appendChild(emptyTd);
            tbody.appendChild(emptyTr);
            if (paginationInfo) paginationInfo.textContent = "Showing 0 of 0 active trips";
            return;
        }

        filtered.forEach(function (item) {
            var tr = document.createElement("tr");
            var paramId = encodeURIComponent(item.rawId);

            var tdId = document.createElement("td");
            var idLink = document.createElement("a");
            idLink.href = "reservation-details.html?from=active-bookings&id=" + paramId;
            idLink.style.cssText = "font-weight: 700; color: #D32F2F; text-decoration: none;";
            idLink.className = "tabular-nums";
            idLink.textContent = item.displayId;
            tdId.appendChild(idLink);

            var tdVeh = document.createElement("td");
            var vehMain = document.createElement("div");
            vehMain.style.cssText = "font-weight: 600; color: #1E293B;";
            vehMain.textContent = item.unitSummary;
            var vehSub = document.createElement("div");
            vehSub.style.cssText = "font-size: 0.75rem; color: #64748B;";
            vehSub.textContent = item.vehicleTag;
            tdVeh.appendChild(vehMain);
            tdVeh.appendChild(vehSub);

            var tdDrv = document.createElement("td");
            var drvMain = document.createElement("div");
            drvMain.style.cssText = "font-weight: 600; color: #1E293B;";
            drvMain.textContent = item.driver;
            var drvSub = document.createElement("div");
            drvSub.style.cssText = "font-size: 0.75rem; color: #64748B;";
            drvSub.textContent = item.driverTag;
            tdDrv.appendChild(drvMain);
            tdDrv.appendChild(drvSub);

            var tdCorr = document.createElement("td");
            var corrMain = document.createElement("div");
            corrMain.style.cssText = "font-weight: 500; color: #1E293B;";
            corrMain.textContent = item.corridor;
            var corrSub = document.createElement("div");
            corrSub.style.cssText = "font-size: 0.75rem; color: #64748B;";
            corrSub.textContent = item.corridorSub;
            tdCorr.appendChild(corrMain);
            tdCorr.appendChild(corrSub);

            var tdSched = document.createElement("td");
            var schedDiv = document.createElement("div");
            schedDiv.style.cssText = "font-size: 0.8125rem; color: #1E293B; font-weight: 600;";
            schedDiv.textContent = item.schedule;
            tdSched.appendChild(schedDiv);

            var tdStat = document.createElement("td");
            var pill = document.createElement("span");
            if (item.category === "in-transit") {
                pill.className = "rover-pill rover-pill-blue";
            } else if (item.statusCode === "confirmed" || item.statusCode === "driver_assigned") {
                pill.className = "rover-pill rover-pill-green";
            } else {
                pill.className = "rover-pill rover-pill-amber";
            }
            pill.textContent = item.statusLabel;
            tdStat.appendChild(pill);

            var tdAct = document.createElement("td");
            var actLink = document.createElement("a");
            actLink.href = "reservation-details.html?from=active-bookings&id=" + paramId;
            actLink.className = "btn-table-action";
            actLink.textContent = item.actionType === "track" ? "Track Trip" : "View Manifest";
            tdAct.appendChild(actLink);

            tr.appendChild(tdId);
            tr.appendChild(tdVeh);
            tr.appendChild(tdDrv);
            tr.appendChild(tdCorr);
            tr.appendChild(tdSched);
            tr.appendChild(tdStat);
            tr.appendChild(tdAct);
            tbody.appendChild(tr);
        });

        if (paginationInfo) {
            paginationInfo.textContent = "Showing 1 to " + filtered.length + " of " + filtered.length + " active trips";
        }
    }

    async function loadActiveTrips() {
        try {
            reservationsCache = await window.RoverDB.getReservations();
            renderActiveTable();
        } catch (err) {
            if (window.ROVER_UI) {
                window.ROVER_UI.showToast(window.RoverDB.sanitizeError(err, "Unable to load active manifests."), "error");
            }
        }
    }

    var tabAll = document.getElementById("tabAllActive");
    var tabTransit = document.getElementById("tabInTransit");
    var tabStaged = document.getElementById("tabStaged");

    function setActiveTab(activeBtn, filter) {
        [tabAll, tabTransit, tabStaged].forEach(function (btn) {
            if (btn) btn.classList.remove("active");
        });
        if (activeBtn) activeBtn.classList.add("active");
        currentFilter = filter;
        renderActiveTable();
    }

    if (tabAll) tabAll.addEventListener("click", function () { setActiveTab(tabAll, "all"); });
    if (tabTransit) tabTransit.addEventListener("click", function () { setActiveTab(tabTransit, "in-transit"); });
    if (tabStaged) tabStaged.addEventListener("click", function () { setActiveTab(tabStaged, "staged"); });
    if (searchInput) searchInput.addEventListener("input", renderActiveTable);

    var refreshBtn = document.getElementById("refreshTelemetryBtn");
    var refreshIcon = document.getElementById("refreshIconSvg");
    if (refreshBtn) {
        refreshBtn.addEventListener("click", async function () {
            if (refreshIcon) {
                refreshIcon.style.transition = "transform 0.8s ease-in-out";
                refreshIcon.style.transform = "rotate(360deg)";
                setTimeout(function () {
                    refreshIcon.style.transition = "none";
                    refreshIcon.style.transform = "rotate(0deg)";
                }, 800);
            }
            await loadActiveTrips();
            if (window.ROVER_UI) {
                window.ROVER_UI.showToast("Live active manifests refreshed from ROVER telemetry database.", "success");
            }
        });
    }

    var callDeskBtn = document.getElementById("callDriverDeskBtn");
    if (callDeskBtn) {
        callDeskBtn.addEventListener("click", function () {
            if (window.ROVER_UI) {
                window.ROVER_UI.showToast("Manila Hub Staging Desk Hotline: +63 (2) 8888-ROVER.", "info");
            }
        });
    }

    await loadActiveTrips();
});
