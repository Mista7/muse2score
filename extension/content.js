// extension/content.js
const capturedIndices = new Set();

function extractPageIndex(url) {
  const match = url.match(/score_(\d+)\.svg/);
  return match ? parseInt(match[1], 10) : null;
}

function scanForSvgs() {
  const containers = document.querySelectorAll(".xImMo");

  containers.forEach((container) => {
    const imgElements = container.querySelectorAll(
      'img[src*="musescore.scoredata"]',
    );

    imgElements.forEach((img) => {
      const url = img.src;
      if (!url) return;

      const pageIndex = extractPageIndex(url);
      if (pageIndex !== null && !capturedIndices.has(pageIndex)) {
        capturedIndices.add(pageIndex);

        const scoreTitle = document.title
          .replace(" | MuseScore.com", "")
          .trim();

        // Send payload to background.js
        chrome.runtime.sendMessage({
          action: "URL_CAPTURED",
          payload: { pageIndex, url, title: scoreTitle },
        });

        console.log(`[Extracted] Page ${pageIndex}:`, url);
      }
    });
  });
}

// Observe DOM updates as the user scrolls
const observer = new MutationObserver(() => scanForSvgs());
observer.observe(document.body, { childList: true, subtree: true });

// Initial scan on load
scanForSvgs();
