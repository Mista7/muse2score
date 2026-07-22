// extension/background.js

// Listen for messages from content.js or popup.js
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "URL_CAPTURED") {
    const { pageIndex, url, title } = request.payload;

    // Retrieve current stored pages from Chrome's local storage
    chrome.storage.local.get(["capturedScore"], (result) => {
      const scoreData = result.capturedScore || {
        title: title || "Score",
        pages: {},
      };

      // Update title if available
      if (title) scoreData.title = title;

      // Store URL mapped by page index
      scoreData.pages[pageIndex] = url;

      // Save back to local storage
      chrome.storage.local.set({ capturedScore: scoreData }, () => {
        console.log(`[Service Worker] Saved Page ${pageIndex}`);
      });
    });

    sendResponse({ status: "ACK" });
  }

  if (request.action === "CLEAR_SCORE") {
    chrome.storage.local.remove("capturedScore", () => {
      console.log("[Service Worker] Cleared captured score storage.");
      sendResponse({ status: "CLEARED" });
    });
    return true; // Keep message channel open for async response
  }
});
