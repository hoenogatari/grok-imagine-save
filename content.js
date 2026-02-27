// Listen for save requests
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === "getImages") {
        const data = scrapeImages();
        sendResponse({ images: data });
    }
});

// Store processed images to avoid double buttons
const processedImages = new WeakSet();

function scrapeImages() {
    const results = [];
    const sections = document.querySelectorAll('[id^="imagine-masonry-section-"]');

    sections.forEach(section => {
        let prompt = "Unknown";
        const promptEl = section.querySelector('div.sticky > span');
        if (promptEl) {
            prompt = promptEl.textContent.trim();
        }

        const images = section.querySelectorAll('img[alt="Generated image"]');

        images.forEach(img => {
            if (img.src) {
                const metadata = extractMetadata(img, prompt);
                results.push({
                    src: img.src,
                    hqUrl: metadata.hqUrl,
                    id: metadata.id,
                    prompt: prompt,
                    isVideo: metadata.isVideo,
                    width: img.naturalWidth,
                    height: img.naturalHeight
                });
            }
        });
    });

    console.log(`[Grok Saver] Found ${results.length} images.`);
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

        // Extract metadata for this specific image
        // Find prompt again
        // STRICT CHECK: Only inject if we are inside an Imagine Masonry Section
        // This prevents buttons from appearing on the Home Page/Feed where images are low res/videos w/o metadata
        const section = img.closest('[id^="imagine-masonry-section-"]');
        if (!section) return;

        let prompt = "Unknown";
        if (section) {
            const promptEl = section.querySelector('div.sticky > span');
            if (promptEl) prompt = promptEl.textContent.trim();
        }

        const metadata = extractMetadata(img, prompt);

        // Create Button
        const btn = document.createElement('div');
        btn.textContent = "HQ";
        btn.className = "grok-saver-hq-btn"; // Mark for finding later

        // CSS Reset & Absolute Left Alignment
        btn.style.cssText = `
            position: absolute !important;
            top: 16px !important;
            left: 16px !important;
            right: auto !important;
            margin: 0 !important;
            background-color: rgba(0, 0, 0, 0.6) !important;
            color: #fff !important;
            border-radius: 50% !important;
            cursor: pointer !important;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif !important;
            font-weight: 600 !important;
            font-size: 11px !important;
            z-index: 9999 !important;
            backdrop-filter: blur(4px) !important;
            border: 1px solid rgba(255,255,255,0.2) !important;
            box-shadow: 0 2px 4px rgba(0,0,0,0.2) !important;
            transition: all 0.2s ease !important;
            display: flex !important;
            align-items: center !important;
            justify-content: center !important;
            width: 28px !important;
            height: 28px !important;
            box-sizing: border-box !important;
            letter-spacing: -0.5px !important;
            opacity: 0 !important;
            pointer-events: auto !important;
        `;
        btn.title = "Download High Quality";

        btn.onmouseover = () => {
            btn.style.setProperty('background-color', 'rgba(255, 255, 255, 0.9)', 'important');
            btn.style.setProperty('color', '#000', 'important');
            btn.style.setProperty('transform', 'scale(1.1)', 'important');
            btn.style.setProperty('opacity', '1', 'important');
        };
        btn.onmouseout = () => {
            btn.style.setProperty('background-color', 'rgba(0, 0, 0, 0.6)', 'important');
            btn.style.setProperty('color', '#fff', 'important');
            btn.style.setProperty('transform', 'scale(1)', 'important');
        };

        container.addEventListener('mouseenter', () => {
            btn.style.setProperty('opacity', '1', 'important');
        });

        container.addEventListener('mouseleave', () => {
            btn.style.setProperty('opacity', '0', 'important');
        });

        btn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();

            btn.textContent = "⏳";

            // Get persisted folder format before downloading
            chrome.storage.local.get(['folderFormat'], function (result) {
                const folderFormat = result.folderFormat || "{Date}/{Prompt}";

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
                    settings: { folderStructure: folderFormat, flatten: false }
                }, () => {
                    btn.textContent = "✅";
                    setTimeout(() => btn.textContent = "HQ", 2000);
                });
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
