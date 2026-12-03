# POS Kafe & Bar

Sistem i plotë arkëtimi dhe menaxhimi për kafe/bar: tavolina në kohë reale, porosi, pagesa, arkë, inventar me receta, kërkesa malli, raporte, punonjës me role dhe regjistër auditi. Ndërfaqja është në shqip, monedha është Lek (ALL).

**Teknologjia:** Node.js 22 + Express, PostgreSQL 16, ndërfaqe web pa instalim (punon në kompjuter, tablet dhe telefon brenda rrjetit të lokalit).

---

## 1. Instalimi

### Mënyra A: me Docker (më e thjeshta)

```bash
cp .env.example .env          # ndryshoni APP_SECRET, ADMIN_PASSWORD, DB_PASSWORD, DB_ADMIN_PASSWORD
docker compose up -d --build
```

Docker krijon vetë përdoruesin `pos_app` të databazës (pa të drejta superuser), që ndarja mes lokaleve të zbatohet.

Hapeni në shfletues: `http://IP-E-KOMPJUTERIT:3000`

### Mënyra C: në internet me Supabase (databaza) + Render (serveri)

**1. Supabase**
1. supabase.com → **New project**, rajoni **Frankfurt (eu-central-1)**. Ruani fjalëkalimin e databazës.
2. **SQL Editor** → ngjisni `docs/supabase-setup.sql`, vendosni një fjalëkalim të fortë te `FJALEKALIM-I-FORTE` dhe shtypni **Run**. Rreshti i fundit duhet të tregojë `false | false`.
3. **Connect** → **Session pooler** → kopjoni adresën. Duket kështu:
   `postgresql://postgres.ABCDEFGH:[YOUR-PASSWORD]@aws-0-eu-central-1.pooler.supabase.com:5432/postgres`
4. Ndryshoni në të `postgres.` në `pos_app.` dhe `[YOUR-PASSWORD]` me fjalëkalimin e hapit 2:
   `postgresql://pos_app.ABCDEFGH:FJALEKALIMI@aws-0-eu-central-1.pooler.supabase.com:5432/postgres`

> Mos e lidhni aplikacionin me përdoruesin `postgres`: ai anashkalon ndarjen mes lokaleve. Sistemi e kontrollon këtë dhe refuzon të niset.

**2. Render**
1. render.com → **New → Blueprint** → lidhni GitHub-in dhe zgjidhni repon `cafepos`. Render lexon `render.yaml`.
2. Te **DATABASE_URL** ngjisni adresën e hapit 4 më lart; te **ADMIN_PASSWORD** një fjalëkalim fillestar për `admin`.
3. **Apply**. Pas ndërtimit (disa minuta) sistemi hapet te `https://cafepos-xxxx.onrender.com`. Tabelat krijohen vetë.

Sa herë që dërgohen ndryshime në GitHub, Render e përditëson vetë. Në planin falas serveri "fle" pas 15 minutash pa përdorim dhe hapja e parë zgjat ~30–60 sekonda; për lokal real përdorni planin me pagesë që të mos flejë.

### Mënyra B: pa Docker

1. Instaloni **Node.js 22** dhe **PostgreSQL 16**.
2. Krijoni databazën (përdoruesi **nuk** duhet të jetë superuser):
   ```sql
   CREATE USER pos WITH PASSWORD 'fjalekalimi-juaj' NOSUPERUSER NOBYPASSRLS;
   CREATE DATABASE pos OWNER pos;
   ```
3. Në dosjen e projektit:
   ```bash
   cp .env.example .env        # vendosni DATABASE_URL me fjalëkalimin tuaj
   npm ci
   npm start
   ```

Tabelat krijohen vetë në nisjen e parë (migrimet në `db/migrations/`), bashkë me menunë fillestare dhe çmimet.

### Hyrja e parë

| Përdoruesi | Fjalëkalimi | |
|---|---|---|
| `admin` | `admin1234` (ose `ADMIN_PASSWORD` nga `.env`) | Sistemi ju detyron ta ndryshoni menjëherë |

Pastaj: **Lokalet → Lokal i ri + pronar**. Pronari hyn me llogarinë e vet dhe krijon kamarierët te **Punonjësit**. Çdo llogari e re e ndryshon fjalëkalimin në hyrjen e parë.

### Si aplikacion në Windows (pa pagesë)

1. Hapni adresën e POS-it në **Chrome** ose **Edge** dhe hyni si pronar.
2. Shtypni **Instalo** lart djathtas (ose ⋮ → *Ruaj dhe ndaj* → *Instalo faqen si aplikacion*).
3. Del ikona **Bar Kafe POS** në desktop dhe në Start. Hapet në dritaren e vet, pa shiritin e browser-it, dhe përditësohet vetë.

**Printim i faturës pa dritaren e printerit**: klikoni me të djathtën ikonën në desktop → *Properties* → te *Target*, në fund shtoni ` --kiosk-printing` → OK. Zgjidhni më parë printerin e faturave si printer kryesor (*Default*) në Windows. Pas kësaj fatura del menjëherë pas pagesës.

### Telefonat e kamarierëve
Lidhini në të njëjtin Wi-Fi dhe hapni `http://IP-E-KOMPJUTERIT:3000`. Në Chrome/Safari: *Shto në ekranin kryesor* që të hapet si aplikacion.

> Për qasje nga jashtë lokalit, vendoseni pas një proxy me HTTPS (Caddy/Nginx) dhe vendosni `COOKIE_SECURE=1` dhe `TRUST_PROXY=1`.

---

## 2. Shumë lokale: superadmin → pronarë → kamarierë

Një instalim i vetëm shërben sa lokale të doni.

- **Superadmini** (`admin`) sheh te *Lokalet* të gjitha lokalet, me xhiron e sotme dhe të muajit, tavolinat e hapura dhe stafin në turn. Hap **Lokal i ri + pronar** dhe i jep pronarit emrin e përdoruesit e fjalëkalimin. Mund të **hyjë** në çdo lokal për ta parë si pronari (regjistrohet në audit), ta **pezullojë** (stafi del menjëherë) ose t'i rivendosë fjalëkalimin pronarit.
- **Pronari** sheh dhe menaxhon vetëm lokalin e vet: menunë, inventarin, arkën, faturat, raportet, kamarierët. Te **Kamarierët** sheh për secilin xhiron **ditore ose mujore**: porositë, faturat, artikujt, cash/kartë, orët e punës, tavolinat e hapura. Duke prekur një kamarier sheh **lëvizjet** e tij një nga një (hapi tavolinën, shtoi 2× Kafe, arkëtoi 850 L…), **numrat e faturave** dhe **çfarë kanë marrë porositë** e tij.
- **Kamarierët** punojnë vetëm në lokalin e tyre.
- Çdo lokal ka menunë, çmimet, inventarin, tavolinat, arkën, numërimin e faturave dhe certifikatën fiskale të vetën.
- **Ndarja e të dhënave** zbatohet nga vetë PostgreSQL (Row Level Security): edhe nëse dikush gjen një numër porosie a tavoline të një lokali tjetër, databaza nuk ia tregon dhe nuk e lë ta prekë.
- **Terminali i lokalit**: hapeni një herë me `http://SERVERI:3000/?lokal=emri-i-lokalit` (adresa shfaqet te *Lokalet*). Pas kësaj ekrani i hyrjes tregon emrat e stafit të atij lokali për hyrje me PIN.
- **Produktet dhe artikujt e inventarit hiqen** nga butoni *Hiqe*. Nëse s'janë shitur kurrë fshihen plotësisht; nëse kanë histori, zhduken nga menuja dhe lista, por shitjet e vjetra mbeten në raporte.

---

## 3. Fatura tatimore (fiskalizimi)

Sistemi lëshon **faturë tatimore** në formatin e Tatimeve: NIPT, data/ora, numri i faturës (`nr/vit/kodi i arkës`), kodi i operatorit, njësia e biznesit, mënyra e pagesës, artikujt me TVSH, **NSLF**, **NIVF** dhe **kodin QR** për verifikim.

**Çfarë ju duhet nga Tatimet** (portali self-care / e-Albania):
1. **Certifikata elektronike** `.p12` dhe fjalëkalimi i saj.
2. **Kodi i njësisë së biznesit**, **kodi i arkës (TCR)** për çdo pajisje që lëshon fatura.
3. **Kodi i operatorit** për çdo kamarier/arkëtar.
4. **Kodi i softuerit** dhe **kodi i mirëmbajtësit**. Softueri duhet të jetë i regjistruar te DPT si softuer faturimi; këto kode i jep regjistrimi.

**Konfigurimi:** *Cilësimet → Biznesi* (NIPT, adresa) → *Cilësimet → Fiskalizimi* (ngarkoni certifikatën, kodet, zgjidhni **Testim**) → *Punonjësit* (kodi i operatorit për secilin). Provoni disa fatura në mjedisin e testimit dhe skanoni QR-në; pastaj kaloni në **Prodhim**.

**Si funksionon:**
- Hapja e arkës deklaron automatikisht gjendjen fillestare (**INITIAL**) te Tatimet; nxjerrjet e parave deklarohen si **WITHDRAW**.
- Pas pagesës fatura nënshkruhet me certifikatën dhe dërgohet menjëherë; NIVF-ja shfaqet në faturë dhe ajo printohet automatikisht.
- **Pa internet** shitja nuk ndalet: fatura printohet me NSLF dhe QR dhe ridërgohet automatikisht çdo minutë si "dërgim i mëvonshëm" (afati ligjor 48 orë). Statusi shihet te *Cilësimet → Fiskalizimi*.
- **Ndarja e faturës** sipas artikujve lëshon një faturë tatimore për secilin klient. Pagesat e përziera (cash + kartë) dalin në një faturë me dy mënyra pagese.
- **Rimbursimi** lëshon faturë **korrigjuese** negative që i referohet faturës origjinale.
- Nëse fiskalizimi është aktiv, por mungon një kod, certifikata ose kodi i operatorit, sistemi e ndalon pagesën **para** se të merren paratë dhe tregon çfarë mungon.
- Faturat e lëshuara nuk ndryshohen dhe nuk fshihen (e garanton databaza).
- Parafatura nga menuja *Më shumë* shënohet qartë "NUK ËSHTË FATURË TATIMORE".

**Printeri:** printer termik 80 mm ose 58 mm (*Cilësimet → Biznesi → Printimi*). Për printim pa dritaren e konfirmimit, nisni Chrome me `--kiosk-printing` dhe vendosni printerin termik si të paracaktuar.

> Lidhja me CIS-in e vërtetë është ndërtuar sipas specifikimeve teknike të Tatimeve dhe është testuar me një simulues që verifikon nënshkrimin. Para përdorimit real, provojeni në **mjedisin e testimit të Tatimeve** me certifikatën dhe kodet tuaja.

---

## 4. Përdorimi me prekje (kompjuter me ekran prekës)

- **Hyrja me kod 4-shifror**: kamarieri shkruan vetëm kodin e vet (p.sh. 4827) dhe hyn menjëherë, pa zgjedhur emrin dhe pa shtypur OK. Pronari ia vendos dhe ia ndryshon kodin te *Punonjësit*. Kodi është unik brenda lokalit; kodet shumë të lehta (1111, 1234…) refuzohen. Kamarieri që hyn me kod nuk ka nevojë për fjalëkalim.
- **Terminal i përbashkët**: pasi kamarieri dërgon porosinë ose mbyll pagesën, ekrani kthehet vetë te kodi, gati për kamarierin tjetër (mund të çaktivizohet te butoni i pajisjes). Tavolinat mbeten të secilit.
- **Harrova kodin/fjalëkalimin**: pronari i vendos kamarierit kod ose fjalëkalim të ri te *Punonjësit*; superadmini i rivendos fjalëkalimin pronarit te *Lokalet → ndrysho*.
- **Mbrojtja**: 10 kode të gabuara brenda një minute bllokojnë hyrjen me kod për një minutë; çdo provë e gabuar shkruhet në audit.
- **Modaliteti me prekje** aktivizohet vetë në ekranet prekëse, ose nga butoni i pajisjes lart djathtas: butona më të mëdhenj dhe tastierë numrash në ekran për pagesën, kusurin, hapjen dhe mbylljen e arkës.
- **Ndërro**: kamarieri del me një prekje dhe hyn tjetri. Turni dhe tavolinat mbeten.
- **Kyçja automatike** pas 1–15 minutash mosveprim, për terminal të përbashkët.
- **Ekran i plotë** nga i njëjti buton. Për terminal të dedikuar: `chrome --kiosk --kiosk-printing http://localhost:3000`.

---

## 5. Rolet

| Roli | Çfarë bën |
|---|---|
| **Superadmin** | Hap lokale dhe pronarë, sheh xhiron e të gjithave, hyn në çdo lokal, ndryshon lejet e roleve, kopje rezervë/rikthim, nxjerr sesione. |
| **Pronar** | Gjithçka brenda lokalit të vet, përfshirë krijimin e menaxherëve dhe kamarierëve dhe raportin e çdo kamarieri. |
| **Menaxher** | Gjithë punën ditore: produkte e çmime, inventar, blerje, furnitorë, kërkesa malli, arkë, rimbursime, anulime, raporte, kamarierë, tavolina, cilësime, audit. |
| **Kamarier / Arkëtar** | Hap tavolina, shton porosi në tavolinat e veta, dërgon, kërkon faturën, arkëton, kalon tavolinën e vet, shënon “Çfarë duhet të marrim?”, sheh turnin e vet. |

Lejet kontrollohen **në server** për çdo kërkesë. Superadmini mund t’i ndryshojë te *Punonjësit → Rolet & lejet* (p.sh. t’i japë kamarierit leje të hapë arkën).

Kamarieri **nuk** mund të: ndryshojë çmime, prekë inventarin direkt, shohë raportet e menaxherit, fshijë transaksione, krijojë administratorë, ndryshojë cilësimet.

---

## 6. Rrjedha e punës

1. **Menaxheri hap arkën** (*Arka → Hap arkën*, me cash-in fillestar). Pa arkë të hapur nuk arkëtohet.
2. **Kamarieri hyn** me llogarinë e vet → turni fillon automatikisht.
3. **Tavolinat**: Brenda / Jashtë, me ngjyra: e lirë (gjelbër), porosi në proces (portokalli), e zënë (kuqe), pret pagesën (blu), e rezervuar (vjollcë). Ndryshimet shfaqen menjëherë në të gjitha pajisjet.
4. Prek tavolinën e lirë → hapet menuja → prek produktet. **Çdo artikull ruhet menjëherë** në databazë.
5. **Dërgo** → artikujt shkojnë në përgatitje. Pas dërgimit, vetëm menaxheri mund t’i anulojë (me arsye).
6. Tavolina mbetet **e zënë dhe e bllokuar** për kamarierët e tjerë derisa të paguhet — edhe nëse kamarieri del nga ekrani ose nga sistemi.
7. **Paguaj**: e gjitha, sipas artikujve, ndarë në pjesë të barabarta ose shumë e lirë; cash (me llogaritje kusuri) ose kartë. Pagesat e pjesshme lejohen.
8. Kur paguhet e gjitha: porosia mbyllet, tavolina lirohet, inventari zbret sipas recetës, raportet përditësohen, regjistrohen kamarieri dhe arkëtari.
9. **Dorëzimi i parave**: kur kamarieri ia jep paratë pronarit/menaxherit, *Arka → Dorëzimi i parave nga kamarierët* tregon sa cash ka arkëtuar secili pas dorëzimit të fundit (kartat nuk llogariten). Shkruani sa dorëzoi realisht → sistemi ruan diferencën; kur ka mungesë/tepricë kërkohet shënim. Kamarieri e sheh shumën e vet te *Turni im* dhe kur mbyll turnin. Dorëzimet nuk ndryshohen dhe dalin në audit.
10. **Mbyllja**: *Arka → Mbyll arkën* → shkruani cash-in e numëruar → sistemi tregon diferencën. *Raportet → Mbyllja ditore → PDF*.

---

## 7. Modulet

- **Produktet** — emër, çmim, kategori, foto, shfaq/fshih, “mbaroi”, ndjekje stoku, receta (p.sh. Kafe = 7 g kafe kokërr). Çmimet nuk janë të shkruara në kod; ndryshohen nga paneli dhe çdo ndryshim çmimi regjistrohet në audit.
- **Inventari** — gjendje, njësi të konfigurueshme, minimum me alarm, hyrje, dalje, numërim fizik, të dëmtuara, të skaduara, blerje nga furnitorë (me koston mesatare), libri i plotë i lëvizjeve, vlera e stokut.
- **Çfarë duhet të marrim?** — kamarieri shënon çfarë mungon; **nuk** prek inventarin. Menaxheri e aprovon/refuzon/përmbush, shkruan sasinë reale dhe zgjedh nëse është hyrje në stok apo dalje nga magazina. Lëvizja shkon në libër.
- **Politika e stokut** (*Cilësimet*): lejo / paralajmëro / blloko shitjen kur stoku nuk mjafton.
- **Arka** — hapje, cash fillestar, shitje sipas metodës, futje/nxjerrje parash, shpenzime, blerje nga arka, cash i pritshëm, i numëruar, diferenca, historiku, dorëzimi i parave nga çdo kamarier me diferencën dhe historikun.
- **Raportet** — sot, dje, javë, muaj, vit, periudhë e lirë: xhiro, cash/kartë, porosi, mesatare, më të shiturat, sipas kamarierit, sektorit, orës, shpenzime, kosto malli, rezultati neto, vlera e inventarit, mungesat, anulimet. Eksport **Excel, CSV, PDF**.
- **Punonjësit** — profile, role, aktiv/pezulluar, rivendosje fjalëkalimi, turnet, historiku i hyrjeve, veprimet.
- **Auditi** — çdo hyrje/dalje, porosi, ndryshim, pagesë, rimbursim, anulim, ndryshim çmimi, lëvizje inventari, kalim tavoline, hapje/mbyllje arke, ndryshim lejesh — me përdoruesin, kohën, vlerën e vjetër/të re dhe arsyen.
- **Cilësimet** — emri, logo, NIPT, adresa, monedha, TVSH (e përfshirë ose jo), orari, ora kur fillon dita e punës (për bare që mbyllin pas mesnate), sektorë dhe tavolina (numër, vende, rresht/kolonë në plan), mënyra pagese, kopje rezervë/rikthim.

---

## 8. Siguria dhe integriteti

- Fjalëkalime me **bcrypt**, sesione me cookie `HttpOnly` + `SameSite=Strict`, mbrojtje CSRF, bllokim pas 5 përpjekjeve të gabuara.
- Çdo veprim financiar dhe i inventarit kryhet në **transaksion databaze** (atomik).
- **Një porosi aktive për tavolinë** garantohet nga databaza (indeks unik) — dy kamarierë nuk e hapin dot njëkohësisht të njëjtën tavolinë.
- **Pagesat e dyfishta** bllokohen me çelës unik për çdo pagesë.
- Pagesat, rimbursimet, lëvizjet e inventarit dhe auditi janë **të pandryshueshme**: databaza refuzon `UPDATE`/`DELETE` mbi to. Porositë nuk fshihen, vetëm anulohen me arsye.
- Vetëm një arkë e hapur në një kohë.

---

## 9. Kopje rezervë

- Nga sistemi: *Cilësimet → Sistemi & siguria → Shkarko kopjen* (JSON i plotë) dhe *Rikthim nga kopja*.
- Nga serveri (rekomandohet çdo natë):
  ```bash
  pg_dump -U pos -Fc pos > pos-$(date +%F).dump
  ```

---

## 10. Testet

```bash
createdb -O pos pos_test
npm test
```

Testet përfshijnë izolimin mes lokaleve (asnjë lokal nuk lexon ose ndryshon të dhënat e tjetrit, as drejtpërdrejt në databazë), panelin e superadminit, pezullimin, xhiron ditore/mujore për çdo kamarier dhe heqjen e produkteve. Përfshijnë edhe fiskalizimin kundër një simuluesi të CIS: verifikimi i nënshkrimit XML, NSLF-ja (RSA-SHA256 + MD5) mbi vargun zyrtar, NIVF-ja, QR-ja, radha pa internet me `IsSubseqDeliv`, faturat korrigjuese, deklarimi i arkës dhe hyrja me PIN.

Testi kalon gjithë rrjedhën kundër një PostgreSQL të vërtetë: menaxheri krijon kamarier → kamarieri hyn → hap tavolinë Brenda → shton produkte → porosia ruhet → tavolina mbetet e zënë (edhe pas daljes) → klienti paguan → pagesa regjistrohet → tavolina lirohet → raporti përditësohet → inventari zbret → kamarieri dërgon kërkesë malli → menaxheri e aprovon → lëvizja regjistrohet → raporti i mbylljes ditore (JSON, PDF, Excel, CSV). Plus: hapje e njëkohshme e së njëjtës tavolinë, pagesa e dyfishtë, ndarje fature, rimbursim, anulim me arsye, ndalimet e lejeve, pandryshueshmëria e auditit, kopje/rikthim.

---

## Struktura

```
db/migrations/     skema SQL (tabela, çelësa të huaj, indekse, trigger-a)
src/server.js      nisja, siguria, gabimet
src/seed.js        rolet, lejet, menuja fillestare, tavolinat
src/routes/        auth, orders (tavolina/porosi/pagesa), catalog, inventory, register, reports, admin, fiscal
src/fiscal/        certifikata, NSLF, XML i nënshkruar, dërgimi te CIS, radha offline
public/            ndërfaqja (HTML/CSS/JS pa build)
test/e2e.test.js   testi i plotë
```
