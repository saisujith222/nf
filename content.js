/**
 * Netflix Household Bypass - Content Script
 *
 * Syncs extension enabled state with the MAIN-world GraphQL interceptor and
 * removes fallback household interstitial modal elements if rendered in the DOM.
 */

if (!window.hasRunNetflixBypassContentScript) {
    window.hasRunNetflixBypassContentScript = true;

    const STORAGE_KEY = 'extensionEnabled';
    const MODAL_SELECTOR = '.nf-modal.interstitial-full-screen';
    const BACKGROUND_SELECTOR = '.nf-modal-background[data-uia="nf-modal-background"]';

    let isBypassEnabled = true;

    function syncDatasetFlag(enabled) {
        if (document.documentElement) {
            document.documentElement.dataset.nfBypassEnabled = enabled ? 'true' : 'false';
        }
    }

    function findAndRemoveModal(node) {
        if (!isBypassEnabled) return;

        if (node.matches && node.matches(MODAL_SELECTOR)) {
            node.remove();
            document.querySelector(BACKGROUND_SELECTOR)?.remove();
            return;
        }

        if (node.querySelectorAll) {
            node.querySelectorAll(MODAL_SELECTOR).forEach((modal) => modal.remove());
            const background = node.querySelector(BACKGROUND_SELECTOR);
            if (background) background.remove();
        }
    }

    function initialCleanup() {
        if (!isBypassEnabled) return;
        document.querySelectorAll(MODAL_SELECTOR).forEach((modal) => modal.remove());
        document.querySelector(BACKGROUND_SELECTOR)?.remove();
    }

    const observer = new MutationObserver((mutationsList) => {
        if (!isBypassEnabled) return;
        for (const mutation of mutationsList) {
            if (mutation.type !== 'childList') continue;

            for (const node of mutation.addedNodes) {
                if (node.nodeType === Node.ELEMENT_NODE) {
                    findAndRemoveModal(node);
                }
            }
        }
    });

    const observeTarget = document.body || document.documentElement;
    if (observeTarget) {
        observer.observe(observeTarget, {
            childList: true,
            subtree: true
        });
    }

    (async () => {
        try {
            const data = await chrome.storage.local.get(STORAGE_KEY);
            isBypassEnabled = data[STORAGE_KEY] !== false;
        } catch {
            isBypassEnabled = true;
        }
        syncDatasetFlag(isBypassEnabled);
        initialCleanup();
    })();

    chrome.storage.onChanged.addListener((changes, namespace) => {
        if (namespace === 'local' && changes[STORAGE_KEY]) {
            isBypassEnabled = changes[STORAGE_KEY].newValue !== false;
            syncDatasetFlag(isBypassEnabled);
            initialCleanup();
        }
    });
}
