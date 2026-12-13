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
            streetViewControl: false,
            mapTypeControl: false,
            fullscreenControl: false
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
        buildGoogleMapsDirectionsUrl: buildGoogleMapsDirectionsUrl
    };
})(window);
