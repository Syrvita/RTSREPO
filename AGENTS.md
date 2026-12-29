# ROVER Enterprise System — Agent Rules (`AGENTS.md`)

Permanent architecture, security, Google Maps, UI, and domain rules for this repository.

## Project & Stack
- **Domain:** ROVER Enterprise System (Philippine corporate commercial van/MPV fleet management).
- **Stack:** Vanilla HTML / CSS / JS Multi-Page Architecture (MPA), Supabase (PostgreSQL, Auth, Storage, RLS), Google Maps Platform.
- **Local Server:** Serve over VS Code Live Server (`http://127.0.0.1:5500` / `http://localhost:5500`). Never test over `file://`.

## Portals, Files & Strict RBAC
- **Auth & Onboarding:** `index.html`, `register.html` (`js/register.js`, `css/auth.css`, `css/register.css`)
- **Client Portal (`client`):** `client.html`, `request-service.html`, `active-bookings.html`, `reservation-details.html` (`js/client-gateway.js`, `js/active-bookings.js`, `js/reservation-details.js`)
- **Manager Portal (`manager`):** `manager.html`, `service-orders.html`, `fleet-registry.html`, `invoicing.html`, `forecasting.html` (`js/manager.js`, `js/service-orders.js`, `js/fleet-registry.js`, `js/invoicing.js`, `js/forecasting.js`)
- **Driver Portal (`driver`):** `driver.html` (`js/driver.js`)
- **Admin Portal (`admin`):** `admin.html`, `admin-service-orders.html`, `billing-review.html`, `users.html` plus shared `manager.html`, `fleet-registry.html`, `forecasting.html` (`js/admin-portal.js`, `js/admin-service-orders.js`, `js/billing-review.js`)
- **Shared Core Modules:** `js/supabase-client.js`, `js/db.js` (exports `window.RoverDB`, `window.RoverFormat`, `window.RoverVehicleCatalog`, `window.RoverAvailability`, `window.RoverPagination`, `window.ROVER_UI`), `js/maps-service.js` (`window.RoverMaps`), `js/profile-settings.js` (`window.RoverProfileSettings`), `css/base.css`.
- **RBAC Guard:** Every authenticated page keeps `<body class="auth-pending">` hidden until `window.RoverDB.requireAuth(allowedRoles)` resolves via server-verified `supabaseClient.auth.getUser()` and `profiles` role/status check.

## Security & Credential Isolation
- **No Hardcoded Keys:** Never commit API keys or any `sb_secret_...` key into tracked files.
- **Git-Ignored Configs (`.gitignore`):** `js/supabase-config.js` (template: `js/supabase-config.example.js`), `js/maps-config.js` (template: `js/maps-config.example.js`), `.env`, `.env.*`.
- **XSS Prevention:** Use `textContent` and DOM APIs for all dynamic rendering. Zero unsafe `innerHTML` with DB/user data.
- **CSP `<meta>` Tags:** Preserve strict Content Security Policy headers on every HTML page:
  - Baseline: `default-src 'self'; script-src 'self' https://cdn.jsdelivr.net; style-src 'self' 'unsafe-inline'; connect-src 'self' https://jppkvfhefxzdegleuajy.supabase.co wss://jppkvfhefxzdegleuajy.supabase.co; img-src 'self' data: blob: https://jppkvfhefxzdegleuajy.supabase.co https://*.supabase.co; object-src 'none'; base-uri 'self';`
  - Map pages also allow: `script-src https://maps.googleapis.com`, `connect-src https://maps.googleapis.com https://routes.googleapis.com https://places.googleapis.com`, `img-src https://maps.gstatic.com https://maps.googleapis.com`, `style-src https://fonts.googleapis.com`, `font-src 'self' https://fonts.gstatic.com data:`.
- **Deployed PostgreSQL RPCs:**
  - `get_schedule_availability` (`js/db.js`)
  - `cancel_client_reservation` (`js/db.js`)
  - `check_vehicle_conflict` (`js/db.js`)
  - `check_driver_conflict` (`js/db.js`)
  - `update_my_profile` (`js/profile-settings.js`)
- **Profile Protection:** All profile updates must call `supabaseClient.rpc('update_my_profile', ...)`. Never permit client-side edits to `role`, `account_status`, `company_name`, or `license_number`.
- **Storage Buckets:**
  - `kyc-docs` (private, 5 MB max, PDF/JPG/PNG)
  - `payment-proofs` (private, 5 MB max, signed URLs)
  - `avatars` (public, 2 MB max, JPG/PNG/WEBP)
  - `vehicle-images` (public, 5 MB max, JPG/PNG/WEBP)

## Google Maps Platform Standard
- **Loader:** Use `google.maps.importLibrary()` exclusively:
  - `maps` (`Map`)
  - `places` (`PlaceAutocompleteElement`)
  - `routes` (`Route.computeRoutes()` + `route.createPolylines()`)
  - `geocoding` (`Geocoder`)
  - `marker` (`AdvancedMarkerElement` / `Marker`)
- **Forbidden Legacy APIs:** Never use `google.maps.DirectionsService`, `google.maps.DirectionsRenderer`, or `google.maps.places.Autocomplete`.
- **Interactivity & Pin Locks:** Enable `gestureHandling: 'greedy'`, `draggable: true`, `scrollwheel: true`, `zoomControl: true`, `fullscreenControl: true`, `mapTypeControl: true`, `streetViewControl: false` on all map previews. Pins are draggable only on client/manual booking pickers; locked (`draggable: false`) on Manager, Admin, and Driver views. Support up to 5 intermediate stops (`route_stops`).

## Enterprise UI & Copy Standards
- **Palette & Surfaces:** Canvas `#F4F6F8`, cards `#FFFFFF` (`1px solid #E2E8F0`), sidebar & modal headers `#2C1E1E`, modal section cards `#F8FAFC` (`1px solid #E2E8F0`). Zero `dashed` or `dotted` borders.
- **Control Sizing & Pagination:** `40px` height for toolbar/modal controls, `34px` for table row actions, `15px` base typography. Enforce strict 10-row numbered pagination via `window.RoverPagination` (`PAGE_SIZE = 10`).
- **Button Semantics:**
  - Primary Confirm / Save: Green (`.btn-success`, `#15803D`, hover `#166534`, white text).
  - Cancel / Reject / Destructive: Red outline (`.btn-danger-outline`, `#DC2626`, hover `#FEF2F2`).
  - Active PMS Hold toggle: Solid Red (`.btn-pms-active`, `#B91C1C`, hover `#991B1B`, white text).
  - Secondary / Utility / Close / Export: `.btn-secondary`. Row workflow actions: `.btn-table-action`.
- **Table Stability:** Keep tables consolidated to 5–6 columns with `table-layout: fixed` where appropriate, fixed-width status pills (e.g., `min-width: 112px`), and fixed-width toggle buttons (e.g., `.btn-pms-toggle` `96px`) to eliminate column shift on state change.
- **Strict Text Hygiene:** Zero emojis, zero raw `snake_case` enums (format via `window.RoverFormat.formatLabel()`), zero `PB-` backlog IDs in visible UI, zero `"Pilot"` strings (use `Driver` / `Assigned Driver`), zero `"Estimated Passengers"` labels (use `Total Fleet Capacity`).

## Domain Rules
- **Philippine Vehicle Catalog (`window.RoverVehicleCatalog` in `js/db.js`):** Cascading **Base Model → Specific Variant** across 5 canonical models (`Toyota HiAce Commuter`, `Nissan NV350 Urvan`, `Hyundai Grand Starex`, `Mitsubishi L300 FB`, `Isuzu Traviz`) with official PH trims, seat capacities, and PHP daily rates.
- **Multi-Unit Allocations:** Reservations map 1-to-many to `reservation_allocations`. Clients edit `submitted`/`needs_correction` slots via `DELETE` + `INSERT`.
- **Schedule Picker:** Custom calendar blocks past dates and today (`today + 1` minimum). Time selectors allow strict 10-minute intervals (`00`–`50`) only.
- **Cancellation Policy:** `submitted`/`needs_correction` cancellable anytime; `confirmed`/`pending_dispatch`/`driver_assigned` require >= 24 hours notice (`cancel_client_reservation` RPC).
- **Fleet Assets:** Structured `installed_features` checkbox array (`Autosweep RFID`, `Easytrip RFID`, `GPS Telemetry Unit`, `Dual-Channel Dashcam`, `Fire Extinguisher & First-Aid Kit`, `Rearview / Parking Camera`) plus `image_url` and `image_transform` (`{ scale, x, y }`, stored via `vehicle-images` bucket).
