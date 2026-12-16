(() => {
      "use strict";

      const fileInput = document.getElementById("file-input");
      const pageGrid = document.getElementById("page-grid");
      const emptyState = document.getElementById("empty-state");
      const pageCount = document.getElementById("page-count");
      const undoButton = document.getElementById("undo-action");
      const redoButton = document.getElementById("redo-action");
      const addFilesButton = document.getElementById("add-files");
      const chooseFilesButton = document.getElementById("choose-files");
      const clearButton = document.getElementById("clear-pages");
      const saveButton = document.getElementById("save-pdf");
      const downloadButton = document.getElementById("download-pdf");
      const printButton = document.getElementById("print-pdf");
      const printFrame = document.getElementById("print-frame");
      const dropZone = document.getElementById("drop-zone");
      const status = document.getElementById("status");
      const pagePreviewOverlay = document.getElementById("page-preview-overlay");
      const pagePreviewTitle = document.getElementById("page-preview-title");
      const pagePreviewContent = document.getElementById("page-preview-content");
      const pagePreviewClose = document.getElementById("page-preview-close");
      const previousPageButton = document.getElementById("preview-previous-page");
      const nextPageButton = document.getElementById("preview-next-page");
      const previewPagePosition = document.getElementById("preview-page-position");
      const previewZoomOutButton = document.getElementById("preview-zoom-out");
      const previewZoomInButton = document.getElementById("preview-zoom-in");
      const previewZoomFitButton = document.getElementById("preview-zoom-fit");
      const previewZoomLevel = document.getElementById("preview-zoom-level");
      const annotationColorInput = document.getElementById("annotation-color");
      const annotationColorOption = document.getElementById("annotation-color-option");
      const annotationSizeInput = document.getElementById("annotation-size");
      const annotationSizeOption = document.getElementById("annotation-size-option");
      const annotationSizeValue = document.getElementById("annotation-size-value");
      const annotationSizeLabel = document.getElementById("annotation-size-label");
      const annotationFeedback = document.getElementById("annotation-feedback");
      const previewUndoButton = document.getElementById("preview-undo");
      const previewRedoButton = document.getElementById("preview-redo");
      const annotationToolButtons = Array.from(document.querySelectorAll("[data-annotation-tool]"));
      const pages = [];
      const undoStack = [];
      const redoStack = [];
      const thumbnailQueue = [];
      const thumbnailDocuments = new Map();
      const sourceFileHandles = new Map();
      const thumbnailJobs = new WeakMap();
      const thumbnailViewports = new WeakMap();
      const historyLimit = 100;
      const thumbnailDocumentLimit = 3;
      const maxConcurrentThumbnailRenders = 2;
      const annotationSizes = { text: 16, draw: 4, highlight: 5, erase: 18 };
      const annotationColors = { text: "#202124", draw: "#e34b65", highlight: "#ffe45c" };
      let nextPageId = 0;
      let nextDocumentId = 0;
      let nextHue = Math.floor(Math.random() * 360);
      let dragPageId = null;
      let isLoading = false;
      let previewRequestId = 0;
      let activePreviewPageId = null;
      let activePreviewViewport = null;
      let activePreviewBounds = null;
      let activePreviewOutputScale = 1;
      let activePreviewFitScale = 1;
      let activePreviewPdf = null;
      let activePreviewPdfPage = null;
      let activePreviewTextContent = null;
      let activePreviewRenderTask = null;
      let previewQualityTimer = null;
      let previewRenderVersion = 0;
      let previewZoom = 1;
      let annotationLayer = null;
      let textLayer = null;
      let selectedAnnotationTool = "view";
      let activeStroke = null;
      let activeEraser = null;
      let activeTextTransform = null;
      let selectedTextAnnotationId = null;
      let pendingHighlightClick = null;
      let highlightClickTimer = null;
      let highlightMeasureContext = null;
      let nextAnnotationId = 0;
      let nextPdfAnnotationId = 0;
      let activeThumbnailRenders = 0;
      let printFrameUrl = null;

      const thumbnailObserver = "IntersectionObserver" in window
        ? new IntersectionObserver(entries => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            thumbnailObserver.unobserve(entry.target);
            const job = thumbnailJobs.get(entry.target);
            if (job) enqueueThumbnailRender(job);
          }
        }, { rootMargin: "500px 0px" })
        : null;

      if (window.pdfjsLib) {
        pdfjsLib.GlobalWorkerOptions.workerSrc =
          "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
      }

      function setStatus(message, kind) {
        status.textContent = message;
        status.className = "status" + (kind ? " " + kind : "");
      }

      function closePagePreview() {
        commitPendingHighlightClick();
        previewRequestId++;
        if (previewQualityTimer) clearTimeout(previewQualityTimer);
        previewQualityTimer = null;
        previewRenderVersion++;
        if (activePreviewRenderTask) activePreviewRenderTask.cancel();
        activePreviewRenderTask = null;
        if (activePreviewPdf) activePreviewPdf.destroy();
        activePreviewPdf = null;
        activePreviewPdfPage = null;
        activePreviewTextContent = null;
        pagePreviewOverlay.hidden = true;
        pagePreviewContent.replaceChildren();
        activePreviewPageId = null;
        activePreviewViewport = null;
        activePreviewBounds = null;
        annotationLayer = null;
        textLayer = null;
        activeStroke = null;
        activeEraser = null;
        activeTextTransform = null;
        selectedTextAnnotationId = null;
      }

      function commitPendingHighlightClick() {
        if (highlightClickTimer) clearTimeout(highlightClickTimer);
        highlightClickTimer = null;
        const pending = pendingHighlightClick;
        pendingHighlightClick = null;
        if (pending && pending.pageId === activePreviewPageId) saveAnnotation(pending.annotation);
      }

      function discardPendingHighlightClick() {
        if (highlightClickTimer) clearTimeout(highlightClickTimer);
        highlightClickTimer = null;
        pendingHighlightClick = null;
      }

      function printPdf(bytes) {
        if (printFrameUrl) URL.revokeObjectURL(printFrameUrl);
        const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
        printFrameUrl = url;
        printFrame.onload = () => {
          if (printFrameUrl !== url) return;
          printFrame.onload = null;
          try {
            const printWindow = printFrame.contentWindow;
            if (!printWindow) throw new Error("The PDF print frame is not available.");
            printWindow.addEventListener("afterprint", () => {
              if (printFrameUrl !== url) return;
              printFrameUrl = null;
              printFrame.src = "about:blank";
              URL.revokeObjectURL(url);
              if (!printButton.disabled) printButton.focus();
            }, { once: true });
            printWindow.focus();
            printWindow.print();
          } catch (error) {
            console.error("Could not open the browser print dialog:", error);
            setStatus("Could not open the browser print dialog.", "error");
            if (printFrameUrl === url) {
              printFrameUrl = null;
              printFrame.src = "about:blank";
              URL.revokeObjectURL(url);
            }
          }
        };
        printFrame.src = url;
      }

      async function showPagePreview(page) {
        commitPendingHighlightClick();
        if (previewQualityTimer) clearTimeout(previewQualityTimer);
        previewQualityTimer = null;
        previewRenderVersion++;
        if (activePreviewRenderTask) activePreviewRenderTask.cancel();
        activePreviewRenderTask = null;
        if (activePreviewPdf) activePreviewPdf.destroy();
        activePreviewPdf = null;
        activePreviewPdfPage = null;
        activePreviewTextContent = null;
        const requestId = ++previewRequestId;
        activePreviewPageId = page.id;
        selectedTextAnnotationId = null;
        activePreviewViewport = null;
        activePreviewBounds = null;
        annotationLayer = null;
        textLayer = null;
        activeStroke = null;
        activeEraser = null;
        activeTextTransform = null;
        selectedAnnotationTool = "view";
        annotationToolButtons.forEach(button => {
          const active = button.dataset.annotationTool === selectedAnnotationTool;
          button.classList.toggle("is-active", active);
          button.setAttribute("aria-pressed", String(active));
        });
        pagePreviewTitle.textContent = page.fileName + " — Page " + (page.pageIndex + 1);
        updatePreviewNavigation();
        pagePreviewContent.replaceChildren();
        const loading = document.createElement("span");
        loading.className = "page-loading";
        loading.textContent = "Loading full-page preview…";
        pagePreviewContent.appendChild(loading);
        pagePreviewOverlay.hidden = false;
        updateZoomControls();
        pagePreviewClose.focus();

        if (!window.pdfjsLib) {
          loading.textContent = "Preview unavailable. Check your internet connection and reload the page.";
          return;
        }

        let pdf;
        let renderTask;
        try {
          pdf = await pdfjsLib.getDocument({ data: page.bytes.slice() }).promise;
          const pdfPage = await pdf.getPage(page.pageIndex + 1);
          const textContentPromise = pdfPage.getTextContent().catch(error => {
            if (requestId === previewRequestId) {
              console.error("Could not read page text for click highlighting:", error);
              annotationFeedback.textContent = "Click highlighting is unavailable on this page. Drag to highlight.";
            }
            return null;
          });
          const baseViewport = pdfPage.getViewport({ scale: 1 });
          const availableWidth = Math.max(100, pagePreviewContent.clientWidth - 32);
          const availableHeight = Math.max(100, pagePreviewContent.clientHeight - 32);
          const fitScale = Math.min(availableWidth / baseViewport.width, availableHeight / baseViewport.height);
          const renderScale = fitScale;
          const maxDimensionScale = Math.min(
            4096 / (baseViewport.width * renderScale),
            4096 / (baseViewport.height * renderScale)
          );
          const outputScale = Math.min(
            (window.devicePixelRatio || 1) * previewZoom,
            4,
            maxDimensionScale
          );
          const viewport = pdfPage.getViewport({ scale: renderScale * outputScale });
          const [left, bottom, right, top] = viewport.viewBox;
          const canvas = document.createElement("canvas");
          canvas.width = Math.ceil(viewport.width);
          canvas.height = Math.ceil(viewport.height);
          canvas.style.width = (viewport.width / outputScale) + "px";
          canvas.style.height = (viewport.height / outputScale) + "px";
          renderTask = pdfPage.render({ canvasContext: canvas.getContext("2d"), viewport });
          activePreviewRenderTask = renderTask;
          await renderTask.promise;
          if (activePreviewRenderTask === renderTask) activePreviewRenderTask = null;
          if (requestId !== previewRequestId || pagePreviewOverlay.hidden) return;
          const surface = document.createElement("div");
          surface.className = "page-edit-surface";
          surface.dataset.baseWidth = String(viewport.width / outputScale);
          surface.dataset.baseHeight = String(viewport.height / outputScale);
          surface.dataset.zoomOffsetX = "0";
          surface.dataset.zoomOffsetY = "0";
          const layerStack = document.createElement("div");
          layerStack.className = "page-edit-layer-stack";
          layerStack.style.width = canvas.style.width;
          layerStack.style.height = canvas.style.height;
          annotationLayer = document.createElement("canvas");
          annotationLayer.className = "page-annotation-layer";
          annotationLayer.width = canvas.width;
          annotationLayer.height = canvas.height;
          textLayer = document.createElement("div");
          textLayer.className = "page-text-layer";
          layerStack.append(canvas, annotationLayer, textLayer);
          surface.appendChild(layerStack);
          pagePreviewContent.replaceChildren(surface);
          activePreviewViewport = viewport;
          activePreviewBounds = { left, bottom, right, top };
          activePreviewOutputScale = outputScale;
          activePreviewFitScale = fitScale;
          applyPreviewZoom(null, true);
          annotationLayer.addEventListener("pointerdown", handleAnnotationPointerDown);
          annotationLayer.addEventListener("pointermove", handleAnnotationPointerMove);
          annotationLayer.addEventListener("pointerup", finishAnnotationStroke);
          annotationLayer.addEventListener("pointercancel", finishAnnotationStroke);
          updateAnnotationToolState();
          renderAnnotationLayer();
          activePreviewPdf = pdf;
          activePreviewPdfPage = pdfPage;
          textContentPromise.then(content => {
            if (content && requestId === previewRequestId && activePreviewPdfPage === pdfPage) {
              activePreviewTextContent = content;
            }
          });
          pdf = null;
          if (outputScale + 0.01 < Math.min((window.devicePixelRatio || 1) * previewZoom, 4, maxDimensionScale)) {
            schedulePreviewQualityRender();
          }
        } catch (error) {
          if (error.name !== "RenderingCancelledException") {
            if (requestId === previewRequestId && !pagePreviewOverlay.hidden) {
              loading.textContent = "Could not render this page preview.";
            }
            console.error("Could not render full-page preview:", error);
          }
        } finally {
          if (activePreviewRenderTask === renderTask) activePreviewRenderTask = null;
          if (pdf) pdf.destroy();
        }
      }

      function getActivePreviewPage() {
        return pages.find(page => page.id === activePreviewPageId);
      }

      function updatePreviewNavigation() {
        const index = pages.findIndex(page => page.id === activePreviewPageId);
        previewPagePosition.textContent = index < 0 ? "0 / 0" : (index + 1) + " / " + pages.length;
        previousPageButton.disabled = index <= 0;
        nextPageButton.disabled = index < 0 || index >= pages.length - 1;
      }

      function navigatePreviewPage(direction) {
        const index = pages.findIndex(page => page.id === activePreviewPageId);
        const page = pages[index + direction];
        if (page) showPagePreview(page);
      }

      function updateZoomControls() {
        previewZoomLevel.textContent = Math.round(previewZoom * 100) + "%";
        previewZoomOutButton.disabled = previewZoom <= 0.5;
        previewZoomInButton.disabled = previewZoom >= 3;
      }

      function getZoomAnchor(clientX, clientY) {
        if (!annotationLayer || !activePreviewViewport) return null;
        const bounds = annotationLayer.getBoundingClientRect();
        const canvasX = Math.max(0, Math.min(annotationLayer.width,
          (clientX - bounds.left) * activePreviewOutputScale / previewZoom));
        const canvasY = Math.max(0, Math.min(annotationLayer.height,
          (clientY - bounds.top) * activePreviewOutputScale / previewZoom));
        const [x, y] = activePreviewViewport.convertToPdfPoint(canvasX, canvasY);
        return {
          point: {
            x: Math.max(activePreviewBounds.left, Math.min(activePreviewBounds.right, x)),
            y: Math.max(activePreviewBounds.bottom, Math.min(activePreviewBounds.top, y))
          },
          clientX,
          clientY
        };
      }

      function applyPreviewZoom(anchor, resetScroll) {
        const surface = pagePreviewContent.querySelector(".page-edit-surface");
        if (!surface) return;
        const layerStack = surface.querySelector(".page-edit-layer-stack");
        const baseWidth = Number(surface.dataset.baseWidth);
        const baseHeight = Number(surface.dataset.baseHeight);
        surface.style.width = (baseWidth * previewZoom) + "px";
        surface.style.height = (baseHeight * previewZoom) + "px";
        layerStack.style.transform = "scale(" + previewZoom + ")";
        if (resetScroll) {
          surface.dataset.zoomOffsetX = "0";
          surface.dataset.zoomOffsetY = "0";
          surface.style.transform = "translate(0px, 0px)";
          pagePreviewContent.scrollLeft = 0;
          pagePreviewContent.scrollTop = 0;
        } else if (anchor && activePreviewViewport) {
          const [anchorX, anchorY] = activePreviewViewport.convertToViewportPoint(
            anchor.point.x,
            anchor.point.y
          );
          const surfaceBounds = surface.getBoundingClientRect();
          pagePreviewContent.scrollLeft +=
            surfaceBounds.left + anchorX / activePreviewOutputScale * previewZoom - anchor.clientX;
          pagePreviewContent.scrollTop +=
            surfaceBounds.top + anchorY / activePreviewOutputScale * previewZoom - anchor.clientY;
          const adjustedBounds = surface.getBoundingClientRect();
          const offsetX = Number(surface.dataset.zoomOffsetX) +
            anchor.clientX - (adjustedBounds.left + anchorX / activePreviewOutputScale * previewZoom);
          const offsetY = Number(surface.dataset.zoomOffsetY) +
            anchor.clientY - (adjustedBounds.top + anchorY / activePreviewOutputScale * previewZoom);
          surface.dataset.zoomOffsetX = String(offsetX);
          surface.dataset.zoomOffsetY = String(offsetY);
          surface.style.transform = "translate(" + offsetX + "px, " + offsetY + "px)";
        }
      }

      function schedulePreviewQualityRender() {
        if (previewQualityTimer) clearTimeout(previewQualityTimer);
        const renderVersion = ++previewRenderVersion;
        const pageId = activePreviewPageId;
        if (activePreviewRenderTask && activePreviewPdfPage) {
          activePreviewRenderTask.cancel();
          activePreviewRenderTask = null;
        }
        previewQualityTimer = setTimeout(() => {
          previewQualityTimer = null;
          renderPreviewAtCurrentZoom(pageId, renderVersion);
        }, 180);
      }

      async function renderPreviewAtCurrentZoom(pageId, renderVersion) {
        const pdfPage = activePreviewPdfPage;
        if (!pdfPage || pageId !== activePreviewPageId || pagePreviewOverlay.hidden) return;
        if (activeStroke || activeEraser || activeTextTransform) {
          schedulePreviewQualityRender();
          return;
        }

        const baseViewport = pdfPage.getViewport({ scale: activePreviewFitScale });
        const maxDimensionScale = Math.min(4096 / baseViewport.width, 4096 / baseViewport.height);
        const outputScale = Math.min(
          (window.devicePixelRatio || 1) * previewZoom,
          4,
          maxDimensionScale
        );
        if (outputScale <= activePreviewOutputScale + 0.01) return;

        let renderTask;
        try {
          const viewport = pdfPage.getViewport({ scale: activePreviewFitScale * outputScale });
          const canvas = document.createElement("canvas");
          canvas.width = Math.ceil(viewport.width);
          canvas.height = Math.ceil(viewport.height);
          canvas.style.width = (viewport.width / outputScale) + "px";
          canvas.style.height = (viewport.height / outputScale) + "px";
          renderTask = pdfPage.render({ canvasContext: canvas.getContext("2d"), viewport });
          activePreviewRenderTask = renderTask;
          await renderTask.promise;
          if (renderVersion !== previewRenderVersion ||
              pageId !== activePreviewPageId || pagePreviewOverlay.hidden) return;

          const surface = pagePreviewContent.querySelector(".page-edit-surface");
          const layerStack = surface && surface.querySelector(".page-edit-layer-stack");
          const oldCanvas = layerStack && layerStack.querySelector("canvas:not(.page-annotation-layer)");
          const oldAnnotationLayer = annotationLayer;
          if (!layerStack || !oldCanvas || !oldAnnotationLayer) return;

          const nextAnnotationLayer = document.createElement("canvas");
          nextAnnotationLayer.className = "page-annotation-layer";
          nextAnnotationLayer.width = canvas.width;
          nextAnnotationLayer.height = canvas.height;
          layerStack.replaceChild(canvas, oldCanvas);
          layerStack.replaceChild(nextAnnotationLayer, oldAnnotationLayer);
          layerStack.style.width = canvas.style.width;
          layerStack.style.height = canvas.style.height;
          annotationLayer = nextAnnotationLayer;
          activePreviewViewport = viewport;
          activePreviewBounds = {
            left: viewport.viewBox[0],
            bottom: viewport.viewBox[1],
            right: viewport.viewBox[2],
            top: viewport.viewBox[3]
          };
          activePreviewOutputScale = outputScale;
          annotationLayer.addEventListener("pointerdown", handleAnnotationPointerDown);
          annotationLayer.addEventListener("pointermove", handleAnnotationPointerMove);
          annotationLayer.addEventListener("pointerup", finishAnnotationStroke);
          annotationLayer.addEventListener("pointercancel", finishAnnotationStroke);
          updateAnnotationToolState();
          renderInkLayer();
        } catch (error) {
          if (error.name !== "RenderingCancelledException" && renderVersion === previewRenderVersion) {
            annotationFeedback.textContent = "Could not sharpen the page preview.";
            console.error("Could not sharpen the page preview:", error);
          }
        } finally {
          if (activePreviewRenderTask === renderTask) activePreviewRenderTask = null;
        }
      }

      function setPreviewZoom(zoom, anchor, resetScroll) {
        const nextZoom = Math.max(0.5, Math.min(3, Math.round(zoom * 100) / 100));
        if (nextZoom === previewZoom) return;
        previewZoom = nextZoom;
        updateZoomControls();
        applyPreviewZoom(anchor, Boolean(resetScroll));
        if (pagePreviewContent.querySelector(".page-edit-surface")) {
          schedulePreviewQualityRender();
        }
      }

      function updateAnnotationToolState() {
        annotationToolButtons.forEach(button => {
          const active = button.dataset.annotationTool === selectedAnnotationTool;
          button.classList.toggle("is-active", active);
          button.setAttribute("aria-pressed", String(active));
        });
        const isTextTool = selectedAnnotationTool === "text";
        annotationSizeInput.disabled = selectedAnnotationTool === "view" || isTextTool;
        annotationColorInput.disabled = selectedAnnotationTool === "view" || isTextTool || selectedAnnotationTool === "erase";
        annotationSizeOption.hidden = selectedAnnotationTool === "view" || isTextTool;
        annotationColorOption.hidden = selectedAnnotationTool === "view" || isTextTool || selectedAnnotationTool === "erase";
        annotationSizeLabel.textContent = selectedAnnotationTool === "text" ? "Text size" :
          selectedAnnotationTool === "erase" ? "Eraser size" : "Stroke size";
        if (!annotationLayer) return;
        annotationLayer.parentElement.parentElement.dataset.annotationTool = selectedAnnotationTool;
        annotationLayer.style.pointerEvents = selectedAnnotationTool === "view" ? "none" : "auto";
        annotationLayer.style.cursor = selectedAnnotationTool === "text" ? "text" :
          selectedAnnotationTool === "erase" ? "cell" :
            selectedAnnotationTool === "view" ? "default" : "crosshair";
      }

      function annotationViewportPointFromEvent(event) {
        const bounds = annotationLayer.getBoundingClientRect();
        const x = (event.clientX - bounds.left) * activePreviewOutputScale / previewZoom;
        const y = (event.clientY - bounds.top) * activePreviewOutputScale / previewZoom;
        return { x, y };
      }

      function annotationPointFromEvent(event) {
        const point = annotationViewportPointFromEvent(event);
        const [pdfX, pdfY] = activePreviewViewport.convertToPdfPoint(point.x, point.y);
        return { x: pdfX, y: pdfY };
      }

      function getTextRunGeometry(item, viewport) {
        if (!item || typeof item.str !== "string" || !item.str.trim() || !item.transform) return null;
        const [a, b, c, d, e, f] = item.transform;
        const [va, vb, vc, vd, ve, vf] = viewport.transform;
        const transform = [
          va * a + vc * b,
          vb * a + vd * b,
          va * c + vc * d,
          vb * c + vd * d,
          va * e + vc * f + ve,
          vb * e + vd * f + vf
        ];
        const width = Math.abs(item.width * viewport.scale);
        const height = Math.hypot(transform[2], transform[3]);
        const directionLength = Math.hypot(transform[0], transform[1]);
        if (!width || !height || !directionLength) return null;
        const baseline = { x: transform[4], y: transform[5] };
        const direction = { x: transform[0] / directionLength, y: transform[1] / directionLength };
        const up = { x: transform[2] / height, y: transform[3] / height };
        const end = { x: baseline.x + direction.x * width, y: baseline.y + direction.y * width };
        const corners = [
          baseline,
          end,
          { x: baseline.x + up.x * height, y: baseline.y + up.y * height },
          { x: end.x + up.x * height, y: end.y + up.y * height }
        ];
        return {
          item,
          baseline,
          direction,
          up,
          width,
          height,
          bounds: {
            left: Math.min(...corners.map(point => point.x)),
            right: Math.max(...corners.map(point => point.x)),
            top: Math.min(...corners.map(point => point.y)),
            bottom: Math.max(...corners.map(point => point.y))
          }
        };
      }

      function getTextRunWords(run) {
        if (!highlightMeasureContext) {
          highlightMeasureContext = document.createElement("canvas").getContext("2d");
        }
        const style = activePreviewTextContent.styles[run.item.fontName];
        highlightMeasureContext.font = Math.max(1, run.height) + "px " +
          (style && style.fontFamily ? style.fontFamily : "sans-serif");
        const measuredWidth = highlightMeasureContext.measureText(run.item.str).width;
        const useMeasuredWidth = Number.isFinite(measuredWidth) && measuredWidth > 0;
        const fallbackWidth = Math.max(1, run.item.str.length);
        const offsetFor = index => {
          const ratio = useMeasuredWidth
            ? highlightMeasureContext.measureText(run.item.str.slice(0, index)).width / measuredWidth
            : index / fallbackWidth;
          return Math.max(0, Math.min(run.width, ratio * run.width));
        };
        const words = [];
        const wordPattern = /\S+/g;
        let match;
        while ((match = wordPattern.exec(run.item.str)) !== null) {
          const startRatio = offsetFor(match.index) / run.width;
          const endRatio = offsetFor(match.index + match[0].length) / run.width;
          words.push(run.item.dir === "rtl"
            ? { start: (1 - endRatio) * run.width, end: (1 - startRatio) * run.width }
            : { start: startRatio * run.width, end: endRatio * run.width });
        }
        return words;
      }

      function textRunSegmentBounds(run, start, end) {
        const startPoint = {
          x: run.baseline.x + run.direction.x * start,
          y: run.baseline.y + run.direction.y * start
        };
        const endPoint = {
          x: run.baseline.x + run.direction.x * end,
          y: run.baseline.y + run.direction.y * end
        };
        const corners = [
          startPoint,
          endPoint,
          { x: startPoint.x + run.up.x * run.height, y: startPoint.y + run.up.y * run.height },
          { x: endPoint.x + run.up.x * run.height, y: endPoint.y + run.up.y * run.height }
        ];
        return {
          left: Math.min(...corners.map(point => point.x)),
          right: Math.max(...corners.map(point => point.x)),
          top: Math.min(...corners.map(point => point.y)),
          bottom: Math.max(...corners.map(point => point.y))
        };
      }

      function findTextWordAt(point) {
        if (!activePreviewTextContent || !activePreviewViewport) return null;
        const runs = activePreviewTextContent.items
          .map(item => getTextRunGeometry(item, activePreviewViewport))
          .filter(Boolean);
        let hit = null;
        let hitArea = Infinity;
        for (const run of runs) {
          for (const word of getTextRunWords(run)) {
            const bounds = textRunSegmentBounds(run, word.start, word.end);
            if (point.x < bounds.left - 1 || point.x > bounds.right + 1 ||
                point.y < bounds.top - 1 || point.y > bounds.bottom + 1) continue;
            const area = (bounds.right - bounds.left) * (bounds.bottom - bounds.top);
            if (area < hitArea) {
              hit = { run, word, runs };
              hitArea = area;
            }
          }
        }
        return hit;
      }

      function makeTextHighlightAnnotation(start, end, color, height) {
        const viewport = activePreviewViewport;
        const size = Math.max(1, Math.min(
          Number(annotationSizeInput.value),
          height / viewport.scale / 3
        ));
        return {
          type: "highlight",
          color,
          size,
          points: [start, end].map(point => {
            const [x, y] = viewport.convertToPdfPoint(point.x, point.y);
            return { x, y };
          })
        };
      }

      function createTextHighlight(point, color, wholeLine) {
        const hit = findTextWordAt(point);
        if (!hit) return null;
        if (!wholeLine) {
          const midline = hit.run.height / 2;
          const start = {
            x: hit.run.baseline.x + hit.run.direction.x * hit.word.start + hit.run.up.x * midline,
            y: hit.run.baseline.y + hit.run.direction.y * hit.word.start + hit.run.up.y * midline
          };
          const end = {
            x: hit.run.baseline.x + hit.run.direction.x * hit.word.end + hit.run.up.x * midline,
            y: hit.run.baseline.y + hit.run.direction.y * hit.word.end + hit.run.up.y * midline
          };
          return makeTextHighlightAnnotation(start, end, color, hit.run.height);
        }

        const target = hit.run;
        const lineRuns = hit.runs
          .filter(run => Math.abs(run.baseline.y - target.baseline.y) <=
            Math.max(2, Math.min(run.height, target.height) * 0.4))
          .sort((left, right) => left.bounds.left - right.bounds.left);
        const targetIndex = lineRuns.findIndex(run => run.item === target.item);
        if (targetIndex < 0) return null;
        const gapLimit = Math.max(12, target.height * 2);
        let first = targetIndex;
        let last = targetIndex;
        while (first > 0 && lineRuns[first].bounds.left - lineRuns[first - 1].bounds.right <= gapLimit) first--;
        while (last + 1 < lineRuns.length &&
               lineRuns[last + 1].bounds.left - lineRuns[last].bounds.right <= gapLimit) last++;
        const selectedRuns = lineRuns.slice(first, last + 1);
        const left = Math.min(...selectedRuns.map(run => run.bounds.left));
        const right = Math.max(...selectedRuns.map(run => run.bounds.right));
        const top = Math.min(...selectedRuns.map(run => run.bounds.top));
        const bottom = Math.max(...selectedRuns.map(run => run.bounds.bottom));
        return makeTextHighlightAnnotation(
          { x: left, y: (top + bottom) / 2 },
          { x: right, y: (top + bottom) / 2 },
          color,
          Math.max(...selectedRuns.map(run => run.height))
        );
      }

      function queueHighlightClick(annotation, event) {
        const now = performance.now();
        const point = { x: event.clientX, y: event.clientY };
        if (pendingHighlightClick &&
            pendingHighlightClick.pageId === activePreviewPageId &&
            now - pendingHighlightClick.createdAt <= 400 &&
            Math.hypot(point.x - pendingHighlightClick.clientPoint.x,
              point.y - pendingHighlightClick.clientPoint.y) <= 24) {
          discardPendingHighlightClick();
          const lineAnnotation = createTextHighlight(
            annotationViewportPointFromEvent(event),
            annotation.color,
            true
          );
          saveAnnotation(lineAnnotation || annotation);
          return;
        }

        commitPendingHighlightClick();
        pendingHighlightClick = {
          annotation,
          clientPoint: point,
          createdAt: now,
          pageId: activePreviewPageId
        };
        renderAnnotationLayer();
        highlightClickTimer = setTimeout(commitPendingHighlightClick, 400);
      }

      function drawAnnotation(context, annotation, viewport) {
        const targetViewport = viewport || activePreviewViewport;
        const scale = targetViewport.scale;
        context.save();
        context.fillStyle = annotation.color;
        context.strokeStyle = annotation.color;

        const points = annotation.points.map(point => {
          const [x, y] = targetViewport.convertToViewportPoint(point.x, point.y);
          return { x, y };
        });
        if (!points.length) {
          context.restore();
          return;
        }
        const width = (annotation.type === "highlight" ? annotation.size * 3 : annotation.size) * scale;
        context.globalAlpha = annotation.type === "highlight" ? 0.32 : 1;
        context.lineWidth = width;
        context.lineCap = "round";
        context.lineJoin = "round";
        context.beginPath();
        context.moveTo(points[0].x, points[0].y);
        for (let index = 1; index < points.length; index++) {
          context.lineTo(points[index].x, points[index].y);
        }
        if (points.length === 1) {
          context.arc(points[0].x, points[0].y, width / 2, 0, Math.PI * 2);
          context.fill();
        } else {
          context.stroke();
        }
        context.restore();
      }

      function drawThumbnailText(context, annotation, viewport) {
        const fontFamily = annotation.fontFamily === "TimesRoman"
          ? '"Times New Roman", Times, serif'
          : annotation.fontFamily === "Courier" ? '"Courier New", Courier, monospace' : "Arial, Helvetica, sans-serif";
        const fontSize = annotation.size * viewport.scale;
        const maxWidth = Math.max(1, annotation.boxWidth * viewport.scale);
        const [x, top] = viewport.convertToViewportPoint(annotation.x, annotation.y);
        const lineHeight = fontSize * 1.25;
        const text = normalizeAnnotationText(annotation.text);
        context.save();
        context.fillStyle = annotation.color;
        context.font = [
          annotation.italic ? "italic" : "",
          annotation.bold ? "bold" : "",
          fontSize + "px",
          fontFamily
        ].filter(Boolean).join(" ");
        context.textBaseline = "alphabetic";
        const lines = [];
        for (const paragraph of text.split("\n")) {
          let line = "";
          const tokens = paragraph.match(/\s+|[^\s]+/g) || [];
          for (const token of tokens) {
            const candidate = line + token;
            if (line && context.measureText(candidate).width > maxWidth) {
              lines.push(line.trimEnd());
              line = token.trimStart();
            } else {
              line = candidate;
            }
            if (context.measureText(line).width > maxWidth) {
              let segment = "";
              for (const character of line) {
                if (segment && context.measureText(segment + character).width > maxWidth) {
                  lines.push(segment);
                  segment = character;
                } else {
                  segment += character;
                }
              }
              line = segment;
            }
          }
          lines.push(line);
        }
        lines.forEach((line, index) => {
          const baseline = top + fontSize * 0.9 + index * lineHeight;
          context.fillText(line, x, baseline);
          const lineWidth = Math.min(maxWidth, context.measureText(line).width);
          const decorationThickness = Math.max(0.5, fontSize / 18);
          if (annotation.underline) {
            context.fillRect(x, baseline + fontSize * 0.12, lineWidth, decorationThickness);
          }
          if (annotation.strikethrough) {
            context.fillRect(x, baseline - fontSize * 0.3, lineWidth, decorationThickness);
          }
        });
        context.restore();
      }

      function renderPageAnnotations(context, page, viewport) {
        context.clearRect(0, 0, context.canvas.width, context.canvas.height);
        (page.annotations || []).forEach(annotation => {
          if (annotation.type === "text") drawThumbnailText(context, annotation, viewport);
          else drawAnnotation(context, annotation, viewport);
        });
      }

      function refreshPageThumbnail(page) {
        const card = pageGrid.querySelector('[data-page-id="' + page.id + '"]');
        const canvas = card && card.querySelector(".page-thumbnail-annotations");
        const viewport = canvas && thumbnailViewports.get(canvas);
        if (canvas && viewport) {
          renderPageAnnotations(canvas.getContext("2d"), page, viewport);
        }
      }

      function renderAnnotationLayer() {
        renderInkLayer();
        renderTextAnnotations();
      }

      function renderInkLayer() {
        if (!annotationLayer || !activePreviewViewport) return;
        const context = annotationLayer.getContext("2d");
        context.clearRect(0, 0, annotationLayer.width, annotationLayer.height);
        const page = getActivePreviewPage();
        if (!page) return;
        (page.annotations || []).filter(annotation => annotation.type !== "text")
          .forEach(annotation => drawAnnotation(context, annotation));
        if (activeStroke) drawAnnotation(context, activeStroke);
        if (pendingHighlightClick && pendingHighlightClick.pageId === activePreviewPageId) {
          drawAnnotation(context, pendingHighlightClick.annotation);
        }
      }

      function positionTextAnnotation(annotation, element) {
        const bounds = activePreviewBounds;
        const scale = activePreviewViewport.scale / activePreviewOutputScale;
        const pageWidth = bounds.right - bounds.left;
        annotation.boxWidth = Math.min(pageWidth, Math.max(Math.min(90, pageWidth), annotation.boxWidth));
        annotation.x = Math.max(bounds.left, Math.min(bounds.right - annotation.boxWidth, annotation.x));
        element.style.width = (Math.max(90, annotation.boxWidth * scale) + 2) + "px";
        element.style.fontSize = (annotation.size * scale) + "px";
        const content = element.querySelector(".page-text-content");
        const minimumHeight = content && content.textContent
          ? annotation.size * scale * 1.3
          : 20;
        let contentHeight = 0;
        if (content) {
          const previousHeight = content.style.height;
          const previousPlaceholder = content.dataset.placeholder;
          content.style.height = "auto";
          content.dataset.placeholder = "";
          contentHeight = content.scrollHeight;
          content.style.height = previousHeight;
          content.dataset.placeholder = previousPlaceholder;
        }
        const boxHeight = Math.max(minimumHeight, contentHeight + 2);
        const minimumY = bounds.bottom + boxHeight / scale;
        annotation.y = Math.max(minimumY, Math.min(bounds.top, annotation.y));
        const [x, y] = activePreviewViewport.convertToViewportPoint(annotation.x, annotation.y);
        element.style.left = (x / activePreviewOutputScale - 1) + "px";
        element.style.height = boxHeight + "px";
        element.style.color = annotation.color;
        element.style.top = (y / activePreviewOutputScale - 1) + "px";
        positionTextControls(element);
      }

      function positionTextControls(element) {
        const controls = element.querySelector(".page-text-controls");
        if (!controls || !element.classList.contains("is-selected")) return;
        const previewBounds = pagePreviewContent.getBoundingClientRect();
        const zoom = Math.max(0.5, previewZoom);
        controls.style.maxWidth = Math.max(120, Math.min(520, (previewBounds.width - 16) / zoom)) + "px";
        const elementBounds = element.getBoundingClientRect();
        const controlsWidth = controls.getBoundingClientRect().width;
        const minimumLeft = previewBounds.left + 8;
        const maximumLeft = Math.max(minimumLeft, previewBounds.right - controlsWidth - 8);
        const left = Math.max(minimumLeft, Math.min(elementBounds.left, maximumLeft));
        controls.style.left = ((left - elementBounds.left) / zoom) + "px";
      }

      function selectTextAnnotation(annotationId) {
        selectedTextAnnotationId = annotationId;
        if (!textLayer) return;
        textLayer.querySelectorAll(".page-text-annotation").forEach(element => {
          const selected = Number(element.dataset.annotationId) === annotationId;
          element.classList.toggle("is-selected", selected);
          element.title = selected ? "Drag the border to move this text box" : "";
          if (selected) positionTextControls(element);
        });
      }

      function updateTextStyle(annotationId, property, value) {
        const page = getActivePreviewPage();
        const annotation = page && page.annotations.find(item =>
          item.type === "text" && item.id === annotationId
        );
        if (!annotation || annotation[property] === value) return;
        recordUndo(snapshotPages());
        annotation[property] = value;
        renderAnnotationLayer();
        refreshPageThumbnail(page);
        updateToolbar();
        annotationFeedback.textContent = "Text formatting updated.";
      }

      function renderTextAnnotations() {
        if (!textLayer || !activePreviewViewport) return;
        textLayer.replaceChildren();
        const page = getActivePreviewPage();
        if (!page) return;
        for (const annotation of page.annotations || []) {
          if (annotation.type !== "text") continue;
          const box = document.createElement("div");
          box.className = "page-text-annotation";
          box.dataset.annotationId = String(annotation.id);
          box.classList.toggle("is-selected", annotation.id === selectedTextAnnotationId);
          box.title = annotation.id === selectedTextAnnotationId
            ? "Drag the border to move this text box" : "";

          const controls = document.createElement("div");
          controls.className = "page-text-controls text-format-toolbar";
          controls.setAttribute("role", "toolbar");
          controls.setAttribute("aria-label", "Text formatting");

          const colorControl = document.createElement("label");
          colorControl.className = "text-format-color";
          colorControl.title = "Text color";
          colorControl.setAttribute("aria-label", "Text color");
          const colorGlyph = document.createElement("span");
          colorGlyph.className = "text-format-color-glyph";
          colorGlyph.textContent = "A";
          const colorSwatch = document.createElement("span");
          colorSwatch.className = "text-format-color-swatch";
          colorSwatch.style.backgroundColor = annotation.color;
          const colorInput = document.createElement("input");
          colorInput.type = "color";
          colorInput.value = annotation.color;
          colorInput.setAttribute("aria-label", "Text color");
          colorInput.addEventListener("change", () =>
            updateTextStyle(annotation.id, "color", colorInput.value)
          );
          colorControl.append(colorGlyph, colorSwatch, colorInput);
          controls.appendChild(colorControl);

          const fontFamily = document.createElement("select");
          fontFamily.className = "text-format-font-family";
          fontFamily.setAttribute("aria-label", "Font family");
          fontFamily.title = "Font family";
          fontFamily.innerHTML = '<option value="Helvetica">Arial</option><option value="TimesRoman">Times New Roman</option><option value="Courier">Courier New</option>';
          fontFamily.value = annotation.fontFamily || "Helvetica";
          fontFamily.addEventListener("change", () =>
            updateTextStyle(annotation.id, "fontFamily", fontFamily.value)
          );
          controls.appendChild(fontFamily);

          const addFormatButton = (label, title, className, content, action) => {
            const button = document.createElement("button");
            button.className = "text-format-button" + (className ? " " + className : "");
            button.type = "button";
            button.setAttribute("aria-label", label);
            button.title = title;
            button.innerHTML = content;
            button.addEventListener("click", action);
            controls.appendChild(button);
            return button;
          };
          const addSeparator = () => {
            const separator = document.createElement("span");
            separator.className = "text-format-separator";
            separator.setAttribute("aria-hidden", "true");
            controls.appendChild(separator);
          };

          addFormatButton(
            "Increase font size",
            "Increase font size",
            "",
            '<span class="format-size-icon">A<sup>+</sup></span>',
            () => updateTextStyle(annotation.id, "size", Math.min(72, annotation.size + 2))
          );
          addFormatButton(
            "Decrease font size",
            "Decrease font size",
            "",
            '<span class="format-size-icon">A<sup>−</sup></span>',
            () => updateTextStyle(annotation.id, "size", Math.max(6, annotation.size - 2))
          );
          addSeparator();
          addFormatButton(
            "Decrease character spacing",
            "Decrease character spacing",
            "",
            '<span class="format-spacing-icon">AV<sup>−</sup></span>',
            () => updateTextStyle(annotation.id, "letterSpacing",
              Math.max(-1.5, Number((Number(annotation.letterSpacing || 0) - 0.25).toFixed(2))))
          );
          addFormatButton(
            "Increase character spacing",
            "Increase character spacing",
            "",
            '<span class="format-spacing-icon">AV<sup>+</sup></span>',
            () => updateTextStyle(annotation.id, "letterSpacing",
              Math.min(5, Number((Number(annotation.letterSpacing || 0) + 0.25).toFixed(2))))
          );
          addSeparator();
          const boldButton = addFormatButton(
            "Bold",
            "Bold",
            "text-format-bold",
            "B",
            () => updateTextStyle(annotation.id, "bold", !annotation.bold)
          );
          boldButton.setAttribute("aria-pressed", String(Boolean(annotation.bold)));
          const italicButton = addFormatButton(
            "Italic",
            "Italic",
            "text-format-italic",
            "I",
            () => updateTextStyle(annotation.id, "italic", !annotation.italic)
          );
          italicButton.setAttribute("aria-pressed", String(Boolean(annotation.italic)));
          addSeparator();
          const underlineButton = addFormatButton(
            "Underline",
            "Underline",
            "text-format-underline",
            "U",
            () => updateTextStyle(annotation.id, "underline", !annotation.underline)
          );
          underlineButton.setAttribute("aria-pressed", String(Boolean(annotation.underline)));
          const strikeButton = addFormatButton(
            "Strikethrough",
            "Strikethrough",
            "text-format-strikethrough",
            "S",
            () => updateTextStyle(annotation.id, "strikethrough", !annotation.strikethrough)
          );
          strikeButton.setAttribute("aria-pressed", String(Boolean(annotation.strikethrough)));
          addSeparator();
          addFormatButton(
            "Delete text box",
            "Delete text box",
            "text-format-delete",
            '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M4.5 6h11m-9.5 0 .6 10h7.8L15 6m-7-2h4l.7 2H7.3L8 4Zm1.5 5v4m3-4v4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
            () => deleteTextAnnotation(annotation.id)
          );

          const content = document.createElement("div");
          content.className = "page-text-content";
          content.contentEditable = "true";
          content.setAttribute("role", "textbox");
          content.setAttribute("aria-label", "Page text");
          content.setAttribute("aria-multiline", "true");
          content.dataset.placeholder = "Start typing here...";
          content.spellcheck = false;
          content.textContent = normalizeAnnotationText(annotation.text);
          content.style.fontFamily = annotationEditorFontFamily(annotation.fontFamily);
          content.style.fontWeight = annotation.bold ? "700" : "400";
          content.style.fontStyle = annotation.italic ? "italic" : "normal";
          const decorations = [];
          if (annotation.underline) decorations.push("underline");
          if (annotation.strikethrough) decorations.push("line-through");
          content.style.textDecorationLine = decorations.join(" ") || "none";
          content.style.letterSpacing = (Number(annotation.letterSpacing) || 0) *
            (activePreviewViewport.scale / activePreviewOutputScale) + "px";
          content.addEventListener("focus", () => selectTextAnnotation(annotation.id));
          content.addEventListener("input", () => {
            const activePage = getActivePreviewPage();
            const currentAnnotation = activePage &&
              activePage.annotations.find(item => item.id === annotation.id);
            if (currentAnnotation) {
              currentAnnotation.text = normalizeAnnotationText(content.innerText);
              positionTextAnnotation(currentAnnotation, box);
              refreshPageThumbnail(activePage);
            }
          });
          content.addEventListener("paste", event => {
            const clipboardText = event.clipboardData && event.clipboardData.getData("text/plain");
            if (clipboardText === undefined || clipboardText === null) return;
            event.preventDefault();
            const selection = window.getSelection();
            const range = selection && selection.rangeCount ? selection.getRangeAt(0) : null;
            const textNode = document.createTextNode(normalizeAnnotationText(clipboardText));
            if (range && content.contains(range.startContainer)) {
              range.deleteContents();
              range.insertNode(textNode);
              range.setStartAfter(textNode);
              range.collapse(true);
              selection.removeAllRanges();
              selection.addRange(range);
            } else {
              content.appendChild(textNode);
            }
            content.dispatchEvent(new Event("input", { bubbles: true }));
          });

          const widthHandle = document.createElement("button");
          widthHandle.className = "page-text-resize-handle page-text-resize-width-handle";
          widthHandle.type = "button";
          widthHandle.setAttribute("aria-label", "Resize text box width");
          widthHandle.title = "Drag to change text box width";
          widthHandle.addEventListener("pointerdown", event => startTextTransform(event, annotation.id, "resize-width"));
          box.addEventListener("pointerdown", event => {
            if (event.target === box) startTextTransform(event, annotation.id, "move");
          });
          box.addEventListener("click", event => {
            if (event.target === box) content.focus();
            selectTextAnnotation(annotation.id);
          });
          box.append(controls, content, widthHandle);
          textLayer.appendChild(box);
          positionTextAnnotation(annotation, box);
        }
      }

      function deleteTextAnnotation(annotationId) {
        const page = getActivePreviewPage();
        const index = page && page.annotations.findIndex(annotation =>
          annotation.type === "text" && annotation.id === annotationId
        );
        if (!page || index === -1) return;
        recordUndo(snapshotPages());
        page.annotations.splice(index, 1);
        renderAnnotationLayer();
        refreshPageThumbnail(page);
        updateToolbar();
        annotationFeedback.textContent = "Text box deleted. Undo can restore it.";
      }

      function startTextTransform(event, annotationId, mode) {
        if (event.button !== 0 || !activePreviewViewport) return;
        event.preventDefault();
        event.stopPropagation();
        const page = getActivePreviewPage();
        const annotation = page && page.annotations.find(item => item.id === annotationId);
        const element = textLayer && textLayer.querySelector(
          '[data-annotation-id="' + annotationId + '"]'
        );
        if (!annotation || !element) return;
        selectTextAnnotation(annotationId);
        activeTextTransform = {
          annotationId,
          pointerId: event.pointerId,
          mode,
          startPoint: annotationPointFromEvent(event),
          startClientX: event.clientX,
          startX: annotation.x,
          startY: annotation.y,
          startBoxWidth: annotation.boxWidth,
          changed: false
        };
        event.currentTarget.setPointerCapture(event.pointerId);
      }

      function handleTextTransformMove(event) {
        if (!activeTextTransform || activeTextTransform.pointerId !== event.pointerId) return;
        const page = getActivePreviewPage();
        const annotation = page && page.annotations.find(item => item.id === activeTextTransform.annotationId);
        const element = textLayer && textLayer.querySelector(
          '[data-annotation-id="' + activeTextTransform.annotationId + '"]'
        );
        if (!annotation || !element) return;

        const transform = activeTextTransform;
        let nextX = transform.startX;
        let nextY = transform.startY;
        let nextWidth = transform.startBoxWidth;
        if (transform.mode === "move") {
          const point = annotationPointFromEvent(event);
          nextX += point.x - transform.startPoint.x;
          nextY += point.y - transform.startPoint.y;
        } else if (transform.mode === "resize-width") {
          const scale = activePreviewViewport.scale / activePreviewOutputScale * previewZoom;
          const availableWidth = activePreviewBounds.right - annotation.x;
          nextWidth = Math.max(
            Math.min(90, availableWidth),
            Math.min(availableWidth, transform.startBoxWidth +
              (event.clientX - transform.startClientX) / scale)
          );
        }
        if (!transform.changed &&
            Math.abs(nextX - transform.startX) < 0.5 &&
            Math.abs(nextY - transform.startY) < 0.5 &&
            Math.abs(nextWidth - transform.startBoxWidth) < 0.5) return;
        if (!transform.changed) {
          recordUndo(snapshotPages());
          transform.changed = true;
        }
        annotation.x = nextX;
        annotation.y = nextY;
        annotation.boxWidth = nextWidth;
        positionTextAnnotation(annotation, element);
      }

      function finishTextTransform(event) {
        if (!activeTextTransform || activeTextTransform.pointerId !== event.pointerId) return;
        const changed = activeTextTransform.changed;
        const mode = activeTextTransform.mode;
        activeTextTransform = null;
        if (!changed) return;
        const page = getActivePreviewPage();
        if (page) refreshPageThumbnail(page);
        updateToolbar();
        annotationFeedback.textContent = mode === "move" ? "Text moved." : "Text box resized.";
      }

      function saveAnnotation(annotation) {
        const page = getActivePreviewPage();
        if (!page) return;
        recordUndo(snapshotPages());
        if (!page.annotations) page.annotations = [];
        page.annotations.push(annotation);
        renderAnnotationLayer();
        refreshPageThumbnail(page);
        updateToolbar();
        annotationFeedback.textContent = "Edit added. It will be included in the merged PDF.";
      }

      function distanceToSegment(point, start, end) {
        const dx = end.x - start.x;
        const dy = end.y - start.y;
        const lengthSquared = dx * dx + dy * dy;
        if (lengthSquared === 0) return Math.hypot(point.x - start.x, point.y - start.y);
        const projection = Math.max(0, Math.min(1,
          ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared
        ));
        return Math.hypot(point.x - (start.x + projection * dx), point.y - (start.y + projection * dy));
      }

      function eraseAnnotationsAt(point) {
        const page = getActivePreviewPage();
        if (!page) return false;
        const scale = activePreviewViewport.scale / activePreviewOutputScale;
        const eraseRadius = Number(annotationSizeInput.value) / (2 * scale);
        const hit = annotation => {
          if (annotation.type === "text" || !annotation.points || !annotation.points.length) return false;
          const strokeRadius = (annotation.type === "highlight" ? annotation.size * 3 : annotation.size) / 2;
          const threshold = eraseRadius + strokeRadius;
          if (annotation.points.length === 1) {
            return Math.hypot(point.x - annotation.points[0].x, point.y - annotation.points[0].y) <= threshold;
          }
          for (let index = 1; index < annotation.points.length; index++) {
            if (distanceToSegment(point, annotation.points[index - 1], annotation.points[index]) <= threshold) return true;
          }
          return false;
        };
        const remaining = page.annotations.filter(annotation => !hit(annotation));
        if (remaining.length === page.annotations.length) return false;
        if (!activeEraser.changed) {
          recordUndo(snapshotPages());
          activeEraser.changed = true;
        }
        page.annotations.splice(0, page.annotations.length, ...remaining);
        renderAnnotationLayer();
        refreshPageThumbnail(page);
        return true;
      }

      function handleAnnotationPointerDown(event) {
        if (event.button !== 0 || selectedAnnotationTool === "view" || !activePreviewViewport) return;
        event.preventDefault();
        const point = annotationPointFromEvent(event);
        const color = annotationColorInput.value;
        const size = Number(annotationSizeInput.value);
        if (selectedAnnotationTool === "erase") {
          activeEraser = { pointerId: event.pointerId, changed: false };
          annotationLayer.setPointerCapture(event.pointerId);
          eraseAnnotationsAt(point);
          return;
        }
        if (selectedAnnotationTool === "text") {
          const annotation = {
            id: nextAnnotationId++,
            type: "text",
            text: "",
            x: point.x,
            y: point.y,
            color,
            size,
            bold: false,
            italic: false,
            underline: false,
            strikethrough: false,
            fontFamily: "Helvetica",
            letterSpacing: 0,
            boxWidth: Math.min(180, activePreviewBounds.right - point.x)
          };
          selectedTextAnnotationId = annotation.id;
          saveAnnotation(annotation);
          const editor = textLayer.querySelector(
            '[data-annotation-id="' + annotation.id + '"] .page-text-content'
          );
          if (editor) editor.focus();
          annotationFeedback.textContent = "Type in the box. Drag the border to move it or the right handle to resize its width. Height grows with the text.";
          return;
        }
        activeStroke = {
          type: selectedAnnotationTool,
          color,
          size,
          points: [point],
          pointerId: event.pointerId,
          startClientX: event.clientX,
          startClientY: event.clientY,
          startViewportPoint: annotationViewportPointFromEvent(event),
          didDrag: false
        };
        annotationLayer.setPointerCapture(event.pointerId);
        renderAnnotationLayer();
      }

      function handleAnnotationPointerMove(event) {
        if (activeEraser && activeEraser.pointerId === event.pointerId) {
          eraseAnnotationsAt(annotationPointFromEvent(event));
          return;
        }
        if (!activeStroke || activeStroke.pointerId !== event.pointerId) return;
        if (Math.hypot(
          event.clientX - activeStroke.startClientX,
          event.clientY - activeStroke.startClientY
        ) >= 3) {
          activeStroke.didDrag = true;
        }
        const point = annotationPointFromEvent(event);
        const lastPoint = activeStroke.points[activeStroke.points.length - 1];
        if (Math.hypot(point.x - lastPoint.x, point.y - lastPoint.y) < 0.5) return;
        activeStroke.points.push(point);
        renderAnnotationLayer();
      }

      function finishAnnotationStroke(event) {
        if (activeEraser && activeEraser.pointerId === event.pointerId) {
          const changed = activeEraser.changed;
          activeEraser = null;
          if (changed) {
            updateToolbar();
            annotationFeedback.textContent = "Marks erased. Undo can restore them.";
          }
          return;
        }
        if (!activeStroke || activeStroke.pointerId !== event.pointerId) return;
        const stroke = activeStroke;
        activeStroke = null;
        if (stroke.type === "highlight" && !stroke.didDrag) {
          const wordAnnotation = createTextHighlight(stroke.startViewportPoint, stroke.color, false);
          queueHighlightClick(
            wordAnnotation || {
              type: stroke.type,
              color: stroke.color,
              size: stroke.size,
              points: [stroke.points[0]]
            },
            event
          );
          return;
        }
        const annotation = {
          type: stroke.type,
          color: stroke.color,
          size: stroke.size,
          points: stroke.points
        };
        saveAnnotation(annotation);
      }

      function updateToolbar() {
        const count = pages.length;
        pageCount.innerHTML = "<strong>" + count + "</strong> " + (count === 1 ? "page" : "pages");
        emptyState.hidden = count > 0;
        clearButton.disabled = count === 0 || isLoading;
        const sourceCount = new Set(pages.map(page => page.documentId)).size;
        saveButton.disabled = count === 0 || isLoading || sourceCount !== 1;
        saveButton.title = sourceCount > 1
          ? "Save is unavailable when pages from multiple PDFs are included. Use Download to export them."
          : "Save the edits to the single source PDF when supported.";
        downloadButton.disabled = count === 0 || isLoading;
        printButton.disabled = count === 0 || isLoading;
        addFilesButton.disabled = isLoading;
        chooseFilesButton.disabled = isLoading;
        undoButton.disabled = undoStack.length === 0 || isLoading;
        redoButton.disabled = redoStack.length === 0 || isLoading;
        previewUndoButton.disabled = undoStack.length === 0 || isLoading;
        previewRedoButton.disabled = redoStack.length === 0 || isLoading;
      }

      function recordUndo(snapshot) {
        undoStack.push(snapshot);
        if (undoStack.length > historyLimit) undoStack.shift();
        redoStack.length = 0;
      }

      function snapshotPages() {
        return pages.map(page => ({
          ...page,
          annotations: (page.annotations || []).map(annotation => ({
            ...annotation,
            points: annotation.points ? annotation.points.map(point => ({ ...point })) : undefined
          }))
        }));
      }

      function restoreHistory(source, destination, action) {
        if (isLoading || source.length === 0) return;
        destination.push(snapshotPages());
        if (destination.length > historyLimit) destination.shift();
        const snapshot = source.pop();
        pages.splice(0, pages.length, ...snapshot);
        pageGrid.replaceChildren();
        const cards = document.createDocumentFragment();
        pages.forEach(page => createPageCard(page, cards));
        pageGrid.appendChild(cards);
        if (activePreviewPageId !== null) {
          if (getActivePreviewPage()) {
            renderAnnotationLayer();
            updatePreviewNavigation();
          }
          else closePagePreview();
        }
        updateToolbar();
        setStatus(action + " complete.", "");
        annotationFeedback.textContent = action + " complete.";
      }

      function randomColor() {
        const hue = nextHue % 360;
        nextHue += 137.508;
        return "hsl(" + hue.toFixed(1) + " 72% 55%)";
      }

      function createPageCard(page, container) {
        const card = document.createElement("article");
        card.className = "page-card";
        card.draggable = true;
        card.dataset.pageId = String(page.id);
        card.style.setProperty("--page-color", page.color);
        card.setAttribute("aria-label", page.fileName + ", page " + (page.pageIndex + 1) + ". Drag to reorder or double-click to preview.");
        card.addEventListener("dblclick", event => {
          if (event.target.closest("button") || isLoading) return;
          showPagePreview(page);
        });

        const remove = document.createElement("button");
        remove.className = "page-remove";
        remove.type = "button";
        remove.setAttribute("aria-label", "Remove page " + (page.pageIndex + 1) + " from " + page.fileName);
        remove.title = "Remove page";
        remove.innerHTML = '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="m6 6 8 8m0-8-8 8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
        remove.addEventListener("click", () => {
          if (isLoading) return;
          const index = pages.findIndex(item => item.id === page.id);
          if (index !== -1) {
            recordUndo(snapshotPages());
            pages.splice(index, 1);
          }
          card.remove();
          updateToolbar();
          setStatus(pages.length ? "Page removed." : "All pages removed. Add PDFs to start again.", "");
        });

        const preview = document.createElement("div");
        preview.className = "page-preview";
        const loading = document.createElement("span");
        loading.className = "page-loading";
        loading.textContent = "Loading preview…";
        preview.appendChild(loading);

        const info = document.createElement("div");
        info.className = "page-info";
        const title = document.createElement("div");
        title.className = "page-title";
        const pageLabel = document.createElement("span");
        pageLabel.textContent = "Page " + (page.pageIndex + 1);
        title.appendChild(pageLabel);
        const source = document.createElement("div");
        source.className = "page-source";
        source.textContent = page.fileName;
        source.title = page.fileName;
        info.append(title, source);
        card.append(remove, preview, info);
        card.addEventListener("dragstart", event => {
          if (isLoading) {
            event.preventDefault();
            return;
          }
          dragPageId = page.id;
          card.classList.add("dragging");
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", String(page.id));
        });
        card.addEventListener("dragend", () => {
          card.classList.remove("dragging");
          pageGrid.querySelectorAll(".drag-before, .drag-after").forEach(element => {
            element.classList.remove("drag-before", "drag-after");
          });
          dragPageId = null;
        });
        card.addEventListener("dragover", event => {
          event.preventDefault();
          if (dragPageId === null || dragPageId === page.id) return;
          const rect = card.getBoundingClientRect();
          const after = event.clientX > rect.left + rect.width / 2;
          card.classList.toggle("drag-after", after);
          card.classList.toggle("drag-before", !after);
        });
        card.addEventListener("dragleave", () => card.classList.remove("drag-before", "drag-after"));
        card.addEventListener("drop", event => {
          event.preventDefault();
          const movingId = Number(event.dataTransfer.getData("text/plain")) || dragPageId;
          if (movingId === null || movingId === page.id) return;
          const movingCard = pageGrid.querySelector('[data-page-id="' + movingId + '"]');
          if (!movingCard) return;
          const rect = card.getBoundingClientRect();
          const after = event.clientX > rect.left + rect.width / 2;
          pageGrid.insertBefore(movingCard, after ? card.nextSibling : card);
          syncPageOrder();
        });

        (container || pageGrid).appendChild(card);
        renderPreview(page, preview, loading);
      }

      function renderPreview(page, preview, loading) {
        if (!window.pdfjsLib) {
          loading.textContent = "Preview unavailable";
          return;
        }
        const job = { page, preview, loading };
        thumbnailJobs.set(preview, job);
        if (thumbnailObserver) thumbnailObserver.observe(preview);
        else enqueueThumbnailRender(job);
      }

      function enqueueThumbnailRender(job) {
        thumbnailQueue.push(job);
        processThumbnailQueue();
      }

      function processThumbnailQueue() {
        while (activeThumbnailRenders < maxConcurrentThumbnailRenders && thumbnailQueue.length) {
          const job = thumbnailQueue.shift();
          activeThumbnailRenders++;
          renderPreviewNow(job.page, job.preview, job.loading).finally(() => {
            activeThumbnailRenders--;
            processThumbnailQueue();
          });
        }
      }

      async function acquireThumbnailPdf(page) {
        let entry = thumbnailDocuments.get(page.documentId);
        if (!entry) {
          entry = {
            active: 0,
            lastUsed: Date.now(),
            promise: pdfjsLib.getDocument({ data: page.bytes.slice() }).promise
          };
          thumbnailDocuments.set(page.documentId, entry);
        }
        entry.active++;
        entry.lastUsed = Date.now();
        try {
          const pdf = await entry.promise;
          return {
            pdf,
            release: () => {
              entry.active--;
              entry.lastUsed = Date.now();
              evictThumbnailDocuments();
            }
          };
        } catch (error) {
          entry.active--;
          if (thumbnailDocuments.get(page.documentId) === entry) {
            thumbnailDocuments.delete(page.documentId);
          }
          throw error;
        }
      }

      function evictThumbnailDocuments() {
        while (thumbnailDocuments.size > thumbnailDocumentLimit) {
          const oldest = Array.from(thumbnailDocuments.entries())
            .filter(([, entry]) => entry.active === 0)
            .sort((left, right) => left[1].lastUsed - right[1].lastUsed)[0];
          if (!oldest) return;
          thumbnailDocuments.delete(oldest[0]);
          oldest[1].promise.then(pdf => pdf.destroy()).catch(error => {
            console.error("Could not release a PDF thumbnail document:", error);
          });
        }
      }

      async function renderPreviewNow(page, preview, loading) {
        if (!loading.isConnected) return;
        let documentLease;
        try {
          documentLease = await acquireThumbnailPdf(page);
          const pdfPage = await documentLease.pdf.getPage(page.pageIndex + 1);
          const baseViewport = pdfPage.getViewport({ scale: 1 });
          const scale = Math.min(1.25, 210 / baseViewport.width, 290 / baseViewport.height);
          const viewport = pdfPage.getViewport({ scale });
          const canvas = document.createElement("canvas");
          canvas.width = Math.ceil(viewport.width);
          canvas.height = Math.ceil(viewport.height);
          await pdfPage.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
          if (!loading.isConnected) return;
          const annotationCanvas = document.createElement("canvas");
          annotationCanvas.className = "page-thumbnail-annotations";
          annotationCanvas.width = canvas.width;
          annotationCanvas.height = canvas.height;
          thumbnailViewports.set(annotationCanvas, viewport);
          renderPageAnnotations(annotationCanvas.getContext("2d"), page, viewport);
          loading.remove();
          preview.append(canvas, annotationCanvas);
        } catch (error) {
          if (loading.isConnected) {
            loading.textContent = "Preview unavailable";
            console.error("Could not render PDF page preview:", error);
          }
        } finally {
          if (documentLease) documentLease.release();
        }
      }

      function syncPageOrder() {
        const order = Array.from(pageGrid.children).map(card => Number(card.dataset.pageId));
        const ordered = order.map(id => pages.find(page => page.id === id)).filter(Boolean);
        if (ordered.length === pages.length && ordered.some((page, index) => page !== pages[index])) {
          recordUndo(snapshotPages());
        }
        pages.splice(0, pages.length, ...ordered);
        updateToolbar();
        if (activePreviewPageId !== null) updatePreviewNavigation();
      }

      function readPaperstackProject(attachments, expectedPageCount) {
        const projectFile = attachments && attachments["paperstack-project.json"];
        const baseFile = attachments && attachments["paperstack-base.pdf"];
        if (!projectFile && !baseFile) return { project: null, baseBytes: null, warning: "" };
        if (!projectFile || !baseFile || !projectFile.content || !baseFile.content) {
          return {
            project: null,
            baseBytes: null,
            warning: "This PDF has incomplete Paperstack edit data; its marks will remain part of the page."
          };
        }

        try {
          const project = JSON.parse(new TextDecoder().decode(projectFile.content));
          if (project.format !== "paperstack-editable-pdf" ||
              project.version !== 1 ||
              (project.nativeAnnotations !== undefined &&
                typeof project.nativeAnnotations !== "boolean") ||
              !Array.isArray(project.pages) ||
              project.pages.length !== expectedPageCount) {
            throw new Error("The project data does not match the PDF pages.");
          }
          const validAnnotations = project.pages.every(page =>
            page && Array.isArray(page.annotations) && page.annotations.every(annotation => {
              if (!annotation || typeof annotation !== "object" ||
                  !/^#[0-9a-f]{6}$/i.test(annotation.color || "")) return false;
              if (annotation.type === "text") {
                return typeof annotation.text === "string" &&
                  Number.isFinite(annotation.x) &&
                  Number.isFinite(annotation.y) &&
                  Number.isFinite(annotation.size) &&
                  Number.isFinite(annotation.boxWidth);
              }
              return (annotation.type === "draw" || annotation.type === "highlight") &&
                Number.isFinite(annotation.size) &&
                Array.isArray(annotation.points) &&
                annotation.points.length > 0 &&
                annotation.points.every(point =>
                  point && Number.isFinite(point.x) && Number.isFinite(point.y)
                );
            })
          );
          if (!validAnnotations) throw new Error("The project contains invalid annotation data.");
          return { project, baseBytes: baseFile.content, warning: "" };
        } catch (error) {
          console.error("Could not read Paperstack edit data:", error);
          return {
            project: null,
            baseBytes: null,
            warning: "Paperstack edit data could not be restored; its marks will remain part of the page."
          };
        }
      }

      function restoreProjectAnnotations(annotations) {
        return annotations.map(annotation => ({
          ...annotation,
          id: annotation.type === "text" ? nextAnnotationId++ : annotation.id,
          points: annotation.points ? annotation.points.map(point => ({ ...point })) : undefined
        }));
      }

      function pdfAnnotationColor(color, fallback) {
        if (!color || !Number.isFinite(color[0]) ||
            !Number.isFinite(color[1]) || !Number.isFinite(color[2])) return fallback;
        return "#" + [color[0], color[1], color[2]].map(component =>
          Math.max(0, Math.min(255, Math.round(component))).toString(16).padStart(2, "0")
        ).join("");
      }

      function pdfAnnotationSignature(annotation) {
        const supportedTypes = new Set(["FreeText", "Ink", "Highlight"]);
        if (!annotation || !supportedTypes.has(annotation.subtype)) return null;
        const round = value => Number.isFinite(value) ? Number(value.toFixed(3)) : null;
        const pointsSignature = points => (points || []).map(point => [
          round(point.x),
          round(point.y)
        ]);
        const signature = {
          subtype: annotation.subtype,
          rect: (annotation.rect || []).map(round),
          color: annotation.defaultAppearanceData
            ? annotation.defaultAppearanceData.fontColor || annotation.color
            : annotation.color
        };
        if (signature.color) {
          signature.color = [0, 1, 2].map(index => round(signature.color[index]));
        }
        if (annotation.subtype === "FreeText") {
          signature.contents = annotation.contentsObj && annotation.contentsObj.str;
          signature.fontSize = round(
            annotation.defaultAppearanceData && annotation.defaultAppearanceData.fontSize
          );
        } else if (annotation.subtype === "Ink") {
          signature.inkLists = (annotation.inkLists || []).map(pointsSignature);
          signature.width = round(annotation.borderStyle && annotation.borderStyle.width);
        } else {
          signature.quadPoints = (annotation.quadPoints || []).map(pointsSignature);
        }
        return JSON.stringify(signature);
      }

      function annotationsNotInBase(annotations, baseAnnotations) {
        const baseCounts = new Map();
        (baseAnnotations || []).forEach(annotation => {
          const signature = pdfAnnotationSignature(annotation);
          if (signature) baseCounts.set(signature, (baseCounts.get(signature) || 0) + 1);
        });
        return (annotations || []).filter(annotation => {
          const signature = pdfAnnotationSignature(annotation);
          if (!signature) return false;
          const count = baseCounts.get(signature) || 0;
          if (!count) return true;
          baseCounts.set(signature, count - 1);
          return false;
        });
      }

      function paperstackHighlightMatchesNative(projectAnnotation, nativeAnnotation) {
        if (projectAnnotation.type !== "highlight" ||
            nativeAnnotation.subtype !== "Highlight" ||
            !nativeAnnotation.contentsObj ||
            nativeAnnotation.contentsObj.str !== "Paperstack highlight" ||
            pdfAnnotationColor(nativeAnnotation.color, "").toLowerCase() !==
              projectAnnotation.color.toLowerCase()) return false;

        const points = projectAnnotation.points;
        const halfWidth = projectAnnotation.size * 1.5;
        const expectedBounds = [];
        const addSegmentBounds = (start, end) => {
          const dx = end.x - start.x;
          const dy = end.y - start.y;
          const length = Math.hypot(dx, dy) || 1;
          const normalX = -dy / length * halfWidth;
          const normalY = dx / length * halfWidth;
          const corners = [
            { x: start.x + normalX, y: start.y + normalY },
            { x: end.x + normalX, y: end.y + normalY },
            { x: start.x - normalX, y: start.y - normalY },
            { x: end.x - normalX, y: end.y - normalY }
          ];
          expectedBounds.push({
            left: Math.min(...corners.map(point => point.x)),
            bottom: Math.min(...corners.map(point => point.y)),
            right: Math.max(...corners.map(point => point.x)),
            top: Math.max(...corners.map(point => point.y))
          });
        };
        if (points.length === 1) {
          addSegmentBounds(
            { x: points[0].x - halfWidth, y: points[0].y },
            { x: points[0].x + halfWidth, y: points[0].y }
          );
        } else {
          for (let index = 1; index < points.length; index++) {
            addSegmentBounds(points[index - 1], points[index]);
          }
        }

        const actualBounds = (nativeAnnotation.quadPoints || []).flatMap(quad => {
          if (!Array.isArray(quad) || quad.length < 4 ||
              !quad.every(point => point &&
                Number.isFinite(point.x) && Number.isFinite(point.y))) return [];
          return [{
            left: Math.min(...quad.map(point => point.x)),
            bottom: Math.min(...quad.map(point => point.y)),
            right: Math.max(...quad.map(point => point.x)),
            top: Math.max(...quad.map(point => point.y))
          }];
        });
        if (expectedBounds.length !== actualBounds.length) return false;
        const used = new Set();
        return expectedBounds.every(expected => {
          const matchIndex = actualBounds.findIndex((actual, index) =>
            !used.has(index) &&
            ["left", "bottom", "right", "top"].every(edge =>
              Math.abs(actual[edge] - expected[edge]) < 0.1
            )
          );
          if (matchIndex === -1) return false;
          used.add(matchIndex);
          return true;
        });
      }

      function nativePdfAnnotationsToPaperstack(annotations) {
        const converted = [];
        (annotations || []).forEach(annotation => {
          const rect = annotation.rect;
          if (!Array.isArray(rect) || rect.length < 4 ||
              !rect.every(Number.isFinite)) return;
          const color = pdfAnnotationColor(annotation.color, "#202124");
          if (annotation.subtype === "FreeText") {
            const appearance = annotation.defaultAppearanceData || {};
            const contents = annotation.contentsObj && annotation.contentsObj.str;
            if (typeof contents !== "string") return;
            const fontName = String(appearance.fontName || "").toLowerCase();
            const parsedSize = Number(appearance.fontSize);
            const size = parsedSize > 0
              ? parsedSize
              : Math.max(6, (rect[3] - rect[1]) / 1.2);
            converted.push({
              id: nextAnnotationId++,
              type: "text",
              text: contents,
              x: rect[0],
              y: rect[3],
              color: pdfAnnotationColor(appearance.fontColor, color),
              size,
              bold: fontName.includes("bold"),
              italic: fontName.includes("italic") || fontName.includes("oblique"),
              underline: false,
              strikethrough: false,
              fontFamily: fontName.includes("courier")
                ? "Courier"
                : fontName.includes("times") ? "TimesRoman" : "Helvetica",
              letterSpacing: 0,
              boxWidth: Math.max(1, rect[2] - rect[0])
            });
          } else if (annotation.subtype === "Ink") {
            const paths = annotation.inkLists || [];
            const strokeSize = Number(annotation.borderStyle && annotation.borderStyle.width) || 2;
            const isHighlight = annotation.contentsObj &&
              annotation.contentsObj.str === "Paperstack highlight";
            paths.forEach(path => {
              const points = (path || []).map(point => ({ x: point.x, y: point.y }))
                .filter(point => Number.isFinite(point.x) && Number.isFinite(point.y));
              if (points.length) {
                converted.push({
                  id: nextAnnotationId++,
                  type: isHighlight ? "highlight" : "draw",
                  color,
                  size: strokeSize / (isHighlight ? 3 : 1),
                  points
                });
              }
            });
          } else if (annotation.subtype === "Highlight") {
            const clusters = [];
            (annotation.quadPoints || []).forEach(quad => {
              if (!Array.isArray(quad) || quad.length < 4) return;
              const start = {
                x: (quad[0].x + quad[2].x) / 2,
                y: (quad[0].y + quad[2].y) / 2
              };
              const end = {
                x: (quad[1].x + quad[3].x) / 2,
                y: (quad[1].y + quad[3].y) / 2
              };
              const size = Math.hypot(quad[0].x - quad[2].x, quad[0].y - quad[2].y) / 3;
              let cluster = clusters[clusters.length - 1];
              if (!cluster || Math.hypot(
                cluster.points[cluster.points.length - 1].x - start.x,
                cluster.points[cluster.points.length - 1].y - start.y
              ) > Math.max(0.5, size * 0.5)) {
                cluster = { points: [start], sizes: [] };
                clusters.push(cluster);
              }
              cluster.points.push(end);
              cluster.sizes.push(size);
            });
            clusters.forEach(cluster => {
              converted.push({
                id: nextAnnotationId++,
                type: "highlight",
                color: pdfAnnotationColor(annotation.color, "#ffe45c"),
                size: cluster.sizes.reduce((total, size) => total + size, 0) /
                  cluster.sizes.length,
                points: cluster.points
              });
            });
          }
        });
        return converted;
      }

      function paperstackAnnotationsEquivalent(left, right) {
        const close = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < 0.1;
        if (left.type !== right.type || left.color.toLowerCase() !== right.color.toLowerCase() ||
            !close(left.size, right.size)) return false;
        if (left.type === "text") {
          return left.text === right.text &&
            close(left.x, right.x) &&
            close(left.y, right.y) &&
            close(left.boxWidth, right.boxWidth);
        }
        return left.points.length === right.points.length &&
          left.points.every((point, index) =>
            close(point.x, right.points[index].x) && close(point.y, right.points[index].y)
          );
      }

      function mergeNativeAndProjectAnnotations(nativeAnnotations, projectAnnotations) {
        const usedProjectAnnotations = new Set();
        return nativeAnnotations.map(nativeAnnotation => {
          const matchIndex = projectAnnotations.findIndex((projectAnnotation, index) =>
            !usedProjectAnnotations.has(index) &&
            paperstackAnnotationsEquivalent(nativeAnnotation, projectAnnotation)
          );
          if (matchIndex === -1) return nativeAnnotation;
          usedProjectAnnotations.add(matchIndex);
          return restoreProjectAnnotations([projectAnnotations[matchIndex]])[0];
        });
      }

      async function readPdfAnnotationPages(pdf) {
        const pagesWithAnnotations = [];
        for (let pageIndex = 0; pageIndex < pdf.numPages; pageIndex++) {
          const pdfPage = await pdf.getPage(pageIndex + 1);
          pagesWithAnnotations.push(await pdfPage.getAnnotations({ intent: "display" }));
        }
        return pagesWithAnnotations;
      }

      async function readPdfAnnotationPagesFromBytes(bytes) {
        const loadingTask = pdfjsLib.getDocument({ data: bytes.slice() });
        const pdf = await loadingTask.promise;
        try {
          return await readPdfAnnotationPages(pdf);
        } finally {
          await pdf.destroy();
        }
      }

      async function stripNativePdfAnnotations(bytes) {
        const pdf = await PDFLib.PDFDocument.load(bytes);
        const supportedTypes = new Set(["FreeText", "Ink", "Highlight"]);
        let changed = false;
        pdf.getPages().forEach(page => {
          const annotationKey = PDFLib.PDFName.of("Annots");
          const annotationArray = page.node.Annots();
          if (!annotationArray || typeof annotationArray.asArray !== "function") return;
          const references = annotationArray.asArray();
          const retained = references.filter(reference => {
            const annotation = pdf.context.lookup(reference);
            const subtype = annotation && annotation.get &&
              annotation.get(PDFLib.PDFName.of("Subtype"));
            const subtypeName = subtype ? subtype.toString().slice(1) : "";
            return !supportedTypes.has(subtypeName);
          });
          if (retained.length === references.length) return;
          changed = true;
          if (retained.length) page.node.set(annotationKey, pdf.context.obj(retained));
          else page.node.delete(annotationKey);
        });
        return changed ? await pdf.save() : bytes;
      }

      async function addFiles(fileList, fileHandles) {
        if (isLoading) {
          setStatus("Please wait for the current PDF operation to finish.", "");
          return;
        }
        const files = Array.from(fileList)
          .map((file, index) => ({ file, handle: fileHandles && fileHandles[index] }))
          .filter(({ file }) =>
            file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf")
          );
        if (!files.length) {
          setStatus("Choose a PDF file to add.", "error");
          return;
        }
        if (!window.PDFLib) {
          setStatus("The PDF library could not load. Check your internet connection and reload the page.", "error");
          return;
        }

        const previousPages = snapshotPages();
        isLoading = true;
        updateToolbar();
        let added = 0;
        let restoredProjects = 0;
        let restoredNativeAnnotations = false;
        const errors = [];
        const projectWarnings = [];
        for (const { file, handle } of files) {
          let cardBatch = document.createDocumentFragment();
          let cardsInBatch = 0;
          try {
            const bytes = new Uint8Array(await file.arrayBuffer());
            const color = randomColor();
            const inputDocumentId = nextDocumentId++;
            let documentId = inputDocumentId;
            let totalPages;
            let attachments = null;
            let nativeAnnotationsByPage = null;
            if (window.pdfjsLib) {
              const documentLease = await acquireThumbnailPdf({ documentId: inputDocumentId, bytes });
              try {
                totalPages = documentLease.pdf.numPages;
                if (typeof documentLease.pdf.getAttachments === "function") {
                  attachments = await documentLease.pdf.getAttachments();
                }
                try {
                  nativeAnnotationsByPage = await readPdfAnnotationPages(documentLease.pdf);
                } catch (error) {
                  console.error("Could not read PDF annotations:", file.name, error);
                  projectWarnings.push(file.name + ": PDF annotations could not be imported.");
                }
              } finally {
                documentLease.release();
              }
            } else {
              const pdf = await PDFLib.PDFDocument.load(bytes);
              totalPages = pdf.getPageCount();
            }
            if (totalPages === 0) throw new Error("This PDF has no pages.");
            const embeddedProject = readPaperstackProject(attachments, totalPages);
            if (embeddedProject.warning) projectWarnings.push(file.name + ": " + embeddedProject.warning);
            let pageBytes = bytes;
            let project = null;
            let annotationsByPage = null;
            if (embeddedProject.project) {
              try {
                const baseDocument = await PDFLib.PDFDocument.load(embeddedProject.baseBytes);
                if (baseDocument.getPageCount() !== totalPages) {
                  throw new Error("The unmarked page data does not match the PDF.");
                }
                pageBytes = embeddedProject.baseBytes;
                project = embeddedProject.project;
                documentId = nextDocumentId++;
                restoredProjects++;
                if (nativeAnnotationsByPage && window.pdfjsLib) {
                  try {
                    const baseAnnotationsByPage = await readPdfAnnotationPagesFromBytes(
                      embeddedProject.baseBytes
                    );
                    annotationsByPage = project.pages.map((projectPage, pageIndex) => {
                      const nativeAnnotations = annotationsNotInBase(
                        nativeAnnotationsByPage[pageIndex],
                        baseAnnotationsByPage[pageIndex]
                      );
                      const preservedProjectIndexes = new Set();
                      const annotationsToImport = nativeAnnotations.filter(nativeAnnotation => {
                        const matchIndex = projectPage.annotations.findIndex(
                          (projectAnnotation, index) =>
                            !preservedProjectIndexes.has(index) &&
                            paperstackHighlightMatchesNative(projectAnnotation, nativeAnnotation)
                        );
                        if (matchIndex === -1) return true;
                        preservedProjectIndexes.add(matchIndex);
                        return false;
                      });
                      const imported = nativePdfAnnotationsToPaperstack(annotationsToImport);
                      if (!imported.length && !project.nativeAnnotations) {
                        return restoreProjectAnnotations(projectPage.annotations);
                      }
                      if (imported.length) restoredNativeAnnotations = true;
                      const preservedProjectAnnotations = projectPage.annotations.filter(
                        (_, index) => preservedProjectIndexes.has(index)
                      );
                      const remainingProjectAnnotations = projectPage.annotations.filter(
                        (_, index) => !preservedProjectIndexes.has(index)
                      );
                      return [
                        ...restoreProjectAnnotations(preservedProjectAnnotations),
                        ...mergeNativeAndProjectAnnotations(imported, remainingProjectAnnotations)
                      ];
                    });
                  } catch (error) {
                    console.error("Could not compare PDF annotations with Paperstack data:", error);
                    projectWarnings.push(file.name + ": External PDF annotations could not be merged.");
                  }
                }
              } catch (error) {
                console.error("Could not restore the unmarked Paperstack pages:", error);
                projectWarnings.push(file.name + ": Paperstack edit data could not be restored; its marks will remain part of the page.");
              }
            }
            if (!annotationsByPage && !project && nativeAnnotationsByPage) {
              const importedByPage = nativeAnnotationsByPage.map(
                nativeAnnotations => nativePdfAnnotationsToPaperstack(nativeAnnotations)
              );
              if (importedByPage.some(annotations => annotations.length)) {
                try {
                  pageBytes = await stripNativePdfAnnotations(bytes);
                  annotationsByPage = importedByPage;
                  restoredNativeAnnotations = true;
                } catch (error) {
                  console.error("Could not prepare PDF pages for annotation editing:", file.name, error);
                  projectWarnings.push(file.name + ": Existing PDF annotations remain visible but could not be made editable.");
                }
              }
            }
            if (handle) sourceFileHandles.set(documentId, handle);
            for (let pageIndex = 0; pageIndex < totalPages; pageIndex++) {
              const page = {
                id: nextPageId++,
                documentId,
                fileName: file.name,
                pageIndex,
                bytes: pageBytes,
                color,
                annotations: annotationsByPage
                  ? annotationsByPage[pageIndex]
                  : project
                    ? restoreProjectAnnotations(project.pages[pageIndex].annotations)
                    : []
              };
              pages.push(page);
              createPageCard(page, cardBatch);
              added++;
              cardsInBatch++;
              if (cardsInBatch >= 80) {
                pageGrid.appendChild(cardBatch);
                cardBatch = document.createDocumentFragment();
                cardsInBatch = 0;
                updateToolbar();
                setStatus("Added " + added + " pages. Loading more pages…", "");
                await new Promise(resolve => requestAnimationFrame(resolve));
              }
            }
          } catch (error) {
            errors.push(file.name + ": " + (error.message || "could not be read"));
            console.error("Could not load PDF:", file.name, error);
          } finally {
            if (cardBatch.childNodes.length) pageGrid.appendChild(cardBatch);
            updateToolbar();
          }
        }
        if (added > 0) recordUndo(previousPages);
        isLoading = false;
        updateToolbar();
        const resultMessage = "Added " + added + " " + (added === 1 ? "page" : "pages") +
          " from " + files.length + " " + (files.length === 1 ? "PDF." : "PDFs.");
        const details = [];
        if (restoredProjects) details.push("Editable Paperstack annotations were restored.");
        if (restoredNativeAnnotations) details.push("PDF annotations are available for editing.");
        if (errors.length) details.push(errors.join(" "));
        if (projectWarnings.length) details.push(projectWarnings.join(" "));
        if (!errors.length && !projectWarnings.length) details.push("Thumbnails load as you scroll.");
        setStatus(resultMessage + " " + details.join(" "), errors.length || projectWarnings.length ? "error" : "success");
        fileInput.value = "";
      }

      function getSingleSourceFileHandle() {
        const documentIds = new Set(pages.map(page => page.documentId));
        if (documentIds.size !== 1) return null;
        return sourceFileHandles.get(documentIds.values().next().value) || null;
      }

      async function choosePdfFiles() {
        if (isLoading) {
          setStatus("Please wait for the current PDF operation to finish.", "");
          return;
        }
        if (!window.isSecureContext || typeof window.showOpenFilePicker !== "function") {
          fileInput.click();
          return;
        }
        try {
          const handles = await window.showOpenFilePicker({
            multiple: true,
            types: [{ description: "PDF documents", accept: { "application/pdf": [".pdf"] } }]
          });
          const files = await Promise.all(handles.map(handle => handle.getFile()));
          await addFiles(files, handles);
        } catch (error) {
          if (error.name === "AbortError") return;
          console.error("Could not open PDF files:", error);
          setStatus("Could not open PDF files: " + (error.message || "unknown error"), "error");
        }
      }

      addFilesButton.addEventListener("click", choosePdfFiles);
      chooseFilesButton.addEventListener("click", choosePdfFiles);
      fileInput.addEventListener("change", () => addFiles(fileInput.files));

      undoButton.addEventListener("click", () => restoreHistory(undoStack, redoStack, "Undo"));
      redoButton.addEventListener("click", () => restoreHistory(redoStack, undoStack, "Redo"));
      previewUndoButton.addEventListener("click", () => restoreHistory(undoStack, redoStack, "Undo"));
      previewRedoButton.addEventListener("click", () => restoreHistory(redoStack, undoStack, "Redo"));
      function zoomAtPreviewCenter(zoom, resetScroll) {
        const bounds = pagePreviewContent.getBoundingClientRect();
        const anchor = getZoomAnchor(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2);
        setPreviewZoom(zoom, anchor, resetScroll);
      }

      previewZoomOutButton.addEventListener("click", () => zoomAtPreviewCenter(previewZoom - 0.25, false));
      previewZoomInButton.addEventListener("click", () => zoomAtPreviewCenter(previewZoom + 0.25, false));
      previewZoomFitButton.addEventListener("click", () => setPreviewZoom(1, null, true));
      pagePreviewContent.addEventListener("wheel", event => {
        if (!(event.ctrlKey || event.metaKey) || pagePreviewOverlay.hidden) return;
        event.preventDefault();
        const anchor = getZoomAnchor(event.clientX, event.clientY);
        setPreviewZoom(previewZoom * Math.exp(-event.deltaY * 0.0015), anchor, false);
      }, { passive: false });
      pagePreviewContent.addEventListener("pointerdown", event => {
        if (selectedAnnotationTool !== "view" || !(event.target instanceof Element)) return;
        if (!event.target.closest(".page-text-annotation")) selectTextAnnotation(null);
      });

      clearButton.addEventListener("click", () => {
        if (isLoading || pages.length === 0) return;
        recordUndo(snapshotPages());
        pages.splice(0, pages.length);
        pageGrid.replaceChildren();
        updateToolbar();
        setStatus("All pages removed.", "");
      });

      document.addEventListener("keydown", event => {
        if (event.key === "Escape" && !pagePreviewOverlay.hidden) {
          closePagePreview();
          return;
        }
        const target = event.target;
        if (target instanceof HTMLElement &&
            (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
        if (!pagePreviewOverlay.hidden && !event.ctrlKey && !event.metaKey && !event.altKey) {
          if (event.key === "ArrowLeft") {
            event.preventDefault();
            navigatePreviewPage(-1);
            return;
          }
          if (event.key === "ArrowRight") {
            event.preventDefault();
            navigatePreviewPage(1);
            return;
          }
        }
        const modifier = event.ctrlKey || event.metaKey;
        if (!modifier || event.altKey) return;
        const key = event.key.toLowerCase();
        if (key === "z" && event.shiftKey) {
          event.preventDefault();
          restoreHistory(redoStack, undoStack, "Redo");
        } else if (key === "z") {
          event.preventDefault();
          restoreHistory(undoStack, redoStack, "Undo");
        } else if (key === "y") {
          event.preventDefault();
          restoreHistory(redoStack, undoStack, "Redo");
        }
      });

      function annotationFontName(annotation) {
        const families = {
          Helvetica: {
            regular: "Helvetica",
            bold: "HelveticaBold",
            italic: "HelveticaOblique",
            boldItalic: "HelveticaBoldOblique"
          },
          TimesRoman: {
            regular: "TimesRoman",
            bold: "TimesRomanBold",
            italic: "TimesRomanItalic",
            boldItalic: "TimesRomanBoldItalic"
          },
          Courier: {
            regular: "Courier",
            bold: "CourierBold",
            italic: "CourierOblique",
            boldItalic: "CourierBoldOblique"
          }
        };
        const styles = families[annotation.fontFamily] || families.Helvetica;
        if (annotation.bold && annotation.italic) return styles.boldItalic;
        if (annotation.bold) return styles.bold;
        if (annotation.italic) return styles.italic;
        return styles.regular;
      }

      function annotationEditorFontFamily(fontFamily) {
        if (fontFamily === "TimesRoman") return '"Times New Roman", Times, serif';
        if (fontFamily === "Courier") return '"Courier New", Courier, monospace';
        return "Arial, Helvetica, sans-serif";
      }

      function normalizeAnnotationText(text) {
        return String(text).replace(/\r\n?/g, "\n").replace(/\t/g, "    ");
      }

      function annotationTextLines(annotation, font) {
        const lines = [];
        const maxWidth = Math.max(1, annotation.boxWidth);
        const letterSpacing = Number(annotation.letterSpacing) || 0;
        const measure = text => font.widthOfTextAtSize(text, annotation.size) +
          Math.max(0, text.length - 1) * letterSpacing;
        for (const paragraph of normalizeAnnotationText(annotation.text).split("\n")) {
          let line = "";
          const tokens = paragraph.match(/\s+|[^\s]+/g) || [];
          for (const token of tokens) {
            const candidate = line + token;
            if (line && measure(candidate) > maxWidth) {
              lines.push(line.trimEnd());
              line = token.trimStart();
            } else {
              line = candidate;
            }
            if (measure(line) > maxWidth) {
              let segment = "";
              for (const character of line) {
                if (segment && measure(segment + character) > maxWidth) {
                  lines.push(segment);
                  segment = character;
                } else {
                  segment += character;
                }
              }
              line = segment;
            }
          }
          lines.push(line);
        }
        return lines;
      }

      function pdfNumberText(value) {
        return Number(value.toFixed(4)).toString();
      }

      function annotationColorComponents(hex) {
        const value = Number.parseInt(hex.slice(1), 16);
        return [
          ((value >> 16) & 255) / 255,
          ((value >> 8) & 255) / 255,
          (value & 255) / 255
        ];
      }

      function registerAnnotationAppearance(context, width, height, content, resources) {
        const appearance = context.flateStream(
          new TextEncoder().encode(content),
          {
            Type: PDFLib.PDFName.of("XObject"),
            Subtype: PDFLib.PDFName.of("Form"),
            FormType: 1,
            BBox: [0, 0, width, height],
            Resources: resources
          }
        );
        return context.register(appearance);
      }

      function addNativePdfAnnotation(pdfDocument, pdfPage, entries) {
        const reference = pdfDocument.context.register(pdfDocument.context.obj(entries));
        pdfPage.node.addAnnot(reference);
      }

      function addTextPdfAnnotation(pdfDocument, pdfPage, annotation, font, name) {
        const context = pdfDocument.context;
        const lines = annotationTextLines(annotation, font);
        const lineHeight = annotation.size * 1.25;
        const firstBaseline = annotation.y - annotation.size * 0.9;
        const rectBottom = firstBaseline - (lines.length - 1) * lineHeight - annotation.size * 0.3;
        const rectTop = annotation.y;
        const width = Math.max(1, annotation.boxWidth);
        const height = Math.max(1, rectTop - rectBottom);
        const [red, green, blue] = annotationColorComponents(annotation.color);
        const appearance = [
          "q",
          `${pdfNumberText(red)} ${pdfNumberText(green)} ${pdfNumberText(blue)} rg ` +
            `${pdfNumberText(red)} ${pdfNumberText(green)} ${pdfNumberText(blue)} RG`
        ];

        lines.forEach((line, index) => {
          const baseline = firstBaseline - index * lineHeight - rectBottom;
          appearance.push(
            `BT /F0 ${pdfNumberText(annotation.size)} Tf ` +
            `${pdfNumberText(Number(annotation.letterSpacing) || 0)} Tc ` +
            `1 0 0 1 0 ${pdfNumberText(baseline)} Tm ${font.encodeText(line)} Tj ET`
          );
          if (!line.trim()) return;

          const lineWidth = Math.min(
            width,
            font.widthOfTextAtSize(line, annotation.size) +
              Math.max(0, line.length - 1) * (Number(annotation.letterSpacing) || 0)
          );
          const decorationThickness = Math.max(0.5, annotation.size / 18);
          if (annotation.underline) {
            const y = baseline - annotation.size * 0.12;
            appearance.push(
              `${pdfNumberText(decorationThickness)} w 0 ${pdfNumberText(y)} m ` +
              `${pdfNumberText(lineWidth)} ${pdfNumberText(y)} l S`
            );
          }
          if (annotation.strikethrough) {
            const y = baseline + annotation.size * 0.3;
            appearance.push(
              `${pdfNumberText(decorationThickness)} w 0 ${pdfNumberText(y)} m ` +
              `${pdfNumberText(lineWidth)} ${pdfNumberText(y)} l S`
            );
          }
        });
        appearance.push("Q");

        const defaultAppearance =
          `/F0 ${pdfNumberText(annotation.size)} Tf ` +
          `${pdfNumberText(red)} ${pdfNumberText(green)} ${pdfNumberText(blue)} rg`;
        const resources = context.obj({ Font: { F0: font.ref } });
        const appearanceReference = registerAnnotationAppearance(
          context,
          width,
          height,
          appearance.join("\n"),
          resources
        );
        addNativePdfAnnotation(pdfDocument, pdfPage, {
          Type: PDFLib.PDFName.of("Annot"),
          Subtype: PDFLib.PDFName.of("FreeText"),
          Rect: [annotation.x, rectBottom, annotation.x + width, rectTop],
          Contents: PDFLib.PDFHexString.fromText(normalizeAnnotationText(annotation.text)),
          DA: PDFLib.PDFString.of(defaultAppearance),
          DR: resources,
          Q: 0,
          F: 4,
          C: [red, green, blue],
          Border: [0, 0, 0],
          BS: { W: 0, S: PDFLib.PDFName.of("S") },
          AP: { N: appearanceReference },
          NM: PDFLib.PDFHexString.fromText(name)
        });
      }

      function annotationBounds(points, padding) {
        const bounds = {
          left: Infinity,
          bottom: Infinity,
          right: -Infinity,
          top: -Infinity
        };
        points.forEach(point => {
          bounds.left = Math.min(bounds.left, point.x - padding);
          bounds.bottom = Math.min(bounds.bottom, point.y - padding);
          bounds.right = Math.max(bounds.right, point.x + padding);
          bounds.top = Math.max(bounds.top, point.y + padding);
        });
        return bounds;
      }

      function addInkPdfAnnotation(pdfDocument, pdfPage, annotation, name) {
        const points = annotation.points;
        if (!points || !points.length) return;
        const context = pdfDocument.context;
        const [red, green, blue] = annotationColorComponents(annotation.color);
        const isHighlight = annotation.type === "highlight";
        const opacity = isHighlight ? 0.32 : 1;
        const thickness = annotation.size * (isHighlight ? 3 : 1);
        const rect = annotationBounds(points, thickness / 2);
        const width = Math.max(1, rect.right - rect.left);
        const height = Math.max(1, rect.top - rect.bottom);
        const pathPoints = points.length === 1
          ? [{ x: points[0].x, y: points[0].y }, { x: points[0].x + 0.001, y: points[0].y }]
          : points;
        const appearance = ["q"];
        if (isHighlight) appearance.push("/GS0 gs");
        appearance.push(
          `${pdfNumberText(red)} ${pdfNumberText(green)} ${pdfNumberText(blue)} RG`,
          `${pdfNumberText(thickness)} w 1 J 1 j`,
          `${pdfNumberText(pathPoints[0].x - rect.left)} ` +
            `${pdfNumberText(pathPoints[0].y - rect.bottom)} m`
        );
        pathPoints.slice(1).forEach(point => {
          appearance.push(
            `${pdfNumberText(point.x - rect.left)} ` +
            `${pdfNumberText(point.y - rect.bottom)} l`
          );
        });
        appearance.push("S", "Q");
        const resources = isHighlight
          ? context.obj({
            ExtGState: {
              GS0: {
                Type: PDFLib.PDFName.of("ExtGState"),
                CA: opacity,
                ca: opacity
              }
            }
          })
          : context.obj({});
        const appearanceReference = registerAnnotationAppearance(
          context,
          width,
          height,
          appearance.join("\n"),
          resources
        );
        addNativePdfAnnotation(pdfDocument, pdfPage, {
          Type: PDFLib.PDFName.of("Annot"),
          Subtype: PDFLib.PDFName.of("Ink"),
          Rect: [rect.left, rect.bottom, rect.right, rect.top],
          Contents: PDFLib.PDFHexString.fromText(
            isHighlight ? "Paperstack highlight" : "Paperstack drawing"
          ),
          InkList: [points.flatMap(point => [point.x, point.y])],
          C: [red, green, blue],
          CA: opacity,
          F: 4,
          BS: { W: thickness, S: PDFLib.PDFName.of("S") },
          AP: { N: appearanceReference },
          NM: PDFLib.PDFHexString.fromText(name)
        });
      }

      function addPdfAnnotations(pdfDocument, pdfPage, annotations, fonts) {
        annotations.forEach(annotation => {
          const name = "Paperstack-" + Date.now() + "-" + nextPdfAnnotationId++;
          if (annotation.type === "text") {
            addTextPdfAnnotation(
              pdfDocument,
              pdfPage,
              annotation,
              fonts[annotationFontName(annotation)],
              name
            );
          } else if (annotation.type === "draw" || annotation.type === "highlight") {
            addInkPdfAnnotation(pdfDocument, pdfPage, annotation, name);
          }
        });
      }

      async function exportPdf(saveToSource, shouldPrint) {
        const sourceCount = new Set(pages.map(page => page.documentId)).size;
        if (!window.PDFLib || !pages.length || (saveToSource && sourceCount !== 1)) return;
        isLoading = true;
        updateToolbar();
        try {
          const sourceFileHandle = saveToSource ? getSingleSourceFileHandle() : null;
          let fileHandle = null;
          if (sourceFileHandle && !window.confirm("Overwrite the loaded PDF with these edits? The original file will be replaced.")) {
            setStatus("Save cancelled.", "");
            return;
          }
          if (sourceFileHandle && typeof sourceFileHandle.requestPermission === "function") {
            setStatus("Requesting permission to overwrite the loaded PDF…", "");
            try {
              const permission = await sourceFileHandle.requestPermission({ mode: "readwrite" });
              if (permission === "granted") fileHandle = sourceFileHandle;
            } catch (error) {
              if (error.name === "AbortError") {
                setStatus("Save cancelled.", "");
                return;
              }
              throw error;
            }
          }
          if (saveToSource && !fileHandle && window.isSecureContext && typeof window.showSaveFilePicker === "function") {
            setStatus(
              sourceFileHandle
                ? "Choose where to save a copy of the merged PDF…"
                : "Choose where to save the merged PDF…",
              ""
            );
            try {
              fileHandle = await window.showSaveFilePicker({
                suggestedName: "merged.pdf",
                types: [{ description: "PDF document", accept: { "application/pdf": [".pdf"] } }]
              });
            } catch (error) {
              if (error.name === "AbortError") {
                setStatus("Save cancelled.", "");
                return;
              }
              throw error;
            }
          }
          setStatus("Combining pages…", "");
          const mergedPdf = await PDFLib.PDFDocument.create();
          const hasAnnotations = pages.some(page => page.annotations && page.annotations.length);
          const unmarkedPdf = hasAnnotations ? await PDFLib.PDFDocument.create() : null;
          const fontNames = new Set();
          for (const page of pages) {
            for (const annotation of page.annotations || []) {
              if (annotation.type === "text") fontNames.add(annotationFontName(annotation));
            }
          }
          const annotationFonts = {};
          for (const fontName of fontNames) {
            annotationFonts[fontName] = await mergedPdf.embedFont(PDFLib.StandardFonts[fontName]);
          }
          const sourceDocuments = new Map();
          for (const page of pages) {
            let source = sourceDocuments.get(page.documentId);
            if (!source) {
              source = await PDFLib.PDFDocument.load(page.bytes);
              sourceDocuments.set(page.documentId, source);
            }
            if (unmarkedPdf) {
              const [unmarkedPage] = await unmarkedPdf.copyPages(source, [page.pageIndex]);
              unmarkedPdf.addPage(unmarkedPage);
            }
            const [copiedPage] = await mergedPdf.copyPages(source, [page.pageIndex]);
            addPdfAnnotations(mergedPdf, copiedPage, page.annotations || [], annotationFonts);
            mergedPdf.addPage(copiedPage);
          }
          if (unmarkedPdf) {
            const project = {
              format: "paperstack-editable-pdf",
              version: 1,
              nativeAnnotations: true,
              pages: pages.map(page => ({ annotations: page.annotations || [] }))
            };
            await mergedPdf.attach(await unmarkedPdf.save(), "paperstack-base.pdf", {
              mimeType: "application/pdf",
              description: "Unmarked pages used to restore editable Paperstack annotations."
            });
            await mergedPdf.attach(
              new TextEncoder().encode(JSON.stringify(project)),
              "paperstack-project.json",
              {
                mimeType: "application/json",
                description: "Editable annotation data for Paperstack."
              }
            );
          }
          const output = await mergedPdf.save();
          if (saveToSource && fileHandle) {
            const writable = await fileHandle.createWritable();
            try {
              await writable.write(output);
              await writable.close();
            } catch (error) {
              try {
                await writable.abort();
              } catch (abortError) {
                console.error("Could not abort the incomplete PDF save:", abortError);
              }
              throw error;
            }
            setStatus(
              fileHandle === sourceFileHandle
                ? "Changes saved to the loaded PDF. Reload it in your PDF viewer to see them."
                : "Your merged PDF has been saved.",
              "success"
            );
          } else if (shouldPrint) {
            printPdf(output);
            setStatus("Opening the browser print dialog…", "");
          } else {
            const url = URL.createObjectURL(new Blob([output], { type: "application/pdf" }));
            const link = document.createElement("a");
            link.href = url;
            link.download = "merged.pdf";
            document.body.appendChild(link);
            link.click();
            link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            setStatus(
              saveToSource
                ? "Direct save isn't available here. Your merged PDF was downloaded instead."
                : "Your merged PDF has been downloaded.",
              "success"
            );
          }
        } catch (error) {
          console.error("Could not create, save, or print the merged PDF:", error);
          setStatus(
            shouldPrint
              ? "Could not prepare the PDF for printing: " + (error.message || "unknown error")
              : "Could not save the merged PDF: " + (error.message || "unknown error"),
            "error"
          );
        } finally {
          isLoading = false;
          updateToolbar();
        }
      }

      saveButton.addEventListener("click", () => exportPdf(true));
      downloadButton.addEventListener("click", () => exportPdf(false));
      printButton.addEventListener("click", () => exportPdf(false, true));

      ["dragenter", "dragover"].forEach(type => dropZone.addEventListener(type, event => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        dropZone.classList.add("drag-files");
      }));
      ["dragleave", "drop"].forEach(type => dropZone.addEventListener(type, event => {
        if (type === "drop" || !dropZone.contains(event.relatedTarget)) dropZone.classList.remove("drag-files");
      }));
      dropZone.addEventListener("drop", event => {
        const files = event.dataTransfer.files;
        if (files.length) addFiles(files);
      });

      previousPageButton.addEventListener("click", () => navigatePreviewPage(-1));
      nextPageButton.addEventListener("click", () => navigatePreviewPage(1));
      document.addEventListener("pointermove", handleTextTransformMove);
      document.addEventListener("pointerup", finishTextTransform);
      document.addEventListener("pointercancel", finishTextTransform);
      annotationToolButtons.forEach(button => {
        button.addEventListener("click", () => {
          commitPendingHighlightClick();
          const nextTool = button.dataset.annotationTool;
          if (nextTool !== "text") selectTextAnnotation(null);
          if (nextTool === "view") {
            const endedErase = Boolean(activeEraser && activeEraser.changed);
            activeStroke = null;
            activeEraser = null;
            if (annotationLayer) renderAnnotationLayer();
            if (endedErase) updateToolbar();
          }
          selectedAnnotationTool = nextTool;
          if (selectedAnnotationTool !== "view") {
            annotationSizeInput.value = String(annotationSizes[selectedAnnotationTool]);
            annotationSizeValue.value = annotationSizeInput.value;
            if (annotationColors[selectedAnnotationTool]) {
              annotationColorInput.value = annotationColors[selectedAnnotationTool];
            }
          }
          updateAnnotationToolState();
          if (selectedAnnotationTool === "text") {
            annotationFeedback.textContent = "Click the page to add a text box. Type, move, or resize it.";
          } else if (selectedAnnotationTool === "draw") {
            annotationFeedback.textContent = "Drag across the page to draw.";
          } else if (selectedAnnotationTool === "highlight") {
            annotationFeedback.textContent = "Click a word, double-click a line, or drag to highlight.";
          } else if (selectedAnnotationTool === "erase") {
            annotationFeedback.textContent = "Drag over a drawing or highlight to remove the whole mark.";
          } else {
            annotationFeedback.textContent = "View mode is active. Drawing and highlighting are disabled.";
          }
        });
      });
      annotationSizeInput.addEventListener("input", () => {
        annotationSizeValue.value = annotationSizeInput.value;
        if (selectedAnnotationTool !== "view") {
          annotationSizes[selectedAnnotationTool] = Number(annotationSizeInput.value);
        }
      });
      annotationColorInput.addEventListener("input", () => {
        if (selectedAnnotationTool !== "view") {
          annotationColors[selectedAnnotationTool] = annotationColorInput.value;
        }
      });
      pagePreviewClose.addEventListener("click", closePagePreview);
      pagePreviewOverlay.addEventListener("click", event => {
        if (event.target === pagePreviewOverlay) closePagePreview();
      });

      updateToolbar();
    })();
