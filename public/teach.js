// /teach/<pack>: the print button.
(() => {
  const b = document.getElementById("tp-print");
  if (b) b.addEventListener("click", () => window.print());
})();
