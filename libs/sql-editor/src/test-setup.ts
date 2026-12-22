// jsdom has no layout, so CodeMirror cannot measure its text. No rectangles means "not visible".
// The browser tests use real ones.
Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
