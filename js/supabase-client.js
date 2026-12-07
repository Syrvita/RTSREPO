/**
 * ROVER FLEET SYSTEMS - SUPABASE CLIENT INITIALIZER (js/supabase-client.js)
 * Reads configuration exclusively from window.ROVER_CONFIG (git-ignored js/supabase-config.js).
 * Zero hardcoded API keys or secrets.
 */

(function () {
    "use strict";

    function showSetupErrorBanner(message) {
        if (typeof document === "undefined") return;
        var render = function () {
            if (!document.body || document.getElementById("roverConfigErrorBanner")) return;
            var banner = document.createElement("div");
            banner.id = "roverConfigErrorBanner";
            banner.setAttribute("role", "alert");
            banner.style.cssText = [
                "position: fixed",
                "top: 16px",
                "left: 50%",
                "transform: translateX(-50%)",
                "max-width: 680px",
                "width: calc(100% - 32px)",
                "z-index: 99999",
                "background: #2C1E1E",
                "color: #FFFFFF",
                "border-left: 4px solid #D32F2F",
                "border-radius: 6px",
                "padding: 14px 18px",
                "font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
                "font-size: 13px",
                "line-height: 1.5",
                "box-shadow: 0 12px 28px rgba(0, 0, 0, 0.28)"
            ].join("; ");

            var title = document.createElement("div");
            title.style.cssText = "font-weight: 700; color: #FECACA; margin-bottom: 4px;";
            title.textContent = "ROVER System Configuration Required";

            var body = document.createElement("div");
            body.textContent = message;

            banner.appendChild(title);
            banner.appendChild(body);
            document.body.classList.remove("auth-pending");
            document.body.appendChild(banner);
        };

        if (document.body) {
            render();
        } else if (typeof document.addEventListener === "function") {
            document.addEventListener("DOMContentLoaded", render);
        }
    }

    var config = typeof window !== "undefined" ? window.ROVER_CONFIG : null;
    var supabaseUrl = config && typeof config.SUPABASE_URL === "string" ? config.SUPABASE_URL.trim() : "";
    var publishableKey = config && typeof config.SUPABASE_PUBLISHABLE_KEY === "string" ? config.SUPABASE_PUBLISHABLE_KEY.trim() : "";

    if (
        !supabaseUrl ||
        !publishableKey ||
        supabaseUrl.indexOf("YOUR_") !== -1 ||
        publishableKey.indexOf("PASTE_FULL_") !== -1 ||
        publishableKey.indexOf("YOUR_") !== -1
    ) {
        var cfgMsg = "Missing or placeholder Supabase client configuration. Copy js/supabase-config.example.js to js/supabase-config.js and set your project SUPABASE_PUBLISHABLE_KEY.";
        showSetupErrorBanner(cfgMsg);
        throw new Error(cfgMsg);
    }

    if (typeof window === "undefined" || !window.supabase || typeof window.supabase.createClient !== "function") {
        var sdkMsg = "Supabase JS v2 SDK failed to load. Check network access to https://cdn.jsdelivr.net and reload the page.";
        showSetupErrorBanner(sdkMsg);
        throw new Error(sdkMsg);
    }

    window.supabaseClient = window.supabase.createClient(supabaseUrl, publishableKey, {
        auth: {
            persistSession: true,
            autoRefreshToken: true,
            detectSessionInUrl: true
        }
    });

    /**
     * Non-persisting client factory strictly for Admin user creation (PB-004),
     * preventing replacement of the Administrator's active browser session.
     */
    window.createNonPersistingSupabaseClient = function () {
        return window.supabase.createClient(supabaseUrl, publishableKey, {
            auth: {
                persistSession: false,
                autoRefreshToken: false,
                detectSessionInUrl: false,
                storageKey: "rover-admin-provision-ephemeral"
            }
        });
    };
})();
