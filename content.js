// Listen for save requests
// Increase buffer size to capture more history (default is often small ~250)
if (performance && performance.setResourceTimingBufferSize) {
    performance.setResourceTimingBufferSize(5000);
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === "getImages") {
        // Scrape images needs to be async now to fetch from background
        scrapeImages().then(data => {
            sendResponse({ images: data });
        });
        return true; // Keep channel open for async response
    }
});

// Store processed images to avoid double buttons
const processedImages = new WeakSet();
// Store all seen metadata to handle virtualization (images disappearing from DOM)
const sessionImageMap = new Map();

async function scrapeImages() {
    let results = [];
    const seenIds = new Set();

    // 1. Get from Session Map (Best metadata)
    sessionImageMap.forEach(meta => {
        if (!seenIds.has(meta.id)) {
            seenIds.add(meta.id);
            results.push(meta);
        }
    });

    // 2. Get from Background Script (The *Real* "Application Tab" source)
    let backgroundResources = [];
    try {
        const response = await chrome.runtime.sendMessage({ action: "getCapturedImages" });
        if (response && response.images) {
            backgroundResources = response.images;
        }
    } catch (e) {
        console.error("[Grok Saver] Failed to get images from background:", e);
    }

    console.log("[Grok Saver] Debug: Background resources found:", backgroundResources.length);

    // Also mix in Performance API for good measure (though redundant now)
    const perfResources = performance.getEntriesByType('resource').map(r => r.name);
    const combinedResources = new Set([...backgroundResources, ...perfResources]);

    combinedResources.forEach(resName => {
        // We only care about images. Sometimes initiatorType is 'img', 'css', or 'other' (fetch)
        // We rely on the URL pattern to yield an ID.
        const idMatch = resName.match(/\/([a-f0-9\-]+)(_thumbnail)?\.(jpg|jpeg|png|webp)/i);
        if (idMatch && idMatch[1]) {
            const id = idMatch[1];
            if (!seenIds.has(id)) {
                // Determine if video from name
                const isVideo = resName.includes("share-videos");

                // Construct fallback metadata
                let hqUrl = null;
                if (isVideo) {
                    hqUrl = `https://imagine-public.x.ai/imagine-public/share-videos/${id}.mp4`;
                } else {
                    hqUrl = `https://imagine-public.x.ai/imagine-public/images/${id}.jpg?cache=1&dl=1`;
                }

                results.push({
                    src: resName,
                    hqUrl: hqUrl,
                    id: id,
                    prompt: "Unknown", // We missed the DOM element, so no prompt
                    isVideo: isVideo,
                    width: 0,
                    height: 0
                });
                seenIds.add(id);
            }
        }
    });

    // 3. Last Resort Fallback: Scan Deep DOM (including Shadow Roots)
    // The previous simple scan failed, so we must go deeper.
    console.log("[Grok Saver] Starting Deep DOM Scan...");
    const allElements = deepQueryAll(['img', 'div', 'span', 'a']);

    console.log(`[Grok Saver] Debug: Deep Scan found ${allElements.length} candidate elements.`);

    allElements.forEach(el => {
        let src = null;
        if (el.tagName === 'IMG') {
            src = el.src;
        } else {
            // Check background image
            const style = window.getComputedStyle(el);
            const bg = style.backgroundImage;
            if (bg && bg.startsWith('url(')) {
                src = bg.slice(5, -2); // Remove url("...") wrapper
            }
        }

        if (!src) return;

        // Extract ID from URL or Data URI
        let id = null;
        let isDataUri = src.startsWith("data:image/");

        // 1. Check for standard Grok/Twitter URL ID (Filter out profile pictures explicitly)
        // Profile pictures follow pattern .../profile-picture.webp
        if (!isDataUri && !src.includes("profile-picture")) {
            const idMatch = src.match(/\/([a-f0-9\-]+)(_thumbnail)?\.(jpg|jpeg|png|webp)/i);
            if (idMatch && idMatch[1]) {
                id = idMatch[1];
            }
        }

        // 2. Check for Data URI (Base64)
        if (isDataUri) {
            // Generate a simple hash for the ID since there is no filenam
            // Only capture large enough images (skip tiny icons/avatars/loading placeholders < ~30KB)
            if (src.length > 30000) {
                let hash = 0;
                for (let i = 0; i < src.length; i++) {
                    hash = ((hash << 5) - hash) + src.charCodeAt(i);
                    hash |= 0;
                }
                id = "base64_" + Math.abs(hash);
            }
        }

        if (id) {
            if (!seenIds.has(id)) {
                // Try to find prompt from the DOM element context (Same logic as injectHQButtons)
                let prompt = "Unknown";
                try {
                    const section = el.closest('[id^="imagine-masonry-section-"]');
                    if (section) {
                        const promptEl = section.querySelector('div.sticky > span');
                        if (promptEl) prompt = promptEl.textContent.trim();
                    }
                } catch (e) {
                    // Ignore DOM errors
                }

                // Construct metadata
                let isVideo = src.includes("share-videos");
                let hqUrl = null;

                if (isDataUri) {
                    hqUrl = src;
                } else if (isVideo) {
                    hqUrl = `https://imagine-public.x.ai/imagine-public/share-videos/${id}.mp4`;
                } else {
                    hqUrl = `https://imagine-public.x.ai/imagine-public/images/${id}.jpg?cache=1&dl=1`;
                }

                results.push({
                    src: src,
                    hqUrl: hqUrl,
                    id: id,
                    prompt: prompt,
                    isVideo: isVideo,
                    width: el.naturalWidth || 0,
                    height: el.naturalHeight || 0
                });
                seenIds.add(id);
            }
        } else {
            // Debug: Why are we rejecting this?
            if (results.length < 5 && !src.includes("profile-picture") && src.length > 5000) {
                console.log("[Grok Saver] Debug: Rejected Candidate URL (No ID match):", src.substring(0, 100) + "...");
            }
        }
    });

    console.log(`[Grok Saver] Found ${results.length} images (Map + Resource + Deep Fallback).`);
    return results;
}

// Helper to traverse Shadow DOMs
function deepQueryAll(selectors, root = document) {
    let results = [];

    // 1. Scan current root
    selectors.forEach(sel => {
        results.push(...Array.from(root.querySelectorAll(sel)));
    });

    // 2. Find all children with Shadow Roots and recurse
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    while (walker.nextNode()) {
        const el = walker.currentNode;
        if (el.shadowRoot) {
            results.push(...deepQueryAll(selectors, el.shadowRoot));
        }
    }
    return results;

}

function extractMetadata(img, promptText) {
    let id = "unknown";
    const src = img.src;
    let isVideo = false;

    // 1. Infer Video type from thumbnail URL pattern
    // e.g. .../share-videos/{ID}_thumbnail.jpg
    if (src.includes("share-videos")) {
        isVideo = true;
    }

    // 2. Extract ID
    // Matches both .../images/{ID}.jpg and .../share-videos/{ID}_thumbnail.jpg
    const idMatch = src.match(/\/([a-f0-9\-]+)(_thumbnail)?\.(jpg|jpeg|png|webp)/i);
    if (idMatch && idMatch[1]) {
        id = idMatch[1];
    }

    // 3. Determine HQ URL
    // Priority: Explicit Video Tag -> Constructed Video URL -> Constructed Image URL
    let hqUrl = null;

    // Look for video element (best source)
    const container = img.parentElement; // Stick to closest parent to avoid finding neighbor videos
    if (container) {
        const video = container.querySelector('video');
        if (video && video.src) {
            hqUrl = video.src;
            // Ensure flag is set if we found a tag
            isVideo = true;
        }
    }

    // Fallback Construction
    if (!hqUrl && id !== "unknown") {
        if (isVideo) {
            // Construct Video URL (Guessing .mp4)
            // Pattern: https://imagine-public.x.ai/imagine-public/share-videos/{ID}.mp4
            // Removing ?cache=1 to be safe, though usually fine.
            hqUrl = `https://imagine-public.x.ai/imagine-public/share-videos/${id}.mp4`;
        } else {
            // Construct Image URL
            hqUrl = `https://imagine-public.x.ai/imagine-public/images/${id}.jpg?cache=1&dl=1`;
        }
    }

    return { id, hqUrl, prompt: promptText, isVideo };
}

function injectHQButtons() {
    const images = document.querySelectorAll('img[alt="Generated image"]');
    images.forEach(img => {
        // ALWAYS extract metadata first to ensure session map is populated
        const section = img.closest('[id^="imagine-masonry-section-"]');
        if (!section) return;

        let prompt = "Unknown";
        if (section) {
            const promptEl = section.querySelector('div.sticky > span');
            if (promptEl) prompt = promptEl.textContent.trim();
        }

        const metadata = extractMetadata(img, prompt);

        // Persist to session map (handles virtualization)
        if (metadata.id && metadata.id !== "unknown") {
            const existing = sessionImageMap.get(metadata.id);
            // Update if new or if we found a better prompt (e.g. previous was Unknown)
            if (!existing || (existing.prompt === "Unknown" && prompt !== "Unknown")) {
                sessionImageMap.set(metadata.id, {
                    src: img.src,
                    hqUrl: metadata.hqUrl,
                    id: metadata.id,
                    prompt: prompt,
                    isVideo: metadata.isVideo,
                    width: img.naturalWidth,
                    height: img.naturalHeight
                });
            }
        }

        if (processedImages.has(img)) return;

        // Find the container to stick relative positioning on
        const container = img.parentElement;
        if (!container) return;

        // Check if button already exists (from previous script instances)
        if (container.querySelector('.grok-saver-hq-btn')) {
            processedImages.add(img);
            return;
        }

        // Ensure container can hold absolute children
        if (getComputedStyle(container).position === 'static') {
            container.style.position = 'relative';
        }

        // Check if button already exists happens AFTER metadata extraction now


        // Create Button
        const btn = document.createElement('div');
        btn.textContent = "HQ";
        btn.className = "grok-saver-hq-btn"; // Mark for finding later
        btn.style.position = 'absolute';
        btn.style.top = '12px';
        btn.style.right = '12px';
        btn.style.backgroundColor = 'rgba(0, 0, 0, 0.7)';
        btn.style.color = '#fff';
        btn.style.padding = '6px 10px';
        btn.style.borderRadius = '20px';
        btn.style.cursor = 'pointer';
        btn.style.fontFamily = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
        btn.style.fontWeight = '600';
        btn.style.fontSize = '12px';
        btn.style.zIndex = '9999';
        btn.style.backdropFilter = 'blur(4px)';
        btn.style.border = '1px solid rgba(255,255,255,0.2)';
        btn.style.boxShadow = '0 2px 4px rgba(0,0,0,0.2)';
        btn.style.transition = 'all 0.2s ease';
        btn.title = "Download High Quality";

        btn.onmouseover = () => {
            btn.style.backgroundColor = 'white';
            btn.style.color = 'black';
            btn.style.transform = 'scale(1.05)';
        };
        btn.onmouseout = () => {
            btn.style.backgroundColor = 'rgba(0, 0, 0, 0.7)';
            btn.style.color = 'white';
            btn.style.transform = 'scale(1)';
        };

        btn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();

            btn.textContent = "⏳";

            // Send download request
            chrome.runtime.sendMessage({
                action: "downloadImages",
                images: [{
                    src: img.src,
                    hqUrl: metadata.hqUrl,
                    id: metadata.id,
                    prompt: prompt,
                    isVideo: metadata.isVideo
                }],
                settings: { folderStructure: "{Date}/{Prompt}", flatten: false }
            }, (response) => {
                if (response && response.success) {
                    btn.textContent = "✅";
                    setTimeout(() => btn.textContent = "HQ", 2000);
                } else {
                    btn.textContent = "❌";
                    console.error("[Grok Saver] Download missed:", response ? response.error : "Unknown error");
                    setTimeout(() => btn.textContent = "HQ", 2000);
                }
            });
        });

        container.appendChild(btn);
        processedImages.add(img);
    });
}

// Observer for infinite scroll
const observer = new MutationObserver((mutations) => {
    injectHQButtons();
});

observer.observe(document.body, { childList: true, subtree: true });

// Initial injection
injectHQButtons();
