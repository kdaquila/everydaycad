// The parts of a browser that jsdom leaves out and the window needs.
// Tests that run without a page, such as those of the server connection, skip this.
if (typeof window !== "undefined") {
  window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.matchMedia = (query) =>
    Object.assign(new EventTarget(), {
      matches: query.includes("reduce"),
      media: query,
      onchange: null,
      addListener() {},
      removeListener() {},
    });
  HTMLCanvasElement.prototype.getContext = () => null;
  Element.prototype.scrollIntoView = () => {};
}
