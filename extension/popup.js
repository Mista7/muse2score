// extension/popup.js

function updateUi() {
  chrome.storage.local.get(["capturedScore"], (result) => {
    const score = result.capturedScore;
    if (!score || !score.pages) {
      document.getElementById("score-title").innerText = "No Score Loaded";
      document.getElementById("page-count").innerText = "Captured pages: 0";
      return;
    }

    const count = Object.keys(score.pages).length;
    document.getElementById("score-title").innerText = score.title;
    document.getElementById("page-count").innerText =
      `Captured pages: ${count}`;
  });
}

document.getElementById("export-btn").addEventListener("click", () => {
  chrome.storage.local.get(["capturedScore"], (result) => {
    if (!result.capturedScore) return alert("No pages captured yet!");

    // Copy the gathered URL mapping to clipboard
    const dataStr = JSON.stringify(result.capturedScore, null, 2);
    navigator.clipboard.writeText(dataStr).then(() => {
      alert("Captured URLs copied to clipboard!");
    });
  });
});

document.getElementById("clear-btn").addEventListener("click", () => {
  chrome.runtime.sendMessage({ action: "CLEAR_SCORE" }, () => {
    updateUi();
  });
});

// Initial update on popup open
updateUi();
