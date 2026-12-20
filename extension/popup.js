// extension/popup.js

// Top-level variable declarations to guarantee global scope within this module
let currentBatch = null;

const authSection = document.getElementById("auth-section");
const userSection = document.getElementById("user-section");
const userEmail = document.getElementById("user-email");
const scoreTitleEl = document.getElementById("score-title");
const pageCountEl = document.getElementById("page-count");
const statusMsg = document.getElementById("status-msg");

async function getStoredSession() {
  const result = await chrome.storage.local.get(["sb_session"]);
  return result.sb_session || null;
}

async function updateUi() {
  const session = await getStoredSession();

  if (session && session.user) {
    if (authSection) authSection.classList.add("hidden");
    if (userSection) userSection.classList.remove("hidden");
    if (userEmail) userEmail.innerText = `Logged in: ${session.user.email}`;

    // Load active score batch from Chrome Storage
    chrome.storage.local.get(["activeBatch"], (result) => {
      currentBatch = result.activeBatch || null;
      if (currentBatch && currentBatch.pages) {
        const count = Object.keys(currentBatch.pages).length;
        if (scoreTitleEl)
          scoreTitleEl.innerText = currentBatch.title || "Active Score";
        if (pageCountEl) pageCountEl.innerText = `Captured pages: ${count}`;
      } else {
        if (scoreTitleEl) scoreTitleEl.innerText = "No Pages Captured";
        if (pageCountEl) pageCountEl.innerText = "Captured pages: 0";
      }
    });
  } else {
    if (authSection) authSection.classList.remove("hidden");
    if (userSection) userSection.classList.add("hidden");
  }
}

// Google OAuth Sign In
// The sign-in flow runs in the background service worker: Chrome closes this
// popup as soon as the Google window takes focus, which would kill a callback
// registered here and the session would never be saved.
const googleBtn = document.getElementById("google-login-btn");
if (googleBtn) {
  googleBtn.addEventListener("click", () => {
    if (statusMsg) statusMsg.innerText = "Launching Google Auth...";

    chrome.runtime.sendMessage({ action: "GOOGLE_LOGIN" }, (response) => {
      if (chrome.runtime.lastError) {
        if (statusMsg)
          statusMsg.innerText = `Error: ${chrome.runtime.lastError.message}`;
        return;
      }
      if (statusMsg)
        statusMsg.innerText = response?.success
          ? "Login successful!"
          : `Login failed: ${response?.error || "Unknown error"}`;
      updateUi();
    });
  });
}

// Refresh the UI if sign-in finishes while the popup is open.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.sb_session) updateUi();
});

// Manual Sync & Scaled PDF Download
const syncBtn = document.getElementById("sync-btn");
if (syncBtn) {
  syncBtn.addEventListener("click", async () => {
    if (
      !currentBatch ||
      !currentBatch.pages ||
      Object.keys(currentBatch.pages).length === 0
    ) {
      return alert(
        "No pages captured yet! Scroll through a score on MuseScore first.",
      );
    }

    if (statusMsg) statusMsg.innerText = "1/2: Saving pages to Supabase DB...";

    chrome.runtime.sendMessage(
      { action: "SYNC_BATCH_TO_SUPABASE", payload: currentBatch },
      async (response) => {
        if (!response || !response.success) {
          if (statusMsg)
            statusMsg.innerText = `Sync failed: ${response?.error || "Unknown error"}`;
          return;
        }

        if (statusMsg) statusMsg.innerText = "2/2: Generating PDF file...";

        try {
          const sortedPages = Object.entries(currentBatch.pages).sort(
            (a, b) => parseInt(a[0], 10) - parseInt(b[0], 10),
          );

          const { jsPDF } = window.jspdf;
          let doc = null;

          for (let i = 0; i < sortedPages.length; i++) {
            const [pageNum, svgContent] = sortedPages[i];
            const parser = new DOMParser();
            const svgDoc = parser.parseFromString(svgContent, "image/svg+xml");
            const svgElement = svgDoc.documentElement;

            // Extract viewBox/dimensions to prevent cropping
            let viewBox = svgElement.getAttribute("viewBox");
            let svgWidth = parseFloat(svgElement.getAttribute("width"));
            let svgHeight = parseFloat(svgElement.getAttribute("height"));

            if (viewBox) {
              const parts = viewBox.split(/[\s,]+/).map(parseFloat);
              if (parts.length === 4) {
                svgWidth = parts[2];
                svgHeight = parts[3];
              }
            }

            svgWidth = svgWidth || 595.28;
            svgHeight = svgHeight || 841.89;

            if (i === 0) {
              doc = new jsPDF({
                unit: "pt",
                format: [svgWidth, svgHeight],
                orientation: svgWidth > svgHeight ? "landscape" : "portrait",
              });
            } else {
              doc.addPage(
                [svgWidth, svgHeight],
                svgWidth > svgHeight ? "landscape" : "portrait",
              );
            }

            await doc.svg(svgElement, {
              x: 0,
              y: 0,
              width: svgWidth,
              height: svgHeight,
            });
          }

          doc.save(`${currentBatch.title}.pdf`);
          if (statusMsg)
            statusMsg.innerText = "Done! PDF downloaded & saved to Dashboard.";
        } catch (pdfErr) {
          console.error("PDF generation failed:", pdfErr);
          if (statusMsg)
            statusMsg.innerText = "DB synced, but local PDF download failed.";
        }
      },
    );
  });
}

const clearBtn = document.getElementById("clear-btn");
if (clearBtn) {
  clearBtn.addEventListener("click", () => {
    chrome.storage.local.remove("activeBatch", () => {
      currentBatch = null;
      if (statusMsg) statusMsg.innerText = "Batch cleared.";
      updateUi();
    });
  });
}

const logoutBtn = document.getElementById("logout-btn");
if (logoutBtn) {
  logoutBtn.addEventListener("click", async () => {
    await chrome.storage.local.remove(["sb_session"]);
    if (statusMsg) statusMsg.innerText = "Logged out.";
    updateUi();
  });
}

updateUi();
