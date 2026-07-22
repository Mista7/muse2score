const processedPages = new Set();

function extractPageIndex(url) {
  const match = url.match(/score_(\d+)\.svg/);
  return match ? parseInt(match[1], 10) : null;
}

async function captureSvgUrl(url) {
  const pageIndex = extractPageIndex(url);
  if (pageIndex === null || processedPages.has(pageIndex)) return;

  processedPages.add(pageIndex);

  try {
    const response = await fetch(url);
    const svgText = await response.text();
    const scoreTitle = document.title
      .replace(" | MuseScore.com", "")
      .replace("Sheet music for", "")
      .trim();

    chrome.storage.local.get(["activeBatch"], (result) => {
      const batch = result.activeBatch || { title: scoreTitle, pages: {} };

      if (batch.title !== scoreTitle) {
        batch.title = scoreTitle;
        batch.pages = {};
      }

      batch.pages[pageIndex] = svgText;

      chrome.storage.local.set({ activeBatch: batch }, () => {
        console.log(
          `[Content Script] Captured Page ${pageIndex} for score "${scoreTitle}"`,
        );
      });
    });
  } catch (err) {
    console.error(
      `[Content Script] Failed to fetch SVG page ${pageIndex}:`,
      err,
    );
  }
}

function scanDOM() {
  // 1. Scan all img elements for scoredata / musescore S3 links
  const imgElements = document.querySelectorAll("img");
  imgElements.forEach((img) => {
    if (
      img.src &&
      (img.src.includes("scoredata") ||
        img.src.includes("s3w.musescore.com") ||
        img.src.includes(".svg"))
    ) {
      captureSvgUrl(img.src);
    }
  });

  // 2. Scan scroller containers highlighted in DevTools inspection
  const scrollerContainers = document.querySelectorAll(
    'div[class*="_5S_G"], div[class*="LfryA"], div[id*="jmuse-scroller"]',
  );
  scrollerContainers.forEach((container) => {
    const imgs = container.querySelectorAll("img");
    imgs.forEach((img) => {
      if (img.src) captureSvgUrl(img.src);
    });
  });
}

// Observe dynamic scroll and DOM changes
const observer = new MutationObserver(() => scanDOM());
observer.observe(document.body, {
  childList: true,
  subtree: true,
  attributes: true,
});

// Initial scan
scanDOM();
