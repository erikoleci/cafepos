# Kalimi në Contabo

POS-i punon pranë 365sim në të njëjtin server: Docker i veçantë (databaza + aplikacioni në 127.0.0.1:3002) dhe një skedar i ri në nginx me HTTPS nga certbot. 365sim nuk preket.
Render dhe Supabase **nuk fiken** derisa serveri i ri të jetë provuar.

## Çfarë duhet
- Contabo **Cloud VPS 10**, Ubuntu 24.04, vendndodhja Europe.
- Një domain, p.sh. `pos.domeni.com`, me rekord **A** që tregon IP-në e serverit.

## Hapat (nga GitHub, pa terminal)
1. **Settings → Secrets and variables → Actions**:
   - Secrets: `SERVER_HOST` (IP), `SERVER_PASSWORD` (root, nga emaili i Contabo), `APP_SECRET` (i njëjti si në Render), `SUPABASE_POS_URL` (lidhja me databazën e Supabase).
   - Variables: `POS_DOMAIN` (p.sh. `pos.domeni.com`).
2. **Actions → Serveri → Run workflow**:
   - `install`: instalon Docker, firewall-in, POS-in dhe kopjen e natës (03:17).
   - `migrate`: kopjon **të gjitha** të dhënat nga Supabase (Supabase vetëm lexohet) dhe krahason numrin e rreshtave tabelë për tabelë.
   - `status`, `update`, `backup` për më vonë.
3. Provoni `https://pos.domeni.com`: hyrja me të njëjtat fjalëkalime dhe kode, tavolinat, raportet.
4. Bëni `migrate` edhe një herë në mbyllje të ditës, kur s'punon askush, që të kalojë edhe dita e fundit. Pastaj përdorni vetëm adresën e re.
5. Pas 1 jave pa probleme: pezulloni shërbimin në Render. Supabase mbahet edhe 1 muaj si kopje.

## Kopjet
- Çdo natë në `/opt/backups/pos-*.sql.gz`, mbahen 14 ditë.
- Para çdo `migrate` dhe `update` ruhet automatikisht një kopje.
