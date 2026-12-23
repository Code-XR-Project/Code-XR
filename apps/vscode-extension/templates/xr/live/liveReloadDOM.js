/**
 * HTML Live Reload Client
 * Manages live updates for HTML DOM visualization in both standard and XR modes
 */

// Debug mode - set to true to trace live reload in the browser console.
// Same convention as the LivePanel scripts (DEBUG_MODE + debugLog), with
// page-unique names: this is a classic script sharing the page's global scope.
const LIVE_RELOAD_DEBUG_MODE = false;

function liveReloadDebugLog(...args) {
  if (LIVE_RELOAD_DEBUG_MODE) {
    console.log(...args);
  }
}

let isXRMode = false;

function checkXRMode() {
  isXRMode = !!document.querySelector('a-scene');
  liveReloadDebugLog(isXRMode ? 'XR mode detected' : 'Standard mode detected');
  return isXRMode;
}

document.addEventListener('DOMContentLoaded', checkXRMode);

// Live updates arrive over the shared live channel (CodeXRLiveChannel,
// templates/components/live/liveChannel.js, bundled ahead of this script). It
// reconnects with back-off on its own; when a reconnect shows that an update
// was missed while the page was offline (or the server restarted), the page
// reloads once to catch up.
function connectLiveReload() {
  if (!window.CodeXRLiveChannel) {
    console.warn('CodeXR live channel runtime missing; live reload disabled');
    return null;
  }
  return window.CodeXRLiveChannel.connect({
    onMessage: handleLiveReloadMessage,
    onStatus: function (status) {
      liveReloadDebugLog('Live channel status:', status);
    },
    onResync: function () {
      liveReloadDebugLog('Live channel resync after a reconnect; reloading to catch up...');
      location.reload();
    },
  });
}

function handleLiveReloadMessage(data) {
    try {
        liveReloadDebugLog('Live message received:', data);
        
        if (data.type === 'htmlUpdated' && data.action === 'reload-html') {
            liveReloadDebugLog('HTML content updated, updating babia-html component...');
            
            if (!document.querySelector('#htmlDOM')) {
                console.warn('#htmlDOM entity not found, falling back to page reload');
                location.reload();
                return;
            }

            if (!data.htmlContent) {
                console.warn('No htmlContent received in the live DOM message; reloading page');
                location.reload();
                return;
            }
            
            updateBabiaHtmlComponent(data.htmlContent);
            
        } else if (data.type === 'analysis-updated' && data.action === 'reload-data') {
            liveReloadDebugLog('Analysis data updated, refreshing...');
            location.reload();
        }
    } catch (error) {
        console.error('Error handling live message:', error);
    }
}

function updateBabiaHtmlComponent(htmlContent) {
    try {
        liveReloadDebugLog('Updating babia-html component with new content...');
        // The page's own helper (dom-visualization-template.html): it removes the
        // copy of the previous page and re-adds the model on the scene's next frame.
        const helpers = window.CodeXRDomCollaborationHelpers;
        helpers.applyBabiaHtml(helpers.getCurrentBabiaHtmlState().distanceLevels, htmlContent);
        liveReloadDebugLog('babia-html component updated successfully');
    } catch (error) {
        console.error('Failed to update babia-html component:', error);
        liveReloadDebugLog('Falling back to page reload...');
        location.reload();
    }
}

connectLiveReload();
