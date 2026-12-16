# Polityka źródeł PIPE RADAR v2.4

System pobiera wyłącznie publicznie dostępne dane oraz oficjalne API używane zgodnie z ich warunkami. Nie obchodzi CAPTCHA, logowania, `robots`, limitów ani zabezpieczeń antybotowych. Odpowiedź ochronna ma stan `blocked`, pozostaje widoczna w zbiorczym zdrowiu źródeł i nie tworzy fikcyjnych ofert.

| Źródło | Rodzaj | Punkt odkrywania | Parser | Timeout | Dozwolony stan awarii |
|---|---|---|---|---:|---|
| NAV | oficjalne API | `https://pam-stilling-feed.nav.no/api/v1/feed` | zmiany z `items[]._feed_entry`, szczegóły `feedentry/{uuid}` | 10 s | `blocked` bez prywatnego tokenu, bez pobierania tokenu do eksperymentów |
| FINN | portal | dwa zapytania `www.finn.no/job/search` dla `industrirørlegger` i `pipefitter` | kanoniczne linki `/job/ad/<id>` + `JobPosting` JSON-LD | 10 s | `blocked`, `partial`, `failed` |
| Adecco | pracodawca | [Norweska mapa ogłoszeń](https://www.adecco.com/sitemap-jobs-norway-nb.xml) | nazwa stanowiska w ścieżce listy, potwierdzenie na stronie szczegółów przez `JobPosting` | 10 s | `blocked`, `partial`, `failed` |
| Simona Stadpipe | pracodawca | [Kariera](https://www.simona-stadpipe.com/en/career/) | tytuł karty przy odnośniku i potwierdzenie przez `JobPosting` | 10 s | `blocked`, `partial`, `failed` |
| Soprana | pracodawca | [Oferty](https://www.soprana.no/no/jobbtilbud/) | oferta tego samego serwisu z `JobPosting` i identyfikatorem źródła | 10 s | `blocked`, `partial`, `failed` |
| MojaNorwegia | portal | [Najnowsze](https://www.mojanorwegia.pl/ogloszenia_o_prace/strona1.html?order=dn), [przemysł](https://www.mojanorwegia.pl/ogloszenia_o_prace/przemysl), [praca warsztatowa](https://www.mojanorwegia.pl/ogloszenia_o_prace/praca_warsztatowa) | link według elementu base wewnątrz domeny, potwierdzenie przez `JobPosting` | 10 s | maksymalnie `partial` przy ograniczonym zakresie |
| Bilfinger | pracodawca | [Wyszukiwarka](https://jobs.bilfinger.com/search/) | siedem zapytań zawodowych i dane strukturalne oferty | 10 s | ograniczone wyszukiwanie, maksymalnie `partial` |
| Silverhand | portal | [Oferty](https://silverhand.eu/oferty-pracy/) | sześć stron, karta z numerem referencyjnym, aplikowaniem oraz podpisanymi polami, oddzielnie stawka i dieta | 10 s | ograniczone wyszukiwanie, maksymalnie `partial` |
| JobTech | oficjalne API | [Szwedzka wyszukiwarka](https://jobsearch.api.jobtechdev.se/) | odpowiedzi API i dopasowanie branżowe | 10 s | `blocked`, `partial`, `failed` |
| Vaia | agregator | `https://talents.vaia.com/companies/moja-norwegia/` | linki tego samego originu + `JobPosting` JSON-LD | 10 s | `blocked`, `partial`, `failed` |
| Indeed | agregator | wyłącznie stabilna publiczna strona wskazana przez wpis | tryb `probe-only`; tylko publiczne dane strukturalne | 10 s | każda bramka/403/429 → `blocked` |
| Jobs.pl | portal | znany URL rekordu startowego | `unavailable` do czasu potwierdzenia stabilnego indeksu fixture'em | — | widoczne jako niedostępne |
| Poloniusz | portal | znany URL rekordu startowego | `unavailable` do czasu potwierdzenia stabilnego indeksu fixture'em | — | widoczne jako niedostępne |

Najwyżej jedno ponowienie dotyczy przekroczenia czasu lub HTTP 502, 503 i 504. Skaner zatrzymuje odczyt chronionego zasobu przy HTTP 401, 403, 429 lub rozpoznaniu strony weryfikacyjnej. Odwołanie do biblioteki CDN i skrypt formularza kontaktowego na normalnej stronie nie stanowią dowodu blokady.

Od 16 grudnia 2026 pole `observed` określa liczbę odczytanych ofert danego źródła przed łączeniem wyników. Ogłoszenia tego samego pracodawcy w kilku językach mogą mieć odrębne identyfikatory. Widoczność w wynikach zależy także od kraju i filtrów. Kod `no-match` oznacza brak dopasowań na rozpoznanych stronach. `limited` opisuje ograniczony zakres odczytu. Brak danych przy częściowym skanie nie jest podstawą archiwizacji. Historyczne wpisy `seed-*` mają osobną grupę, bez własnego skanu.

NAV wymaga rejestracji zgodnej z [dokumentacją](https://navikt.github.io/pam-stilling-feed/) i [warunkami właściciela API](https://arbeidsplassen.nav.no/vilkar-api). Przed uruchomieniem produkcyjnym trzeba ocenić częstotliwość aktualizacji i możliwość wycofania wpisów także z zapisanych kopii. Same testy lokalne nie potwierdzają działania z kontem NAV. Brak wpisu w przyrostowym dzienniku zmian nie oznacza zakończenia rekrutacji.
