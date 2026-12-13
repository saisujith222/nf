// Netflix Household Bypass - Background Script

const CONTENT_SCRIPT_FILE = 'content.js';
const INTERCEPTOR_SCRIPT_ID = 'nf-graphql-interceptor';
const INTERCEPTOR_SCRIPT_FILE = 'interceptor.js';
const NETFLIX_MATCHES = ['*://*.netflix.com/*'];
const STORAGE_KEY = 'extensionEnabled';

let isExtensionEnabled = true;
let stateInitialized = false;
let stateSyncQueue = Promise.resolve();

// --- Extension State & Cleanup ---

async function ensureEnabledState(forceRefresh = false) {
    if (stateInitialized && !forceRefresh) return isExtensionEnabled;
    try {
        const data = await chrome.storage.local.get(STORAGE_KEY);
        isExtensionEnabled = data[STORAGE_KEY] !== false;
        stateInitialized = true;
    } catch (error) {
        console.error("[State] Error reading enabled state:", error);
        isExtensionEnabled = true;
    }
    return isExtensionEnabled;
}

async function removeAllLegacyBlockingRules() {
    if (!chrome.declarativeNetRequest) return;
    try {
        const currentRules = await chrome.declarativeNetRequest.getSessionRules();
        const ruleIdsToRemove = currentRules.map((rule) => rule.id);
        if (ruleIdsToRemove.length > 0) {
            await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: ruleIdsToRemove });
        }
    } catch (error) {
        console.error("[Cleanup] Error removing legacy session rules:", error);
    }
}

async function syncMainWorldInterceptor(enabled) {
    if (!chrome.scripting?.registerContentScripts) return;
    const scriptConfig = {
        id: INTERCEPTOR_SCRIPT_ID,
        matches: NETFLIX_MATCHES,
        js: [INTERCEPTOR_SCRIPT_FILE],
        runAt: 'document_start',
        world: 'MAIN'
    };
    try {
        const registered = await chrome.scripting.getRegisteredContentScripts({ ids: [INTERCEPTOR_SCRIPT_ID] });
        if (enabled && registered.length === 0) {
            await chrome.scripting.registerContentScripts([scriptConfig]);
        } else if (enabled && registered.length > 0 && chrome.scripting.updateContentScripts) {
            await chrome.scripting.updateContentScripts([scriptConfig]);
        } else if (!enabled && registered.length > 0) {
            await chrome.scripting.unregisterContentScripts({ ids: [INTERCEPTOR_SCRIPT_ID] });
        }
    } catch (error) {
        if (error?.message?.includes('Duplicate script ID')) {
            return;
        }
        console.error("[Interceptor] Error syncing MAIN-world script registration:", error);
    }
}

async function runEnabledStateSync() {
    await ensureEnabledState(true);
    await removeAllLegacyBlockingRules();
    await syncMainWorldInterceptor(isExtensionEnabled);

    if (isExtensionEnabled) {
        await checkAllTabs();
    }
}

function updateEnabledState() {
    const next = stateSyncQueue.then(runEnabledStateSync, runEnabledStateSync);
    stateSyncQueue = next.catch(() => {});
    return next;
}

// --- Injecting Scripts Into Open Tabs ---

async function injectTabScripts(tabId) {
    if (!isExtensionEnabled) return;
    try {
        await chrome.scripting.executeScript({
            target: { tabId },
            files: [INTERCEPTOR_SCRIPT_FILE],
            world: 'MAIN'
        });
    } catch (error) {
        if (!isExpectedInjectError(error)) {
            console.error(`[Interceptor] INJECT Error for tab ${tabId}:`, error.message);
        }
    }

    try {
        await chrome.scripting.executeScript({
            target: { tabId },
            files: [CONTENT_SCRIPT_FILE]
        });
    } catch (error) {
        if (!isExpectedInjectError(error)) {
            console.error(`[Content Script] INJECT Error for tab ${tabId}:`, error.message);
        }
    }
}

function isExpectedInjectError(error) {
    const msg = error?.message || '';
    return (
        msg.includes('already been injected') ||
        msg.includes('Invalid tab ID') ||
        msg.includes('Cannot access contents')
    );
}

// --- Browser Event Listeners & Logic ---

async function handleTabState(tabId, url) {
    await ensureEnabledState();
    if (!isExtensionEnabled || !url || !url.includes('netflix.com')) {
        return;
    }
    await injectTabScripts(tabId);
}

chrome.webNavigation.onCommitted.addListener((details) => {
    if (details.frameId === 0 && details.url?.includes('netflix.com')) {
        handleTabState(details.tabId, details.url);
    }
});

chrome.webNavigation.onHistoryStateUpdated.addListener((details) => {
    if (details.frameId === 0 && details.url?.includes('netflix.com')) {
        handleTabState(details.tabId, details.url);
    }
});

chrome.tabs.onActivated.addListener(async (activeInfo) => {
    try {
        const tab = await chrome.tabs.get(activeInfo.tabId);
        await handleTabState(activeInfo.tabId, tab?.url);
    } catch (error) {
        if (!(error.message.includes('No tab with id:') || error.message.includes('Invalid tab ID'))) {
            console.error(`[onActivated] Error getting tab info: ${error.message}`);
        }
    }
});

chrome.storage.onChanged.addListener((changes, namespace) => {
    if (namespace === 'local' && changes[STORAGE_KEY]) {
        updateEnabledState();
    }
});

// --- Extension Initialization ---

async function checkAllTabs() {
    if (!isExtensionEnabled) return;
    try {
        const tabs = await chrome.tabs.query({ url: NETFLIX_MATCHES });
        await Promise.all(tabs.map((tab) => handleTabState(tab.id, tab.url)));
    } catch (error) {
        console.error("[checkAllTabs] Error checking tabs:", error);
    }
}

chrome.runtime.onInstalled.addListener(async () => {
    await updateEnabledState();
});

chrome.runtime.onStartup.addListener(async () => {
    await updateEnabledState();
});

updateEnabledState();
