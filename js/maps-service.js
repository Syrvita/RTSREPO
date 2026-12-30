/**
 * ROVER FLEET SYSTEMS - SHARED GOOGLE MAPS SERVICE (js/maps-service.js)
 * Uses Maps JavaScript API v=weekly with google.maps.importLibrary() exclusively:
 * - maps (Map)
 * - places (PlaceAutocompleteElement + gmp-select + placePrediction.toPlace + fetchFields)
 * - routes (Route.computeRoutes + createPolylines)
 * - geocoding (Geocoder)
 * - marker (AdvancedMarkerElement when Map ID set, fallback Marker otherwise)
 */
(function (window) {
    'use strict';

    var METRO_MANILA_CENTER = { lat: 14.5995, lng: 120.9842 };
    var loadPromise = null;
    var authFailed = false;

    window.gm_authFailure = function () {
        authFailed = true;
    };

    function getApiKey() {
        return typeof window.ROVER_GOOGLE_MAPS_API_KEY === 'string'
            ? window.ROVER_GOOGLE_MAPS_API_KEY.trim()
            : '';
    }

    function isConfigured() {
        if (authFailed) return false;
        var key = getApiKey();
        if (!key || key.length < 10) return false;
        if (/PASTE_|YOUR_|REPLACE_|PLACEHOLDER/i.test(key)) return false;
        return true;
    }

    function hasValidCoords(lat, lng) {
        if (lat === null || lat === undefined || lat === '') return false;
        if (lng === null || lng === undefined || lng === '') return false;
        var nLat = Number(lat);
        var nLng = Number(lng);
        return Number.isFinite(nLat) && Number.isFinite(nLng) && Math.abs(nLat) <= 90 && Math.abs(nLng) <= 180;
    }

    function toLatLngLiteral(lat, lng) {
        return { lat: Number(lat), lng: Number(lng) };
    }

    function extractLatLng(loc) {
        if (!loc) return null;
        var lat = typeof loc.lat === 'function' ? loc.lat() : loc.lat;
        var lng = typeof loc.lng === 'function' ? loc.lng() : loc.lng;
        if (!hasValidCoords(lat, lng)) return null;
        return { lat: Number(lat), lng: Number(lng) };
    }

    function formatDurationMillis(rawMs) {
        var ms = 0;
        if (typeof rawMs === 'number' && Number.isFinite(rawMs)) {
            ms = rawMs;
        } else if (typeof rawMs === 'string') {
            var trimmed = rawMs.trim();
            if (/^\d+(\.\d+)?s$/i.test(trimmed)) {
                ms = parseFloat(trimmed) * 1000;
            } else {
                ms = parseFloat(trimmed);
            }
        }
        if (!Number.isFinite(ms) || ms <= 0) return '1 min';
        var totalMins = Math.round(ms / 60000);
        if (totalMins < 1) return '< 1 min';
        var hrs = Math.floor(totalMins / 60);
        var mins = totalMins % 60;
        if (hrs === 0) return mins + (mins === 1 ? ' min' : ' mins');
        if (mins === 0) return hrs + (hrs === 1 ? ' hr' : ' hrs');
        return hrs + (hrs === 1 ? ' hr ' : ' hrs ') + mins + (mins === 1 ? ' min' : ' mins');
    }

    function renderFallbackNotice(containerEl, message) {
        if (!containerEl) return;
        containerEl.textContent = '';
        var box = document.createElement('div');
        box.className = 'rover-map-fallback';

        var title = document.createElement('div');
        title.className = 'rover-map-fallback-title';
        title.textContent = 'Map Preview Unavailable';

        var body = document.createElement('div');
        body.className = 'rover-map-fallback-text';
        body.textContent = message || 'Configure a valid Google Maps API key in js/maps-config.js to enable interactive map previews.';

        box.appendChild(title);
        box.appendChild(body);
        containerEl.appendChild(box);
    }

    function load() {
        if (!isConfigured()) {
            return Promise.reject(new Error('Google Maps API key is missing or unconfigured in js/maps-config.js.'));
        }
        if (window.google && window.google.maps && typeof window.google.maps.importLibrary === 'function') {
            return Promise.resolve(window.google.maps);
        }
        if (loadPromise) return loadPromise;

        loadPromise = new Promise(function (resolve, reject) {
            var settled = false;
            var timeoutId = window.setTimeout(function () {
                if (settled) return;
                settled = true;
                loadPromise = null;
                reject(new Error('Google Maps API load timed out.'));
            }, 15000);

            window.__roverGoogleMapsReady = function () {
                if (settled) return;
                window.clearTimeout(timeoutId);
                settled = true;
                if (authFailed || !window.google || !window.google.maps || typeof window.google.maps.importLibrary !== 'function') {
                    loadPromise = null;
                    reject(new Error('Google Maps authentication or library bootstrap failed.'));
                    return;
                }
                resolve(window.google.maps);
            };

            var existingScript = document.getElementById('rover-google-maps-js');
            if (existingScript) return;

            var script = document.createElement('script');
            script.id = 'rover-google-maps-js';
            script.async = true;
            script.defer = true;
            script.src = 'https://maps.googleapis.com/maps/api/js?key=' +
                encodeURIComponent(getApiKey()) +
                '&v=weekly&region=PH&loading=async&callback=__roverGoogleMapsReady';
            script.onerror = function () {
                if (settled) return;
                window.clearTimeout(timeoutId);
                settled = true;
                loadPromise = null;
                reject(new Error('Unable to load Google Maps JavaScript API script.'));
            };
            document.head.appendChild(script);
        });

        return loadPromise;
    }

    async function createMap(containerEl, options) {
        if (!containerEl) throw new Error('Map container element is required.');
        await load();
        var mapsLib = await window.google.maps.importLibrary('maps');
        var MapCtor = mapsLib.Map;
        var opts = Object.assign({
            center: METRO_MANILA_CENTER,
            zoom: 11,
            gestureHandling: 'greedy',
            draggable: true,
            scrollwheel: true,
            disableDoubleClickZoom: false,
            disableDefaultUI: false,
            zoomControl: true,
            fullscreenControl: true,
            mapTypeControl: true,
            streetViewControl: false
        }, options || {});

        if (typeof window.ROVER_GOOGLE_MAPS_MAP_ID === 'string' && window.ROVER_GOOGLE_MAPS_MAP_ID.trim()) {
            opts.mapId = window.ROVER_GOOGLE_MAPS_MAP_ID.trim();
        }

        containerEl.textContent = '';
        return new MapCtor(containerEl, opts);
    }

    function buildPinGlyph(label, colorHex) {
        var pin = document.createElement('div');
        pin.className = 'rover-map-pin-glyph';
        pin.style.backgroundColor = colorHex || '#B91C1C';
        pin.textContent = label || '';
        return pin;
    }

    async function createMarker(map, options) {
        await load();
        var opts = options || {};
        var position = opts.position || METRO_MANILA_CENTER;
        var hasMapId = typeof window.ROVER_GOOGLE_MAPS_MAP_ID === 'string' && window.ROVER_GOOGLE_MAPS_MAP_ID.trim().length > 0;

        if (hasMapId) {
            try {
                var markerLib = await window.google.maps.importLibrary('marker');
                if (markerLib && markerLib.AdvancedMarkerElement) {
                    var advOpts = {
                        map: map,
                        position: position,
                        title: opts.title || '',
                        gmpDraggable: Boolean(opts.draggable)
                    };
                    if (opts.label || opts.color) {
                        advOpts.content = buildPinGlyph(opts.label || '', opts.color || '#B91C1C');
                    }
                    var adv = new markerLib.AdvancedMarkerElement(advOpts);
                    return {
                        raw: adv,
                        isAdvanced: true,
                        getPosition: function () {
                            return extractLatLng(adv.position);
                        },
                        setPosition: function (pos) {
                            adv.position = pos;
                        },
                        setMap: function (targetMap) {
                            adv.map = targetMap;
                        },
                        addClickListener: function (cb) {
                            adv.addListener('gmp-click', cb);
                        },
                        addDragEndListener: function (cb) {
                            adv.addListener('dragend', function () {
                                var p = extractLatLng(adv.position);
                                if (p) cb(p);
                            });
                        }
                    };
                }
            } catch (_advErr) {
                // Fall back cleanly to standard Marker when Map ID / AdvancedMarkerElement is unavailable
            }
        }

        var markerOpts = {
            map: map,
            position: position,
            title: opts.title || '',
            draggable: Boolean(opts.draggable)
        };
        if (opts.label) {
            markerOpts.label = {
                text: String(opts.label),
                color: '#FFFFFF',
                fontWeight: '700',
                fontSize: '12px'
            };
        }
        if (opts.color && window.google.maps.SymbolPath) {
            markerOpts.icon = {
                path: window.google.maps.SymbolPath.CIRCLE,
                scale: opts.scale || 10,
                fillColor: opts.color,
                fillOpacity: 1,
                strokeColor: '#FFFFFF',
                strokeWeight: 2
            };
        }

        var std = new window.google.maps.Marker(markerOpts);
        return {
            raw: std,
            isAdvanced: false,
            getPosition: function () {
                return extractLatLng(std.getPosition());
            },
            setPosition: function (pos) {
                std.setPosition(pos);
            },
            setMap: function (targetMap) {
                std.setMap(targetMap);
            },
            addClickListener: function (cb) {
                std.addListener('click', cb);
            },
            addDragEndListener: function (cb) {
                std.addListener('dragend', function () {
                    var p = extractLatLng(std.getPosition());
                    if (p) cb(p);
                });
            }
        };
    }

    async function createAutocomplete(containerEl, placeholder, onSelect) {
        if (!containerEl) throw new Error('Autocomplete container element is required.');
        await load();
        var placesLib = await window.google.maps.importLibrary('places');
        var PlaceAutocompleteElement = placesLib.PlaceAutocompleteElement;
        if (!PlaceAutocompleteElement) {
            throw new Error('PlaceAutocompleteElement is unavailable in the loaded Places library.');
        }

        var element = new PlaceAutocompleteElement({
            includedRegionCodes: ['ph']
        });
        element.className = 'rover-place-autocomplete';
        if (placeholder) {
            element.setAttribute('placeholder', placeholder);
        }

        containerEl.textContent = '';
        containerEl.appendChild(element);

        element.addEventListener('gmp-select', async function (event) {
            var prediction = event && event.placePrediction;
            if (!prediction || typeof prediction.toPlace !== 'function') return;
            try {
                var place = prediction.toPlace();
                await place.fetchFields({
                    fields: ['displayName', 'formattedAddress', 'location']
                });
                var coords = extractLatLng(place.location);
                if (!coords) return;

                var disp = String(place.displayName || '').trim();
                var formatted = String(place.formattedAddress || '').trim();
                var address = formatted || disp;
                if (disp && formatted && formatted.toLowerCase().indexOf(disp.toLowerCase()) === -1) {
                    address = disp + ', ' + formatted;
                }
                if (typeof onSelect === 'function') {
                    onSelect({
                        address: address,
                        lat: coords.lat,
                        lng: coords.lng
                    });
                }
            } catch (err) {
                if (window.ROVER_UI && typeof window.ROVER_UI.showToast === 'function') {
                    window.ROVER_UI.showToast('Unable to retrieve selected place coordinates. Adjust pin on the map if needed.', 'error');
                }
            }
        });

        return element;
    }

    async function reverseGeocode(lat, lng) {
        if (!hasValidCoords(lat, lng)) return '';
        await load();
        var geocodingLib = await window.google.maps.importLibrary('geocoding');
        var GeocoderCtor = geocodingLib.Geocoder;
        var geocoder = new GeocoderCtor();
        var latLng = toLatLngLiteral(lat, lng);
        try {
            var response = await geocoder.geocode({
                location: latLng,
                region: 'PH'
            });
            var results = response && response.results;
            if (Array.isArray(results) && results.length > 0 && results[0].formatted_address) {
                return results[0].formatted_address;
            }
        } catch (_err) {
            // Fall back to formatted coordinates below
        }
        return latLng.lat.toFixed(5) + ', ' + latLng.lng.toFixed(5);
    }

    async function computeAndDrawRoute(map, existingPolylines, originLatLng, destLatLng, intermediateLatLngs) {
        if (Array.isArray(existingPolylines)) {
            existingPolylines.forEach(function (poly) {
                if (poly && typeof poly.setMap === 'function') {
                    poly.setMap(null);
                }
            });
        }

        var originCoords = extractLatLng(originLatLng);
        var destCoords = extractLatLng(destLatLng);
        if (!map || !originCoords || !destCoords) {
            return { polylines: [], distanceKm: null, durationText: null };
        }

        var validIntermediates = Array.isArray(intermediateLatLngs)
            ? intermediateLatLngs.map(extractLatLng).filter(Boolean)
            : [];

        await load();
        var routesLib = await window.google.maps.importLibrary('routes');
        var coreLib = await window.google.maps.importLibrary('core');
        var RouteCls = routesLib.Route;
        var LatLngBounds = (coreLib && coreLib.LatLngBounds) || window.google.maps.LatLngBounds;

        var request = {
            origin: originCoords,
            destination: destCoords,
            travelMode: 'DRIVING',
            fields: ['path', 'distanceMeters', 'durationMillis']
        };
        if (validIntermediates.length > 0) {
            request.intermediates = validIntermediates.map(function (pt) {
                return { location: pt };
            });
        }

        var result = await RouteCls.computeRoutes(request);
        var routeList = result && result.routes;
        if (!Array.isArray(routeList) || routeList.length === 0) {
            return { polylines: [], distanceKm: null, durationText: null };
        }

        var primaryRoute = routeList[0];
        var polylines = [];
        try {
            polylines = primaryRoute.createPolylines({
                polylineOptions: {
                    strokeColor: '#B91C1C',
                    strokeOpacity: 0.9,
                    strokeWeight: 5
                }
            }) || [];
        } catch (_optErr) {
            polylines = primaryRoute.createPolylines() || [];
        }

        var bounds = new LatLngBounds();
        bounds.extend(originCoords);
        validIntermediates.forEach(function (pt) {
            bounds.extend(pt);
        });
        bounds.extend(destCoords);

        polylines.forEach(function (poly) {
            if (!poly) return;
            poly.setMap(map);
            var path = typeof poly.getPath === 'function' ? poly.getPath() : null;
            if (path && typeof path.forEach === 'function') {
                path.forEach(function (pt) {
                    bounds.extend(pt);
                });
            }
        });

        if (typeof map.fitBounds === 'function') {
            map.fitBounds(bounds, 40);
        }

        var distanceKm = Number.isFinite(Number(primaryRoute.distanceMeters))
            ? Math.round((Number(primaryRoute.distanceMeters) / 1000) * 10) / 10
            : null;
        var durationText = primaryRoute.durationMillis !== undefined && primaryRoute.durationMillis !== null
            ? formatDurationMillis(primaryRoute.durationMillis)
            : null;

        return {
            polylines: polylines,
            distanceKm: distanceKm,
            durationText: durationText
        };
    }

    function buildGoogleMapsDirectionsUrl(originLat, originLng, destLat, destLng, originFallback, destFallback, stops) {
        var originParam = hasValidCoords(originLat, originLng)
            ? (Number(originLat) + ',' + Number(originLng))
            : String(originFallback || 'Metro Manila').trim();
        var destParam = hasValidCoords(destLat, destLng)
            ? (Number(destLat) + ',' + Number(destLng))
            : String(destFallback || 'Metro Manila').trim();

        var url = 'https://www.google.com/maps/dir/?api=1&origin=' +
            encodeURIComponent(originParam) +
            '&destination=' +
            encodeURIComponent(destParam) +
            '&travelmode=driving';

        if (Array.isArray(stops) && stops.length > 0) {
            var wpParts = stops.map(function (st) {
                if (!st) return '';
                if (hasValidCoords(st.lat, st.lng)) {
                    return Number(st.lat) + ',' + Number(st.lng);
                }
                return String(st.address || '').trim();
            }).filter(Boolean);
            if (wpParts.length > 0) {
                url += '&waypoints=' + encodeURIComponent(wpParts.join('|'));
            }
        }
        return url;
    }

    function pad2(n) {
        return (n < 10 ? '0' : '') + n;
    }

    function formatHumanShortDate(dateObj) {
        if (!dateObj || Number.isNaN(dateObj.getTime())) return 'Select date';
        return dateObj.toLocaleDateString('en-PH', {
            weekday: 'short',
            month: 'short',
            day: 'numeric',
            year: 'numeric'
        });
    }

    function startOfLocalDay(dt) {
        var d = dt ? new Date(dt) : new Date();
        return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
    }

    function createSchedulePicker(cfg) {
        var container = cfg && cfg.container;
        if (!container) return null;
        var labelText = (cfg && cfg.label) || 'Date & Time';
        var alignRight = Boolean(cfg && cfg.alignRight);
        var minDate = startOfLocalDay((cfg && cfg.minDate) || new Date());
        var onChange = cfg && typeof cfg.onChange === 'function' ? cfg.onChange : null;

        var selectedDate = null;
        var viewYear = minDate.getFullYear();
        var viewMonth = minDate.getMonth();
        var isOpen = false;

        container.textContent = '';
        container.className = 'schedule-composite-group';

        var lbl = document.createElement('label');
        lbl.className = 'modal-label';
        if (/\*\s*$/.test(labelText)) {
            lbl.textContent = labelText.replace(/\s*\*\s*$/, ' ');
            var starSpan = document.createElement('span');
            starSpan.className = 'required-asterisk';
            starSpan.setAttribute('aria-hidden', 'true');
            starSpan.textContent = '*';
            lbl.appendChild(starSpan);
        } else {
            lbl.textContent = labelText;
        }
        container.appendChild(lbl);

        var trig = document.createElement('button');
        trig.type = 'button';
        trig.className = 'date-trigger-btn';
        trig.setAttribute('aria-expanded', 'false');
        var trigSpan = document.createElement('span');
        trigSpan.textContent = 'Select date';
        var svgNs = 'http://www.w3.org/2000/svg';
        var calSvg = document.createElementNS(svgNs, 'svg');
        calSvg.setAttribute('width', '16');
        calSvg.setAttribute('height', '16');
        calSvg.setAttribute('viewBox', '0 0 24 24');
        calSvg.setAttribute('fill', 'none');
        calSvg.setAttribute('stroke', '#64748B');
        calSvg.setAttribute('stroke-width', '2');
        calSvg.setAttribute('stroke-linecap', 'round');
        calSvg.setAttribute('stroke-linejoin', 'round');
        var rect = document.createElementNS(svgNs, 'rect');
        rect.setAttribute('x', '3'); rect.setAttribute('y', '4'); rect.setAttribute('width', '18'); rect.setAttribute('height', '18'); rect.setAttribute('rx', '2');
        var l1 = document.createElementNS(svgNs, 'line'); l1.setAttribute('x1', '16'); l1.setAttribute('y1', '2'); l1.setAttribute('x2', '16'); l1.setAttribute('y2', '6');
        var l2 = document.createElementNS(svgNs, 'line'); l2.setAttribute('x1', '8'); l2.setAttribute('y1', '2'); l2.setAttribute('x2', '8'); l2.setAttribute('y2', '6');
        var l3 = document.createElementNS(svgNs, 'line'); l3.setAttribute('x1', '3'); l3.setAttribute('y1', '10'); l3.setAttribute('x2', '21'); l3.setAttribute('y2', '10');
        calSvg.appendChild(rect); calSvg.appendChild(l1); calSvg.appendChild(l2); calSvg.appendChild(l3);
        trig.appendChild(trigSpan);
        trig.appendChild(calSvg);
        container.appendChild(trig);

        var pop = document.createElement('div');
        pop.className = 'rover-cal-popover' + (alignRight ? ' cal-align-right' : '');
        pop.style.display = 'none';
        container.appendChild(pop);

        var timeRow = document.createElement('div');
        timeRow.className = 'time-select-row';
        var hSel = document.createElement('select');
        hSel.className = 'modal-input';
        for (var h = 1; h <= 12; h++) {
            var hOpt = document.createElement('option');
            hOpt.value = pad2(h);
            hOpt.textContent = pad2(h);
            hSel.appendChild(hOpt);
        }
        var mSel = document.createElement('select');
        mSel.className = 'modal-input';
        ['00', '10', '20', '30', '40', '50'].forEach(function (mv) {
            var mOpt = document.createElement('option');
            mOpt.value = mv;
            mOpt.textContent = mv;
            mSel.appendChild(mOpt);
        });
        var pSel = document.createElement('select');
        pSel.className = 'modal-input';
        ['AM', 'PM'].forEach(function (pv) {
            var pOpt = document.createElement('option');
            pOpt.value = pv;
            pOpt.textContent = pv;
            pSel.appendChild(pOpt);
        });
        timeRow.appendChild(hSel);
        timeRow.appendChild(mSel);
        timeRow.appendChild(pSel);
        container.appendChild(timeRow);

        function close() {
            isOpen = false;
            pop.style.display = 'none';
            trig.setAttribute('aria-expanded', 'false');
        }

        function renderCal() {
            pop.textContent = '';
            if (viewYear < minDate.getFullYear() || (viewYear === minDate.getFullYear() && viewMonth < minDate.getMonth())) {
                viewYear = minDate.getFullYear();
                viewMonth = minDate.getMonth();
            }

            var header = document.createElement('div');
            header.className = 'rover-cal-header';
            var canPrev = viewYear > minDate.getFullYear() || (viewYear === minDate.getFullYear() && viewMonth > minDate.getMonth());
            var prevBtn = document.createElement('button');
            prevBtn.type = 'button';
            prevBtn.className = 'rover-cal-nav-btn';
            prevBtn.textContent = '\u2039';
            prevBtn.disabled = !canPrev;
            prevBtn.addEventListener('click', function (e) {
                e.stopPropagation();
                if (!canPrev) return;
                viewMonth -= 1;
                if (viewMonth < 0) { viewMonth = 11; viewYear -= 1; }
                renderCal();
            });
            var mLbl = document.createElement('div');
            mLbl.className = 'rover-cal-month-label';
            mLbl.textContent = new Date(viewYear, viewMonth, 1).toLocaleDateString('en-PH', { month: 'long', year: 'numeric' });
            var nextBtn = document.createElement('button');
            nextBtn.type = 'button';
            nextBtn.className = 'rover-cal-nav-btn';
            nextBtn.textContent = '\u203A';
            nextBtn.addEventListener('click', function (e) {
                e.stopPropagation();
                viewMonth += 1;
                if (viewMonth > 11) { viewMonth = 0; viewYear += 1; }
                renderCal();
            });
            header.appendChild(prevBtn);
            header.appendChild(mLbl);
            header.appendChild(nextBtn);
            pop.appendChild(header);

            var wdRow = document.createElement('div');
            wdRow.className = 'rover-cal-weekdays';
            ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].forEach(function (w) {
                var sp = document.createElement('span');
                sp.textContent = w;
                wdRow.appendChild(sp);
            });
            pop.appendChild(wdRow);

            var grid = document.createElement('div');
            grid.className = 'rover-cal-grid';
            var firstDow = new Date(viewYear, viewMonth, 1).getDay();
            for (var b = 0; b < firstDow; b++) {
                var emp = document.createElement('div');
                emp.className = 'rover-cal-empty';
                grid.appendChild(emp);
            }
            var days = new Date(viewYear, viewMonth + 1, 0).getDate();
            var selKey = selectedDate ? (selectedDate.getFullYear() + '-' + pad2(selectedDate.getMonth() + 1) + '-' + pad2(selectedDate.getDate())) : '';
            for (var day = 1; day <= days; day++) {
                (function (dNum) {
                    var cellDt = new Date(viewYear, viewMonth, dNum, 0, 0, 0, 0);
                    var key = cellDt.getFullYear() + '-' + pad2(cellDt.getMonth() + 1) + '-' + pad2(cellDt.getDate());
                    var disabled = cellDt.getTime() < minDate.getTime();
                    var btn = document.createElement('button');
                    btn.type = 'button';
                    btn.className = 'rover-cal-day' + (disabled ? ' is-disabled' : '') + (!disabled && key === selKey ? ' is-selected' : '');
                    btn.textContent = String(dNum);
                    if (disabled) {
                        btn.disabled = true;
                    } else {
                        btn.addEventListener('click', function (e) {
                            e.stopPropagation();
                            selectedDate = cellDt;
                            trigSpan.textContent = formatHumanShortDate(selectedDate);
                            close();
                            if (onChange) onChange();
                        });
                    }
                    grid.appendChild(btn);
                })(day);
            }
            pop.appendChild(grid);
        }

        trig.addEventListener('click', function (e) {
            e.stopPropagation();
            if (isOpen) {
                close();
            } else {
                isOpen = true;
                renderCal();
                pop.style.display = 'block';
                trig.setAttribute('aria-expanded', 'true');
            }
        });
        document.addEventListener('click', function (e) {
            if (isOpen && (!e.target || !container.contains(e.target))) close();
        });
        document.addEventListener('keydown', function (e) {
            if (e.key === 'Escape' && isOpen) close();
        });

        [hSel, mSel, pSel].forEach(function (sel) {
            sel.addEventListener('change', function () {
                if (onChange) onChange();
            });
        });

        function getDate() {
            if (!selectedDate) return null;
            var h12 = parseInt(hSel.value, 10);
            var min = parseInt(mSel.value, 10);
            var period = pSel.value;
            var h24 = h12 % 12;
            if (period === 'PM') h24 += 12;
            return new Date(selectedDate.getFullYear(), selectedDate.getMonth(), selectedDate.getDate(), h24, min, 0, 0);
        }

        return {
            setDate: function (dt) {
                var d = dt ? new Date(dt) : null;
                if (!d || Number.isNaN(d.getTime())) return;
                selectedDate = startOfLocalDay(d);
                viewYear = selectedDate.getFullYear();
                viewMonth = selectedDate.getMonth();
                trigSpan.textContent = formatHumanShortDate(selectedDate);
                var rawH = d.getHours();
                pSel.value = rawH >= 12 ? 'PM' : 'AM';
                var h12 = rawH % 12;
                if (h12 === 0) h12 = 12;
                hSel.value = pad2(h12);
                mSel.value = pad2(Math.floor(d.getMinutes() / 10) * 10);
            },
            setMinDate: function (dt) {
                minDate = startOfLocalDay(dt || new Date());
                if (selectedDate && selectedDate.getTime() < minDate.getTime()) {
                    selectedDate = new Date(minDate.getTime());
                    viewYear = selectedDate.getFullYear();
                    viewMonth = selectedDate.getMonth();
                    trigSpan.textContent = formatHumanShortDate(selectedDate);
                }
            },
            getDate: getDate,
            getIso: function () {
                var d = getDate();
                return d ? d.toISOString() : null;
            },
            close: close
        };
    }

    function createInteractiveRoutePicker(cfg) {
        var pickupHost = cfg.pickupHost;
        var pickupInput = cfg.pickupInput;
        var pickupReadout = cfg.pickupReadout;
        var destHost = cfg.destHost;
        var destInput = cfg.destInput;
        var destReadout = cfg.destReadout;
        var stopsContainer = cfg.stopsContainer;
        var addStopBtn = cfg.addStopBtn;
        var mapEl = cfg.mapEl;
        var distTextEl = cfg.distTextEl;
        var durTextEl = cfg.durTextEl;

        var MAX_STOPS = 5;
        var routeState = {
            pickupLat: null,
            pickupLng: null,
            destinationLat: null,
            destinationLng: null,
            estimatedDistanceKm: null,
            estimatedDurationText: null
        };
        var stops = [];
        var map = null;
        var pickupMarker = null;
        var destMarker = null;
        var polylines = [];
        var widgetsReady = false;
        var initializing = false;

        function updateSummary(dKm, dTxt) {
            routeState.estimatedDistanceKm = (dKm !== null && dKm !== undefined && Number.isFinite(Number(dKm))) ? Number(dKm) : null;
            routeState.estimatedDurationText = dTxt ? String(dTxt).trim() : null;
            if (distTextEl) distTextEl.textContent = routeState.estimatedDistanceKm !== null ? (routeState.estimatedDistanceKm.toFixed(1) + ' km') : '-- km';
            if (durTextEl) durTextEl.textContent = routeState.estimatedDurationText || '--';
        }

        function syncReadout(elNode, text) {
            if (!elNode) return;
            var clean = String(text || '').trim();
            if (widgetsReady && clean) {
                elNode.textContent = 'Selected: ' + clean;
                elNode.style.display = 'block';
            } else {
                elNode.textContent = '';
                elNode.style.display = 'none';
            }
        }

        function clearVisuals() {
            if (pickupMarker) { pickupMarker.setMap(null); pickupMarker = null; }
            if (destMarker) { destMarker.setMap(null); destMarker = null; }
            stops.forEach(function (st) {
                if (st.marker) { st.marker.setMap(null); st.marker = null; }
            });
            polylines.forEach(function (p) { if (p && typeof p.setMap === 'function') p.setMap(null); });
            polylines = [];
        }

        function syncStopsUi() {
            stops.forEach(function (st, idx) {
                var num = String(idx + 1);
                if (st.badgeEl) st.badgeEl.textContent = num;
                if (st.inputEl) st.inputEl.placeholder = 'Stop ' + num + ' address...';
                if (st.readoutEl) {
                    if (widgetsReady && st.address) {
                        st.readoutEl.textContent = 'Stop ' + num + ': ' + st.address;
                        st.readoutEl.style.display = 'block';
                    } else {
                        st.readoutEl.textContent = '';
                        st.readoutEl.style.display = 'none';
                    }
                }
            });
            if (addStopBtn) addStopBtn.disabled = stops.length >= MAX_STOPS;
        }

        async function placeOrMovePin(which, lat, lng) {
            if (!map || !hasValidCoords(lat, lng)) return;
            var isPickup = which === 'pickup';
            var pos = { lat: Number(lat), lng: Number(lng) };
            var existing = isPickup ? pickupMarker : destMarker;
            if (existing) {
                existing.setPosition(pos);
                existing.setMap(map);
                return;
            }
            var mw = await createMarker(map, {
                position: pos,
                title: isPickup ? 'Pickup Location (A)' : 'Destination (B)',
                label: isPickup ? 'A' : 'B',
                color: isPickup ? '#15803D' : '#B91C1C',
                draggable: true
            });
            mw.addDragEndListener(async function (np) {
                if (!np) return;
                if (isPickup) { routeState.pickupLat = np.lat; routeState.pickupLng = np.lng; }
                else { routeState.destinationLat = np.lat; routeState.destinationLng = np.lng; }
                var addr = await reverseGeocode(np.lat, np.lng);
                if (addr) {
                    if (isPickup && pickupInput) pickupInput.value = addr;
                    if (!isPickup && destInput) destInput.value = addr;
                    syncReadout(isPickup ? pickupReadout : destReadout, addr);
                }
                await refreshRoute(false);
            });
            if (isPickup) pickupMarker = mw;
            else destMarker = mw;
        }

        async function placeOrMoveStopPin(st, idx) {
            if (!map || !hasValidCoords(st.lat, st.lng)) return;
            var pos = { lat: Number(st.lat), lng: Number(st.lng) };
            if (st.marker) {
                st.marker.setPosition(pos);
                st.marker.setMap(map);
                return;
            }
            var mw = await createMarker(map, {
                position: pos,
                title: 'Stop ' + (idx + 1),
                label: String(idx + 1),
                color: '#0284C7',
                draggable: true
            });
            mw.addDragEndListener(async function (np) {
                if (!np) return;
                st.lat = np.lat;
                st.lng = np.lng;
                var addr = await reverseGeocode(np.lat, np.lng);
                if (addr) {
                    st.address = addr;
                    if (st.inputEl) st.inputEl.value = addr;
                    syncStopsUi();
                }
                await refreshRoute(false);
            });
            st.marker = mw;
        }

        async function refreshRoute(recenterIfSingle) {
            if (!map) return;
            var hasP = hasValidCoords(routeState.pickupLat, routeState.pickupLng);
            var hasD = hasValidCoords(routeState.destinationLat, routeState.destinationLng);
            if (hasP) await placeOrMovePin('pickup', routeState.pickupLat, routeState.pickupLng);
            if (hasD) await placeOrMovePin('destination', routeState.destinationLat, routeState.destinationLng);

            var stopCoords = [];
            for (var i = 0; i < stops.length; i++) {
                if (hasValidCoords(stops[i].lat, stops[i].lng)) {
                    await placeOrMoveStopPin(stops[i], i);
                    stopCoords.push({ lat: Number(stops[i].lat), lng: Number(stops[i].lng) });
                } else if (stops[i].marker) {
                    stops[i].marker.setMap(null);
                    stops[i].marker = null;
                }
            }

            if (hasP && hasD) {
                try {
                    var res = await computeAndDrawRoute(
                        map,
                        polylines,
                        { lat: routeState.pickupLat, lng: routeState.pickupLng },
                        { lat: routeState.destinationLat, lng: routeState.destinationLng },
                        stopCoords
                    );
                    polylines = res.polylines || [];
                    updateSummary(res.distanceKm, res.durationText);
                } catch (_err) {
                    updateSummary(routeState.estimatedDistanceKm, routeState.estimatedDurationText);
                }
            } else {
                polylines.forEach(function (p) { if (p && typeof p.setMap === 'function') p.setMap(null); });
                polylines = [];
                updateSummary(null, null);
                if (recenterIfSingle) {
                    if (hasP) { map.setCenter({ lat: routeState.pickupLat, lng: routeState.pickupLng }); map.setZoom(14); }
                    else if (hasD) { map.setCenter({ lat: routeState.destinationLat, lng: routeState.destinationLng }); map.setZoom(14); }
                    else { map.setCenter(METRO_MANILA_CENTER); map.setZoom(11); }
                }
            }
        }

        async function mountStopAutocomplete(st, idx) {
            if (!widgetsReady || !st.hostEl || st.mounted) return;
            st.mounted = true;
            try {
                await createAutocomplete(st.hostEl, 'Search Philippine stop ' + (idx + 1) + ' address...', function (sel) {
                    st.address = sel.address;
                    st.lat = sel.lat;
                    st.lng = sel.lng;
                    if (st.inputEl) st.inputEl.value = sel.address;
                    syncStopsUi();
                    refreshRoute(true);
                });
                st.hostEl.style.display = 'block';
                if (st.inputEl) st.inputEl.style.display = 'none';
                syncStopsUi();
            } catch (_e) {
                st.mounted = false;
                st.hostEl.style.display = 'none';
                if (st.inputEl) st.inputEl.style.display = '';
            }
        }

        function addStopRow() {
            if (!stopsContainer || stops.length >= MAX_STOPS) return;
            var st = { address: '', lat: null, lng: null, marker: null, mounted: false, badgeEl: null, hostEl: null, inputEl: null, readoutEl: null };
            var row = document.createElement('div');
            row.className = 'rover-stop-row';
            var badge = document.createElement('span');
            badge.className = 'rover-stop-badge';
            var col = document.createElement('div');
            col.className = 'rover-stop-input-col';
            var host = document.createElement('div');
            host.className = 'rover-autocomplete-host';
            host.style.display = 'none';
            var input = document.createElement('input');
            input.type = 'text';
            input.className = 'modal-input';
            input.addEventListener('input', function () { st.address = input.value.trim(); });
            var readout = document.createElement('div');
            readout.className = 'rover-selected-address';
            readout.style.display = 'none';
            col.appendChild(host); col.appendChild(input); col.appendChild(readout);

            var rmBtn = document.createElement('button');
            rmBtn.type = 'button';
            rmBtn.className = 'btn btn-danger-outline btn-sm';
            rmBtn.textContent = 'Remove';
            rmBtn.addEventListener('click', function () {
                if (st.marker) st.marker.setMap(null);
                var idx = stops.indexOf(st);
                if (idx !== -1) stops.splice(idx, 1);
                row.remove();
                clearVisuals();
                syncStopsUi();
                refreshRoute(false);
            });
            row.appendChild(badge); row.appendChild(col); row.appendChild(rmBtn);
            stopsContainer.appendChild(row);
            st.badgeEl = badge; st.hostEl = host; st.inputEl = input; st.readoutEl = readout;
            stops.push(st);
            syncStopsUi();
            if (widgetsReady) mountStopAutocomplete(st, stops.length - 1);
        }

        if (addStopBtn) {
            addStopBtn.addEventListener('click', addStopRow);
        }

        async function open() {
            if (!mapEl) return;
            if (widgetsReady && map) {
                if (window.google && window.google.maps && window.google.maps.event) {
                    window.google.maps.event.trigger(map, 'resize');
                }
                return;
            }
            if (initializing) return;
            initializing = true;
            try {
                if (!isConfigured()) {
                    renderFallbackNotice(mapEl, 'Google Maps API key not configured. Enter Pickup and Destination addresses directly above.');
                    return;
                }
                map = await createMap(mapEl, { center: METRO_MANILA_CENTER, zoom: 11 });
                if (pickupHost && destHost) {
                    await Promise.all([
                        createAutocomplete(pickupHost, 'Search Philippine pickup address...', function (sel) {
                            if (pickupInput) pickupInput.value = sel.address;
                            routeState.pickupLat = sel.lat;
                            routeState.pickupLng = sel.lng;
                            syncReadout(pickupReadout, sel.address);
                            refreshRoute(true);
                        }),
                        createAutocomplete(destHost, 'Search Philippine destination address...', function (sel) {
                            if (destInput) destInput.value = sel.address;
                            routeState.destinationLat = sel.lat;
                            routeState.destinationLng = sel.lng;
                            syncReadout(destReadout, sel.address);
                            refreshRoute(true);
                        })
                    ]);
                    pickupHost.style.display = 'block';
                    destHost.style.display = 'block';
                    if (pickupInput) pickupInput.style.display = 'none';
                    if (destInput) destInput.style.display = 'none';
                    widgetsReady = true;
                    syncReadout(pickupReadout, pickupInput ? pickupInput.value : '');
                    syncReadout(destReadout, destInput ? destInput.value : '');
                    await Promise.all(stops.map(function (st, idx) { return mountStopAutocomplete(st, idx); }));
                }
            } catch (_err) {
                widgetsReady = false;
                map = null;
                if (pickupHost) pickupHost.style.display = 'none';
                if (destHost) destHost.style.display = 'none';
                if (pickupInput) pickupInput.style.display = '';
                if (destInput) destInput.style.display = '';
                renderFallbackNotice(mapEl, 'Interactive map preview is temporarily unavailable. Enter addresses directly above.');
            } finally {
                initializing = false;
            }
        }

        function reset() {
            clearVisuals();
            stops.forEach(function (st) { if (st.marker) st.marker.setMap(null); });
            stops = [];
            if (stopsContainer) stopsContainer.textContent = '';
            syncStopsUi();
            routeState = { pickupLat: null, pickupLng: null, destinationLat: null, destinationLng: null, estimatedDistanceKm: null, estimatedDurationText: null };
            updateSummary(null, null);
            if (pickupInput) pickupInput.value = '';
            if (destInput) destInput.value = '';
            syncReadout(pickupReadout, '');
            syncReadout(destReadout, '');
            if (map) {
                map.setCenter(METRO_MANILA_CENTER);
                map.setZoom(11);
            }
        }

        function getRouteData() {
            return {
                origin: pickupInput ? pickupInput.value.trim() : '',
                destination: destInput ? destInput.value.trim() : '',
                pickup_lat: routeState.pickupLat,
                pickup_lng: routeState.pickupLng,
                destination_lat: routeState.destinationLat,
                destination_lng: routeState.destinationLng,
                estimated_distance_km: routeState.estimatedDistanceKm,
                estimated_duration_text: routeState.estimatedDurationText,
                route_stops: stops.map(function (st) {
                    var addr = (st.inputEl && st.inputEl.value.trim()) || st.address || '';
                    var hasC = hasValidCoords(st.lat, st.lng);
                    if (!addr && !hasC) return null;
                    return { address: addr, lat: hasC ? Number(st.lat) : null, lng: hasC ? Number(st.lng) : null };
                }).filter(Boolean)
            };
        }

        return { open: open, reset: reset, getRouteData: getRouteData };
    }

    window.RoverMaps = {
        METRO_MANILA_CENTER: METRO_MANILA_CENTER,
        isConfigured: isConfigured,
        hasValidCoords: hasValidCoords,
        load: load,
        renderFallbackNotice: renderFallbackNotice,
        formatDurationMillis: formatDurationMillis,
        createMap: createMap,
        createMarker: createMarker,
        createAutocomplete: createAutocomplete,
        reverseGeocode: reverseGeocode,
        computeAndDrawRoute: computeAndDrawRoute,
        buildGoogleMapsDirectionsUrl: buildGoogleMapsDirectionsUrl,
        createSchedulePicker: createSchedulePicker,
        createInteractiveRoutePicker: createInteractiveRoutePicker
    };
})(window);
