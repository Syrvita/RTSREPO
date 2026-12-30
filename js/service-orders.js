/**
 * js/service-orders.js
 * Unified Multi-Unit Fleet Assignment (Vehicle Overlap Detection + Driver Shift & Rest-Period Audit)
 * Manager Dispatch Staging Portal
 */

(function () {
    'use strict';

    let currentSession = null;
    let allReservations = [];
    let allVehicles = [];
    let allDrivers = [];
    let allClients = [];

    let activeFilter = 'all';
    let activeSearch = '';
    let activeHub = 'all';
    let currentPage = 1;

    let currentAssignFleetReservationId = null;
    let assignFleetValidationToken = 0;
    let assignFleetHadExisting = false;
    let currentCorrectionReservationId = null;
    let manualRowsState = [];
    const assignFleetMapState = { map: null, markers: [], polylines: [] };

    function clearDispatchMapOverlays(stateObj) {
        stateObj.markers.forEach((m) => { if (m && typeof m.setMap === 'function') m.setMap(null); });
        stateObj.markers = [];
        stateObj.polylines.forEach((p) => { if (p && typeof p.setMap === 'function') p.setMap(null); });
        stateObj.polylines = [];
    }

    function formatTs(iso) {
        if (window.RoverFormat && typeof window.RoverFormat.formatScheduleTimestamp === 'function') {
            return window.RoverFormat.formatScheduleTimestamp(iso);
        }
        return iso ? String(iso) : 'Not Set';
    }

    async function renderAssignFleetRouteMap(r) {
        const mapEl = document.getElementById('assignFleetRouteMap');
        const metaEl = document.getElementById('assignFleetRouteMeta');
        if (!mapEl) return;

        const hasCoords = Boolean(
            r &&
            window.RoverMaps &&
            window.RoverMaps.hasValidCoords(r.pickup_lat, r.pickup_lng) &&
            window.RoverMaps.hasValidCoords(r.destination_lat, r.destination_lng)
        );
        const parts = [];
        if (r && r.estimated_distance_km !== null && r.estimated_distance_km !== undefined) {
            parts.push(Number(r.estimated_distance_km).toFixed(1) + ' km');
        }
        if (r && r.estimated_duration_text) {
            parts.push(r.estimated_duration_text);
        }
        if (metaEl) {
            metaEl.textContent = parts.length > 0
                ? parts.join(' \u2022 ')
                : (hasCoords ? 'Saved route coordinates available' : 'Not recorded');
        }

        if (!hasCoords) {
            assignFleetMapState.map = null;
            clearDispatchMapOverlays(assignFleetMapState);
            if (window.RoverMaps) {
                window.RoverMaps.renderFallbackNotice(mapEl, 'Route coordinates not recorded for this booking');
            } else {
                mapEl.textContent = 'Route coordinates not recorded for this booking';
            }
            return;
        }

        if (!window.RoverMaps.isConfigured()) {
            assignFleetMapState.map = null;
            clearDispatchMapOverlays(assignFleetMapState);
            window.RoverMaps.renderFallbackNotice(mapEl, 'Configure a valid Google Maps API key in js/maps-config.js to preview the route.');
            return;
        }

        try {
            const originPos = { lat: Number(r.pickup_lat), lng: Number(r.pickup_lng) };
            const destPos = { lat: Number(r.destination_lat), lng: Number(r.destination_lng) };
            if (!assignFleetMapState.map) {
                assignFleetMapState.map = await window.RoverMaps.createMap(mapEl, {
                    center: originPos,
                    zoom: 12,
                    gestureHandling: 'greedy',
                    draggable: true,
                    scrollwheel: true,
                    disableDoubleClickZoom: false,
                    disableDefaultUI: false,
                    zoomControl: true,
                    fullscreenControl: true,
                    mapTypeControl: true,
                    streetViewControl: false
                });
            } else if (window.google && window.google.maps && window.google.maps.event) {
                window.google.maps.event.trigger(assignFleetMapState.map, 'resize');
            }

            clearDispatchMapOverlays(assignFleetMapState);
            const [pMarker, dMarker] = await Promise.all([
                window.RoverMaps.createMarker(assignFleetMapState.map, { position: originPos, title: 'Pickup: ' + r.origin, label: 'A', color: '#15803D' }),
                window.RoverMaps.createMarker(assignFleetMapState.map, { position: destPos, title: 'Destination: ' + r.destination, label: 'B', color: '#B91C1C' })
            ]);
            assignFleetMapState.markers.push(pMarker, dMarker);

            const stopCoords = [];
            const rawStops = Array.isArray(r.route_stops) ? r.route_stops : [];
            for (let idx = 0; idx < rawStops.length; idx++) {
                const st = rawStops[idx];
                if (st && window.RoverMaps.hasValidCoords(st.lat, st.lng)) {
                    const sPos = { lat: Number(st.lat), lng: Number(st.lng) };
                    stopCoords.push(sPos);
                    const sMk = await window.RoverMaps.createMarker(assignFleetMapState.map, {
                        position: sPos,
                        title: 'Stop ' + (idx + 1) + (st.address ? (': ' + st.address) : ''),
                        label: String(idx + 1),
                        color: '#0284C7'
                    });
                    assignFleetMapState.markers.push(sMk);
                }
            }

            const routeRes = await window.RoverMaps.computeAndDrawRoute(
                assignFleetMapState.map,
                assignFleetMapState.polylines,
                originPos,
                destPos,
                stopCoords
            );
            assignFleetMapState.polylines = routeRes.polylines || [];
            if (metaEl && routeRes.distanceKm !== null) {
                metaEl.textContent = routeRes.distanceKm.toFixed(1) + ' km \u2022 ' + (routeRes.durationText || '--');
            }
        } catch (_err) {
            assignFleetMapState.map = null;
            window.RoverMaps.renderFallbackNotice(mapEl, 'Unable to render Google Maps route preview right now.');
        }
    }

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined && text !== null) node.textContent = String(text);
        return node;
    }

    function showToast(message, isError) {
        if (window.ROVER_UI && typeof window.ROVER_UI.showToast === 'function') {
            window.ROVER_UI.showToast(message, isError ? 'error' : 'success');
        }
    }

    function formatBadgeClass(statusCode) {
        const code = String(statusCode || '').toLowerCase();
        if (code === 'confirmed' || code === 'completed') return 'badge badge-success';
        if (code === 'in_transit' || code === 'en_route') return 'badge badge-info';
        if (code === 'driver_assigned' || code === 'pending_dispatch' || code === 'submitted') return 'badge badge-warning';
        if (code === 'needs_correction' || code === 'cancelled') return 'badge badge-danger';
        return 'badge badge-neutral';
    }

    function formatWindowDisplay(startIso, endIso) {
        if (window.RoverFormat && typeof window.RoverFormat.formatScheduleRange === 'function') {
            return window.RoverFormat.formatScheduleRange(startIso, endIso);
        }
        if (!startIso) return '--';
        if (!endIso) return formatTs(startIso);
        return formatTs(startIso) + ' \u2013 ' + formatTs(endIso);
    }

    function getGatePassRef(r) {
        return r && r.confirmed_at ? ('GP-' + r.bareDisplayId) : null;
    }

    function updateLiveClock() {
        const node = document.getElementById('liveDatetime');
        if (!node) return;
        const now = new Date();
        node.textContent = now.toLocaleString('en-US', {
            month: 'short',
            day: 'numeric',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            hour12: true
        }) + ' PHT';
    }

    async function loadDataset() {
        const [reservations, vehicles, drivers, profiles] = await Promise.all([
            window.RoverDB.getReservations(),
            window.RoverDB.getVehicles(),
            window.RoverDB.getDrivers(),
            window.RoverDB.getProfiles()
        ]);
        allReservations = Array.isArray(reservations) ? reservations : [];
        allVehicles = Array.isArray(vehicles) ? vehicles : [];
        allDrivers = Array.isArray(drivers) ? drivers : [];

        const clientProfiles = (Array.isArray(profiles) ? profiles : []).filter((p) => p.role === 'client');
        allClients = clientProfiles.length > 0 ? clientProfiles : [{
            id: currentSession.user.id,
            company_name: currentSession.profile.company_name || currentSession.profile.full_name || 'ROVER Corporate Client',
            full_name: currentSession.profile.full_name || currentSession.profile.email || 'Operations User',
            email: currentSession.profile.email || ''
        }];

        renderKpis();
        renderTable();
    }

    function renderKpis() {
        const active = allReservations.filter((r) => !r.archived && r.statusCode !== 'cancelled');
        const pendingAlloc = active.filter((r) => ['submitted', 'pending_dispatch', 'needs_correction'].includes(r.statusCode));
        const staged = active.filter((r) => r.statusCode === 'driver_assigned' && !r.confirmed_at);
        const cleared = active.filter((r) => Boolean(r.confirmed_at) || ['in_transit', 'completed'].includes(r.statusCode));

        const setTxt = (id, val) => {
            const node = document.getElementById(id);
            if (node) node.textContent = String(val);
        };
        setTxt('kpiTotalRequests', active.length);
        setTxt('kpiPendingAllocation', pendingAlloc.length);
        setTxt('kpiDriverAssigned', staged.length);
        setTxt('kpiConfirmed', cleared.length);
    }

    function getFilteredReservations() {
        const query = activeSearch.trim().toLowerCase();
        return allReservations.filter((r) => {
            if (r.archived) return false;
            if (activeFilter !== 'all' && r.statusCode !== activeFilter) return false;
            if (activeHub !== 'all') {
                const slotHubs = (r.allocations || []).map((s) => String((s.vehicle && s.vehicle.gpsHub) || '').toLowerCase());
                const routeText = String(r.route || '').toLowerCase();
                if (!slotHubs.includes(activeHub.toLowerCase()) && !routeText.includes(activeHub.toLowerCase().replace(' hub', '').replace(' port area', ''))) {
                    return false;
                }
            }
            if (query) {
                const haystack = [
                    r.displayId,
                    r.id,
                    r.client,
                    r.route,
                    r.unitSummary,
                    r.vehiclePlate,
                    r.driverName,
                    getGatePassRef(r) || '',
                    window.RoverFormat.formatLabel(r.statusCode)
                ].join(' ').toLowerCase();
                if (!haystack.includes(query)) return false;
            }
            return true;
        });
    }

    function renderTable() {
        const tbody = document.getElementById('dispatchTableBody');
        const paginationBar = document.getElementById('dispatchPaginationBar');
        if (!tbody) return;
        tbody.textContent = '';

        const filtered = getFilteredReservations();
        const pageState = window.RoverPagination.paginate(filtered, currentPage, window.RoverPagination.PAGE_SIZE);
        currentPage = pageState.currentPage;

        if (!pageState.pageItems.length) {
            const tr = el('tr');
            const td = el('td', '', 'No service orders match the selected filter criteria.');
            td.colSpan = 6;
            td.style.cssText = 'text-align:center;padding:2rem;color:#475569;';
            tr.appendChild(td);
            tbody.appendChild(tr);
            window.RoverPagination.renderBar(paginationBar, pageState, null);
            return;
        }

        pageState.pageItems.forEach((r) => {
            const tr = el('tr');
            const gpRef = getGatePassRef(r);

            // 1. Reference
            const tdRef = el('td');
            const refStrong = el('div', '', r.displayId);
            refStrong.style.cssText = 'font-weight:700;color:#1E293B;';
            const subGate = el('div', 'cell-sub-text', gpRef ? 'Gate Pass: ' + gpRef : 'Queue Order');
            tdRef.appendChild(refStrong);
            tdRef.appendChild(subGate);

            // 2. Client & Corridor
            const tdClient = el('td');
            const clientEl = el('div', '', r.client);
            clientEl.style.cssText = 'font-weight:600;color:#1E293B;';
            const routeEl = el('div', 'cell-sub-text', r.route);
            const winEl = el('div', 'cell-sub-text', formatWindowDisplay(r.startTime, r.endTime));
            tdClient.appendChild(clientEl);
            tdClient.appendChild(routeEl);
            tdClient.appendChild(winEl);

            // 3. Unit Requests
            const tdUnits = el('td');
            const summaryEl = el('div', '', r.unitSummary);
            summaryEl.style.cssText = 'font-weight:600;color:#1E293B;';
            const progressEl = el('div', 'cell-sub-text', (r.assignmentProgressText || '0 / 1 Units Assigned').trim());
            const paxEl = el('div', 'cell-sub-text', String(r.totalFleetCapacity || r.estimatedPax || 14) + ' Fleet Seats');
            tdUnits.appendChild(summaryEl);
            tdUnits.appendChild(progressEl);
            tdUnits.appendChild(paxEl);

            // 4. Allocated Units & Drivers
            const tdAlloc = el('td');
            const activeSlots = (r.allocations || []).filter((s) => s.unitStatusCode !== 'cancelled');
            if (!activeSlots.length || activeSlots.every((s) => !s.vehicleId && !s.driverId)) {
                tdAlloc.appendChild(el('span', 'badge badge-neutral', 'Awaiting Resource Staging'));
            } else {
                const list = el('div', '');
                list.style.cssText = 'display:flex;flex-direction:column;gap:4px;';
                activeSlots.slice(0, 3).forEach((slot) => {
                    const vText = slot.vehiclePlate !== 'Unassigned' ? slot.vehiclePlate : 'Unassigned Unit';
                    const dText = slot.driverName || 'Unassigned Driver';
                    const line = el('div', 'cell-subtext', ('Unit ' + slot.slotNumber + ': ' + vText + ' — ' + dText).trim());
                    line.style.color = '#1E293B';
                    list.appendChild(line);
                });
                if (activeSlots.length > 3) {
                    const more = el('div', 'cell-sub-text', '+' + (activeSlots.length - 3) + ' additional unit(s)');
                    list.appendChild(more);
                }
                tdAlloc.appendChild(list);
            }

            // 5. Status Badge
            const tdStatus = el('td');
            const badgeText = gpRef && r.statusCode === 'driver_assigned'
                ? 'Gate Pass Cleared'
                : window.RoverFormat.formatLabel(r.statusCode);
            const badgeCls = gpRef && r.statusCode === 'driver_assigned'
                ? 'badge badge-success'
                : formatBadgeClass(r.statusCode);
            tdStatus.appendChild(el('span', badgeCls, badgeText));

            // 6. Actions
            const tdActions = el('td');
            tdActions.style.textAlign = 'right';
            const btnGroup = el('div', 'dispatch-row-actions');
            btnGroup.style.cssText = 'display:flex;flex-wrap:nowrap;gap:8px;align-items:center;justify-content:flex-end;';

            const editable = !['completed', 'cancelled', 'in_transit', 'en_route', 'needs_correction'].includes(r.statusCode) && !r.confirmed_at;
            if (editable) {
                const btnFleet = el('button', 'btn btn-table-action btn-sm', 'Assign Fleet');
                btnFleet.type = 'button';
                btnFleet.addEventListener('click', () => openAssignFleetModal(r.id));
                btnGroup.appendChild(btnFleet);

                const btnCorr = el('button', 'btn btn-danger-outline btn-sm', 'Flag Correction');
                btnCorr.type = 'button';
                btnCorr.addEventListener('click', () => openCorrectionModal(r.id));
                btnGroup.appendChild(btnCorr);
            }

            const btnManifest = el('button', 'btn btn-secondary btn-sm', 'Manifest');
            btnManifest.type = 'button';
            btnManifest.addEventListener('click', () => openTripDetailsModal(r.id));
            btnGroup.appendChild(btnManifest);

            tdActions.appendChild(btnGroup);

            tr.appendChild(tdRef);
            tr.appendChild(tdClient);
            tr.appendChild(tdUnits);
            tr.appendChild(tdAlloc);
            tr.appendChild(tdStatus);
            tr.appendChild(tdActions);
            tbody.appendChild(tr);
        });

        window.RoverPagination.renderBar(paginationBar, pageState, (nextPage) => {
            currentPage = nextPage;
            renderTable();
        });
    }

    // =========================================================================
    // UNIFIED FLEET ASSIGNMENT MODAL (VEHICLES + DRIVERS PER UNIT SLOT)
    // =========================================================================
    function getAssignFleetReservation() {
        return allReservations.find((x) => x.id === currentAssignFleetReservationId) || null;
    }

    function getAssignFleetSelects() {
        const container = document.getElementById('assignFleetSlotsContainer');
        if (!container) return { container: null, vehicles: [], drivers: [] };
        return {
            container,
            vehicles: Array.from(container.querySelectorAll('select[data-role="vehicle"]')),
            drivers: Array.from(container.querySelectorAll('select[data-role="driver"]'))
        };
    }

    function buildSiblingMap(selects, currentSel) {
        const map = new Map();
        selects.forEach((other) => {
            if (other !== currentSel && other.value) {
                map.set(other.value, other.getAttribute('data-slot-number'));
            }
        });
        return map;
    }

    function refreshAssignFleetDropdowns() {
        const r = getAssignFleetReservation();
        const { container, vehicles, drivers } = getAssignFleetSelects();
        if (!r || !container) return;
        const activeSlots = (r.allocations || []).filter((s) => s.unitStatusCode !== 'cancelled');

        vehicles.forEach((sel) => {
            const slotId = sel.getAttribute('data-slot-id');
            const slotObj = activeSlots.find((s) => s.id === slotId);
            const selectedVal = sel.value;
            const otherMap = buildSiblingMap(vehicles, sel);
            const entries = allVehicles.map((v) => {
                const evalRes = window.RoverAvailability.evaluateVehicleAvailability({
                    vehicle: v,
                    reservations: allReservations,
                    startIso: r.startTime,
                    endIso: r.endTime,
                    excludeAllocationId: slotId,
                    currentSlotVehicleId: slotObj ? slotObj.vehicleId : null,
                    selectedOtherSlotsMap: otherMap
                });
                const matchesReq = Boolean(
                    slotObj &&
                    evalRes.available &&
                    (
                        (v.variantFullLabel && slotObj.requestedVariantFullLabel && v.variantFullLabel === slotObj.requestedVariantFullLabel) ||
                        (v.baseModel && slotObj.requestedBaseModel && v.baseModel === slotObj.requestedBaseModel) ||
                        (v.model && slotObj.requestedModel && v.model === slotObj.requestedModel)
                    )
                );
                return {
                    value: v.id,
                    label: v.plate + ' \u2014 ' + (v.variantFullLabel || v.model) + ' \u2022 ' + v.gpsHub,
                    available: evalRes.available,
                    isCurrent: evalRes.isCurrent,
                    isRecommended: matchesReq,
                    reason: evalRes.reason
                };
            });
            window.RoverAvailability.populateGroupedSelect(sel, entries, '-- Select Available Vehicle --', selectedVal);
        });

        drivers.forEach((sel) => {
            const slotId = sel.getAttribute('data-slot-id');
            const slotObj = activeSlots.find((s) => s.id === slotId);
            const selectedVal = sel.value;
            const otherMap = buildSiblingMap(drivers, sel);
            const entries = allDrivers.map((d) => {
                const evalRes = window.RoverAvailability.evaluateDriverAvailability({
                    driver: d,
                    reservations: allReservations,
                    startIso: r.startTime,
                    endIso: r.endTime,
                    excludeAllocationId: slotId,
                    currentSlotDriverId: slotObj ? slotObj.driverId : null,
                    selectedOtherSlotsMap: otherMap
                });
                return {
                    value: d.id,
                    label: d.name + ' \u2014 License ' + d.license + ' (' + window.RoverFormat.formatLabel(d.duty_status) + ')',
                    available: evalRes.available,
                    isCurrent: evalRes.isCurrent,
                    reason: evalRes.reason
                };
            });
            window.RoverAvailability.populateGroupedSelect(sel, entries, '-- Select Licensed Driver --', selectedVal);
        });
    }

    function setSlotBadge(container, slotId, cls, text) {
        const badge = container.querySelector('[data-fleet-status="' + slotId + '"]');
        if (!badge) return;
        badge.className = cls;
        badge.textContent = text;
    }

    async function validateAssignFleetSlots() {
        const r = getAssignFleetReservation();
        const { container, vehicles, drivers } = getAssignFleetSelects();
        const banner = document.getElementById('assignFleetAlertBanner');
        const saveBtn = document.getElementById('saveAssignFleetBtn');
        if (!r || !container || !banner || !saveBtn) return;

        const token = ++assignFleetValidationToken;
        saveBtn.disabled = true;

        const errors = [];
        const slotErrors = new Map();
        const addSlotError = (slotId, label) => {
            if (!slotErrors.has(slotId)) slotErrors.set(slotId, label);
        };

        const seenVeh = new Map();
        vehicles.forEach((sel) => {
            if (!sel.value) return;
            const slotId = sel.getAttribute('data-slot-id');
            const slotNo = sel.getAttribute('data-slot-number');
            if (seenVeh.has(sel.value)) {
                const vObj = allVehicles.find((v) => v.id === sel.value);
                errors.push('Vehicle ' + (vObj ? vObj.plate : 'selection') + ' is duplicated across Unit ' + seenVeh.get(sel.value) + ' and Unit ' + slotNo + '.');
                addSlotError(slotId, 'Duplicate Vehicle');
            } else {
                seenVeh.set(sel.value, slotNo);
            }
        });

        const seenDrv = new Map();
        drivers.forEach((sel) => {
            if (!sel.value) return;
            const slotId = sel.getAttribute('data-slot-id');
            const slotNo = sel.getAttribute('data-slot-number');
            if (seenDrv.has(sel.value)) {
                const dObj = allDrivers.find((d) => d.id === sel.value);
                errors.push('Driver ' + (dObj ? dObj.name : 'selection') + ' cannot drive both Unit ' + seenDrv.get(sel.value) + ' and Unit ' + slotNo + '.');
                addSlotError(slotId, 'Duplicate Driver');
            } else {
                seenDrv.set(sel.value, slotNo);
            }
        });

        vehicles.forEach((sel) => {
            const slotId = sel.getAttribute('data-slot-id');
            if (!slotErrors.has(slotId)) setSlotBadge(container, slotId, 'badge badge-neutral', 'Validating...');
        });

        await Promise.all(vehicles.map(async (vSel) => {
            const slotId = vSel.getAttribute('data-slot-id');
            const slotNo = vSel.getAttribute('data-slot-number');
            const dSel = drivers.find((d) => d.getAttribute('data-slot-id') === slotId);
            if (slotErrors.has(slotId)) return;

            if (vSel.value) {
                try {
                    const vc = await window.RoverDB.checkVehicleConflict({
                        vehicleId: vSel.value,
                        start: r.startTime,
                        end: r.endTime,
                        excludeAllocationId: slotId
                    });
                    if (vc.hasConflict && vc.primary) {
                        const cLabel = window.RoverFormat.formatLabel(vc.primary.conflict_type || 'direct_overlap');
                        const vObj = allVehicles.find((v) => v.id === vSel.value);
                        const conflictResId = vc.primary.conflicting_reservation_id || vc.primary.conflict_reservation_id;
                        errors.push('Unit ' + slotNo + ' vehicle (' + (vObj ? vObj.plate : 'selection') + '): ' + cLabel + (conflictResId ? ' with #' + String(conflictResId).replace(/^#/, '') : ''));
                        addSlotError(slotId, 'Vehicle ' + cLabel);
                    }
                } catch (err) {
                    errors.push('Unit ' + slotNo + ': ' + window.RoverDB.sanitizeError(err, 'Vehicle conflict check failed.'));
                    addSlotError(slotId, 'Check Failed');
                }
            }

            if (dSel && dSel.value) {
                try {
                    const dc = await window.RoverDB.checkDriverConflict({
                        driverId: dSel.value,
                        start: r.startTime,
                        end: r.endTime,
                        excludeAllocationId: slotId
                    });
                    if (dc.hasConflict && dc.primary) {
                        const cLabel = window.RoverFormat.formatLabel(dc.primary.conflict_type || 'rest_period_violation');
                        const dObj = allDrivers.find((d) => d.id === dSel.value);
                        let detail = 'Unit ' + slotNo + ' driver (' + (dObj ? dObj.name : 'selection') + '): ' + cLabel;
                        if (dc.primary.earliest_eligible_start) {
                            const eligibleDt = new Date(dc.primary.earliest_eligible_start);
                            if (!Number.isNaN(eligibleDt.getTime())) {
                                detail += ' \u2014 Eligible start: ' + eligibleDt.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true });
                            }
                        }
                        errors.push(detail);
                        addSlotError(slotId, 'Driver ' + cLabel);
                    }
                } catch (err) {
                    errors.push('Unit ' + slotNo + ': ' + window.RoverDB.sanitizeError(err, 'Driver rest-period check failed.'));
                    addSlotError(slotId, 'Check Failed');
                }
            }
        }));

        if (token !== assignFleetValidationToken) return;

        let anySelection = false;
        vehicles.forEach((vSel) => {
            const slotId = vSel.getAttribute('data-slot-id');
            const dSel = drivers.find((d) => d.getAttribute('data-slot-id') === slotId);
            const hasV = Boolean(vSel.value);
            const hasD = Boolean(dSel && dSel.value);
            if (hasV || hasD) anySelection = true;
            if (slotErrors.has(slotId)) {
                setSlotBadge(container, slotId, 'badge badge-danger', slotErrors.get(slotId));
            } else if (hasV && hasD) {
                setSlotBadge(container, slotId, 'badge badge-success', 'Fully Assigned');
            } else if (hasV || hasD) {
                setSlotBadge(container, slotId, 'badge badge-warning', hasV ? 'Driver Pending' : 'Vehicle Pending');
            } else {
                setSlotBadge(container, slotId, 'badge badge-neutral', 'Unassigned');
            }
        });

        if (errors.length) {
            banner.style.display = 'block';
            banner.textContent = errors.join(' | ');
            saveBtn.disabled = true;
        } else {
            banner.style.display = 'none';
            banner.textContent = '';
            saveBtn.disabled = !anySelection && !assignFleetHadExisting;
        }
    }

    function onAssignFleetChange() {
        refreshAssignFleetDropdowns();
        validateAssignFleetSlots();
    }

    function buildFleetField(labelText, role, slot, currentValue) {
        const field = el('div', 'assign-fleet-field');
        const selectId = 'assignFleet-' + role + '-' + slot.id;
        const label = el('label', 'modal-label', labelText);
        label.setAttribute('for', selectId);

        const select = el('select');
        select.id = selectId;
        select.setAttribute('data-role', role);
        select.setAttribute('data-slot-id', slot.id);
        select.setAttribute('data-slot-number', String(slot.slotNumber));

        const preOpt = el('option', '', currentValue || '');
        preOpt.value = currentValue || '';
        preOpt.selected = true;
        select.appendChild(preOpt);
        select.addEventListener('change', onAssignFleetChange);

        field.appendChild(label);
        field.appendChild(select);
        return field;
    }

    function openAssignFleetModal(reservationId) {
        const r = allReservations.find((x) => x.id === reservationId);
        if (!r) return;
        currentAssignFleetReservationId = r.id;

        document.getElementById('assignFleetBookingId').textContent = r.displayId;
        document.getElementById('assignFleetClient').textContent = r.client + ' \u2022 ' + (r.totalFleetCapacityLabel || (r.estimatedPax + ' Seats'));
        document.getElementById('assignFleetCompanyRep').textContent = r.client + (r.clientContact ? (' \u2022 ' + r.clientContact) : '');
        document.getElementById('assignFleetCostCenter').textContent = r.costCenterDisplay || 'Not Specified';
        document.getElementById('assignFleetPickupTime').textContent = formatTs(r.startTime);
        document.getElementById('assignFleetReturnTime').textContent = formatTs(r.endTime);
        document.getElementById('assignFleetOriginAddr').textContent = r.origin || '--';
        document.getElementById('assignFleetDestAddr').textContent = r.destination || '--';
        document.getElementById('assignFleetTotalCapacity').textContent = r.totalFleetCapacityLabel || (String(r.totalFleetCapacity || r.estimatedPax || 14) + ' Seats');
        document.getElementById('assignFleetUnitsSummary').textContent = r.unitSummary;
        document.getElementById('assignFleetNotesInput').value = r.dispatchNotes || '';

        const banner = document.getElementById('assignFleetAlertBanner');
        banner.style.display = 'none';
        banner.textContent = '';

        const container = document.getElementById('assignFleetSlotsContainer');
        container.textContent = '';

        const activeSlots = (r.allocations || []).filter((s) => s.unitStatusCode !== 'cancelled');
        assignFleetHadExisting = activeSlots.some((s) => Boolean(s.vehicleId || s.driverId));
        if (!activeSlots.length) {
            container.appendChild(el('div', 'subtext', 'This reservation has no active unit slots to assign.'));
        }

        activeSlots.forEach((slot) => {
            const card = el('div', 'allocation-slot-card assign-fleet-slot');

            const head = el('div', 'assign-fleet-slot-head');
            const titleWrap = el('div', 'assign-fleet-slot-title-wrap');
            const title = el('div', 'assign-fleet-slot-title', slot.slotLabel);
            const variantText = slot.requestedVariantFullLabel || (slot.requestedModel + ' (' + slot.capacity + ' Seats)');
            const sub = el('div', 'assign-fleet-slot-sub', 'Requested: ' + variantText);
            titleWrap.appendChild(title);
            titleWrap.appendChild(sub);
            const statusPill = el('span', 'badge badge-neutral', 'Checking...');
            statusPill.setAttribute('data-fleet-status', slot.id);
            head.appendChild(titleWrap);
            head.appendChild(statusPill);

            const grid = el('div', 'assign-fleet-grid');
            grid.appendChild(buildFleetField('Assigned Vehicle', 'vehicle', slot, slot.vehicleId));
            grid.appendChild(buildFleetField('Assigned Driver', 'driver', slot, slot.driverId));

            card.appendChild(head);
            card.appendChild(grid);
            container.appendChild(card);
        });

        refreshAssignFleetDropdowns();
        document.getElementById('assignFleetModal').style.display = 'flex';
        renderAssignFleetRouteMap(r);
        validateAssignFleetSlots();
    }

    function closeAssignFleetModal() {
        const modal = document.getElementById('assignFleetModal');
        if (modal) modal.style.display = 'none';
        currentAssignFleetReservationId = null;
        assignFleetHadExisting = false;
        assignFleetValidationToken++;
    }

    async function handleSaveAssignFleet() {
        const r = getAssignFleetReservation();
        if (!r) return;
        const { vehicles, drivers } = getAssignFleetSelects();

        const vehSeen = new Set();
        const drvSeen = new Set();
        let duplicate = false;
        const slotAssignments = vehicles.map((vSel) => {
            const slotId = vSel.getAttribute('data-slot-id');
            const dSel = drivers.find((d) => d.getAttribute('data-slot-id') === slotId);
            const vehicleId = vSel.value || null;
            const driverId = dSel && dSel.value ? dSel.value : null;
            if (vehicleId) { if (vehSeen.has(vehicleId)) duplicate = true; vehSeen.add(vehicleId); }
            if (driverId) { if (drvSeen.has(driverId)) duplicate = true; drvSeen.add(driverId); }
            return { allocationId: slotId, vehicleId, driverId };
        });

        if (duplicate) {
            showToast('Each unit requires a distinct vehicle and a distinct driver.', true);
            return;
        }

        const completeCount = slotAssignments.filter((s) => s.vehicleId && s.driverId).length;
        const totalCount = slotAssignments.length;
        const dispatchNotes = document.getElementById('assignFleetNotesInput').value.trim();
        const saveBtn = document.getElementById('saveAssignFleetBtn');
        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving...';

        try {
            await window.RoverDB.assignAllocations({
                reservationId: r.id,
                slotAssignments,
                dispatchNotes,
                confirmGatePass: false
            });
            closeAssignFleetModal();
            showToast(completeCount === totalCount && totalCount > 0
                ? 'Fleet assignment saved for ' + r.displayId + ' \u2014 all ' + totalCount + ' unit(s) staged for Admin gate clearance.'
                : 'Partial fleet assignment saved for ' + r.displayId + ' (' + completeCount + ' of ' + totalCount + ' units complete).');
            await loadDataset();
        } catch (err) {
            showToast(window.RoverDB.sanitizeError(err, 'Failed to save fleet assignment.'), true);
        } finally {
            saveBtn.disabled = false;
            saveBtn.textContent = 'Confirm Dispatch';
        }
    }

    // =========================================================================
    // MANUAL MULTI-UNIT DISPATCH MODAL (DYNAMIC AVAILABILITY SHADING)
    // =========================================================================
    function populateManualClientSelect() {
        const sel = document.getElementById('manualClientSelect');
        if (!sel) return;
        sel.textContent = '';
        allClients.forEach((c) => {
            const org = c.company_name || c.full_name || c.email || 'Corporate Client';
            const contact = c.full_name || c.email || '';
            const opt = el('option', '', contact && contact !== org ? (org + ' (' + contact + ')') : org);
            opt.value = c.id;
            sel.appendChild(opt);
        });
    }

    let manualStartPicker = null;
    let manualEndPicker = null;
    let manualRoutePicker = null;

    function ensureManualPickers() {
        if (!window.RoverMaps) return;
        if (!manualStartPicker) {
            manualStartPicker = window.RoverMaps.createSchedulePicker({
                container: document.getElementById('manualStartPicker'),
                label: 'Dispatch Start *',
                minDate: new Date(),
                onChange: () => {
                    const sd = manualStartPicker.getDate();
                    if (sd && manualEndPicker) {
                        manualEndPicker.setMinDate(sd);
                        const ed = manualEndPicker.getDate();
                        if (!ed || ed <= sd) {
                            manualEndPicker.setDate(new Date(sd.getTime() + 6 * 3600000));
                        }
                    }
                    renderManualVehicleRows();
                }
            });
        }
        if (!manualEndPicker) {
            manualEndPicker = window.RoverMaps.createSchedulePicker({
                container: document.getElementById('manualEndPicker'),
                label: 'Scheduled Return *',
                alignRight: true,
                minDate: new Date(),
                onChange: () => renderManualVehicleRows()
            });
        }
        if (!manualRoutePicker) {
            manualRoutePicker = window.RoverMaps.createInteractiveRoutePicker({
                pickupHost: document.getElementById('manualOriginHost'),
                pickupInput: document.getElementById('manualOriginInput'),
                pickupReadout: document.getElementById('manualOriginReadout'),
                destHost: document.getElementById('manualDestHost'),
                destInput: document.getElementById('manualDestinationInput'),
                destReadout: document.getElementById('manualDestReadout'),
                stopsContainer: document.getElementById('manualStopsContainer'),
                addStopBtn: document.getElementById('btnAddManualRouteStop'),
                mapEl: document.getElementById('manualDispatchRouteMap'),
                distTextEl: document.getElementById('manualDistText'),
                durTextEl: document.getElementById('manualDurText')
            });
        }
    }

    function getManualWindowIso() {
        const s = manualStartPicker ? manualStartPicker.getDate() : null;
        const e = manualEndPicker ? manualEndPicker.getDate() : null;
        if (!s || !e || Number.isNaN(s.getTime()) || Number.isNaN(e.getTime()) || e <= s) {
            return { startIso: null, endIso: null };
        }
        return { startIso: s.toISOString(), endIso: e.toISOString() };
    }

    function updateManualCapacitySummary() {
        const unitsEl = document.getElementById('manualTotalUnits');
        const capEl = document.getElementById('manualTotalCapacity');
        const count = manualRowsState.length;
        const seats = manualRowsState.reduce((sum, r) => {
            if (!r.vehicleId) return sum;
            const v = allVehicles.find((x) => x.id === r.vehicleId);
            return sum + (v ? Number(v.capacity || 0) : 0);
        }, 0);
        if (unitsEl) unitsEl.textContent = count + (count === 1 ? ' Unit' : ' Units');
        if (capEl) capEl.textContent = seats + (seats === 1 ? ' Seat' : ' Seats');
    }

    function renderManualVehicleRows() {
        const container = document.getElementById('manualVehicleRowsContainer');
        if (!container) return;
        container.textContent = '';

        const win = getManualWindowIso();

        manualRowsState.forEach((row, index) => {
            const line = el('div', 'unit-pair-row');

            const otherVehMap = new Map();
            const otherDrvMap = new Map();
            manualRowsState.forEach((other, oIdx) => {
                if (oIdx === index) return;
                if (other.vehicleId) otherVehMap.set(other.vehicleId, String(oIdx + 1));
                if (other.driverId) otherDrvMap.set(other.driverId, String(oIdx + 1));
            });

            const vSel = el('select');
            const vEntries = allVehicles.map((v) => {
                const evalRes = window.RoverAvailability.evaluateVehicleAvailability({
                    vehicle: v,
                    reservations: allReservations,
                    startIso: win.startIso,
                    endIso: win.endIso,
                    excludeAllocationId: null,
                    currentSlotVehicleId: null,
                    selectedOtherSlotsMap: otherVehMap
                });
                return {
                    value: v.id,
                    label: v.plate + ' \u2014 ' + (v.variantFullLabel || v.model) + ' \u2022 ' + v.gpsHub,
                    available: evalRes.available,
                    isCurrent: evalRes.isCurrent,
                    reason: evalRes.reason
                };
            });
            window.RoverAvailability.populateGroupedSelect(vSel, vEntries, '-- Select Vehicle --', row.vehicleId);
            if (!vSel.value && row.vehicleId) manualRowsState[index].vehicleId = '';

            vSel.addEventListener('change', () => {
                manualRowsState[index].vehicleId = vSel.value;
                renderManualVehicleRows();
            });

            const dSel = el('select');
            const dEntries = allDrivers.map((d) => {
                const evalRes = window.RoverAvailability.evaluateDriverAvailability({
                    driver: d,
                    reservations: allReservations,
                    startIso: win.startIso,
                    endIso: win.endIso,
                    excludeAllocationId: null,
                    currentSlotDriverId: null,
                    selectedOtherSlotsMap: otherDrvMap
                });
                return {
                    value: d.id,
                    label: d.name + ' (' + window.RoverFormat.formatLabel(d.duty_status) + ')',
                    available: evalRes.available,
                    isCurrent: evalRes.isCurrent,
                    reason: evalRes.reason
                };
            });
            window.RoverAvailability.populateGroupedSelect(dSel, dEntries, '-- Select Driver --', row.driverId);
            if (!dSel.value && row.driverId) manualRowsState[index].driverId = '';

            dSel.addEventListener('change', () => {
                manualRowsState[index].driverId = dSel.value;
                renderManualVehicleRows();
            });

            const removeBtn = el('button', 'btn btn-danger-outline btn-sm', 'Remove');
            removeBtn.type = 'button';
            removeBtn.disabled = manualRowsState.length <= 1;
            removeBtn.addEventListener('click', () => {
                if (manualRowsState.length > 1) {
                    manualRowsState.splice(index, 1);
                    renderManualVehicleRows();
                }
            });

            line.appendChild(vSel);
            line.appendChild(dSel);
            line.appendChild(removeBtn);
            container.appendChild(line);
        });
        updateManualCapacitySummary();
    }

    function openManualDispatchModal() {
        populateManualClientSelect();
        ensureManualPickers();

        const rawStart = new Date(Date.now() + 2 * 3600000);
        rawStart.setMinutes(Math.ceil(rawStart.getMinutes() / 10) * 10, 0, 0);
        const defaultEnd = new Date(rawStart.getTime() + 6 * 3600000);

        if (manualStartPicker) {
            manualStartPicker.setMinDate(new Date());
            manualStartPicker.setDate(rawStart);
        }
        if (manualEndPicker) {
            manualEndPicker.setMinDate(rawStart);
            manualEndPicker.setDate(defaultEnd);
        }
        if (manualRoutePicker) {
            manualRoutePicker.reset();
        }
        const ccEl = document.getElementById('manualCostCenterInput');
        if (ccEl) ccEl.value = '';
        document.getElementById('manualDispatchNotes').value = '';
        const alertBanner = document.getElementById('manualDispatchAlertBanner');
        alertBanner.style.display = 'none';
        alertBanner.textContent = '';

        manualRowsState = [{ vehicleId: '', driverId: '' }];
        renderManualVehicleRows();
        document.getElementById('manualDispatchModal').style.display = 'flex';
        if (manualRoutePicker) manualRoutePicker.open();
    }

    async function handleManualDispatchSubmit() {
        const banner = document.getElementById('manualDispatchAlertBanner');
        const showErr = (msg) => {
            banner.style.display = 'block';
            banner.textContent = msg;
        };

        const costCenter = (document.getElementById('manualCostCenterInput')?.value || '').trim();
        const routeData = manualRoutePicker
            ? manualRoutePicker.getRouteData()
            : {
                origin: (document.getElementById('manualOriginInput')?.value || '').trim(),
                destination: (document.getElementById('manualDestinationInput')?.value || '').trim(),
                pickup_lat: null, pickup_lng: null, destination_lat: null, destination_lng: null,
                estimated_distance_km: null, estimated_duration_text: null, route_stops: []
            };
        const origin = routeData.origin;
        const destination = routeData.destination;
        const startDate = manualStartPicker ? manualStartPicker.getDate() : null;
        const endDate = manualEndPicker ? manualEndPicker.getDate() : null;
        const clientId = document.getElementById('manualClientSelect').value;
        const notes = document.getElementById('manualDispatchNotes').value.trim();

        if (!origin || !destination || !startDate || !endDate) {
            return showErr('Origin, destination, start time, and return time are required.');
        }
        if (startDate.getTime() < Date.now()) {
            return showErr('Departure date and time cannot be in the past.');
        }
        if (endDate <= startDate) {
            return showErr('Return date and time must be after the departure window.');
        }
        if (manualRowsState.some((r) => !r.vehicleId || !r.driverId)) {
            return showErr('Select both an available fleet vehicle and driver for every unit row.');
        }

        const vSet = new Set();
        const dSet = new Set();
        for (const row of manualRowsState) {
            if (vSet.has(row.vehicleId)) return showErr('Each unit row must assign a distinct vehicle.');
            if (dSet.has(row.driverId)) return showErr('Each unit row must assign a distinct driver.');
            vSet.add(row.vehicleId);
            dSet.add(row.driverId);
        }

        const submitBtn = document.getElementById('submitManualDispatchBtn');
        submitBtn.disabled = true;
        submitBtn.textContent = 'Validating...';

        try {
            const conflicts = [];
            await Promise.all(manualRowsState.map(async (row, idx) => {
                const [vc, dc] = await Promise.all([
                    window.RoverDB.checkVehicleConflict({ vehicleId: row.vehicleId, start: startDate.toISOString(), end: endDate.toISOString(), excludeAllocationId: null }),
                    window.RoverDB.checkDriverConflict({ driverId: row.driverId, start: startDate.toISOString(), end: endDate.toISOString(), excludeAllocationId: null })
                ]);
                if (vc.hasConflict && vc.primary) {
                    conflicts.push('Row ' + (idx + 1) + ' Vehicle: ' + window.RoverFormat.formatLabel(vc.primary.conflict_type || 'direct_overlap'));
                }
                if (dc.hasConflict && dc.primary) {
                    conflicts.push('Row ' + (idx + 1) + ' Driver: ' + window.RoverFormat.formatLabel(dc.primary.conflict_type || 'rest_period_violation'));
                }
            }));

            if (conflicts.length) {
                submitBtn.disabled = false;
                submitBtn.textContent = 'Stage Manual Dispatch';
                return showErr(conflicts.join(' | '));
            }

            await window.RoverDB.createManualDispatch({
                client_id: clientId || undefined,
                origin,
                destination,
                pickup_lat: routeData.pickup_lat,
                pickup_lng: routeData.pickup_lng,
                destination_lat: routeData.destination_lat,
                destination_lng: routeData.destination_lng,
                estimated_distance_km: routeData.estimated_distance_km,
                estimated_duration_text: routeData.estimated_duration_text,
                route_stops: routeData.route_stops,
                cost_center: costCenter || undefined,
                start_datetime: startDate.toISOString(),
                end_datetime: endDate.toISOString(),
                rows: manualRowsState,
                dispatchNotes: notes,
                confirmGatePass: false
            });

            document.getElementById('manualDispatchModal').style.display = 'none';
            showToast('Manual dispatch order staged for Admin clearance.');
            await loadDataset();
        } catch (err) {
            showErr(window.RoverDB.sanitizeError(err, 'Unable to create manual dispatch.'));
        } finally {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Stage Manual Dispatch';
        }
    }

    // =========================================================================
    // CORRECTION MODAL, TRIP DETAILS & AUDIT LOG
    // =========================================================================
    function openCorrectionModal(reservationId) {
        const r = allReservations.find((x) => x.id === reservationId);
        if (!r) return;
        currentCorrectionReservationId = r.id;
        document.getElementById('corrBookingId').textContent = r.displayId;
        document.getElementById('corrClientSummary').textContent = r.client + ' \u2014 ' + r.route + ' (' + r.unitSummary + ')';
        document.getElementById('corrReasonInput').value = r.dispatchNotes || '';
        document.getElementById('correctionRequestModal').style.display = 'flex';
    }

    async function handleConfirmCorrection() {
        const notes = document.getElementById('corrReasonInput').value.trim();
        if (!notes) {
            showToast('Provide a clear correction reason for the corporate client.', true);
            return;
        }
        const btn = document.getElementById('confirmCorrectionBtn');
        btn.disabled = true;
        btn.textContent = 'Sending...';
        try {
            await window.RoverDB.flagReservationNeedsCorrection(currentCorrectionReservationId, notes);
            document.getElementById('correctionRequestModal').style.display = 'none';
            showToast('Booking flagged for client correction.');
            await loadDataset();
        } catch (err) {
            showToast(window.RoverDB.sanitizeError(err, 'Failed to flag reservation.'), true);
        } finally {
            btn.disabled = false;
            btn.textContent = 'Send Correction Notice';
        }
    }

    function openTripDetailsModal(reservationId) {
        const r = allReservations.find((x) => x.id === reservationId);
        if (!r) return;
        const gpRef = getGatePassRef(r);

        document.getElementById('tripModalBookingId').textContent = r.displayId;
        const pill = document.getElementById('tripModalStatusPill');
        pill.className = formatBadgeClass(r.statusCode);
        pill.textContent = gpRef && r.statusCode === 'driver_assigned' ? 'Gate Pass Cleared' : window.RoverFormat.formatLabel(r.statusCode);

        document.getElementById('tripModalClientName').textContent = r.client;
        document.getElementById('tripModalClientContact').textContent = r.clientContact || 'Corporate Representative';
        document.getElementById('tripModalRoute').textContent = r.route;
        document.getElementById('tripModalCheckpoints').textContent = 'Primary Corridor: ' + (r.origin || '--') + ' to ' + (r.destination || '--');
        document.getElementById('tripModalPax').textContent = r.totalFleetCapacityLabel || (String(r.totalFleetCapacity || r.estimatedPax || 14) + ' Seats');
        document.getElementById('tripModalVehiclePref').textContent = ' (' + r.unitSummary + ')';
        document.getElementById('tripModalSchedule').textContent = formatWindowDisplay(r.startTime, r.endTime);
        document.getElementById('tripModalDuration').textContent = 'Allocation Progress: ' + r.assignmentProgressText;

        document.getElementById('tripModalVehicleModel').textContent = r.vehicleModel || 'Awaiting Unit Assignment';
        document.getElementById('tripModalVehiclePlate').textContent = r.vehiclePlate && r.vehiclePlate !== 'Unassigned'
            ? ('Plate: ' + r.vehiclePlate + ' \u2022 ' + ((r.vehicle && r.vehicle.gpsHub) || 'Manila Port Area'))
            : 'Unassigned';
        document.getElementById('tripModalDriverName').textContent = r.driverName || 'Awaiting Driver Assignment';
        document.getElementById('tripModalDriverLic').textContent = r.driverLicense ? ('License: ' + r.driverLicense) : 'Pending Roster';
        document.getElementById('tripModalDriverDuty').textContent = r.driverId ? 'Rest Period & Shift Schedule Cleared' : 'Driver roster pending';

        const list = document.getElementById('tripModalAllocationsList');
        list.textContent = '';
        (r.allocations || []).forEach((slot) => {
            const item = el('div', '');
            item.style.cssText = 'padding:10px 12px;background:#F8FAFC;border:1px solid #E2E8F0;border-radius:6px;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;';
            const left = el('div', '');
            const unitTxt = slot.slotLabel + ': ' + (slot.vehiclePlate !== 'Unassigned' ? slot.vehiclePlate : 'Unassigned Vehicle') + ' (' + (slot.assignedVariantFullLabel || slot.requestedVariantFullLabel || slot.vehicleModel) + ')';
            const driverTxt = 'Driver: ' + (slot.driverName || 'Unassigned');
            left.appendChild(el('div', '', unitTxt)).style.cssText = 'font-weight:600;color:#1E293B;';
            left.appendChild(el('div', 'subtext', driverTxt));
            item.appendChild(left);
            item.appendChild(el('span', formatBadgeClass(slot.unitStatusCode), window.RoverFormat.formatLabel(slot.unitStatusCode)));
            list.appendChild(item);
        });

        document.getElementById('tripModalStagedBy').textContent = 'Staged by: Operations Dispatch';
        document.getElementById('tripModalGatePass').textContent = gpRef || 'Pending Clearance';
        document.getElementById('tripModalNotes').textContent = r.dispatchNotes || 'Standard corridor dispatch notes.';

        const cancelBanner = document.getElementById('tripModalCancellationBanner');
        if (cancelBanner) {
            if (r.statusCode === 'cancelled') {
                cancelBanner.textContent = 'Cancellation Reason: ' + (r.cancellationReason || 'Cancelled by corporate client.');
                cancelBanner.style.display = 'block';
            } else {
                cancelBanner.textContent = '';
                cancelBanner.style.display = 'none';
            }
        }

        document.getElementById('tripDetailsModal').style.display = 'flex';
    }

    function openDispatchAuditModal() {
        const container = document.getElementById('dispatchAuditList');
        container.textContent = '';

        const entries = [];
        allReservations.forEach((r) => {
            const history = Array.isArray(r.statusHistory) ? r.statusHistory : [];
            if (history.length > 0) {
                history.forEach((log) => {
                    const slot = log.allocationId ? (r.allocations || []).find((a) => a.id === log.allocationId) : null;
                    entries.push({
                        timestamp: log.timestamp,
                        ref: r.displayId + (slot ? (' (' + slot.slotLabel + ')') : ''),
                        status: log.status || window.RoverFormat.formatLabel(log.rawStatus),
                        actor: log.updatedBy || 'ROVER Terminal',
                        notes: log.remarks || ''
                    });
                });
            } else {
                entries.push({
                    timestamp: r.updated_at || r.created_at,
                    ref: r.displayId,
                    status: window.RoverFormat.formatLabel(r.statusCode),
                    actor: r.client,
                    notes: r.unitSummary
                });
            }
        });

        entries.sort((a, b) => new Date(b.timestamp || 0) - new Date(a.timestamp || 0));
        if (!entries.length) {
            container.appendChild(el('div', '', 'No dispatch activity logged yet.'));
        } else {
            entries.slice(0, 25).forEach((entry) => {
                const row = el('div', 'card');
                row.style.cssText = 'padding:12px 14px;';
                const top = el('div', '');
                top.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;';
                top.appendChild(el('strong', '', entry.ref + ' \u2014 ' + entry.status));
                const dt = entry.timestamp ? new Date(entry.timestamp).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '--';
                top.appendChild(el('span', 'subtext', dt));
                const sub = el('div', 'subtext', 'Recorded by ' + entry.actor + (entry.notes ? ' \u2014 ' + entry.notes : ''));
                sub.style.marginTop = '4px';
                row.appendChild(top);
                row.appendChild(sub);
                container.appendChild(row);
            });
        }
        document.getElementById('dispatchAuditModal').style.display = 'flex';
    }

    function exportDispatchCsv() {
        const rows = getFilteredReservations();
        const headers = ['Reference ID', 'Client', 'Origin', 'Destination', 'Start Time', 'End Time', 'Units Summary', 'Allocation Progress', 'Status', 'Gate Pass'];
        const csvLines = [headers.join(',')];
        rows.forEach((r) => {
            const vals = [
                r.displayId,
                r.client,
                r.origin,
                r.destination,
                r.startTime,
                r.endTime,
                r.unitSummary,
                r.assignmentProgressText,
                window.RoverFormat.formatLabel(r.statusCode),
                getGatePassRef(r) || 'Pending'
            ].map((v) => '"' + String(v || '').replace(/"/g, '""') + '"');
            csvLines.push(vals.join(','));
        });
        const blob = new Blob([csvLines.join('\n')], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = 'rover-service-orders-' + new Date().toISOString().slice(0, 10) + '.csv';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
    }

    function bindEvents() {
        document.querySelectorAll('.nav-item-upcoming').forEach((item) => {
            item.addEventListener('click', (e) => {
                e.preventDefault();
                showToast('Maintenance Logs module is scheduled for the next release phase.');
            });
        });

        document.querySelectorAll('#dispatchFilterTabs .filter-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                document.querySelectorAll('#dispatchFilterTabs .filter-btn').forEach((b) => b.classList.remove('active'));
                btn.classList.add('active');
                activeFilter = btn.getAttribute('data-status') || 'all';
                currentPage = 1;
                renderTable();
            });
        });

        document.getElementById('dispatchSearchInput')?.addEventListener('input', (e) => {
            activeSearch = e.target.value || '';
            currentPage = 1;
            renderTable();
        });
        document.getElementById('hubSelector')?.addEventListener('change', (e) => {
            activeHub = e.target.value || 'all';
            currentPage = 1;
            renderTable();
        });

        const assignFleetModalEl = document.getElementById('assignFleetModal');
        assignFleetModalEl?.addEventListener('click', (e) => {
            if (e.target === assignFleetModalEl) closeAssignFleetModal();
        });
        document.getElementById('closeAssignFleetModalBtn')?.addEventListener('click', closeAssignFleetModal);
        document.getElementById('cancelAssignFleetModalBtn')?.addEventListener('click', closeAssignFleetModal);
        document.getElementById('saveAssignFleetBtn')?.addEventListener('click', handleSaveAssignFleet);


        document.getElementById('btnManualDispatchTrigger')?.addEventListener('click', openManualDispatchModal);
        document.getElementById('btnAddVehicleRow')?.addEventListener('click', () => {
            manualRowsState.push({ vehicleId: '', driverId: '' });
            renderManualVehicleRows();
        });
        document.getElementById('closeManualModalBtn')?.addEventListener('click', () => { document.getElementById('manualDispatchModal').style.display = 'none'; });
        document.getElementById('cancelManualModalBtn')?.addEventListener('click', () => { document.getElementById('manualDispatchModal').style.display = 'none'; });
        document.getElementById('submitManualDispatchBtn')?.addEventListener('click', handleManualDispatchSubmit);

        document.getElementById('closeCorrectionModalBtn')?.addEventListener('click', () => { document.getElementById('correctionRequestModal').style.display = 'none'; });
        document.getElementById('cancelCorrectionModalBtn')?.addEventListener('click', () => { document.getElementById('correctionRequestModal').style.display = 'none'; });
        document.getElementById('confirmCorrectionBtn')?.addEventListener('click', handleConfirmCorrection);

        document.getElementById('serviceOrdersAuditLogBtn')?.addEventListener('click', openDispatchAuditModal);
        document.getElementById('closeDispatchAuditBtn')?.addEventListener('click', () => { document.getElementById('dispatchAuditModal').style.display = 'none'; });
        document.getElementById('dismissDispatchAuditBtn')?.addEventListener('click', () => { document.getElementById('dispatchAuditModal').style.display = 'none'; });

        document.getElementById('exportServiceOrdersCsvBtn')?.addEventListener('click', exportDispatchCsv);

        document.getElementById('closeTripDetailsModalBtn')?.addEventListener('click', () => { document.getElementById('tripDetailsModal').style.display = 'none'; });
        document.getElementById('dismissTripDetailsModalBtn')?.addEventListener('click', () => { document.getElementById('tripDetailsModal').style.display = 'none'; });
        document.getElementById('printTripManifestBtn')?.addEventListener('click', () => window.print());
    }

    document.addEventListener('DOMContentLoaded', async () => {
        try {
            currentSession = await window.RoverDB.requireAuth(['manager', 'admin']);
            if (!currentSession) return;
            if (window.RoverProfileSettings) window.RoverProfileSettings.init(currentSession.profile, currentSession.driver);

            updateLiveClock();
            setInterval(updateLiveClock, 30000);
            bindEvents();
            await loadDataset();
        } catch (err) {
            console.error('[service-orders.js] Initialization failed:', err);
            showToast(window.RoverDB.sanitizeError(err, 'Unable to load service orders.'), true);
        }
    });
})();
