# Paperstack PDF Editor

A lightweight PDF page editor that runs in your browser. Open `index.html` in a modern browser while connected to the internet; PDF.js and pdf-lib are loaded from CDN. The interface, styles, and application logic are kept separately in `index.html`, `styles.css`, and `app.js`.

The site also includes a short usage guide and FAQ below the editor, plus About, Privacy Policy, and Terms pages. The footer contains a clearly marked reserved ad space; no advertising network or ad scripts are currently configured.

## Features

- Add multiple PDF files at once, or drag and drop them into the editor.
- Page thumbnails render only as they approach the screen, with a small render queue and shared PDF loading to keep large uploads responsive.
- See page previews and identify each PDF by its randomly assigned colored outline. Outlines are only shown in the editor and are not added to the merged PDF.
- Drag page cards to change the final page order.
- Double-click a page to open a centered, full-page preview. Press Esc or click outside the preview to close it.
- Add text by selecting Text and clicking on the page to create an editable text box. Its floating toolbar adjusts color, font family, size, character spacing, bold, italic, underline, and strikethrough; it also deletes the box. Drag the box border to move it, or use the right handle to resize its width. The box height grows with its text. Select Draw and drag to mark the page. For Highlight, click a word, double-click a line, or drag for a translucent freehand stroke; choose a color and size in the preview toolbar.
- Select Eraser and drag across a drawing or highlight to remove that complete mark. Erasing and text deletion can be undone.
- Zoom the page with the preview's +/− controls, use Fit to return to the fitted view, or hold Ctrl/Cmd and scroll over the preview to zoom around the pointer.
- Use the preview's left/right arrow buttons or keyboard arrow keys to navigate pages in the current page order.
- Text, drawings, and highlights are included in the merged PDF. Use Undo/Redo to revert or restore annotations.
- Click a word to highlight it, double-click a line, or drag to add a translucent freehand highlight.
- Page thumbnails display saved annotations. Use Print to open the browser print dialog directly for the edited PDF.
- PDFs exported with annotations store text as FreeText and drawings and freehand highlights as Ink annotations, plus embedded Paperstack edit data and unmarked page copies. Freehand highlights use translucent Ink strokes to preserve their shape and thickness in other viewers. Viewer editing support varies; attachments increase file size.
- When reopening a PDF, Paperstack also converts supported FreeText, Ink, and Highlight annotations saved by other PDF viewers into editable annotations.
- Remove individual pages or clear the entire workspace.
- Undo and redo additions, removals, clearing, and reordering with the toolbar or Ctrl/Cmd+Z, Ctrl/Cmd+Y, and Ctrl/Cmd+Shift+Z.
- Merge the remaining pages and save the result. If one PDF opened through the browser file picker contributes pages, the editor can overwrite it after confirmation; multiple sources use Save As. Browsers without file-picker support download the PDF instead.

PDF files are read and processed in your browser and are not uploaded to a Paperstack file-processing server. The site itself is hosted on GitHub Pages and loads PDF.js and pdf-lib from cdnjs; see [privacy.html](privacy.html) for details about those third-party requests. Refreshing the page clears the current workspace.
