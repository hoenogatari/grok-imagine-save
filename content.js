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
            }, () => {
                btn.textContent = "✅";
                setTimeout(() => btn.textContent = "HQ", 2000);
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
