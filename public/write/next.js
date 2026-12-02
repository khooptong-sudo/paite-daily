// Where to go after signing in: only a Laikung Pa'n page on this site (/writings/<slug>, /writings/by/<writer>),
// optionally with a short #anchor. Anything else (other sites, other paths) is refused.
(function (w) {
  // Also the front page's Your Work card (/#yourwork), where the account prompt sends people.
  var OK = /^(\/writings(\/[a-z0-9-]{1,200}){1,2}(#[a-z0-9-]{1,40})?|\/#yourwork)$/;
  w.WriteNext = { safe: function (v) { return typeof v === "string" && OK.test(v) ? v : null; } };
})(window);
