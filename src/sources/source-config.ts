const frozen = (values: string[]) => Object.freeze(values);

export const SOURCE_CONFIG = Object.freeze({
  finn: frozen([
    "https://www.finn.no/job/search?q=industrir%C3%B8rlegger",
    "https://www.finn.no/job/search?q=pipefitter"
  ]),
  adecco: frozen(["https://www.adecco.com/sitemap-jobs-norway-nb.xml"]),
  simona: frozen(["https://www.simona-stadpipe.com/en/career/"]),
  soprana: frozen(["https://www.soprana.no/no/jobbtilbud/"]),
  mojaNorwegia: frozen(["https://www.mojanorwegia.pl/ogloszenia_o_prace/strona1.html?order=dn",
    "https://www.mojanorwegia.pl/ogloszenia_o_prace/przemysl",
    "https://www.mojanorwegia.pl/ogloszenia_o_prace/praca_warsztatowa"]),
  vaia: frozen(["https://talents.vaia.com/companies/moja-norwegia/"])
});
