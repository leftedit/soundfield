// Loaded first on the Session's audio engine: every processor registered after it can be told to stop
// ({type:'__close'} on its port), so closing an instrument frees its share of the audio thread.
// (A processor that returns true from process() otherwise runs on after its page has gone.)
const register = globalThis.registerProcessor;
globalThis.registerProcessor = (name, Base) => register(name, class extends Base {
  constructor(o) {
    super(o);
    const port = this.port, own = port.onmessage;
    port.onmessage = (e) => { if (e.data && e.data.type === '__close') { this.__closed = true; return; } if (own) own.call(port, e); };
  }
  process(i, o, p) { return this.__closed ? false : super.process(i, o, p); }
});
