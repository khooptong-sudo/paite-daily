// Where to go after signing in: only a Laikung Pa'n page on this site (/writings/<slug>, /writings/by/<writer>),
// optionally with a short #anchor. Anything else (other sites, other paths) is refused.
(function (w) {
  var OK = /^\/writings(\/[a-z0-9-]{1,200}){1,2}(#[a-z0-9-]{1,40})?$/;
  w.WriteNext = { safe: function (v) { return typeof v === "string" && OK.test(v) ? v : null; } };
})(window);
