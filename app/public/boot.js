// Eseguito prima della pagina. È un file (non codice dentro index.html) perché la
// Content-Security-Policy in _headers vieta gli script scritti nella pagina.
// unico indirizzo attivo: https://trasportuesardigna.it
(function () {
  var h = window.location.hostname;
  if (h === 'trasportu-e-sardigna.pages.dev' || h === 'www.trasportuesardigna.it') {
    window.location.replace(
      'https://trasportuesardigna.it' + window.location.pathname +
      window.location.search + window.location.hash
    );
  }
})();
document.documentElement.classList.add('js')
