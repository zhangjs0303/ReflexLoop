"""Opt-in live rechecks for an exclusive, trusted, static one-canvas source.

The first capture of every request is a Playwright screenshot. Rechecks
compare the entire live 2D bitmap with that screenshot in the renderer.
Never install this on third party content or on the destination panel.
"""
import base64


_MONITOR = """() => {
  const canvas = document.querySelector("canvas");
  let invalid = false, reference;
  const observer = new MutationObserver(() => { invalid = true; });
  observer.observe(document, {attributes:true, childList:true, subtree:true, characterData:true});
  const require = ok => {
    if (!ok) { invalid = true; throw Error("canvas observation invalid"); }
  };
  require(canvas && canvas.parentNode === document.body && !canvas.childNodes.length);
  const w = canvas.width, h = canvas.height;
  require(w > 0 && h > 0 && w*h <= 4000000 && w <= 4096 && h <= 4096);
  const ctx = canvas.getContext("2d");
  require(ctx && ctx.getContextAttributes().colorSpace === "srgb");
  const pixels = context => new Uint32Array(context.getImageData(0,0,w,h).data.buffer);
  function check() {
    require(!invalid && !observer.takeRecords().length && canvas.isConnected &&
      document.body.childNodes.length === 1 && document.body.firstChild === canvas &&
      canvas.width === w && canvas.height === h && innerWidth === w && innerHeight === h &&
      devicePixelRatio === 1 && visualViewport.scale === 1 && !scrollX && !scrollY &&
      !document.getAnimations().length && !document.fullscreenElement && !ctx.isContextLost());
    const r = canvas.getBoundingClientRect();
    require(!r.x && !r.y && r.width === w && r.height === h &&
      document.elementFromPoint(w/2,h/2) === canvas);
    for (const el of [canvas,document.body,document.documentElement]) {
      const s = getComputedStyle(el);
      require(s.visibility === "visible" && s.opacity === "1" && s.filter === "none" &&
        s.transform === "none" && s.clipPath === "none" && s.maskImage === "none" &&
        s.mixBlendMode === "normal" && !el.shadowRoot &&
        ["::before","::after"].every(p => ["none","normal"].includes(getComputedStyle(el,p).content)));
    }
  }
  check();
  // Guard CSSOM edits, which do not necessarily produce DOM mutations.
  const styles = () => JSON.stringify([
    [...document.styleSheets,...document.adoptedStyleSheets]
      .map(s => [s.disabled,s.media.mediaText,[...s.cssRules].map(r => r.cssText)]),
    [canvas,document.body,document.documentElement].map(el => {
      const style = getComputedStyle(el);
      return Array.from(style, key => style.getPropertyValue(key));
    })
  ]);
  const original = styles();
  return {
    async read(encoded) {
      check();
      if (encoded !== null) {
        const data = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
        const image = await createImageBitmap(new Blob([data], {type:"image/png"}));
        try {
          require(image.width === w && image.height === h);
          const off = new OffscreenCanvas(w,h).getContext("2d");
          off.drawImage(image,0,0);
          reference = pixels(off);
        } finally { image.close(); }
      }
      check();
      require(reference && styles() === original);
      const now = pixels(ctx);
      for (let i=0; i<now.length; i++) {
        if (now[i] !== reference[i]) require(false);
      }
      return true;
    },
    close() { invalid = true; reference = null; observer.disconnect(); }
  };
}"""


class CanvasSource:
    """Supply .capture to ScreenSource. One owner, one page, one session."""

    def __init__(self, page, *, revision):
        if not callable(revision):
            raise ValueError("expected a revision callback")
        self._page, self._revision = page, revision
        self._handle = self._png = None
        self._last = -1
        self._busy = self._closed = False
        self.exports = self.rechecks = 0

    async def capture(self):
        if self._closed or self._busy:
            self._closed = True
            raise RuntimeError("canvas reader unavailable")
        self._busy = True
        try:
            version = self._revision()
            if type(version) is not int or not 0 <= version < 2**53 or version < self._last:
                raise ValueError("invalid canvas revision")
            if self._handle is None:
                self._handle = await self._page.evaluate_handle(_MONITOR)
            fresh = version != self._last
            if fresh:
                png = await self._page.screenshot(type="png", scale="css", caret="initial")
                self.exports += 1
                if not 45 <= len(png) <= 8*1024*1024:
                    raise ValueError("invalid screenshot size")
                encoded = base64.b64encode(png).decode("ascii")
            else:
                encoded = None
            valid = await self._handle.evaluate("(m,b) => m.read(b)", encoded)
            end = self._revision()
            if self._closed or valid is not True or type(end) is not int or end != version:
                raise RuntimeError("canvas changed")
            if fresh:
                self._last, self._png = version, png
            else:
                self.rechecks += 1
            return self._png
        except BaseException:
            self._closed = True
            self._png = None
            raise
        finally:
            self._busy = False

    async def close(self):
        self._closed = True
        handle, self._handle, self._png = self._handle, None, None
        if handle is not None:
            try:
                if not self._page.is_closed():
                    await handle.evaluate("m => m.close()")
            except Exception:
                # A navigation destroys the pinned document and observer.
                if not self._page.is_closed():
                    try:
                        await handle.evaluate("() => true")
                    except Exception:
                        return
                raise
            finally:
                await handle.dispose()

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_):
        await self.close()
