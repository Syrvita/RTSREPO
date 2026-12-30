/**
 * ROVER FLEET SYSTEMS - FLEET REGISTRY CONTROLLER (js/fleet-registry.js)
 * Scoped Multi-Page Architecture (MPA)
 * Asset Inventory & Fleet Tracking Controller
 */

document.addEventListener("DOMContentLoaded", async function () {
    // 1. Server-Verified RBAC Route Protection (Allows Manager and Admin)
    var sessionCtx = await window.RoverDB.requireAuth(["manager", "admin"]);
    if (!sessionCtx) return;

    if (window.RoverProfileSettings && typeof window.RoverProfileSettings.init === "function") {
        window.RoverProfileSettings.init(sessionCtx.profile, sessionCtx.driver);
    }

    var DEFAULT_INSTALLED_FEATURES = ["Autosweep RFID", "Easytrip RFID"];
    var ALLOWED_IMAGE_MIMES = ["image/jpeg", "image/png", "image/webp"];
    var MAX_IMAGE_BYTES = 5 * 1024 * 1024;

    var fleetCache = [];
    var reservationsCache = [];
    var currentFilter = "all";
    var fleetPage = 1;

    var editingVehicleId = null;
    var editingOriginalDailyRate = null;
    var userChangedVariantInModal = false;
    var pendingPhotoFile = null;
    var pendingObjectUrl = null;
    var existingImageUrl = null;
    var photoRemoved = false;
    var photoTransform = { scale: 1, x: 50, y: 50 };

    function clampTransform(t) {
        if (window.RoverDB && typeof window.RoverDB.normalizeImageTransform === "function") {
            return window.RoverDB.normalizeImageTransform(t);
        }
        var src = (t && typeof t === "object") ? t : {};
        var s = Number(src.scale);
        var x = Number(src.x);
        var y = Number(src.y);
        if (!Number.isFinite(s)) s = 1;
        if (!Number.isFinite(x)) x = 50;
        if (!Number.isFinite(y)) y = 50;
        return {
            scale: Math.max(1, Math.min(2, Math.round(s * 100) / 100)),
            x: Math.max(0, Math.min(100, Math.round(x))),
            y: Math.max(0, Math.min(100, Math.round(y)))
        };
    }

    function createPlaceholderVanSvg(size) {
        var svgNs = "http://www.w3.org/2000/svg";
        var svg = document.createElementNS(svgNs, "svg");
        svg.setAttribute("width", String(size || 18));
        svg.setAttribute("height", String(size || 18));
        svg.setAttribute("viewBox", "0 0 24 24");
        svg.setAttribute("fill", "none");
        svg.setAttribute("stroke", "currentColor");
        svg.setAttribute("stroke-width", "1.75");
        svg.setAttribute("stroke-linecap", "round");
        svg.setAttribute("stroke-linejoin", "round");
        svg.setAttribute("aria-hidden", "true");
        var r1 = document.createElementNS(svgNs, "rect");
        r1.setAttribute("x", "1");
        r1.setAttribute("y", "3");
        r1.setAttribute("width", "15");
        r1.setAttribute("height", "13");
        var p1 = document.createElementNS(svgNs, "polygon");
        p1.setAttribute("points", "16 8 20 8 23 11 23 16 16 16 16 8");
        var c1 = document.createElementNS(svgNs, "circle");
        c1.setAttribute("cx", "5.5");
        c1.setAttribute("cy", "18.5");
        c1.setAttribute("r", "2.5");
        var c2 = document.createElementNS(svgNs, "circle");
        c2.setAttribute("cx", "18.5");
        c2.setAttribute("cy", "18.5");
        c2.setAttribute("r", "2.5");
        svg.appendChild(r1);
        svg.appendChild(p1);
        svg.appendChild(c1);
        svg.appendChild(c2);
        return svg;
    }

    function buildVehicleThumbBox(unit) {
        var box = document.createElement("div");
        box.className = "fleet-thumb-box";
        if (unit && unit.image_url) {
            var t = clampTransform(unit.image_transform);
            var img = document.createElement("img");
            img.src = unit.image_url;
            img.alt = unit.plate || "Fleet vehicle";
            img.loading = "lazy";
            img.style.objectPosition = t.x + "% " + t.y + "%";
            img.style.transform = "scale(" + t.scale + ")";
            img.style.transformOrigin = t.x + "% " + t.y + "%";
            img.addEventListener("error", function () {
                clearElement(box);
                box.appendChild(createPlaceholderVanSvg(18));
            });
            box.appendChild(img);
        } else {
            box.appendChild(createPlaceholderVanSvg(18));
        }
        return box;
    }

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

    // Adapt sidebar cleanly if logged in as Admin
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
                { href: "manager.html", label: "Fleet Telemetry" },
                { href: "fleet-registry.html", label: "Fleet Registry", active: true },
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

    var tbody = document.getElementById("fleetTableBody");
    var searchInput = document.getElementById("fleetSearchInput");
    var exportBtn = document.getElementById("exportFleetCsvBtn");

    function isMaintenanceStatus(statusStr) {
        var s = String(statusStr || "").toLowerCase();
        return s === "maintenance" || s.includes("maintenance") || s.includes("pms") || s.includes("offline");
    }

    function isAvailableStatus(statusStr) {
        return String(statusStr || "") === "Available";
    }

    function isVansCategory(unit) {
        var t = String(unit.type || "").toLowerCase();
        var m = String(unit.model || "").toLowerCase();
        return t.includes("van") || m.includes("hiace") || m.includes("urvan");
    }

    function isUtilityCategory(unit) {
        var t = String(unit.type || "").toLowerCase();
        var m = String(unit.model || "").toLowerCase();
        return t.includes("utility") || t.includes("cargo") || m.includes("l300") || m.includes("traviz");
    }

    function isExecCategory(unit) {
        var t = String(unit.type || "").toLowerCase();
        var m = String(unit.model || "").toLowerCase();
        return t.includes("executive") || m.includes("starex") || m.includes("staria") || m.includes("grandia");
    }

    function buildUnitStatusPill(unit) {
        var raw = String(unit.status || "Available");
        var pill = document.createElement("span");
        if (isAvailableStatus(raw)) {
            pill.className = "pill-status pill-available";
            pill.textContent = "\u25CF Available";
        } else if (isMaintenanceStatus(raw)) {
            pill.className = "pill-status pill-maintenance";
            pill.textContent = "\u25CF Maintenance";
        } else if (raw === "Locked / In-Use" || raw.includes("In Transit") || raw.includes("Active Trip") || raw.includes("En Route")) {
            pill.className = "pill-status pill-in-use";
            pill.textContent = "\u25CF " + raw;
        } else {
            pill.className = "pill-status pill-assigned";
            pill.textContent = "\u25CF " + (raw === "Assigned" ? "Assigned (Clear)" : raw);
        }
        return pill;
    }

    function getUnitActiveTrip(unitId) {
        return reservationsCache.find(function (r) {
            var activeStatuses = ["submitted", "pending_dispatch", "driver_assigned", "confirmed", "en_route", "in_transit"];
            if (activeStatuses.indexOf(r.statusCode) === -1) return false;
            var hasSlot = Array.isArray(r.allocations) && r.allocations.some(function (a) {
                return a.vehicleId === unitId && a.unitStatusCode !== "cancelled" && a.unitStatusCode !== "completed";
            });
            return hasSlot || r.vehicle_id === unitId;
        }) || null;
    }

    function renderFleetTable() {
        if (!tbody) return;
        var fleet = fleetCache;

        var totalUnits = fleet.length;
        var availableUnits = fleet.filter(function (u) { return isAvailableStatus(u.status); }).length;
        var maintenanceUnits = fleet.filter(function (u) { return isMaintenanceStatus(u.status); }).length;
        var inUseUnits = fleet.filter(function (u) { return !isAvailableStatus(u.status) && !isMaintenanceStatus(u.status); }).length;
        var vansCount = fleet.filter(isVansCategory).length;
        var utilityCount = fleet.filter(isUtilityCategory).length;
        var execCount = fleet.filter(isExecCategory).length;

        var elTotal = document.getElementById("metricFleetTotal");
        var elAvailable = document.getElementById("metricFleetAvailable");
        var elActive = document.getElementById("metricFleetActive");
        var elMaint = document.getElementById("metricFleetMaintenance");

        if (elTotal) elTotal.textContent = String(totalUnits);
        if (elAvailable) elAvailable.textContent = String(availableUnits);
        if (elActive) elActive.textContent = String(inUseUnits);
        if (elMaint) elMaint.textContent = String(maintenanceUnits);

        var fAll = document.getElementById("filterFleetAll");
        var fAvail = document.getElementById("filterFleetAvailable");
        var fUse = document.getElementById("filterFleetInUse");
        var fVans = document.getElementById("filterFleetVans");
        var fUtil = document.getElementById("filterFleetUtility");
        var fExec = document.getElementById("filterFleetExec");

        if (fAll) fAll.textContent = "All Units (" + totalUnits + ")";
        if (fAvail) fAvail.textContent = "Available (" + availableUnits + ")";
        if (fUse) fUse.textContent = "In-Use / Assigned (" + inUseUnits + ")";
        if (fVans) fVans.textContent = "Passenger Vans (" + vansCount + ")";
        if (fUtil) fUtil.textContent = "Utility & Cargo (" + utilityCount + ")";
        if (fExec) fExec.textContent = "Executive (" + execCount + ")";

        var query = searchInput ? searchInput.value.toLowerCase().trim() : "";
        var filtered = fleet.filter(function (unit) {
            var matchesQuery = !query ||
                unit.displayId.toLowerCase().includes(query) ||
                unit.model.toLowerCase().includes(query) ||
                unit.type.toLowerCase().includes(query) ||
                unit.plate.toLowerCase().includes(query) ||
                unit.hub.toLowerCase().includes(query) ||
                unit.status.toLowerCase().includes(query);
            if (!matchesQuery) return false;

            if (currentFilter === "available") return isAvailableStatus(unit.status);
            if (currentFilter === "in-use") return !isAvailableStatus(unit.status) && !isMaintenanceStatus(unit.status);
            if (currentFilter === "vans") return isVansCategory(unit);
            if (currentFilter === "utility") return isUtilityCategory(unit);
            if (currentFilter === "exec") return isExecCategory(unit);
            return true;
        });

        clearElement(tbody);

        var pagEl = document.getElementById("fleetPaginationBar");
        var pageState = window.RoverPagination
            ? window.RoverPagination.paginate(filtered, fleetPage, 10)
            : { pageItems: filtered, currentPage: 1, totalPages: 1, totalItems: filtered.length, startIdx: 0, endIdx: filtered.length };
        fleetPage = pageState.currentPage;
        if (pagEl && window.RoverPagination) {
            window.RoverPagination.renderBar(pagEl, pageState, function (nextPage) {
                fleetPage = nextPage;
                renderFleetTable();
            });
        }

        if (filtered.length === 0) {
            var emptyTr = document.createElement("tr");
            var emptyTd = document.createElement("td");
            emptyTd.colSpan = 6;
            emptyTd.style.cssText = "text-align: center; color: #64748B; padding: 2rem;";
            emptyTd.textContent = "No vehicle assets match the current filter or search criteria.";
            emptyTr.appendChild(emptyTd);
            tbody.appendChild(emptyTr);
            return;
        }

        pageState.pageItems.forEach(function (unit) {
            var tr = document.createElement("tr");
            var hubInfo = unit.gpsHub || "Manila Hub";
            var linkedTrip = getUnitActiveTrip(unit.id);

            // 1. Vehicle & Plate
            var tdVehicle = document.createElement("td");
            var cellWrap = document.createElement("div");
            cellWrap.className = "fleet-vehicle-cell";
            cellWrap.appendChild(buildVehicleThumbBox(unit));

            var infoWrap = document.createElement("div");
            infoWrap.className = "fleet-vehicle-info";

            var modelMain = document.createElement("div");
            modelMain.style.cssText = "font-weight: 600; color: #1E293B;";
            var idTag = document.createElement("span");
            idTag.style.color = "#1565C0";
            idTag.className = "tabular-nums";
            idTag.textContent = unit.displayId;
            modelMain.appendChild(idTag);
            modelMain.appendChild(document.createTextNode(" \u2022 " + unit.model));
            var modelSub = document.createElement("div");
            modelSub.className = "cell-subtext";
            modelSub.appendChild(document.createTextNode("Plate: "));
            var plateStrong = document.createElement("strong");
            plateStrong.className = "tabular-nums";
            plateStrong.textContent = unit.plate;
            modelSub.appendChild(plateStrong);
            modelSub.appendChild(document.createTextNode(" \u2022 " + hubInfo + " \u2022 Rate " + window.ROVER_UI.formatPHP(unit.dailyRatePhp)));
            infoWrap.appendChild(modelMain);
            infoWrap.appendChild(modelSub);
            cellWrap.appendChild(infoWrap);
            tdVehicle.appendChild(cellWrap);

            // 2. Classification
            var tdType = document.createElement("td");
            var typeBadge = document.createElement("span");
            typeBadge.className = "type-badge";
            typeBadge.textContent = unit.type;
            tdType.appendChild(typeBadge);

            // 3. Capacity
            var tdCap = document.createElement("td");
            var capStrong = document.createElement("strong");
            capStrong.className = "tabular-nums";
            capStrong.textContent = unit.capacity + " PAX";
            tdCap.appendChild(capStrong);

            // 4. Status
            var tdStat = document.createElement("td");
            tdStat.appendChild(buildUnitStatusPill(unit));

            // 5. Buffer / Trip
            var tdBuf = document.createElement("td");
            if (linkedTrip) {
                var tripStrong = document.createElement("strong");
                tripStrong.style.color = "#D32F2F";
                tripStrong.className = "tabular-nums";
                tripStrong.textContent = "Trip " + linkedTrip.displayId;
                tdBuf.appendChild(tripStrong);
            } else if (isMaintenanceStatus(unit.status)) {
                var maintSpan = document.createElement("span");
                maintSpan.style.cssText = "color: #B45309; font-weight: 500;";
                maintSpan.textContent = "Under Scheduled PMS";
                tdBuf.appendChild(maintSpan);
            } else {
                var readySpan = document.createElement("span");
                readySpan.style.color = "#64748B";
                readySpan.textContent = "Ready at " + hubInfo;
                tdBuf.appendChild(readySpan);
            }

            // 6. Actions
            var tdAct = document.createElement("td");
            var actWrap = document.createElement("div");
            actWrap.className = "table-actions-cell";

            var editBtn = document.createElement("button");
            editBtn.type = "button";
            editBtn.className = "btn btn-table-action btn-sm btn-edit-vehicle";
            editBtn.setAttribute("data-unit-id", unit.id);
            editBtn.textContent = "Edit";
            editBtn.addEventListener("click", function () {
                openEditModal(unit);
            });

            var inspectBtn = document.createElement("button");
            inspectBtn.type = "button";
            inspectBtn.className = "btn btn-table-action btn-sm btn-inspect-schedule";
            inspectBtn.setAttribute("data-unit-id", unit.id);
            inspectBtn.textContent = "Schedule";
            inspectBtn.addEventListener("click", function () {
                openVehicleScheduleModal(unit.id);
            });

            var toggleCondBtn = document.createElement("button");
            toggleCondBtn.type = "button";
            var isMaint = isMaintenanceStatus(unit.status);
            var unitAvailCode = String(unit.availability_status || "").toLowerCase();
            var linkedTripStatusCode = linkedTrip ? String(linkedTrip.statusCode || "").toLowerCase() : "";
            var isActiveTransit = unitAvailCode === "in_transit" || unitAvailCode === "en_route" || linkedTripStatusCode === "in_transit" || linkedTripStatusCode === "en_route";
            toggleCondBtn.className = isMaint
                ? "btn btn-sm btn-pms-toggle btn-pms-active"
                : "btn btn-secondary btn-sm btn-pms-toggle";
            toggleCondBtn.textContent = isMaint ? "In PMS" : "PMS Hold";
            toggleCondBtn.setAttribute("aria-pressed", isMaint ? "true" : "false");
            if (!isMaint && isActiveTransit) {
                toggleCondBtn.disabled = true;
                toggleCondBtn.setAttribute("aria-disabled", "true");
                toggleCondBtn.classList.add("btn-pms-locked");
                toggleCondBtn.title = "Cannot place on PMS Hold while vehicle is En Route or In Transit";
            } else {
                toggleCondBtn.disabled = false;
                toggleCondBtn.setAttribute("aria-disabled", "false");
                toggleCondBtn.title = isMaint ? "In maintenance \u2014 click to mark ready" : "Put vehicle on maintenance hold";
            }
            toggleCondBtn.addEventListener("click", async function () {
                if (!isMaint && isActiveTransit) {
                    notify("Cannot place " + unit.plate + " on PMS Hold while it is En Route or In Transit.", "error");
                    return;
                }
                var nextCond = isMaint ? "operational" : "maintenance";
                var nextAvail = isMaint ? "available" : "unavailable";
                var nextIgn = isMaint ? "idle" : "off";
                try {
                    await window.RoverDB.updateVehicle(unit.id, {
                        condition_status: nextCond,
                        availability_status: nextAvail,
                        ignition_status: nextIgn
                    });
                    await loadFleetData();
                    var labelDisp = window.RoverFormat ? window.RoverFormat.formatLabel(isMaint ? "available" : "maintenance") : nextAvail;
                    notify("Vehicle " + unit.plate + " updated to " + labelDisp + ".", "success");
                } catch (err) {
                    notify(window.RoverDB.sanitizeError(err, "Unable to update vehicle status."), "error");
                }
            });

            actWrap.appendChild(editBtn);
            actWrap.appendChild(inspectBtn);
            actWrap.appendChild(toggleCondBtn);
            tdAct.appendChild(actWrap);

            tr.appendChild(tdVehicle);
            tr.appendChild(tdType);
            tr.appendChild(tdCap);
            tr.appendChild(tdStat);
            tr.appendChild(tdBuf);
            tr.appendChild(tdAct);
            tbody.appendChild(tr);
        });
    }

    async function loadFleetData() {
        try {
            var res = await Promise.all([
                window.RoverDB.getVehicles(),
                window.RoverDB.getReservations()
            ]);
            fleetCache = res[0];
            reservationsCache = res[1];
            renderFleetTable();
        } catch (err) {
            notify(window.RoverDB.sanitizeError(err, "Unable to load live fleet registry."), "error");
        }
    }

    if (searchInput) {
        searchInput.addEventListener("input", function () {
            fleetPage = 1;
            renderFleetTable();
        });
    }

    var filterBtns = [
        { id: "filterFleetAll", filter: "all" },
        { id: "filterFleetAvailable", filter: "available" },
        { id: "filterFleetInUse", filter: "in-use" },
        { id: "filterFleetVans", filter: "vans" },
        { id: "filterFleetUtility", filter: "utility" },
        { id: "filterFleetExec", filter: "exec" }
    ];

    filterBtns.forEach(function (item) {
        var btn = document.getElementById(item.id);
        if (btn) {
            btn.addEventListener("click", function () {
                filterBtns.forEach(function (b) {
                    var el = document.getElementById(b.id);
                    if (el) el.classList.remove("active");
                });
                btn.classList.add("active");
                currentFilter = item.filter;
                fleetPage = 1;
                renderFleetTable();
            });
        }
    });

    if (exportBtn) {
        exportBtn.addEventListener("click", function () {
            var csv = "UNIT ID,PLATE,MODEL,CLASSIFICATION,CAPACITY,HUB,STATUS,ODOMETER (KM),DAILY RATE PHP\n";
            fleetCache.forEach(function (u) {
                csv += "\"" + u.displayId + "\",\"" + u.plate + "\",\"" + u.model + "\",\"" + u.type + "\",\"" + u.capacity + " PAX\",\"" + u.gpsHub + "\",\"" + u.status + "\",\"" + u.odometerKm + "\",\"" + u.dailyRatePhp + "\"\n";
            });
            var blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
            var url = URL.createObjectURL(blob);
            var a = document.createElement("a");
            a.href = url;
            a.download = "rover_fleet_manifest_" + Date.now() + ".csv";
            a.click();
            notify("Fleet asset manifest exported to CSV.", "success");
        });
    }

    // Add / Edit Vehicle Modal (#addVehicleModal)
    var addVehicleModal = document.getElementById("addVehicleModal");
    var addVehicleModalTitle = document.getElementById("addVehicleModalTitle");
    var addVehicleModalBadge = document.getElementById("addVehicleModalBadge");
    var addVehicleModalSubtitle = document.getElementById("addVehicleModalSubtitle");
    var openAddVehicleModalBtn = document.getElementById("openAddVehicleModalBtn");
    var closeAddVehicleModalTopBtn = document.getElementById("closeAddVehicleModalTopBtn");
    var closeAddVehicleModalBtn = document.getElementById("closeAddVehicleModalBtn");
    var saveNewVehicleBtn = document.getElementById("saveNewVehicleBtn");
    var addVehicleForm = document.getElementById("addVehicleForm");
    var newVehicleModel = document.getElementById("newVehicleModel");
    var newVehicleVariant = document.getElementById("newVehicleVariant");
    var newVehicleVariantRateHint = document.getElementById("newVehicleVariantRateHint");
    var newVehicleCapacity = document.getElementById("newVehicleCapacity");
    var newVehiclePlate = document.getElementById("newVehiclePlate");
    var newVehicleHub = document.getElementById("newVehicleHub");
    var newVehicleStatus = document.getElementById("newVehicleStatus");

    // Installed Features & Photo Framing Controls
    var installedFeaturesGrid = document.getElementById("vehicleInstalledFeaturesGrid");
    var vehiclePhotoInput = document.getElementById("vehiclePhotoInput");
    var uploadVehiclePhotoBtn = document.getElementById("uploadVehiclePhotoBtn");
    var removeVehiclePhotoBtn = document.getElementById("removeVehiclePhotoBtn");
    var vehiclePhotoError = document.getElementById("vehiclePhotoError");
    var vehiclePhotoPreviewViewport = document.getElementById("vehiclePhotoPreviewViewport");
    var vehiclePhotoPreviewImg = document.getElementById("vehiclePhotoPreviewImg");
    var vehiclePhotoPlaceholder = document.getElementById("vehiclePhotoPlaceholder");
    var vehiclePhotoDragHint = document.getElementById("vehiclePhotoDragHint");
    var vehicleFramingControls = document.getElementById("vehicleFramingControls");
    var vehiclePhotoZoom = document.getElementById("vehiclePhotoZoom");
    var vehiclePhotoZoomVal = document.getElementById("vehiclePhotoZoomVal");
    var vehiclePhotoPosX = document.getElementById("vehiclePhotoPosX");
    var vehiclePhotoPosXVal = document.getElementById("vehiclePhotoPosXVal");
    var vehiclePhotoPosY = document.getElementById("vehiclePhotoPosY");
    var vehiclePhotoPosYVal = document.getElementById("vehiclePhotoPosYVal");
    var resetVehicleFramingBtn = document.getElementById("resetVehicleFramingBtn");

    function setPhotoError(msg) {
        if (!vehiclePhotoError) return;
        if (msg) {
            vehiclePhotoError.textContent = msg;
            vehiclePhotoError.style.display = "block";
        } else {
            vehiclePhotoError.textContent = "";
            vehiclePhotoError.style.display = "none";
        }
    }

    function revokePendingObjectUrl() {
        if (pendingObjectUrl) {
            try { URL.revokeObjectURL(pendingObjectUrl); } catch (e) {}
            pendingObjectUrl = null;
        }
    }

    function setInstalledFeatureCheckboxes(selectedList) {
        if (!installedFeaturesGrid) return;
        var selectedMap = {};
        (Array.isArray(selectedList) ? selectedList : []).forEach(function (val) {
            selectedMap[String(val || "").trim().toLowerCase()] = true;
        });
        var boxes = installedFeaturesGrid.querySelectorAll("input[name=\"installedFeatures\"]");
        boxes.forEach(function (box) {
            box.checked = !!selectedMap[String(box.value || "").trim().toLowerCase()];
        });
    }

    function getSelectedInstalledFeatures() {
        if (!installedFeaturesGrid) return [];
        var checked = [];
        var boxes = installedFeaturesGrid.querySelectorAll("input[name=\"installedFeatures\"]");
        boxes.forEach(function (box) {
            if (box.checked) checked.push(box.value);
        });
        return checked;
    }

    function applyPhotoTransform() {
        photoTransform = clampTransform(photoTransform);
        if (vehiclePhotoZoom) vehiclePhotoZoom.value = String(photoTransform.scale);
        if (vehiclePhotoZoomVal) vehiclePhotoZoomVal.textContent = photoTransform.scale.toFixed(2) + "x";
        if (vehiclePhotoPosX) vehiclePhotoPosX.value = String(photoTransform.x);
        if (vehiclePhotoPosXVal) vehiclePhotoPosXVal.textContent = photoTransform.x + "%";
        if (vehiclePhotoPosY) vehiclePhotoPosY.value = String(photoTransform.y);
        if (vehiclePhotoPosYVal) vehiclePhotoPosYVal.textContent = photoTransform.y + "%";

        if (vehiclePhotoPreviewImg) {
            vehiclePhotoPreviewImg.style.objectPosition = photoTransform.x + "% " + photoTransform.y + "%";
            vehiclePhotoPreviewImg.style.transform = "scale(" + photoTransform.scale + ")";
            vehiclePhotoPreviewImg.style.transformOrigin = photoTransform.x + "% " + photoTransform.y + "%";
        }
    }

    function renderPhotoPreviewState(srcUrl) {
        var hasImg = Boolean(srcUrl);
        if (vehiclePhotoPreviewImg) {
            if (hasImg) {
                vehiclePhotoPreviewImg.src = srcUrl;
                vehiclePhotoPreviewImg.hidden = false;
            } else {
                vehiclePhotoPreviewImg.removeAttribute("src");
                vehiclePhotoPreviewImg.hidden = true;
            }
        }
        if (vehiclePhotoPlaceholder) vehiclePhotoPlaceholder.style.display = hasImg ? "none" : "flex";
        if (vehiclePhotoDragHint) vehiclePhotoDragHint.hidden = !hasImg;
        if (removeVehiclePhotoBtn) removeVehiclePhotoBtn.style.display = hasImg ? "inline-flex" : "none";
        if (vehiclePhotoPreviewViewport) {
            if (hasImg) vehiclePhotoPreviewViewport.classList.remove("is-empty");
            else vehiclePhotoPreviewViewport.classList.add("is-empty");
        }
        if (vehicleFramingControls) {
            if (hasImg) vehicleFramingControls.classList.remove("is-disabled");
            else vehicleFramingControls.classList.add("is-disabled");
        }
        if (vehiclePhotoZoom) vehiclePhotoZoom.disabled = !hasImg;
        if (vehiclePhotoPosX) vehiclePhotoPosX.disabled = !hasImg;
        if (vehiclePhotoPosY) vehiclePhotoPosY.disabled = !hasImg;
        if (resetVehicleFramingBtn) resetVehicleFramingBtn.disabled = !hasImg;
        applyPhotoTransform();
    }

    function syncFleetVariantDetails(preserveCapacity) {
        var cat = window.RoverVehicleCatalog;
        if (!cat || !newVehicleModel) return;
        var baseVal = newVehicleModel.value || "Toyota HiAce";
        var variantVal = newVehicleVariant ? newVehicleVariant.value : "";
        var v = cat.findVariant(baseVal, variantVal);
        if (v) {
            var defaultCap = (v.defaultCapacity !== undefined ? v.defaultCapacity : v.capacity);
            if (!preserveCapacity && newVehicleCapacity) {
                newVehicleCapacity.value = String(defaultCap);
            }
            if (newVehicleVariantRateHint && window.RoverFormat) {
                var displayRate = (editingVehicleId && !userChangedVariantInModal && Number.isFinite(editingOriginalDailyRate) && editingOriginalDailyRate > 0)
                    ? editingOriginalDailyRate
                    : v.dailyRatePhp;
                var displayCap = (newVehicleCapacity && newVehicleCapacity.value)
                    ? newVehicleCapacity.value
                    : defaultCap;
                newVehicleVariantRateHint.textContent = "Est. Daily Charter Rate: " + window.RoverFormat.formatCurrencyPhp(displayRate) + " / day (" + v.tier + " \u2022 " + displayCap + " Seats)";
            }
        }
    }

    function populateFleetVariantsForModel(baseModel, preserveCapacity) {
        var cat = window.RoverVehicleCatalog;
        if (!cat || !newVehicleVariant) return;
        clearElement(newVehicleVariant);
        cat.getVariants(baseModel).forEach(function (v) {
            var opt = document.createElement("option");
            opt.value = v.label;
            opt.textContent = v.label;
            newVehicleVariant.appendChild(opt);
        });
        syncFleetVariantDetails(Boolean(preserveCapacity));
    }

    function initFleetCatalogDropdowns(preserveCapacity) {
        var cat = window.RoverVehicleCatalog;
        if (!cat || !newVehicleModel) return;
        clearElement(newVehicleModel);
        cat.getBaseModels().forEach(function (bm) {
            var opt = document.createElement("option");
            opt.value = bm;
            opt.textContent = bm;
            newVehicleModel.appendChild(opt);
        });
        populateFleetVariantsForModel(newVehicleModel.value, Boolean(preserveCapacity));
    }

    initFleetCatalogDropdowns();

    function ensureHubOptionExists(hubValue) {
        if (!newVehicleHub || !hubValue) return;
        var found = false;
        for (var i = 0; i < newVehicleHub.options.length; i++) {
            if (newVehicleHub.options[i].value === hubValue) {
                found = true;
                break;
            }
        }
        if (!found) {
            var opt = document.createElement("option");
            opt.value = hubValue;
            opt.textContent = hubValue;
            newVehicleHub.appendChild(opt);
        }
        newVehicleHub.value = hubValue;
    }

    function openAddModal() {
        editingVehicleId = null;
        editingOriginalDailyRate = null;
        userChangedVariantInModal = false;
        pendingPhotoFile = null;
        existingImageUrl = null;
        photoRemoved = false;
        revokePendingObjectUrl();
        photoTransform = { scale: 1, x: 50, y: 50 };
        setPhotoError("");
        if (addVehicleForm) addVehicleForm.reset();
        if (vehiclePhotoInput) vehiclePhotoInput.value = "";
        if (addVehicleModalTitle) addVehicleModalTitle.textContent = "Register New Fleet Asset";
        if (addVehicleModalBadge) addVehicleModalBadge.textContent = "FLEET INTAKE";
        if (addVehicleModalSubtitle) addVehicleModalSubtitle.textContent = "Enroll a Philippine commercial van into the active operational roster.";
        if (saveNewVehicleBtn) saveNewVehicleBtn.textContent = "Save Asset to Registry";
        initFleetCatalogDropdowns(false);
        if (newVehicleStatus) newVehicleStatus.value = "Available";
        if (newVehicleHub) newVehicleHub.value = "Manila Port Area";
        setInstalledFeatureCheckboxes(DEFAULT_INSTALLED_FEATURES);
        renderPhotoPreviewState(null);
        if (addVehicleModal) addVehicleModal.style.display = "flex";
    }

    function openEditModal(unit) {
        if (!unit) return;
        editingVehicleId = unit.id;
        editingOriginalDailyRate = (Number.isFinite(Number(unit.dailyRatePhp)) && Number(unit.dailyRatePhp) > 0) ? Number(unit.dailyRatePhp) : null;
        userChangedVariantInModal = false;
        pendingPhotoFile = null;
        existingImageUrl = unit.image_url || null;
        photoRemoved = false;
        revokePendingObjectUrl();
        photoTransform = clampTransform(unit.image_transform);
        setPhotoError("");
        if (vehiclePhotoInput) vehiclePhotoInput.value = "";
        if (addVehicleModalTitle) addVehicleModalTitle.textContent = "Edit Fleet Asset";
        if (addVehicleModalBadge) addVehicleModalBadge.textContent = unit.displayId;
        if (addVehicleModalSubtitle) addVehicleModalSubtitle.textContent = "Update vehicle specifications, installed systems, or photo framing.";
        if (saveNewVehicleBtn) saveNewVehicleBtn.textContent = "Update Asset";

        initFleetCatalogDropdowns(true);
        var cat = window.RoverVehicleCatalog;
        var rawStoredVariant = (typeof unit.variant === "string" && unit.variant.trim())
            ? unit.variant.trim()
            : (unit.variantLabel || "");
        var resolved = null;
        if (cat && typeof cat.resolveSelectionFromStored === "function" && newVehicleModel) {
            resolved = cat.resolveSelectionFromStored(unit.model, "", rawStoredVariant);
            if (resolved && resolved.baseModel) {
                newVehicleModel.value = resolved.baseModel;
                populateFleetVariantsForModel(resolved.baseModel, true);
                if (newVehicleVariant) {
                    var targetOptVal = resolved.variant ? resolved.variant.label : rawStoredVariant;
                    if (rawStoredVariant) {
                        var hasExactOpt = false;
                        for (var oi = 0; oi < newVehicleVariant.options.length; oi++) {
                            if (newVehicleVariant.options[oi].value === targetOptVal || newVehicleVariant.options[oi].value === rawStoredVariant) {
                                targetOptVal = newVehicleVariant.options[oi].value;
                                hasExactOpt = true;
                                break;
                            }
                        }
                        if (!hasExactOpt && !resolved.variant) {
                            var customOpt = document.createElement("option");
                            customOpt.value = rawStoredVariant;
                            customOpt.textContent = rawStoredVariant;
                            newVehicleVariant.appendChild(customOpt);
                            targetOptVal = rawStoredVariant;
                        }
                    }
                    if (targetOptVal) {
                        newVehicleVariant.value = targetOptVal;
                    }
                }
            }
        }
        var fallbackVarCap = (resolved && resolved.variant)
            ? (resolved.variant.defaultCapacity !== undefined ? resolved.variant.defaultCapacity : resolved.variant.capacity)
            : 15;
        var savedCap = (unit.seating_capacity !== null && unit.seating_capacity !== undefined)
            ? unit.seating_capacity
            : (unit.capacity || fallbackVarCap);
        if (newVehicleCapacity) newVehicleCapacity.value = String(savedCap);
        syncFleetVariantDetails(true);
        if (newVehiclePlate) newVehiclePlate.value = unit.plate && unit.plate !== "N/A" ? formatLtoPlateInput(unit.plate) : "";
        ensureHubOptionExists(unit.gpsHub || unit.hub || "Manila Port Area");
        if (newVehicleStatus) {
            newVehicleStatus.value = isMaintenanceStatus(unit.status) ? "Maintenance" : "Available";
        }
        setInstalledFeatureCheckboxes(Array.isArray(unit.installed_features) ? unit.installed_features : []);
        renderPhotoPreviewState(existingImageUrl);
        if (addVehicleModal) addVehicleModal.style.display = "flex";
    }

    function closeAddModal() {
        revokePendingObjectUrl();
        pendingPhotoFile = null;
        setPhotoError("");
        if (addVehicleModal) addVehicleModal.style.display = "none";
    }

    if (openAddVehicleModalBtn) {
        openAddVehicleModalBtn.addEventListener("click", function (e) {
            e.preventDefault();
            openAddModal();
        });
    }
    if (closeAddVehicleModalTopBtn) closeAddVehicleModalTopBtn.addEventListener("click", closeAddModal);
    if (closeAddVehicleModalBtn) closeAddVehicleModalBtn.addEventListener("click", closeAddModal);
    if (addVehicleModal) {
        addVehicleModal.addEventListener("click", function (e) {
            if (e.target === addVehicleModal) closeAddModal();
        });
    }
    if (newVehicleModel) {
        newVehicleModel.addEventListener("change", function () {
            userChangedVariantInModal = true;
            populateFleetVariantsForModel(this.value, false);
        });
    }
    if (newVehicleVariant) {
        newVehicleVariant.addEventListener("change", function () {
            userChangedVariantInModal = true;
            syncFleetVariantDetails(false);
        });
    }
    if (newVehicleCapacity) {
        newVehicleCapacity.addEventListener("input", function () {
            syncFleetVariantDetails(true);
        });
    }

    function formatLtoPlateInput(rawValue) {
        var cleaned = String(rawValue || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
        var letters = "";
        var digits = "";
        for (var i = 0; i < cleaned.length; i++) {
            var ch = cleaned.charAt(i);
            if (letters.length < 3) {
                if (ch >= "A" && ch <= "Z") {
                    letters += ch;
                }
            } else if (digits.length < 4) {
                if (ch >= "0" && ch <= "9") {
                    digits += ch;
                }
            } else {
                break;
            }
        }
        return digits.length > 0 ? (letters + "-" + digits) : letters;
    }

    if (newVehiclePlate) {
        newVehiclePlate.addEventListener("input", function () {
            var prevVal = this.value;
            var prevCaret = typeof this.selectionStart === "number" ? this.selectionStart : prevVal.length;
            var formatted = formatLtoPlateInput(prevVal);
            if (formatted === prevVal) return;

            var acceptedBeforeCaret = formatLtoPlateInput(prevVal.slice(0, prevCaret)).replace("-", "").length;
            this.value = formatted;

            if (typeof this.setSelectionRange === "function") {
                if (prevCaret >= prevVal.length) {
                    this.setSelectionRange(formatted.length, formatted.length);
                } else {
                    var targetPos = acceptedBeforeCaret;
                    if (formatted.indexOf("-") !== -1 && acceptedBeforeCaret > 3) {
                        targetPos += 1;
                    }
                    targetPos = Math.max(0, Math.min(formatted.length, targetPos));
                    this.setSelectionRange(targetPos, targetPos);
                }
            }
        });

        newVehiclePlate.addEventListener("paste", function (e) {
            var clipboard = e.clipboardData || window.clipboardData;
            if (!clipboard) return;
            var pasted = clipboard.getData("text");
            if (typeof pasted !== "string") return;
            e.preventDefault();
            var start = typeof this.selectionStart === "number" ? this.selectionStart : this.value.length;
            var end = typeof this.selectionEnd === "number" ? this.selectionEnd : this.value.length;
            var combined = this.value.slice(0, start) + pasted + this.value.slice(end);
            var formatted = formatLtoPlateInput(combined);
            this.value = formatted;
            if (typeof this.setSelectionRange === "function") {
                this.setSelectionRange(formatted.length, formatted.length);
            }
        });
    }

    // Photo Upload & Framing Interactions
    if (uploadVehiclePhotoBtn && vehiclePhotoInput) {
        uploadVehiclePhotoBtn.addEventListener("click", function () {
            vehiclePhotoInput.click();
        });
    }

    if (vehiclePhotoInput) {
        vehiclePhotoInput.addEventListener("change", function () {
            setPhotoError("");
            var file = (this.files && this.files[0]) ? this.files[0] : null;
            if (!file) return;
            var mime = String(file.type || "").toLowerCase();
            var nameLower = String(file.name || "").toLowerCase();
            var extOk = nameLower.endsWith(".jpg") || nameLower.endsWith(".jpeg") || nameLower.endsWith(".png") || nameLower.endsWith(".webp");
            if (ALLOWED_IMAGE_MIMES.indexOf(mime) === -1 && !(mime === "" && extOk)) {
                setPhotoError("Unsupported file format. Please select a JPG, PNG, or WEBP image.");
                this.value = "";
                return;
            }
            if (file.size <= 0 || file.size > MAX_IMAGE_BYTES) {
                setPhotoError("Image exceeds the 5 MB maximum file size.");
                this.value = "";
                return;
            }
            revokePendingObjectUrl();
            pendingPhotoFile = file;
            photoRemoved = false;
            photoTransform = { scale: 1, x: 50, y: 50 };
            pendingObjectUrl = URL.createObjectURL(file);
            renderPhotoPreviewState(pendingObjectUrl);
        });
    }

    if (removeVehiclePhotoBtn) {
        removeVehiclePhotoBtn.addEventListener("click", function () {
            revokePendingObjectUrl();
            pendingPhotoFile = null;
            existingImageUrl = null;
            photoRemoved = true;
            photoTransform = { scale: 1, x: 50, y: 50 };
            if (vehiclePhotoInput) vehiclePhotoInput.value = "";
            setPhotoError("");
            renderPhotoPreviewState(null);
        });
    }

    if (vehiclePhotoZoom) {
        vehiclePhotoZoom.addEventListener("input", function () {
            photoTransform.scale = Number(this.value);
            applyPhotoTransform();
        });
    }
    if (vehiclePhotoPosX) {
        vehiclePhotoPosX.addEventListener("input", function () {
            photoTransform.x = Number(this.value);
            applyPhotoTransform();
        });
    }
    if (vehiclePhotoPosY) {
        vehiclePhotoPosY.addEventListener("input", function () {
            photoTransform.y = Number(this.value);
            applyPhotoTransform();
        });
    }
    if (resetVehicleFramingBtn) {
        resetVehicleFramingBtn.addEventListener("click", function () {
            photoTransform = { scale: 1, x: 50, y: 50 };
            applyPhotoTransform();
        });
    }

    if (vehiclePhotoPreviewViewport) {
        var dragState = null;
        vehiclePhotoPreviewViewport.addEventListener("pointerdown", function (e) {
            if (vehiclePhotoPreviewViewport.classList.contains("is-empty")) return;
            var rect = vehiclePhotoPreviewViewport.getBoundingClientRect();
            if (!rect.width || !rect.height) return;
            dragState = {
                pointerId: e.pointerId,
                startX: e.clientX,
                startY: e.clientY,
                startPosX: photoTransform.x,
                startPosY: photoTransform.y,
                width: rect.width,
                height: rect.height
            };
            vehiclePhotoPreviewViewport.classList.add("is-dragging");
            if (typeof vehiclePhotoPreviewViewport.setPointerCapture === "function") {
                try { vehiclePhotoPreviewViewport.setPointerCapture(e.pointerId); } catch (err) {}
            }
            e.preventDefault();
        });

        vehiclePhotoPreviewViewport.addEventListener("pointermove", function (e) {
            if (!dragState || e.pointerId !== dragState.pointerId) return;
            var dx = e.clientX - dragState.startX;
            var dy = e.clientY - dragState.startY;
            photoTransform.x = Math.max(0, Math.min(100, Math.round(dragState.startPosX - (dx / dragState.width) * 100)));
            photoTransform.y = Math.max(0, Math.min(100, Math.round(dragState.startPosY - (dy / dragState.height) * 100)));
            applyPhotoTransform();
        });

        function endDrag(e) {
            if (!dragState) return;
            if (e && dragState.pointerId !== undefined && typeof vehiclePhotoPreviewViewport.releasePointerCapture === "function") {
                try { vehiclePhotoPreviewViewport.releasePointerCapture(dragState.pointerId); } catch (err) {}
            }
            dragState = null;
            vehiclePhotoPreviewViewport.classList.remove("is-dragging");
        }

        vehiclePhotoPreviewViewport.addEventListener("pointerup", endDrag);
        vehiclePhotoPreviewViewport.addEventListener("pointercancel", endDrag);
    }

    if (saveNewVehicleBtn) {
        saveNewVehicleBtn.addEventListener("click", async function (e) {
            e.preventDefault();
            setPhotoError("");
            var cat = window.RoverVehicleCatalog;
            var baseModelVal = newVehicleModel ? newVehicleModel.value : "Toyota HiAce";
            var variantVal = newVehicleVariant ? newVehicleVariant.value : "";
            var variant = cat ? cat.findVariant(baseModelVal, variantVal) : null;
            var canonicalModel = variant ? variant.canonicalModel : window.RoverDB.resolveCanonicalModel(baseModelVal);
            var isEditing = Boolean(editingVehicleId);
            var existingUnit = isEditing ? fleetCache.find(function (u) { return u.id === editingVehicleId; }) : null;
            var dailyRate = (isEditing && !userChangedVariantInModal && Number.isFinite(editingOriginalDailyRate) && editingOriginalDailyRate > 0)
                ? editingOriginalDailyRate
                : (variant ? variant.dailyRatePhp : 5500);
            var plateVal = newVehiclePlate ? newVehiclePlate.value.trim().toUpperCase() : "";
            var rawCap = newVehicleCapacity ? parseInt(newVehicleCapacity.value, 10) : NaN;
            if (!Number.isFinite(rawCap) || rawCap < 1 || rawCap > 30) {
                notify("Seating capacity must be a valid integer between 1 and 30 passengers.", "error");
                if (newVehicleCapacity) newVehicleCapacity.focus();
                return;
            }
            var rawHub = newVehicleHub ? newVehicleHub.value : "Manila Port Area";
            var hubZone = rawHub.toLowerCase().includes("clark") ? "Clark Logistics Hub" : "Manila Port Area";
            var statusRaw = newVehicleStatus ? newVehicleStatus.value : "Available";
            var isMaint = statusRaw === "Maintenance";
            var currentAvail = existingUnit ? String(existingUnit.availability_status || "").toLowerCase() : "";
            var nextAvailStatus = isMaint
                ? "unavailable"
                : ((isEditing && (currentAvail === "dispatched" || currentAvail === "in_transit")) ? currentAvail : "available");
            var selectedFeatures = getSelectedInstalledFeatures();
            var finalTransform = clampTransform(photoTransform);

            saveNewVehicleBtn.disabled = true;
            var origText = saveNewVehicleBtn.textContent;
            saveNewVehicleBtn.textContent = isEditing ? "Updating..." : "Saving...";

            try {
                var finalImageUrl = existingImageUrl;
                if (pendingPhotoFile) {
                    var uploaded = await window.RoverDB.uploadVehiclePhoto(pendingPhotoFile, plateVal || editingVehicleId || "unit");
                    finalImageUrl = uploaded.publicUrl;
                } else if (photoRemoved) {
                    finalImageUrl = null;
                }

                var payload = {
                    model: canonicalModel,
                    variant: variant ? variant.label : (variantVal || null),
                    daily_rate_php: dailyRate,
                    seating_capacity: rawCap,
                    plate_number: plateVal,
                    gps_hub: rawHub || hubZone,
                    condition_status: isMaint ? "maintenance" : "operational",
                    availability_status: nextAvailStatus,
                    ignition_status: isMaint ? "off" : "idle",
                    installed_features: selectedFeatures,
                    image_url: finalImageUrl,
                    image_transform: finalTransform
                };

                var saved;
                if (isEditing) {
                    saved = await window.RoverDB.updateVehicle(editingVehicleId, payload);
                } else {
                    payload.odometer_km = 12000;
                    saved = await window.RoverDB.createVehicle(payload);
                }

                await loadFleetData();
                closeAddModal();
                if (addVehicleForm) addVehicleForm.reset();
                initFleetCatalogDropdowns();
                notify(
                    isEditing
                        ? ("Asset " + saved.displayId + " (" + saved.plate + ") updated successfully.")
                        : ("Asset " + saved.displayId + " (" + saved.plate + ") registered to Fleet Registry."),
                    "success"
                );
            } catch (err) {
                notify(window.RoverDB.sanitizeError(err, isEditing ? "Unable to update fleet vehicle." : "Unable to register fleet vehicle."), "error");
            } finally {
                saveNewVehicleBtn.disabled = false;
                saveNewVehicleBtn.textContent = origText;
            }
        });
    }

    // Vehicle Schedule Modal (#vehicleScheduleModal)
    var vehicleScheduleModal = document.getElementById("vehicleScheduleModal");
    var closeVehicleScheduleModalBtn = document.getElementById("closeVehicleScheduleModalBtn");
    var closeVehicleScheduleModalFooterBtn = document.getElementById("closeVehicleScheduleModalFooterBtn");

    function openVehicleScheduleModal(unitId) {
        if (!vehicleScheduleModal) return;
        var unit = fleetCache.find(function (u) { return u.id === unitId; });
        if (!unit) return;

        var titleEl = document.getElementById("scheduleModalUnitTitle");
        var modelEl = document.getElementById("scheduleModalModel");
        var plateEl = document.getElementById("scheduleModalPlate");
        var capEl = document.getElementById("scheduleModalCap");
        var hubEl = document.getElementById("scheduleModalHub");
        var statusPillEl = document.getElementById("scheduleModalStatusPill");
        var tripFeed = document.getElementById("scheduleModalTripFeed");

        if (titleEl) titleEl.textContent = unit.displayId;
        if (modelEl) modelEl.textContent = unit.model;
        if (plateEl) plateEl.textContent = unit.plate;
        if (capEl) capEl.textContent = unit.capacity + " Pax";
        if (hubEl) hubEl.textContent = unit.gpsHub;

        var summaryBox = document.getElementById("scheduleModalUnitSummary");
        if (summaryBox) {
            var oldThumb = document.getElementById("scheduleModalThumbBox");
            if (oldThumb && oldThumb.parentNode) oldThumb.parentNode.removeChild(oldThumb);
            if (unit.image_url) {
                var thumb = buildVehicleThumbBox(unit);
                thumb.id = "scheduleModalThumbBox";
                thumb.style.cssText = "width: 80px; height: 45px; flex-shrink: 0; margin-right: 12px;";
                var firstChild = summaryBox.firstElementChild;
                if (firstChild) {
                    summaryBox.insertBefore(thumb, firstChild);
                    firstChild.style.flex = "1 1 auto";
                    firstChild.style.minWidth = "0";
                }
            }
        }

        if (statusPillEl) {
            if (isAvailableStatus(unit.status)) statusPillEl.className = "pill-status pill-available";
            else if (isMaintenanceStatus(unit.status)) statusPillEl.className = "pill-status pill-maintenance";
            else statusPillEl.className = "pill-status pill-in-use";
            statusPillEl.textContent = "\u25CF " + unit.status;
        }

        var matchingTrips = reservationsCache.filter(function (r) {
            if (r.statusCode === "cancelled") return false;
            var hasSlot = Array.isArray(r.allocations) && r.allocations.some(function (a) {
                return a.vehicleId === unitId && a.unitStatusCode !== "cancelled";
            });
            return hasSlot || r.vehicle_id === unitId;
        });

        if (tripFeed) {
            clearElement(tripFeed);
            if (matchingTrips.length === 0) {
                var emptyBox = document.createElement("div");
                emptyBox.style.cssText = "background: #FFFFFF; border: 1px solid #E2E8F0; border-radius: 8px; padding: 32px 20px; text-align: center; color: #64748B;";
                var iconDiv = document.createElement("div");
                iconDiv.style.cssText = "margin-bottom: 8px; display: flex; justify-content: center; color: #64748B;";
                var svgNs = "http://www.w3.org/2000/svg";
                var vanSvg = document.createElementNS(svgNs, "svg");
                vanSvg.setAttribute("width", "26");
                vanSvg.setAttribute("height", "26");
                vanSvg.setAttribute("viewBox", "0 0 24 24");
                vanSvg.setAttribute("fill", "none");
                vanSvg.setAttribute("stroke", "currentColor");
                vanSvg.setAttribute("stroke-width", "1.75");
                var r1 = document.createElementNS(svgNs, "rect");
                r1.setAttribute("x", "1");
                r1.setAttribute("y", "3");
                r1.setAttribute("width", "15");
                r1.setAttribute("height", "13");
                var p1 = document.createElementNS(svgNs, "polygon");
                p1.setAttribute("points", "16 8 20 8 23 11 23 16 16 16 16 8");
                var c1 = document.createElementNS(svgNs, "circle");
                c1.setAttribute("cx", "5.5");
                c1.setAttribute("cy", "18.5");
                c1.setAttribute("r", "2.5");
                var c2 = document.createElementNS(svgNs, "circle");
                c2.setAttribute("cx", "18.5");
                c2.setAttribute("cy", "18.5");
                c2.setAttribute("r", "2.5");
                vanSvg.appendChild(r1);
                vanSvg.appendChild(p1);
                vanSvg.appendChild(c1);
                vanSvg.appendChild(c2);
                iconDiv.appendChild(vanSvg);
                var hDiv = document.createElement("div");
                hDiv.style.cssText = "font-size: 14px; font-weight: 700; color: #1E293B;";
                hDiv.textContent = "No active trips scheduled.";
                var subDiv = document.createElement("div");
                subDiv.style.cssText = "font-size: 12px; margin-top: 4px; color: #64748B;";
                subDiv.textContent = "Vehicle is idle and available at hub for immediate deployment.";
                emptyBox.appendChild(iconDiv);
                emptyBox.appendChild(hDiv);
                emptyBox.appendChild(subDiv);
                tripFeed.appendChild(emptyBox);
            } else {
                matchingTrips.forEach(function (trip) {
                    var card = document.createElement("div");
                    card.style.cssText = "background: #FFFFFF; border: 1px solid #E2E8F0; border-radius: 8px; padding: 14px 18px; display: flex; justify-content: space-between; align-items: center;";

                    var leftDiv = document.createElement("div");
                    var topRow = document.createElement("div");
                    topRow.style.cssText = "display: flex; align-items: center; gap: 8px;";

                    var idSpan = document.createElement("span");
                    idSpan.style.cssText = "font-weight: 700; color: #D32F2F; font-size: 13px;";
                    idSpan.className = "tabular-nums";
                    idSpan.textContent = trip.displayId;

                    var clientSpan = document.createElement("span");
                    clientSpan.style.cssText = "font-size: 11px; font-weight: 600; color: #1E293B;";
                    clientSpan.textContent = trip.client;

                    var statSpan = document.createElement("span");
                    statSpan.style.cssText = "background: #E8F5E9; color: #15803D; font-size: 10px; font-weight: 700; padding: 2px 6px; border-radius: 4px;";
                    statSpan.textContent = window.RoverFormat ? window.RoverFormat.formatLabel(trip.statusCode || trip.status) : trip.status;

                    topRow.appendChild(idSpan);
                    topRow.appendChild(clientSpan);
                    topRow.appendChild(statSpan);

                    var routeDiv = document.createElement("div");
                    routeDiv.style.cssText = "font-size: 13px; font-weight: 600; color: #1E293B; margin-top: 4px;";
                    routeDiv.textContent = trip.route;

                    var metaDiv = document.createElement("div");
                    metaDiv.style.cssText = "font-size: 11px; color: #64748B; margin-top: 2px;";
                    metaDiv.textContent = "Window: " + trip.schedule + " \u2022 Driver: " + (trip.driverName || "Unassigned");

                    leftDiv.appendChild(topRow);
                    leftDiv.appendChild(routeDiv);
                    leftDiv.appendChild(metaDiv);

                    var rightDiv = document.createElement("div");
                    var badgeSpan = document.createElement("span");
                    badgeSpan.style.cssText = "font-size: 11px; color: #15803D; font-weight: 600; background: #DCFCE7; padding: 4px 8px; border-radius: 4px;";
                    badgeSpan.textContent = "Corridor Logged";
                    rightDiv.appendChild(badgeSpan);

                    card.appendChild(leftDiv);
                    card.appendChild(rightDiv);
                    tripFeed.appendChild(card);
                });
            }
        }

        vehicleScheduleModal.style.display = "flex";
    }

    function closeScheduleModal() {
        if (vehicleScheduleModal) vehicleScheduleModal.style.display = "none";
    }

    if (closeVehicleScheduleModalBtn) closeVehicleScheduleModalBtn.addEventListener("click", closeScheduleModal);
    if (closeVehicleScheduleModalFooterBtn) closeVehicleScheduleModalFooterBtn.addEventListener("click", closeScheduleModal);
    if (vehicleScheduleModal) {
        vehicleScheduleModal.addEventListener("click", function (e) {
            if (e.target === vehicleScheduleModal) closeScheduleModal();
        });
    }

    await loadFleetData();
});
