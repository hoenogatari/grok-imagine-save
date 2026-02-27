const statusDiv = document.getElementById('status');

// Core Download Logic
async function handleDownload(asZip) {
    const folderFormat = document.getElementById('folderFormat').value;
    const skipDuplicates = document.getElementById('skipDuplicates').checked;

    statusDiv.textContent = "Scanning for images...";

    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

    if (!tab) {
        statusDiv.textContent = "No active tab.";
        return;
    }

    // Function to capture images, handling injection if needed
    async function capture() {
        try {
            return await chrome.tabs.sendMessage(tab.id, { action: "getImages" });
        } catch (err) {
            // Check for specific connection error
            if (err.message.includes("Receiving end does not exist") || err.message.includes("Could not establish connection")) {
                console.log("Content script missing, injecting...");
                statusDiv.textContent = "Injecting script...";

                await chrome.scripting.executeScript({
                    target: { tabId: tab.id },
                    files: ['content.js']
                });

                // Wait a tiny bit for script to initialize
                await new Promise(r => setTimeout(r, 100));

                // Retry
                return await chrome.tabs.sendMessage(tab.id, { action: "getImages" });
            }
            throw err;
        }
    }

    try {
        const response = await capture();

        if (response && response.images && response.images.length > 0) {
            statusDiv.textContent = `Found ${response.images.length} images. Downloading...`;

            chrome.runtime.sendMessage({
                action: "downloadImages",
                images: response.images,
                settings: {
                    folderStructure: folderFormat,
                    flatten: false, // Legacy redundancy, effectively disabled by user preference
                    downloadZip: asZip,
                    skipDuplicates: skipDuplicates
                }
            }, (res) => {
                if (res && res.skipped > 0) {
                    statusDiv.innerHTML = `Queued <b>${res.count}</b> downloads.<br><span style="color: #666; font-size: 11px;">(Skipped ${res.skipped} duplicates)</span>`;
                } else {
                    statusDiv.textContent = `Queued ${res.count} downloads.`;
                }
            });

        } else {
            statusDiv.textContent = "No images found on this page.";
        }
    } catch (err) {
        console.error(err);
        statusDiv.textContent = "Error: Ensure you are on Grok. " + err.message;
    }
}

// Bind Buttons
document.getElementById('btnDownloadAll').addEventListener('click', () => handleDownload(false));
document.getElementById('btnDownloadZip').addEventListener('click', () => handleDownload(true));

const btnDonate = document.getElementById('btnDonate');

if (btnDonate) {
    btnDonate.addEventListener('click', () => {
        chrome.tabs.create({ url: 'https://ragi.live/donate' });
    });
}

// UI Logic
const folderInput = document.getElementById('folderFormat');
const previewDiv = document.getElementById('folderPreview');
const highlightsDiv = document.getElementById('highlights');

function updateHighlights() {
    const text = folderInput.value;
    // Regex to find tokens like {Date}
    const highlightedText = text
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/({[^}]+})/g, '<span class="var-highlight">$1</span>');

    // Note: Trailing space fix for contenteditable/div sync
    highlightsDiv.innerHTML = highlightedText;
}

function updatePreview() {
    updateHighlights();

    const raw = folderInput.value;
    const dateStr = new Date().toISOString().split('T')[0];
    const mockPrompt = "surreal_sunset_vibe";

    // Escape raw HTML safety
    let safeRaw = raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

    let preview = safeRaw
        .replace("{Date}", `<span class="p-var">${dateStr}</span>`)
        .replace("{Prompt}", `<span class="p-var">${mockPrompt}</span>`);

    // Simple cleanup for preview logic (strip leading/trailing slashes for display if needed)
    // Note: We keep the structure mostly raw to show exact path

    previewDiv.innerHTML = "Preview: " + preview + "image_123.jpg";
}

function updatePresetHighlight() {
    const currentVal = folderInput.value;
    document.querySelectorAll('.preset-btn').forEach(btn => {
        if (btn.getAttribute('data-val') === currentVal) {
            btn.classList.add('active');
        } else {
            btn.classList.remove('active');
        }
    });
}

document.querySelectorAll('.preset-btn').forEach(btn => {
    btn.addEventListener('click', () => {
        folderInput.value = btn.getAttribute('data-val');
        updatePreview();
        updatePresetHighlight();
        chrome.storage.local.set({ folderFormat: folderInput.value });
    });
});

folderInput.addEventListener('input', () => {
    updatePreview();
    updatePresetHighlight();
    chrome.storage.local.set({ folderFormat: folderInput.value });
});

const skipDuplicatesCheckbox = document.getElementById('skipDuplicates');
if (skipDuplicatesCheckbox) {
    skipDuplicatesCheckbox.addEventListener('change', (e) => {
        chrome.storage.local.set({ skipDuplicates: e.target.checked });
    });
}

chrome.storage.local.get(['folderFormat', 'skipDuplicates'], function (result) {
    if (result.folderFormat) {
        folderInput.value = result.folderFormat;
    }
    if (result.skipDuplicates !== undefined && skipDuplicatesCheckbox) {
        skipDuplicatesCheckbox.checked = result.skipDuplicates;
    }
    updatePreview();
    updatePresetHighlight();
});
