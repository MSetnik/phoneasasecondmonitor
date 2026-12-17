# Rad u projektu Phone as a Second Monitor

Od 2. prosinca 2026. `phoneasasecondmonitor/` je zajednički korijen za sve platforme i promotivnu stranicu. Stara susjedna mapa `../GalaxyDisplay/` ostavljena je kao sigurnosna kopija. Sve nove izmjene radi u ovom projektu.

## Gdje napraviti izmjenu

| Dio proizvoda | Mapa | Što se ovdje održava |
|---|---|---|
| Windows | `windows/` | Aplikacija za računalo, instalacijski paket, testovi i prikaz koji se na mobitelu otvara iz preglednika (`windows/viewer/`). |
| Android | `android/` | Aplikacija za uparivanje na Google Playu. Skenira QR kod ili prihvaća ručno unesenu adresu pa otvara prikaz u pregledniku. |
| macOS | `macos/` | Zajednički kod oba Mac izdanja u `Sources/` i njihov prikaz za mobitel u `Resources/`. Ovdje se gradi i izdanje za web sa Stripe naplatom i Sparkle ažuriranjima. |
| Mac App Store | `macosappstore/` | Xcode workspace, StoreKit katalog i testovi, dozvole, postavke izvoza, snimke zaslona i materijali za App Store Connect. Povijesne arhive izdanja čuvaju se lokalno u `archives/`. |
| Promotivni web | `promoweb/` | Javna stranica u `public/`, brojač preuzimanja u `download-counter/` i promotivni materijali u `brand/`, `artwork/` i `promo/`. |

Za promjenu uparivanja, prijenosa slike ili unosa na Macu uredi zajednički kod u `macos/`. App Store workspace otvara isti Xcode projekt. Promjena prikaza na mobitelu koja treba vrijediti i za Mac i za Windows zahvaća dvije zasebne mape, `macos/Resources/` i `windows/viewer/`.

Web nudi izravno Mac izdanje kao ZIP i Windows instalacijski paket. Mac App Store izdanje distribuira se zasebno kroz App Store Connect. Zajednički alati za ažuriranja desktop aplikacija nalaze se u [release/UPDATES.md](release/UPDATES.md).

## Lokalne naredbe

Pokreni ih iz korijena repozitorija.

| Zadatak | Naredba |
|---|---|
| Windows testovi | `node --test windows/tests/*.test.js` |
| Windows instalacijski paket na Windowsu | `./windows/scripts/build.ps1` |
| Android testovi i debug APK na Macu | `./android/gradlew -p android testDebugUnitTest assembleDebug` |
| Razvojna Mac aplikacija | `./macos/build.sh` |
| Izravno Mac izdanje za web | `./macos/Release/build-direct.sh` |
| Lokalna arhiva za Mac App Store | `./macosappstore/build.sh` |
| Pregled promotivne stranice | `python3 -m http.server 8000 --bind 127.0.0.1 --directory promoweb/public` |

Za rad u Xcodeu pokreni `./macos/build.sh --prepare-deps`, otvori [PhoneAsMonitor.xcworkspace](macosappstore/PhoneAsMonitor.xcworkspace) i odaberi shemu `PhoneAsMonitor`. Detalji o potpisivanju i izvozu nalaze se u [vodiču za Mac izdanja](macos/Release/README.md).

Pri objedinjavanju su lokalno izgrađena oba Mac izdanja, Windows x64 instalacijski paket i Android debug APK. Prošli su StoreKit i Windows testovi te provjere brojača preuzimanja, analitike i prikaza promotivne stranice. To je provjera stanja od 2. prosinca 2026.

## Hosting

Prema izričitoj uputi korisnika, za pregled stranice koristi lokalni poslužitelj. Zabrana objave preko ChatGPT Sitesa, Sites plugina i domene `chatgpt.site` vrijedi i za privatne preglede, stvaranje udaljenih projekata i slanje datoteka. Za objavu koristi drugog pružatelja kada ga korisnik zatraži. Postojeća Firebase konfiguracija weba je u [firebase.web.json](firebase.web.json).
