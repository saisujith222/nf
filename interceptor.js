/**
 * Netflix Household Bypass - Main World GraphQL Interceptor
 *
 * Scrubs household/playback interstitial payloads (e.g. clcsInterstitialPlaybackV2)
 * from GraphQL responses instead of hard-blocking the endpoint so playback queries
 * still resolve without infinite buffering.
 */

if (!window.__nfGraphqlInterceptorInstalled) {
    window.__nfGraphqlInterceptorInstalled = true;

    const INTERSTITIAL_PREFIX = 'clcsInterstitial';
    const HOUSEHOLD_MARKERS = [
        'Netflix Household',
        'EBI_BORROWER_CREATE_ACCOUNT_OR_SIGNOUT',
        'EBI_MOBILE_WATCH_TEMPORARILY',
        'EBI_MOBILE_SIGNOUT'
    ];

    function isBypassActive() {
        return document.documentElement?.dataset?.nfBypassEnabled !== 'false';
    }

    function isGraphqlUrl(url) {
        return typeof url === 'string' && url.includes('/graphql');
    }

    function isHouseholdEntrypoint(value) {
        if (!value || typeof value !== 'object') return false;
        if (value.__typename !== 'CLCSEntrypoint') return false;
        const serialized = JSON.stringify(value);
        return HOUSEHOLD_MARKERS.some((marker) => serialized.includes(marker));
    }

    function scrubInterstitialPayload(payload) {
        if (!payload || typeof payload !== 'object' || !payload.data || typeof payload.data !== 'object') {
            return { payload, modified: false };
        }

        let modified = false;
        const nextData = { ...payload.data };

        for (const key of Object.keys(nextData)) {
            const val = nextData[key];
            if (val === null || val === undefined) continue;
            if (key.startsWith(INTERSTITIAL_PREFIX) || isHouseholdEntrypoint(val)) {
                nextData[key] = null;
                modified = true;
            }
        }

        if (!modified) {
            return { payload, modified: false };
        }

        return {
            payload: { ...payload, data: nextData },
            modified: true
        };
    }

    const originalFetch = window.fetch;
    if (typeof originalFetch === 'function') {
        window.fetch = async function (input, init) {
            const url = typeof input === 'string' ? input : input?.url;
            if (!isBypassActive() || !isGraphqlUrl(url)) {
                return originalFetch.apply(this, arguments);
            }

            const response = await originalFetch.apply(this, arguments);
            const contentType = response.headers.get('content-type') || '';
            if (!response.ok || !contentType.includes('application/json')) {
                return response;
            }

            try {
                const text = await response.clone().text();
                const parsed = JSON.parse(text);
                const { payload, modified } = scrubInterstitialPayload(parsed);
                if (!modified) {
                    return response;
                }

                const headers = new Headers(response.headers);
                headers.delete('content-length');
                headers.delete('content-encoding');

                return new Response(JSON.stringify(payload), {
                    status: response.status,
                    statusText: response.statusText,
                    headers
                });
            } catch {
                return response;
            }
        };
    }

    const originalXhrOpen = XMLHttpRequest.prototype.open;
    const responseTextDesc = Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype, 'responseText');
    const responseDesc = Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype, 'response');
    const xhrUrlMap = new WeakMap();
    const xhrScrubCache = new WeakMap();

    XMLHttpRequest.prototype.open = function (method, url) {
        xhrUrlMap.set(this, typeof url === 'string' ? url : String(url || ''));
        xhrScrubCache.delete(this);
        return originalXhrOpen.apply(this, arguments);
    };

    function getScrubbedXhrResult(xhr) {
        if (xhrScrubCache.has(xhr)) {
            return xhrScrubCache.get(xhr);
        }

        const result = { modified: false, text: null, json: null };
        try {
            if (xhr.readyState === 4 && xhr.status >= 200 && xhr.status < 300) {
                const rawType = xhr.responseType;
                if (rawType === '' || rawType === 'text') {
                    const rawText = responseTextDesc.get.call(xhr);
                    if (typeof rawText === 'string' && rawText.includes(INTERSTITIAL_PREFIX)) {
                        const parsed = JSON.parse(rawText);
                        const scrubbed = scrubInterstitialPayload(parsed);
                        if (scrubbed.modified) {
                            result.modified = true;
                            result.json = scrubbed.payload;
                            result.text = JSON.stringify(scrubbed.payload);
                        }
                    }
                } else if (rawType === 'json') {
                    const rawJson = responseDesc.get.call(xhr);
                    const scrubbed = scrubInterstitialPayload(rawJson);
                    if (scrubbed.modified) {
                        result.modified = true;
                        result.json = scrubbed.payload;
                        result.text = JSON.stringify(scrubbed.payload);
                    }
                }
            }
        } catch {
            // Fall through to unmodified XHR result
        }

        xhrScrubCache.set(xhr, result);
        return result;
    }

    if (responseTextDesc?.get) {
        Object.defineProperty(XMLHttpRequest.prototype, 'responseText', {
            configurable: true,
            enumerable: responseTextDesc.enumerable,
            get() {
                const url = xhrUrlMap.get(this);
                if (isBypassActive() && isGraphqlUrl(url)) {
                    const cached = getScrubbedXhrResult(this);
                    if (cached.modified && cached.text !== null) {
                        return cached.text;
                    }
                }
                return responseTextDesc.get.call(this);
            }
        });
    }

    if (responseDesc?.get) {
        Object.defineProperty(XMLHttpRequest.prototype, 'response', {
            configurable: true,
            enumerable: responseDesc.enumerable,
            get() {
                const url = xhrUrlMap.get(this);
                if (isBypassActive() && isGraphqlUrl(url)) {
                    const cached = getScrubbedXhrResult(this);
                    if (cached.modified) {
                        return this.responseType === 'json' ? cached.json : cached.text;
                    }
                }
                return responseDesc.get.call(this);
            }
        });
    }
}
