importScripts('lib/shim.js', 'lib/jszip.min.js', 'lib/piexif.js');

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === "downloadImages") {
        console.log("[Background] Received download request:", request);
        const images = request.images;
        const settings = request.settings || {};

        // We must return true immediately to indicate we will respond asynchronously.
        // We catch any synchronous errors in handleDownloads invocation to log them.
        handleDownloads(images, settings, sendResponse).catch(err => {
            console.error("[Background] Error in handleDownloads:", err);
            try {
                if (sendResponse) sendResponse({ success: false, error: err.message });
            } catch (e) {
                console.error("[Background] Failed to send error response:", e);
            }
        });

        return true;
    }

    if (request.action === "getCapturedImages") {
        const tabId = sender.tab ? sender.tab.id : null;
        if (tabId && capturedImages.has(tabId)) {
            sendResponse({ images: Array.from(capturedImages.get(tabId)) });
        } else {
            sendResponse({ images: [] });
        }
        // No return true needed as this is synchronous
    }
});

// Store captured image URLs per tab
const capturedImages = new Map();

// Listen for network requests to capture image URLs (mimicking "Application > Frames")
chrome.webRequest.onCompleted.addListener(
    (details) => {
        // Log EVERYTHING to see if we are even triggering
        console.log("[Background] Request:", details.url, "Type:", details.type);

        if (details.type === 'image' || details.url.match(/\.(jpg|jpeg|png|webp|mp4)/i)) {
            // Only care about main frame or subframe requests mostly, but images are resources.
            // We store by tabId
            if (details.tabId === -1) return;

            console.log(`[Background] Capturing Image [Tab ${details.tabId}]:`, details.url);

            if (!capturedImages.has(details.tabId)) {
                capturedImages.set(details.tabId, new Set());
            }
            capturedImages.get(details.tabId).add(details.url);
        }
    },
    { urls: ["<all_urls>"] }
);

// Clean up when tab is closed
chrome.tabs.onRemoved.addListener((tabId) => {
    if (capturedImages.has(tabId)) {
        capturedImages.delete(tabId);
    }
});

// Helper to generate a stable unique key for an image
function generateImageKey(img) {
    if (img.id && img.id !== "unknown") {
        return img.id;
    }
    // Fallback: Hash the src (data URI or URL) to differentiate variations with same prompt
    return "hash_" + hashCode(img.src);
}

// Simple string hash
function hashCode(str) {
    let hash = 0;
    if (!str || str.length === 0) return hash;
    for (let i = 0; i < str.length; i++) {
        const char = str.charCodeAt(i);
        hash = ((hash << 5) - hash) + char;
        hash |= 0; // Convert to 32bit integer
    }
    return hash;
}

async function handleDownloads(images, settings, sendResponse) {
    if (!images || !Array.isArray(images)) {
        console.error("[Background] Invalid images array:", images);
        if (sendResponse) sendResponse({ success: false, error: "Invalid images data" });
        return;
    }

    let imagesToDownload = images;

    if (settings.skipDuplicates) {
        try {
            const stored = await chrome.storage.local.get("downloadedIds");
            const downloadedIds = new Set(stored.downloadedIds || []);

            const initialCount = images.length;

            // 1. Deduplicate within the batch first
            const uniqueBatch = [];
            const seenInBatch = new Set();
            images.forEach(img => {
                const key = generateImageKey(img);
                if (!seenInBatch.has(key)) {
                    seenInBatch.add(key);
                    uniqueBatch.push(img);
                }
            });

            // 2. Filter out already downloaded
            imagesToDownload = uniqueBatch.filter(img => {
                const key = generateImageKey(img);
                return !downloadedIds.has(key);
            });

            const skippedCount = initialCount - imagesToDownload.length;
            if (skippedCount > 0) {
                console.log(`[Background] Skipped ${skippedCount} duplicates.`);
            }
        } catch (e) {
            console.error("[Background] Error accessing storage for duplicates:", e);
            // Fallback: proceed with original images if storage fails
            imagesToDownload = images;
        }
    }

    if (imagesToDownload.length === 0) {
        console.log(`[Background] No new images to download.`);
        if (sendResponse) sendResponse({ success: true, count: 0, skipped: images.length });
        return;
    }

    console.log(`[Background] Downloading ${imagesToDownload.length} new images...`);

    try {
        if (settings.downloadZip) {
            await downloadAsZip(imagesToDownload, settings);
        } else {
            await downloadIndividually(imagesToDownload, settings);
        }

        // Send response after initiating downloads
        if (sendResponse) {
            sendResponse({
                success: true,
                count: imagesToDownload.length,
                skipped: images.length - imagesToDownload.length
            });
        }
    } catch (err) {
        console.error("[Background] Error performing downloads:", err);
        if (sendResponse) sendResponse({ success: false, error: err.message });
    }
}

async function markAsDownloaded(successImages) {
    if (!successImages || successImages.length === 0) return;

    try {
        const stored = await chrome.storage.local.get("downloadedIds");
        const downloadedIds = new Set(stored.downloadedIds || []);

        successImages.forEach(img => downloadedIds.add(generateImageKey(img)));

        await chrome.storage.local.set({ downloadedIds: Array.from(downloadedIds) });
    } catch (e) {
        console.error("[Background] Failed to update downloadedIds:", e);
    }
}

async function downloadAsZip(images, settings) {
    const zip = new JSZip();
    const folderName = "Grok_Images_" + new Date().getTime();
    const root = zip.folder(folderName);

    let count = 0;
    const successfulImages = [];

    for (let i = 0; i < images.length; i++) {
        const img = images[i];
        try {
            const blobs = await processImageForDownload(img, settings, i);

            root.file(blobs.filenames.zipImage, blobs.imageBlob);
            count++;
            successfulImages.push(img);

        } catch (e) {
            console.error("[Background] Failed to process image for zip:", img, e);
        }
    }

    if (count > 0) {
        const content = await zip.generateAsync({ type: "blob" });
        const zipUrl = await blobToDataURL(content);
        const dateStr = new Date().toISOString().split('T')[0];

        chrome.downloads.download({
            url: zipUrl,
            filename: `Grok_Download_${dateStr}.zip`,
            saveAs: true
        });

        // Mark only successful ones
        await markAsDownloaded(successfulImages);
    }
}

async function downloadIndividually(images, settings) {
    // Filter out videos/mp4s if requested (implicitly requested by user now)
    const imagesToProcess = images.filter(img => {
        if (img.isVideo) return false;
        if (img.hqUrl && img.hqUrl.includes('.mp4')) return false;
        return true;
    });

    const successfulImages = [];
    // Process in batches to avoid overwhelming the network but fast enough
    const BATCH_SIZE = 5;

    for (let i = 0; i < imagesToProcess.length; i += BATCH_SIZE) {
        const batch = imagesToProcess.slice(i, i + BATCH_SIZE);
        const promises = batch.map(async (img, batchIdx) => {
            const globalIndex = i + batchIdx;
            try {
                const blobs = await processImageForDownload(img, settings, globalIndex);

                const imageUrl = await blobToDataURL(blobs.imageBlob);

                // We don't need to await the download trigger strictly, but it's good for throttling
                await new Promise((resolve, reject) => {
                    chrome.downloads.download({
                        url: imageUrl,
                        filename: blobs.filenames.fsImage,
                        conflictAction: 'uniquify'
                    }, (id) => {
                        if (chrome.runtime.lastError) {
                            console.error(chrome.runtime.lastError);
                            // We don't reject here to keep the batch moving, just log
                            resolve();
                        } else {
                            resolve();
                        }
                    });
                });

                successfulImages.push(img);

            } catch (e) {
                console.error("[Background] Failed to process image individually:", img, e);
            }
        });

        await Promise.all(promises);
    }

    // Update storage for all successful ones
    await markAsDownloaded(successfulImages);
}

// Helper to convert Blob to Data URL (base64) for SW compatibility
function blobToDataURL(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
    });
}

async function processImageForDownload(img, settings, index) {
    // Priority: content-script constructed HQ URL -> original src
    let blob = null;
    let usedUrl = img.hqUrl;

    try {
        if (!usedUrl) throw new Error("No HQ URL");
        const response = await fetch(usedUrl);
        if (!response.ok) throw new Error(`HQ Fetch failed: ${response.status}`);
        blob = await response.blob();
    } catch (e) {
        console.warn(`[Background] HQ URL failed (${usedUrl}), trying fallback to src:`, img.src);
        if (img.src && img.src !== usedUrl) {
            usedUrl = img.src;
            const response = await fetch(usedUrl);
            if (!response.ok) throw new Error(`Fallback Fetch failed: ${response.status}`);
            blob = await response.blob();
        } else {
            throw e; // Re-throw if no fallback or fallback is same
        }
    }

    // Always Embed Metadata if possible (JPEG)
    // Strict check on blob.type to avoid piexif errors on non-jpegs (like webp/png renamed)
    if (!settings.isVideo && blob.type === "image/jpeg") {
        try {
            blob = await embedExif(blob, img);
        } catch (e) {
            console.error("Exif embedding failed (handled):", e);
        }
    }

    const filenames = generateFilenames(img, settings, index);

    return {
        imageBlob: blob,
        filenames: filenames
    };
}

async function embedExif(imageBlob, imgMetadata) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = function (e) {
            try {
                const imageStr = e.target.result;

                // Double check if it really looks like a JPEG (starts with data:image/jpeg)
                if (!imageStr.startsWith("data:image/jpeg")) {
                    console.warn("Skipping EXIF: Data URL is not image/jpeg");
                    resolve(imageBlob); // Return original if not jpeg
                    return;
                }

                const zeroth = {};
                const exif = {};
                const gps = {};

                zeroth[piexif.ImageIFD.ImageDescription] = imgMetadata.prompt || "";
                zeroth[piexif.ImageIFD.Software] = "Grok Imagine Saver";

                exif[piexif.ExifIFD.UserComment] = imgMetadata.prompt || "";

                const exifObj = { "0th": zeroth, "Exif": exif, "GPS": gps };
                const exifBytes = piexif.dump(exifObj);

                const newImageStr = piexif.insert(exifBytes, imageStr);

                const byteString = atob(newImageStr.split(',')[1]);
                const mimeString = newImageStr.split(',')[0].split(':')[1].split(';')[0];
                const ab = new ArrayBuffer(byteString.length);
                const ia = new Uint8Array(ab);
                for (let i = 0; i < byteString.length; i++) {
                    ia[i] = byteString.charCodeAt(i);
                }
                const newBlob = new Blob([ab], { type: mimeString });
                resolve(newBlob);
            } catch (err) {
                // Catch piexif errors or encoding errors
                console.error("Error inside embedExif:", err);
                resolve(imageBlob); // Fallback to original blob instead of failing download
            }
        };
        reader.onerror = (e) => reject(e);
        reader.readAsDataURL(imageBlob);
    });
}

function generateFilenames(img, settings, index) {
    const date = new Date();
    const dateStr = date.toISOString().split('T')[0];
    const timestamp = date.getTime();

    let promptSlug = "image";
    if (img.prompt && img.prompt !== "Unknown") {
        promptSlug = img.prompt.slice(0, 50).replace(/[^a-z0-9]/gi, '_').toLowerCase();
    } else if (img.id) {
        promptSlug = img.id.slice(0, 8);
    }

    let folder = "";

    if (settings.flatten) {
        folder = "Grok/";
    } else {
        folder = settings.folderStructure || "Grok/{Date}/{Prompt}";
        folder = folder.replace("{Date}", dateStr);
        folder = folder.replace("{Prompt}", promptSlug);
        if (!folder.endsWith("/")) folder += "/";
        if (folder.startsWith("/")) folder = folder.substring(1);
    }

    let ext = ".jpg";
    if (img.hqUrl) {
        if (img.hqUrl.includes(".png")) ext = ".png";
        if (img.hqUrl.includes(".mp4")) ext = ".mp4";
    } else if (img.src) {
        if (img.src.includes("image/png")) ext = ".png";
        else if (img.src.includes("image/webp")) ext = ".webp";
    }

    const baseName = `${folder}${promptSlug}_${timestamp}_${index}`;
    const fileNameOnly = `${promptSlug}_${timestamp}_${index}`;

    return {
        fsImage: baseName + ext,
        zipImage: fileNameOnly + ext
    };
}

chrome.runtime.onInstalled.addListener(async () => {
    console.log("[Background] Extension Installed/Updated. Injecting scripts...");
    const manifest = chrome.runtime.getManifest();
    if (manifest.content_scripts) {
        for (const cs of manifest.content_scripts) {
            try {
                const tabs = await chrome.tabs.query({ url: cs.matches });
                for (const tab of tabs) {
                    try {
                        chrome.scripting.executeScript({
                            target: { tabId: tab.id },
                            files: cs.js,
                        });
                    } catch (e) {
                        // Ignore, tab might be restricted or closed
                    }
                }
            } catch (e) {
                // Query failed or something
            }
        }
    }
});
