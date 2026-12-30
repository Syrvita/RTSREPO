/**
 * js/admin-service-orders.js
 * Admin Dispatch Confirmation, Gate Pass Issuance & Executive Override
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
    let currentGatePassReservationId = null;
    let adminManualRows = [];
    const gatePassMapState = { map: null, markers: [], polylines: [] };
    const tripDetailsMapState = { map: null, markers: [], polylines: [] };

    function clearAdminMapOverlays(stateObj) {
        stateObj.markers.forEach((m) => { if (m && typeof m.setMap === 'function') m.setMap(null); });
        stateObj.markers = [];
        stateObj.polylines.forEach((p) => { if (p && typeof p.setMap === 'function') p.setMap(null); });
        stateObj.polylines = [];
    }

    async function renderAdminReadOnlyRouteMap(sectionEl, mapEl, metaEl, stateObj, r, hideWhenMissingCoords) {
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
                ? (parts.join(' \u2022 '))
                : (hasCoords ? 'Saved route coordinates available' : 'Route coordinates unavailable');
        }

        if (sectionEl && hideWhenMissingCoords && !hasCoords && parts.length === 0) {
            sectionEl.style.display = 'none';
            return;
        }
        if (sectionEl) sectionEl.style.display = 'flex';

        if (!hasCoords) {
            stateObj.map = null;
            clearAdminMapOverlays(stateObj);
            if (window.RoverMaps) {
                window.RoverMaps.renderFallbackNotice(
                    mapEl,
                    'Route coordinates not recorded for this booking'
                );
            }
            return;
        }

        if (!window.RoverMaps || !window.RoverMaps.isConfigured()) {
            stateObj.map = null;
            clearAdminMapOverlays(stateObj);
            if (window.RoverMaps) {
                window.RoverMaps.renderFallbackNotice(
                    mapEl,
                    'Configure a valid Google Maps API key in js/maps-config.js to preview the corridor route.'
                );
            }
            return;
        }

        try {
            const originPos = { lat: Number(r.pickup_lat), lng: Number(r.pickup_lng) };
            const destPos = { lat: Number(r.destination_lat), lng: Number(r.destination_lng) };

            if (!stateObj.map) {
                stateObj.map = await window.RoverMaps.createMap(mapEl, {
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
                window.google.maps.event.trigger(stateObj.map, 'resize');
            }

            clearAdminMapOverlays(stateObj);
            const [pMarker, dMarker] = await Promise.all([
                window.RoverMaps.createMarker(stateObj.map, {
                    position: originPos,
                    title: 'Pickup: ' + r.origin,
                    label: 'A',
                    color: '#15803D'
                }),
                window.RoverMaps.createMarker(stateObj.map, {
                    position: destPos,
                    title: 'Destination: ' + r.destination,
                    label: 'B',
                    color: '#B91C1C'
                })
            ]);
            stateObj.markers.push(pMarker, dMarker);

            const stopCoords = [];
            const rawStops = Array.isArray(r.route_stops) ? r.route_stops : [];
            for (let idx = 0; idx < rawStops.length; idx++) {
                const st = rawStops[idx];
                if (st && window.RoverMaps.hasValidCoords(st.lat, st.lng)) {
                    const sPos = { lat: Number(st.lat), lng: Number(st.lng) };
                    stopCoords.push(sPos);
                    const sMk = await window.RoverMaps.createMarker(stateObj.map, {
                        position: sPos,
                        title: 'Stop ' + (idx + 1) + (st.address ? (': ' + st.address) : ''),
                        label: String(idx + 1),
                        color: '#0284C7'
                    });
                    stateObj.markers.push(sMk);
                }
            }

            const routeRes = await window.RoverMaps.computeAndDrawRoute(
                stateObj.map,
                stateObj.polylines,
                originPos,
                destPos,
                stopCoords
            );
            stateObj.polylines = routeRes.polylines || [];
            if (metaEl && routeRes.distanceKm !== null) {
                metaEl.textContent = routeRes.distanceKm.toFixed(1) + ' km \u2022 ' + (routeRes.durationText || '--');
            }
        } catch (_err) {
            stateObj.map = null;
            window.RoverMaps.renderFallbackNotice(
                mapEl,
                'Unable to render Google Maps route preview right now.'
            );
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

    function formatBadgeClass(statusCode, confirmedAt) {
        const code = String(statusCode || '').toLowerCase();
        if (confirmedAt || code === 'completed') return 'badge badge-success';
        if (code === 'in_transit' || code === 'en_route') return 'badge badge-info';
        if (code === 'driver_assigned' || code === 'pending_dispatch' || code === 'submitted') return 'badge badge-warning';
        if (code === 'needs_correction' || code === 'cancelled') return 'badge badge-danger';
        return 'badge badge-neutral';
    }

    function formatTs(iso) {
        if (window.RoverFormat && typeof window.RoverFormat.formatScheduleTimestamp === 'function') {
            return window.RoverFormat.formatScheduleTimestamp(iso);
        }
        return iso ? String(iso) : 'Not Set';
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

    function isGatePassUnlocked(r) {
        if (!r) return false;
        const code = String(r.statusCode || '').toLowerCase();
        if (['cancelled', 'submitted', 'needs_correction', 'pending_dispatch'].includes(code)) {
            return false;
        }
        const activeSlots = Array.isArray(r.allocations)
            ? r.allocations.filter((s) => s && s.unitStatusCode !== 'cancelled')
            : [];
        const requestedUnits = activeSlots.length > 0 ? activeSlots.length : Number(r.unitCount || 0);
        const assignedUnits = activeSlots.length > 0
            ? activeSlots.filter((s) => Boolean(s.vehicleId && s.driverId)).length
            : Number(r.fullyAssignedCount || 0);
        if (!(requestedUnits > 0 && assignedUnits >= requestedUnits)) {
            return false;
        }
        return ['confirmed', 'dispatched', 'en_route', 'in_transit', 'completed'].includes(code) || Boolean(r.confirmed_at);
    }

    function updateClock() {
        const elClock = document.getElementById('adminLiveDate');
        if (!elClock) return;
        elClock.textContent = new Date().toLocaleString('en-US', {
            month: 'short',
            day: 'numeric',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            hour12: true
        }) + ' PHT';
    }

    async function loadData() {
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
            full_name: currentSession.profile.full_name || currentSession.profile.email || 'Admin User',
            email: currentSession.profile.email || ''
        }];

        renderKpis();
        renderTable();
    }

    function renderKpis() {
        const active = allReservations.filter((r) => !r.archived && r.statusCode !== 'cancelled');
        const setTxt = (id, v) => {
            const node = document.getElementById(id);
            if (node) node.textContent = String(v);
        };
        setTxt('adminKpiPending', active.filter((r) => ['submitted', 'pending_dispatch', 'needs_correction'].includes(r.statusCode)).length);
        setTxt('adminKpiReady', active.filter((r) => r.statusCode === 'driver_assigned' && !r.confirmed_at).length);
        setTxt('adminKpiConfirmed', active.filter((r) => ['driver_assigned', 'confirmed'].includes(r.statusCode) && Boolean(r.confirmed_at)).length);
        setTxt('adminKpiInTransit', active.filter((r) => r.statusCode === 'in_transit' || r.statusCode === 'en_route').length);
    }

    function getFilteredRows() {
        const query = activeSearch.trim().toLowerCase();
        return allReservations.filter((r) => {
            if (r.archived) return false;
            if (activeFilter === 'driver_assigned') {
                if (!(r.statusCode === 'driver_assigned' && !r.confirmed_at)) return false;
            } else if (activeFilter === 'confirmed') {
                if (!(Boolean(r.confirmed_at) && ['driver_assigned', 'confirmed'].includes(r.statusCode))) return false;
            } else if (activeFilter !== 'all' && r.statusCode !== activeFilter) {
                return false;
            }
            if (activeHub !== 'all') {
                const slotHubs = (r.allocations || []).map((s) => String((s.vehicle && s.vehicle.gpsHub) || '').toLowerCase());
                const routeText = String(r.route || '').toLowerCase();
                if (!slotHubs.includes(activeHub.toLowerCase()) && !routeText.includes(activeHub.toLowerCase().replace(' hub', '').replace(' port area', ''))) {
                    return false;
                }
            }
            if (query) {
                const hay = [
                    r.displayId,
                    r.id,
                    r.client,
                    r.route,
                    r.unitSummary,
                    getGatePassRef(r) || '',
                    r.vehiclePlate,
                    r.driverName,
                    window.RoverFormat.formatLabel(r.statusCode)
                ].join(' ').toLowerCase();
                if (!hay.includes(query)) return false;
            }
            return true;
        });
    }

    function renderTable() {
        const tbody = document.getElementById('adminDispatchTableBody');
        const paginationBar = document.getElementById('adminDispatchPaginationBar');
        if (!tbody) return;
        tbody.textContent = '';

        const filtered = getFilteredRows();
        const pageState = window.RoverPagination.paginate(filtered, currentPage, window.RoverPagination.PAGE_SIZE);
        currentPage = pageState.currentPage;

        if (!pageState.pageItems.length) {
            const tr = el('tr');
            const td = el('td', '', 'No dispatch orders match the selected filter criteria.');
            td.colSpan = 5;
            td.style.cssText = 'text-align:center;padding:2rem;color:#475569;';
            tr.appendChild(td);
            tbody.appendChild(tr);
            window.RoverPagination.renderBar(paginationBar, pageState, null);
            return;
        }

        pageState.pageItems.forEach((r) => {
            const tr = el('tr');
            const gpRef = getGatePassRef(r);

            const tdRef = el('td');
            const refEl = el('div', 'gate-cell-truncate', r.displayId);
            refEl.style.cssText = 'font-weight:700;color:#1E293B;';
            refEl.title = r.displayId;
            const gateEl = el('div', 'cell-sub-text gate-cell-truncate', gpRef ? 'Gate Pass: ' + gpRef : 'Gate Pass Pending');
            tdRef.appendChild(refEl);
            tdRef.appendChild(gateEl);

            const tdClient = el('td');
            const orgEl = el('div', 'gate-cell-truncate', r.client);
            orgEl.style.cssText = 'font-weight:600;color:#1E293B;';
            orgEl.title = r.client || '';
            const routeEl = el('div', 'cell-sub-text gate-cell-truncate', r.route);
            routeEl.title = r.route || '';
            const winEl = el('div', 'cell-sub-text gate-cell-truncate', formatWindowDisplay(r.startTime, r.endTime));
            winEl.title = winEl.textContent;
            tdClient.appendChild(orgEl);
            tdClient.appendChild(routeEl);
            tdClient.appendChild(winEl);

            const tdReq = el('td');
            const sumEl = el('div', 'gate-cell-truncate', r.unitSummary);
            sumEl.style.cssText = 'font-weight:600;color:#1E293B;';
            sumEl.title = r.unitSummary || '';
            const progEl = el('div', 'cell-sub-text', (r.assignmentProgressText || '0 / 1 Units Assigned').trim());
            tdReq.appendChild(sumEl);
            tdReq.appendChild(progEl);
            const activeSlots = (r.allocations || []).filter((s) => s.unitStatusCode !== 'cancelled' && (s.vehicleId || s.driverId));
            activeSlots.slice(0, 2).forEach((s) => {
                const plateStr = s.vehiclePlate && s.vehiclePlate !== 'Unassigned' ? s.vehiclePlate : 'No Unit';
                const txt = ('U' + s.slotNumber + ': ' + plateStr + ' \u2014 ' + (s.driverName || 'Unassigned Driver')).trim();
                const line = el('div', 'cell-sub-text gate-cell-truncate', txt);
                line.title = txt;
                tdReq.appendChild(line);
            });
            if (activeSlots.length > 2) {
                tdReq.appendChild(el('div', 'cell-sub-text', '+' + (activeSlots.length - 2) + ' more unit(s)'));
            }

            const tdStatus = el('td');
            const statusText = gpRef && r.statusCode === 'driver_assigned'
                ? 'Gate Pass Cleared'
                : window.RoverFormat.formatLabel(r.statusCode);
            tdStatus.appendChild(el('span', formatBadgeClass(r.statusCode, r.confirmed_at) + ' gate-status-pill', statusText));

            const tdActions = el('td');
            tdActions.style.textAlign = 'right';
            const btns = el('div', 'gate-actions-cell');

            const btnReview = el('button', 'btn btn-table-action btn-sm btn-gate-review', 'Review');
            btnReview.type = 'button';
            btnReview.addEventListener('click', () => openGatePassModal(r.id));
            btns.appendChild(btnReview);

            const gatePassUnlocked = isGatePassUnlocked(r);
            const btnGatePass = el('button', 'btn btn-secondary btn-sm btn-gate-pass', 'Gate Pass');
            btnGatePass.type = 'button';
            if (!gatePassUnlocked) {
                btnGatePass.disabled = true;
                btnGatePass.setAttribute('aria-disabled', 'true');
                btnGatePass.classList.add('btn-gate-pass-locked');
                btnGatePass.title = 'Available after fleet assignment and gate clearance';
            } else {
                btnGatePass.disabled = false;
                btnGatePass.setAttribute('aria-disabled', 'false');
                btnGatePass.title = 'Open printable Gate Pass & Manifest';
            }
            btnGatePass.addEventListener('click', () => {
                if (!gatePassUnlocked || btnGatePass.disabled) return;
                openTripDetailsModal(r.id);
            });
            btns.appendChild(btnGatePass);

            tdActions.appendChild(btns);

            tr.appendChild(tdRef);
            tr.appendChild(tdClient);
            tr.appendChild(tdReq);
            tr.appendChild(tdStatus);
            tr.appendChild(tdActions);
            tbody.appendChild(tr);
        });

        window.RoverPagination.renderBar(paginationBar, pageState, (nextPage) => {
            currentPage = nextPage;
            renderTable();
        });
    }

    function openGatePassModal(reservationId) {
        const r = allReservations.find((x) => x.id === reservationId);
        if (!r) return;
        currentGatePassReservationId = r.id;
        const gpRef = getGatePassRef(r);

        document.getElementById('gatePassBookingId').textContent = r.displayId;
        const refBadge = document.getElementById('gatePassRefBadge');
        if (refBadge) {
            refBadge.textContent = gpRef ? ('Gate Pass: ' + gpRef) : 'Pending Gate Pass';
            refBadge.className = gpRef ? 'badge badge-success' : 'badge badge-warning';
        }
        document.getElementById('gatePassClientCompany').textContent = r.client || '--';
        document.getElementById('gatePassClientRep').textContent = r.clientContact || 'Corporate Representative';
        document.getElementById('gatePassCostCenter').textContent = r.costCenterDisplay || 'Not Specified';
        document.getElementById('gatePassTotalCapacity').textContent = r.totalFleetCapacityLabel || (String(r.totalFleetCapacity || r.estimatedPax || 14) + ' Seats');
        document.getElementById('gatePassPickupTime').textContent = formatTs(r.startTime);
        document.getElementById('gatePassReturnTime').textContent = formatTs(r.endTime);
        document.getElementById('gatePassOriginAddr').textContent = r.origin || '--';
        document.getElementById('gatePassDestAddr').textContent = r.destination || '--';
        document.getElementById('gatePassUnitsSummary').textContent = r.unitSummary;
        document.getElementById('gatePassProgressLabel').textContent = r.assignmentProgressText;
        document.getElementById('gatePassAdminNotes').value = r.dispatchNotes || '';

        const list = document.getElementById('gatePassUnitsList');
        list.textContent = '';

        const activeSlots = (r.allocations || []).filter((s) => s.unitStatusCode !== 'cancelled');
        const allSlotsReady = activeSlots.length > 0 && activeSlots.every((s) => Boolean(s.vehicleId && s.driverId));

        const totalUnits = activeSlots.length;
        activeSlots.forEach((slot, idx) => {
            const card = el('div', 'allocation-slot-card gate-pass-unit-card');

            const left = el('div', 'gate-pass-unit-left');
            const unitLabel = slot.slotLabel || ('Unit ' + (slot.slotNumber || (idx + 1)) + ' of ' + totalUnits);
            const variantLabel = slot.assignedVariantFullLabel || slot.requestedVariantFullLabel || (slot.vehicleModel || slot.requestedModel);
            const heading = el('div', 'gate-pass-unit-title', unitLabel + ' \u2014 ' + variantLabel);
            const plateText = slot.vehiclePlate || 'Unassigned';
            const driverText = (slot.driverName || 'Unassigned') + (slot.driverLicense ? ' (' + slot.driverLicense + ')' : '');
            const sub = el('div', 'gate-pass-unit-meta', 'Plate: ' + plateText + ' \u2022 ' + slot.capacity + ' Seats \u2022 Driver: ' + driverText);
            left.appendChild(heading);
            left.appendChild(sub);

            const right = el('div', 'gate-pass-unit-right');
            const code = String(slot.unitStatusCode || '').toLowerCase();
            const isActiveRunStatus = ['en_route', 'in_transit', 'arrived_at_pickup', 'passenger_onboard', 'completed', 'cancelled'].includes(code);
            const vehCond = slot.vehicle ? String(slot.vehicle.condition_status || 'operational').toLowerCase() : 'operational';
            const vehAvail = slot.vehicle ? String(slot.vehicle.availability_status || 'available').toLowerCase() : 'available';
            const drvDuty = slot.driver ? String(slot.driver.duty_status || 'available').toLowerCase() : 'available';
            const isReady = Boolean(slot.vehicleId && slot.driverId);
            let statusText;
            let badgeCls;
            if (isActiveRunStatus) {
                statusText = window.RoverFormat.formatLabel(code);
                badgeCls = formatBadgeClass(code, r.confirmed_at);
            } else if (slot.vehicle && vehCond !== 'operational') {
                statusText = window.RoverFormat.formatLabel(vehCond);
                badgeCls = 'badge badge-danger';
            } else if (slot.vehicle && (vehAvail === 'unavailable' || vehAvail === 'in_transit')) {
                statusText = window.RoverFormat.formatLabel(vehAvail);
                badgeCls = 'badge badge-danger';
            } else if (slot.driver && drvDuty !== 'available') {
                statusText = window.RoverFormat.formatLabel(drvDuty);
                badgeCls = 'badge badge-warning';
            } else if (isReady) {
                statusText = 'Ready for Gate Clearance';
                badgeCls = 'badge badge-success';
            } else {
                statusText = window.RoverFormat.formatLabel(code || 'pending_vehicle');
                badgeCls = 'badge badge-danger';
            }
            const readyBadge = el('span', badgeCls, statusText);
            right.appendChild(readyBadge);

            card.appendChild(left);
            card.appendChild(right);
            list.appendChild(card);
        });

        const banner = document.getElementById('gatePassReadinessBanner');
        const confirmBtn = document.getElementById('confirmGatePassBtn');
        const rejectBtn = document.getElementById('rejectGatePassBtn');
        const stCode = String(r.statusCode || '').toLowerCase();
        const isLockedState = ['en_route', 'in_transit', 'completed', 'cancelled'].includes(stCode);
        const isNeedsCorrection = stCode === 'needs_correction';
        const unavailableUnits = activeSlots.filter((s) => {
            if (!s.vehicle) return false;
            const vc = String(s.vehicle.condition_status || 'operational').toLowerCase();
            const va = String(s.vehicle.availability_status || 'available').toLowerCase();
            return vc !== 'operational' || va === 'unavailable' || va === 'in_transit';
        });
        const unavailableDrivers = activeSlots.filter((s) => {
            if (!s.driver) return false;
            return String(s.driver.duty_status || 'available').toLowerCase() !== 'available';
        });

        if (isLockedState) {
            const stLabel = window.RoverFormat.formatLabel(stCode);
            banner.style.cssText = 'display:block;padding:12px 14px;border-radius:6px;font-size:0.875rem;font-weight:500;background:#F1F5F9;border:1px solid #CBD5E1;color:#334155;';
            banner.textContent = 'Gate clearance and staging revocation are locked because this booking is ' + stLabel + '.';
            confirmBtn.disabled = true;
            confirmBtn.textContent = 'Locked (' + stLabel + ')';
            rejectBtn.disabled = true;
        } else if (isNeedsCorrection) {
            banner.style.cssText = 'display:block;padding:12px 14px;border-radius:6px;font-size:0.875rem;font-weight:500;background:#FEF2F2;border:1px solid #FECACA;color:#B91C1C;';
            banner.textContent = 'Gate Pass clearance blocked: booking is currently returned to the client for correction.';
            confirmBtn.disabled = true;
            confirmBtn.textContent = 'Confirm Gate Clearance';
            rejectBtn.disabled = true;
        } else if (gpRef) {
            banner.style.cssText = 'display:block;padding:12px 14px;border-radius:6px;font-size:0.875rem;font-weight:500;background:#F0FDF4;border:1px solid #BBF7D0;color:#166534;';
            banner.textContent = 'Gate Pass ' + gpRef + ' is already confirmed and authorized for departure.';
            confirmBtn.disabled = true;
            confirmBtn.textContent = 'Already Confirmed';
            rejectBtn.disabled = false;
        } else if (!allSlotsReady) {
            banner.style.cssText = 'display:block;padding:12px 14px;border-radius:6px;font-size:0.875rem;font-weight:500;background:#FEF2F2;border:1px solid #FECACA;color:#B91C1C;';
            banner.textContent = 'Gate Pass clearance blocked: Operations Manager must stage both a fleet unit and a licensed driver for every requested vehicle slot.';
            confirmBtn.disabled = true;
            confirmBtn.textContent = 'Confirm Gate Clearance';
            rejectBtn.disabled = false;
        } else if (unavailableUnits.length > 0 || unavailableDrivers.length > 0) {
            const issues = [];
            if (unavailableUnits.length > 0) {
                issues.push(unavailableUnits.length + ' assigned vehicle(s) unavailable or under PMS Hold');
            }
            if (unavailableDrivers.length > 0) {
                issues.push(unavailableDrivers.length + ' assigned driver(s) currently unavailable');
            }
            banner.style.cssText = 'display:block;padding:12px 14px;border-radius:6px;font-size:0.875rem;font-weight:500;background:#FEF2F2;border:1px solid #FECACA;color:#B91C1C;';
            banner.textContent = 'Gate Pass clearance blocked: ' + issues.join(' and ') + '. Return staging to Operations Manager for reassignment.';
            confirmBtn.disabled = true;
            confirmBtn.textContent = 'Confirm Gate Clearance';
            rejectBtn.disabled = false;
        } else {
            banner.style.cssText = 'display:block;padding:12px 14px;border-radius:6px;font-size:0.875rem;font-weight:500;background:#F0FDF4;border:1px solid #BBF7D0;color:#166534;';
            banner.textContent = 'All ' + activeSlots.length + ' fleet unit(s) and licensed drivers are conflict-checked and cleared for Gate Pass issuance.';
            confirmBtn.disabled = false;
            confirmBtn.textContent = 'Confirm Gate Clearance';
            rejectBtn.disabled = false;
        }

        const printGatePassBtn = document.getElementById('printGatePassBtn');
        if (printGatePassBtn) {
            const canPrintGp = isGatePassUnlocked(r);
            printGatePassBtn.disabled = !canPrintGp;
            printGatePassBtn.setAttribute('aria-disabled', canPrintGp ? 'false' : 'true');
            printGatePassBtn.title = canPrintGp ? 'Print official Gate Pass' : 'Available after fleet assignment and gate clearance';
        }

        document.getElementById('gatePassModal').style.display = 'flex';
        renderAdminReadOnlyRouteMap(
            document.getElementById('gatePassRouteSection'),
            document.getElementById('gatePassRouteMap'),
            document.getElementById('gatePassRouteMeta'),
            gatePassMapState,
            r,
            false
        );
    }

    async function handleConfirmGatePass() {
        if (!currentGatePassReservationId) return;
        const r = allReservations.find((x) => x.id === currentGatePassReservationId);
        if (r) {
            const stCode = String(r.statusCode || '').toLowerCase();
            if (['en_route', 'in_transit', 'completed', 'cancelled', 'needs_correction'].includes(stCode)) {
                showToast('Cannot confirm Gate Pass: booking is currently ' + window.RoverFormat.formatLabel(stCode) + '.', true);
                return;
            }
            const activeSlots = (r.allocations || []).filter((s) => s.unitStatusCode !== 'cancelled');
            const badUnit = activeSlots.find((s) => s.vehicle && (String(s.vehicle.condition_status || 'operational').toLowerCase() !== 'operational' || ['unavailable', 'in_transit'].includes(String(s.vehicle.availability_status || 'available').toLowerCase())));
            if (badUnit) {
                showToast('Gate Pass blocked: assigned vehicle ' + (badUnit.vehiclePlate || badUnit.vehicleId) + ' is currently unavailable or under PMS Hold.', true);
                return;
            }
            const badDriver = activeSlots.find((s) => s.driver && String(s.driver.duty_status || 'available').toLowerCase() !== 'available');
            if (badDriver) {
                showToast('Gate Pass blocked: assigned driver ' + (badDriver.driverName || badDriver.driverId) + ' is currently unavailable.', true);
                return;
            }
        }
        const btn = document.getElementById('confirmGatePassBtn');
        btn.disabled = true;
        btn.textContent = 'Issuing Gate Pass...';
        try {
            const notes = document.getElementById('gatePassAdminNotes').value.trim();
            const updated = await window.RoverDB.confirmDispatchGatePass({
                reservationId: currentGatePassReservationId,
                dispatchNotes: notes
            });
            const gpRef = getGatePassRef(updated) || ('GP-' + updated.bareDisplayId);
            document.getElementById('gatePassModal').style.display = 'none';
            showToast('Gate Pass ' + gpRef + ' issued for ' + updated.displayId + '.');
            await loadData();
        } catch (err) {
            showToast(window.RoverDB.sanitizeError(err, 'Unable to confirm gate pass.'), true);
        } finally {
            btn.disabled = false;
            btn.textContent = 'Confirm Gate Clearance';
        }
    }

    async function handleRevokeStaging() {
        if (!currentGatePassReservationId) return;
        const r = allReservations.find((x) => x.id === currentGatePassReservationId);
        if (r) {
            const stCode = String(r.statusCode || '').toLowerCase();
            if (['en_route', 'in_transit', 'completed', 'cancelled'].includes(stCode)) {
                showToast('Cannot revoke staging: booking is already ' + window.RoverFormat.formatLabel(stCode) + '.', true);
                return;
            }
            const lockedSlot = (r.allocations || []).some((s) => ['en_route', 'in_transit', 'completed'].includes(String(s.unitStatusCode || '').toLowerCase()));
            if (lockedSlot) {
                showToast('Cannot revoke staging while one or more units are En Route, In Transit, or Completed.', true);
                return;
            }
        }
        const notes = document.getElementById('gatePassAdminNotes').value.trim();
        if (!notes) {
            showToast('Enter revision instructions before returning staging to the Operations Manager.', true);
            return;
        }
        const btn = document.getElementById('rejectGatePassBtn');
        btn.disabled = true;
        try {
            await window.RoverDB.revokeDispatchStaging({
                reservationId: currentGatePassReservationId,
                dispatchNotes: notes
            });
            document.getElementById('gatePassModal').style.display = 'none';
            showToast('Dispatch staging returned to Operations Manager for revision.');
            await loadData();
        } catch (err) {
            showToast(window.RoverDB.sanitizeError(err, 'Unable to return dispatch staging.'), true);
        } finally {
            btn.disabled = false;
        }
    }

    // =========================================================================
    // EXECUTIVE MANUAL MULTI-UNIT DISPATCH (DYNAMIC AVAILABILITY SHADING)
    // =========================================================================
    function populateAdminClientSelect() {
        const sel = document.getElementById('adminManualClientSelect');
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

    let adminManualStartPicker = null;
    let adminManualEndPicker = null;
    let adminManualRoutePicker = null;

    function ensureAdminManualPickers() {
        if (!window.RoverMaps) return;
        if (!adminManualStartPicker) {
            adminManualStartPicker = window.RoverMaps.createSchedulePicker({
                container: document.getElementById('adminManualStartPicker'),
                label: 'Departure Date & Time *',
                minDate: new Date(),
                onChange: () => {
                    const sd = adminManualStartPicker.getDate();
                    if (sd && adminManualEndPicker) {
                        adminManualEndPicker.setMinDate(sd);
                        const ed = adminManualEndPicker.getDate();
                        if (!ed || ed <= sd) {
                            adminManualEndPicker.setDate(new Date(sd.getTime() + 6 * 3600000));
                        }
                    }
                    renderAdminManualRows();
                }
            });
        }
        if (!adminManualEndPicker) {
            adminManualEndPicker = window.RoverMaps.createSchedulePicker({
                container: document.getElementById('adminManualEndPicker'),
                label: 'Return Date & Time *',
                alignRight: true,
                minDate: new Date(),
                onChange: () => renderAdminManualRows()
            });
        }
        if (!adminManualRoutePicker) {
            adminManualRoutePicker = window.RoverMaps.createInteractiveRoutePicker({
                pickupHost: document.getElementById('adminManualOriginHost'),
                pickupInput: document.getElementById('adminManualOriginInput'),
                pickupReadout: document.getElementById('adminManualOriginReadout'),
                destHost: document.getElementById('adminManualDestHost'),
                destInput: document.getElementById('adminManualDestinationInput'),
                destReadout: document.getElementById('adminManualDestReadout'),
                stopsContainer: document.getElementById('adminManualStopsContainer'),
                addStopBtn: document.getElementById('btnAddAdminRouteStop'),
                mapEl: document.getElementById('adminManualRouteMap'),
                distTextEl: document.getElementById('adminManualDistText'),
                durTextEl: document.getElementById('adminManualDurText')
            });
        }
    }

    function getAdminManualWindowIso() {
        const s = adminManualStartPicker ? adminManualStartPicker.getDate() : null;
        const e = adminManualEndPicker ? adminManualEndPicker.getDate() : null;
        if (!s || !e || Number.isNaN(s.getTime()) || Number.isNaN(e.getTime()) || e <= s) {
            return { startIso: null, endIso: null };
        }
        return { startIso: s.toISOString(), endIso: e.toISOString() };
    }

    function updateAdminManualCapacitySummary() {
        const unitsEl = document.getElementById('adminManualTotalUnits');
        const capEl = document.getElementById('adminManualTotalCapacity');
        const count = adminManualRows.length;
        const seats = adminManualRows.reduce((sum, r) => {
            if (!r.vehicleId) return sum;
            const v = allVehicles.find((x) => x.id === r.vehicleId);
            return sum + (v ? Number(v.capacity || 0) : 0);
        }, 0);
        if (unitsEl) unitsEl.textContent = count + (count === 1 ? ' Unit' : ' Units');
        if (capEl) capEl.textContent = seats + (seats === 1 ? ' Seat' : ' Seats');
    }

    function renderAdminManualRows() {
        const container = document.getElementById('adminManualVehicleRows');
        if (!container) return;
        container.textContent = '';

        const win = getAdminManualWindowIso();

        adminManualRows.forEach((row, index) => {
            const line = el('div', 'unit-pair-row');

            const otherVehMap = new Map();
            const otherDrvMap = new Map();
            adminManualRows.forEach((other, oIdx) => {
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
            window.RoverAvailability.populateGroupedSelect(vSel, vEntries, '-- Select Fleet Unit --', row.vehicleId);
            if (!vSel.value && row.vehicleId) adminManualRows[index].vehicleId = '';

            vSel.addEventListener('change', () => {
                adminManualRows[index].vehicleId = vSel.value;
                renderAdminManualRows();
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
            window.RoverAvailability.populateGroupedSelect(dSel, dEntries, '-- Select Licensed Driver --', row.driverId);
            if (!dSel.value && row.driverId) adminManualRows[index].driverId = '';

            dSel.addEventListener('change', () => {
                adminManualRows[index].driverId = dSel.value;
                renderAdminManualRows();
            });

            const rem = el('button', 'btn btn-danger-outline btn-sm', 'Remove');
            rem.type = 'button';
            rem.disabled = adminManualRows.length <= 1;
            rem.addEventListener('click', () => {
                if (adminManualRows.length > 1) {
                    adminManualRows.splice(index, 1);
                    renderAdminManualRows();
                }
            });

            line.appendChild(vSel);
            line.appendChild(dSel);
            line.appendChild(rem);
            container.appendChild(line);
        });
        updateAdminManualCapacitySummary();
    }

    function openAdminManualModal() {
        populateAdminClientSelect();
        ensureAdminManualPickers();

        const rawStart = new Date(Date.now() + 2 * 3600000);
        rawStart.setMinutes(Math.ceil(rawStart.getMinutes() / 10) * 10, 0, 0);
        const defaultEnd = new Date(rawStart.getTime() + 6 * 3600000);

        if (adminManualStartPicker) {
            adminManualStartPicker.setMinDate(new Date());
            adminManualStartPicker.setDate(rawStart);
        }
        if (adminManualEndPicker) {
            adminManualEndPicker.setMinDate(rawStart);
            adminManualEndPicker.setDate(defaultEnd);
        }
        if (adminManualRoutePicker) {
            adminManualRoutePicker.reset();
        }
        const ccEl = document.getElementById('adminManualCostCenterInput');
        if (ccEl) ccEl.value = '';
        document.getElementById('adminManualNotes').value = '';
        const alertBanner = document.getElementById('adminManualAlertBanner');
        alertBanner.style.display = 'none';
        alertBanner.textContent = '';

        adminManualRows = [{ vehicleId: '', driverId: '' }];
        renderAdminManualRows();
        document.getElementById('adminManualDispatchModal').style.display = 'flex';
        if (adminManualRoutePicker) adminManualRoutePicker.open();
    }

    async function handleAdminManualSubmit() {
        const banner = document.getElementById('adminManualAlertBanner');
        const showErr = (msg) => {
            banner.style.display = 'block';
            banner.textContent = msg;
        };

        const clientId = document.getElementById('adminManualClientSelect').value;
        const costCenter = (document.getElementById('adminManualCostCenterInput')?.value || '').trim();
        const routeData = adminManualRoutePicker
            ? adminManualRoutePicker.getRouteData()
            : {
                origin: (document.getElementById('adminManualOriginInput')?.value || '').trim(),
                destination: (document.getElementById('adminManualDestinationInput')?.value || '').trim(),
                pickup_lat: null, pickup_lng: null, destination_lat: null, destination_lng: null,
                estimated_distance_km: null, estimated_duration_text: null, route_stops: []
            };
        const origin = routeData.origin;
        const destination = routeData.destination;
        const startDate = adminManualStartPicker ? adminManualStartPicker.getDate() : null;
        const endDate = adminManualEndPicker ? adminManualEndPicker.getDate() : null;
        const notes = document.getElementById('adminManualNotes').value.trim();

        if (!origin || !destination || !startDate || !endDate) {
            return showErr('Origin, destination, departure time, and return time are required.');
        }
        if (startDate.getTime() < Date.now()) {
            return showErr('Departure date and time cannot be in the past.');
        }
        if (endDate <= startDate) {
            return showErr('Return window must be after the departure window.');
        }
        if (adminManualRows.some((r) => !r.vehicleId || !r.driverId)) {
            return showErr('Select both an available vehicle and driver for every unit row.');
        }

        const vSet = new Set();
        const dSet = new Set();
        for (const r of adminManualRows) {
            if (vSet.has(r.vehicleId)) return showErr('Select a distinct vehicle per unit row.');
            if (dSet.has(r.driverId)) return showErr('Select a distinct driver per unit row.');
            vSet.add(r.vehicleId);
            dSet.add(r.driverId);
        }

        const btn = document.getElementById('submitAdminManualBtn');
        btn.disabled = true;
        btn.textContent = 'Validating...';

        try {
            const conflicts = [];
            await Promise.all(adminManualRows.map(async (row, idx) => {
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
                btn.disabled = false;
                btn.textContent = 'Confirm & Issue Gate Pass';
                return showErr(conflicts.join(' | '));
            }

            const created = await window.RoverDB.createManualDispatch({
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
                rows: adminManualRows,
                dispatchNotes: notes,
                confirmGatePass: true
            });

            document.getElementById('adminManualDispatchModal').style.display = 'none';
            showToast('Executive dispatch ' + created.displayId + ' confirmed with Gate Pass ' + (getGatePassRef(created) || ('GP-' + created.bareDisplayId)) + '.');
            await loadData();
        } catch (err) {
            showErr(window.RoverDB.sanitizeError(err, 'Unable to execute manual dispatch.'));
        } finally {
            btn.disabled = false;
            btn.textContent = 'Confirm & Issue Gate Pass';
        }
    }

    function openTripDetailsModal(reservationId) {
        const r = allReservations.find((x) => x.id === reservationId);
        if (!r || !isGatePassUnlocked(r)) return;
        const gpRef = getGatePassRef(r);

        document.getElementById('tripModalBookingId').textContent = r.displayId;
        const pill = document.getElementById('tripModalStatusPill');
        pill.className = formatBadgeClass(r.statusCode, r.confirmed_at);
        pill.textContent = gpRef && r.statusCode === 'driver_assigned' ? 'Gate Pass Cleared' : window.RoverFormat.formatLabel(r.statusCode);

        document.getElementById('tripModalClientName').textContent = r.client;
        document.getElementById('tripModalClientContact').textContent = r.clientContact || 'Corporate Representative';
        document.getElementById('tripModalRoute').textContent = r.route;
        document.getElementById('tripModalCheckpoints').textContent = 'Primary Corridor: ' + (r.origin || '--') + ' to ' + (r.destination || '--');
        document.getElementById('tripModalPax').textContent = r.totalFleetCapacityLabel || (String(r.totalFleetCapacity || r.estimatedPax || 14) + ' Seats');
        document.getElementById('tripModalVehiclePref').textContent = ' (' + r.unitSummary + ')';
        document.getElementById('tripModalSchedule').textContent = formatWindowDisplay(r.startTime, r.endTime);
        document.getElementById('tripModalDuration').textContent = 'Gate Clearance Status: ' + (gpRef ? 'Confirmed' : window.RoverFormat.formatLabel(r.statusCode));

        document.getElementById('tripModalVehicleModel').textContent = r.vehicleModel || 'Awaiting Unit Assignment';
        document.getElementById('tripModalVehiclePlate').textContent = r.vehiclePlate && r.vehiclePlate !== 'Unassigned'
            ? ('Plate: ' + r.vehiclePlate + ' \u2022 ' + ((r.vehicle && r.vehicle.gpsHub) || 'Manila Port Area'))
            : 'Unassigned';
        document.getElementById('tripModalDriverName').textContent = r.driverName || 'Awaiting Driver Assignment';
        document.getElementById('tripModalDriverLic').textContent = r.driverLicense ? ('License: ' + r.driverLicense) : 'Pending Roster';
        document.getElementById('tripModalDriverDuty').textContent = r.driverId ? 'Rest Period & Shift Audit Cleared' : 'Driver roster pending';

        const list = document.getElementById('tripModalAllocationsList');
        list.textContent = '';
        (r.allocations || []).forEach((slot) => {
            const card = el('div', '');
            card.style.cssText = 'padding:10px 12px;background:#F8FAFC;border:1px solid #E2E8F0;border-radius:6px;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;';
            const left = el('div', '');
            left.appendChild(el('div', '', slot.slotLabel + ': ' + (slot.vehiclePlate !== 'Unassigned' ? slot.vehiclePlate : 'Unassigned') + ' (' + (slot.assignedVariantFullLabel || slot.requestedVariantFullLabel || slot.vehicleModel) + ')')).style.cssText = 'font-weight:600;color:#1E293B;';
            left.appendChild(el('div', 'subtext', 'Driver: ' + (slot.driverName || 'Unassigned')));
            card.appendChild(left);
            card.appendChild(el('span', formatBadgeClass(slot.unitStatusCode), window.RoverFormat.formatLabel(slot.unitStatusCode)));
            list.appendChild(card);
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
        renderAdminReadOnlyRouteMap(
            document.getElementById('tripDetailsRouteSection'),
            document.getElementById('tripDetailsRouteMap'),
            document.getElementById('tripDetailsRouteMeta'),
            tripDetailsMapState,
            r,
            true
        );
    }

    function exportAdminCsv() {
        const rows = getFilteredRows();
        const headers = ['Booking ID', 'Gate Pass', 'Client', 'Route', 'Units Summary', 'Progress', 'Status'];
        const lines = [headers.join(',')];
        rows.forEach((r) => {
            const gpRef = getGatePassRef(r);
            const vals = [
                r.displayId,
                gpRef || 'Pending',
                r.client,
                r.route,
                r.unitSummary,
                r.assignmentProgressText,
                gpRef && r.statusCode === 'driver_assigned' ? 'Gate Pass Cleared' : window.RoverFormat.formatLabel(r.statusCode)
            ].map((v) => '"' + String(v || '').replace(/"/g, '""') + '"');
            lines.push(vals.join(','));
        });
        const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'rover-admin-dispatch-' + new Date().toISOString().slice(0, 10) + '.csv';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }

    function bindEvents() {
        document.querySelectorAll('#adminFilterTabs .filter-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                document.querySelectorAll('#adminFilterTabs .filter-btn').forEach((b) => b.classList.remove('active'));
                btn.classList.add('active');
                activeFilter = btn.getAttribute('data-status') || 'all';
                currentPage = 1;
                renderTable();
            });
        });

        document.getElementById('adminDispatchSearch')?.addEventListener('input', (e) => {
            activeSearch = e.target.value || '';
            currentPage = 1;
            renderTable();
        });
        document.getElementById('adminHubFilter')?.addEventListener('change', (e) => {
            activeHub = e.target.value || 'all';
            currentPage = 1;
            renderTable();
        });

        const gatePassModal = document.getElementById('gatePassModal');
        gatePassModal?.addEventListener('click', (e) => {
            if (e.target === gatePassModal) gatePassModal.style.display = 'none';
        });
        document.getElementById('closeGatePassModalBtn')?.addEventListener('click', () => { document.getElementById('gatePassModal').style.display = 'none'; });
        document.getElementById('dismissGatePassBtn')?.addEventListener('click', () => { document.getElementById('gatePassModal').style.display = 'none'; });
        document.getElementById('confirmGatePassBtn')?.addEventListener('click', handleConfirmGatePass);
        document.getElementById('rejectGatePassBtn')?.addEventListener('click', handleRevokeStaging);
        document.getElementById('printGatePassBtn')?.addEventListener('click', () => {
            const r = allReservations.find((x) => x.id === currentGatePassReservationId);
            if (!r || !isGatePassUnlocked(r)) return;
            document.body.classList.remove('printing-trip-manifest');
            document.body.classList.add('printing-gate-pass');
            const cleanup = () => { document.body.classList.remove('printing-gate-pass'); };
            window.addEventListener('afterprint', cleanup, { once: true });
            window.print();
            window.setTimeout(cleanup, 1000);
        });

        document.getElementById('openAdminManualDispatchBtn')?.addEventListener('click', openAdminManualModal);
        document.getElementById('btnAddAdminVehicleRow')?.addEventListener('click', () => {
            adminManualRows.push({ vehicleId: '', driverId: '' });
            renderAdminManualRows();
        });
        document.getElementById('closeAdminManualBtn')?.addEventListener('click', () => { document.getElementById('adminManualDispatchModal').style.display = 'none'; });
        document.getElementById('cancelAdminManualBtn')?.addEventListener('click', () => { document.getElementById('adminManualDispatchModal').style.display = 'none'; });
        document.getElementById('submitAdminManualBtn')?.addEventListener('click', handleAdminManualSubmit);

        document.getElementById('adminExportCsvBtn')?.addEventListener('click', exportAdminCsv);

        document.getElementById('closeTripDetailsModalBtn')?.addEventListener('click', () => { document.getElementById('tripDetailsModal').style.display = 'none'; });
        document.getElementById('dismissTripDetailsModalBtn')?.addEventListener('click', () => { document.getElementById('tripDetailsModal').style.display = 'none'; });
        document.getElementById('printTripManifestBtn')?.addEventListener('click', () => {
            document.body.classList.remove('printing-gate-pass');
            document.body.classList.add('printing-trip-manifest');
            const cleanup = () => { document.body.classList.remove('printing-trip-manifest'); };
            window.addEventListener('afterprint', cleanup, { once: true });
            window.print();
            window.setTimeout(cleanup, 1000);
        });
    }

    document.addEventListener('DOMContentLoaded', async () => {
        try {
            currentSession = await window.RoverDB.requireAuth(['admin']);
            if (!currentSession) return;
            if (window.RoverProfileSettings) window.RoverProfileSettings.init(currentSession.profile, currentSession.driver);

            updateClock();
            setInterval(updateClock, 30000);
            bindEvents();
            await loadData();
        } catch (err) {
            console.error('[admin-service-orders.js] Init error:', err);
            showToast(window.RoverDB.sanitizeError(err, 'Failed to load dispatch confirmation console.'), true);
        }
    });
})();
